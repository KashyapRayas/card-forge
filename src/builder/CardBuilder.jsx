import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '@fontsource-variable/inter';
import './CardBuilder.css';
import {
  CARD_W,
  CARD_H,
  COLS,
  ROWS,
  CELL,
  GRID_X,
  GRID_Y,
  MAX_DECK,
  EXPORT_SCALES,
  EXPORT_FORMATS,
  INKS,
  INK_BY_ID,
  EXAMPLES,
  BACKGROUND_OPTIONS,
  clampNumber,
  nextCardNumber,
  displayName,
  exportFilename,
  baseCharAt,
  emptyCells,
  loadProject,
  saveProject,
  makeBlankProject,
  makeExampleProject,
} from './cardModel.js';
import {
  drawCard,
  drawOverlay,
  drawPatternPreview,
  renderCardFile,
  ensureCardFonts,
} from './renderCard.js';
import { cardFileName, cardImagePath, makeEntry } from './deckFile.js';
import { SITE_ORIGIN, siteUrl } from './site.js';
import { readCardImage } from './importImage.js';
import PublishDialog from './PublishDialog.jsx';
import {
  PencilIcon,
  EraserIcon,
  FillIcon,
  PickerIcon,
  MirrorIcon,
  UndoIcon,
  RedoIcon,
  ChevronLeftIcon,
  PlusIcon,
  MinusIcon,
  DownloadIcon,
  UploadIcon,
  SearchIcon,
  SunIcon,
  MoonIcon,
  TrashIcon,
  FitIcon,
  CheckIcon,
  CloseIcon,
  ChevronDownIcon,
  StatusIcon,
  LogoMark,
} from './icons.jsx';

const PREVIEW_SCALE = 4;
const MIN_FIT = 0.4;
const MAX_FIT = 2.6;
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 3.2;
const ZOOM_STEP = 1.2;
// Space kept clear around the card inside the canvas. The bottom band is where
// the floating toolbar sits, so it never covers the artwork.
const STAGE_PAD_X = 40;
const STAGE_PAD_TOP = 44;
const STAGE_PAD_BOTTOM = 84;
const THEME_KEY = 'modifier-card-forge:theme';
const HISTORY_LIMIT = 80;

const TOOL_META = [
  { id: 'brush', label: 'Brush', key: 'B', Icon: PencilIcon },
  { id: 'eraser', label: 'Eraser', key: 'E', Icon: EraserIcon },
  { id: 'fill', label: 'Fill', key: 'F', Icon: FillIcon },
  { id: 'picker', label: 'Picker', key: 'I', Icon: PickerIcon },
];

function bresenham(from, to) {
  const points = [];
  let x0 = from.c;
  let y0 = from.r;
  const x1 = to.c;
  const y1 = to.r;
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;

  for (;;) {
    points.push({ r: y0, c: x0 });
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
  return points;
}

function selectNodeContents(node) {
  if (!node || typeof window.getSelection !== 'function') return;
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // Selection is a convenience fallback only.
  }
}

async function writeClipboardText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

// These labels are single sentences in cards.json; Enter finishes editing instead of adding a line.
function blurOnEnter(event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    event.currentTarget.blur();
  }
}

/**
 * Where does this card number sit in public/data/cards.json?
 * The site reads that file as an ordered list (slot N = array index N-1), so a
 * card can only be appended next, or replace an existing one.
 */
function deckStatus(number, deckMeta) {
  if (!deckMeta) return null;
  const count = deckMeta.length;
  if (number === count + 1) {
    return { kind: 'ok', text: 'Next card in the deck' };
  }
  if (number <= count) {
    const existing = deckMeta[number - 1];
    const label = existing && existing.name ? ` · ${String(existing.name).toUpperCase()}` : '';
    return {
      kind: 'replace',
      text: `Replaces card ${number}${label}`,
      existingImg: existing && existing.img ? String(existing.img) : '',
    };
  }
  return {
    kind: 'gap',
    text: `Deck has ${count} — next slot is ${count + 1}`,
    suggest: count + 1,
  };
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

function readStoredTheme() {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Arrow keys move through a list of buttons, like the lists in Linear. */
function arrowNav(event) {
  const horizontal = event.currentTarget.dataset.orient === 'h';
  const prevKey = horizontal ? 'ArrowLeft' : 'ArrowUp';
  const nextKey = horizontal ? 'ArrowRight' : 'ArrowDown';
  if (![prevKey, nextKey, 'Home', 'End'].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
  const index = items.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  let next = index;
  if (event.key === prevKey) next = (index - 1 + items.length) % items.length;
  else if (event.key === nextKey) next = (index + 1) % items.length;
  else if (event.key === 'Home') next = 0;
  else next = items.length - 1;
  items[next].focus();
}

/** A titled, collapsible group. Collapsed, it still shows its current value. */
function Section({ id, title, value, className = '', defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`sec ${className} ${open ? '' : 'closed'}`}>
      <div className="sec-head">
        <h2 className="sec-h">
          <button
            type="button"
            className="sec-toggle"
            aria-expanded={open}
            aria-controls={`sec-${id}-body`}
            onClick={() => setOpen((current) => !current)}
          >
            <span className="sec-title">{title}</span>
            <ChevronDownIcon size={12} className="sec-chev" />
          </button>
        </h2>
        {value ? <span className="sec-value label-value">{value}</span> : null}
      </div>
      <div className="sec-body" id={`sec-${id}-body`} role="group" aria-label={title} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

function Kbd({ children }) {
  return <kbd className="kbd">{children}</kbd>;
}

/**
 * One tooltip for the whole builder. Any element with data-tip gets a small
 * label (plus data-kbd shortcut) after a short delay, instantly when moving
 * between neighbours, and on keyboard focus. Same behaviour as Linear.
 */
function Tooltip({ rootRef }) {
  const [tip, setTip] = useState(null);
  const nodeRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    let timer = 0;
    let target = null;
    let shown = false;
    let hiddenAt = 0;

    const hide = () => {
      window.clearTimeout(timer);
      target = null;
      if (shown) {
        shown = false;
        hiddenAt = Date.now();
        setTip(null);
      }
    };
    const show = (el) => {
      if (!el.isConnected) return;
      const rect = el.getBoundingClientRect();
      shown = true;
      setTip({
        label: el.dataset.tip,
        kbd: el.dataset.kbd || '',
        side: el.dataset.tipSide || 'bottom',
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      });
    };
    const find = (event) => (event.target instanceof Element ? event.target.closest('[data-tip]') : null);

    const onOver = (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const el = find(event);
      if (!el || el === target || el.disabled) return;
      window.clearTimeout(timer);
      target = el;
      const instant = shown || Date.now() - hiddenAt < 300;
      if (instant) show(el);
      else timer = window.setTimeout(() => show(el), 450);
    };
    const onOut = (event) => {
      const el = find(event);
      if (!el) return;
      if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
      hide();
    };
    const onFocusIn = (event) => {
      const el = find(event);
      if (el && el.matches(':focus-visible')) {
        window.clearTimeout(timer);
        target = el;
        show(el);
      }
    };

    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerout', onOut);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', hide);
    root.addEventListener('pointerdown', hide);
    window.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener('pointerover', onOver);
      root.removeEventListener('pointerout', onOut);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', hide);
      root.removeEventListener('pointerdown', hide);
      window.removeEventListener('keydown', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, [rootRef]);

  // Keep the bubble inside the window.
  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!node || !tip) return;
    node.style.setProperty('--nudge', '0px');
    const box = node.getBoundingClientRect();
    const margin = 8;
    let nudge = 0;
    if (box.left < margin) nudge = margin - box.left;
    else if (box.right > window.innerWidth - margin) nudge = window.innerWidth - margin - box.right;
    node.style.setProperty('--nudge', `${nudge}px`);
  }, [tip]);

  if (!tip) return null;
  const style =
    tip.side === 'top'
      ? { left: tip.x, top: tip.rect.top - 8 }
      : tip.side === 'right'
        ? { left: tip.rect.right + 8, top: tip.y }
        : { left: tip.x, top: tip.rect.bottom + 8 };
  return (
    <div ref={nodeRef} className="tooltip" role="tooltip" data-side={tip.side} style={style}>
      <span>{tip.label}</span>
      {tip.kbd ? <kbd className="kbd">{tip.kbd}</kbd> : null}
    </div>
  );
}

