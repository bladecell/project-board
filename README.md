# project-board

Local kanban board for a project. Cards are markdown files, so agents and humans share one source of truth. Bun only, no dependencies, no build step.

## Install
One command, any machine with git (installs bun if missing, clones to `~/.local/share/project-board`, links `board`). Re-run it to update.

```sh
curl -fsSL https://raw.githubusercontent.com/bladecell/project-board/master/install.sh | bash
```

Then add `~/.bun/bin` to PATH if the installer says so (`fish_add_path ~/.bun/bin` on fish). Manual install: clone the repo and run `bun link` in it.

## Use

```sh
board init                      # create the board dir, update .gitignore, add the workflow block to CLAUDE.md (created if missing) and AGENTS.md (if it exists)
board                           # start the web board on http://127.0.0.1:4747
board add "title" --type bug --task J1979.5 --label J1979 --priority high --needs-you [--column todo] [--blocked]
board move 7 verify --notes "ran tests, all green" --steps "- [ ] flash and watch the log"
board steps 7 --steps "- [ ] one\n- [ ] two"   # append to How to verify (or pipe on stdin); duplicates skipped
board tick 7 1 3                # tick How to verify steps by number (1-based) or exact text
board merge 7 9 12 --notes "one fix"  # fold cards 9 and 12 into 7
board unmerge 9                 # put a merged card back on the board
board link 7 8 [--unlink]       # mark cards as related, both ways
board list [column]             # one line per card; done is hidden unless named
board list --archived           # only archived cards
board show 7
board priority 7 urgent
board archive 7
board unarchive 7
board start 7 [--session label] # todo (or verify) -> in-progress, and mark an agent as working on it; inbox/planned/done refused
board stop 7                    # clear the marker
board mcp                       # stdio MCP server for agents; board mcp-config prints the client config
board subtasks 7                # plain list items in the description become - [ ] subtasks (idempotent)
board version                   # installed version
board update                    # switch to the latest GitHub release
```

`board show` also lists the git commits linked to a card. Links are computed live from `git log` (last 2000 commits, nothing stored in the card): a commit subject containing the card's `taskId` or `#<id>` as a whole token (`P2.3` does not match `P2.30` or `P2.3b`). No git repo means no commits. The web UI shows a commit count on the card and the list in the card panel (`GET /api/cards/:id` returns `commits`; the list endpoint returns `commitCount`).

Card text renders as markdown in the card panel (headings, lists, task checkboxes, code, quotes, links, `images/` images; raw HTML is never rendered, only http/https/mailto links). Edit switches a field to its textarea. `- [ ]` / `- [x]` items are tick boxes in all three fields; ticking writes the exact source line and only bumps `updated`. Cards show a `done/total` chip (description plus how to verify), and "Lists → subtasks" in the card panel converts a plain list. The renderer is `public/markdown.js`.

Options: `--dir <project root>` (default cwd), `--port <n>`, `--open` (open the browser; off by default).
The server binds 127.0.0.1 only. Drag cards between columns, paste screenshots into a card body, or edit card details in the side panel. The board reloads when files change. Drag and drop needs a mouse; on touch use the Status picker in the card panel.

The sidebar filters by type, label, status and agent activity; its theme toggle overrides the system theme and is saved in this browser. **Notify me** enables desktop notifications for new open questions while the tab is in the background. Card details open in a side panel, not a modal.

## Live agent indicator

A card shows "Claude working" with a pulsing dot while an agent holds it, and "Claude idle 12m" once its heartbeat is older than 5 minutes. The marker is `agent` and `agentAt` in the card frontmatter. `board start <id>` sets it (label from `--session`, else `CLAUDE_SESSION_ID`, else `claude`; first 8 characters kept) and adds a history line "agent started". A todo (or verify, for rework) card moves to in-progress first; inbox and planned cards (not approved) and done cards are refused. `board stop <id>` clears the marker and adds "agent stopped" without moving the card. The heartbeat, `board touch`, only rewrites `agentAt`: no `updated` bump, no history, at most one write per 5 s. It reads the Claude Code hook JSON on stdin (64 KB cap), matches `session_id` by its first 8 characters against cards' labels, prints nothing and always exits 0.

