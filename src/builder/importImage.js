// Turns a card image back into an editable card, so a card published earlier (or a file from
// someone else) can be opened again instead of redrawn.
//
// The card is a 37 x 44 grid of 6px dots, so the image is read at the centre of each dot and
// matched to the nearest of the six colors the builder paints with. Cards the builder made
// (or the four already in the deck) come back exactly; anything that is not a card is refused.

import {
  CARD_W,
  CARD_H,
  COLS,
  ROWS,
  CELL,
  GRID_X,
  GRID_Y,
  CELL_COUNT,
  HEX,
  BASE_MAPS,
  BACKGROUND_OPTIONS,
} from './cardModel.js';

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// Teal doubles as the Teal ink and the base teal; a dot that color is "no ink".
const PALETTE = [
  { cell: '.', base: 'T', rgb: hexToRgb(HEX.teal) },
  { cell: '.', base: 'P', rgb: hexToRgb(HEX.pale) },
  { cell: 'D', rgb: hexToRgb(HEX.darkGreen) },
  { cell: 'K', rgb: hexToRgb(HEX.black) },
  { cell: 'W', rgb: hexToRgb(HEX.offWhite) },
  { cell: 'L', rgb: hexToRgb(HEX.lime) },
];

const MATCH_DISTANCE = 16;
export const MIN_CONFIDENCE = 0.92;

// Points that are the same on every card, whatever is painted: the white corner, the teal edge,
// the black strip each side of the name, and the green rule under the number. A blank or random
// picture of the right size has dots of valid colors too, but not these.
const SIGNATURE = [
  { x: 0, y: 0, rgb: [255, 255, 255] },
  { x: 3, y: 3, rgb: hexToRgb(HEX.teal) },
  { x: 20, y: 320, rgb: hexToRgb(HEX.black) },
  { x: 226, y: 320, rgb: hexToRgb(HEX.black) },
  { x: 60, y: 41, rgb: hexToRgb(HEX.darkGreen) },
];

/** The share (0 to 1) of the fixed card points that match. A real card scores 1. */
export function cardSignature(rgba, width) {
  const scale = width / CARD_W;
  let matching = 0;
  for (const point of SIGNATURE) {
    const at = (Math.round(point.y * scale + (scale - 1) / 2) * width + Math.round(point.x * scale + (scale - 1) / 2)) * 4;
    const distance = Math.hypot(rgba[at] - point.rgb[0], rgba[at + 1] - point.rgb[1], rgba[at + 2] - point.rgb[2]);
    if (distance <= 28) matching += 1;
  }
  return matching / SIGNATURE.length;
}

/** The scale of an image (1, 2 or 4) if it is exactly a card, else 0. */
export function cardScaleOf(width, height) {
  for (const scale of [1, 2, 4]) {
    if (width === CARD_W * scale && height === CARD_H * scale) return scale;
  }
  return 0;
}

/**
 * @param {Uint8ClampedArray} rgba  pixels of a whole card, row by row
 * @param {number} width            246, 492 or 984
 */
export function classifyCardPixels(rgba, width) {
  const scale = width / CARD_W;
  const cells = new Array(CELL_COUNT).fill('.');
  const observed = new Array(CELL_COUNT).fill('');
  let matched = 0;

  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      // Average a small window around the centre of the dot, so one stray pixel cannot decide it.
      const cx = Math.round((GRID_X + c * CELL + CELL / 2) * scale);
      const cy = Math.round((GRID_Y + r * CELL + CELL / 2) * scale);
      const reach = Math.max(1, Math.round(scale));
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let y = cy - reach; y < cy + reach; y += 1) {
        for (let x = cx - reach; x < cx + reach; x += 1) {
          const at = (y * width + x) * 4;
          red += rgba[at];
          green += rgba[at + 1];
          blue += rgba[at + 2];
          count += 1;
        }
      }
      red /= count;
      green /= count;
      blue /= count;

      let best = PALETTE[0];
      let bestDistance = Infinity;
      for (const option of PALETTE) {
        const distance = Math.hypot(red - option.rgb[0], green - option.rgb[1], blue - option.rgb[2]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = option;
        }
      }
      const index = r * COLS + c;
      cells[index] = best.cell;
      observed[index] = best.base || '';
      if (bestDistance <= MATCH_DISTANCE) matched += 1;
    }
  }

  // The texture under painted dots is not visible, so borrow it from the preset that fits best.
  let bestPreset = BACKGROUND_OPTIONS[0].id;
  let bestAgreement = -1;
  for (const option of BACKGROUND_OPTIONS) {
    const map = BASE_MAPS[option.id];
    let agreement = 0;
    for (let i = 0; i < CELL_COUNT; i += 1) if (observed[i] && observed[i] === map[i]) agreement += 1;
    if (agreement > bestAgreement) {
      bestAgreement = agreement;
      bestPreset = option.id;
    }
  }
  const presetMap = BASE_MAPS[bestPreset];
  let known = 0;
  for (let i = 0; i < CELL_COUNT; i += 1) if (observed[i]) known += 1;

  let baseMap = null;
  if (bestAgreement !== known) {
    baseMap = Array.from({ length: CELL_COUNT }, (_, i) => observed[i] || presetMap[i]).join('');
  }

  return {
    cells,
    bg: bestPreset,
    baseMap,
    confidence: matched / CELL_COUNT,
    painted: cells.reduce((total, cell) => total + (cell === '.' ? 0 : 1), 0),
  };
}

/** Decodes a Blob or URL and reads it as a card. Throws an Error with a sentence for the user. */
export async function readCardImage(source) {
  let blob = source;
  if (typeof source === 'string') {
    const response = await fetch(source, { cache: 'no-store' });
    if (!response.ok) throw new Error('That image could not be loaded.');
    blob = await response.blob();
  }

  let bitmap;
  try {
    // 'none' keeps the file's own pixel values, so a JPEG is not color-shifted on the way in.
    bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  } catch {
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error('That file is not an image this browser can open. Use a PNG or JPG card.');
    }
  }

  const scale = cardScaleOf(bitmap.width, bitmap.height);
  if (!scale) {
    const size = `${bitmap.width}×${bitmap.height}`;
    bitmap.close();
    throw new Error(`That image is ${size}. Cards are ${CARD_W}×${CARD_H}, or 2× or 4× that.`);
  }

  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const result = classifyCardPixels(data, canvas.width);
  if (cardSignature(data, canvas.width) < 0.8 || result.confidence < MIN_CONFIDENCE) {
    throw new Error('That does not look like a Card Forge card, so it was not opened.');
  }
  return result;
}