/** ⌘K: every action in the builder, searchable, with its shortcut. */
function CommandPalette({ commands, onRun, onClose }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef(null);

  const results = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter((command) => terms.every((term) => command.search.includes(term)));
  }, [commands, query]);
  const index = Math.min(active, Math.max(0, results.length - 1));

  const groups = useMemo(() => {
    const list = [];
    results.forEach((command, position) => {
      let group = list.find((entry) => entry.name === command.group);
      if (!group) {
        group = { name: command.group, items: [] };
        list.push(group);
      }
      group.items.push({ command, position });
    });
    return list;
  }, [results]);

  useEffect(() => {
    const node = listRef.current && listRef.current.querySelector('[aria-selected="true"]');
    if (node && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
  }, [index, results]);

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
      event.preventDefault();
      setActive(results.length ? (index + 1) % results.length : 0);
    } else if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
      event.preventDefault();
      setActive(results.length ? (index - 1 + results.length) % results.length : 0);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(0, results.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (results[index]) onRun(results[index]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Tab') {
      event.preventDefault();
    }
  };

  return (
    <div
      className="overlay palette-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command menu">
        <div className="palette-input-row">
          <SearchIcon size={16} />
          <input
            className="palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[index] ? `cmd-${results[index].id}` : undefined}
            aria-label="Type a command or search"
            placeholder="Type a command or search…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck="false"
            autoFocus
          />
          <Kbd>Esc</Kbd>
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef} onMouseDown={(event) => event.preventDefault()}>
          {groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <div className="palette-group">{group.name}</div>
              {group.items.map(({ command, position }) => {
                const CommandIcon = command.Icon;
                return (
                  <div
                    key={command.id}
                    id={`cmd-${command.id}`}
                    role="option"
                    aria-selected={position === index}
                    className="palette-item"
                    data-cmd={command.id}
                    onMouseMove={() => position !== index && setActive(position)}
                    onClick={() => onRun(command)}
                  >
                    <span className="palette-icon" aria-hidden="true">
                      {CommandIcon ? <CommandIcon size={15} /> : null}
                    </span>
                    <span className="palette-label">{command.label}</span>
                    {command.current ? <CheckIcon size={14} className="palette-check" /> : null}
                    {command.kbd ? <Kbd>{command.kbd}</Kbd> : null}
                  </div>
                );
              })}
            </div>
          ))}
          {results.length === 0 ? <p className="palette-empty">No results for “{query.trim()}”</p> : null}
        </div>
      </div>
    </div>
  );
}

function NumberField({ value, onChange, min = 1, max = MAX_DECK }) {
  const [draft, setDraft] = useState(String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value));
  }, [value]);

  const commit = (raw) => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = clampNumber(parsed, min, max);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  const step = (delta) => {
    const next = clampNumber(value + delta, min, max);
    focusedRef.current = false;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="prop">
      <label className="prop-label" htmlFor="card-number">
        Number
      </label>
      <div className="stepper">
        <button
          type="button"
          className="step"
          aria-label="Previous card number"
          disabled={value <= min}
          onClick={() => step(-1)}
        >
          <MinusIcon size={14} />
        </button>
        <span className="number-row">
          <input
            id="card-number"
            className="number-input"
            aria-label="Card number"
            inputMode="numeric"
            value={draft}
            onFocus={(event) => {
              focusedRef.current = true;
              event.target.select();
            }}
            onBlur={(event) => {
              focusedRef.current = false;
              commit(event.target.value);
            }}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, '').slice(0, 2);
              setDraft(digits);
              if (digits !== '') {
                const parsed = Number.parseInt(digits, 10);
                if (parsed >= min && parsed <= max && parsed !== value) onChange(parsed);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                step(1);
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                step(-1);
              } else if (event.key === 'Enter') {
                event.currentTarget.blur();
              }
            }}
          />
          <span className="number-total">/{max}</span>
        </span>
        <button
          type="button"
          className="step"
          aria-label="Next card number"
          disabled={value >= max}
          onClick={() => step(1)}
        >
          <PlusIcon size={14} />
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Canvases                                                            */
/* ------------------------------------------------------------------ */

const PreviewCanvas = memo(function PreviewCanvas({ cells, bg, baseMap, number, name, fontsReady, canvasRef }) {
  const localRef = useRef(null);
  const assignRef = useCallback(
    (node) => {
      localRef.current = node;
      if (canvasRef) canvasRef.current = node;
    },
    [canvasRef],
  );

  useEffect(() => {
    const canvas = localRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    drawCard(ctx, { cells, bg, baseMap, number, name, fontsReady }, PREVIEW_SCALE);
  }, [cells, bg, baseMap, number, name, fontsReady]);

  return (
    <canvas
      ref={assignRef}
      className="preview-canvas"
      width={CARD_W * PREVIEW_SCALE}
      height={CARD_H * PREVIEW_SCALE}
      aria-label={`Card preview: ${displayName(name)}`}
    />
  );
});

const OverlayCanvas = memo(function OverlayCanvas({ hover, tool, ink, brushSize, mirror }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    drawOverlay(canvas.getContext('2d'), PREVIEW_SCALE, {
      hover,
      tool,
      ink,
      brushSize,
      mirror,
    });
  }, [hover, tool, ink, brushSize, mirror]);

  return (
    <canvas
      ref={ref}
      className="overlay-canvas"
      width={CARD_W * PREVIEW_SCALE}
      height={CARD_H * PREVIEW_SCALE}
      aria-hidden="true"
    />
  );
});

const PatternThumb = memo(function PatternThumb({ patternId }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    drawPatternPreview(canvas, patternId);
  }, [patternId]);

  return <canvas ref={ref} className="pattern-thumb" aria-hidden="true" />;
});

const ExampleThumb = memo(function ExampleThumb({ example, fontsReady }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    drawCard(
      ctx,
      {
        cells: example.cells,
        bg: example.background,
        baseMap: example.baseMap,
        number: example.number,
        name: example.name,
      },
      2,
    );
  }, [example, fontsReady]);

  return (
    <canvas
      ref={ref}
      className="example-thumb"
      width={CARD_W * 2}
      height={CARD_H * 2}
      aria-hidden="true"
    />
  );
});

/* ------------------------------------------------------------------ */
/* Builder                                                             */
/* ------------------------------------------------------------------ */

