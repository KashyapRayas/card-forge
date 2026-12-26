import {
  CARD_W,
  CARD_H,
  COLS,
  ROWS,
  CELL,
  CELL_COUNT,
  GRID_X,
  GRID_Y,
  HEX,
  BASE_MAPS,
  INK_HEX,
  displayName,
  toRoman,
} from './cardModel.js';
import { SITE_IMAGE } from './deckFile.js';
import { stripJpegProfile } from './jpegInfo.js';
import { loadCardFont } from './fonts.js';

const FONT_STACK = 'Stara, "Helvetica Neue", Arial, sans-serif';

// Content box geometry. The frame stroke is centred on these coordinates.
const FRAME = { x: 12.75, y: 12.75, w: 220.5, h: 322.5, r: 4.2, stroke: 1.5 };
const CLIP = { x: 13.5, y: 13.5, w: 219, h: 321, r: 3.2 };

export function roundedRectPath(ctx, x, y, w, h, r, beginPath = true) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  if (beginPath) ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

function resolveBaseMap(state) {
  if (typeof state.baseMap === 'string' && state.baseMap.length === CELL_COUNT) {
    return state.baseMap;
  }
  return BASE_MAPS[state.bg] || BASE_MAPS.stripes;
}

function drawCenteredText(ctx, text, cx, cy, { weight, size, maxWidth, minSize, color }) {
  let fontSize = size;
  let content = text;
  const applyFont = () => {
    ctx.font = `${weight} ${fontSize}px ${FONT_STACK}`;
  };
  applyFont();

  while (ctx.measureText(content).width > maxWidth && fontSize > minSize) {
    fontSize = Math.max(minSize, fontSize - 0.5);
    applyFont();
  }

  if (ctx.measureText(content).width > maxWidth) {
    let cut = content;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
      cut = cut.slice(0, -1);
    }
    content = `${cut.trimEnd()}…`;
  }

  // Centre on cap height so every numeral and title sits on the same optical line.
  const capMetrics = ctx.measureText('H');
  const capHeight = Number.isFinite(capMetrics.actualBoundingBoxAscent)
    ? capMetrics.actualBoundingBoxAscent
    : fontSize * 0.7;

  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(content, cx, cy + capHeight / 2);
}

/**
 * Draws the full card into a 2D canvas context.
 * `scale` is the number of canvas pixels per 1x Figma unit.
 */