To keep the heartbeat fresh, add this to your Claude Code `settings.json` (user or project). Nothing edits it for you:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "board touch", "timeout": 5, "async": true }] }
    ],
    "PostToolUse": [
      { "matcher": "*", "hooks": [{ "type": "command", "command": "board touch", "timeout": 5, "async": true }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "board touch", "timeout": 5, "async": true }] }
    ]
  }
}
```

Start the card with `--session` set to the session id (or export `CLAUDE_SESSION_ID`), otherwise the label `claude` never matches a hook's `session_id`. `board init` refreshes the Board workflow block in CLAUDE.md between its markers, so older projects pick up the `start`/`stop` lines by running it again.

## Copy prompt

"Copy prompt" in the card panel, and a small copy button on todo and in-progress cards, puts a ready instruction on the clipboard for an agent session (card id and title only, never the card text; the agent reads the card through `board_show`). Without clipboard access a box opens to copy from. `board prompt <id>` prints the same text. The builder is `public/prompt.js`.

## MCP server (Claude Code, opencode, others)

`board mcp` is a stdio MCP server (newline-delimited JSON-RPC, no dependencies, tools only). Agents start it with the project as cwd; `--dir <root>` overrides.

Install it into a project (explicit opt-in, `board init` never does this):

```sh
board install-mcp                  # Claude Code: .mcp.json + enabledMcpjsonServers in .claude/settings.local.json
board install-mcp --hooks          # also the `board touch` heartbeat hooks (see Live agent indicator)
board install-mcp --shared         # write .claude/settings.json (committed) instead of settings.local.json
board install-mcp opencode         # opencode.json, opencode 2.x schema: mcp.servers.board
board install-mcp opencode --opencode-v1   # opencode 1.x schema: mcp.board
board install-mcp --dry-run        # print the resulting files, write nothing
```

It merges into existing files: other servers, keys, key order and other hooks are kept, hooks are never duplicated, and a second run changes nothing. Files must be plain JSON; with comments, trailing commas or invalid JSON it refuses and writes nothing. Writes are atomic. It warns if `board` is not on PATH. `board mcp-config claude|opencode|opencode-v1` only prints the JSON.

Manual checks go in How to verify as `- [ ]` lines, never in the verify notes (notes are what the agent ran and the result): `move_to_verify` takes an optional `howToVerify`, and `set_how_to_verify` appends steps to in-progress or verify cards (never deletes existing text, skips duplicates). Squeezed-together `- [ ]` items are split one per line, and notes keep their line breaks.

Tools: `board_list`, `board_show`, `next_card` (highest-priority eligible Todo card), `claim_card` (todo or in-progress to in-progress, sets the agent marker; refused if another live agent holds it), `move_to_verify` (in-progress to verify, notes required, clears the marker), `add_card` (inbox only; requires type, taskId and label; optionally accepts priority and question options), `add_note` (appends to verify notes), `set_how_to_verify`, `tick_how_to_verify`, `merge_cards`, `link_cards`, `release_card`. `tick_how_to_verify` ticks steps on in-progress or verify cards by number or exact text. It refuses the whole call if any step is unknown and never edits text, unticks or moves the card.

Agents cannot move cards to Done, Plan or Todo, move cards out of Inbox, delete or archive cards, or edit existing cards' title, type, label or flags. Priority is accepted only when creating a card. `topic` and `phase` remain label aliases; legacy `lane` is accepted and ignored. History lines are tagged `mcp:<client name>`. Every tool call refreshes the heartbeat of the cards this server holds, so the live indicator works without hooks. `board init` writes the workflow block to CLAUDE.md and to AGENTS.md if it exists.

Custom channel/push notifications are not implemented.

## Questions

An active `decision` card opens a question dialog: the description, the options as radio buttons (or checkboxes when the card allows several), an optional comment, and an **Answer** button. Answering saves the choice, clears Needs you and moves the card to done. A decision with no options takes a free-text answer. **Edit card** opens the panel, where options (one per line) and "Allow choosing several" are set.

An agent asks a question with `add_card` and `options` (2 to 12 short choices, `multi: true` for pick-several). Write `Label :: one-line reason` to explain a choice, and pass `recommended` (a label) to mark its pick; the dialog shows the reason under the option and a Recommended chip. The card lands in inbox flagged Needs you. The agent reads the answer later with `board_show`.

A done question has a **Reopen** button: the card goes back to Inbox flagged Needs you, the answer is cleared and the old one stays in History.

The tab title shows the open-question count, e.g. `(2) CAN-Sniffer board`. **Notify me** in the sidebar turns on a desktop notification for each new question; it only fires while the tab is in the background, and the browser asks for permission the first time.

## Updates

The install script and `board update` install the latest GitHub release (a `vX.Y.Z` tag), not the tip of master. When the board starts it checks the releases API at most once a day (3 second timeout, silent when offline) and prints a line if a newer release exists. Set `BOARD_NO_UPDATE_CHECK=1` to turn the check off. `board update` refuses when the install directory has local changes.

Maintainer: `scripts/release.sh X.Y.Z` bumps `package.json`, runs the tests, tags, pushes and creates the release with `gh`.

The workflow block in a project's `CLAUDE.md` / `AGENTS.md` is refreshed automatically when `board` or `board mcp` starts, if the project already has the marked block and it is out of date (`board mcp` reports it on stderr; stdout stays the protocol). Claude Code reads CLAUDE.md when a session starts, so a refresh made by an agent's own MCP server reaches the next session; the MCP tool descriptions carry the rules into the current one. Text outside the markers is never touched.

## Data

`plan/board/` if the project has `plan/`, else `board/`. Gitignored by `board init`.

```
cards/0007-fix-iso-tp-bound.md
images/<name>.png
```

## Merging and linking cards

When one piece of work completes several cards, merge them into one. Merging `9` into `7` sets `coveredBy: 7` on card 9:
- Card 9 leaves the columns. Card 7 shows a "covers N" chip, and the card panel lists the covered cards, each with Unmerge.
- Card 9's How to verify tick boxes are copied to card 7, tagged `(#9)`, so verifying 7 verifies both. Unmerge removes the tagged steps again.
- When card 7 moves to Done, active cards it covers move with it. Archived covered cards stay in their own columns, including after unarchive.
- A card that covers others can be merged too: what it covered moves to the new target.

Agents merge with `merge_cards {into, ids, reason}`. Merging must not change approval: a card in the same state as the target (both in Plan, or both approved: Todo, In progress, Verify) is merged; any other is stored as a merge proposal on the target (`## Merge proposals`). The target shows "Merge proposed" and counts as needing you, and the card panel has Accept and Reject. The CLI (`board merge`) is the user's and merges directly.

`related` is a two-way, informational link (`link_cards`, `board link`), shown in the card panel with Remove. `add_card` and `board add` list open cards with similar titles so duplicates get caught when they are created. `board show` and `board_show` print all links. Covered cards are hidden from `board list`, `board_list` and `next_card`, and `claim_card` refuses them.

## Labels, priority and archive

Each card has one optional **label** for its feature or area (`J1979`, `OTA`, `Recorder`), never a status. Filter by label in the sidebar. CLI `--topic` and `--phase`, MCP `topic` and `phase`, and API `topic` and `phase` remain accepted aliases for `label`; `label` is the canonical field. Files write `label:` and read legacy `phase:` as a fallback; a rewrite normalizes it. `--lane` (CLI), `lane` (MCP/API), and old `lane:` data are compatibility-only: values are ignored, and the file key is dropped on the next write.

Open search with Ctrl+F or Ctrl+K (⌘F / ⌘K on Mac). It matches card title, task id, label and `#id`. Searching for a merged card's ID finds the card it was merged into. Search also offers commands such as Add card, Needs you, Agents working, Archived, label filters and theme switching. Use ↑/↓ and Enter; Esc closes. Ctrl+F again while search is open opens the browser's find. Archived cards are excluded.

The board shows Plan, Todo, In progress, Verify, and Done. Plan displays cards stored under the legacy `inbox` and `planned` keys together, ordered by their shared `order` values. New Plan cards still use `inbox`; legacy Markdown, API, and CLI keys remain supported. Plan is not approval: the user moves a card to Todo before work can be claimed. Blocked is a flag. Priorities are none, low, medium, high and urgent; the next-card picker takes urgent first, then descending priority and manual order. Archived cards keep their column and files/history, disappear from the board and search, and can be restored. Move, claim, merge and link operations refuse archived cards until unarchived; archiving clears the agent marker. Use `board archive <id>`, `board unarchive <id>` or `board list --archived`.

```md
---
column: verify
order: 2
type: bug            # bug | feature | task | decision
taskId: P2.3
label: P2
priority: high        # optional: none | low | medium | high | urgent
archived: true        # optional; written only when archived
created: 2026-11-09T21:40:12Z   # set by the tool, ISO UTC
updated: 2026-11-10T08:00:00Z   # bumped on any real change
multi: true          # only on questions that allow several choices
recommended: Keep the library   # label of the suggested option
needsYou: true
blocked: false
title: Fix ISO-TP bound
---

Free text markdown. Images: ![](images/abc.png)

## Verify notes
- 2026-11-09: ran tests, all green

## How to verify
- [ ] flash and watch the log

## Options
- Keep the library :: already tested
- Write our own

## Answer
- Keep the library

## History
- 2026-11-09T21:40:12Z · created · cli
- 2026-11-10T08:00:00Z · moved inbox → verify · ui
```

`created`, `updated` and `## History` are owned by the tool (the API ignores client values). History logs creation, moves, flags, type, title, label, priority, taskId, archive/unarchive and verify-note changes, with the source (`ui`, `cli`, or `mcp:<client>`). Description and checklist edits only bump `updated`. History is capped at 200 lines. Cards without these fields get created/updated from file times on read and are written on their next real change.

Test: `bun test`.
