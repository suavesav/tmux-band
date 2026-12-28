# tmux-band

**Conduct your band from one place.**

One terminal window for every Claude Code session you have running. A sidebar shows who is working, who is done, and who is waiting on you.

![The tmux-band sidebar beside a Claude Code session](docs/demo.svg)

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/suavesav/tmux-band/main/get.sh | sh
```

or with Homebrew:

```sh
brew install suavesav/tap/tmux-band && band install
```

Needs tmux 3.3+ and Node 18+. macOS and Linux.

## Play

```sh
band                          # open the band window (starts Claude here the first time)
band new                      # another Claude session, in this folder; it shows up in the sidebar
band new -n "fix login" -C ~/code/web-app -- claude --model opus
band new -t work -- CLAUDE_CONFIG_DIR=~/.claude-work claude
band new -g web               # straight into the web group
```

Then use the mouse:

| Click | What happens |
| --- | --- |
| a row | jump to that session |
| drag a row | reorder the list |
| drag a row onto `new group` | start a group with it; type the group's name and press Enter |
| drag a row across a group's name | move it into or out of that group |
| drag a group's name | move the whole group, with its sessions |
| a group's name | rename the group |
| `♔ start principal` under a group's name | start a session that runs the others in that group ([below](#a-principal-for-a-group)) |
| `♚ principal` | jump to the group's principal; `✕` on the same line closes it |
| drag a finished Claude session onto `♔ start principal` | give that session the role |
| `◎` beside a group | show only that group in every sidebar; `◉` shows them all again |
| drag the sidebar's edge | make it wider or narrower (20 to 60 columns) |
| `✕` | close it (asks first unless it is done) |
| `⤢` | expand the list into a table with every detail |
| `+ new session` | a plain shell in the same folder, for any CLI you like; it is named after the Claude session you start there |
| `☀ light` / `☾ dark` on the last line | switch every pane between a dark and a light theme; it sticks across restarts |
| the wheel, or `↑ N more` / `↓ N more` | scroll the list when it holds more sessions than fit |

Close the terminal window whenever you want. The sessions keep running; `band` brings them back.

## What the sidebar tells you

- **● orange**: needs input. A permission prompt, a plan to approve, a question.
- **◌ blue**: working.
- **✓ green**: done, and you have not looked yet. It turns grey once you do.
- **✳ ⬡ ▣** before the state: the CLI running there, Claude Code, codex or opencode.
- What each session is about: the name you gave it, or its first prompt and then Claude's own title for it.
- How long each session has been in that state.
- The repo and branch it is in.
- The pull requests it mentions, with CI: `#412 ✓`, `✗`, `◌`, `merged` (needs `gh`).

## A principal for a group

A principal is a Claude Code session that runs the other sessions in its group. It starts a session for each new piece of work, lands finished work in order, has risky changes reviewed, and asks you only what is yours to decide. It works from a skill, which band adds to Claude Code when you ask for it:

```sh
band principal install        # band principal uninstall takes it out
```

Each group then has a line under its name. Click `♔ start principal` to start one in the folder most of the group's sessions use. While the group has a principal, the line shows its state. The expanded table lists it first in its group.

You can also drag a finished Claude session onto the line. Band asks, then reopens that session in its window with the same conversation and account. Claude Code brings back the model and usually the permission mode. Other flags and environment variables you started it with are not carried over, so a `--settings` file, a list of allowed or disallowed tools or an MCP config no longer applies.

From inside a group, `band section` lists its other sessions and `band section --watch` prints a line when one of them changes. The principal uses both.

The skill is [skills/principal/SKILL.md](skills/principal/SKILL.md). To use your own version instead of installing this one, put it at `~/.claude/skills/principal/SKILL.md`. The line under a group's name shows only when that file mentions `band section`. Band never changes a skill it did not add.

## When tmux dies

A crash or a reboot takes every session with it. Run `band` again and it offers to reopen the Claude sessions from the last 24 hours, each resumed with `claude --resume` in its folder and its group. A group's principal comes back as its principal. Sessions you closed yourself stay closed.

## How it works

- A tmux server of its own, on its own socket. Your `~/.tmux.conf` and your other tmux sessions are not touched.
- Claude Code hooks write each session's state onto its tmux window. The installer adds them to `~/.claude/settings.json` (and any `~/.claude-*` account folders), with a backup beside each file it changes. They do nothing outside the band window.
- The sidebar is one small Node script per window. No daemon, no dependencies.

`band doctor` checks the setup. On macOS with iTerm2, `band attach` raises the band window from anywhere, so it makes a good global hotkey.

To remove it: `band uninstall` takes the hooks, the links and the principal skill out, then `rm -rf ~/.local/share/band`.

## Build your own

The whole thing is specified in one file: **[docs/spec.html](https://suavesav.github.io/tmux-band/spec.html)**. Hand it to a coding agent and it can rebuild tmux-band from scratch, or adapt it to another terminal or another CLI. This implementation was built that way, and it is checked against the test cases in the spec.

## Develop

```sh
node --test                   # unit tests
bash test/smoke.sh            # end to end, on a throwaway tmux server
node scripts/build-spec.mjs   # regenerate docs/spec.html and test/vectors.json
```

MIT
