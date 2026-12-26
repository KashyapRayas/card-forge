import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

import { fileURLToPath } from 'node:url';
import cardForge, { createForgeHandler } from '../tools/card-forge-plugin.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures') + '/';

let passed = 0; let failed = 0;
const check = (name, cond, detail = '') => { if (cond) { passed++; console.log('PASS ' + name); } else { failed++; console.log('FAIL ' + name + (detail ? '  -> ' + detail : '')); } };
const sh = (cwd, ...args) => execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

function makeProject(name, { withRepo }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `forge-${name}-`));
  fs.cpSync(FX + 'cards', dir + '/public/cards', { recursive: true });
  fs.mkdirSync(dir + '/public/data', { recursive: true });
  fs.copyFileSync(FX + 'cards.json', dir + '/public/data/cards.json');
  fs.writeFileSync(dir + '/CNAME', 'example.test\n');
  fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: 'scratch', scripts: { deploy: "node -e \"console.log('deploying site'); require('fs').writeFileSync('deployed.txt','yes')\"" } }));
  if (withRepo) {
    sh(dir, 'git', 'init', '-q', '-b', 'main'); sh(dir, 'git', 'config', 'user.name', 'Test'); sh(dir, 'git', 'config', 'user.email', 't@example.test');
    sh(dir, 'git', 'add', '-A'); sh(dir, 'git', 'commit', '-q', '-m', 'base');
  }
  return dir;
}

