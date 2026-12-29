import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  skillInstalled, mainFolder, mostCommon, memberPanes, groupFolder, groupAccount, paneSession, startLine, reopenLine, startOptions, reopenCmds,
} from '../principal.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION = 'a8decdf6-a6ac-454f-bfad-57c1360c4ab6';

// `stop` ends the program that uses the folder, before the folder is deleted.
// What that program had started can still write a file for a moment. rmSync's
// own retries do not see a new file on Node 20, so each try here is a new call.
function tempDir(t, name, stop = () => {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  t.after(async () => {
    await stop();
    for (const end = Date.now() + 5000; ;) {
      try {
        return fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        if (e.code !== 'ENOTEMPTY' || Date.now() > end) throw e;
      }
      await new Promise((done) => setTimeout(done, 50));
    }
  });
  return dir;
}

// What a shell makes of a typed line: the folder, the account, claude's arguments.
const argvOf = (line) => execFileSync('sh', ['-c', `cd() { printf 'cd\\0%s\\0' "$1"; }; claude() { printf '%s\\0' "$CLAUDE_CONFIG_DIR" claude "$@"; }; ${line}`], { env: { HOME: '/h', PATH: process.env.PATH } })
  .toString().split('\0').slice(0, -1);

test('a new principal starts in the folder, named for its group, with the section prompt', () => {
  assert.deepEqual(argvOf(startLine({ group: "it's app", cwd: "/w/a b's" })), ['cd', "/w/a b's", '', 'claude', '--name', "it's app principal", '/principal section']);
  assert.deepEqual(argvOf(startLine({ group: 'app', cwd: '/w', config: '/h/.claude work' })).slice(2, 4), ['/h/.claude work', 'claude']);
});

test('a dropped session reopens as the same conversation, on its own account', () => {
  assert.deepEqual(argvOf(reopenLine({ session: SESSION, cwd: "/w's" })), ['cd', "/w's", '', 'claude', '--resume', SESSION, '/principal section']);
  assert.equal(argvOf(reopenLine({ session: SESSION, cwd: '/w', config: '/h/.claude-work' }))[2], '/h/.claude-work');
});

test('a folder that a shell would read as keys, or that is not absolute, is never typed', () => {
  for (const dir of ['/a\rb', '/a\x15b', '/a\x9bb', 'rel', '']) {
    assert.throws(() => reopenLine({ session: SESSION, cwd: dir }), /refused/, JSON.stringify(dir));
    assert.throws(() => reopenLine({ session: SESSION, cwd: '/w', config: dir }), /refused/, JSON.stringify(dir));
  }
  assert.throws(() => groupFolder([{ folder: '/a\rb' }], { home: '/h', exists: () => true }), /refused/);
});

test('the window options carry the group, the role and the tag', () => {
  assert.deepEqual(startOptions({ group: 'app' }), [['@band_group', 'app'], ['@band_principal', '1'], ['@band_provider', 'claude']]);
  assert.deepEqual(startOptions({ group: 'app', tag: 'work' }).at(-1), ['@band_tag', 'work']);
});

test('a session worktree counts as its main checkout, by its path alone; any other folder stays itself', () => {
  assert.equal(mainFolder('/r/app/.claude/worktrees/x'), '/r/app');
  assert.equal(mainFolder('/r/app/.claude/worktrees/x/lib'), '/r/app');
  assert.equal(mainFolder('/r/app/lib'), '/r/app/lib');
  assert.equal(mainFolder(null), '');
});

test('the most common value wins, the first on a tie, and the fallback only when there is none', () => {
  assert.equal(mostCommon(['/a', '/b', '/b']), '/b');
  assert.equal(mostCommon(['/a', '/b'], '/z'), '/a');
  assert.equal(mostCommon(['', ''], '/z'), '/z');
});

test('the session panes of the group are read, never a sidebar pane; the folder the CLI started in comes first', () => {
  const panes = '@1\t0\t\t\t/sidebar\n@1\t1\tdefault\t/a\t/start\n@2\t1\t\t\t/b\n@3\t1\tdefault\t/other\t/other\n';
  assert.deepEqual(memberPanes(panes, ['@1', '@2']), [{ id: '@1', config: 'default', folder: '/a' }, { id: '@2', config: '', folder: '/b' }]);
  assert.deepEqual(memberPanes(null, ['@1']), []);
});

test('the folder most members use that still exists, else the home folder', () => {
  const at = (...folders) => groupFolder(folders.map((folder) => ({ folder })), { home: '/h', exists: (d) => d !== '/gone' });
  assert.equal(at('/a', '/gone', '/gone'), '/a');
  assert.equal(at('/gone'), '/h');
  assert.equal(at(), '/h');
});

test('another account needs more than half of the Claude Code members and the skill', () => {
  const on = (list, installed = () => true) => groupAccount(
    list.map(([config], i) => ({ id: `@${i}`, config })),
    list.map(([, tag, provider = 'claude'], i) => ({ id: `@${i}`, tag, provider })), installed);
  const work = '/h/.claude-work';
  const none = { config: 'default', tag: '' };
  assert.deepEqual(on([[work, 'work'], [work, 'work'], ['default', '']]), { config: work, tag: 'work' });
  assert.deepEqual(on([[work, 'work'], ['default', '']]), none);
  assert.deepEqual(on([[work, 'work'], ['', '', 'codex'], ['', '', '']]), { config: work, tag: 'work' });
  assert.deepEqual(on([[work, 'work'], [work, 'other']]), { config: work, tag: '' });
  assert.deepEqual(on([[work, 'work']], () => false), none);
  assert.deepEqual(on([]), none);
});

test('a pane has a session only when the hooks recorded one', () => {
  const read = (over = {}) => paneSession(Object.values({ pane: '%1', tty: '/dev/ttys1', pid: '7', session: SESSION, config: 'default', folder: '/r/.claude/worktrees/x', start: '/s', ...over }).join('\t') + '\n');
  assert.deepEqual(read(), { paneId: '%1', tty: '/dev/ttys1', pid: '7', session: SESSION, config: 'default', folder: '/r' });
  assert.equal(read({ folder: '' }).folder, '/s');
  assert.equal(read({ config: '' }).config, '');
  for (const over of [{ pane: '' }, { pid: '' }, { pid: '7 8' }, { session: '' }, { session: `${SESSION}; x` }, { start: '/s\tx' }]) assert.equal(read(over), null, JSON.stringify(over));
  assert.equal(paneSession(null), null);
});

test('the restart comes before every option, so a failed one changes nothing', () => {
  const cmds = reopenCmds({ windowId: '@1', paneId: '%1', group: 'app', line: 'x', now: 5 });
  assert.deepEqual(cmds[0], ['respawn-pane', '-k', '-t', '%1']);
  assert.deepEqual(cmds.slice(-2), [['send-keys', '-t', '%1', '-l', '--', 'x'], ['send-keys', '-t', '%1', 'Enter']]);
  assert.equal(cmds.some((c) => c[0] === 'move-window'), false);
});

test('an account counts as having the skill only when the skill names the band command', (t) => {
  const home = tempDir(t, 'band-skill-');
  const dir = path.join(home, '.claude');
  const file = path.join(dir, 'skills', 'principal', 'SKILL.md');
  assert.equal(skillInstalled('default', home), false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  assert.equal(skillInstalled('default', home), false);
  fs.writeFileSync(file, 'a skill of the same name');
  assert.equal(skillInstalled('default', home), false);
  fs.copyFileSync(path.join(ROOT, 'skills', 'principal', 'SKILL.md'), file);
  assert.equal(skillInstalled('default', home), true);
  assert.equal(skillInstalled(dir, '/nowhere'), true);
  assert.equal(skillInstalled('.claude', home), false);
});

// One ps for every sidebar, run once here: macOS checks a new program at its
// first run, which on a busy machine takes longer than the sidebar waits.
const PS = fs.mkdtempSync(path.join(os.tmpdir(), 'band-ps-'));
fs.writeFileSync(path.join(PS, 'ps'), '#!/bin/sh\n[ "$*" = "-o tty= -p 4242" ] && echo "$PS_TTY"\n', { mode: 0o755 });
spawnSync(path.join(PS, 'ps'));
after(() => fs.rmSync(PS, { recursive: true, force: true }));

// Runs the real sidebar against a tmux that answers from files, and that ps.
function sidebar(t, { config = 'default', skills = ['.claude'], folder = null, start = null, pidTty = 'ttys042' } = {}) {
  let child = null;
  const dir = tempDir(t, 'band-principal-', async () => {
    if (child && child.exitCode === null) await new Promise((done) => { child.once('exit', done); child.kill(); });
  });
  const file = (name, text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text, { mode });
    return path.join(dir, name);
  };
  const repo = path.join(dir, 'repo');
  const tree = path.join(repo, '.claude', 'worktrees', 'x');
  fs.mkdirSync(tree, { recursive: true });
  const row = (id, active, state, group, name, principal = '') => [id, active, state, '', '', '', '', '', '', 'claude', group, principal, name].join('\t');
  const windows = (...rows) => file('windows', `${rows.join('\n')}\n`);
  windows(row('@1', '1', 'seen', '', 'Loose'), row('@2', '0', 'working', 'app', 'Worker'));
  file('info', ['@1', '30', '2', '1', '1', '0', '200', '30', '', '1', '', 'dark', '', ''].join('\t') + '\n');
  const member = folder ? path.join(dir, folder) : tree;
  fs.mkdirSync(member, { recursive: true });
  const panes = (...list) => file('panes', `${list.map((p) => p.join('\t')).join('\n')}\n`);
  panes(['@1', '1', 'default', dir, dir], ['@2', '0', '', '', '/'], ['@2', '1', 'default', member, '/']);
  file('cwd', `${dir}\n`);
  const account = config === 'default' || config === '' ? config : path.join(dir, 'home', config);
  file('session', ['%11', '/dev/ttys042', '4242', SESSION, account, start ?? tree, '/'].join('\t') + '\n');
  file('calls', '');
  const bin = file('bin/tmux', `#!/bin/sh
shift 2
printf '%s\\037' "$@" "$(printf '\\036')" >> '${dir}/calls'
case "$*" in
  list-windows*) cat '${dir}/windows' ;;
  list-panes*pane_start_path*) cat '${dir}/panes' ;;
  *window_active*) cat '${dir}/info' ;;
  *pane_tty*) cat '${dir}/session' ;;
  new-window*) echo '@9 %90' ;;
  respawn-pane*) [ ! -e '${dir}/broken' ] ;;
  *pane_current_path*) cat '${dir}/cwd' ;;
esac
`, 0o755);
  for (const one of skills) file(`home/${one}/skills/principal/SKILL.md`, 'run band section');
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'state'));
  child = spawn(process.execPath, [path.join(ROOT, 'sidebar.mjs'), bin, path.join(dir, 'state', 'tmux.sock')], {
    env: { ...process.env, HOME: path.join(dir, 'home'), PATH: `${PS}:${process.env.PATH}`, PS_TTY: pidTty, TMUX_PANE: '%10' },
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  const screen = () => {
    const now = [];
    for (const m of out.matchAll(/\x1b\[(\d+);1H([^]*?)(?=\x1b\[\d+;1H|$)/g)) now[Number(m[1])] = m[2].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    return now;
  };
  const calls = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\x1e\x1f').map((c) => c.split('\x1f').slice(0, -1)).filter((c) => c.length);
  const until = async (what, check) => {
    for (const end = Date.now() + 10000; Date.now() < end;) {
      const got = check();
      if (got) return got;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error(`never saw ${what}\n${screen().join('\n')}\n${calls().filter((c) => !/^(display-message|list-windows)$/.test(c[0])).map((c) => c.join(' ')).join('\n')}`);
  };
  const line = (text) => until(text, () => screen().findIndex((l) => l?.includes(text)) + 1 || null).then((n) => n - 1);
  const mouse = (button, x, y, end = 'M') => child.stdin.write(`\x1b[<${button};${x};${y}${end}`);
  const did = (...names) => calls().some((c) => names.some((n) => c.includes(n)));
  return {
    dir, repo, member, calls, line, until, screen, windows, row, panes, file, did,
    click: (x, y) => { mouse(0, x, y); mouse(0, x, y, 'm'); },
    drag: (from, to) => { mouse(0, 5, from); mouse(32, 5, to); mouse(0, 5, to, 'm'); },
    // The sidebar has read the windows `n` more times.
    reads: async (n) => {
      const lists = () => calls().filter((c) => c[0] === 'list-windows').length;
      const seen = lists();
      await until(`${n} more reads of the windows`, () => lists() >= seen + n);
    },
    typed: () => until('a typed line', () => {
      const all = calls().flatMap((c) => c.join('\x1f').split('\x1f;\x1f').map((one) => one.split('\x1f')));
      return all.some((c) => c[0] === 'send-keys' && c.at(-1) === 'Enter') && all;
    }),
  };
}
const textTyped = (calls) => calls.find((c) => c[0] === 'send-keys').at(-1);
const YES = 22;
const NO = 28;

describe('the sidebar', { concurrency: 5 }, () => {
  test('a click on the line opens one window in the group, in the main checkout its sessions use, and starts the principal', async (t) => {
    const s = sidebar(t);
    s.click(5, await s.line('♔ start principal'));
    const calls = await s.typed();
    assert.deepEqual(calls.filter((c) => c[0] === 'new-window').map((c) => c.slice(0, 7)), [['new-window', '-t', '=band:', '-n', 'principal', '-c', s.repo]]);
    for (const [key, value] of [['@band_group', 'app'], ['@band_principal', '1'], ['@band_provider', 'claude']]) {
      assert.ok(calls.some((c) => c.join(' ') === `set-option -w -t @9 ${key} ${value}`), key);
    }
    assert.deepEqual(calls.find((c) => c[0] === 'send-keys'), ['send-keys', '-t', '%90', '-l', '--', `cd '${s.repo}' && claude --name 'app principal' '/principal section'`]);
  });

  test('a group on another account gets its principal there, with the tag its sessions carry', async (t) => {
    const s = sidebar(t, { skills: ['.claude', '.claude-work'] });
    const work = path.join(s.dir, 'home', '.claude-work');
    s.windows(s.row('@1', '1', 'seen', '', 'Loose'), s.row('@2', '0', 'working', 'app', 'Worker').replace('working\t', 'working\twork'));
    s.panes(['@2', '1', work, s.repo, '/']);
    s.click(5, await s.line('♔ start principal'));
    const calls = await s.typed();
    assert.equal(textTyped(calls), `cd '${s.repo}' && CLAUDE_CONFIG_DIR='${work}' claude --name 'app principal' '/principal section'`);
    assert.ok(calls.some((c) => c.join(' ') === 'set-option -w -t @9 @band_tag work'));
  });

  test('with no skill installed no group shows the line', async (t) => {
    const s = sidebar(t, { skills: [] });
    await s.line('Worker');
    await s.reads(2);
    assert.equal(s.screen().some((l) => l?.includes('principal')), false);
  });

  test('a folder name with control characters is never typed', async (t) => {
    const s = sidebar(t, { folder: 'a\x15echo PWNED\r' });
    s.click(5, await s.line('♔ start principal'));
    await s.line('Could not start it');
    assert.equal(s.did('new-window', 'send-keys'), false);
  });

  test('a click on a line that another window just filled starts no second principal', async (t) => {
    const s = sidebar(t);
    const slot = await s.line('♔ start principal');
    s.windows(s.row('@1', '1', 'seen', '', 'Loose'), s.row('@2', '0', 'working', 'app', 'Worker'), s.row('@3', '0', 'done', 'app', 'Lead', '1'));
    s.click(5, slot);
    await s.line('♚ principal');
    assert.equal(s.did('new-window'), false);
  });

  test('a dropped session is reopened only after a yes, in its own window, last in the group', async (t) => {
    const s = sidebar(t);
    const slot = await s.line('♔ start principal');
    s.drag(await s.line('✓ Loose'), slot);
    await s.line('Reopen, no flags?');
    s.click(NO, slot);
    await s.until('the free line again', () => s.screen()[slot].includes('♔ start principal'));
    assert.equal(s.did('respawn-pane'), false);
    s.drag(await s.line('✓ Loose'), slot);
    await s.line('Reopen, no flags?');
    await s.reads(2);
    assert.equal(s.did('respawn-pane'), false);
    s.click(YES, slot);
    const calls = await s.typed();
    const at = (text) => calls.findIndex((c) => c.join(' ') === text);
    const order = ['respawn-pane -k -t %11', 'set-option -w -t @1 @band_group app', 'set-option -w -t @1 @band_principal 1', 'set-option -wu -t @1 @band_model',
      `send-keys -t %11 -l -- cd '${s.repo}' && claude --resume ${SESSION} '/principal section'`].map(at);
    assert.ok(order.every((n) => n >= 0), JSON.stringify(order));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.equal(calls.filter((c) => c[0] === 'respawn-pane').length, 1);
    assert.equal(calls.some((c) => c[0] === 'new-window'), false);
    await s.until('the window placed last in the group, in a tmux call of its own', () => s.calls().some((c) => c.join(' ').startsWith('move-window -d -a -s @1 -t @2 ; ')));
  });

  test('a question whose session went back to work goes away', async (t) => {
    const s = sidebar(t);
    const slot = await s.line('♔ start principal');
    s.drag(await s.line('✓ Loose'), slot);
    await s.line('Reopen, no flags?');
    s.windows(s.row('@1', '1', 'working', '', 'Loose'), s.row('@2', '0', 'working', 'app', 'Worker'));
    await s.until('the free line again', () => s.screen()[slot].includes('♔ start principal'));
    assert.equal(s.did('respawn-pane'), false);
  });

  test('a dropped session keeps its account', async (t) => {
    const s = sidebar(t, { config: '.claude-work', skills: ['.claude', '.claude-work'] });
    const slot = await s.line('♔ start principal');
    s.drag(await s.line('✓ Loose'), slot);
    await s.line('Reopen, no flags?');
    s.click(YES, slot);
    assert.match(textTyped(await s.typed()), /&& CLAUDE_CONFIG_DIR='[^']*\/home\/\.claude-work' claude --resume/);
  });

  for (const [why, options, text] of [
    ['whose account has no skill', { config: '.claude-work' }, 'No skill on this account'],
    ['started before the hooks recorded its account', { config: '' }, 'Restart this session first'],
    ['whose CLI is gone', { pidTty: 'ttys099' }, 'No Claude session found'],
    ['whose folder was deleted', { start: '/no/such/folder' }, 'Its folder is gone'],
  ]) {
    test(`a dropped session ${why} is left alone, and the line that says so is no button`, async (t) => {
      const s = sidebar(t, options);
      const slot = await s.line('♔ start principal');
      s.drag(await s.line('✓ Loose'), slot);
      await s.line(text);
      s.click(5, slot);
      await s.reads(2);
      assert.equal(s.did('respawn-pane', 'new-window', 'send-keys'), false);
    });
  }

  test('a session tmux could not restart stays where it was', async (t) => {
    const s = sidebar(t);
    s.file('broken', '');
    const slot = await s.line('♔ start principal');
    s.drag(await s.line('✓ Loose'), slot);
    await s.line('Reopen, no flags?');
    s.click(YES, slot);
    await s.line('Could not reopen it');
    assert.equal(s.did('move-window'), false);
  });

  test('the restore record of the principal carries its role', async (t) => {
    const s = sidebar(t);
    const record = s.file(`state/sessions/${SESSION}`, '/w\nLead\n\n\napp\n');
    s.file('info', ['@1', '30', '2', '1', '1', '0', '200', '30', '', '1', SESSION, 'dark', '', ''].join('\t') + '\n');
    s.windows(s.row('@1', '1', 'seen', 'app', 'Lead', '1'), s.row('@2', '0', 'working', 'app', 'Second', '1'));
    await s.until('the role in the record', () => fs.readFileSync(record, 'utf8') === '/w\nLead\n\n\napp\n1\n');
    s.windows(s.row('@2', '0', 'working', 'app', 'Second', '1'), s.row('@1', '1', 'seen', 'app', 'Lead', '1'));
    await s.until('no role in the record of a second flagged window', () => fs.readFileSync(record, 'utf8') === '/w\nLead\n\n\napp\n\n');
  });
});
