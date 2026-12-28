// The two hook scripts, run as Claude Code runs them, against a tmux and a ps
// that keep their answers in files.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = '11111111-2222-3333-4444-555555555555';
const B = '99999999-2222-3333-4444-555555555555';

// One window, @1; its options are the files of one folder.
const TMUX = `#!/bin/sh
shift 2
one() {
  verb=$1; shift
  case $verb in
    display-message) case "$*" in *window_id*) echo @1 ;; *) echo title ;; esac ;;
    show-options) for key; do :; done; cat "$OPTS/$key" 2>/dev/null ;;
    set-option)
      unset=
      while :; do case $1 in -wu) unset=1; shift ;; -w) shift ;; -t) shift 2 ;; *) break ;; esac; done
      if [ -n "$unset" ]; then rm -f "$OPTS/$1"; else printf '%s' "$2" > "$OPTS/$1"; fi ;;
    list-windows) echo "$(cat "$OPTS/@band_principal" 2>/dev/null || echo 0) @1 $(cat "$OPTS/@band_group" 2>/dev/null)" ;;
  esac
}
while [ $# -gt 0 ]; do
  n=0; for a; do [ "$a" = ';' ] && break; n=$((n + 1)); done
  case $n in
    3) one "$1" "$2" "$3" ;; 4) one "$1" "$2" "$3" "$4" ;; 5) one "$1" "$2" "$3" "$4" "$5" ;; *) one "$1" "$2" "$3" "$4" "$5" "$6" ;;
  esac
  shift "$n"; [ $# -gt 0 ] && shift
done
exit 0
`;
// Only the stand-in CLIs are known; every other pid is a shell started by $CLI.
const PS = `#!/bin/sh
[ -z "$NO_PS" ] || exit 1
case $2 in
  comm=) if [ -f "$CLIS/$4" ]; then echo claude; else echo sh; fi ;;
  *) echo "$CLI" ;;
esac
`;
// A stand-in for claude: runs each hook command it reads, and prints the result.
const CLAUDE = `
const { spawnSync } = require('node:child_process');
const env = { ...process.env, CLI: String(process.pid) };
require('node:fs').writeFileSync(process.env.CLIS + '/' + process.pid, '');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { command, input } = JSON.parse(line);
  const r = spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify(input), env, encoding: 'utf8' });
  console.log(JSON.stringify([r.status, r.stdout + r.stderr]));
});`;

