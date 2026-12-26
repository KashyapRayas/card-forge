import {
  BASE_PATTERNS,
  BACKGROUND_OPTIONS,
  EXAMPLE_CARDS,
  EXAMPLE_BASE_PATTERNS,
} from './cardAssets.js';

// Card geometry, expressed in the 1x Figma frame (246 × 348).
export const CARD_W = 246;
export const CARD_H = 348;
export const COLS = 37;
export const ROWS = 44;
export const CELL = 6;
export const CELL_COUNT = COLS * ROWS;
export const GRID_X = 12;
export const GRID_Y = 42;
export const MAX_DECK = 42;
export const STORAGE_KEY = 'modifier-card-forge:v1';
export const EXPORT_SCALES = [1, 2, 4];
// The site loads cards as JPEG (see deckFile.js). PNG is there for sharing and archiving.
export const EXPORT_FORMATS = ['jpg', 'png'];
export { BACKGROUND_OPTIONS };

export const HEX = {
  teal: '#C2E9E7',
  pale: '#ECF8F5',
  offWhite: '#FBFFFD',
  darkGreen: '#00A084',
  black: '#121312',
  lime: '#4EDF88',
  white: '#FFFFFF',
};

export const INKS = [
  { id: 'D', name: 'Dark Green', hex: HEX.darkGreen, fg: '#FBFFFD', key: '1' },
  { id: 'K', name: 'Black', hex: HEX.black, fg: '#FBFFFD', key: '2' },
  { id: 'W', name: 'White', hex: HEX.offWhite, fg: '#121312', key: '3' },
  { id: 'L', name: 'Lime', hex: HEX.lime, fg: '#121312', key: '4' },
  { id: 'T', name: 'Teal', hex: HEX.teal, fg: '#121312', key: '5' },
];

export const INK_BY_ID = Object.fromEntries(INKS.map((ink) => [ink.id, ink]));

export const INK_HEX = {
  D: HEX.darkGreen,
  K: HEX.black,
  W: HEX.offWhite,
  L: HEX.lime,
  T: HEX.teal,
};

export const BASE_MAPS = Object.fromEntries(
  BACKGROUND_OPTIONS.map(({ id }) => [id, BASE_PATTERNS[id].join('')]),
);

export const EXAMPLES = EXAMPLE_CARDS.map((example) => ({
  ...example,
  cells: example.cells.join('').split(''),
  baseMap: EXAMPLE_BASE_PATTERNS[example.id]
    ? EXAMPLE_BASE_PATTERNS[example.id].join('')
    : BASE_MAPS[example.background],
}));

export function emptyCells() {
  return new Array(CELL_COUNT).fill('.');
}

export function clampNumber(value, min = 1, max = MAX_DECK) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function nextCardNumber(cardCount) {
  return clampNumber((Number(cardCount) || 0) + 1);
}

const ROMAN_TABLE = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
  [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
  [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
];

export function toRoman(value) {
  let n = Math.max(1, Math.round(Number(value) || 1));
  if (n > 3999) return String(n);
  let out = '';
  for (const [amount, glyph] of ROMAN_TABLE) {
    while (n >= amount) {
      out += glyph;
      n -= amount;
    }
  }
  return out;
}

export function deckName(name) {
  const clean = String(name || '').trim().toUpperCase().replace(/\.+$/, '');
  return clean || 'UNTITLED';
}

export function displayName(name) {
  const clean = String(name || '').trim().toUpperCase();
  if (!clean) return 'UNTITLED.';
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

/** card5.jpg is the file the site loads; other sizes get an @2x / @4x suffix so they cannot be mistaken for it. */
export function exportFilename(number, format = 'jpg', scale = 1) {
  const ext = format === 'png' ? 'png' : 'jpg';
  const suffix = scale > 1 ? `@${scale}x` : '';
  return `card${clampNumber(number)}${suffix}.${ext}`;
}

export function isValidBaseMap(value) {
  return typeof value === 'string' && value.length === CELL_COUNT && /^[TP]+$/.test(value);
}

export function baseCharAt(index, bg, baseMap = null) {
  const map = isValidBaseMap(baseMap) ? baseMap : BASE_MAPS[bg] || BASE_MAPS.stripes;
  return map[index] === 'P' ? 'P' : 'T';
}

export function parseProject(data) {
  if (!data || data.v !== 1) return null;
  const cellString = typeof data.cells === 'string' ? data.cells : '';
  if (cellString.length !== CELL_COUNT || /[^.DKWLT]/.test(cellString)) return null;

  const bg = BASE_MAPS[data.bg] ? data.bg : 'stripes';
  const scale = EXPORT_SCALES.includes(Number(data.scale)) ? Number(data.scale) : 1;

  return {
    exportFormat: data.format === 'png' ? 'png' : 'jpg',
    number: clampNumber(data.number, 1, MAX_DECK),
    name: typeof data.name === 'string' ? data.name.slice(0, 36) : '',
    bg,
    baseMap: isValidBaseMap(data.baseMap) ? data.baseMap : null,
    exportScale: scale,
    unlockLabel: typeof data.unlockLabel === 'string' ? data.unlockLabel.slice(0, 160) : '',
    cardLabel: typeof data.cardLabel === 'string' ? data.cardLabel.slice(0, 200) : '',
    cells: cellString.split(''),
  };
}

export function loadProject() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parseProject(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveProject(project) {
  if (typeof window === 'undefined') return false;
  try {
    const payload = {
      v: 1,
      number: project.number,
      name: project.name,
      bg: project.bg,
      baseMap: isValidBaseMap(project.baseMap) ? project.baseMap : null,
      scale: project.exportScale,
      format: project.exportFormat === 'png' ? 'png' : 'jpg',
      unlockLabel: project.unlockLabel,
      cardLabel: project.cardLabel,
      cells: project.cells.join(''),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function makeBlankProject(number = 5) {
  return {
    number: clampNumber(number, 1, MAX_DECK),
    name: '',
    bg: 'stripes',
    baseMap: null,
    exportScale: 1,
    exportFormat: 'jpg',
    unlockLabel: '',
    cardLabel: '',
    cells: emptyCells(),
  };
}

export function makeExampleProject(example, latestMeta) {
  const meta = latestMeta || example;
  return {
    number: clampNumber(example.number, 1, MAX_DECK),
    name: String(meta.name || example.name || '').toUpperCase(),
    bg: example.background,
    baseMap: example.baseMap || null,
    unlockLabel: meta.unlockLabel ?? example.unlockLabel ?? '',
    cardLabel: meta.cardLabel ?? example.cardLabel ?? '',
    cells: example.cells.slice(),
  };
}
