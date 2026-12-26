// Everything the site expects of a published card, in one place.
// Pure ESM, no DOM: it is shared by the builder UI and the dev-server API.
//
//   public/cards/cardN.jpg      JPEG, 246 x 348, saved at maximum quality with no
//                               chroma subsampling (like the cards already there).
//                               src/sections/Home.jsx loads /cards/card{N}.jpg by
//                               position, so the extension is not optional.
//   public/data/cards.json      { "cards": [ ... ] }, an ordered list: slot N is
//                               array index N-1. Entries point at /cards/cardN.jpg.

import { CARD_W, CARD_H, MAX_DECK } from './cardModel.js';

export const SITE_IMAGE = {
  extension: 'jpg',
  mime: 'image/jpeg',
  quality: 1,
  width: CARD_W,
  height: CARD_H,
  sampling: '4:4:4',
  // Anything bigger than this is not a 246 x 348 card; it is a sign of a wrong export.
  maxBytes: 400 * 1024,
};

export const CARD_DIR = 'public/cards';
export const DECK_FILE = 'public/data/cards.json';
export const ENTRY_LIMITS = { name: 32, unlockLabel: 160, cardLabel: 200 };

export function cardFileName(number) {
  return `card${Number(number)}.jpg`;
}

export function cardImagePath(number) {
  return `/cards/${cardFileName(number)}`;
}

export function cardRepoPath(number) {
  return `${CARD_DIR}/${cardFileName(number)}`;
}

export function isValidNumber(number) {
  return Number.isInteger(number) && number >= 1 && number <= MAX_DECK;
}

export function defaultCommitMessage(number, name, replacing) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim() || 'Untitled';
  return `${replacing ? 'Update' : 'Add'} card ${number}: ${clean}`;
}

/** Collapses whitespace and drops control characters so the text is safe as a commit subject. */
export function cleanCommitMessage(message, fallback) {
  // eslint-disable-next-line no-control-regex
  const text = String(message || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return text || fallback;
}

/** What is wrong with this deck entry, if anything. */
export function entryProblems(entry) {
  const problems = [];
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  // eslint-disable-next-line no-control-regex
  const hasControl = (value) => /[\u0000-\u001f\u007f]/.test(value);

  const name = text(entry && entry.name);
  const unlock = text(entry && entry.unlockLabel);
  const label = text(entry && entry.cardLabel);

  if (!name) problems.push({ field: 'name', message: 'Add a name.' });
  else if (name.length > ENTRY_LIMITS.name || hasControl(name)) problems.push({ field: 'name', message: 'The name is not valid.' });

  if (!unlock) problems.push({ field: 'unlockLabel', message: 'Add an unlock label.' });
  else if (unlock.length > ENTRY_LIMITS.unlockLabel || hasControl(unlock)) problems.push({ field: 'unlockLabel', message: 'The unlock label is not valid.' });

  if (!label) problems.push({ field: 'cardLabel', message: 'Add a card label.' });
  else if (label.length > ENTRY_LIMITS.cardLabel || hasControl(label)) problems.push({ field: 'cardLabel', message: 'The card label is not valid.' });

  return problems;
}

/** The deck entry for card N, in the key order the file uses. */
export function makeEntry(number, { name, unlockLabel, cardLabel }) {
  return {
    name: String(name || '').trim().toUpperCase().replace(/\.+$/, ''),
    img: cardImagePath(number),
    unlockLabel: String(unlockLabel || '').trim(),
    cardLabel: String(cardLabel || '').trim(),
  };
}

/**
 * cards.json is written the way the file already is: entries and their keys at the
 * same indent. Keeping that means publishing a card changes only that card's lines
 * in git, not the whole file.
 */
export function serializeDeck(deck) {
  const keys = Object.keys(deck);
  if (keys.length !== 1 || keys[0] !== 'cards') return JSON.stringify(deck, null, 4);
  if (!deck.cards.length) return '{\n    "cards": []\n}';
  const items = deck.cards.map((card) => {
    const lines = Object.entries(card).map(([key, value]) => `        ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    return `        {\n${lines.join(',\n')}\n        }`;
  });
  return `{\n    "cards": [\n${items.join(',\n')}\n    ]\n}`;
}

export function parseDeck(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || !Array.isArray(data.cards)) {
    throw new Error('cards.json has no "cards" list.');
  }
  return data;
}

/**
 * Put `entry` at slot `number`: append when it is the next slot, replace otherwise.
 * Extra keys on an existing entry are kept.
 */
export function upsertCard(deck, number, entry) {
  const count = deck.cards.length;
  if (!isValidNumber(number)) throw new Error(`Card ${number} is outside 1 to ${MAX_DECK}.`);
  if (number > count + 1) {
    throw new Error(`Cards go in order: the deck has ${count}, so the next slot is ${count + 1}.`);
  }
  const cards = deck.cards.slice();
  const mode = number === count + 1 ? 'append' : 'replace';
  cards[number - 1] = { ...(cards[number - 1] || {}), ...entry };
  return { deck: { ...deck, cards }, mode };
}

/**
 * The text to write for a deck. With `originalText`, the original layout is kept if this
 * module can reproduce it exactly; otherwise the file is written with standard 4-space
 * JSON and `reformatted` says so.
 */
export function renderDeckFile(deck, originalText) {
  const styled = serializeDeck(deck);
  if (originalText === undefined) return { text: `${styled}\n`, reformatted: false };

  const trailing = (originalText.match(/\s*$/) || [''])[0] || '\n';
  let original = null;
  try {
    original = parseDeck(originalText);
  } catch {
    original = null;
  }
  const canKeepStyle = original && serializeDeck(original) === originalText.trimEnd();
  if (canKeepStyle) return { text: `${styled}${trailing}`, reformatted: false };
  return { text: `${JSON.stringify(deck, null, 4)}\n`, reformatted: true };
}