export function drawCard(ctx, state, scale = 1) {
  const baseMap = resolveBaseMap(state);
  const cells = state.cells;

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Opaque white corners, like the exported JPG/PNG cards already in /public/cards.
  ctx.fillStyle = HEX.white;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Rounded card + 1.5px teal frame.
  roundedRectPath(ctx, 0, 0, CARD_W, CARD_H, 9);
  ctx.fillStyle = HEX.teal;
  ctx.fill();
  roundedRectPath(ctx, 1.5, 1.5, CARD_W - 3, CARD_H - 3, 7.5);
  ctx.fillStyle = HEX.offWhite;
  ctx.fill();

  // Interior.
  ctx.save();
  roundedRectPath(ctx, CLIP.x, CLIP.y, CLIP.w, CLIP.h, CLIP.r);
  ctx.clip();
  ctx.fillStyle = HEX.offWhite;
  ctx.fillRect(CLIP.x, CLIP.y, CLIP.w, CLIP.h);

  // Bucket cells by colour, then fill each bucket in one path. This keeps
  // live painting snappy even though the grid holds 1,628 dots.
  const buckets = {
    teal: [],
    pale: [],
    D: [],
    K: [],
    W: [],
    L: [],
    T: [],
  };

  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const index = r * COLS + c;
      const code = cells[index];
      let key;
      if (code && code !== '.') {
        key = code;
      } else {
        key = baseMap[index] === 'P' ? 'pale' : 'teal';
      }
      (buckets[key] || buckets.teal).push(index);
    }
  }

  const bucketColors = {
    teal: HEX.teal,
    pale: HEX.pale,
    D: INK_HEX.D,
    K: INK_HEX.K,
    W: INK_HEX.W,
    L: INK_HEX.L,
    T: INK_HEX.T,
  };

  for (const [key, indexes] of Object.entries(buckets)) {
    if (!indexes.length) continue;
    ctx.beginPath();
    for (const index of indexes) {
      const r = Math.floor(index / COLS);
      const c = index % COLS;
      const x = GRID_X + c * CELL;
      const y = GRID_Y + r * CELL;
      roundedRectPath(ctx, x, y, CELL, CELL, 1.35, false);
    }
    ctx.fillStyle = bucketColors[key];
    ctx.fill();
  }

  // Header rule.
  ctx.fillStyle = HEX.darkGreen;
  ctx.fillRect(CLIP.x - 0.2, 41, CLIP.w + 0.4, 1.1);

  // Footer strip.
  ctx.fillRect(CLIP.x - 0.2, 306, CLIP.w + 0.4, 1.1);
  ctx.fillStyle = HEX.black;
  ctx.fillRect(CLIP.x - 0.2, 307.05, CLIP.w + 0.4, 28.5);

  // Type.
  drawCenteredText(ctx, toRoman(state.number), 123, 27.65, {
    weight: 400,
    size: 18,
    maxWidth: 172,
    minSize: 9,
    color: HEX.darkGreen,
  });
  drawCenteredText(ctx, displayName(state.name), 123, 321.5, {
    weight: 700,
    size: 18,
    maxWidth: 194,
    minSize: 7.5,
    color: HEX.offWhite,
  });

  ctx.restore();

  // Content border on top of the clipped interior.
  roundedRectPath(ctx, FRAME.x, FRAME.y, FRAME.w, FRAME.h, FRAME.r);
  ctx.lineWidth = FRAME.stroke;
  ctx.strokeStyle = HEX.darkGreen;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

export function renderCardToCanvas(state, scale = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(CARD_W * scale);
  canvas.height = Math.round(CARD_H * scale);
  const ctx = canvas.getContext('2d');
  drawCard(ctx, state, scale);
  return canvas;
}

/**
 * JPEG is saved at quality 1: that is the only setting where browsers keep full color
 * resolution (4:4:4), like the cards already in the deck. Lower qualities blur the edges
 * between the teal ground and the dots.
 */
export function canvasToBlob(canvas, format = 'jpg') {
  const png = format === 'png';
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Canvas export failed'));
          return;
        }
        if (png) {
          resolve(blob);
          return;
        }
        // Browsers tag exported JPEGs with an sRGB profile. The deck's cards have none, and a tagged
        // card can render differently from untagged ones in some browsers, so it is taken off. The
        // pixels are not touched.
        try {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const plain = stripJpegProfile(bytes);
          resolve(plain === bytes ? blob : new Blob([plain], { type: blob.type }));
        } catch {
          resolve(blob);
        }
      },
      png ? 'image/png' : SITE_IMAGE.mime,
      png ? undefined : SITE_IMAGE.quality,
    );
  });
}

/** Renders a card and encodes it. `bytes` is what would be written to disk. */
export async function renderCardFile(state, scale = 1, format = 'jpg') {
  await ensureCardFonts();
  const canvas = renderCardToCanvas(state, scale);
  const blob = await canvasToBlob(canvas, format);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { blob, bytes, width: canvas.width, height: canvas.height, format };
}

function footprintFor(hover, tool, brushSize) {
  const { r, c } = hover;
  if (tool === 'fill' || tool === 'picker') return [{ r, c }];
  const size = Math.max(1, Math.min(3, brushSize));
  const offset = Math.floor((size - 1) / 2);
  const out = [];
  for (let dr = 0; dr < size; dr += 1) {
    for (let dc = 0; dc < size; dc += 1) {
      const rr = r - offset + dr;
      const cc = c - offset + dc;
      if (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) out.push({ r: rr, c: cc });
    }
  }
  return out;
}