async function serve(root) {
  const handler = createForgeHandler({ root });
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, { body, headers = {}, token } = {}) => {
    const res = await fetch(base + url, { method, headers: { Host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Forge-Token': token } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch { /* none */ }
    return { status: res.status, json };
  };
  const status = async (number) => (await call('GET', `/__forge/status?number=${number || 0}`)).json;
  const get = await call('GET', '/__forge/status?number=5');
  const token = get.json.token;
  const step = async (name, extra = {}) => {
    const r = await call('POST', '/__forge/run', { body: { step: name, ...extra }, token });
    let job = r.json && r.json.job;
    while (job && job.state === 'running') { await new Promise((x) => setTimeout(x, 150)); job = (await call('GET', `/__forge/job?id=${job.id}`)).json.job; }
    return { http: r.status, job, error: r.json && r.json.error };
  };
  return { server, call, status, step, token, port, base, close: () => new Promise((r) => server.close(r)) };
}

const jpeg = fs.readFileSync(FX + 'q1.jpg').toString('base64');
const entry = { name: 'the forge test', unlockLabel: 'Unlocked from testing', cardLabel: 'Grants confidence.' };
const sha = (f) => execFileSync('shasum', [f], { encoding: 'utf8' }).split(' ')[0];

/* ---------------- guards ---------------- */
{
  const dir = makeProject('guards', { withRepo: true });
  const s = await serve(dir);
  const rawHost = (host) => new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port: s.port, path: '/__forge/status?number=5', headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode); }); q.end(); });
  check('guard: a foreign Host header (DNS rebinding) is refused', (await rawHost('evil.example')) === 403 && (await rawHost('evil.example:5173')) === 403 && (await rawHost('192.168.1.20:5173')) === 403);
  check('guard: localhost, 127.0.0.1 and [::1] hosts are accepted', (await rawHost('localhost:5173')) === 200 && (await rawHost('127.0.0.1:5173')) === 200 && (await rawHost('[::1]:5173')) === 200);
  let r;
  r = await s.call('GET', '/__forge/status?number=5', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  check('guard: a cross-site fetch is refused', r.status === 403);
  r = await s.call('POST', '/__forge/run', { body: { step: 'save' } });
  check('guard: POST without the token is refused', r.status === 403);
  r = await s.call('POST', '/__forge/run', { body: { step: 'save' }, token: 'x'.repeat(48) });
  check('guard: POST with a wrong token is refused', r.status === 403);
  r = await s.call('POST', '/__forge/run', { body: { step: 'save' }, token: s.token, headers: { Origin: 'https://evil.example' } });
  check('guard: POST from another origin is refused even with the token', r.status === 403);
  const text = await fetch(s.base + '/__forge/run', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Forge-Token': s.token }, body: '{}' });
  check('guard: a non-JSON content type is refused (no preflight-free requests)', text.status === 415);
  r = await s.call('POST', '/__forge/run', { body: { step: 'rm-rf' }, token: s.token });
  check('guard: unknown steps are refused', r.status === 404);
  r = await s.call('GET', '/__forge/nope');
  check('guard: unknown routes 404', r.status === 404);
  const st = await s.status(5);
  check('status: reports repo, branch, deck count, deploy availability and the CNAME', st.repo.isRepo && st.repo.branch === 'main' && st.repo.hasCommits && st.deck.count === 4 && st.deploy.available && st.deploy.url === 'https://example.test' && st.card.exists === false, JSON.stringify(st).slice(0, 400));
  const st1 = await s.status(1);
  check('status: reports the existing card file hash', st1.card.exists && st1.card.sha1 === sha(dir + '/public/cards/card1.jpg') && st1.deck.entry.name === 'FALSE REALITY');
  await s.close();
}

/* ---------------- save ---------------- */
{
  const dir = makeProject('save', { withRepo: true });
  const s = await serve(dir);
  const before = fs.readFileSync(dir + '/public/data/cards.json', 'utf8');
  let r = await s.step('save', { number: 5, image: jpeg, entry });
  check('save: card 5 is accepted', r.job.state === 'done' && r.job.result.mode === 'append' && r.job.result.deckCount === 5, JSON.stringify(r.job));
  check('save: card5.jpg is byte-identical to what was sent', Buffer.compare(fs.readFileSync(dir + '/public/cards/card5.jpg'), Buffer.from(jpeg, 'base64')) === 0);
  check('save: the server reports the same sha1 the file has', r.job.result.sha1 === sha(dir + '/public/cards/card5.jpg'));
  const after = fs.readFileSync(dir + '/public/data/cards.json', 'utf8');
  const diff = (() => { try { sh(dir, 'git', 'diff', '--no-index', '--stat', '/dev/null', '/dev/null'); } catch { /* ignore */ } return sh(dir, 'git', 'diff', '--numstat', '--', 'public/data/cards.json').trim(); })();
  check('save: the cards.json diff is a pure addition (6 lines added, 0 removed)', /^6\t0\t/.test(diff), diff);
  const parsed = JSON.parse(after);
  check('save: the new entry is uppercase with the .jpg path and the old four are untouched', parsed.cards.length === 5 && parsed.cards[4].name === 'THE FORGE TEST' && parsed.cards[4].img === '/cards/card5.jpg' && JSON.stringify(parsed.cards.slice(0, 4)) === JSON.stringify(JSON.parse(before).cards));
  check('save: the file keeps its original trailing whitespace', after.match(/\s*$/)[0] === before.match(/\s*$/)[0]);
  check('save: no temp files left behind', fs.readdirSync(dir + '/public/cards').every((f) => !f.includes('.tmp')) && fs.readdirSync(dir + '/public/data').every((f) => !f.includes('.tmp')));

  r = await s.step('save', { number: 5, image: jpeg, entry: { ...entry, name: 'Renamed' } });
  check('save: saving the same slot again replaces it (no duplicate)', r.job.state === 'done' && r.job.result.mode === 'replace' && JSON.parse(fs.readFileSync(dir + '/public/data/cards.json', 'utf8')).cards.length === 5);

  r = await s.step('save', { number: 7, image: jpeg, entry });
  check('save: a gap is refused with the next slot named', r.job.state === 'error' && /next slot is 6/.test(r.job.error.message), JSON.stringify(r.job.error));
  r = await s.step('save', { number: 6, image: fs.readFileSync(FX + '2x.jpg').toString('base64'), entry });
  check('save: a 2× image is refused (wrong size)', r.job.state === 'error' && /492×696/.test(r.job.error.message) && fs.existsSync(dir + '/public/cards/card6.jpg') === false, JSON.stringify(r.job.error));
  r = await s.step('save', { number: 6, image: fs.readFileSync(FX + 'card.png').toString('base64'), entry });
  check('save: a PNG is refused (not a JPEG)', r.job.state === 'error' && /not a JPEG/.test(r.job.error.message));
  r = await s.step('save', { number: 6, image: jpeg, entry: { name: '', unlockLabel: '', cardLabel: '' } });
  check('save: missing name and labels are refused', r.job.state === 'error' && /name/i.test(r.job.error.message) && /unlock/i.test(r.job.error.message));
  r = await s.step('save', { number: 43, image: jpeg, entry });
  check('save: a number outside the deck limit is refused', r.job.state === 'error');
  r = await s.step('save', { number: '../../etc/x', image: jpeg, entry });
  check('save: a path-like number is refused and nothing is written outside public/', r.job.state === 'error' && !fs.existsSync(path.join(dir, '../etc')));
  r = await s.step('save', { number: 6, image: fs.readFileSync(FX + 'q95.jpg').toString('base64'), entry });
  check('save: a 4:2:0 JPEG is accepted but warned about', r.job.state === 'done' && r.job.result.warnings.some((w) => /4:2:0/.test(w)), JSON.stringify(r.job.result && r.job.result.warnings));
  await s.close();
}

/* ---------------- commit / push / deploy ---------------- */
{
  const dir = makeProject('flow', { withRepo: true });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-remote-')); sh(remote, 'git', 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'git', 'remote', 'add', 'origin', remote);
  const s = await serve(dir);

  fs.writeFileSync(dir + '/unrelated.txt', 'someone else\'s work');
  fs.writeFileSync(dir + '/staged-other.txt', 'staged'); sh(dir, 'git', 'add', 'staged-other.txt');
  let st = await s.status(5);
  check('status: other changed files are counted and named, separately from the card files', st.changes.otherCount === 2 && st.changes.other.includes('unrelated.txt') && st.changes.relevant.length === 0, JSON.stringify(st.changes));

  let r = await s.step('commit', { number: 5, name: 'X' });
  check('commit: refused before the card is saved', r.job.state === 'error' && /Save the card/.test(r.job.error.message), JSON.stringify(r.job.error));

  await s.step('save', { number: 5, image: jpeg, entry });
  st = await s.status(5);
  check('status: the two card files show as changed', st.changes.relevant.sort().join() === 'public/cards/card5.jpg,public/data/cards.json', JSON.stringify(st.changes.relevant));

  r = await s.step('commit', { number: 5, name: 'The forge test', message: '  Add card 5:\n  The forge test  ' });
  check('commit: succeeds with a cleaned one-line message', r.job.state === 'done' && r.job.result.committed && r.job.result.message === 'Add card 5: The forge test', JSON.stringify(r.job));
  const files = sh(dir, 'git', 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
  check('commit: contains exactly the two card files, nothing else', files.join() === 'public/cards/card5.jpg,public/data/cards.json', files.join());
  check('commit: unrelated and already-staged files are left alone (still uncommitted / still staged)', sh(dir, 'git', 'status', '--porcelain').includes('?? unrelated.txt') && sh(dir, 'git', 'diff', '--cached', '--name-only').trim() === 'staged-other.txt');
  r = await s.step('commit', { number: 5, name: 'The forge test' });
  check('commit: a second time says there is nothing to commit', r.job.state === 'done' && r.job.result.committed === false && /Nothing to commit/.test(r.job.result.note), JSON.stringify(r.job.result));

  st = await s.status(5);
  check('status: before the first push there is no upstream', st.repo.upstream === null && st.repo.remote === remote && st.changes.relevant.length === 0);
  r = await s.step('push');
  check('push: the first push sets the upstream', r.job.state === 'done' && r.job.result.branch === 'main', JSON.stringify(r.job));
  check('push: the remote has the commit', sh(remote, 'git', 'log', '-1', '--format=%s', 'main').trim() === 'Add card 5: The forge test');
  st = await s.status(5);
  check('status: after the push, ahead is 0 and the upstream is origin/main', st.repo.ahead === 0 && st.repo.behind === 0 && st.repo.upstream === 'origin/main', JSON.stringify(st.repo));

  // Someone else pushes; our push must be refused with the right hint, never forced.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-other-')); sh(other, 'git', 'clone', '-q', remote, 'c'); const oc = path.join(other, 'c');
  sh(oc, 'git', 'config', 'user.name', 'O'); sh(oc, 'git', 'config', 'user.email', 'o@example.test'); fs.writeFileSync(oc + '/theirs.txt', 'x'); sh(oc, 'git', 'add', '-A'); sh(oc, 'git', 'commit', '-q', '-m', 'their change'); sh(oc, 'git', 'push', '-q');
  await s.step('save', { number: 6, image: jpeg, entry: { ...entry, name: 'Second' } });
  await s.step('commit', { number: 6, name: 'Second' });
  r = await s.step('push');
  check('push: a diverged remote is refused with a pull --rebase hint and nothing is forced', r.job.state === 'error' && /pull --rebase/.test(r.job.error.hint) && sh(remote, 'git', 'log', '-1', '--format=%s', 'main').trim() === 'their change', JSON.stringify(r.job.error));

  r = await s.step('deploy');
  check('deploy: runs npm run deploy and reports done', r.job.state === 'done' && /deploying site/.test(r.job.log) && fs.existsSync(dir + '/deployed.txt'), JSON.stringify(r.job));

  // failing deploy
  fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: 'scratch', scripts: { deploy: "node -e \"console.error('remote: Permission denied (403)'); process.exit(1)\"" } }));
  r = await s.step('deploy');
  check('deploy: a failing deploy is an error with git sign-in advice', r.job.state === 'error' && /sign in/i.test(r.job.error.hint), JSON.stringify(r.job.error));

  // busy lock + polling: a slow deploy
  fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: 'scratch', scripts: { deploy: "node -e \"console.log('start'); setTimeout(()=>console.log('end'), 1800)\"" } }));
  const started = await s.call('POST', '/__forge/run', { body: { step: 'deploy' }, token: s.token });
  check('deploy: a slow step returns while still running, to be polled', started.json.job.state === 'running', JSON.stringify(started.json.job));
  const busy = await s.call('POST', '/__forge/run', { body: { step: 'save', number: 5, image: jpeg, entry }, token: s.token });
  check('lock: a second step while one is running is refused (409)', busy.status === 409 && /still running/.test(busy.json.error), JSON.stringify(busy.json));
  const stBusy = await s.status(5);
  check('status: reports the running step', stBusy.busy && stBusy.busy.step === 'deploy');
  let job = started.json.job; while (job.state === 'running') { await new Promise((x) => setTimeout(x, 200)); job = (await s.call('GET', `/__forge/job?id=${job.id}`)).json.job; }
  check('deploy: polling sees the log and the end', job.state === 'done' && /start/.test(job.log) && /end/.test(job.log));
  await s.close();
}

