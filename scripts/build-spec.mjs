#!/usr/bin/env node
// Regenerates test/vectors.json from sidebar-core.mjs and fills
// spec/spec.src.html into docs/spec.html.  Run: node scripts/build-spec.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, renderTable } from '../sidebar-core.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NOW = 1763300000;
const rows = [
  { id: '@1', active: false, state: 'input', tag: 'work', since: NOW - 31 * 60, wait: 'plan approval', model: 'opus · plan', repo: 'etl · main', pr: '', provider: 'claude', group: '', principal: false, name: 'plan the importer' },
  { id: '@2', active: true, state: 'input', tag: '', since: NOW - 4 * 60, wait: 'permission: Bash', model: 'sonnet · default', repo: 'web-app · fix-login', pr: '412:o:f', provider: 'claude', group: '', principal: false, name: 'fix login redirect' },
  { id: '@3', active: false, state: 'working', tag: '', since: NOW - 12 * 60, wait: '', model: '', repo: 'api · main', pr: '88:o:r,90:o:p', provider: 'claude', group: '', principal: false, name: 'write migration test for 0042 rollback' },
  { id: '@4', active: false, state: 'done', tag: 'work', since: NOW - 3600, wait: '', model: '', repo: 'docs · review-fixes', pr: '318:m:p', provider: 'claude', group: '', principal: false, name: 'summarize PR feedback' },
  { id: '@5', active: false, state: 'seen', tag: '', since: NOW - 2 * 86400, wait: '', model: '', repo: 'web · main', pr: '', provider: '', group: '', principal: false, name: '修复 bug 🐛 emoji' },
  { id: '@6', active: false, state: '', tag: '', since: 0, wait: '', model: '', repo: 'scratch', pr: '7:c:', provider: 'codex', group: '', principal: false, name: 'no state yet' },
  { id: '@7', active: true, state: 'done', tag: '', since: NOW - 45, wait: '', model: '', repo: 'api · fix-ci', pr: '501:o:,502:o:p', provider: 'claude', group: '', principal: false, name: 'retry flaky test' },
  { id: '@8', active: false, state: 'input', tag: '', since: NOW - 9 * 60, wait: 'question', model: 'opus · default', repo: 'web-app · cache', pr: '', provider: 'claude', group: 'web', principal: false, name: 'cache the token lookup' },
  { id: '@9', active: false, state: 'working', tag: '', since: NOW - 2 * 60, wait: '', model: '', repo: 'web-app · auth-mw', pr: '77:o:p', provider: 'opencode', group: 'web', principal: false, name: 'move auth to middleware' },
  { id: '@10', active: false, state: 'done', tag: '', since: NOW - 20 * 60, wait: '', model: '', repo: 'docs · release-2.4', pr: '', provider: '', group: 'release prep', principal: false, name: 'draft the 2.4 notes' },
  { id: '@11', active: false, state: 'working', tag: '', since: NOW - 3 * 60, wait: '', model: '', repo: 'web-app · main', pr: '', provider: 'claude', group: 'web', principal: true, name: 'web principal' },
  { id: '@12', active: true, state: 'input', tag: '', since: NOW - 26 * 3600, wait: 'question', model: '', repo: 'docs · main', pr: '', provider: 'claude', group: 'release prep', principal: true, name: 'release prep principal' },
  { id: '@13', active: false, state: 'done', tag: '', since: NOW - 50, wait: '', model: '', repo: 'web-app · main', pr: '', provider: 'claude', group: 'web', principal: true, name: 'a second flagged window' },
];
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const cases = [
  { name: "normal 30x24", view: "normal", width: 30, height: 24, confirm: null, rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x24, close confirm on @3", view: "normal", width: 30, height: 24, confirm: "@3", rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x16 (2 rows fit; scrolled so the active one shows)", view: "normal", width: 30, height: 16, confirm: null, rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 6x13 (narrow fallbacks), first row only", view: "normal", width: 6, height: 13, confirm: null, rows: [0] },
  { name: "table 150x12", view: "table", width: 150, height: 12, confirm: null, rows: [0, 1, 2, 3, 4, 5] },
  { name: "table 100x12, close confirm on @4", view: "table", width: 100, height: 12, confirm: "@4", rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x16, active row last (list scrolls)", view: "normal", width: 30, height: 16, confirm: null, rows: [0, 2, 3, 4, 6] },
  { name: "normal 30x20, nothing waiting", view: "normal", width: 30, height: 20, confirm: null, rows: [2, 3, 6] },
  { name: "normal 20x12 (badge shown: 20 − 6 − 2 = 12)", view: "normal", width: 20, height: 12, confirm: null, rows: [1] },
  { name: "normal 19x12 (badge dropped: 19 − 6 − 2 = 11)", view: "normal", width: 19, height: 12, confirm: null, rows: [1] },
  { name: "normal 30x10, no sessions (the new-session line, the new group box and the theme button)", view: "normal", width: 30, height: 10, confirm: null, rows: [] },
  { name: "normal 30x17 (one row fewer: 6 lines kept for the new-session line, the box and the theme button)", view: "normal", width: 30, height: 17, confirm: null, rows: [0, 2, 3] },
  { name: "normal 30x24, row @3 held (being dragged)", view: "normal", width: 30, height: 24, confirm: null, dragging: "@3", rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x16, the active row held", view: "normal", width: 30, height: 16, confirm: null, dragging: "@2", rows: [0, 1] },
  { name: "table 100x12, row @4 held", view: "table", width: 100, height: 12, confirm: null, dragging: "@4", rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 8x2 (header with ⤢; the last line is blank, too narrow for the theme button)", view: "normal", width: 8, height: 2, confirm: null, rows: [6] },
  { name: "normal 7x2 (header without ⤢)", view: "normal", width: 7, height: 2, confirm: null, rows: [6] },
  { name: "table 120x6, one session", view: "table", width: 120, height: 6, confirm: null, rows: [6] },
  { name: "table 120x6, active row confirming", view: "table", width: 120, height: 6, confirm: "@7", rows: [3, 6] },
  { name: "table 18x1 (title with ⤡ collapse)", view: "table", width: 18, height: 1, confirm: null, rows: [6] },
  { name: "table 17x1 (title without ⤡ collapse)", view: "table", width: 17, height: 1, confirm: null, rows: [6] },
  { name: "table 60x8", view: "table", width: 60, height: 8, confirm: null, rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x32, groups: ungrouped rows first, then each group under its head", view: "normal", width: 30, height: 32, confirm: null, rows: [0, 7, 2, 8, 9] },
  { name: "normal 30x32, focus on web (◉; the count adds the rows elsewhere)", view: "normal", width: 30, height: 32, confirm: null, focus: "web", rows: [0, 7, 2, 8, 9] },
  { name: "normal 30x32, web being renamed", view: "normal", width: 30, height: 32, confirm: null, edit: { group: "web", text: "frontend" }, rows: [0, 7, 2, 8, 9] },
  { name: "normal 30x32, @1 held over the new group box", view: "normal", width: 30, height: 32, confirm: null, dragging: "@1", drop: "new", rows: [0, 7, 2, 8, 9] },
  { name: "normal 13x8 (the narrowest new group box)", view: "normal", width: 13, height: 8, confirm: null, rows: [] },
  { name: "normal 12x8 (no room for the box's label: blank lines)", view: "normal", width: 12, height: 8, confirm: null, rows: [] },
  { name: "table 120x12, groups", view: "table", width: 120, height: 12, confirm: null, rows: [0, 7, 2, 8, 9] },
  { name: "table 120x12, focus on web, @8 held over the new group box", view: "table", width: 120, height: 12, confirm: null, focus: "web", dragging: "@8", drop: "new", rows: [0, 7, 2, 8, 9] },
  { name: "normal 30x24, light theme (☾ dark button; active background 254)", view: "normal", width: 30, height: 24, confirm: null, light: true, rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x24, light theme, @1 held over the new group box (background 252)", view: "normal", width: 30, height: 24, confirm: null, light: true, dragging: "@1", drop: "new", rows: [0, 5] },
  { name: "normal 30x14, the theme button padded under a short list", view: "normal", width: 30, height: 14, confirm: null, rows: [6] },
  { name: "normal 9x3 (one column short of the theme button: blank)", view: "normal", width: 9, height: 3, confirm: null, rows: [] },
  { name: "normal 10x3 (the narrowest theme button)", view: "normal", width: 10, height: 3, confirm: null, rows: [] },
  { name: "normal 30x24, scrolled to start 2 (↑ 2 more, ↓ 2 more)", view: "normal", width: 30, height: 24, confirm: null, start: 2, rows: [0, 1, 2, 3, 4, 5, 6, 7] },
  { name: "normal 30x24, start 9 is past the end: clamped where the last row is in view (↑ only)", view: "normal", width: 30, height: 24, confirm: null, start: 9, rows: [0, 1, 2, 3, 4, 5, 6] },
  { name: "normal 30x24, groups scrolled past a head (the markers count sessions)", view: "normal", width: 30, height: 24, confirm: null, start: 2, rows: [0, 7, 2, 8, 9] },
  { name: "table 120x6, light theme, scrolled to start 2", view: "table", width: 120, height: 6, confirm: null, light: true, start: 2, rows: [0, 1, 2, 3, 4, 5] },
  { name: "normal 30x32, offer: a free principal line under each group's name", view: "normal", width: 30, height: 32, confirm: null, offer: true, rows: [0, 7, 8, 9] },
  { name: "normal 30x32, offer: web and release prep have principals (♚, their state, no rows of their own; one of the 3 waiting is a principal)", view: "normal", width: 30, height: 32, confirm: null, offer: true, rows: [0, 7, 10, 8, 9, 11] },
  { name: "normal 30x24, offer: only the first flagged row of web is its principal", view: "normal", width: 30, height: 24, confirm: null, offer: true, rows: [10, 12, 8] },
  { name: "normal 30x24, no offer: a principal is an ordinary row", view: "normal", width: 30, height: 24, confirm: null, rows: [7, 10] },
  { name: "normal 30x16, offer: close confirm on the principal @11", view: "normal", width: 30, height: 16, confirm: "@11", offer: true, rows: [10] },
  { name: "normal 30x16, offer: the reopen question on web's line", view: "normal", width: 30, height: 16, confirm: null, offer: true, asking: "web", rows: [8] },
  { name: "normal 27x16, offer: the reopen question, short form", view: "normal", width: 27, height: 16, confirm: null, offer: true, asking: "web", rows: [8] },
  { name: "normal 30x16, offer: a note on web's line", view: "normal", width: 30, height: 16, confirm: null, offer: true, note: { group: "web", text: "Session is not idle" }, rows: [8] },
  { name: "normal 30x20, offer: @4 held over web's free line", view: "normal", width: 30, height: 20, confirm: null, offer: true, dragging: "@4", drop: "p:web", rows: [3, 8] },
  { name: "normal 30x20, offer, light theme: an active principal; the age is left out when the line has no room for it", view: "normal", width: 30, height: 20, confirm: null, offer: true, light: true, rows: [11, 9] },
  { name: "normal 6x16, offer: a held line too narrow to draw", view: "normal", width: 6, height: 16, confirm: null, offer: true, rows: [10] },
  { name: "normal 30x20, offer: scrolled past web's head (↑ counts its principal)", view: "normal", width: 30, height: 20, confirm: null, offer: true, start: 2, rows: [7, 10, 8, 9] },
  { name: "table 120x12, principals first in their groups", view: "table", width: 120, height: 12, confirm: null, rows: [0, 7, 10, 8, 9, 11] },
];
const vectors = { now: NOW, rows, cases: cases.map((c) => {
  const fn = c.view === 'table' ? renderTable : render;
  const extra = { dragging: c.dragging ?? null, drop: c.drop ?? null, focus: c.focus ?? null, edit: c.edit ?? null, light: c.light ?? false, start: c.start ?? null, offer: c.offer ?? false, asking: c.asking ?? null, note: c.note ?? null };
  const raw = fn({ rows: c.rows.map((i) => rows[i]), width: c.width, height: c.height, confirm: c.confirm, now: NOW, ...extra });
  return { ...c, text: strip(raw).split('\n'), raw: raw.split('\n') };
}) };
fs.writeFileSync(path.join(root, 'test/vectors.json'), JSON.stringify(vectors, null, 1));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = vectors.cases.map((c) => {
  const fn = c.view === 'table' ? 'renderTable' : 'render';
  const more = ['dragging', 'drop', 'focus', 'edit', 'light', 'start', 'offer', 'asking', 'note'].filter((k) => c[k]).map((k) => `, ${k}: ${JSON.stringify(c[k]).replace(/"(\w+)":/g, '$1: ')}`).join('');
  const call = `${fn}({ rows: rows[${c.rows.join(', ')}], width: ${c.width}, height: ${c.height}, confirm: ${c.confirm === null ? 'null' : JSON.stringify(c.confirm)}, now${more} })`;
  return `<h3>${esc(c.name)}</h3>\n<p class="note"><code>${esc(call)}</code></p>\n<div class="scroll"><pre>${c.text.map((l) => esc(`|${l}|`)).join('\n')}</pre></div>`;
}).join('\n');
const out = fs.readFileSync(path.join(root, 'spec/spec.src.html'), 'utf8')
  .replace('<!--VECTORS_HTML-->', () => html)
  .replace('<!--VECTORS_JSON-->', () => JSON.stringify(vectors).replace(/</g, '\\u003c'));
fs.writeFileSync(path.join(root, 'docs/spec.html'), out);
console.log(`${vectors.cases.length} cases, docs/spec.html ${out.length} chars`);
