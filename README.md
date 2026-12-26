# Card Forge

Design the dot-matrix milestone cards of the Modifier Deck on [kashyaprayas.com](https://kashyaprayas.com), and publish them to the site: the right image type, the right size, and the `cards.json` entry that goes with it.

- **Hosted:** <https://kashyaprayas.github.io/card-forge/>
- **Source of the deck:** the builder reads the live site (`/data/cards.json`, the card images and the Stara font), so it always knows which slot is next and what is already on the site. Nothing is copied into this repository.

This is its own app, separate from the portfolio. It writes nothing by itself: the hosted builder gives you the files and the commands, and a local run can do the commits for you.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static files in dist/
npm test           # unit + dev-API tests (no browser needed)
npm run lint
```

### Publish in one click (local only)

Clone this repo next to the site's repo, then point the builder at the site's folder:

```bash
cp .env.example .env.local     # FORGE_SITE=../Website2025
npm run dev
```

With `FORGE_SITE` set, the dev server reads the deck from that folder (so you see unpushed cards too) and the Publish dialog can save, commit, push and deploy **in the site's repo**. Without it, Publish lists the same steps for you to do by hand. The dev server prints `Card Forge: publishing to <folder>` when the link is on, or says why it is off.

What the dev API will and will not do:

- It exists only under `npm run dev`, only when `FORGE_SITE` names a folder that has `public/data/cards.json`. `npm run build` and `npm run preview` never include it, so the hosted builder cannot write anything.
- It answers only to `localhost`, `127.0.0.1` and `[::1]`, only for same-origin requests carrying a token that only the page it serves can read, and runs one step at a time.
- It writes only `public/cards/cardN.jpg` and `public/data/cards.json` in the site folder, runs fixed `git` / `npm` commands without a shell, never forces a push, and commits only those two files (everything else you have changed stays out).
- It also serves, read-only and from a short list, the deck file, the card images and the three Stara font files of that folder to the builder page.

## Using the builder

### Making a card

1. **New card** (the `+` in the sidebar, or `N`) → *Blank card*, one of the cards already in the deck, or **Open an image file** (see below). Opened cards are copies.
2. Set the **number** and **name** in the properties pane on the right, and the **unlock label** and **card label** under *Deck entry*. The *Deck* row tells you where the card sits in `cards.json`: next in the deck, replacing an existing card, or skipping a slot (with a one-click fix). The progress at the bottom of the sidebar (`4/42`) is the number of cards in the deck, the same as on the Modifier Deck page.
3. Draw. Tools, color and background are in the sidebar, next to the card.
4. **Publish** (top right, `Cmd/Ctrl + S`). See below.

### Getting a card onto the site

The site needs two things for card *N*, and **Publish** produces both:

| File | What it must be |
| --- | --- |
| `public/cards/cardN.jpg` | **JPEG**, 246 × 348, saved at maximum quality with full color resolution (4:4:4), exactly like the cards already there. The extension matters: the site's `src/sections/Home.jsx` loads `/cards/card{N}.jpg` by position. |
| `public/data/cards.json` | One entry per card, in order (slot *N* is the *N*th entry), with `img` set to `/cards/cardN.jpg`. |

Publish opens a checklist first (artwork, name, labels, slot, and the image itself, checked from its real bytes: type, size, color sampling, weight). Problems that would break the site (no name or labels, a skipped slot, a wrong-size image) turn Save off and have a **Fix** button. When a card replaces one that is live, the old and new images are shown side by side.

**Run locally with `FORGE_SITE` set** (see below), the dialog does the whole job, one button per step. Nothing runs on its own, and Deploy asks a second time:

1. **Repository** (only if needed): *Initialize repository* when the folder is not a git repo yet, then *Connect GitHub* with the repository URL.
2. **Save**: writes `public/cards/cardN.jpg` and adds or replaces the entry in `cards.json`, keeping the file's layout so git shows only that card's lines.
3. **Commit**: commits exactly those two files, with an editable message (`Add card 5: NAME` / `Update card 5: NAME`). Anything else you have changed, staged or not, stays out of the commit.
4. **Push**: `git push` of the current branch. Never forced; if the remote has newer commits it stops and tells you to `git pull --rebase`.
5. **Deploy**: `npm run deploy`. It builds what is on disk, not just the commit, so the dialog tells you how many other changed files will go live too. GitHub Pages takes a minute or two to update.

Save, Commit and Push are worked out from the files and git, so reopening the dialog (or reloading the page) shows where you are. Deploy cannot be read back from anywhere, so it is remembered only while the tab stays open. A failed step shows git's own explanation and a next step, and can be retried.

**On the hosted builder, or anywhere `FORGE_SITE` is not set,** it cannot write to your site, so the same dialog lists three by-hand steps: download `cardN.jpg`, copy the full updated `cards.json`, and copy the four terminal commands (plus `git init` help if the folder is not a repo yet).

**Download** (Export section, `Cmd/Ctrl + Shift + S`) is separate and is for sharing: JPG or PNG at 1×, 2× or 4×. Only JPG at 1× is the site's file; anything else is named `cardN@2x.png` and so on, with a note, so it cannot be mistaken for it.

### Opening a card again

*New card* lists every card in the deck. The four original cards open from copies built into the builder; any card after those (the ones you publish) is rebuilt from its own JPEG on the site, dot by dot. **Open an image file** does the same for a PNG or JPG you have: 246 × 348, or 2× / 4× of that, and it has to look like a card. Name and labels come from `cards.json` when the number is in the deck. A Teal dot over a pale ground looks the same as a teal ground, so such a card may come back with a custom texture (shown as *Original*); it renders identically.

### What's in it

- **Same card as the deck:** 246 × 348 frame, 37 × 44 dot matrix, header numeral, black footer strip, Stara type (loaded from the site, see *Fonts*). The four existing cards re-render within a hair of the originals.
- **Tools:** Brush (1×1 – 3×3), Eraser, Fill, Picker, left/right Mirror, Undo / Redo / Clear. **Right-click** erases, **Alt-click** picks the color under the cursor.
- **Color:** Dark Green, Black, White, Lime, Teal.
- **Command menu:** `Cmd/Ctrl + K` (or the search button in the sidebar) lists every action with its shortcut: publish, download, tools, colors, backgrounds, export type and size, zoom, open a card or an image, copy JSON, theme. Type to filter, arrows to move, `Enter` to run, `Esc` to close. What is currently on is marked with a green check.
- **Background:** Stripes, Weave, Circuit, Diamond, Plain. Opened deck cards keep their original texture (shown as *Original*).
- **Export:** JPG (what the site loads) or PNG, at 1× (246 × 348, matches the current files), 2× or 4×.
- **Safe by default:** the current card autosaves in your browser. Opening a different card is a step in the undo history, so **Undo** (button or `Cmd/Ctrl + Z`) brings the old card back with its name, number and labels, with no time limit; **Redo** goes forward again. Opened deck cards are copies, so nothing in the site's `public/cards/` is touched. History is kept until you reload the page.
- **Light and dark:** follows the system setting; the moon / sun button in the header (or the command menu) overrides it, and the choice is remembered.

### Design system

The builder is styled like Linear, with the site's green as its only brand color. It deliberately does **not** reuse the site's teal-tinted surfaces or Stara for its own interface (Stara is only used to draw the cards). Keep to these rules when adding to it (the test checks below enforce most of them).

- **Shell:** a 240px sidebar on the app background, then one inset rounded panel (8px margin, 8px radius, 1px border) holding a 44px header, the work area and a 296px properties pane. Panels are divided by hairlines, not boxes. Under 900px it stacks into one column: header, card, tools, properties.
- **Type:** Inter Variable (`@fontsource-variable/inter`, bundled with the app) at 13px with `-0.011em` tracking and the `cv01` / `ss03` alternates. Sizes 11 / 12 / 13 / 15px. Weights 450 / 510 / 590 only.
- **Tokens:** semantic CSS variables on `.forge` (`--bg-app`, `--bg-main`, `--bg-canvas`, `--bg-elevated`, `--bg-hover`, `--bg-active`, `--line`, `--line-strong`, `--text`, `--text-2` / `-3` / `-4`, `--accent*`, `--r-*`, `--shadow-*`, `--speed-*`). Surfaces and text are true neutral greys; light values are the default and `.forge[data-theme="dark"]` overrides them. Components use tokens only, never raw colors.
- **Accent:** the site green (`--dark-green`), used sparingly: the selected tool's icon, the selected color's ring, the primary button, the deck progress and status. Text on the green is white on `--accent-strong` (4.9:1); green text uses `--accent-text`.
- **Rows:** 28px on a 4px grid for rows, buttons, inputs and section heads. Hover is a neutral wash, selected is a slightly stronger wash plus a green icon (no weight change, so nothing shifts), and every shortcut is shown as a chip on the right.
- **Layers:** shadows are for floating things only (the toolbar, toast, menus, dialogs). Everything else is flat.
- **Interactions:** collapsible sections that keep showing their value, arrow-key navigation in lists, one tooltip system (short delay, instant between neighbours, shown on keyboard focus too, with the shortcut), a command menu, and a toast with Undo.
- **Failure color:** one more token, `--danger`, used only on a failed step or a blocking problem, always with an icon and words.
- **Accessibility:** one visible focus ring, text contrast checked in both themes (4.5:1, placeholders and disabled 3:1), 40px touch targets and 16px inputs on touch screens, `prefers-contrast: more` supported.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `B`, `E`, `F`, `I` | Brush, Eraser, Fill, Picker |
| `1`–`5` | Dark Green, Black, White, Lime, Teal |
| `[` / `]` | Smaller / larger brush |
| `M` (or `X`) | Mirror on / off |
| `Cmd/Ctrl + Z` | Undo (also steps back over opening another card) |
| `Cmd/Ctrl + Shift + Z` or `Ctrl + Y` | Redo |
| `Cmd/Ctrl + S` | Publish |
| `Cmd/Ctrl + Shift + S` | Download the current export |
| `+` / `-` / `0` | Zoom in / out / fit |
| `N` | New card |
| `Cmd/Ctrl + K` | Command menu |
| `↑` `↓` / `←` `→` / `Home` `End` | Move through a focused list or segmented control |
| `Esc` | Close the command menu, the Publish dialog or the New card window |

## Project

### Fonts

The cards are typeset in **Stara**, which is licensed to the site and is **not in this repository**. The builder loads it at run time: from the `FORGE_SITE` folder when that is set, otherwise from the live site, by reading the font files out of its stylesheet. If it cannot be loaded (offline, or the site is down) the builder says so, and Publish is blocked, because a card drawn in a fallback font would not match the others. Reload once the site is reachable.

### Deploying this app

Every push to `main` builds and publishes the app to GitHub Pages with `.github/workflows/pages.yml` (lint, tests, build, deploy). In the repository settings, Pages must use **Source: GitHub Actions**. The build uses relative paths (`base: './'`), so it works from any address.

### Tests

`npm test` runs `tests/unit.mjs` (JPEG reader and `cards.json` serializer) and `tests/api.mjs` (the dev API against throwaway git repositories: guards, save validation, commit isolation, push failures, the site folder setting). Fixtures in `tests/fixtures` are generated test images and a copy of the deck file, not the site's artwork. The browser-level checks (layout, keyboard, contrast, the Publish flow) were run by hand with Puppeteer and are not part of this repository.

### Source map

- `src/main.jsx` — mounts the builder
- `src/builder/CardBuilder.jsx` — layout, state, pointer painting, undo/redo, export and deck helpers; also the command menu, tooltip and theme logic
- `src/builder/PublishDialog.jsx` — the Publish checklist and the save / commit / push / deploy steps, or the by-hand steps
- `src/builder/CardBuilder.css` — builder-only styles and design tokens, scoped under `.forge`
- `src/builder/renderCard.js` — canvas card renderer, cursor/mirror overlay, JPEG / PNG encoding
- `src/builder/cardModel.js` — geometry, palette, Roman numerals, project save/load, export file names
- `src/builder/cardAssets.js` — background textures and the four embedded example cards
- `src/builder/site.js` — where the deck is read from (the live site, or the local folder in dev)
- `src/builder/fonts.js` — loads Stara from the site
- `src/builder/deckFile.js` — what the site expects of a card (file, path, entry, `cards.json` layout); shared with the dev server
- `src/builder/jpegInfo.js` — reads a JPEG's real size and color sampling; shared with the dev server
- `src/builder/importImage.js` — turns a card image back into an editable card
- `src/builder/forgeApi.js` — the builder's side of the dev API (does nothing unless `FORGE_SITE` is set)
- `src/builder/icons.jsx` — tool and toolbar icons, the deck status circles and the logo mark
- `tools/card-forge-plugin.js` — the Vite plugin with the dev API
- `tests/` — node tests and fixtures
