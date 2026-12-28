// The principal of a group: the folder and account a new one starts in, the
// session a dropped row runs, and the tmux commands that give it the role.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { groupName } from './sidebar-core.mjs';

export const PRINCIPAL_PROMPT = '/principal section';
// `@band_config` of a session started with no CLAUDE_CONFIG_DIR.
export const DEFAULT_CONFIG = 'default';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
// Paths are typed into a shell, which reads a control character as a key.
const typable = (p) => path.isAbsolute(p) && !CONTROL.test(p);

// Whether an account has a principal skill written for band. Another skill
// of the same name does not name the command.
export function skillInstalled(config = DEFAULT_CONFIG, home = os.homedir()) {
  const dir = config === DEFAULT_CONFIG ? path.join(home, '.claude') : config;
  if (!typable(dir)) return false;
  try {
    return fs.readFileSync(path.join(dir, 'skills', 'principal', 'SKILL.md'), 'utf8').includes('band section');
  } catch {
    return false;
  }
}

// A session's own worktree stands for its main checkout, by its path alone:
// the worktree's `.git` file is the session's to rewrite.
export const mainFolder = (dir) => String(dir ?? '').replace(/\/\.claude\/worktrees\/[^]*$/, '');

export function mostCommon(values, fallback = '') {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  let best = fallback;
  for (const [v, n] of counts) if (n > (counts.get(best) || 0)) best = v;
  return best;
}

// The session panes of a group, from `list-panes -s -F MEMBER_FORMAT`:
// [{ id, config, folder }]. `folder` is where its CLI was started, else where
// tmux started the pane; nothing a session runs changes either.
export const MEMBER_FORMAT = ['#{window_id}', '#{pane_index}', '#{@band_config}', '#{@band_folder}', '#{pane_start_path}'].join('\t');
export function memberPanes(stdout, ids) {
  const wanted = new Set(ids);
  return String(stdout ?? '').split('\n').map((l) => l.split('\t'))
    .filter((f) => f.length === 5 && f[1] === '1' && wanted.has(f[0]))
    .map(([id, , config, folder, start]) => ({ id, config, folder: mainFolder(folder || start) }));
}

// The folder most members use among those that exist, else the home folder.
export function groupFolder(members, { home = os.homedir(), exists = fs.existsSync } = {}) {
  const dir = mostCommon(members.map((m) => m.folder).filter((d) => exists(d)), home);
  if (!typable(dir)) throw new Error('refused: the folder name has control characters');
  return dir;
}

// The account more than half of the group's Claude Code windows run on, with
// the tag they share, when it has the skill; else the default account.
export function groupAccount(members, rows, installed = skillInstalled) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const claude = members.filter((m) => byId.get(m.id)?.provider === 'claude');
  const config = mostCommon(claude.map((m) => m.config), DEFAULT_CONFIG);
  const on = claude.filter((m) => m.config === config);
  if (config === DEFAULT_CONFIG || on.length * 2 <= claude.length || !installed(config)) return { config: DEFAULT_CONFIG, tag: '' };
  const tags = new Set(on.map((m) => byId.get(m.id).tag));
  return { config, tag: tags.size === 1 ? [...tags][0] : '' };
}

// The session in a window's pane, from `display-message -p -F SESSION_FORMAT`:
// { paneId, tty, pid, session, config, folder }, or null when the hooks have
// recorded none.
export const SESSION_FORMAT = ['#{pane_id}', '#{pane_tty}', '#{@band_pid}', '#{@band_session}', '#{@band_config}', '#{@band_folder}', '#{pane_start_path}'].join('\t');
export function paneSession(stdout) {
  const f = String(stdout ?? '').replace(/\r?\n$/, '').split('\t');
  if (f.length !== 7) return null;
  const [paneId, tty, pid, session, config, folder, start] = f;
  if (!/^%\d+$/.test(paneId) || !/^\d+$/.test(pid) || !UUID.test(session)) return null;
  return { paneId, tty, pid, session, config, folder: mainFolder(folder || start) };
}

const account = (config) => (config === DEFAULT_CONFIG ? '' : `CLAUDE_CONFIG_DIR=${quote(config)} `);

// The command line that starts a new principal.
export const startLine = ({ group, cwd, config = DEFAULT_CONFIG }) =>
  `cd ${quote(cwd)} && ${account(config)}claude --name ${quote(`${group} principal`)} ${quote(PRINCIPAL_PROMPT)}`;

// The command line that reopens a session's conversation as the principal.
// It carries the account and no other flag the session was started with.
export function reopenLine({ session, cwd, config = DEFAULT_CONFIG }) {
  if (!typable(cwd) || (config !== DEFAULT_CONFIG && !typable(config))) throw new Error('refused: the folder name has control characters');
  return `cd ${quote(cwd)} && ${account(config)}claude --resume ${session} ${quote(PRINCIPAL_PROMPT)}`;
}

// The options of a new principal's window: [[name, value]].
export const startOptions = ({ group, tag = '' }) => [
  ['@band_group', groupName(group)],
  ['@band_principal', '1'],
  ['@band_provider', 'claude'],
  ...(tag ? [['@band_tag', tag]] : []),
];

export const typeCmds = (paneId, text) => [['send-keys', '-t', paneId, '-l', '--', text], ['send-keys', '-t', paneId, 'Enter']];

// The tmux commands that restart a window's pane as the group's principal.
// The restart is first: when it fails, tmux drops the rest and the window
// keeps its group. The old CLI's state, model and pid go with it.
export function reopenCmds({ windowId, paneId, group, line, now }) {
  const set = (name, value) => ['set-option', '-w', '-t', windowId, name, value];
  const unset = (name) => ['set-option', '-wu', '-t', windowId, name];
  return [
    ['respawn-pane', '-k', '-t', paneId],
    set('@band_group', groupName(group)),
    set('@band_principal', '1'),
    set('@band_since', String(now)),
    unset('@band_state'), unset('@band_wait'), unset('@band_model'), unset('@band_pid'),
    ...typeCmds(paneId, line),
  ];
}
