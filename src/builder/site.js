// Where the deck lives. Card Forge is its own app, so it reads the site's deck (cards.json, the card
// images and the Stara font) from the site itself, not from files next to it.

export const LIVE_SITE = 'https://kashyaprayas.com';

/** True under `npm run dev` with FORGE_SITE set: the dev server then reads and writes a local copy of the site. */
export const FORGE_LOCAL = typeof __FORGE_LOCAL__ !== 'undefined' && __FORGE_LOCAL__ === true;

const configured = typeof import.meta.env.VITE_SITE_ORIGIN === 'string' ? import.meta.env.VITE_SITE_ORIGIN.trim() : '';

/** The live site (or whatever VITE_SITE_ORIGIN says), without a trailing slash. */
export const SITE_ORIGIN = (configured || LIVE_SITE).replace(/\/+$/, '');

/** Where site files are read from: the local project through the dev server, or the live site. */
export const DECK_BASE = FORGE_LOCAL ? '/__forge/site' : SITE_ORIGIN;

/** A site path such as `/cards/card4.jpg` as a URL this page can load. */
export function siteUrl(sitePath) {
  return `${DECK_BASE}${String(sitePath).startsWith('/') ? '' : '/'}${sitePath}`;
}
