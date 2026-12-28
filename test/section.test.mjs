import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LIST_FORMAT } from '../sidebar-core.mjs';
import { sectionOf, listLines, startEvents, sectionEvents, watch } from '../section.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'section.mjs');
const NOW = 10_000;

const win = (id, over = {}) => ({
  id, active: false, state: 'working', tag: '', since: 0, wait: '', model: '', repo: '', pr: '',
  provider: 'claude', group: 'alpha', principal: false, name: `n${id.slice(1)}`, ...over,
});
const me = (over) => win('@1', { principal: true, name: 'lead', ...over });
const snap = (...rows) => sectionOf(rows, '@1');
const events = (before, after) => sectionEvents(snap(...before), snap(...after), NOW);

test('the list has one line per other window in the section, with the fields that window has', () => {
  const rows = [
    me(),
    win('@2', { since: NOW - 780, repo: 'band · main', pr: '581:o:p' }),
    win('@3', { provider: 'codex', state: 'input', since: NOW - 240, wait: 'permission prompt' }),
    win('@4', { provider: '', state: '', name: 'zsh' }),
    win('@5', { provider: 'opencode', state: 'seen', since: NOW - 120, tag: 'work' }),
    win('@6', { group: 'beta' }),
    win('@7', { group: '' }),
  ];
  assert.deepEqual(listLines(snap(...rows), NOW), [
    'section: alpha',
    '@2  claude  working 13m  n2  band · main  #581 passing',
    '@3  codex  needs input 4m: permission prompt  n3  cannot be messaged',
    '@4  terminal  no agent  zsh',
    '@5  opencode  done 2m  n5  tag work  cannot be messaged',
  ]);
});

test('a section with no other window says so', () => {
  assert.deepEqual(listLines(snap(me(), win('@2', { group: 'beta' })), NOW), ['section: alpha', 'no other sessions']);
});

test('ungrouped windows are nobody\'s section', () => {
  assert.deepEqual(snap(me({ group: '' }), win('@2', { group: '' })).members, []);
});

test('a window that joins is reported with its state', () => {
  assert.deepEqual(events([me()], [me(), win('@2', { provider: 'codex', state: 'input', wait: 'a question' })]),
    ['JOINED @2 n2  codex  needs input: a question  cannot be messaged']);
});

test('a turn that began and ended between two readings is reported', () => {
  const change = (from, to) => events([me(), win('@2', from)], [me(), win('@2', to)]);
  assert.deepEqual(change({ state: '', since: 1 }, { state: 'done', since: 4 }), ['DONE @2 n2']);
  assert.deepEqual(change({ state: 'seen', since: 1 }, { state: 'done', since: 4 }), ['DONE @2 n2']);
  assert.deepEqual(change({ state: 'done', since: 1 }, { state: 'seen', since: 1 }), [], 'looking at it is not a turn');
  assert.deepEqual(change({ state: 'input', since: 1, wait: 'permission: Bash' }, { state: 'input', since: 1, wait: 'question' }), ['INPUT @2 n2  question']);
  assert.deepEqual(change({ state: 'input', since: 1, wait: 'question' }, { state: 'input', since: 4, wait: 'question' }), ['INPUT @2 n2  question']);
  assert.deepEqual(change({ state: 'input', since: 1, wait: 'question' }, { state: 'input', since: 1, wait: 'question' }), []);
});

test('a dragged-out window is reported as left, with the section it is in now', () => {
  const before = [me(), win('@2'), win('@3')];
  assert.deepEqual(events(before, [me(), win('@2', { group: 'beta' }), win('@3', { group: '' })]), [
    'LEFT @2 n2  now in section beta',
    'LEFT @3 n3  now in no section',
  ]);
});

test('a closed window is reported as exited', () => {
  assert.deepEqual(events([me(), win('@2')], [me()]), ['EXITED @2 n2']);
});

test('input, done, stopped and pull request changes each make one line, once', () => {
  const before = [me(), win('@2'), win('@3'), win('@4', { state: 'input' }), win('@5', { state: 'done' }), win('@6', { pr: '9:o:r' })];
  const after = [
    me(),
    win('@2', { state: 'input', wait: 'plan approval' }),
    win('@3', { state: 'done' }),
    win('@4', { state: 'seen' }),
    win('@5', { state: '', provider: '' }),
    win('@6', { pr: '9:o:f' }),
  ];
  assert.deepEqual(events(before, after), [
    'INPUT @2 n2  plan approval',
    'DONE @3 n3',
    'DONE @4 n4',
    'STOPPED @5 n5',
    'PR @6 n6  #9 failing',
  ]);
  assert.deepEqual(events(after, after), []);
});

test('looking at a done session, or losing its pull request text, makes no line', () => {
  assert.deepEqual(events([me(), win('@2', { state: 'done', pr: '9:m:' })], [me(), win('@2', { state: 'seen' })]), []);
});

test('renaming the section reports only the new name', () => {
  const named = (group) => [me({ group }), win('@2', { group }), win('@3', { group })];
  assert.deepEqual(events(named('alpha'), named('gamma')), ['SECTION gamma']);
});

test('a principal moved to another section gets that section\'s members', () => {
  const before = [me(), win('@2'), win('@3', { group: 'beta' })];
  const after = [me({ group: 'beta' }), win('@2'), win('@3', { group: 'beta' })];
  assert.deepEqual(events(before, after), [
    'SECTION beta',
    'LEFT @2 n2  now in section alpha',
    'JOINED @3 n3  claude  working',
  ]);
});

