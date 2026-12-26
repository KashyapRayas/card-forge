// The cards are typeset in Stara, a licensed font that belongs to the site, so it is not bundled
// here. It is read from the site instead: from the local project under `npm run dev` with FORGE_SITE,
// otherwise from the live site, by reading the font files out of its stylesheet.

import { DECK_BASE, FORGE_LOCAL, SITE_ORIGIN } from './site.js';

// The weights the card renderer asks for, and the file each one is on the site.
const WEIGHTS = [
  { weight: '400', file: 'Stara-Medium' },
  { weight: '600', file: 'Stara-SemiBold' },
  { weight: '700', file: 'Stara-Bold' },
];

let pending = null;

async function liveFaces() {
  const page = await fetch(`${SITE_ORIGIN}/`, { cache: 'no-store' });
  if (!page.ok) throw new Error(`The site answered ${page.status}.`);
  const doc = new DOMParser().parseFromString(await page.text(), 'text/html');
  const sheets = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].map((link) => new URL(link.getAttribute('href'), `${SITE_ORIGIN}/`).href);
  const found = new Map();
  for (const href of sheets) {
    const response = await fetch(href);
    if (!response.ok) continue;
    const css = await response.text();
    for (const block of css.match(/@font-face\s*{[^}]*}/g) || []) {
      if (!/font-family:\s*["']?Stara["']?\s*[;}]/i.test(block) || /font-style:\s*italic/i.test(block)) continue;
      const weight = /font-weight:\s*(\d+)/i.exec(block);
      const source = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(block);
      if (weight && source && WEIGHTS.some((w) => w.weight === weight[1])) found.set(weight[1], new URL(source[1], href).href);
    }
  }
  return WEIGHTS.map(({ weight }) => ({ weight, url: found.get(weight) })).filter((face) => face.url);
}

function localFaces() {
  return WEIGHTS.map(({ weight, file }) => ({ weight, url: `${DECK_BASE}/fonts/${file}.otf` }));
}

async function register(faces) {
  const loaded = await Promise.all(
    faces.map(async ({ weight, url }) => {
      const face = new FontFace('Stara', `url(${url})`, { weight, style: 'normal' });
      await face.load();
      return face;
    }),
  );
  for (const face of loaded) document.fonts.add(face);
  return loaded.length === WEIGHTS.length;
}

/**
 * Makes the card font available to the canvas. Resolves to `{ ok, source, reason }` and never throws;
 * asking again returns the same answer, except after a failure, which is retried.
 */
export function loadCardFont() {
  if (typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') {
    return Promise.resolve({ ok: false, source: '', reason: 'This browser cannot load fonts from script.' });
  }
  if (!pending) {
    pending = (async () => {
      const attempts = [];
      if (FORGE_LOCAL) attempts.push(['the local project', async () => localFaces()]);
      attempts.push(['the live site', liveFaces]);
      let reason = '';
      for (const [label, faces] of attempts) {
        try {
          if (await register(await faces())) return { ok: true, source: label, reason: '' };
          reason = `Not every Stara weight was found on ${label}.`;
        } catch (error) {
          reason = `Could not read Stara from ${label}${error && error.message ? ` (${error.message})` : ''}.`;
        }
      }
      return { ok: false, source: '', reason };
    })().then((result) => {
      if (!result.ok) pending = null;
      return result;
    });
  }
  return pending;
}
