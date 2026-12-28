#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { LIST_FORMAT, parseWindows, parsePrs, prCell, age } from './sidebar-core.mjs';

const execFileP = promisify(execFile);
const POLL_MS = 5000;
const TIMEOUT_MS = 5000;
const MAX_FAILURES = 6;
const TMUX_SESSION = 'band';
const UNMESSAGEABLE = new Set(['codex', 'opencode']);

const isDone = (state) => state === 'done' || state === 'seen';
const prText = (row) => prCell(parsePrs(row.pr)).text;
const join = (parts) => parts.filter(Boolean).join('  ');
const messaging = (row) => (UNMESSAGEABLE.has(row.provider) ? 'cannot be messaged' : '');

// Returns the state of a row in words, such as "working 13m" or "needs input 4m: permission prompt".
export function stateWords(row, now) {
  const timed = (word) => [word, age(now, row.since)].filter(Boolean).join(' ');
  if (row.state === 'working') return timed('working');
  if (row.state === 'input') return [timed('needs input'), row.wait].filter(Boolean).join(': ');
  if (isDone(row.state)) return timed('done');
  return 'no agent';
}

// Returns the one-line description of a window: id, provider, state, name, repo, pull requests, tag and whether it can be messaged.
export function memberLine(row, now) {
  return join([
    row.id,
    row.provider || 'terminal',
    stateWords(row, now),
    row.name,
    row.repo,
    prText(row),
    row.tag ? `tag ${row.tag}` : '',
    messaging(row),
  ]);
}

// Returns the group of the window with this id, the other windows in that group, and all the windows.
// A window in no group has no members.
export function sectionOf(rows, windowId) {
  const group = rows.find((r) => r.id === windowId)?.group || '';
  const members = group ? rows.filter((r) => r.group === group && r.id !== windowId) : [];
  return { group, members, windows: rows };
}

// Returns the lines the plain command prints: the section name, then one line per member or "no other sessions".
export function listLines(section, now) {
  const lines = section.members.map((r) => memberLine(r, now));
  return [`section: ${section.group}`, ...(lines.length ? lines : ['no other sessions'])];
}

const eventLine = (event, row, ...details) => join([`${event} ${row.id} ${row.name}`, ...details]);

// Returns an INPUT line, marked [already], for each member that is waiting for input when the watch starts.
export function startEvents(section) {
  return section.members
    .filter((r) => r.state === 'input')
    .map((r) => `${eventLine('INPUT', r, r.wait)} [already]`);
}

// `since` changes with every new state except done to seen, so a turn that
// began and ended between two readings still counts.
function changes(before, row) {
  const out = [];
  const again = row.since !== before.since;
  if (row.state === 'input' && (before.state !== 'input' || again || row.wait !== before.wait)) out.push(eventLine('INPUT', row, row.wait));
  if (isDone(row.state) && (!isDone(before.state) || again)) out.push(eventLine('DONE', row));
  if (row.state === '' && before.state !== '') out.push(eventLine('STOPPED', row));
  const pr = prText(row);
  if (pr && pr !== prText(before)) out.push(eventLine('PR', row, pr));
  return out;
}

// Returns the event lines for the change from one reading of the section to the next:
// JOINED, LEFT, EXITED, INPUT, DONE, STOPPED, PR and SECTION.
export function sectionEvents(prev, next, now = 0) {
  if (!next.group) return prev.group ? ['SECTION none'] : [];
  const out = prev.group === next.group ? [] : [`SECTION ${next.group}`];
  const before = new Map(prev.members.map((r) => [r.id, r]));
  const here = new Set(next.members.map((r) => r.id));
  for (const row of prev.members) {
    if (here.has(row.id)) continue;
    const moved = next.windows.find((r) => r.id === row.id);
    if (!moved) out.push(eventLine('EXITED', row));
    else out.push(eventLine('LEFT', moved, moved.group ? `now in section ${moved.group}` : 'now in no section'));
  }
  for (const row of next.members) {
    const old = before.get(row.id);
    if (old) out.push(...changes(old, row));
    else out.push(eventLine('JOINED', row, row.provider || 'terminal', stateWords(row, now), messaging(row)));
  }
  return out;
}

const USAGE = `usage: band section [--watch | --help]

Run inside a window of the band tmux session.

With no argument, prints the name of this window's section and one line for
each other window in it: window id, provider (or terminal), state, name, repo,
pull requests, tag, and "cannot be messaged" for codex and opencode.

--watch polls every 5 s and prints one line per event:
  JOINED, LEFT, EXITED, INPUT, DONE, STOPPED, PR, SECTION, TMUX unreachable.
  Sessions already needing input at the start are printed with [already].

The window id at the start of each line is the one ListAgents shows as
"tmux band:@112", so the two can be matched.
`;

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Polls read() and emits one line per event until tmux has failed MAX_FAILURES reads in a row.
// Returns 1 at that point.
export async function watch({ read, first, emit, sleep = () => delay(POLL_MS), now = nowSeconds }) {
  let prev = first;
  let failures = 0;
  for (const line of startEvents(prev)) emit(line);
  for (;;) {
    await sleep();
    let next;
    try {
      next = await read();
    } catch {
      if (++failures < MAX_FAILURES) continue;
      emit('TMUX unreachable');
      return 1;
    }
    failures = 0;
    for (const line of sectionEvents(prev, next, now())) emit(line);
    prev = next;
  }
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  return code;
}

async function main(args, env) {
  const [bin, ...rest] = args;
  if (rest.length === 1 && rest[0] === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!bin || rest.length > 1 || (rest.length === 1 && rest[0] !== '--watch')) return fail(USAGE.trimEnd(), 2);
  const socket = String(env.TMUX || '').split(',')[0];
  const pane = env.TMUX_PANE;
  if (!socket || !pane) return fail('not in a tmux window');
  const tmux = async (...argv) => (await execFileP(bin, ['-u', '-S', socket, ...argv], { encoding: 'utf8', timeout: TIMEOUT_MS })).stdout;
  const emit = (line) => process.stdout.write(`${line}\n`);

  let own;
  let read;
  let first;
  try {
    own = (await tmux('display-message', '-p', '-t', pane, '#{window_id}')).trim();
    read = async () => sectionOf(parseWindows(await tmux('list-windows', '-t', `=${TMUX_SESSION}`, '-F', LIST_FORMAT)), own);
    first = await read();
  } catch (err) {
    return fail(`tmux failed: ${String(err.stderr || err.message).trim().replace(/\s+/g, ' ')}`);
  }
  if (!first.group) return fail('this window is in no section');
  if (rest[0] === '--watch') return watch({ read, first, emit });
  for (const line of listLines(first, nowSeconds())) emit(line);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
