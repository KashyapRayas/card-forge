// Dev-server API for Card Forge: lets the builder put a card on the SITE's project (a different
// folder and repository, named by FORGE_SITE) without leaving the page.
//
//   save    writes public/cards/cardN.jpg and updates public/data/cards.json in the site project
//   commit  commits exactly those two files (never anything else)
//   push    git push of the current branch (never forced)
//   deploy  npm run deploy, in the site project
//   init / remote   set up git when the site folder is not a repository yet
//   GET /site/...   read-only: the deck file, the card images and the card font, so the builder
//                   shows what is on disk (the hosted builder reads the live site instead)
//
// Nothing here is active unless `vite dev` runs with FORGE_SITE set. `vite build` and
// `vite preview` never load the server code, so the hosted builder has no way to write files.
// It is also guarded against other web pages and other machines: it answers only to localhost
// host names, same-origin requests, and a token that only this server's own pages can read.
// Every command is a fixed argument list, run without a shell; the only caller-supplied text is
// the card number, the entry text, the commit subject and a GitHub URL, all validated first.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from 'vite';
import { readJpegInfo } from '../src/builder/jpegInfo.js';
import {
  SITE_IMAGE,
  CARD_DIR,
  DECK_FILE,
  cardRepoPath,
  cleanCommitMessage,
  defaultCommitMessage,
  entryProblems,
  isValidNumber,
  makeEntry,
  parseDeck,
  renderDeckFile,
  upsertCard,
} from '../src/builder/deckFile.js';

const MAX_BODY = 3 * 1024 * 1024;
const REMOTE_PATTERN = /^(https:\/\/github\.com\/|git@github\.com:)[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?(\.git)?$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const CHILD_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0', // fail with a message instead of waiting for a password nobody can type
  GCM_INTERACTIVE: 'never',
  LC_MESSAGES: 'C',
  CI: '1',
};