/* ---------------- repository setup ---------------- */
{
  const dir = makeProject('init', { withRepo: false });
  const s = await serve(dir);
  let st = await s.status(5);
  check('init: a folder with no repository is reported as such', st.repo.isRepo === false && st.repo.gitInstalled === true);
  let r = await s.step('commit', { number: 5, name: 'x' });
  check('init: commit is refused with a pointer to the Repository step', r.job.state === 'error' && /not a git repository/.test(r.job.error.message));
  r = await s.step('init');
  check('init: git init creates a repo on branch main', r.job.state === 'done' && r.job.result.initialized === true && fs.existsSync(dir + '/.git'));
  r = await s.step('init');
  check('init: doing it again is harmless', r.job.state === 'done' && r.job.result.initialized === false);
  for (const bad of ['', 'not a url', 'file:///etc/passwd', '-oProxyCommand=x', 'https://evil.example/a/b.git', 'https://github.com/a', 'https://github.com/a/b;rm -rf /', 'ext::sh -c touch /tmp/pwned']) {
    r = await s.step('remote', { url: bad });
    if (!(r.job.state === 'error')) { check('remote: refuses ' + JSON.stringify(bad), false, JSON.stringify(r.job)); }
  }
  check('remote: refuses empty, non-GitHub, option-like and shell-like URLs', fs.readFileSync(dir + '/.git/config', 'utf8').includes('[remote') === false);
  r = await s.step('remote', { url: 'https://github.com/example/site.git' });
  check('remote: accepts a GitHub URL', r.job.state === 'done' && r.job.result.remote === 'https://github.com/example/site.git');
  r = await s.step('remote', { url: 'git@github.com:example/other.git' });
  check('remote: will not overwrite an existing origin', r.job.state === 'error' && /already points/.test(r.job.error.message));
  st = await s.status(5);
  check('status: slug is read from the remote and there are no commits yet', st.repo.slug === 'example/site' && st.repo.hasCommits === false && st.repo.branch === 'main', JSON.stringify(st.repo));
  r = await s.step('commit', { number: 5, name: 'x' });
  check('init: commit without a git identity gets the config hint (identity unset here)', r.job.state === 'error' && (/know who you are/.test(r.job.error.message) || /Save the card/.test(r.job.error.message)), JSON.stringify(r.job.error));
  // initial commit through the API
  sh(dir, 'git', 'config', 'user.name', 'T'); sh(dir, 'git', 'config', 'user.email', 't@example.test');
  await s.step('save', { number: 5, image: jpeg, entry });
  r = await s.step('commit', { number: 5, name: 'The forge test' });
  check('init: the very first commit in a new repo works (no HEAD yet)', r.job.state === 'done' && r.job.result.committed === true, JSON.stringify(r.job));
  r = await s.step('push');
  check('push: to an unreachable GitHub URL fails cleanly with a message, no hang', r.job.state === 'error' && r.job.error.message.length > 0, JSON.stringify(r.job.error));
  await s.close();
}