/**
 * Cursor / symmetry guide layer. Not included in exports.
 */
export function drawOverlay(ctx, scale, options) {
  const { hover, tool, ink, brushSize, mirror } = options;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  if (mirror) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(123, GRID_Y + 0.5);
    ctx.lineTo(123, GRID_Y + ROWS * CELL - 0.5);
    ctx.lineWidth = 0.85;
    ctx.strokeStyle = 'rgba(18, 19, 18, 0.42)';
    ctx.setLineDash([2.6, 2.6]);
    ctx.stroke();
    ctx.restore();
  }

  if (!hover) return;

  const cells = footprintFor(hover, tool, brushSize);
  const targets = [];
  for (const cell of cells) {
    targets.push(cell);
    if (mirror) {
      const mc = COLS - 1 - cell.c;
      if (mc !== cell.c) targets.push({ r: cell.r, c: mc });
    }
  }

  for (const { r, c } of targets) {
    const x = GRID_X + c * CELL;
    const y = GRID_Y + r * CELL;

    if (tool === 'brush' || tool === 'eraser') {
      ctx.save();
      roundedRectPath(ctx, x + 0.1, y + 0.1, CELL - 0.2, CELL - 0.2, 1.35);
      if (tool === 'brush') {
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = INK_HEX[ink] || HEX.darkGreen;
      } else {
        ctx.globalAlpha = 0.34;
        ctx.fillStyle = HEX.offWhite;
      }
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    roundedRectPath(ctx, x + 0.08, y + 0.08, CELL - 0.16, CELL - 0.16, 1.35);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(251, 255, 253, 0.92)';
    ctx.stroke();
    roundedRectPath(ctx, x, y, CELL, CELL, 1.35);
    ctx.lineWidth = 0.62;
    ctx.strokeStyle = 'rgba(18, 19, 18, 0.9)';
    ctx.stroke();
    ctx.restore();
  }
}

// Thumbnails show a crop from the middle of the texture at roughly real size,
// so the motif is legible in a ~40px swatch (a squashed 37 x 44 map is not).
const THUMB_COLS = 14;
const THUMB_ROWS = 14;
const THUMB_COL0 = 11;
const THUMB_ROW0 = 15;
const THUMB_CELL = 5;

/**
 * Small base-texture preview used by the background picker.
 */
export function drawPatternPreview(canvas, patternId) {
  const map = BASE_MAPS[patternId] || BASE_MAPS.stripes;
  canvas.width = THUMB_COLS * THUMB_CELL;
  canvas.height = THUMB_ROWS * THUMB_CELL;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = HEX.offWhite;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Slightly deeper teal than the card itself so the weave reads at thumbnail size.
  const paint = [
    ['T', '#9ED8D2'],
    ['P', HEX.pale],
  ];
  for (const [code, color] of paint) {
    ctx.beginPath();
    for (let r = 0; r < THUMB_ROWS; r += 1) {
      for (let c = 0; c < THUMB_COLS; c += 1) {
        if (map[(THUMB_ROW0 + r) * COLS + THUMB_COL0 + c] === code) {
          roundedRectPath(
            ctx,
            c * THUMB_CELL + 0.4,
            r * THUMB_CELL + 0.4,
            THUMB_CELL - 0.8,
            THUMB_CELL - 0.8,
            1.2,
            false,
          );
        }
      }
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
}

/** Loads Stara (see fonts.js) and waits for it. Resolves to the outcome so callers can say when it failed. */
export async function ensureCardFonts() {
  const outcome = await loadCardFont();
  if (typeof document === 'undefined' || !document.fonts?.load) return outcome;
  try {
    await Promise.all([
      document.fonts.load('400 18px Stara'),
      document.fonts.load('600 14px Stara'),
      document.fonts.load('700 18px Stara'),
    ]);
  } catch {
    // Fall back to the system sans stack if the font files cannot be loaded.
  }
  return outcome;
}