function CardBuilder() {
  const [restored] = useState(() => loadProject());
  const hadSavedRef = useRef(Boolean(restored));
  const startRef = useRef(null);
  if (startRef.current === null) {
    startRef.current = restored || makeBlankProject(5);
  }
  const start = startRef.current;

  const [number, setNumber] = useState(start.number);
  const [name, setName] = useState(start.name);
  const [bg, setBg] = useState(start.bg);
  const [baseMap, setBaseMap] = useState(start.baseMap || null);
  const [unlockLabel, setUnlockLabel] = useState(start.unlockLabel);
  const [cardLabel, setCardLabel] = useState(start.cardLabel);
  const [exportScale, setExportScale] = useState(start.exportScale);
  const [exportFormat, setExportFormat] = useState(start.exportFormat || 'jpg');
  const [cells, setCells] = useState(start.cells);

  const [tool, setTool] = useState('brush');
  const [ink, setInk] = useState('D');
  const [brushSize, setBrushSize] = useState(1);
  const [mirror, setMirror] = useState(false);
  const [hover, setHover] = useState(null);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [fitScale, setFitScale] = useState(1.45);

  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [deckMeta, setDeckMeta] = useState(null);
  const [fontsReady, setFontsReady] = useState(false);
  const [fontOutcome, setFontOutcome] = useState(null); // { ok, source, reason } once Stara has been tried
  const [savedState, setSavedState] = useState('saved');
  const [toast, setToast] = useState(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSnapshot, setPublishSnapshot] = useState(null);
  const [showJson, setShowJson] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [themeChoice, setThemeChoice] = useState(readStoredTheme);
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const narrow = useMediaQuery('(max-width: 900px)');
  const theme = themeChoice || (systemDark ? 'dark' : 'light');
  const rootRef = useRef(null);

  const cellsRef = useRef(cells);
  const undoRef = useRef([]);
  const redoRef = useRef([]);
  const strokeRef = useRef(null);
  const toastTimerRef = useRef(0);
  const pristineRef = useRef(!hadSavedRef.current);
  const firstSaveRef = useRef(true);
  const savingRef = useRef(false);
  const previewCanvasRef = useRef(null);
  const stageRef = useRef(null);
  const jsonRef = useRef(null);
  const liveRef = useRef(null);
  const modalRef = useRef(null);
  const publishRef = useRef(null);
  const fileInputRef = useRef(null);
  const triggerRef = useRef(null);

  liveRef.current = { number, name, bg, baseMap, unlockLabel, cardLabel };

  const hasArtwork = useMemo(() => cells.some((ch) => ch !== '.'), [cells]);
  const activeInk = INK_BY_ID[ink] || INKS[0];
  const previewScale = fitScale * zoomFactor;
  const zoomPct = Math.round(previewScale * 100);
  const filename = exportFilename(number, exportFormat, exportScale);
  const siteFile = cardFileName(number);
  const forSite = exportFormat === 'jpg' && exportScale === 1;
  const status = useMemo(() => deckStatus(number, deckMeta), [number, deckMeta]);
  const entry = useMemo(
    () => makeEntry(number, { name, unlockLabel, cardLabel }),
    [number, name, unlockLabel, cardLabel],
  );
  const jsonText = useMemo(() => JSON.stringify(entry, null, 2), [entry]);
  const isMac = useMemo(() => {
    if (typeof navigator === 'undefined') return true;
    return /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
  }, []);
  const mod = isMac ? '⌘' : 'Ctrl+';
  const backgroundName = baseMap
    ? 'Original'
    : (BACKGROUND_OPTIONS.find((option) => option.id === bg) || BACKGROUND_OPTIONS[0]).label;

  const syncHistory = useCallback(() => {
    setHistoryState({
      canUndo: undoRef.current.length > 0,
      canRedo: redoRef.current.length > 0,
    });
  }, []);

  const applyCells = useCallback((next) => {
    cellsRef.current = next;
    setCells(next);
  }, []);

  const applyCard = useCallback((card) => {
    setNumber(card.number);
    setName(card.name);
    setBg(card.bg);
    setBaseMap(card.baseMap || null);
    setUnlockLabel(card.unlockLabel);
    setCardLabel(card.cardLabel);
  }, []);

  // History entries are { cells } for drawing, or { cells, card } at the point
  // where a different card was opened, so Undo can bring the whole old card
  // back, with no time limit.
  const pushUndo = useCallback(
    (entry) => {
      undoRef.current.push(entry);
      if (undoRef.current.length > HISTORY_LIMIT) undoRef.current.shift();
      redoRef.current = [];
      // A "UNDO" shortcut in a toast only makes sense until the next edit.
      if (!entry.card) {
        setToast((current) => (current && current.action && current.action.label === 'Undo' ? null : current));
      }
      syncHistory();
    },
    [syncHistory],
  );

  const stepHistory = useCallback(
    (from, to) => {
      const entry = from.current.pop();
      if (!entry) return;
      to.current.push({
        cells: cellsRef.current,
        card: entry.card ? { ...liveRef.current } : undefined,
      });
      cellsRef.current = entry.cells;
      setCells(entry.cells);
      if (entry.card) applyCard(entry.card);
      pristineRef.current = false;
      syncHistory();
    },
    [applyCard, syncHistory],
  );

  const undo = useCallback(() => stepHistory(undoRef, redoRef), [stepHistory]);
  const redo = useCallback(() => stepHistory(redoRef, undoRef), [stepHistory]);

  const showToast = useCallback((message, action = null) => {
    window.clearTimeout(toastTimerRef.current);
    setToast({ message, action, id: Date.now() });
    toastTimerRef.current = window.setTimeout(() => setToast(null), action ? 7000 : 2600);
  }, []);

  /* ----------------------------- effects ---------------------------- */

  useEffect(() => {
    let alive = true;
    ensureCardFonts().then((outcome) => {
      if (!alive) return;
      setFontsReady(true);
      setFontOutcome(outcome);
      if (outcome && !outcome.ok) showToast('The card font (Stara) could not be loaded, so card text will not match the deck.');
    });
    return () => {
      alive = false;
    };
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    fetch(siteUrl('/data/cards.json'), { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.cards)) return;
        setDeckMeta(data.cards);
        if (!hadSavedRef.current && pristineRef.current) {
          setNumber(nextCardNumber(data.cards.length));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousTitle = document.title;
    const previousBodyOverflow = body.style.overflow;
    const previousBodyBg = body.style.backgroundColor;
    const previousHtmlOverflow = html.style.overflow;
    const previousGutter = html.style.scrollbarGutter;

    const lockZoom = () => {
      html.style.setProperty('zoom', '1', 'important');
    };
    lockZoom();
    html.style.overflow = 'hidden';
    html.style.scrollbarGutter = 'auto';
    body.style.overflow = 'hidden';
    document.title = 'Card Forge — Modifier Deck Builder';
    window.addEventListener('resize', lockZoom);

    return () => {
      window.removeEventListener('resize', lockZoom);
      html.style.removeProperty('zoom');
      html.style.overflow = previousHtmlOverflow;
      html.style.scrollbarGutter = previousGutter;
      body.style.overflow = previousBodyOverflow;
      body.style.backgroundColor = previousBodyBg;
      document.title = previousTitle;
    };
  }, []);

  // The page behind the builder follows the theme, so overscroll never flashes the wrong colour.
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousBody = body.style.backgroundColor;
    const previousHtml = html.style.backgroundColor;
    const color = theme === 'dark' ? '#0b0b0c' : '#f3f3f4';
    body.style.backgroundColor = color;
    html.style.backgroundColor = color;
    return () => {
      body.style.backgroundColor = previousBody;
      html.style.backgroundColor = previousHtml;
    };
  }, [theme]);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return undefined;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (!width || !height) return;
      const next = Math.min(
        (width - STAGE_PAD_X * 2) / CARD_W,
        (height - STAGE_PAD_TOP - STAGE_PAD_BOTTOM) / CARD_H,
      );
      setFitScale(Math.max(MIN_FIT, Math.min(MAX_FIT, next)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (firstSaveRef.current) {
      firstSaveRef.current = false;
      return undefined;
    }
    // One state change per burst of edits, not one per keystroke.
    if (!savingRef.current) {
      savingRef.current = true;
      setSavedState('saving');
    }
    const timer = window.setTimeout(() => {
      savingRef.current = false;
      const ok = saveProject({
        number,
        name,
        bg,
        baseMap,
        unlockLabel,
        cardLabel,
        exportScale,
        exportFormat,
        cells,
      });
      setSavedState(ok ? 'saved' : 'error');
    }, 350);
    return () => window.clearTimeout(timer);
  }, [number, name, bg, baseMap, unlockLabel, cardLabel, exportScale, exportFormat, cells]);

  useEffect(
    () => () => {
      window.clearTimeout(toastTimerRef.current);
    },
    [],
  );

  // Give focus back to the button that opened the New card window.
  useEffect(() => {
    if (!chooserOpen && !paletteOpen && !publishOpen && triggerRef.current) {
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (trigger.isConnected) trigger.focus();
    }
  }, [chooserOpen, paletteOpen, publishOpen]);

  const openChooser = useCallback(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setChooserOpen(true);
  }, []);

  const openPalette = useCallback(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPaletteOpen(true);
  }, []);

  const runCommand = useCallback((command) => {
    setPaletteOpen(false);
    // After the menu has closed and focus is back where it was, so dialogs opened by a command restore it correctly.
    window.setTimeout(() => command.run(), 0);
  }, []);

  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setThemeChoice(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // The theme still switches for this visit.
    }
  }, [theme]);

  const chooseInk = useCallback((id) => {
    setInk(id);
    // Picking a color while erasing/sampling goes back to painting; Fill and Brush stay as they are.
    setTool((current) => (current === 'eraser' || current === 'picker' ? 'brush' : current));
  }, []);

  /* ----------------------------- actions ---------------------------- */

  const handleNumberChange = useCallback((next) => {
    pristineRef.current = false;
    setNumber(next);
  }, []);

  const handleNameChange = useCallback((event) => {
    pristineRef.current = false;
    setName(event.target.value.toUpperCase().slice(0, 32));
  }, []);

  const handleBackgroundChange = useCallback((nextBg) => {
    pristineRef.current = false;
    setBaseMap(null);
    setBg(nextBg);
  }, []);

  const applyProject = useCallback(
    (project) => {
      applyCard(project);
      applyCells(project.cells);
    },
    [applyCard, applyCells],
  );

  /** Replace the card being edited. Undo (button, \u2318Z or the message) brings the old card back. */
  const startCard = useCallback(
    (project, message) => {
      pushUndo({ cells: cellsRef.current, card: { ...liveRef.current } });
      applyProject(project);
      setChooserOpen(false);
      setZoomFactor(1);
      pristineRef.current = false;
      showToast(message, {
        label: 'Undo',
        run: () => {
          undo();
          showToast('Previous card restored');
        },
      });
    },
    [applyProject, pushUndo, showToast, undo],
  );

  const startBlank = useCallback(
    (cardNumber) => {
      const target = cardNumber ?? nextCardNumber(deckMeta ? deckMeta.length : EXAMPLES.length);
      startCard(makeBlankProject(target), `New card ${target} ready`);
    },
    [deckMeta, startCard],
  );

  const openExample = useCallback(
    (example) => {
      const candidate = deckMeta ? deckMeta[example.number - 1] : null;
      const matches =
        candidate &&
        typeof candidate.name === 'string' &&
        candidate.name.trim().toUpperCase() === example.name.toUpperCase();
      startCard(makeExampleProject(example, matches ? candidate : null), `${example.name} opened`);
    },
    [deckMeta, startCard],
  );

  const handleExport = useCallback(async () => {
    try {
      const file = await renderCardFile(
        { cells: cellsRef.current, bg, baseMap, number, name },
        exportScale,
        exportFormat,
      );
      const target = exportFilename(number, exportFormat, exportScale);
      const url = URL.createObjectURL(file.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = target;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(
        `${target} downloaded`,
        number < MAX_DECK
          ? { label: 'Next card', run: () => startBlank(number + 1) }
          : null,
      );
    } catch {
      showToast('Download failed — please try again');
    }
  }, [bg, baseMap, number, name, exportScale, exportFormat, showToast, startBlank]);

  /** The exact file Publish uses: JPEG, 1×, whatever the Export settings say. */
  const renderPublishFile = useCallback(
    () => renderCardFile({ cells: cellsRef.current, bg, baseMap, number, name }, 1, 'jpg'),
    [bg, baseMap, number, name],
  );

  const openPublish = useCallback(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Frozen when the dialog opens: saving changes the deck, and "next card" would turn into "replaces card N".
    setPublishSnapshot({
      ...(status || { kind: 'ok', text: 'Next card in the deck' }),
      stamp: Date.now(),
    });
    setPublishOpen(true);
  }, [status]);

  const closePublish = useCallback(() => setPublishOpen(false), []);

  const refreshDeck = useCallback(async () => {
    try {
      const response = await fetch(siteUrl('/data/cards.json'), { cache: 'no-store' });
      const data = response.ok ? await response.json() : null;
      if (data && Array.isArray(data.cards)) setDeckMeta(data.cards);
    } catch {
      // The deck line simply keeps its last value.
    }
  }, []);

  // "Fix" in the checklist: close the dialog and land on the field, opening its section if it was collapsed.
  const focusField = useCallback((id) => {
    triggerRef.current = null;
    setPublishOpen(false);
    window.setTimeout(() => {
      const field = document.getElementById(id);
      if (!field) return;
      const hidden = field.closest('[hidden]');
      if (hidden && hidden.id) {
        const toggle = document.querySelector(`[aria-controls="${hidden.id}"]`);
        if (toggle) toggle.click();
      }
      window.setTimeout(() => field.focus(), 30);
    }, 30);
  }, []);

  const applySlot = useCallback(
    (slot) => {
      setPublishOpen(false);
      handleNumberChange(slot);
      showToast(`Card number set to ${slot}`);
    },
    [handleNumberChange, showToast],
  );

  const nextAfterPublish = useCallback(() => {
    setPublishOpen(false);
    startBlank(Math.min(MAX_DECK, number + 1));
  }, [number, startBlank]);

  /** A card from its image: the deck's own JPEG, or a file the person picks. */
  const openFromImage = useCallback(
    async (source, cardNumber) => {
      try {
        const result = await readCardImage(source);
        const meta = deckMeta ? deckMeta[cardNumber - 1] : null;
        startCard(
          {
            number: clampNumber(cardNumber, 1, MAX_DECK),
            name: meta && typeof meta.name === 'string' ? meta.name.toUpperCase().slice(0, 32) : '',
            bg: result.bg,
            baseMap: result.baseMap,
            unlockLabel: meta && typeof meta.unlockLabel === 'string' ? meta.unlockLabel : '',
            cardLabel: meta && typeof meta.cardLabel === 'string' ? meta.cardLabel : '',
            cells: result.cells,
          },
          `Card ${cardNumber} opened from its image`,
        );
      } catch (error) {
        setChooserOpen(false);
        showToast(error && error.message ? error.message : 'That image could not be opened');
      }
    },
    [deckMeta, startCard, showToast],
  );

  const openDeckCard = useCallback(
    (cardNumber) => {
      const meta = deckMeta ? deckMeta[cardNumber - 1] : null;
      const img = meta && typeof meta.img === 'string' && meta.img.startsWith('/cards/') ? meta.img : cardImagePath(cardNumber);
      return openFromImage(siteUrl(img), cardNumber);
    },
    [deckMeta, openFromImage],
  );

  const handleImageFile = useCallback(
    (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      const guess = /card\D*(\d{1,2})/i.exec(file.name);
      const target = guess ? clampNumber(guess[1], 1, MAX_DECK) : nextCardNumber(deckMeta ? deckMeta.length : EXAMPLES.length);
      openFromImage(file, target);
    },
    [deckMeta, openFromImage],
  );

  const pickImageFile = useCallback(() => {
    if (fileInputRef.current) fileInputRef.current.click();
  }, []);

  const handleCopyJson = useCallback(async () => {
    const ok = await writeClipboardText(jsonText);
    if (ok) {
      setShowJson(false);
      showToast('Deck entry copied');
      return;
    }
    // Clipboard blocked: reveal the entry, already selected, so ⌘C still works.
    setShowJson(true);
    window.setTimeout(() => selectNodeContents(jsonRef.current), 60);
    showToast(`Copy blocked — entry selected, press ${mod}C`);
  }, [jsonText, mod, showToast]);

  const handleClear = useCallback(() => {
    if (!cellsRef.current.some((ch) => ch !== '.')) return;
    pushUndo({ cells: cellsRef.current });
    applyCells(emptyCells());
    pristineRef.current = false;
    showToast(`Artwork cleared — undo with ${mod}Z`);
  }, [applyCells, pushUndo, mod, showToast]);

  /* ------------------------- pointer painting ----------------------- */

  const cellFromEvent = useCallback((event) => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = ((event.clientX - rect.left) / rect.width) * CARD_W;
    const y = ((event.clientY - rect.top) / rect.height) * CARD_H;
    const c = Math.floor((x - GRID_X) / CELL);
    const r = Math.floor((y - GRID_Y) / CELL);
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return null;
    return { r, c };
  }, []);

  const updateHover = useCallback((cell) => {
    setHover((previous) => {
      if (!cell) return previous === null ? previous : null;
      if (previous && previous.r === cell.r && previous.c === cell.c) return previous;
      return cell;
    });
  }, []);

  const footprintIndices = (r, c, size, mirrorOn) => {
    const offset = Math.floor((size - 1) / 2);
    const out = [];
    for (let dr = 0; dr < size; dr += 1) {
      for (let dc = 0; dc < size; dc += 1) {
        const rr = r - offset + dr;
        const cc = c - offset + dc;
        if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
        out.push(rr * COLS + cc);
        if (mirrorOn) {
          const mc = COLS - 1 - cc;
          if (mc !== cc) out.push(rr * COLS + mc);
        }
      }
    }
    return out;
  };

  const paintStrokePath = (from, to) => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    const points = bresenham(from, to);
    const affected = new Set();
    for (const point of points) {
      for (const index of footprintIndices(point.r, point.c, stroke.size, stroke.mirror)) {
        affected.add(index);
      }
    }
    let next = cellsRef.current;
    let changed = false;
    for (const index of affected) {
      if (next[index] !== stroke.ink) {
        if (!changed) {
          next = next.slice();
          changed = true;
        }
        next[index] = stroke.ink;
      }
    }
    if (!changed) return;
    if (!stroke.changed) {
      pushUndo({ cells: stroke.base });
      stroke.changed = true;
    }
    applyCells(next);
    pristineRef.current = false;
  };

  const pickColorAt = (cell) => {
    const index = cell.r * COLS + cell.c;
    const code = cellsRef.current[index];
    let picked = code;
    if (!picked || picked === '.') {
      picked = baseCharAt(index, bg, baseMap) === 'P' ? 'W' : 'T';
    }
    setInk(picked);
  };

  const floodFillAt = (cell, fillInk) => {
    const base = cellsRef.current;
    const startIndex = cell.r * COLS + cell.c;
    const target = base[startIndex];
    if (target === fillInk) return;
    const next = base.slice();
    const stack = [startIndex];
    next[startIndex] = fillInk;
    while (stack.length) {
      const index = stack.pop();
      const r = Math.floor(index / COLS);
      const c = index % COLS;
      if (r > 0) {
        const n = index - COLS;
        if (base[n] === target && next[n] !== fillInk) {
          next[n] = fillInk;
          stack.push(n);
        }
      }
      if (r < ROWS - 1) {
        const n = index + COLS;
        if (base[n] === target && next[n] !== fillInk) {
          next[n] = fillInk;
          stack.push(n);
        }
      }
      if (c > 0) {
        const n = index - 1;
        if (base[n] === target && next[n] !== fillInk) {
          next[n] = fillInk;
          stack.push(n);
        }
      }
      if (c < COLS - 1) {
        const n = index + 1;
        if (base[n] === target && next[n] !== fillInk) {
          next[n] = fillInk;
          stack.push(n);
        }
      }
    }
    pushUndo({ cells: base });
    applyCells(next);
    pristineRef.current = false;
  };

  const handlePointerDown = (event) => {
    if (event.button !== 0 && event.button !== 2) return;
    if (strokeRef.current) return;
    const cell = cellFromEvent(event);
    if (!cell) return;

    if (document.activeElement instanceof HTMLElement) {
      const tag = document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') document.activeElement.blur();
    }

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic / older pointer implementations may not support capture.
    }

    const isRight = event.button === 2;

    if (!isRight && event.altKey) {
      pickColorAt(cell);
      updateHover(cell);
      return;
    }
    if (!isRight && tool === 'picker') {
      pickColorAt(cell);
      updateHover(cell);
      return;
    }
    if (!isRight && tool === 'fill') {
      floodFillAt(cell, ink);
      updateHover(cell);
      return;
    }

    const strokeInk = isRight || tool === 'eraser' ? '.' : ink;
    strokeRef.current = {
      pointerId: event.pointerId,
      base: cellsRef.current,
      ink: strokeInk,
      size: brushSize,
      mirror,
      changed: false,
      last: cell,
    };
    paintStrokePath(cell, cell);
    updateHover(cell);
  };

  const handlePointerMove = (event) => {
    const cell = cellFromEvent(event);
    updateHover(cell);
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    if (!cell) return;
    const last = stroke.last;
    if (last && last.r === cell.r && last.c === cell.c) return;
    paintStrokePath(last || cell, cell);
    stroke.last = cell;
  };

  const finishStroke = (event) => {
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    strokeRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore capture release errors.
    }
    if (event.type === 'pointercancel' || event.pointerType !== 'mouse') {
      updateHover(null);
    }
  };

  const handlePointerLeave = () => {
    if (!strokeRef.current) updateHover(null);
  };

  const handleContextMenu = (event) => {
    event.preventDefault();
  };

  /* ----------------------------- keyboard --------------------------- */

  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const tag = target && target.tagName ? target.tagName : '';
      const typing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target && target.isContentEditable);
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      // The publish dialog handles its own keys.
      if (publishOpen) return;

      if (meta && key === 'k') {
        event.preventDefault();
        if (paletteOpen) setPaletteOpen(false);
        else openPalette();
        return;
      }
      if (paletteOpen) {
        if (event.key === 'Escape') setPaletteOpen(false);
        return;
      }
      if (chooserOpen && event.key === 'Tab' && modalRef.current) {
        const items = [...modalRef.current.querySelectorAll('button:not(:disabled)')];
        if (items.length) {
          const first = items[0];
          const last = items[items.length - 1];
          const inside = modalRef.current.contains(document.activeElement);
          if (event.shiftKey && (!inside || document.activeElement === first)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
            event.preventDefault();
            first.focus();
          }
        }
        return;
      }
      if (meta && key === 's') {
        event.preventDefault();
        if (event.shiftKey) handleExport();
        else openPublish();
        return;
      }
      if (typing) {
        if (event.key === 'Escape' && target instanceof HTMLElement) target.blur();
        return;
      }
      if (chooserOpen) {
        if (event.key === 'Escape') setChooserOpen(false);
        return;
      }
      if (meta && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (meta && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (meta || event.altKey) return;

      if (key === 'b') setTool('brush');
      else if (key === 'e') setTool('eraser');
      else if (key === 'f' || key === 'g') setTool('fill');
      else if (key === 'i') setTool('picker');
      else if (key === 'm' || key === 'x') setMirror((value) => !value);
      else if (key === 'n') openChooser();
      else if (key >= '1' && key <= '5') {
        const found = INKS.find((item) => item.key === key);
        if (found) {
          setInk(found.id);
          // Same as clicking a swatch: picking a colour while erasing/sampling
          // goes back to painting, but Fill and Brush stay as they are.
          setTool((current) => (current === 'eraser' || current === 'picker' ? 'brush' : current));
        }
      } else if (key === '[') setBrushSize((size) => Math.max(1, size - 1));
      else if (key === ']') setBrushSize((size) => Math.min(3, size + 1));
      else if (key === '0') setZoomFactor(1);
      else if (key === '+' || key === '=') {
        setZoomFactor((factor) => Math.min(ZOOM_MAX, factor * ZOOM_STEP));
      } else if (key === '-') {
        setZoomFactor((factor) => Math.max(ZOOM_MIN, factor / ZOOM_STEP));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [chooserOpen, paletteOpen, publishOpen, undo, redo, handleExport, openPublish, openChooser, openPalette]);

  const zoomBy = (direction) => {
    setZoomFactor((factor) => {
      const next = direction > 0 ? factor * ZOOM_STEP : factor / ZOOM_STEP;
      return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    });
  };

  /* ------------------------------- render --------------------------- */

  const previewWidth = CARD_W * previewScale;
  const previewHeight = CARD_H * previewScale;
  const deckCount = deckMeta ? deckMeta.length : EXAMPLES.length;
  const deckNote = (() => {
    if (status && status.kind === 'replace') {
      const moved = status.existingImg && status.existingImg !== cardImagePath(number);
      return `Replace entry ${number} in public/data/cards.json.${moved ? ` The image changes to ${siteFile}, so the old file can go.` : ''}`;
    }
    if (status && status.kind === 'gap') {
      return `Cards go in order. Make ${nextCardNumber(deckCount)} first, or use ${nextCardNumber(deckCount)} for this one.`;
    }
    return 'Paste it at the end of public/data/cards.json, or let Publish do it.';
  })();
  // Deck cards past the four built-in ones: opened from their own image.
  const laterCards = (deckMeta || [])
    .map((card, index) => ({ card, slot: index + 1 }))
    .filter(({ slot }) => !EXAMPLES.some((example) => example.number === slot));
  const savedText = savedState === 'saving' ? 'Saving…' : savedState === 'error' ? 'Not saved' : 'Saved';

  const commands = [];
  if (paletteOpen) {
    const add = (group, id, label, run, extra = {}) =>
      commands.push({ id, group, label, run, search: `${label} ${group} ${extra.keywords || ''}`.toLowerCase(), ...extra });
    add('Card', 'new-card', 'New card…', openChooser, { kbd: 'N', Icon: PlusIcon, keywords: 'create blank start' });
    add('Card', 'publish', `Publish card ${number}…`, openPublish, { kbd: `${mod}S`, Icon: UploadIcon, keywords: 'save site upload commit push deploy git' });
    add('Card', 'download', `Download ${filename}`, handleExport, { kbd: `${mod}⇧S`, Icon: DownloadIcon, keywords: 'export png jpg save image' });
    add('Card', 'copy-json', 'Copy JSON entry', handleCopyJson, { keywords: 'cards.json deck entry clipboard' });
    add('Card', 'next-number', 'Next card number', () => handleNumberChange(clampNumber(number + 1, 1, MAX_DECK)), { keywords: 'increase plus' });
    add('Card', 'prev-number', 'Previous card number', () => handleNumberChange(clampNumber(number - 1, 1, MAX_DECK)), { keywords: 'decrease minus' });
    EXAMPLES.forEach((example) =>
      add('Open from deck', `open-${example.id}`, `${example.name} (card ${example.number})`, () => openExample(example), {
        keywords: 'open load existing',
      }),
    );
    add('Card', 'open-image', 'Open an image file…', pickImageFile, { keywords: 'import upload png jpg card picture' });
    add('Edit', 'undo', 'Undo', undo, { kbd: `${mod}Z`, Icon: UndoIcon });
    add('Edit', 'redo', 'Redo', redo, { kbd: `${mod}⇧Z`, Icon: RedoIcon });
    add('Edit', 'clear', 'Clear artwork', handleClear, { Icon: TrashIcon, keywords: 'erase all reset' });
    TOOL_META.forEach((item) =>
      add('Tools', `tool-${item.id}`, item.label, () => setTool(item.id), { kbd: item.key, Icon: item.Icon, current: tool === item.id }),
    );
    add('Tools', 'mirror', 'Mirror left / right', () => setMirror((value) => !value), { kbd: 'M', Icon: MirrorIcon, current: mirror, keywords: 'symmetry' });
    [1, 2, 3].forEach((size) =>
      add('Brush size', `size-${size}`, `${size}×${size} dots`, () => setBrushSize(size), { current: brushSize === size, keywords: 'brush' }),
    );
    INKS.forEach((item) =>
      add('Color', `ink-${item.id}`, item.name, () => chooseInk(item.id), { kbd: item.key, current: ink === item.id, keywords: 'colour ink paint' }),
    );
    BACKGROUND_OPTIONS.forEach((option) =>
      add('Background', `bg-${option.id}`, option.label, () => handleBackgroundChange(option.id), {
        current: bg === option.id && !baseMap,
        keywords: 'texture pattern',
      }),
    );
    EXPORT_FORMATS.forEach((format) =>
      add('Export format', `format-${format}`, format === 'jpg' ? 'JPG (what the site loads)' : 'PNG (lossless, for sharing)', () => setExportFormat(format), {
        current: exportFormat === format,
        keywords: 'image type jpeg png',
      }),
    );
    EXPORT_SCALES.forEach((scale) =>
      add('Export size', `scale-${scale}`, `${scale}× (${CARD_W * scale}×${CARD_H * scale})`, () => setExportScale(scale), {
        current: exportScale === scale,
        keywords: 'resolution',
      }),
    );
    add('View', 'zoom-in', 'Zoom in', () => zoomBy(1), { kbd: '+', Icon: PlusIcon });
    add('View', 'zoom-out', 'Zoom out', () => zoomBy(-1), { kbd: '−', Icon: MinusIcon });
    add('View', 'zoom-fit', 'Fit to window', () => setZoomFactor(1), { kbd: '0', Icon: FitIcon, keywords: 'reset' });
    add('Preferences', 'theme', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', toggleTheme, {
      Icon: theme === 'dark' ? SunIcon : MoonIcon,
      keywords: 'appearance dark light mode',
    });
  }

  const renderTool = (item) => {
    const ToolIcon = item.Icon;
    return (
      <button
        key={item.id}
        type="button"
        className={`item tool ${tool === item.id ? 'active' : ''}`}
        data-tool={item.id}
        onClick={() => setTool(item.id)}
        aria-pressed={tool === item.id}
      >
        <ToolIcon size={16} />
        <span className="item-label">{item.label}</span>
        <Kbd>{item.key}</Kbd>
      </button>
    );
  };

  const searchButton = (
    <button
      type="button"
      className="icon-btn"
      data-action="palette"
      onClick={openPalette}
      aria-label="Search and commands"
      data-tip="Search and commands"
      data-kbd={`${mod}K`}
    >
      <SearchIcon size={16} />
    </button>
  );
  const newCardButton = (
    <button
      type="button"
      className="icon-btn"
      data-action="new-card"
      onClick={openChooser}
      aria-label="New card"
      data-tip="New card"
      data-kbd="N"
    >
      <PlusIcon size={16} />
    </button>
  );
  const deckPct = Math.min(100, Math.round((deckCount / MAX_DECK) * 100));

  // Shell, as in Linear: a sidebar on the app background, then one inset panel
  // that holds a header, the work area and a properties pane. Rows are 28px,
  // selection is neutral, and the site green is the only accent.
  return (
    <div className="forge" ref={rootRef} data-theme={theme}>
      <div className="frame" inert={chooserOpen || paletteOpen || publishOpen}>
        <h1 className="sr-only">Card Forge</h1>

        {/* ----------------------------- sidebar ------------------------ */}
        <aside className="sidebar panel-left" aria-label="Drawing tools">
          {!narrow ? (
            <div className="sb-head">
              <a className="workspace" href={`${SITE_ORIGIN}/`} aria-label="Card Forge, back to the site">
                <LogoMark size={20} />
                <span className="brand">Card Forge</span>
              </a>
              <div className="spacer" />
              {searchButton}
              {newCardButton}
            </div>
          ) : null}

          <div className="sb-scroll">
            <Section id="tools" title="Tools" className="b-tools">
              <div className="list" role="toolbar" aria-label="Drawing tools" onKeyDown={arrowNav}>
                {TOOL_META.map(renderTool)}
                <button
                  type="button"
                  className={`item tool ${mirror ? 'active' : ''}`}
                  data-action="mirror"
                  onClick={() => setMirror((value) => !value)}
                  aria-pressed={mirror}
                >
                  <MirrorIcon size={16} />
                  <span className="item-label">Mirror</span>
                  <Kbd>M</Kbd>
                </button>
              </div>
            </Section>

            <Section
              id="size"
              title="Brush size"
              className="b-size"
              value={
                <span className="kbds" aria-hidden="true">
                  <Kbd>[</Kbd>
                  <Kbd>]</Kbd>
                </span>
              }
            >
              <div className="seg" role="group" aria-label="Brush size" data-orient="h" onKeyDown={arrowNav}>
                {[1, 2, 3].map((size) => (
                  <button
                    key={size}
                    type="button"
                    className={`seg-item ${brushSize === size ? 'active' : ''}`}
                    onClick={() => setBrushSize(size)}
                    aria-pressed={brushSize === size}
                    aria-label={`${size} by ${size} dot brush`}
                  >
                    {size}×{size}
                  </button>
                ))}
              </div>
            </Section>

            <Section id="color" title="Color" className="b-colour" value={activeInk.name}>
              <div className="list" role="group" aria-label="Ink colors" onKeyDown={arrowNav}>
                {INKS.map((item) => {
                  const active = ink === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`item swatch ${active ? 'active' : ''}`}
                      data-ink={item.id}
                      style={{ '--ink': item.hex }}
                      onClick={() => chooseInk(item.id)}
                      aria-pressed={active}
                      aria-label={`${item.name} (${item.key})`}
                    >
                      <span className="dot" aria-hidden="true" />
                      <span className="item-label">{item.name}</span>
                      <Kbd>{item.key}</Kbd>
                    </button>
                  );
                })}
              </div>
            </Section>

            <Section id="bg" title="Background" className="b-bg" value={backgroundName}>
              <div className="thumbs" role="group" aria-label="Background texture" data-orient="h" onKeyDown={arrowNav}>
                {BACKGROUND_OPTIONS.map((option) => {
                  const active = bg === option.id && !baseMap;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      className={`thumb swatch tile ${active ? 'active' : ''}`}
                      data-bg={option.id}
                      onClick={() => handleBackgroundChange(option.id)}
                      aria-pressed={active}
                      aria-label={option.label}
                      data-tip={option.label}
                    >
                      <PatternThumb patternId={option.id} />
                    </button>
                  );
                })}
              </div>
            </Section>
          </div>

          <div className="sb-foot b-title">
            <a className="item back-link" href={`${SITE_ORIGIN}/`}>
              <ChevronLeftIcon size={16} />
              <span className="item-label">Back to site</span>
            </a>
            <div className="deck-progress" role="group" aria-label="Deck progress">
              <div className="dp-row">
                <span className="dp-label">Deck</span>
                <span className="counter" aria-label={`${deckCount} of ${MAX_DECK} cards in the deck`}>
                  {deckCount}
                  <span className="count">/{MAX_DECK}</span>
                </span>
              </div>
              <div
                className="dp-bar"
                role="progressbar"
                aria-label="Cards in the deck"
                aria-valuemin={0}
                aria-valuemax={MAX_DECK}
                aria-valuenow={deckCount}
              >
                <span style={{ width: `${deckPct}%` }} />
              </div>
            </div>
          </div>
        </aside>

        {/* ------------------------------ main -------------------------- */}
        <div className="main">
          <div className="topbar">
            {narrow ? (
              <a className="icon-btn back" href={`${SITE_ORIGIN}/`} aria-label="Back to the site" data-tip="Back to the site">
                <ChevronLeftIcon size={16} />
              </a>
            ) : null}
            <nav className="crumbs" aria-label="Breadcrumb">
              <span className="crumb muted xs-hide">Cards</span>
              <ChevronDownIcon size={12} className="sep xs-hide" />
              <span className="crumb-card" aria-live="polite">
                <span className="crumb-num">{number}</span>
                <span className="crumb-name">{displayName(name)}</span>
              </span>
            </nav>
            <div className="spacer" />
            {narrow ? (
              <>
                {searchButton}
                {newCardButton}
              </>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              data-action="theme"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              data-tip={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            </button>
            <button type="button" className="btn primary" data-action="publish" onClick={openPublish}>
              <UploadIcon size={14} />
              <span>Publish</span>
              <span className="xs-hide">
                <Kbd>{mod}S</Kbd>
              </span>
            </button>
          </div>

          <div className="body">
            {/* --------------------------- canvas ------------------------ */}
            <div className="canvas-col">
              <div className="window b-window" ref={stageRef}>
                <p className="hint">Click or drag to paint · Right-click erases · Alt-click picks a color</p>
                <div className="stage-viewport">
                  <div className="stage-inner">
                    <div
                      className="card-stage"
                      style={{
                        width: `${previewWidth}px`,
                        height: `${previewHeight}px`,
                        borderRadius: `${9 * previewScale}px`,
                      }}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={finishStroke}
                      onPointerCancel={finishStroke}
                      onPointerLeave={handlePointerLeave}
                      onContextMenu={handleContextMenu}
                    >
                      <PreviewCanvas
                        cells={cells}
                        bg={bg}
                        baseMap={baseMap}
                        number={number}
                        name={name}
                        fontsReady={fontsReady}
                        canvasRef={previewCanvasRef}
                      />
                      <OverlayCanvas
                        hover={hover}
                        tool={tool}
                        ink={ink}
                        brushSize={brushSize}
                        mirror={mirror}
                      />
                    </div>
                  </div>
                </div>

                <div className="dock" role="toolbar" aria-label="History and view">
                  <button
                    type="button"
                    className="icon-btn"
                    data-action="undo"
                    onClick={undo}
                    disabled={!historyState.canUndo}
                    aria-label="Undo"
                    data-tip="Undo"
                    data-kbd={`${mod}Z`}
                    data-tip-side="top"
                  >
                    <UndoIcon size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    data-action="redo"
                    onClick={redo}
                    disabled={!historyState.canRedo}
                    aria-label="Redo"
                    data-tip="Redo"
                    data-kbd={`${mod}⇧Z`}
                    data-tip-side="top"
                  >
                    <RedoIcon size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    data-action="clear"
                    onClick={handleClear}
                    disabled={!hasArtwork}
                    aria-label="Clear artwork"
                    data-tip="Clear artwork"
                    data-tip-side="top"
                  >
                    <TrashIcon size={16} />
                  </button>
                  <span className="dock-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => zoomBy(-1)}
                    aria-label="Zoom out"
                    data-tip="Zoom out"
                    data-kbd="−"
                    data-tip-side="top"
                  >
                    <MinusIcon size={16} />
                  </button>
                  <span className="zoom-value" aria-live="polite">
                    {zoomPct}%
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => zoomBy(1)}
                    aria-label="Zoom in"
                    data-tip="Zoom in"
                    data-kbd="+"
                    data-tip-side="top"
                  >
                    <PlusIcon size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    data-action="fit"
                    onClick={() => setZoomFactor(1)}
                    disabled={zoomFactor === 1}
                    aria-label="Fit to window"
                    data-tip="Fit to window"
                    data-kbd="0"
                    data-tip-side="top"
                  >
                    <FitIcon size={16} />
                  </button>
                </div>

              </div>
            </div>

            {/* ---------------------------- properties ------------------- */}
            <aside className="panel panel-right" aria-label="Card properties">
              <Section
                id="card"
                title="Card"
                className="b-card"
                value={
                  <span className="saved" data-saved={savedState}>
                    {savedText}
                  </span>
                }
              >
                <NumberField value={number} onChange={handleNumberChange} />
                <div className="prop">
                  <label className="prop-label" htmlFor="card-name">
                    Name
                  </label>
                  <input
                    id="card-name"
                    className="input name-input"
                    type="text"
                    value={name}
                    onChange={handleNameChange}
                    placeholder="Name your card"
                    maxLength={32}
                    autoComplete="off"
                    spellCheck="false"
                  />
                </div>
                {status ? (
                  <div className="prop prop-top">
                    <span className="prop-label">Deck</span>
                    <div className="status-row">
                      <p className={`status ${status.kind}`} data-status={status.kind}>
                        <StatusIcon kind={status.kind} size={14} />
                        <span>{status.text}</span>
                      </p>
                      {status.suggest ? (
                        <button type="button" className="btn status-action" onClick={() => handleNumberChange(status.suggest)}>
                          Use {status.suggest}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </Section>

              <Section id="export" title="Export" className="b-export" value={filename}>
                <div className="prop">
                  <span className="prop-label" id="export-format-label">
                    Type
                  </span>
                  <div className="seg" role="group" aria-labelledby="export-format-label" data-orient="h" onKeyDown={arrowNav}>
                    {EXPORT_FORMATS.map((format) => (
                      <button
                        key={format}
                        type="button"
                        className={`seg-item ${exportFormat === format ? 'active' : ''}`}
                        data-format={format}
                        onClick={() => setExportFormat(format)}
                        aria-pressed={exportFormat === format}
                        data-tip={format === 'jpg' ? 'What the site loads, like the cards already in the deck' : 'Lossless, for sharing or archiving'}
                      >
                        <span>{format.toUpperCase()}</span>
                        {format === 'jpg' ? <span className="seg-tag">site</span> : null}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="prop">
                  <span className="prop-label" id="export-size-label">
                    Size
                  </span>
                  <div className="seg" role="group" aria-labelledby="export-size-label" data-orient="h" onKeyDown={arrowNav}>
                    {EXPORT_SCALES.map((scale) => (
                      <button
                        key={scale}
                        type="button"
                        className={`seg-item size ${exportScale === scale ? 'active' : ''}`}
                        data-scale={scale}
                        onClick={() => setExportScale(scale)}
                        aria-pressed={exportScale === scale}
                        aria-label={`${scale} times, ${CARD_W * scale} by ${CARD_H * scale}`}
                        data-tip={scale === 1 ? 'Same size as the cards in the deck' : 'Sharper on retina screens'}
                      >
                        <span className="big">{scale}×</span>
                        <span className="small">
                          {CARD_W * scale}×{CARD_H * scale}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-col">
                  <button type="button" className="btn wide" data-action="download" onClick={handleExport}>
                    <DownloadIcon size={14} />
                    <span>Download {filename}</span>
                  </button>
                </div>
                <p className="note" data-note="export" data-site={forSite ? 'yes' : 'no'}>
                  {forSite
                    ? `${filename} is what the site loads.`
                    : `Not what the site loads (${siteFile}, 1×). Publish uses that.`}
                </p>
              </Section>

              <Section id="deck" title="Deck entry" className="b-deck" value="cards.json">
                <div className="field-col">
                  <label className="cap" htmlFor="unlock-label">
                    Unlock label
                  </label>
                  <textarea
                    id="unlock-label"
                    className="input"
                    rows={2}
                    value={unlockLabel}
                    onChange={(event) => {
                      pristineRef.current = false;
                      setUnlockLabel(event.target.value.replace(/\s*\n\s*/g, ' ').slice(0, 160));
                    }}
                    onKeyDown={blurOnEnter}
                    placeholder="Unlocked from designing a VR app"
                    maxLength={160}
                    autoComplete="off"
                  />
                </div>
                <div className="field-col">
                  <label className="cap" htmlFor="card-label">
                    Card label
                  </label>
                  <textarea
                    id="card-label"
                    className="input"
                    rows={2}
                    value={cardLabel}
                    onChange={(event) => {
                      pristineRef.current = false;
                      setCardLabel(event.target.value.replace(/\s*\n\s*/g, ' ').slice(0, 200));
                    }}
                    onKeyDown={blurOnEnter}
                    placeholder="Grants ability to…"
                    maxLength={200}
                    autoComplete="off"
                  />
                </div>
                {showJson ? (
                  <div className="json" aria-label="cards.json entry">
                    <pre
                      ref={jsonRef}
                      title="Click to select"
                      onClick={(event) => selectNodeContents(event.currentTarget)}
                    >
                      {jsonText}
                    </pre>
                  </div>
                ) : null}
                <div className="field-col">
                  <button type="button" className="btn wide" data-action="copy-json" onClick={handleCopyJson}>
                    Copy JSON entry
                  </button>
                </div>
                <p className="note" data-note="deck">
                  {deckNote}
                </p>
              </Section>
            </aside>
          </div>
        </div>
      </div>

      <div className={`toast ${toast ? 'show' : ''}`} role="status" aria-live="polite">
          <span className="toast-text">{toast?.message || ''}</span>
          {toast?.action ? (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                const run = toast.action.run;
                window.clearTimeout(toastTimerRef.current);
                setToast(null);
                run();
              }}
            >
              {toast.action.label}
            </button>
          ) : null}
        </div>

      {chooserOpen && (
        <div
          className="overlay modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setChooserOpen(false);
          }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="chooser-title" ref={modalRef}>
            <div className="modal-head">
              <h2 id="chooser-title" className="modal-title">
                New card
              </h2>
              <button type="button" className="btn ghost" onClick={() => setChooserOpen(false)}>
                Close <Kbd>Esc</Kbd>
              </button>
            </div>

            <div className="modal-body">
              <p className="sec-title">Start from scratch</p>
              <button
                type="button"
                className="item blank-tile"
                data-example="blank"
                onClick={() => startBlank()}
                autoFocus
              >
                <PlusIcon size={16} />
                <span className="item-label">Blank card</span>
                <span className="tile-meta">
                  Card {nextCardNumber(deckCount)} of {MAX_DECK}
                </span>
              </button>

              <p className="sec-title">Or open a card from the deck</p>
              <div className="tile-row">
                {EXAMPLES.map((example) => (
                  <button
                    key={example.id}
                    type="button"
                    className="tile"
                    data-example={example.id}
                    onClick={() => openExample(example)}
                  >
                    <ExampleThumb example={example} fontsReady={fontsReady} />
                    <span className="tile-name">{example.name}</span>
                    <span className="tile-meta">Card {example.number}</span>
                  </button>
                ))}
                {laterCards.map(({ card, slot }) => (
                  <button
                    key={`deck-${slot}`}
                    type="button"
                    className="tile"
                    data-deck={slot}
                    onClick={() => openDeckCard(slot)}
                  >
                    <img
                      className="example-thumb"
                      src={siteUrl(card && typeof card.img === 'string' && card.img.startsWith('/cards/') ? card.img : cardImagePath(slot))}
                      alt=""
                      loading="lazy"
                    />
                    <span className="tile-name">{String((card && card.name) || `Card ${slot}`)}</span>
                    <span className="tile-meta">Card {slot}</span>
                  </button>
                ))}
              </div>

              <p className="sec-title">Or from an image</p>
              <button type="button" className="item blank-tile" data-action="open-image" onClick={pickImageFile}>
                <UploadIcon size={16} />
                <span className="item-label">Open an image file…</span>
                <span className="tile-meta">PNG or JPG, 246×348</span>
              </button>
            </div>

            <p className="modal-note">
              {hasArtwork
                ? 'This replaces the card you are working on. You can undo it right after.'
                : 'Opened cards are copies — the files in public/cards are only changed when you publish.'}
            </p>
          </div>
        </div>
      )}

      {publishOpen && publishSnapshot ? (
        <PublishDialog
          number={number}
          name={name}
          entry={entry}
          fontOutcome={fontOutcome}
          hasArtwork={hasArtwork}
          snapshot={publishSnapshot}
          deckMeta={deckMeta}
          modalRef={publishRef}
          renderFile={renderPublishFile}
          onClose={closePublish}
          onDeckChanged={refreshDeck}
          onUseNumber={applySlot}
          onFixField={focusField}
          onNextCard={nextAfterPublish}
          copyText={writeClipboardText}
          showToast={showToast}
        />
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-file="card-image"
        onChange={handleImageFile}
      />

      {paletteOpen && <CommandPalette commands={commands} onRun={runCommand} onClose={() => setPaletteOpen(false)} />}

      <Tooltip rootRef={rootRef} />
    </div>
  );
}

export default CardBuilder;