test('a principal in no section says it once, and lists the members when it is back', () => {
  const inside = [me(), win('@2')];
  const outside = [me({ group: '' }), win('@2')];
  assert.deepEqual(events(inside, outside), ['SECTION none']);
  assert.deepEqual(events(outside, outside), []);
  assert.deepEqual(events(outside, inside), ['SECTION alpha', 'JOINED @2 n2  claude  working']);
});

test('a session already waiting when the watch starts is reported', () => {
  assert.deepEqual(startEvents(snap(me(), win('@2', { state: 'input', wait: 'a question' }), win('@3'))),
    ['INPUT @2 n2  a question [already]']);
});

test('the watch gives up after 6 failures in a row, not 6 in all', async () => {
  const good = snap(me(), win('@2'));
  const reads_ = [...Array(5).fill(null), good, ...Array(6).fill(null)];
  let reads = 0;
  const lines = [];
  const code = await watch({
    first: good,
    emit: (l) => lines.push(l),
    sleep: async () => {},
    read: async () => {
      const next = reads_[reads++];
      if (!next) throw new Error('gone');
      return next;
    },
  });
  assert.equal(code, 1);
  assert.equal(reads, 12);
  assert.deepEqual(lines, ['TMUX unreachable']);
});

function fakeTmux(t, rows, { error = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'band-section-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'tmux');
  const log = path.join(dir, 'calls');
  const listing = rows.map((r) => [r.id, '0', r.state, r.tag, r.since || '', r.wait, r.model, r.repo, r.pr, r.provider, r.group, r.principal ? '1' : '', r.name].join('\t')).join('\n');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
if (${JSON.stringify(error)}) { process.stderr.write(${JSON.stringify(error)}); process.exit(1); }
process.stdout.write(argv.includes('display-message') ? '@1\\n' : ${JSON.stringify(`${listing}\n`)});
`, { mode: 0o755 });
  const env = { ...process.env, TMUX: '/x/band.sock,123,0', TMUX_PANE: '%7' };
  return { bin, env, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

const run = (env, bin, ...args) => spawnSync(process.execPath, [script, bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });

test('the command reads its own socket and pane, and lists from one read', (t) => {
  const fake = fakeTmux(t, [me(), win('@2', { state: '' })]);
  const out = run(fake.env, fake.bin);
  assert.equal(out.stderr, '');
  assert.equal(out.status, 0);
  assert.equal(out.stdout, 'section: alpha\n@2  claude  no agent  n2\n');
  assert.deepEqual(fake.calls(), [
    ['-u', '-S', '/x/band.sock', 'display-message', '-p', '-t', '%7', '#{window_id}'],
    ['-u', '-S', '/x/band.sock', 'list-windows', '-t', '=band', '-F', LIST_FORMAT],
  ]);
});

test('a window in no section is refused', (t) => {
  for (const args of [[], ['--watch']]) {
    const fake = fakeTmux(t, [me({ group: '' })]);
    const out = run(fake.env, fake.bin, ...args);
    assert.equal(out.status, 1);
    assert.equal(out.stderr, 'this window is in no section\n');
  }
});

test('a socket a sandbox blocks is reported with tmux\'s message', (t) => {
  const fake = fakeTmux(t, [], { error: 'error connecting to /x/band.sock (Operation not permitted)\n' });
  const out = run(fake.env, fake.bin);
  assert.equal(out.status, 1);
  assert.equal(out.stdout, '');
  assert.equal(out.stderr, 'tmux failed: error connecting to /x/band.sock (Operation not permitted)\n');
});

test('running outside tmux is refused before any tmux call', () => {
  for (const missing of ['TMUX', 'TMUX_PANE']) {
    const env = { ...process.env, TMUX: '/x,1,0', TMUX_PANE: '%1' };
    delete env[missing];
    const out = run(env, '/nonexistent');
    assert.equal(out.status, 1);
    assert.equal(out.stderr, 'not in a tmux window\n');
  }
});

test('--help works outside tmux, and an unknown argument is refused', () => {
  const env = { ...process.env, TMUX: '', TMUX_PANE: '' };
  const help = run(env, '/nonexistent', '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /tmux band:@112/);
  assert.match(help.stdout, /^usage: band section \[--watch \| --help\]/);
  const bad = run(env, '/nonexistent', '--wat');
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^usage: /);
});

test('bin/band-section --help prints the usage outside tmux', () => {
  const env = { ...process.env, TMUX: '', TMUX_PANE: '' };
  const out = spawnSync('/bin/sh', [path.join(root, 'bin', 'band-section'), '--help'], { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(out.stderr, '');
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^usage: band section \[--watch \| --help\]/);
  assert.match(out.stdout, /tmux band:@112/);
});

test('the watch command prints a session already waiting', async (t) => {
  const fake = fakeTmux(t, [me(), win('@2', { state: 'input', wait: 'a question' })]);
  const child = spawn(process.execPath, [script, fake.bin, '--watch'], { env: fake.env });
  t.after(() => child.kill());
  const line = await new Promise((resolve, reject) => {
    child.stdout.once('data', (d) => resolve(String(d)));
    child.once('exit', (code) => reject(new Error(`exit ${code}`)));
  });
  assert.equal(line, 'INPUT @2 n2  a question [already]\n');
});