function world(t, extra = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'band-hooks-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = (name) => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const [bin, fake, opts, clis] = ['band/bin', 'fake', 'opts', 'clis'].map(dir);
  dir('band/state');
  const sock = path.join(root, 'band/state/tmux.sock');
  fs.writeFileSync(sock, '');
  const program = (file, text) => fs.writeFileSync(file, text, { mode: 0o755 });
  program(path.join(fake, 'tmux'), TMUX);
  program(path.join(fake, 'ps'), PS);
  for (const f of ['band-state.sh', 'band-record.sh']) {
    // The scripts look in the system's folders for tmux before the PATH.
    const text = fs.readFileSync(path.join(SRC, 'bin', f), 'utf8');
    const own = text.replace('/opt/homebrew/bin/tmux /usr/local/bin/tmux /usr/bin/tmux', path.join(fake, 'tmux'));
    assert.notEqual(own, text);
    program(path.join(bin, f), own);
  }
  const env = { HOME: root, PATH: `${fake}:/usr/bin:/bin`, OPTS: opts, CLIS: clis, TMUX: `${sock},1,0`, TMUX_PANE: '%1', ...extra };
  const opt = (key) => { try { return fs.readFileSync(path.join(opts, `@band_${key}`), 'utf8'); } catch { return ''; } };
  const set = (key, value) => (value === null ? fs.rmSync(path.join(opts, `@band_${key}`), { force: true }) : fs.writeFileSync(path.join(opts, `@band_${key}`), value));
  const record = (id = A) => { try { return fs.readFileSync(path.join(root, 'band/state/sessions', id), 'utf8').split('\n'); } catch { return null; } };
  const cli = () => {
    const child = spawn(process.execPath, ['-e', CLAUDE], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    const hook = async (script, arg, input) => {
      const file = path.join(bin, script);
      child.stdin.write(`${JSON.stringify({ command: `[ ! -x ${file} ] || ${file} ${arg}`, input: { transcript_path: '/t', ...input } })}\n`);
      const [out] = await once(child.stdout, 'data');
      assert.deepEqual(JSON.parse(out), [0, ''], `${script} ${arg} exits 0 and prints nothing`);
    };
    return {
      pid: String(child.pid),
      start: (id = A, cwd = '/w') => hook('band-record.sh', 'start', { session_id: id, cwd }),
      state: (state, id = A) => hook('band-state.sh', state, { session_id: id }),
      async end(id = A) { await this.state('clear', id); await hook('band-record.sh', 'end', { session_id: id }); },
      async exit() { child.stdin.end(); await once(child, 'exit'); },
    };
  };
  return { cli, opt, set, record };
}

describe('hooks', { concurrency: 3 }, () => {
  for (const [name, env] of [['', {}], [', and where ps does not work', { NO_PS: '1' }]]) {
    test(`a session's end clears its state and record${name}`, async (t) => {
      const w = world(t, env);
      const c = w.cli();
      await c.start();
      await c.state('done');
      assert.deepEqual([w.opt('state'), w.opt('session'), w.opt('pid')], ['done', A, env.NO_PS ? '' : c.pid]);
      assert.deepEqual(w.record(), ['/w', 'title', '', '', '', '', '']);
      await c.end();
      assert.deepEqual([w.opt('state'), w.record()], ['', null]);
    });
  }

  test('the start folder stays through /clear and compaction, and is not guessed without ps', async (t) => {
    const w = world(t);
    const c = w.cli();
    await c.start(A, '/w;');
    await c.start(A, '/moved');
    await c.end();
    await c.start(B, '/moved');
    assert.equal(w.opt('folder'), '/w\\;');
    assert.equal(w.record(B)[0], '/moved');
    const blind = world(t, { NO_PS: '1' });
    await blind.cli().start();
    assert.equal(blind.opt('folder'), '');
  });

  test('a CLI started inside the session changes nothing, also when it resumes the same conversation', async (t) => {
    const w = world(t);
    const c = w.cli();
    await c.start();
    for (const id of [B, A]) {
      const nested = w.cli();
      await nested.start(id, '/n');
      await nested.end(id);
      await nested.exit();
      assert.deepEqual([w.opt('pid'), w.opt('session'), w.opt('folder'), w.record()?.[0]], [c.pid, A, '/w', '/w'], id);
    }
    await c.state('done');
    await c.end();
    assert.deepEqual([w.opt('state'), w.record()], ['', null]);
  });

  test("a reopened session keeps its state and record when the old CLI's end comes late", async (t) => {
    const w = world(t);
    const old = w.cli();
    await old.start();
    await old.state('done');
    for (const [key, value] of [['pid', null], ['state', null], ['group', 'app'], ['principal', '1']]) w.set(key, value);
    const now = w.cli();
    await old.exit();
    await now.start();
    await now.state('working');
    const late = w.cli();
    await late.end();
    assert.deepEqual([w.opt('state'), w.opt('pid')], ['working', now.pid]);
    assert.deepEqual(w.record().slice(4, 6), ['app', '1']);
    await now.end();
    assert.equal(w.record(), null);
  });

  test('a conversation resumed after its CLI exited is recorded again', async (t) => {
    const w = world(t);
    const first = w.cli();
    await first.start();
    await first.exit();
    const second = w.cli();
    await second.start(A, '/w2');
    assert.deepEqual([w.opt('pid'), w.opt('folder'), w.record()[0]], [second.pid, '/w2', '/w2']);
  });
});
