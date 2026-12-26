// The builder's side of tools/card-forge-plugin.js. That API only exists while `npm run dev`
// is running, so everything here treats "not there" as a normal answer, not an error.

import { FORGE_LOCAL } from './site.js';

const BASE = '/__forge';
let token = '';

/** The dev server's view of the project, or null when this page is not served by `npm run dev`. */
export async function getForgeStatus(number) {
  // The API is a dev-server plugin that is only on when FORGE_SITE points at the site's project.
  // Anywhere else there is nothing to ask, and asking would only put a 404 in the console.
  if (!FORGE_LOCAL) return null;
  try {
    const response = await fetch(`${BASE}/status?number=${encodeURIComponent(number)}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data || data.forge !== true) return null;
    token = data.token;
    return data;
  } catch {
    return null;
  }
}

const failed = (step, message, hint = '') => ({
  id: '',
  step,
  state: 'error',
  log: '',
  result: null,
  error: { message, hint },
});

async function post(step, payload) {
  const response = await fetch(`${BASE}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forge-Token': token },
    body: JSON.stringify({ ...payload, step }),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

/** Starts a step. Resolves with a job: running, done, or error. Never throws. */
export async function runForgeStep(step, payload = {}) {
  try {
    let { status, data } = await post(step, payload);
    if (status === 403) {
      // The dev server was restarted since this page loaded: get the new token and try once more.
      const fresh = await getForgeStatus(payload.number || 0);
      if (fresh) ({ status, data } = await post(step, payload));
    }
    if (data && data.ok && data.job) return data.job;
    if (data && data.error) return failed(step, data.error, data.hint || '');
    return failed(step, 'The dev server did not answer.', 'Is `npm run dev` still running?');
  } catch {
    return failed(step, 'Could not reach the dev server.', 'Is `npm run dev` still running?');
  }
}

/** Follows a job until it finishes, calling onUpdate with each snapshot. */
export async function followJob(job, onUpdate) {
  let current = job;
  onUpdate(current);
  while (current.state === 'running') {
    await new Promise((resolve) => setTimeout(resolve, 600));
    try {
      const response = await fetch(`${BASE}/job?id=${encodeURIComponent(current.id)}`, { cache: 'no-store' });
      const data = await response.json();
      if (data && data.ok && data.job) current = data.job;
      else current = failed(current.step, 'The dev server lost track of this step.', 'It may have restarted. Check the terminal.');
    } catch {
      current = failed(current.step, 'Lost the connection to the dev server.', 'Is `npm run dev` still running?');
    }
    onUpdate(current);
  }
  return current;
}