class ForgeError extends Error {
  constructor(message, { status = 400, hint = '' } = {}) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

/* ------------------------------------------------------------------ */
/* running commands                                                    */
/* ------------------------------------------------------------------ */

function run(command, args, { cwd, timeoutMs = 30000, onData } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: CHILD_ENV,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error.message), timedOut: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const keep = (text, chunk) => (text + chunk).slice(-200000);
    const stop = (signal) => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop('SIGTERM');
      setTimeout(() => stop('SIGKILL'), 3000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout = keep(stdout, chunk);
      if (onData) onData(String(chunk));
    });
    child.stderr.on('data', (chunk) => {
      stderr = keep(stderr, chunk);
      if (onData) onData(String(chunk));
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

const git = (root, args, options = {}) => run('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, ...options });

const lastLines = (text, count = 8) =>
  String(text || '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-count)
    .join('\n');

/** Turns git's own wording into the next thing to try. */
function hintForGit(output) {
  const text = String(output || '');
  if (/could not read Username|Authentication failed|terminal prompts disabled|Permission denied|403|401/i.test(text)) {
    return 'Git could not sign in. Run `git push` once in a terminal to sign in, then try again here.';
  }
  if (/non-fast-forward|fetch first|rejected|behind its remote/i.test(text)) {
    return 'The remote has commits you do not have. Run `git pull --rebase` in a terminal, then push again.';
  }
  if (/Could not resolve host|unable to access|Network is unreachable|timed out/i.test(text)) {
    return 'Could not reach GitHub. Check the connection and try again.';
  }
  if (/Please tell me who you are|unable to auto-detect email|empty ident/i.test(text)) {
    return 'Git does not know who you are. Run `git config user.name "Your Name"` and `git config user.email you@example.com`.';
  }
  if (/No configured push destination|No such remote/i.test(text)) {
    return 'There is no remote called origin yet. Add the GitHub URL in the Repository step.';
  }
  if (/does not appear to be a git repository|Could not read from remote|Repository not found|not found/i.test(text)) {
    return 'Git could not open the remote. Check the address with `git remote -v`, and that the repository exists and you can reach it.';
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* reading the project                                                 */
/* ------------------------------------------------------------------ */

const realOrSelf = (target) => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

const hideCredentials = (url) => String(url || '').replace(/\/\/[^/@\s]+@/, '//');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function sha1(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.forge-${process.pid}-${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, data);
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // Nothing left to clean.
    }
    throw error;
  }
}

async function readRepo(root) {
  const version = await git(root, ['--version']);
  if (version.code !== 0) return { gitInstalled: false, isRepo: false };

  const top = await git(root, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return { gitInstalled: true, isRepo: false };
  const topDir = realOrSelf(top.stdout.trim());
  if (topDir !== realOrSelf(root)) return { gitInstalled: true, isRepo: false, nestedIn: topDir };

  const [branch, head, remote, upstream, name, email] = await Promise.all([
    git(root, ['symbolic-ref', '--short', '-q', 'HEAD']),
    git(root, ['rev-parse', '--verify', '-q', 'HEAD']),
    git(root, ['remote', 'get-url', 'origin']),
    git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
    git(root, ['config', 'user.name']),
    git(root, ['config', 'user.email']),
  ]);

  const repo = {
    gitInstalled: true,
    isRepo: true,
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    hasCommits: head.code === 0,
    remote: remote.code === 0 ? hideCredentials(remote.stdout.trim()) : null,
    upstream: upstream.code === 0 ? upstream.stdout.trim() : null,
    ahead: null,
    behind: null,
    identity: Boolean(name.stdout.trim() && email.stdout.trim()),
  };
  const slug = repo.remote && repo.remote.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  repo.slug = slug ? slug[1] : null;

  if (repo.upstream && repo.hasCommits) {
    const counts = await git(root, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
    if (counts.code === 0) {
      const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
      repo.behind = behind;
      repo.ahead = ahead;
    }
  }
  return repo;
}

async function readChanges(root, relevantPaths) {
  const result = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
  if (result.code !== 0) return { relevant: [], other: [], otherCount: 0 };
  const parts = result.stdout.split('\0').filter(Boolean);
  const paths = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    paths.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') i += 1;
  }
  const relevant = paths.filter((file) => relevantPaths.includes(file));
  const other = paths.filter((file) => !relevantPaths.includes(file));
  return { relevant, other: other.slice(0, 12), otherCount: other.length };
}

async function readStatus(root, token, number) {
  const repo = await readRepo(root);
  const files = isValidNumber(number) ? [cardRepoPath(number), DECK_FILE] : [DECK_FILE];
  const changes = repo.isRepo ? await readChanges(root, files) : { relevant: [], other: [], otherCount: 0 };

  const card = { exists: false };
  if (isValidNumber(number)) {
    const file = path.join(root, cardRepoPath(number));
    if (fs.existsSync(file)) {
      const bytes = fs.readFileSync(file);
      card.exists = true;
      card.sha1 = sha1(bytes);
      card.bytes = bytes.length;
    }
  }

  const deck = { count: 0, entry: null, error: null };
  try {
    const parsed = parseDeck(fs.readFileSync(path.join(root, DECK_FILE), 'utf8'));
    deck.count = parsed.cards.length;
    if (isValidNumber(number)) deck.entry = parsed.cards[number - 1] || null;
  } catch (error) {
    deck.error = error.code === 'ENOENT' ? `${DECK_FILE} was not found.` : String(error.message);
  }

  const pkg = readJson(path.join(root, 'package.json')) || {};
  // The custom domain, from CNAME at the project root or, as Vite projects usually keep it, in public/.
  let url = '';
  for (const file of ['CNAME', 'public/CNAME']) {
    try {
      const cname = fs.readFileSync(path.join(root, file), 'utf8').trim();
      if (cname) {
        url = `https://${cname}`;
        break;
      }
    } catch {
      // Try the next place.
    }
  }

  return {
    forge: true,
    token,
    project: path.basename(root),
    repo,
    changes,
    card,
    deck,
    deploy: { available: Boolean(pkg.scripts && pkg.scripts.deploy), url },
  };
}

/* ------------------------------------------------------------------ */
/* steps                                                               */
/* ------------------------------------------------------------------ */

async function stepSave(root, body) {
  const number = Number(body.number);
  if (!isValidNumber(number)) throw new ForgeError('That card number is not valid.');

  const problems = entryProblems(body.entry);
  if (problems.length) throw new ForgeError(problems.map((problem) => problem.message).join(' '));

  if (typeof body.image !== 'string' || !body.image) throw new ForgeError('No image was sent.');
  const image = Buffer.from(body.image, 'base64');
  const info = readJpegInfo(image);
  if (!info.ok) throw new ForgeError(`The image is not a usable JPEG. ${info.reason}`);
  if (info.width !== SITE_IMAGE.width || info.height !== SITE_IMAGE.height) {
    throw new ForgeError(
      `The image is ${info.width}×${info.height}; the site's cards are ${SITE_IMAGE.width}×${SITE_IMAGE.height}.`,
      { hint: 'Export at 1×.' },
    );
  }
  if (image.length > SITE_IMAGE.maxBytes) throw new ForgeError('The image is much larger than the other cards.');

  const deckFile = path.join(root, DECK_FILE);
  let originalText;
  try {
    originalText = fs.readFileSync(deckFile, 'utf8');
  } catch {
    throw new ForgeError(`${DECK_FILE} was not found.`, { status: 409 });
  }
  let deck;
  try {
    deck = parseDeck(originalText);
  } catch (error) {
    throw new ForgeError(`${DECK_FILE} could not be read: ${error.message}`, { status: 409 });
  }

  let next;
  try {
    next = upsertCard(deck, number, makeEntry(number, body.entry));
  } catch (error) {
    throw new ForgeError(error.message, { status: 409 });
  }

  const rendered = renderDeckFile(next.deck, originalText);
  const imageFile = path.join(root, cardRepoPath(number));
  writeAtomic(imageFile, image);
  writeAtomic(deckFile, rendered.text);

  const warnings = [];
  if (info.sampling !== SITE_IMAGE.sampling) {
    warnings.push(`This browser saved the colors at ${info.sampling}, not ${SITE_IMAGE.sampling} like the other cards. Dot edges may look softer. Chrome gives an exact match.`);
  }
  if (rendered.reformatted) warnings.push('cards.json was not in its usual layout, so it was rewritten in standard JSON.');

  return {
    file: cardRepoPath(number),
    deckFile: DECK_FILE,
    mode: next.mode,
    bytes: image.length,
    sha1: sha1(image),
    deckCount: next.deck.cards.length,
    warnings,
  };
}

async function stepCommit(root, body) {
  const number = Number(body.number);
  if (!isValidNumber(number)) throw new ForgeError('That card number is not valid.');
  const repo = await readRepo(root);
  if (!repo.isRepo) throw new ForgeError('This folder is not a git repository yet.', { status: 409, hint: 'Initialize it in the Repository step.' });
  if (!repo.identity) {
    throw new ForgeError('Git does not know who you are yet.', {
      status: 409,
      hint: 'Run `git config user.name "Your Name"` and `git config user.email you@example.com` in a terminal.',
    });
  }

  const paths = [cardRepoPath(number), DECK_FILE].filter((file) => fs.existsSync(path.join(root, file)));
  if (paths.length < 2) throw new ForgeError('Save the card to the site first.', { status: 409 });

  const add = await git(root, ['add', '--', ...paths]);
  if (add.code !== 0) throw new ForgeError('Could not stage the card files.', { status: 500, hint: lastLines(add.stderr, 3) });

  const staged = await git(root, ['diff', '--cached', '--quiet', 'HEAD', '--', ...paths]);
  // With no commit yet there is no HEAD to compare to; everything staged is new.
  const hasChange = repo.hasCommits ? staged.code === 1 : true;
  if (!hasChange) return { committed: false, note: 'Nothing to commit: these files already match the last commit.' };

  const fallback = defaultCommitMessage(number, body.name, Boolean(body.replacing));
  const message = cleanCommitMessage(body.message, fallback);
  // Committing by path keeps anything else you have staged out of this commit.
  const commit = await git(root, ['commit', '-m', message, '--', ...paths], { timeoutMs: 60000 });
  if (commit.code !== 0) {
    const output = `${commit.stdout}\n${commit.stderr}`;
    throw new ForgeError('The commit failed.', { status: 500, hint: hintForGit(output) || lastLines(output, 4) });
  }
  const hash = await git(root, ['rev-parse', '--short', 'HEAD']);
  return { committed: true, hash: hash.stdout.trim(), message, paths };
}

async function stepPush(root, _body, log) {
  const repo = await readRepo(root);
  if (!repo.isRepo) throw new ForgeError('This folder is not a git repository yet.', { status: 409 });
  if (!repo.remote) throw new ForgeError('There is no remote called origin yet.', { status: 409, hint: 'Add the GitHub URL in the Repository step.' });
  if (!repo.hasCommits) throw new ForgeError('There is nothing to push yet. Commit first.', { status: 409 });
  if (!repo.branch) throw new ForgeError('Git is not on a branch (detached HEAD).', { status: 409, hint: 'Check out a branch such as main.' });

  const args = repo.upstream ? ['push'] : ['push', '-u', 'origin', repo.branch];
  log(`$ git ${args.join(' ')}\n`);
  const result = await git(root, args, { timeoutMs: 120000, onData: log });
  if (result.code !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    throw new ForgeError(result.timedOut ? 'The push timed out.' : 'The push did not go through.', {
      status: 502,
      hint: hintForGit(output) || lastLines(output, 4),
    });
  }
  return { branch: repo.branch, remote: repo.remote, slug: repo.slug };
}

async function stepDeploy(root, _body, log) {
  const pkg = readJson(path.join(root, 'package.json')) || {};
  if (!pkg.scripts || !pkg.scripts.deploy) throw new ForgeError('package.json has no "deploy" script.', { status: 409 });
  const repo = await readRepo(root);
  if (!repo.remote) throw new ForgeError('Deploying needs a GitHub remote called origin.', { status: 409, hint: 'Add it in the Repository step.' });

  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  log('$ npm run deploy\n');
  const result = await run(npm, ['run', 'deploy'], { cwd: root, timeoutMs: 10 * 60 * 1000, onData: log });
  if (result.code !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    throw new ForgeError(result.timedOut ? 'The deploy timed out.' : 'The deploy failed.', {
      status: 502,
      hint: hintForGit(output) || lastLines(output, 5),
    });
  }
  return { finishedAt: Date.now() };
}

async function stepInit(root) {
  const repo = await readRepo(root);
  if (!repo.gitInstalled) throw new ForgeError('Git is not installed on this computer.', { status: 409, hint: 'Install git, then reload this page.' });
  if (repo.isRepo) return { initialized: false, note: 'This folder is already a git repository.' };
  if (repo.nestedIn) {
    throw new ForgeError(`This folder sits inside another repository (${repo.nestedIn}).`, {
      status: 409,
      hint: 'Point FORGE_SITE at the root of the site project instead.',
    });
  }
  const result = await git(root, ['init', '-b', 'main']);
  if (result.code !== 0) throw new ForgeError('git init failed.', { status: 500, hint: lastLines(result.stderr, 3) });
  return { initialized: true };
}

async function stepRemote(root, body) {
  const url = String(body.url || '').trim();
  if (!REMOTE_PATTERN.test(url)) {
    throw new ForgeError('That does not look like a GitHub repository URL.', {
      hint: 'Use https://github.com/you/site.git or git@github.com:you/site.git',
    });
  }
  const repo = await readRepo(root);
  if (!repo.isRepo) throw new ForgeError('Initialize the repository first.', { status: 409 });
  if (repo.remote) throw new ForgeError(`origin already points to ${repo.remote}.`, { status: 409, hint: 'Change it in a terminal with `git remote set-url origin <url>`.' });
  const result = await git(root, ['remote', 'add', 'origin', url]);
  if (result.code !== 0) throw new ForgeError('Could not add the remote.', { status: 500, hint: lastLines(result.stderr, 3) });
  return { remote: hideCredentials(url) };
}

const STEPS = {
  init: stepInit,
  remote: stepRemote,
  save: stepSave,
  commit: stepCommit,
  push: stepPush,
  deploy: stepDeploy,
};

/* ------------------------------------------------------------------ */
/* http                                                                */
/* ------------------------------------------------------------------ */

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new ForgeError('That request is too large.', { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new ForgeError('That request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  const text = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(text);
}

// The only site files the builder may read through this server, and where they sit in the project.
const SITE_FILES = [
  { pattern: /^\/data\/cards\.json$/, base: 'public', type: 'application/json; charset=utf-8' },
  { pattern: /^\/cards\/card\d{1,3}\.jpg$/, base: 'public', type: 'image/jpeg' },
  { pattern: /^\/fonts\/Stara-(Medium|SemiBold|Bold)\.otf$/, base: 'src/assets', type: 'font/otf' },
];

function serveSiteFile(root, relative, res) {
  const known = SITE_FILES.find((entry) => entry.pattern.test(relative));
  if (!known) throw new ForgeError('Not found.', { status: 404 });
  let data;
  try {
    data = fs.readFileSync(path.join(root, known.base, relative));
  } catch {
    throw new ForgeError('Not found.', { status: 404 });
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', known.type);
  res.setHeader('Content-Length', data.length);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(data);
}

function hostnameOf(hostHeader) {
  const host = String(hostHeader || '').toLowerCase();
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
}

export function createForgeHandler({ root }) {
  const token = crypto.randomBytes(24).toString('hex');
  let job = null;

  const publicJob = (current) =>
    current && {
      id: current.id,
      step: current.step,
      state: current.state,
      log: current.log,
      result: current.result || null,
      error: current.error || null,
      startedAt: current.startedAt,
      finishedAt: current.finishedAt || null,
    };

  const startJob = (step, body) => {
    if (job && job.state === 'running') {
      throw new ForgeError(`Another step is still running (${job.step}). Wait for it to finish.`, { status: 409 });
    }
    const current = { id: crypto.randomUUID(), step, state: 'running', log: '', startedAt: Date.now() };
    job = current;
    const log = (text) => {
      current.log = `${current.log}${text}`.slice(-6000);
    };
    current.done = STEPS[step](root, body, log).then(
      (result) => {
        current.state = 'done';
        current.result = result;
        current.finishedAt = Date.now();
      },
      (error) => {
        current.state = 'error';
        current.error =
          error instanceof ForgeError
            ? { message: error.message, hint: error.hint }
            : { message: 'Something went wrong on the dev server.', hint: String(error && error.message ? error.message : error) };
        current.finishedAt = Date.now();
      },
    );
    return current;
  };

  return async function forgeHandler(req, res) {
    try {
      // Only this machine, only via a local host name (this also blocks DNS rebinding).
      if (!LOCAL_HOSTS.has(hostnameOf(req.headers.host))) {
        throw new ForgeError('The builder API only answers on localhost.', { status: 403 });
      }
      const fetchSite = req.headers['sec-fetch-site'];
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        throw new ForgeError('Cross-site requests are not allowed.', { status: 403 });
      }

      const url = new URL(req.url || '/', 'http://localhost');
      const route = url.pathname.replace(/^\/__forge/, '').replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && route === '/status') {
        const number = Number(url.searchParams.get('number'));
        const status = await readStatus(root, token, number);
        status.busy = job && job.state === 'running' ? { step: job.step } : null;
        send(res, 200, { ok: true, ...status });
        return;
      }

      if (req.method === 'GET' && route.startsWith('/site/')) {
        serveSiteFile(root, route.slice('/site'.length), res);
        return;
      }

      if (req.method === 'GET' && route === '/job') {
        const found = job && job.id === url.searchParams.get('id') ? job : null;
        if (!found) throw new ForgeError('That step is no longer tracked.', { status: 404 });
        send(res, 200, { ok: true, job: publicJob(found) });
        return;
      }

      if (req.method === 'POST' && route === '/run') {
        if (req.headers.origin) {
          let originHost = '';
          try {
            originHost = new URL(req.headers.origin).host;
          } catch {
            originHost = '';
          }
          if (originHost !== String(req.headers.host || '').toLowerCase()) {
            throw new ForgeError('Cross-origin requests are not allowed.', { status: 403 });
          }
        }
        if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
          throw new ForgeError('Send JSON.', { status: 415 });
        }
        const given = Buffer.from(String(req.headers['x-forge-token'] || ''));
        const expected = Buffer.from(token);
        if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
          throw new ForgeError('This page is out of date with the dev server. Reload it.', { status: 403 });
        }

        const body = await readBody(req);
        const step = String(body.step || '');
        if (!Object.prototype.hasOwnProperty.call(STEPS, step)) throw new ForgeError('Unknown step.', { status: 404 });

        const current = startJob(step, body);
        // Quick steps answer right away; long ones (push, deploy) are polled.
        await Promise.race([current.done, new Promise((resolve) => setTimeout(resolve, 900))]);
        send(res, 200, { ok: true, job: publicJob(current) });
        return;
      }

      throw new ForgeError('Not found.', { status: 404 });
    } catch (error) {
      if (error instanceof ForgeError) {
        send(res, error.status, { ok: false, error: error.message, hint: error.hint });
      } else {
        send(res, 500, { ok: false, error: 'The dev server could not handle that.', hint: String(error && error.message) });
      }
    }
  };
}

/** The site project named by FORGE_SITE, or why it cannot be used. */
function resolveSite(viteRoot, wanted) {
  const dir = path.resolve(viteRoot, wanted);
  let isFolder = false;
  try {
    isFolder = fs.statSync(dir).isDirectory();
  } catch {
    isFolder = false;
  }
  if (!isFolder) return { dir: null, problem: `FORGE_SITE (${wanted}) is not a folder.` };
  if (!fs.existsSync(path.join(dir, DECK_FILE))) {
    return { dir: null, problem: `FORGE_SITE (${dir}) has no ${DECK_FILE}. Point it at the site's project folder.` };
  }
  return { dir: realOrSelf(dir), problem: '' };
}

export default function cardForgePlugin(options = {}) {
  let site = { dir: null, problem: '' };
  return {
    name: 'card-forge-api',
    config(userConfig, { command, mode, isPreview }) {
      if (command === 'serve' && !isPreview) {
        const viteRoot = path.resolve(userConfig.root || process.cwd());
        const env = loadEnv(mode, userConfig.envDir ? path.resolve(viteRoot, userConfig.envDir) : viteRoot, 'FORGE_');
        const wanted = String(options.siteDir || process.env.FORGE_SITE || env.FORGE_SITE || '').trim();
        if (wanted) site = resolveSite(viteRoot, wanted);
      }
      // The page reads this to know whether the dev API (and the local copy of the deck) is there.
      return { define: { __FORGE_LOCAL__: JSON.stringify(Boolean(site.dir)) } };
    },
    configureServer(server) {
      const { logger } = server.config;
      if (site.problem) logger.warn(`  Card Forge: ${site.problem} Publish will give steps to do by hand.`);
      if (!site.dir) return;
      server.middlewares.use('/__forge', createForgeHandler({ root: site.dir }));
      logger.info(`  Card Forge: publishing to ${site.dir}`);
    },
  };
}
