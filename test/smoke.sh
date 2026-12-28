#!/bin/bash
# End-to-end check on a throwaway tmux server: install, open a session, click
# "+ new session" in its sidebar, name that window, run a hook, close. Touches only a temp folder.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
export HOME=$TMP/home BAND_HOME=$TMP/band BAND_NO_SETTINGS=1 SHELL=/bin/sh
export BAND_OSASCRIPT=/usr/bin/true
# The installer also works on the account named here, which is a real one.
unset CLAUDE_CONFIG_DIR TMUX TMUX_PANE
mkdir -p "$HOME" "$TMP/work"
fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

bash "$ROOT/install.sh" >/dev/null || { echo "install failed"; exit 1; }
B=$BAND_HOME
band=$HOME/.local/bin/band
tmux_bin=$(command -v tmux)
t() { "$tmux_bin" -S "$B/state/tmux.sock" "$@"; }
cleanup() { t kill-server 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

check "band is linked" '[ -L "$band" ]'
check "band version" '[ "$("$band" version)" = "$(cat "$ROOT/VERSION")" ]'

win=$("$band" new --no-attach -n "smoke" -C "$TMP/work" --)
check "band new prints a window id" 'printf %s "$win" | grep -Eq "^@[0-9]+$"'
sleep 2
check "the window has a sidebar and a shell" '[ "$(t list-panes -t "$win" | wc -l | tr -d " ")" = 2 ]'
check "the sidebar is 30 columns" '[ "$(t display-message -p -t "$win.0" "#{pane_width}")" = 30 ]'
check "the sidebar draws its header" 't capture-pane -p -t "$win.0" | head -1 | grep -q "^ band"'
check "the sidebar lists the session" 't capture-pane -p -t "$win.0" | grep -q "smoke"'
check "the sidebar offers a new session" 't capture-pane -p -t "$win.0" | sed -n 8p | grep -q "+ new session"'

t send-keys -t "$win.0" -l $'\e[<0;3;8M\e[<0;3;8m'
sleep 3
check "+ new session opens a terminal window" 't list-windows -t "=band" -F "#{window_name}" | grep -qx terminal'
check "it opens in the same folder" '[ "$(cd "$(t display-message -p -t "=band:terminal.1" "#{pane_current_path}")" && pwd -P)" = "$(cd "$TMP/work" && pwd -P)" ]'

term=$(t display-message -p -t "=band:terminal" "#{window_id}")
sid=11111111-2222-3333-4444-555555555555
check "the terminal window is marked unnamed, the named one is not" '[ "$(t show-options -wqv -t "$term" @band_unnamed)" = 1 ] && [ -z "$(t show-options -wqv -t "$win" @band_unnamed)" ]'
mkdir -p "$B/state/sessions"
printf '%s\n%s\n%s\n%s\n' "$TMP/work" terminal "" "" > "$B/state/sessions/$sid"
printf '%s\n' '{"type":"user","message":{"role":"user","content":"- fix the #12 redirect\nand more"}}' > "$TMP/t.jsonl"
t set-option -w -t "$term" @band_session "$sid" \; set-option -w -t "$term" @band_transcript "$TMP/t.jsonl"
sleep 3
check "the first prompt names the window" '[ "$(t display-message -p -t "$term" "#{window_name}")" = "- fix the #12 redirect" ] && [ "$(t show-options -wqv -t "$term" @band_unnamed)" = 1 ]'
printf '%s\n' '{"type":"ai-title","aiTitle":"Fix SSO redirect"}' >> "$TMP/t.jsonl"
sleep 3
check "the session title renames it and clears the mark" '[ "$(t display-message -p -t "$term" "#{window_name}")" = "Fix SSO redirect" ] && [ -z "$(t show-options -wqv -t "$term" @band_unnamed)" ]'
check "the restore record carries the name" '[ "$(sed -n 2p "$B/state/sessions/$sid")" = "Fix SSO redirect" ] && [ "$(sed -n 1p "$B/state/sessions/$sid")" = "$TMP/work" ]'
plain=$("$band" new --no-attach -C "$TMP/work" --)
check "band new without -n marks its window" '[ "$(t show-options -wqv -t "$plain" @band_unnamed)" = 1 ]'

t send-keys -t "$win.1" -l "echo '{}' | '$B/bin/band-state.sh' working"
t send-keys -t "$win.1" Enter
sleep 2
check "a hook writes the window state" '[ "$(t show-options -wqv -t "$win" @band_state)" = working ]'
check "a hook marks the window as Claude's" '[ "$(t show-options -wqv -t "$win" @band_provider)" = claude ]'
coded=$("$band" new --no-attach -C "$TMP/work" -- codex)
check "band new marks a codex window" '[ "$(t show-options -wqv -t "$coded" @band_provider)" = codex ]'
mkdir -p "$TMP/bin" && cp "$(command -v node)" "$TMP/bin/opencode"
# A node built with a shared libnode looks for it in ../lib.
ln -s "$(dirname "$(node -p process.execPath)")/../lib" "$TMP/lib"
t send-keys -t "$plain.1" -l "'$TMP/bin/opencode' -e 'setTimeout(() => {}, 30000)'"
t send-keys -t "$plain.1" Enter
sleep 7
check "the sidebar marks a window from the CLI running in it" '[ "$(t show-options -wqv -t "$plain" @band_provider)" = opencode ]'

t send-keys -t "$win.1" -l "exit"
t send-keys -t "$win.1" Enter
sleep 3
check "exiting the shell closes the window" '! t list-windows -t "=band" -F "#{window_id}" | grep -qx "$win"'

# Dragging a group head moves its windows together: apply sectionMoves through
# releaseCmds on the real server and read the head order back from listItems.
cat > "$TMP/order.mjs" <<'EOF'
const [, , root, mode, group, ...names] = process.argv;
const { parseWindows, listItems, sectionMoves, releaseCmds, chain } = await import(`${root}/sidebar-core.mjs`);
let input = '';
for await (const chunk of process.stdin) input += chunk;
const rows = parseWindows(input);
if (mode === 'heads') {
  console.log(listItems({ rows }).filter((i) => i.kind === 'head').map((i) => i.group).join(','));
} else {
  const end = { id: `g:${group}`, args: null, moves: sectionMoves(rows, names, group), group: null, created: false };
  console.log(chain(releaseCmds(end, { rows })).join('\n'));
}
EOF
tab=$(printf '\t')
fmt="#{window_id}${tab}#{window_active}${tab}${tab}${tab}${tab}${tab}${tab}${tab}${tab}${tab}#{@band_group}${tab}#{@band_principal}${tab}#{window_name}"
for spec in u1: w1:web u2: a1:api w2:web d1:db; do
  g=${spec#*:}
  w=$(t new-window -d -P -F '#{window_id}' -t "=band:" -n "${spec%%:*}")
  [ -n "$g" ] && t set-option -w -t "$w" @band_group "$g"
done
heads() { t list-windows -t "=band" -F "$fmt" | node "$TMP/order.mjs" "$ROOT" heads; }
regroup() {
  local group=$1 line
  shift
  local args=()
  while IFS= read -r line; do args+=("$line"); done < <(t list-windows -t "=band" -F "$fmt" | node "$TMP/order.mjs" "$ROOT" moves "$group" "$@")
  [ "${#args[@]}" -gt 0 ] && t "${args[@]}"
  return 0
}
check "groups start in the order of their first window" '[ "$(heads)" = "web,api,db" ]'
regroup api api web db
check "a middle group moves first" '[ "$(heads)" = "api,web,db" ]'
regroup api web db api
check "a group moves last" '[ "$(heads)" = "web,db,api" ]'
regroup api api web db
check "the last group moves first" '[ "$(heads)" = "api,web,db" ]'

# A group's principal, on a new server, with a stand-in for claude that runs
# band's hooks as Claude Code does and logs how it was started.
t kill-server
sleep 1
rm -rf "$B/state/sessions"
log=$TMP/claude.log
cat > "$TMP/bin/claude" <<EOF
#!$(command -v node)
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const id = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : require('node:crypto').randomUUID();
const hook = (command) => spawnSync('/bin/sh', ['-c', "'$B/bin/'" + command], { input: JSON.stringify({ session_id: id, transcript_path: '', cwd: process.cwd() }) });
const log = (entry) => require('node:fs').appendFileSync('$log', JSON.stringify(entry) + '\\n');
// Its SessionEnd hooks run after a CLI that reopened its session has started, or after 6 s.
let ending = 0;
const reopened = () => require('node:fs').readFileSync('$log', 'utf8').includes('"--resume","' + id + '"');
const end = () => {
  if (ending) return;
  ending = Date.now();
  setInterval(() => {
    if (!reopened() && Date.now() - ending < 6000) return;
    log({ ended: process.pid });
    hook('band-state.sh clear');
    hook('band-record.sh end');
    process.exit(0);
  }, 200);
};
process.on('SIGHUP', end);
process.on('SIGTERM', end);
hook('band-record.sh start');
const section = args.at(-1) === '/principal section' ? spawnSync('$band', ['section'], { encoding: 'utf8' }).stdout : '';
hook('band-state.sh working');
hook('band-state.sh done');
log({ id, args, cwd: process.cwd(), section });
setInterval(() => {}, 1000);
EOF
chmod +x "$TMP/bin/claude"
: > "$log"
# A login shell may put the system folders first.
printf 'PATH="%s:%s:$PATH"\n' "$TMP/bin" "$(dirname "$(command -v node)")" > "$HOME/.profile"
export PATH="$TMP/bin:$PATH"

# later <what> <condition>: waits up to 12 s for it.
later() {
  local i
  for i in $(seq 48); do eval "$2" && { ok "$1"; return; }; sleep 0.25; done
  bad "$1"
}
opt() { t show-options -wqv -t "$1" "$2"; }
shows() { t capture-pane -p -t "$1.0" | grep -q "$2"; }
at() { t capture-pane -p -t "$1.0" | grep -n "$2" | head -1 | cut -d: -f1; }
click() { t send-keys -t "$1.0" -l "$(printf '\033[<0;%s;%sM\033[<0;%s;%sm' "$2" "$3" "$2" "$3")"; }
drop() { t send-keys -t "$1.0" -l "$(printf '\033[<0;5;%sM\033[<32;5;%sM\033[<0;5;%sm' "$2" "$3" "$3")"; }
flagged() { t list-windows -t "=band" -F '#{@band_principal}|#{window_id}|#{@band_group}' | sed -n 's/^1|\(@[0-9]*\)|app$/\1/p'; }
settled() { opt "$1" @band_state | grep -Eqx 'done|seen'; }
started() { grep -qF "\"args\":[$1]" "$log"; }

work=$("$band" new --no-attach -n worker -g app -C "$TMP/work" -- 'command -v claude > "$HOME/which"; [ "$(cat "$HOME/which")" = '"'$TMP/bin/claude'"' ] && claude')
sleep 2
# The real CLI must never start here.
if [ "$(cat "$HOME/which" 2>/dev/null)" != "$TMP/bin/claude" ]; then
  bad "the stand-in for claude is first on the PATH"
else
later "a session's hooks record it" 'settled "$work"'
wid=$(opt "$work" @band_session)
check "the hooks note its account and folder" '[ "$(opt "$work" @band_config)" = default ] && [ "$(cd "$(opt "$work" @band_folder)" && pwd -P)" = "$(cd "$TMP/work" && pwd -P)" ]'
check "with no skill the group has no principal line" 'shows "$work" worker && ! shows "$work" "start principal"'
"$band" principal install >/dev/null
later "the skill puts the line under the group's title" 'shows "$work" "start principal"'

click "$work" 5 "$(at "$work" "start principal")"
later "a click on it opens the principal's window" '[ -n "$(flagged)" ]'
lead=$(flagged)
later "it starts claude with the role" 'started "\"--name\",\"app principal\",\"/principal section\""'
check "it starts in the group's folder" 'grep "app principal" "$log" | grep -qF "\"cwd\":\"$(cd "$TMP/work" && pwd -P)\""'
check "band section lists the group from inside it" 'grep "app principal" "$log" | grep -F "section: app" | grep -qF "$work  claude"'
later "the line shows the principal" 'shows "$work" " principal " && ! shows "$work" "start principal"'
later "its record carries the role" '[ "$(sed -n 6p "$B/state/sessions/$(opt "$lead" @band_session)")" = 1 ]'
check "the other session's record does not" '[ -z "$(sed -n 6p "$B/state/sessions/$wid")" ]'
# A close mark asks first until the sidebar has drawn the session as done.
later "the line shows it is done" 'shows "$work" " principal ✓"'
click "$work" 29 "$(at "$work" " principal ")"
later "its close mark closes it and frees the line" '[ -z "$(flagged)" ] && shows "$work" "start principal"'

loose=$("$band" new --no-attach -n loose -C "$TMP/work" -- 'claude --permission-mode plan')
later "a session outside the group runs" 'settled "$loose"'
lid=$(opt "$loose" @band_session)
pid=$(opt "$loose" @band_pid)
# In front of the group, so that joining it takes a move.
t move-window -d -b -s "$loose" -t "$work"
t select-window -t "$work"
later "the list shows it, done" 'shows "$work" "✓ loose" && shows "$work" "start principal"'
drop "$work" "$(at "$work" loose)" "$(at "$work" "start principal")"
later "a drop on the line asks" 'shows "$work" "Reopen, no flags?"'
check "asking restarts nothing" 'kill -0 "$pid" && [ "$(opt "$loose" @band_pid)" = "$pid" ] && [ -z "$(opt "$loose" @band_group)" ]'
click "$work" 22 "$(at "$work" "Reopen, no flags?")"
later "a yes reopens the same conversation with the role" 'started "\"--resume\",\"$lid\",\"/principal section\""'
later "its window is the group's principal, after the other session" '[ "$(flagged)" = "$loose" ] && [ "$(t list-windows -t "=band" -F "#{window_id}" | tr "\n" " ")" = "$work $loose " ]'
later "the old CLI is gone and the new one is recorded" '! kill -0 "$pid" 2>/dev/null && settled "$loose" && [ -n "$(opt "$loose" @band_pid)" ] && [ "$(opt "$loose" @band_pid)" != "$pid" ]'
line_of() { grep -nF "$1" "$log" | tail -1 | cut -d: -f1; }
check "the old CLI's end hooks ran after the new one had started" '[ "$(line_of "{\"ended\":$pid}")" -gt "$(line_of "\"--resume\",\"$lid\"")" ]'
check "they left the state and the record, which has the role" 'settled "$loose" && [ "$(sed -n 5p "$B/state/sessions/$lid")" = app ] && [ "$(sed -n 6p "$B/state/sessions/$lid")" = 1 ]'

t kill-server
sleep 7
check "the records outlive the server" '[ "$("$band" restore --list | wc -l | tr -d " ")" = 2 ]'
: > "$log"
"$band" restore --no-attach
later "a restore reopens the principal with its prompt" 'started "\"--resume\",\"$lid\",\"/principal section\""'
later "and the other session without it" 'started "\"--resume\",\"$wid\""'
check "one window has the role" '[ "$(flagged | wc -l | tr -d " ")" = 1 ] && [ "$(t display-message -p -t "$(flagged)" "#{window_name}")" = loose ]'
fi

bash "$B/install.sh" --uninstall >/dev/null
check "uninstall removes the link" '[ ! -e "$band" ]'
check "uninstall removes the skill" '[ ! -L "$HOME/.claude/skills/principal" ]'

[ "$fails" -eq 0 ] && echo "smoke: all passed" || echo "smoke: $fails failed"
exit "$fails"