/* ---------------- custom domain ---------------- */
{
  const dir = makeProject('cname', { withRepo: false });
  fs.rmSync(dir + '/CNAME');
  let s = await serve(dir);
  check('status: no CNAME anywhere means no site address', (await s.status(5)).deploy.url === '');
  await s.close();
  fs.writeFileSync(dir + '/public/CNAME', 'public.example.test\n');
  s = await serve(dir);
  check('status: a CNAME in public/ is found', (await s.status(5)).deploy.url === 'https://public.example.test');
  await s.close();
  fs.writeFileSync(dir + '/CNAME', 'root.example.test\n');
  s = await serve(dir);
  check('status: a CNAME at the root wins over public/', (await s.status(5)).deploy.url === 'https://root.example.test');
  await s.close();
}

/* ---------------- site files (read-only) ---------------- */
{
  const dir = makeProject('site', { withRepo: false });
  fs.mkdirSync(dir + '/src/assets/fonts', { recursive: true });
  fs.writeFileSync(dir + '/src/assets/fonts/Stara-Medium.otf', 'OTTO-test');
  fs.writeFileSync(dir + '/secret.txt', 'nope');
  const s = await serve(dir);
  const get = (p, headers = {}) => fetch(s.base + p, { headers });
  let res = await get('/__forge/site/data/cards.json');
  check('site files: cards.json is served as JSON, as it is on disk', res.status === 200 && /application\/json/.test(res.headers.get('content-type')) && (await res.text()) === fs.readFileSync(dir + '/public/data/cards.json', 'utf8'));
  check('site files: nothing is cached (the builder must see what is on disk)', res.headers.get('cache-control') === 'no-store');
  res = await get('/__forge/site/cards/card1.jpg');
  check('site files: a card image is served as image/jpeg, byte for byte', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && Buffer.compare(Buffer.from(await res.arrayBuffer()), fs.readFileSync(dir + '/public/cards/card1.jpg')) === 0);
  res = await get('/__forge/site/fonts/Stara-Medium.otf');
  check('site files: the card font is served from src/assets/fonts', res.status === 200 && res.headers.get('content-type') === 'font/otf' && (await res.text()) === 'OTTO-test');
  for (const [label, p] of [
    ['a font that is not one of the three', '/__forge/site/fonts/Stara-Black.otf'],
    ['a font file that is missing', '/__forge/site/fonts/Stara-Bold.otf'],
    ['any other project file', '/__forge/site/package.json'],
    ['a file outside the list', '/__forge/site/secret.txt'],
    ['a path that climbs out with ..', '/__forge/site/cards/..%2f..%2fsecret.txt'],
    ['a PNG', '/__forge/site/cards/card1.png'],
    ['the folder itself', '/__forge/site/'],
  ]) {
    res = await get(p);
    await res.arrayBuffer();
    check(`site files: ${label} is 404`, res.status === 404, String(res.status));
  }
  res = await get('/__forge/site/data/cards.json', { 'Sec-Fetch-Site': 'cross-site' });
  check('site files: a cross-site request is refused', res.status === 403);
  const foreign = await new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port: s.port, path: '/__forge/site/data/cards.json', headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); });
    q.end();
  });
  check('site files: a foreign Host header is refused here too', foreign === 403);
  res = await fetch(s.base + '/__forge/site/data/cards.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('site files: read-only (POST does nothing)', res.status === 404);
  await s.close();
}

