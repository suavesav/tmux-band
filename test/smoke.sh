#!/bin/bash
# End-to-end check on a throwaway tmux server: install, open a session, click
# "+ new session" in its sidebar, name that window, run a hook, close. Touches only a temp folder.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
export HOME=$TMP/home BAND_HOME=$TMP/band BAND_NO_SETTINGS=1 SHELL=/bin/sh
export BAND_OSASCRIPT=/usr/bin/true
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
mkdir -p "$TMP/bin" && cp "$(command -v sleep)" "$TMP/bin/opencode"
t send-keys -t "$plain.1" -l "'$TMP/bin/opencode' 30"
t send-keys -t "$plain.1" Enter
sleep 7
check "the sidebar marks a window from the CLI running in it" '[ "$(t show-options -wqv -t "$plain" @band_provider)" = opencode ]'
echo "DEBUG provider=[$(t show-options -wqv -t "$plain" @band_provider)]"; t list-panes -t "$plain" -F 'DEBUG #{pane_id} [#{pane_current_command}] #{pane_pid}'; t -V; ls -l "$(command -v sleep)"; tail -5 "$B/state/"*.log 2>/dev/null | head -20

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
fmt="#{window_id}${tab}#{window_active}${tab}${tab}${tab}${tab}${tab}${tab}${tab}${tab}${tab}#{@band_group}${tab}#{window_name}"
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

bash "$B/install.sh" --uninstall >/dev/null
check "uninstall removes the link" '[ ! -e "$band" ]'

[ "$fails" -eq 0 ] && echo "smoke: all passed" || echo "smoke: $fails failed"
exit "$fails"
