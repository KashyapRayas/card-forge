import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readJpegInfo } from './jpegInfo.js';
import {
  SITE_IMAGE,
  cardFileName,
  cardRepoPath,
  cleanCommitMessage,
  defaultCommitMessage,
  entryProblems,
  renderDeckFile,
  upsertCard,
  DECK_FILE,
} from './deckFile.js';
import { getForgeStatus, runForgeStep, followJob } from './forgeApi.js';
import { CopyIcon, DownloadIcon, ExternalIcon, StatusIcon } from './icons.jsx';
import { siteUrl as siteFileUrl } from './site.js';

// What was deployed in this tab, so reopening the dialog still shows the last step as done.
const deployedMarks = new Map();

const Kbd = ({ children }) => <kbd className="kbd">{children}</kbd>;

const KB = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return window.btoa(text);
}

async function sha1Hex(bytes) {
  if (!window.crypto || !window.crypto.subtle) return '';
  const digest = await window.crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const sameEntry = (a, b) =>
  Boolean(a && b) &&
  a.name === b.name &&
  a.img === b.img &&
  a.unlockLabel === b.unlockLabel &&
  a.cardLabel === b.cardLabel;

/** The same four commands the buttons run, for a terminal. Quotes are stripped so it is safe to paste. */
function terminalCommands(number, message, branch) {
  const safe = message.replace(/["`$\\]/g, '');
  return [
    `git add ${cardRepoPath(number)} ${DECK_FILE}`,
    `git commit -m "${safe}"`,
    `git push origin ${branch || 'main'}`,
    'npm run deploy',
  ].join('\n');
}

function Check({ level, title, detail, children }) {
  return (
    <li className="pub-check" data-level={level}>
      <StatusIcon kind={level === 'ok' ? 'ok' : level === 'warn' ? 'warn' : 'error'} size={14} />
      <div className="pub-check-text">
        <span className="pub-check-title">{title}</span>
        {detail ? <span className="pub-check-detail">{detail}</span> : null}
      </div>
      {children}
    </li>
  );
}

function Step({ phase, title, detail, action, children, id }) {
  const icon = phase === 'done' ? 'done' : phase === 'running' ? 'running' : phase === 'error' ? 'error' : 'todo';
  return (
    <li className="pub-step" data-phase={phase} id={id}>
      <StatusIcon kind={icon} size={16} />
      <div className="pub-step-body">
        <span className="pub-step-title">{title}</span>
        {detail ? <span className="pub-step-detail">{detail}</span> : null}
        {children}
      </div>
      {action ? <div className="pub-step-action">{action}</div> : null}
    </li>
  );
}

function Failure({ job }) {
  if (!job || !job.error) return null;
  return (
    <div className="pub-alert" role="alert">
      <strong>{job.error.message}</strong>
      {job.error.hint ? <span>{job.error.hint}</span> : null}
    </div>
  );
}

export default function PublishDialog({
  number,
  name,
  entry,
  hasArtwork,
  fontOutcome,
  snapshot,
  deckMeta,
  modalRef,
  renderFile,
  onClose,
  onDeckChanged,
  onUseNumber,
  onFixField,
  onNextCard,
  copyText,
  showToast,
}) {
  const alive = useRef(true);
  const [image, setImage] = useState({ phase: 'rendering' });
  const [forge, setForge] = useState(undefined); // undefined: asking, null: not available
  const [steps, setSteps] = useState({});
  const [message, setMessage] = useState(() => defaultCommitMessage(number, name, snapshot.kind === 'replace'));
  const [remoteUrl, setRemoteUrl] = useState('');
  const [armed, setArmed] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [deployedNow, setDeployedNow] = useState(false);

  const fileName = cardFileName(number);
  const problems = useMemo(() => entryProblems(entry), [entry]);
  const markKey = `${number}:${image.sha1 || ''}`;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /* ---- the image that would be published, checked from its real bytes ---- */
  useEffect(() => {
    let url = '';
    let cancelled = false;
    renderFile()
      .then(async (file) => {
        const info = readJpegInfo(file.bytes);
        const sha1 = await sha1Hex(file.bytes);
        url = URL.createObjectURL(file.blob);
        if (!cancelled) setImage({ phase: 'ready', blob: file.blob, bytes: file.bytes, info, sha1, url });
      })
      .catch(() => {
        if (!cancelled) setImage({ phase: 'error' });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [renderFile]);

  /* ---- is the dev server's API there? ---- */
  const refresh = useCallback(async () => {
    const next = await getForgeStatus(number);
    if (alive.current) setForge(next);
    return next;
  }, [number]);

  useEffect(() => {
    let cancelled = false;
    getForgeStatus(number).then((next) => {
      if (!cancelled) setForge(next);
    });
    return () => {
      cancelled = true;
    };
  }, [number]);

  // A step started before the dialog was closed may still be running on the server.
  const busyStep = forge && forge.busy ? forge.busy.step : null;
  useEffect(() => {
    if (!busyStep) return undefined;
    const timer = window.setInterval(() => {
      refresh();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [busyStep, refresh]);

  /* ---- keyboard: Esc closes, Tab stays inside ----
     On the window, not on the dialog: when the button you just used turns off, focus falls back to
     the page, and the dialog would stop hearing the keyboard. */
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      const root = modalRef.current;
      if (event.key !== 'Tab' || !root) return;
      const items = [...root.querySelectorAll('button:not(:disabled), input:not(:disabled), a[href], summary')].filter(
        (item) => item.getClientRects().length > 0,
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = root.contains(active) && active !== root;
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, modalRef]);

  useEffect(() => {
    if (modalRef.current) modalRef.current.focus({ preventScroll: true });
  }, [modalRef]);

  /* ---- the checklist ---- */
  const imageInfo = image.phase === 'ready' ? image.info : null;
  const imageOk =
    imageInfo &&
    imageInfo.ok &&
    imageInfo.width === SITE_IMAGE.width &&
    imageInfo.height === SITE_IMAGE.height &&
    image.bytes.length <= SITE_IMAGE.maxBytes;
  const subsamplingOk = imageInfo && imageInfo.ok && imageInfo.sampling === SITE_IMAGE.sampling;

  const nameProblem = problems.find((p) => p.field === 'name');
  const labelProblems = problems.filter((p) => p.field !== 'name');

  const checks = [];
  checks.push(
    hasArtwork
      ? { id: 'art', level: 'ok', title: 'Artwork', detail: 'Dots are painted.' }
      : { id: 'art', level: 'warn', title: 'No dots painted yet', detail: 'The card will show only its texture.' },
  );
  if (fontOutcome && !fontOutcome.ok) {
    checks.push({
      id: 'font',
      level: 'error',
      title: 'Card type',
      detail: `${fontOutcome.reason} Without Stara the text would not match the other cards. Check your connection and reload.`,
    });
  } else if (fontOutcome) {
    checks.push({ id: 'font', level: 'ok', title: 'Card type', detail: `Stara, from ${fontOutcome.source}.` });
  }
  checks.push(
    nameProblem
      ? { id: 'name', level: 'error', title: 'Name', detail: nameProblem.message, fix: 'card-name' }
      : { id: 'name', level: 'ok', title: 'Name', detail: entry.name },
  );
  checks.push(
    labelProblems.length
      ? {
          id: 'labels',
          level: 'error',
          title: 'Labels',
          detail: labelProblems.map((p) => p.message).join(' '),
          fix: labelProblems[0].field === 'unlockLabel' ? 'unlock-label' : 'card-label',
        }
      : { id: 'labels', level: 'ok', title: 'Labels', detail: 'Unlock label and card label are set.' },
  );
  if (snapshot.kind === 'gap') {
    checks.push({
      id: 'slot',
      level: 'error',
      title: 'Slot',
      detail: snapshot.text,
      useNumber: snapshot.suggest,
    });
  } else if (snapshot.kind === 'replace') {
    checks.push({ id: 'slot', level: 'ok', title: 'Slot', detail: `${snapshot.text}. The old image is overwritten.` });
  } else {
    checks.push({ id: 'slot', level: 'ok', title: 'Slot', detail: snapshot.text });
  }
  if (image.phase === 'rendering') {
    checks.push({ id: 'image', level: 'warn', title: 'Image', detail: 'Rendering…' });
  } else if (image.phase === 'error') {
    checks.push({ id: 'image', level: 'error', title: 'Image', detail: 'Could not render the card. Try again.' });
  } else if (!imageOk) {
    const reason = imageInfo && !imageInfo.ok ? imageInfo.reason : `It came out ${imageInfo.width}×${imageInfo.height}.`;
    checks.push({ id: 'image', level: 'error', title: 'Image', detail: `${fileName} is not a ${SITE_IMAGE.width}×${SITE_IMAGE.height} JPEG. ${reason}` });
  } else if (!subsamplingOk) {
    checks.push({
      id: 'image',
      level: 'warn',
      title: 'Image',
      detail: `${fileName} · JPEG · ${imageInfo.width}×${imageInfo.height} · ${KB(image.bytes.length)}. This browser used ${imageInfo.sampling} color, so dot edges may look softer than the other cards. Chrome matches them exactly.`,
    });
  } else {
    checks.push({
      id: 'image',
      level: 'ok',
      title: 'Image',
      detail: `${fileName} · JPEG · ${imageInfo.width}×${imageInfo.height} · ${imageInfo.sampling} · ${KB(image.bytes.length)}`,
    });
  }
  const blocked = checks.some((check) => check.level === 'error');

  /* ---- steps (dev server) ---- */
  const repo = forge ? forge.repo : null;
  const repoReady = Boolean(repo && repo.isRepo && repo.remote);
  // owner/name for GitHub; for anything else (a local path, another host) just the last part.
  const remoteLabel = repo && repo.remote ? repo.slug || repo.remote.replace(/\/+$/, '').split(/[/:]/).pop() : '';
  const savedOnDisk = Boolean(
    forge && forge.card.exists && image.sha1 && forge.card.sha1 === image.sha1 && sameEntry(forge.deck.entry, entry),
  );
  const committed = Boolean(savedOnDisk && repo && repo.isRepo && repo.hasCommits && forge.changes.relevant.length === 0);
  const pushed = Boolean(committed && repo.upstream && repo.ahead === 0);
  const deployed = deployedNow || deployedMarks.has(markKey);
  const running = Object.values(steps).some((step) => step.phase === 'running') || Boolean(busyStep);

  const execute = useCallback(
    async (step, payload) => {
      setArmed(false);
      setSteps((current) => ({ ...current, [step]: { phase: 'running', job: null } }));
      const first = await runForgeStep(step, payload);
      const last = await followJob(first, (job) => {
        if (!alive.current) return;
        setSteps((current) => ({ ...current, [step]: { phase: job.state === 'running' ? 'running' : job.state, job } }));
      });
      if (alive.current) await refresh();
      // The button that was just used is now off; hand focus to the next thing to do.
      window.setTimeout(() => {
        const root = modalRef.current;
        if (!root || !alive.current) return;
        const active = document.activeElement;
        if (active && active !== document.body && active !== root && !active.disabled && root.contains(active)) return;
        const next =
          root.querySelector('.pub-step .btn.primary:not(:disabled)') ||
          root.querySelector('.pub-step .btn:not(:disabled), .pub-step input:not(:disabled)');
        (next || root).focus();
      }, 80);
      return last;
    },
    [refresh, modalRef],
  );

  const doSave = async () => {
    const job = await execute('save', { number, image: toBase64(image.bytes), entry });
    if (job.state === 'done') {
      await onDeckChanged();
      showToast(`${fileName} saved to the site files`);
    }
  };
  const doCommit = async () => {
    const job = await execute('commit', { number, name: entry.name, message: cleanCommitMessage(message, defaultCommitMessage(number, entry.name, snapshot.kind === 'replace')), replacing: snapshot.kind === 'replace' });
    return job;
  };
  const doPush = () => execute('push');
  const doDeploy = async () => {
    const job = await execute('deploy');
    if (job.state === 'done') {
      deployedMarks.set(markKey, Date.now());
      if (alive.current) setDeployedNow(true);
    }
  };
  const doInit = () => execute('init');
  const doRemote = () => execute('remote', { url: remoteUrl });

  const phaseOf = (step, done) => {
    const state = steps[step];
    if (state && state.phase === 'running') return 'running';
    if (busyStep === step) return 'running';
    if (state && state.phase === 'error') return 'error';
    return done ? 'done' : 'todo';
  };

  /* ---- manual mode (no dev API) ---- */
  const deckText = useMemo(() => {
    if (!Array.isArray(deckMeta)) return null;
    try {
      const next = upsertCard({ cards: deckMeta }, number, entry);
      return renderDeckFile(next.deck).text;
    } catch {
      return null;
    }
  }, [deckMeta, number, entry]);

  const commands = useMemo(
    () => terminalCommands(number, cleanCommitMessage(message, defaultCommitMessage(number, entry.name, snapshot.kind === 'replace')), repo && repo.branch),
    [number, message, entry.name, snapshot.kind, repo],
  );

  const copy = async (text, label) => {
    const ok = await copyText(text);
    showToast(ok ? `${label} copied` : 'Copy was blocked by the browser');
  };

  const download = () => {
    if (image.phase !== 'ready') return;
    const link = document.createElement('a');
    link.href = image.url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast(`${fileName} downloaded`);
  };

  const downloadDeck = () => {
    if (!deckText) return;
    const url = URL.createObjectURL(new Blob([deckText], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'cards.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('cards.json downloaded');
  };

  /* ---- render helpers ---- */
  const liveUrl = snapshot.kind === 'replace' ? siteFileUrl(`/cards/${fileName}`) : '';
  const siteUrl = forge && forge.deploy ? forge.deploy.url : '';
  const otherCount = forge ? forge.changes.otherCount : 0;
  const isDev = Boolean(forge);

  const saveHint = blocked ? 'Fix the items marked above first.' : '';
  const stepsReady = isDev && image.phase === 'ready';

  return (
    <div
      className="overlay modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal publish"
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        ref={modalRef}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2 id="publish-title" className="modal-title">
            Publish card {number}
            <span className="modal-sub">{entry.name || 'Untitled'}</span>
          </h2>
          <button type="button" className="btn ghost" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>

        <div className="modal-body pub-body">
          {/* --------------------------- preflight ---------------------------- */}
          <div className="pub-top">
            <div className="pub-figs">
              {liveUrl ? (
                <figure className="pub-fig">
                  <img src={`${liveUrl}?v=${snapshot.stamp}`} alt={`Card ${number} as it is on the site now`} width="104" height="147" />
                  <figcaption>On the site now</figcaption>
                </figure>
              ) : null}
              <figure className="pub-fig">
                {image.phase === 'ready' ? (
                  <img src={image.url} alt={`Card ${number} as it will be published`} width="104" height="147" />
                ) : (
                  <span className="pub-fig-empty" aria-hidden="true" />
                )}
                <figcaption>{liveUrl ? 'New' : 'Will be published'}</figcaption>
              </figure>
            </div>

            <ul className="pub-checks" aria-label="Before you publish">
              {checks.map((check) => (
                <Check key={check.id} level={check.level} title={check.title} detail={check.detail}>
                  {check.fix ? (
                    <button type="button" className="btn small" onClick={() => onFixField(check.fix)}>
                      Fix
                    </button>
                  ) : null}
                  {check.useNumber ? (
                    <button type="button" className="btn small" onClick={() => onUseNumber(check.useNumber)}>
                      Use {check.useNumber}
                    </button>
                  ) : null}
                </Check>
              ))}
            </ul>
          </div>

          {/* ---------------------- dev server: do it here --------------------- */}
          {forge === undefined ? (
            <p className="pub-note">Checking the project…</p>
          ) : isDev ? (
            <div className="pub-steps">
              <div className="pub-steps-head">
                <span className="sec-title">Steps</span>
                <span className="pub-context">
                  {repoReady ? `${remoteLabel} · ${repo.branch || 'no branch'}` : forge.project}
                </span>
              </div>
              <ol className="pub-list">
                {!repo.gitInstalled ? (
                  <Step phase="error" title="Git is not installed" detail="Install git, then reload this page." />
                ) : repo.nestedIn ? (
                  <Step
                    phase="error"
                    title="This folder is inside another repository"
                    detail={`${repo.nestedIn}. Set FORGE_SITE to the root of the site project.`}
                  />
                ) : !repo.isRepo ? (
                  <Step
                    phase={phaseOf('init', false)}
                    title="Set up the repository"
                    detail="This project folder is not a git repository yet."
                    action={
                      <button type="button" className="btn" data-step="init" onClick={doInit} disabled={running}>
                        Initialize repository
                      </button>
                    }
                  >
                    <Failure job={steps.init && steps.init.job} />
                  </Step>
                ) : !repo.remote ? (
                  <Step
                    phase={phaseOf('remote', false)}
                    title="Connect GitHub"
                    detail="Paste the repository's URL so commits have somewhere to go."
                    action={
                      <button type="button" className="btn" data-step="remote" onClick={doRemote} disabled={running || !remoteUrl.trim()}>
                        Connect
                      </button>
                    }
                  >
                    <input
                      className="input pub-input"
                      type="text"
                      inputMode="url"
                      value={remoteUrl}
                      onChange={(event) => setRemoteUrl(event.target.value)}
                      placeholder="https://github.com/you/site.git"
                      aria-label="GitHub repository URL"
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <Failure job={steps.remote && steps.remote.job} />
                  </Step>
                ) : null}

                <Step
                  id="step-save"
                  phase={phaseOf('save', savedOnDisk)}
                  title="Save to the site files"
                  detail={
                    savedOnDisk
                      ? `${cardRepoPath(number)} and ${DECK_FILE} already match this card.`
                      : `Writes ${cardRepoPath(number)} and updates ${DECK_FILE}.`
                  }
                  action={
                    <button
                      type="button"
                      className={`btn ${!savedOnDisk && !blocked ? 'primary' : ''}`}
                      data-step="save"
                      onClick={doSave}
                      disabled={running || blocked || !stepsReady}
                      title={saveHint}
                    >
                      {savedOnDisk ? 'Save again' : 'Save'}
                    </button>
                  }
                >
                  {steps.save && steps.save.job && steps.save.job.state === 'done' && steps.save.job.result.warnings.length ? (
                    <p className="pub-warning">{steps.save.job.result.warnings.join(' ')}</p>
                  ) : null}
                  <Failure job={steps.save && steps.save.job} />
                </Step>

                <Step
                  id="step-commit"
                  phase={phaseOf('commit', committed)}
                  title="Commit"
                  detail={
                    committed
                      ? 'Committed. Only these two files are in the commit.'
                      : 'Commits just these two files. Anything else you have changed stays as it is.'
                  }
                  action={
                    <button
                      type="button"
                      className={`btn ${savedOnDisk && !committed ? 'primary' : ''}`}
                      data-step="commit"
                      onClick={doCommit}
                      disabled={running || !savedOnDisk || committed || !repo.isRepo}
                    >
                      Commit
                    </button>
                  }
                >
                  {!committed ? (
                    <input
                      className="input pub-input"
                      type="text"
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      maxLength={100}
                      aria-label="Commit message"
                      autoComplete="off"
                      spellCheck="false"
                      disabled={!savedOnDisk || running}
                    />
                  ) : null}
                  {repo.isRepo && !repo.identity ? (
                    <p className="pub-warning">
                      Git does not know your name yet. Run <code>git config user.name &quot;Your Name&quot;</code> and{' '}
                      <code>git config user.email you@example.com</code> first.
                    </p>
                  ) : null}
                  {steps.commit && steps.commit.job && steps.commit.job.state === 'done' && steps.commit.job.result.note ? (
                    <p className="pub-note">{steps.commit.job.result.note}</p>
                  ) : null}
                  <Failure job={steps.commit && steps.commit.job} />
                </Step>

                <Step
                  id="step-push"
                  phase={phaseOf('push', pushed)}
                  title={repo.remote ? `Push to ${repo.upstream || `origin/${repo.branch || 'main'}`}` : 'Push'}
                  detail={
                    pushed
                      ? 'Pushed. GitHub has this commit.'
                      : repo.remote
                        ? `Sends your commits to ${remoteLabel}.${repo.ahead > 1 ? ` ${repo.ahead} commits go up.` : ''}${repo.behind ? ` The remote has ${repo.behind} newer commit${repo.behind === 1 ? '' : 's'}; pull first.` : ''}`
                        : 'Needs a GitHub remote.'
                  }
                  action={
                    <button
                      type="button"
                      className={`btn ${committed && !pushed ? 'primary' : ''}`}
                      data-step="push"
                      onClick={doPush}
                      disabled={running || !committed || pushed || !repoReady}
                    >
                      Push
                    </button>
                  }
                >
                  {steps.push && steps.push.job && steps.push.job.state === 'running' && steps.push.job.log ? (
                    <pre className="pub-log" aria-label="Push output">{steps.push.job.log.trim()}</pre>
                  ) : null}
                  <Failure job={steps.push && steps.push.job} />
                </Step>

                <Step
                  id="step-deploy"
                  phase={phaseOf('deploy', deployed)}
                  title="Deploy"
                  detail={
                    deployed
                      ? `Deployed. ${siteUrl ? 'It can take a minute or two to appear.' : ''}`
                      : armed
                        ? `This publishes the site${siteUrl ? ` at ${siteUrl.replace('https://', '')}` : ''} right now.`
                        : `Builds the site and publishes it${siteUrl ? ` to ${siteUrl.replace('https://', '')}` : ''}. Runs npm run deploy.`
                  }
                  action={
                    armed ? (
                      <>
                        <button type="button" className="btn ghost" onClick={() => setArmed(false)}>
                          Cancel
                        </button>
                        <button type="button" className="btn primary" data-step="deploy" onClick={doDeploy} disabled={running}>
                          Deploy now
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={`btn ${pushed && !deployed ? 'primary' : ''}`}
                        data-step="deploy"
                        onClick={() => setArmed(true)}
                        disabled={running || !pushed || deployed || !forge.deploy.available}
                      >
                        Deploy
                      </button>
                    )
                  }
                >
                  {pushed && !deployed && otherCount > 0 ? (
                    <div className="pub-warning">
                      <span>
                        Deploy builds the files on your disk, not just this commit. {otherCount} other changed file
                        {otherCount === 1 ? '' : 's'} will go live too.{' '}
                      </span>
                      <button type="button" className="pub-link" onClick={() => setShowFiles((value) => !value)} aria-expanded={showFiles}>
                        {showFiles ? 'Hide files' : 'Show files'}
                      </button>
                      {showFiles ? (
                        <ul className="pub-files">
                          {forge.changes.other.map((file) => (
                            <li key={file}>{file}</li>
                          ))}
                          {otherCount > forge.changes.other.length ? <li>and {otherCount - forge.changes.other.length} more</li> : null}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                  {steps.deploy && steps.deploy.job && (steps.deploy.phase === 'running' || steps.deploy.phase === 'error') && steps.deploy.job.log ? (
                    <pre className="pub-log" aria-label="Deploy output">{steps.deploy.job.log.trim().split('\n').slice(-8).join('\n')}</pre>
                  ) : null}
                  <Failure job={steps.deploy && steps.deploy.job} />
                </Step>
              </ol>

              {deployed ? (
                <div className="pub-done" role="status">
                  <StatusIcon kind="ok" size={16} />
                  <div>
                    <strong>Card {number} is published.</strong>
                    <span>The site updates within a minute or two.</span>
                  </div>
                  {siteUrl ? (
                    <a className="btn" href={`${siteUrl}/#modifier-deck`} target="_blank" rel="noreferrer">
                      View the deck <ExternalIcon size={12} />
                    </a>
                  ) : null}
                  <button type="button" className="btn" onClick={onNextCard}>
                    Next card
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            /* ------------------- no dev server: do it by hand ----------------- */
            <div className="pub-steps">
              <div className="pub-steps-head">
                <span className="sec-title">By hand</span>
                <span className="pub-context">Run npm run dev with FORGE_SITE set to do this in one click</span>
              </div>
              <ol className="pub-list">
                <Step
                  phase="todo"
                  title={`Put ${fileName} in public/cards`}
                  detail="It has to be a JPEG named exactly like this; the home page loads it by name."
                  action={
                    <button type="button" className="btn primary" data-step="download" onClick={download} disabled={image.phase !== 'ready' || blocked}>
                      <DownloadIcon size={14} /> Download
                    </button>
                  }
                />
                <Step
                  phase="todo"
                  title="Update cards.json"
                  detail={
                    deckText
                      ? `Replace public/data/cards.json with the deck including this card. ${snapshot.kind === 'replace' ? 'Card ' + number + ' is overwritten.' : 'It is added at the end.'}`
                      : 'The current deck could not be read, so copy just this card’s entry and paste it into public/data/cards.json.'
                  }
                  action={
                    <>
                      {deckText ? (
                        <button type="button" className="btn" onClick={downloadDeck} disabled={blocked}>
                          <DownloadIcon size={14} /> Download
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn"
                        data-step="copy-deck"
                        onClick={() => copy(deckText || JSON.stringify(entry, null, 2), deckText ? 'cards.json' : 'Deck entry')}
                        disabled={blocked}
                      >
                        <CopyIcon size={14} /> Copy
                      </button>
                    </>
                  }
                />
                <Step
                  phase="todo"
                  title="Commit, push and deploy"
                  detail="Run these in your site's project folder."
                  action={
                    <button type="button" className="btn" data-step="copy-commands" onClick={() => copy(commands, 'Commands')} disabled={blocked}>
                      <CopyIcon size={14} /> Copy
                    </button>
                  }
                >
                  <pre className="pub-cmd" aria-label="Terminal commands">{commands}</pre>
                  <details className="pub-details">
                    <summary>Not a git repository yet?</summary>
                    <pre className="pub-cmd">{'git init -b main\ngit remote add origin https://github.com/you/site.git\ngit add -A\ngit commit -m "First commit"\ngit push -u origin main'}</pre>
                  </details>
                </Step>
              </ol>
            </div>
          )}
        </div>

        <p className="modal-note">
          {isDev
            ? 'Every step is a button, nothing runs on its own. Push and Deploy ask before they go out.'
            : 'This builder cannot write to your site, so these steps are by hand.'}
          {isDev && blocked ? ` Save is off until the items marked above are fixed.` : ''}
        </p>
      </div>
    </div>
  );
}