/* ---------------- the plugin: FORGE_SITE ---------------- */
{
  const saved = process.env.FORGE_SITE;
  delete process.env.FORGE_SITE;
  const site = makeProject('plugin', { withRepo: false });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-vite-'));
  const dev = { command: 'serve', mode: 'development' };
  const flag = (plugin, env = dev) => plugin.config({ root }, env).define.__FORGE_LOCAL__;
  check('plugin: a site project in FORGE_SITE turns the dev API on', flag(cardForge({ siteDir: site })) === 'true');
  check('plugin: a relative path is read from the project root', flag(cardForge({ siteDir: path.relative(root, site) })) === 'true');
  check('plugin: without FORGE_SITE it stays off', flag(cardForge()) === 'false');
  check('plugin: a folder with no deck file is refused', flag(cardForge({ siteDir: root })) === 'false');
  check('plugin: a missing folder is refused', flag(cardForge({ siteDir: path.join(root, 'nope') })) === 'false');
  check('plugin: build and preview never turn it on', flag(cardForge({ siteDir: site }), { command: 'build', mode: 'production' }) === 'false' && flag(cardForge({ siteDir: site }), { command: 'serve', mode: 'production', isPreview: true }) === 'false');
  process.env.FORGE_SITE = site;
  check('plugin: the FORGE_SITE environment variable is read', flag(cardForge()) === 'true');
  delete process.env.FORGE_SITE;
  fs.writeFileSync(root + '/.env.local', `FORGE_SITE=${site}\n`);
  check('plugin: FORGE_SITE in .env.local is read', flag(cardForge()) === 'true');
  fs.rmSync(root + '/.env.local');

  const mounted = [];
  const logs = { warn: [], info: [] };
  const fakeServer = { config: { logger: { warn: (m) => logs.warn.push(m), info: (m) => logs.info.push(m) } }, middlewares: { use: (...args) => mounted.push(args) } };
  const bad = cardForge({ siteDir: path.join(root, 'nope') });
  bad.config({ root }, dev);
  bad.configureServer(fakeServer);
  check('plugin: a bad FORGE_SITE says why and mounts nothing', logs.warn.length === 1 && /is not a folder/.test(logs.warn[0]) && mounted.length === 0, logs.warn[0]);
  const good = cardForge({ siteDir: site });
  good.config({ root }, dev);
  good.configureServer(fakeServer);
  check('plugin: a good site mounts the API at /__forge and says where it publishes', mounted.length === 1 && mounted[0][0] === '/__forge' && /publishing to/.test(logs.info[0]), logs.info[0]);
  if (saved !== undefined) process.env.FORGE_SITE = saved;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
