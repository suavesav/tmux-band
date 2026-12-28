#!/usr/bin/env node
// The band sidebar: node sidebar.mjs <tmux bin> <socket>, inside a tmux pane.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  LIST_FORMAT, parseWindows, render, renderTable, hit, hitTable, needsConfirm, dragBegin, dragMove, dragEnd, dragView, dragExpired,
  repoLabel, optionValue, prValue, widthStep, parseWidth, WIDTH_DEFAULT, entryName, paneProvider, providerCmd,
  groupName, headKey, chain, releaseCmds, renameCmds, editInput, themeCmds, parseTheme, scrollBy, startOf, layout, tableLayout,
  principalsOf, canLead, lastInSection,
} from './sidebar-core.mjs';
import {
  skillInstalled, MEMBER_FORMAT, memberPanes, groupFolder, groupAccount, SESSION_FORMAT, paneSession,
  startLine, reopenLine, startOptions, typeCmds, reopenCmds,
} from './principal.mjs';

const [TMUX_BIN, SOCK] = process.argv.slice(2);
const PANE = process.env.TMUX_PANE;
if (!TMUX_BIN || !SOCK || !PANE) {
  process.stderr.write('usage: node sidebar.mjs <tmux bin> <socket>   (inside a tmux pane)\n');
  process.exit(2);
}

const B = path.resolve(path.dirname(SOCK), '..');
const LOG = path.join(B, 'state', 'sidebar.log');
// The width outlives the tmux server here; the option does not.
const WIDTH_FILE = path.join(B, 'state', 'sidebar-width');
// The theme, kept the same way.
const THEME_FILE = path.join(B, 'state', 'sidebar-theme');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WINDOW_ID = /^@\d+$/;
const ESC = '\x1b';

const OWN_FORMAT = [
  '#{window_id}', '#{pane_width}', '#{window_panes}', '#{session_attached}',
  '#{window_active}', '#{window_zoomed_flag}', '#{window_width}', '#{@band_sidebar_width}',
  '#{@band_unnamed}', '#{pane_active}', '#{@band_session}', '#{@band_theme}', '#{@band_focus}', '#{@band_transcript}',
].join('\t');

function findBin(name) {
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return name;
}
const GIT_BIN = findBin('git');
const GH_BIN = process.env.BAND_GH || findBin('gh');

