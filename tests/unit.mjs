import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJpegInfo, stripJpegProfile } from '../src/builder/jpegInfo.js';
import * as D from '../src/builder/deckFile.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures') + '/';
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS', name); };

// --- jpeg info: card images and the browser exports
for (const f of ['card1.jpg', 'card2.jpg', 'card3.jpg', 'card4.jpg']) {
  const info = readJpegInfo(fs.readFileSync(FX + 'cards/' + f));
  ok(`${f} reads as 246x348 4:4:4 baseline`, () => assert.deepEqual([info.ok, info.width, info.height, info.sampling, info.progressive], [true, 246, 348, '4:4:4', false]));
}
ok('browser q=1 export is 4:4:4', () => assert.equal(readJpegInfo(fs.readFileSync(FX + 'q1.jpg')).sampling, '4:4:4'));
ok('browser q=0.95 export is caught as 4:2:0', () => assert.equal(readJpegInfo(fs.readFileSync(FX + 'q95.jpg')).sampling, '4:2:0'));
ok('a PNG is rejected', () => assert.equal(readJpegInfo(fs.readFileSync(FX + 'card.png')).ok, false));
ok('empty and truncated input are rejected', () => { assert.equal(readJpegInfo(new Uint8Array(0)).ok, false); assert.equal(readJpegInfo(fs.readFileSync(FX + 'cards/card1.jpg').subarray(0, 40)).ok, false); });

// --- color profile: browsers tag exported JPEGs with sRGB, the deck's cards have none
const tagged = fs.readFileSync(FX + 'q1-icc.jpg');
const untagged = fs.readFileSync(FX + 'q1.jpg');
ok('a JPEG with an embedded profile is detected', () => { assert.equal(readJpegInfo(tagged).hasProfile, true); assert.equal(readJpegInfo(untagged).hasProfile, false); });
const stripped = stripJpegProfile(new Uint8Array(tagged));
ok('stripping removes the profile and nothing else about the header', () => { const a = readJpegInfo(tagged); const b = readJpegInfo(stripped); assert.equal(b.hasProfile, false); assert.deepEqual([b.ok, b.width, b.height, b.sampling, b.progressive], [a.ok, a.width, a.height, a.sampling, a.progressive]); assert.ok(stripped.length < tagged.length); });
ok('the image data after the headers is copied byte for byte', () => { const scan = (b) => { let i = 2; while (!(b[i] === 0xff && b[i + 1] === 0xda)) i += 2 + ((b[i + 2] << 8) | b[i + 3]); return Buffer.from(b.subarray(i)); }; assert.equal(Buffer.compare(scan(tagged), scan(stripped)), 0); });
ok('a JPEG with no profile comes back as the same bytes', () => { const bytes = new Uint8Array(untagged); assert.equal(stripJpegProfile(bytes), bytes); });
ok('input that is not a JPEG, or is cut short, is returned untouched', () => { const png = new Uint8Array(fs.readFileSync(FX + 'card.png')); assert.equal(stripJpegProfile(png), png); const cut = new Uint8Array(tagged).subarray(0, 300); assert.equal(stripJpegProfile(cut), cut); const empty = new Uint8Array(0); assert.equal(stripJpegProfile(empty), empty); });

// --- deck file
const text = fs.readFileSync(FX + 'cards.json', 'utf8');
const deck = D.parseDeck(text);
ok('serializer reproduces the real cards.json byte for byte', () => assert.equal(D.serializeDeck(deck), text.trimEnd()));
ok('renderDeckFile keeps the original trailing whitespace', () => { const r = D.renderDeckFile(deck, text); assert.equal(r.text, text); assert.equal(r.reformatted, false); });
const entry = D.makeEntry(5, { name: 'the new one.', unlockLabel: ' Unlocked from X ', cardLabel: 'Grants Y.' });
ok('entry is uppercase, trimmed, with the .jpg path', () => assert.deepEqual(entry, { name: 'THE NEW ONE', img: '/cards/card5.jpg', unlockLabel: 'Unlocked from X', cardLabel: 'Grants Y.' }));
const { deck: next, mode } = D.upsertCard(deck, 5, entry);
ok('card 5 appends', () => { assert.equal(mode, 'append'); assert.equal(next.cards.length, 5); });
const out = D.renderDeckFile(next, text).text;
ok('only the new entry is added to the file (a pure addition in the diff)', () => {
  const before = text.trimEnd().split('\n'); const after = out.trimEnd().split('\n');
  // everything but the closing "}\n    ]\n}" lines of the old last entry and the new block is identical
  assert.deepEqual(after.slice(0, before.length - 3), before.slice(0, before.length - 3));
  assert.equal(after.length - before.length, 6);
});
ok('the result parses back to the same data', () => assert.deepEqual(D.parseDeck(out), next));
ok('replacing card 2 keeps its position and the others', () => { const r = D.upsertCard(deck, 2, D.makeEntry(2, { name: 'x', unlockLabel: 'u', cardLabel: 'c' })); assert.equal(r.mode, 'replace'); assert.equal(r.deck.cards.length, 4); assert.equal(r.deck.cards[1].name, 'X'); assert.equal(r.deck.cards[0].name, 'FALSE REALITY'); });
ok('a gap is refused', () => assert.throws(() => D.upsertCard(deck, 7, entry), /next slot is 5/));
ok('out-of-range numbers are refused', () => { assert.throws(() => D.upsertCard(deck, 0, entry)); assert.throws(() => D.upsertCard(deck, 43, entry)); });
ok('extra keys on an existing entry survive a replace', () => { const d = { cards: [{ name: 'A', img: '/cards/card1.jpg', unlockLabel: 'u', cardLabel: 'c', extra: 1 }] }; const r = D.upsertCard(d, 1, D.makeEntry(1, { name: 'b', unlockLabel: 'u', cardLabel: 'c' })); assert.equal(r.deck.cards[0].extra, 1); });
ok('a hand-edited file falls back to standard formatting and says so', () => { const r = D.renderDeckFile(next, '{"cards":[]}'); assert.equal(r.reformatted, true); assert.deepEqual(D.parseDeck(r.text), next); });
ok('empty deck serializes', () => assert.equal(D.serializeDeck({ cards: [] }), '{\n    "cards": []\n}'));
ok('entry problems: all three fields required', () => assert.deepEqual(D.entryProblems({ name: '', unlockLabel: ' ', cardLabel: '' }).map((p) => p.field), ['name', 'unlockLabel', 'cardLabel']));
ok('entry problems: clean entry has none', () => assert.equal(D.entryProblems(entry).length, 0));
ok('commit message is cleaned', () => { assert.equal(D.cleanCommitMessage('  Add\n\tcard\u0000 5  ', 'x'), 'Add card 5'); assert.equal(D.cleanCommitMessage('\n\n', 'fallback'), 'fallback'); assert.equal(D.cleanCommitMessage('a'.repeat(300), 'x').length, 100); });
ok('default commit message', () => { assert.equal(D.defaultCommitMessage(5, 'The new one', false), 'Add card 5: The new one'); assert.equal(D.defaultCommitMessage(2, '', true), 'Update card 2: Untitled'); });
ok('file names and paths', () => { assert.equal(D.cardFileName(7), 'card7.jpg'); assert.equal(D.cardRepoPath(7), 'public/cards/card7.jpg'); assert.equal(D.cardImagePath(7), '/cards/card7.jpg'); });
console.log(`\n${n} unit checks passed`);