function log(msg) {
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${PANE} ${msg}\n`);
  } catch { /* the log is best effort */ }
}

function run(bin, args, timeout, options = {}) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options }, (err, stdout) => {
        resolve(err ? null : stdout);
      });
    } catch {
      resolve(null);
    }
  });
}
const tmux = (args, options) => run(TMUX_BIN, ['-S', SOCK, ...args], 3000, options);
const line = (out) => (out ?? '').replace(/\r?\n$/, '');

let rows = [];
let confirm = null;
let zoomed = false;
let zoomEpoch = 0;
let ownWindow = null;
let ticking = false;
let failures = 0;
let lastResize = 0;
// The last tick's width reading, for widthStep().
let widthSeen = null;
let sidebarWidth = WIDTH_DEFAULT;
let repoTicks = 0;
let inactiveTicks = 0;
let lastRepo = null;
let repoBusy = false;
// True once the own window has an `@band_provider`.
let providerMarked = false;
let opening = false;
// dragBegin()'s value while a row is held.
let drag = null;
let lastDrawKey = '';
let quitting = false;
// `@band_focus`, shared by every window's sidebar.
let focus = null;
// Ticks in a row whose window list had no member of `focus`.
let focusMissed = 0;
// { group, text } while a group's name is being typed. editEpoch keeps a
// tick that read tmux before the edit began from cancelling it.
let edit = null;
let editEpoch = 0;
// The theme drawn, and the one last applied to tmux. themeEpoch keeps a tick
// that read `@band_theme` before a toggle from applying the old theme.
let light = false;
let themeApplied = null;
let themeEpoch = 0;
// The scroll, held as the key of the first item shown (null follows the
// active row), and the active window and focus it was last checked against.
let scrollKey = null;
let scrollActive = null;
let scrollFocus = null;
// Whether the principal skill is installed: with none, no group is offered one.
let offer = skillInstalled();
// { id, group } while the line of `group` asks whether to reopen window `id`.
let asking = null;
// { group, text, at }: why the last start or drop on a group's line did nothing.
let notice = null;
const NOTICE_MS = 5000;

const size = () => ({ width: process.stdout.columns || sidebarWidth, height: process.stdout.rows || 24 });

const slotState = () => ({ offer, asking: asking?.group ?? null, note: notice && Date.now() - notice.at < NOTICE_MS ? notice : null });
// The one last drawn: a click is on what the line showed, so a refusal that
// ran out since the last draw is still no button.
let drawn = slotState();

function quit() {
  if (quitting) return;
  quitting = true;
  try {
    process.stdout.write(`${ESC}[?1006l${ESC}[?1002l${ESC}[?25h${ESC}[0m`);
  } catch { /* the pane may be gone */ }
  try {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  } catch { /* same */ }
  process.exit(0);
}

function draw() {
  if (quitting) return;
  const { width, height } = size();
  const now = Math.floor(Date.now() / 1000);
  const view = dragView(rows, drag, Date.now());
  drawn = slotState();
  const lines = (zoomed ? renderTable : render)({ ...view, start: view.start ?? scrollStart(), width, height, confirm, focus, edit, light, ...drawn, now }).split('\n');
  const key = `${zoomed}:${width}:${height}`;
  let out = '';
  if (key !== lastDrawKey) out += `${ESC}[2J`;
  lastDrawKey = key;
  lines.forEach((text, i) => { out += `${ESC}[${i + 1};1H${text}`; });
  if (lines.length < height) out += `${ESC}[${lines.length + 1};1H${ESC}[J`;
  try {
    process.stdout.write(out);
  } catch { /* the pane may be gone */ }
}

async function setZoom(on) {
  zoomEpoch++;
  zoomed = on;
  await tmux(['if-shell', '-F', '-t', PANE, `#{==:#{window_zoomed_flag},${on ? 0 : 1}}`, `resize-pane -Z -t ${PANE}`]);
  zoomEpoch++;
}

const focusSession = (w) => (w ? tmux(['select-pane', '-t', `${w}.1`]) : null);

async function noteRepo() {
  if (repoBusy || !ownWindow) return;
  repoBusy = true;
  try {
    const cwd = line(await tmux(['display-message', '-p', '-t', `${ownWindow}.1`, '#{pane_current_path}']));
    if (!cwd) return;
    const rev = await run(GIT_BIN, ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--abbrev-ref', 'HEAD'], 2000);
    const label = optionValue(repoLabel(rev, cwd), 60);
    if (label === lastRepo) return;
    if ((await tmux(['set-option', '-w', '-t', ownWindow, '@band_repo', label])) !== null) lastRepo = label;
  } finally {
    repoBusy = false;
  }
}

// The hooks also mark Claude Code windows: on macOS a native install reports
// its version, not `claude`, as the pane's command.
async function noteProvider() {
  if (providerMarked || !ownWindow) return;
  const out = await tmux(['list-panes', '-t', ownWindow, '-F', '#{@band_provider}\t#{pane_current_command}']);
  if (out === null) return;
  const { marked, provider } = paneProvider(out);
  if (marked) providerMarked = true;
  else if (provider) await tmux(providerCmd(ownWindow, provider));
}

// ---- PR poller ----

const PR_URL = /(?<=^|[\s([])https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const CI_FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const CI_PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const pr = {
  path: '', offset: 0, urls: [], cache: new Map(), polledPath: null, lastPoll: 0,
  pending: false, prevState: undefined, running: false, lastWritten: null, logged: false,
};

function transcriptTexts(entry) {
  const content = entry?.message?.content;
  if (!Array.isArray(content)) return [];
  const texts = [];
  for (const item of content) {
    if (entry.type === 'assistant' && item?.type === 'text' && typeof item.text === 'string') texts.push(item.text);
    if (entry.type === 'user' && item?.type === 'tool_result') {
      if (typeof item.content === 'string') texts.push(item.content);
      else if (Array.isArray(item.content)) {
        for (const part of item.content) if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text);
      }
    }
  }
  return texts;
}

// What the transcript at pr.path says the window is called.
const naming = { prompt: '', title: '', written: '' };

function readTranscript(file) {
  if (file !== pr.path) {
    pr.path = file;
    pr.offset = 0;
    pr.urls = [];
    naming.prompt = '';
    naming.title = '';
  }
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const total = fs.fstatSync(fd).size;
    if (total < pr.offset) {
      pr.offset = 0;
      pr.urls = [];
    }
    if (total === pr.offset) return;
    // One pass reads at most 8 MB; the next poll continues from the offset.
    const buf = Buffer.alloc(Math.min(total - pr.offset, 8 * 1024 * 1024));
    const got = fs.readSync(fd, buf, 0, buf.length, pr.offset);
    const end = buf.lastIndexOf(0x0a, got - 1);
    if (end < 0) {
      if (got === buf.length) pr.offset += got;
      return;
    }
    pr.offset += end + 1;
    for (const text of buf.toString('utf8', 0, end).split('\n')) {
      let entry;
      try {
        entry = JSON.parse(text);
      } catch {
        continue;
      }
      const name = entryName(entry);
      if (name?.title) naming.title = name.title;
      else if (name?.prompt && !naming.prompt) naming.prompt = name.prompt;
      for (const t of transcriptTexts(entry)) {
        for (const url of t.match(PR_URL) ?? []) {
          if (pr.urls.includes(url)) continue;
          pr.urls.push(url);
          if (pr.urls.length > 10) pr.urls.shift();
        }
      }
    }
  } catch { /* no transcript yet */ } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function ciOf(rollup) {
  const items = Array.isArray(rollup) ? rollup : [];
  const results = items.map((i) => String(i?.conclusion || i?.state || '').toUpperCase());
  if (results.some((r) => CI_FAILED.has(r))) return 'f';
  if (results.some((r) => !CI_PASSED.has(r))) return 'r';
  return results.length ? 'p' : '';
}

async function fetchPr(url) {
  const out = await run(GH_BIN, ['pr', 'view', url, '--json', 'state,statusCheckRollup'], 10000);
  if (out === null) return null;
  try {
    const data = JSON.parse(out);
    const state = { OPEN: 'o', MERGED: 'm', CLOSED: 'c' }[data.state];
    return state ? { state, ci: ciOf(data.statusCheckRollup), at: Date.now() } : null;
  } catch {
    return null;
  }
}

async function poll(file) {
  readTranscript(file);
  const mine = pr.urls.slice(-3);
  for (const url of mine) {
    const cached = pr.cache.get(url);
    if (cached && (cached.state === 'm' || Date.now() - cached.at < 180000)) continue;
    const fresh = await fetchPr(url);
    if (!fresh) {
      if (!pr.logged) log(`gh pr view failed for ${url}`);
      pr.logged = true;
      break;
    }
    pr.cache.set(url, fresh);
  }
  const prs = [];
  for (const url of mine) {
    const cached = pr.cache.get(url);
    if (!cached || !(cached.state === 'm' || Date.now() - cached.at < 900000)) continue;
    prs.push({ number: Number(url.slice(url.lastIndexOf('/') + 1)), state: cached.state, ci: cached.ci });
  }
  const value = optionValue(prValue(prs), 60).replace(/#/g, '');
  if (value === pr.lastWritten) return;
  if ((await tmux(['set-option', '-w', '-t', ownWindow, '@band_pr', value])) !== null) pr.lastWritten = value;
}

async function kickPrs() {
  if (pr.running || !ownWindow) return;
  pr.running = true;
  try {
    const file = line(await tmux(['show-options', '-wqv', '-t', ownWindow, '@band_transcript']));
    if (!file) return;
    const since = Date.now() - pr.lastPoll;
    if (!(pr.polledPath !== file || since >= 180000 || (pr.pending && since >= 30000))) return;
    pr.polledPath = file;
    pr.lastPoll = Date.now();
    pr.pending = false;
    await poll(file);
  } catch (e) {
    log(`pr poll: ${e?.stack || e}`);
  } finally {
    pr.running = false;
  }
}

// ---- name ----

// A restore record (bin/band-record.sh, bin/band-restore) is six lines: cwd,
// title, tag, CLAUDE_CONFIG_DIR, group, 1 for the group's principal. An older
// one has the first four or five. `values` is { line index: text }.
function editRecord(session, values) {
  if (!UUID.test(session)) return;
  const file = path.join(B, 'state', 'sessions', session);
  try {
    const rows = fs.readFileSync(file, 'utf8').split('\n');
    if (rows.length < 4) return;
    while (rows.length < 7) rows.push('');
    if (Object.entries(values).every(([index, value]) => rows[index] === value)) return;
    Object.assign(rows, values);
    fs.writeFileSync(`${file}.tmp`, rows.join('\n'));
    fs.renameSync(`${file}.tmp`, file);
  } catch { /* no record */ }
}

// The session, group and role last written to the record.
let recordedGroup = null;
function noteGroup(session, { id, group }) {
  const lead = principalsOf(rows).get(group)?.id === id ? '1' : '';
  const key = [session, group, lead].join('\t');
  if (key === recordedGroup) return;
  recordedGroup = key;
  editRecord(session, { 4: group, 5: lead });
}

// A window marked @band_unnamed takes the first prompt, then the ai title.
async function nameWindow(file) {
  readTranscript(file);
  const name = naming.title || naming.prompt;
  if (!name || (!naming.title && name === naming.written)) return;
  const args = ['rename-window', '-t', ownWindow, '--', name.replace(/#/g, '##')];
  if (naming.title) args.push(';', 'set-option', '-wu', '-t', ownWindow, '@band_unnamed');
  if ((await tmux(args)) === null) return;
  naming.written = name;
  editRecord(line(await tmux(['show-options', '-wqv', '-t', ownWindow, '@band_session'])), { 1: name });
}

// ---- width ----

function savedWidth() {
  try {
    return fs.readFileSync(WIDTH_FILE, 'utf8');
  } catch {
    return null;
  }
}

// Every window's sidebar starts at once on a new server and reads this file.
function saveWidth(width) {
  if (parseWidth(savedWidth()) === width) return;
  try {
    fs.writeFileSync(`${WIDTH_FILE}.${process.pid}`, `${width}\n`);
    fs.renameSync(`${WIDTH_FILE}.${process.pid}`, WIDTH_FILE);
  } catch { /* the next change tries again */ }
}

async function holdWidth(reading) {
  const { set, resize } = widthStep(reading, widthSeen, parseWidth(reading.option) === null ? savedWidth() : null);
  widthSeen = reading;
  if (set !== null) {
    await tmux(['set-option', '-g', '@band_sidebar_width', String(set)]);
    widthSeen = { ...reading, option: String(set) };
    saveWidth(set);
  }
  sidebarWidth = parseWidth(set ?? reading.option) ?? sidebarWidth;
  if (resize !== null && Date.now() - lastResize >= 500) {
    lastResize = Date.now();
    await tmux(['resize-pane', '-t', PANE, '-x', String(resize)]);
    // tmux gives the pane what fits, with no error: the next reading stands alone.
    widthSeen = null;
  }
}

// ---- theme ----

function savedTheme() {
  try {
    return parseTheme(fs.readFileSync(THEME_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveTheme(theme) {
  if (savedTheme() === theme) return;
  try {
    fs.writeFileSync(`${THEME_FILE}.${process.pid}`, `${theme}\n`);
    fs.renameSync(`${THEME_FILE}.${process.pid}`, THEME_FILE);
  } catch { /* the next toggle tries again */ }
}

// Every sidebar re-applies the theme when `@band_theme` differs from what it
// last applied; with the option unset, the file decides.
async function holdTheme(option) {
  const theme = parseTheme(option) ?? savedTheme() ?? 'dark';
  light = theme === 'light';
  if (themeApplied === theme) return;
  if ((await tmux(chain(themeCmds(light)))) !== null) themeApplied = theme;
}

async function toggleTheme() {
  themeEpoch++;
  const theme = light ? 'dark' : 'light';
  light = theme === 'light';
  saveTheme(theme);
  if ((await tmux(chain(themeCmds(light)))) !== null) themeApplied = theme;
  themeEpoch++;
}

// ---- scrolling ----

const scrollStart = () => startOf({ rows, focus, key: scrollKey, offer, zoomed });

// A change of active window to one outside the scrolled view drops the scroll.
function followActive() {
  const active = rows.find((r) => r.active)?.id ?? null;
  if (active === scrollActive) return;
  scrollActive = active;
  const start = scrollStart();
  if (start === null || !active) return;
  const shown = (zoomed ? tableLayout : layout)({ rows, height: size().height, start, focus, offer });
  if (!shown.some((s) => (s.row || s.principal)?.id === active)) scrollKey = null;
}

function scrollView(delta) {
  if (drag) return;
  scrollKey = scrollBy({ rows, height: size().height, zoomed, focus, start: scrollStart(), delta, offer });
  draw();
}

// ---- tick ----

async function listRows() {
  const listed = await tmux(['list-windows', '-t', '=band', '-F', LIST_FORMAT]);
  return listed === null ? null : parseWindows(listed);
}

async function tickBody() {
  const epoch = zoomEpoch;
  const edits = editEpoch;
  const themes = themeEpoch;
  const own = line(await tmux(['display-message', '-p', '-t', PANE, OWN_FORMAT])).split('\t');
  // tmux 3.8 answers a gone pane with an empty line and status 0.
  if (!WINDOW_ID.test(own[0])) {
    if (++failures >= 3) quit();
    return;
  }
  failures = 0;
  const [windowId, paneWidth, panes, attached, activeFlag, zoomFlag, windowWidth, widthOption = '', unnamed = '', paneActive = '', session = '', themeOption = '', focusOption = '', ...transcriptParts] = own;
  const transcript = transcriptParts.join('\t');
  ownWindow = windowId;
  focus = focusOption || null;
  if (epoch === zoomEpoch) zoomed = zoomFlag === '1';
  if (panes === '1') return quit();
  const active = activeFlag === '1';
  if (edit && edits === editEpoch && (!active || paneActive !== '1')) edit = null;
  if (zoomed && !active) await setZoom(false);
  // A reply read before a zoom or unzoom carries the other state's width.
  if (zoomed || zoomFlag === '1') widthSeen = null;
  else await holdWidth({ own: Number(paneWidth), option: widthOption, windowWidth: Number(windowWidth), active, panes: Number(panes) });
  if (themes === themeEpoch) await holdTheme(themeOption);
  if (repoTicks++ % 5 === 0) {
    noteRepo().catch((e) => log(`repo: ${e?.stack || e}`));
    noteProvider().catch((e) => log(`provider: ${e?.stack || e}`));
  }
  kickPrs();
  if (unnamed === '1' && transcript) await nameWindow(transcript).catch((e) => log(`name: ${e?.stack || e}`));
  if (active) inactiveTicks = 0;
  else if (inactiveTicks++ % 5 !== 0) return;
  offer = skillInstalled();
  const listed = await listRows();
  if (listed !== null) rows = listed;
  // Two misses in a row: a rename's chained set-option can land between this
  // tick's two reads.
  if (listed !== null && focus && !rows.some((r) => r.group === focus)) {
    if (++focusMissed >= 2) {
      focusMissed = 0;
      focus = null;
      await tmux(['set-option', '-gu', '@band_focus']);
    }
  } else {
    focusMissed = 0;
  }
  if (edit && edits === editEpoch && !rows.some((r) => r.group === edit.group)) edit = null;
  if (focus !== scrollFocus) {
    scrollFocus = focus;
    scrollKey = null;
  }
  if (listed !== null) followActive();
  const mine = rows.find((r) => r.id === ownWindow);
  if (listed !== null && mine) {
    noteGroup(session, mine);
    if (mine.state === 'done' && pr.prevState !== undefined && pr.prevState !== 'done') pr.pending = true;
    pr.prevState = mine.state;
  }
  if (mine && mine.state === 'done' && active && Number(attached) > 0 && !zoomed) {
    await tmux(['set-option', '-w', '-t', ownWindow, '@band_state', 'seen']);
    mine.state = 'seen';
  }
  if (confirm !== null && !rows.some((r) => r.id === confirm)) confirm = null;
  if (asking && !canLead(rows, rows.find((r) => r.id === asking.id), asking.group)) asking = null;
  if (drag && (dragExpired(drag, Date.now()) || !rows.some((r) => r.id === drag.id || headKey(r.group) === drag.id))) drag = null;
  draw();
}

async function tick() {
  if (ticking || quitting) return;
  ticking = true;
  try {
    await tickBody();
  } catch (e) {
    log(`tick: ${e?.stack || e}`);
  } finally {
    ticking = false;
  }
}

// ---- input ----

async function closeWindow(id) {
  const session = line(await tmux(['show-options', '-wqv', '-t', id, '@band_session']));
  if (UUID.test(session)) {
    try {
      fs.unlinkSync(path.join(B, 'state', 'sessions', session));
    } catch { /* no record */ }
  }
  await tmux(['kill-window', '-t', id]);
}

// Opens and selects a window with a sidebar. Returns its session pane's id,
// or null when it did not open.
async function openWindow({ name, dir, options }) {
  const odd = dir.includes('#') || dir.endsWith(';');
  const args = ['new-window', '-t', '=band:', '-n', name];
  if (dir && !odd) args.push('-c', dir);
  args.push('-P', '-F', '#{window_id} #{pane_id}');
  // Without -c the window opens in the tmux client's cwd.
  const made = await tmux(args, odd && fs.existsSync(dir) ? { cwd: dir } : {});
  const m = /^(@\d+) (%\d+)$/.exec(line(made));
  if (!m) return null;
  await tmux(chain([['@band_since', String(Math.floor(Date.now() / 1000))], ...options].map(([key, value]) => ['set-option', '-w', '-t', m[1], key, value])));
  const split = await tmux(['split-window', '-d', '-hb', '-l', String(sidebarWidth), '-t', m[2], process.execPath, process.argv[1], TMUX_BIN, SOCK]);
  if (split !== null) return m[2];
  await tmux(['kill-window', '-t', m[1]]);
  return null;
}

async function newWindow() {
  const dir = ownWindow ? line(await tmux(['display-message', '-p', '-t', `${ownWindow}.1`, '#{pane_current_path}'])) : '';
  const group = rows.some((r) => r.group === focus) ? groupName(focus) : '';
  await openWindow({ name: 'terminal', dir, options: [['@band_unnamed', '1'], ...(group ? [['@band_group', group]] : [])] });
}

// Runs one window-opening action at a time. With a `group`, a failure is
// told on that group's line.
async function once(action, group = '') {
  if (opening) return;
  opening = true;
  try {
    await action();
  } catch (e) {
    if (!group) throw e;
    log(`principal: ${e?.stack || e}`);
    tell(group, 'Could not start it');
  } finally {
    opening = false;
  }
}

// ---- the principal of a group ----

function tell(group, text) {
  notice = { group, text, at: Date.now() };
}

// Opens a window in `group` and starts its principal there. Reads tmux again
// first: another window's sidebar may have started one.
async function startPrincipal(group) {
  const now = (await listRows()) ?? [];
  const ids = now.filter((r) => r.group === group).map((r) => r.id);
  if (!ids.length || principalsOf(now).has(group)) return;
  const members = memberPanes(await tmux(['list-panes', '-s', '-t', '=band', '-F', MEMBER_FORMAT]), ids);
  const cwd = groupFolder(members);
  const { config, tag } = groupAccount(members, now);
  const pane = await openWindow({ name: 'principal', dir: cwd, options: startOptions({ group, tag }) });
  if (pane) await tmux(chain(typeCmds(pane, startLine({ group, cwd, config }))));
  else tell(group, 'Could not open a window');
}

// Whether process `pid` runs on terminal `tty`. The hooks' options outlive a
// CLI that was killed.
async function runsOn(tty, pid) {
  const out = await run('ps', ['-o', 'tty=', '-p', pid], 2000);
  return out !== null && `/dev/${out.trim()}` === tty;
}

// { now, found, text }: the windows, the session of window `id` and the line
// that reopens it, when it can take the role in `group`; else null, and the
// group's line says why.
async function candidate(id, group) {
  const refuse = (text) => {
    tell(group, text);
    return null;
  };
  const now = (await listRows()) ?? [];
  if (!canLead(now, now.find((r) => r.id === id), group)) return refuse('Session is not idle');
  const found = paneSession(await tmux(['display-message', '-p', '-t', `${id}.1`, SESSION_FORMAT]));
  if (!found || !(await runsOn(found.tty, found.pid))) return refuse('No Claude session found');
  if (!found.config) return refuse('Restart this session first');
  if (!skillInstalled(found.config)) return refuse('No skill on this account');
  // Without its folder it would come back in another one.
  if (!fs.existsSync(found.folder)) return refuse('Its folder is gone');
  return { now, found, text: reopenLine({ session: found.session, cwd: found.folder, config: found.config }) };
}

// A drop on a free line only asks. The reopened session runs without the
// flags and environment it was started with, and what those were cannot be
// read reliably from outside, so no session is taken as having none.
async function offerRole(id, group) {
  asking = null;
  if (await candidate(id, group)) asking = { id, group };
}

// The restart, then the options, then the move in a tmux call of its own: a
// move that fails leaves a principal in the wrong place in the list, not a
// session in the group without the role.
async function promote(id, group) {
  const ready = await candidate(id, group);
  if (!ready) return;
  const { now, found, text } = ready;
  const cmds = reopenCmds({ windowId: id, paneId: found.paneId, group, line: text, now: Math.floor(Date.now() / 1000) });
  if ((await tmux(chain(cmds))) === null) {
    tell(group, 'Could not reopen it');
    return;
  }
  const args = lastInSection(now, id, group);
  if (args) await tmux(chain(releaseCmds({ id, args, group: null }, { rows: now })));
}

function under(x, y) {
  const { width, height } = size();
  return (zoomed ? hitTable : hit)({ x, y, rows, width, height, confirm, focus, light, start: scrollStart(), ...drawn });
}

async function click(x, y) {
  const result = under(x, y);
  const asked = asking;
  if (result.kind !== 'none' && result.kind !== 'scroll') asking = null;
  switch (result.kind) {
    case 'scroll':
      scrollView(result.delta);
      return;
    case 'rename':
      startEdit(result.group);
      return;
    case 'focus': {
      confirm = null;
      const on = focus === result.group && rows.some((r) => r.group === focus);
      const name = groupName(result.group);
      await tmux(on || !name ? ['set-option', '-gu', '@band_focus'] : ['set-option', '-g', '@band_focus', name]);
      break;
    }
    case 'theme':
      confirm = null;
      await toggleTheme();
      break;
    case 'expand':
      confirm = null;
      await setZoom(true);
      break;
    case 'collapse':
      confirm = null;
      await setZoom(false);
      await focusSession(ownWindow);
      break;
    case 'close': {
      const row = rows.find((r) => r.id === result.id);
      if (row && needsConfirm(row.state)) {
        confirm = result.id;
      } else {
        confirm = null;
        await closeWindow(result.id);
      }
      break;
    }
    case 'yes':
      confirm = null;
      await closeWindow(result.id);
      break;
    case 'no':
      confirm = null;
      break;
    case 'new':
      if (opening) return;
      confirm = null;
      await once(newWindow);
      break;
    case 'principal':
      return select(result.id);
    case 'start':
      if (opening) return;
      confirm = null;
      await once(() => startPrincipal(result.group), result.group);
      break;
    case 'reopen':
      if (asked) await once(() => promote(asked.id, asked.group), asked.group);
      break;
    default:
  }
  if (!zoomed && !['collapse', 'new', 'start'].includes(result.kind)) await focusSession(ownWindow);
  await tick();
  draw();
}

// press() takes every `select` hit, so click() never sees one.
async function select(id) {
  confirm = null;
  asking = null;
  await setZoom(false);
  await tmux(['select-window', '-t', id]);
  await focusSession(id);
  await tick();
  draw();
}

function press(x, y) {
  // A press over a drag whose release never came lands on a preview that is
  // not the real order: it only puts the list back.
  if (drag) {
    drag = null;
    draw();
    return Promise.resolve();
  }
  const result = under(x, y);
  if (result.kind !== 'select' && result.kind !== 'rename') return click(x, y);
  const id = result.kind === 'rename' ? headKey(result.group) : result.id;
  drag = dragBegin({ id, y, rows, height: size().height, zoomed, now: Date.now(), focus, start: scrollStart(), offer });
  return Promise.resolve();
}

function dragTo(y) {
  if (!drag) return;
  drag = dragMove(drag, { y, rows, height: size().height, zoomed, now: Date.now(), focus });
  draw();
}

async function release() {
  const held = drag;
  drag = null;
  const end = dragEnd(held, rows, focus);
  if (end.kind === 'select') return select(end.id);
  if (end.kind === 'rename') {
    startEdit(end.group);
    return;
  }
  if (end.kind === 'promote') {
    confirm = null;
    await once(() => offerRole(end.id, end.group), end.group);
    if (!zoomed) await focusSession(ownWindow);
    await tick();
  }
  if (end.kind === 'move') {
    confirm = null;
    asking = null;
    const cmds = releaseCmds(end, { rows, focus });
    const group = end.created ? groupName(end.group) : '';
    if (cmds.length) await tmux(chain(cmds));
    if (group) {
      await tick();
      startEdit(group);
      return;
    }
    if (!zoomed) await focusSession(ownWindow);
    await tick();
  }
  draw();
}

// ---- renaming a group ----

// Keys reach the sidebar only while its own pane has the focus, so the
// rename click does not hand it back to the session pane.
function startEdit(group) {
  confirm = null;
  asking = null;
  editEpoch++;
  edit = { group, text: group };
  draw();
}

async function endEdit() {
  edit = null;
  if (!zoomed) await focusSession(ownWindow);
  await tick();
  draw();
}

async function commitEdit() {
  if (!edit) return;
  const { group, text } = edit;
  edit = null;
  const cmds = renameCmds({ rows, group, text, focus });
  if (cmds.length) await tmux(chain(cmds));
  await endEdit();
}

function editKeys(data) {
  const { text, end } = editInput(edit.text, data);
  edit.text = text;
  if (end === 'cancel') return endEdit();
  if (end === 'commit') return commitEdit();
  draw();
  return Promise.resolve();
}

async function keypress() {
  drag = null;
  zoomEpoch++;
  zoomed = false;
  await focusSession(ownWindow);
  await tick();
  draw();
}

function onInput(chunk) {
  const mouse = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
  if (edit) {
    const pressed = [...String(chunk).matchAll(mouse)].some((m) => m[4] === 'M' && m[1] === '0');
    (pressed ? commitEdit() : editKeys(String(chunk))).catch((e) => log(`edit: ${e?.stack || e}`));
    return;
  }
  let any = false;
  for (const m of String(chunk).matchAll(mouse)) {
    any = true;
    const fail = (e) => log(`mouse: ${e?.stack || e}`);
    if (m[4] === 'M' && m[1] === '0') press(Number(m[2]), Number(m[3])).catch(fail);
    else if (m[4] === 'M' && m[1] === '32') dragTo(Number(m[3]));
    // The wheel, with any modifier bits (4, 8, 16) masked off.
    else if (m[4] === 'M' && (Number(m[1]) & ~28) === 64) scrollView(-1);
    else if (m[4] === 'M' && (Number(m[1]) & ~28) === 65) scrollView(1);
    else if (m[4] === 'm' && m[1] === '0') release().catch(fail);
  }
  if (!any) keypress().catch((e) => log(`key: ${e?.stack || e}`));
}

// ---- start ----

process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack || e}`));
process.on('unhandledRejection', (e) => log(`unhandled: ${e?.stack || e}`));
for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(signal, quit);
process.stdout.on('error', quit);

process.stdout.write(`${ESC}[?1002h${ESC}[?1006h${ESC}[?25l`);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', onInput);
process.stdin.on('end', quit);
process.stdin.on('error', quit);
process.stdin.resume();
process.stdout.on('resize', draw);
// widthStep() reads a resize by another conf's hooks as a border drag. The
// first tick waits for the conf, which sets the dark border colour, so the
// theme it applies lands after it.
tmux(['source-file', path.join(B, 'tmux.conf')]).then(() => {
  setInterval(tick, 1000);
  tick();
});
