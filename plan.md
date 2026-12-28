# Plan: restyle, labels, priority, archive

Implements the restyle mockup in `docs/restyle-mockup.dc.html` (live view: https://claude.ai/artifact/9pbkD8Q6LJp9kvahJ3KFFA).
The mockup is a design-canvas component, not a page you can open on its own. Read it for the layout, the colour tokens (the `.root` / `.root.dark` blocks in its `<style>`), the spacing and the copy. Rebuild it in the app's existing vanilla JS; do not copy its `{{ }}` template syntax or `DCLogic` class.

Ground rules: Bun only, no dependencies, no build step, 2-space indent. Run `bun test` after every phase; it must stay green. Keep system fonts (the mockup loads Inter only for the preview; the app must work offline). Do not touch unrelated code.

## Decisions (already made)

- **Topic becomes Label.** One label per card, as topic works today. Files write `label:`; reading falls back to the old `phase:` key. `topic` and `phase` stay accepted as aliases in the CLI, MCP and API.
- **Lane is removed.** No UI, not required by CLI or MCP. `--lane` / `lane` are still accepted and ignored so old agent setups don't fail. An existing `lane:` line is dropped the next time that card is written.
- **Task id stays.** Commits link to cards through it. It moves to the card's id row (`#15 · J1979.4`) and is edited in the panel.
- **Priority is new.** `none | low | medium | high | urgent`, stored as `priority:` only when not `none`.
- **Archive replaces delete.** No way to delete a card from the UI or API any more.
- **Search opens with Ctrl+F or Ctrl+K** (⌘ on Mac). Ctrl+F while the search is already open falls through to the browser's find.
- **Dark mode** follows the system by default; a sidebar toggle overrides it, saved in localStorage.
- **Card details become a side panel**, its own column beside the board (not inside the board container, not a modal).

Defaults chosen in this plan (change them here before starting if you disagree):
- `next_card` takes the highest priority first, then manual order.
- Agents can set priority only when creating a card (`add_card`), the same rule as type and label today. Agents cannot archive.
- Archived cards keep their column. Moving, claiming or merging an archived card is refused until it is unarchived.

---

## Phase 1: data model (`lib.ts`)

- [x] Rename `Card.phase` to `Card.label` everywhere (lib, server, cli, mcp, UI, tests).
  - `parseCard`: `label: meta.label ?? meta.phase ?? ""`.
  - `serializeCard`: write `label:`, never `phase:`.
  - `applyPatch`: accept `label`; map `phase` and `topic` to `label` when `label` is absent.
  - Rename `statusTopic` / `topicHint` to `statusLabel` / `labelHint`; hint text says "label".
  - History line: `label J1979 → OTA` (old `topic …` lines stay as written).
- [x] Remove `lane` from `Card`, `parseCard`, `serializeCard`, `applyPatch`, `material`, `diffEvents` and `createCard` defaults.
- [x] Add priority:
  - `export const priorities = ["none", "low", "medium", "high", "urgent"] as const;` and `Card.priority`.
  - `parseCard`: invalid or missing → `"none"`. `serializeCard`: `priority: high` only when not `none`.
  - `applyPatch`: validate against `priorities`, else throw `invalid priority`.
  - Add to `material`; history line `priority medium → urgent`.
- [x] Add archive:
  - `Card.archived: boolean`, frontmatter `archived: true` only when true.
  - `archiveCard(dir, id, ctx)` and `unarchiveCard(dir, id, ctx)`: history `archived` / `unarchived`; archiving clears `agent` / `agentAt`.
  - Delete `deleteCard`.
  - `moveCard`, `claimCard`, `startAgent`, `mergeCards` (either side), `linkCards`: refuse with `card N is archived; unarchive it first`.
  - `similarCards` and the next-card picker skip archived cards.
- [x] Next card: order todo cards by priority (urgent first), then `order`.
- [x] Workflow block (`lib.ts` ~line 728): "Always set `type`, `label` and task id"; drop the lane sentence; "topic" → "label" throughout; mention `--priority` as optional.
- [x] Tests in `lib.test.ts`:
  - parse/serialize round trip for `label`, `priority` and `archived`;
  - an old file with `phase:` and `lane:` reads its label, and on rewrite writes `label:` and no `lane:`;
  - invalid priority is refused;
  - history lines for label, priority, archive and unarchive;
  - archived cards are refused by move, claim and merge;
  - next card is picked by priority.

## Phase 2: server (`server.ts`)

- [x] `PUT /api/cards/:id` accepts `label`, `priority` (and `phase` / `topic` aliases). Partial bodies already work; the panel sends one field at a time.
- [x] Remove the `DELETE /api/cards/:id` route.
- [x] Add `POST /api/cards/:id/archive` and `POST /api/cards/:id/unarchive`.
- [x] `publicCard` includes `label`, `priority` and `archived`. The list endpoint returns archived cards too; the UI filters them.
- [x] Tests in `server.test.ts`: archive/unarchive round trip, DELETE now returns 404/405, priority PUT, `phase` alias.

## Phase 3: CLI (`cli.ts`)

- [x] `board add`: `--label` (with `--topic` and `--phase` as aliases) and `--priority`.
  - Required flags are now `--type`, `--task` and `--label`; the error message lists exactly those.
  - `--lane` is accepted and ignored.
- [x] New commands:
  - `board priority <id> <none|low|medium|high|urgent>`
  - `board archive <id>`
  - `board unarchive <id>`
- [x] `board list` hides archived cards; `board list --archived` shows only them.
- [x] `board show` prints label, priority and an "archived" line when set.
- [x] Help text at the top of `cli.ts` updated.
- [x] Tests in `cli.test.ts` for the new flags and commands.

## Phase 4: MCP (`mcp.ts`)

- [x] `add_card`:
  - `label` replaces `topic` (`topic` and `phase` still accepted).
  - New optional `priority` (enum).
  - `lane` is accepted and ignored, and removed from `required` and from the "is required" refusal (now: type, taskId, label).
- [x] `board_list` / `board_show` output: label and priority; archived cards are left out of `board_list`.
- [x] `next_card` uses the priority order from phase 1; `claim_card` refuses archived cards.
- [x] Server `instructions` string (~line 207): "always set type, label and taskId", no lane, "label = the feature or area, never a status".
- [x] Tests in `mcp.test.ts`.

## Phase 5: UI (`public/index.html`)

Match the mockup. Keep every existing behaviour that is not listed as removed.

### 5.1 Tokens and theme
- [x] Replace the `:root` token block with the mockup's tokens: light set on `:root`, dark set under `@media (prefers-color-scheme: dark) { :root:not([data-theme=light]) {…} }` and again under `:root[data-theme=dark]`.
- [x] Remove the contour wallpaper (`body::before`, `--wall`, `public/contour-*.svg`), the column glass tints and the `--blur` / reduced-transparency branch that only existed for glass. The new look is flat: the page background, rounded sheets on it, no blur.
- [x] Theme toggle in the sidebar footer: cycles to the opposite of the current effective theme, stored as `board.theme` in localStorage, applied as `data-theme` on `<html>` before first paint.

### 5.2 Layout
- [x] Body is three columns on the page background (`--bg`):
  - sidebar, 248px;
  - board sheet: rounded 12px, `--sheet` fill, `--sheet-line` border, fills the rest;
  - card panel: 384px, its own rounded sheet with `--panel` fill, shown only while a card is open.
- [x] 8px gaps all around. The board scrolls sideways inside its sheet when the panel takes space.
- [x] Columns: `flex: 1 0 208px; max-width: 320px`, `--lane` fill, radius 10, header with a status dot, name and count. Dots: Plan `#64748b`, Todo `#d97706`, In progress `#7c3aed`, Verify `#e11d48`, Done `#16a34a`.
- [x] Narrow screens (≤860px): sidebar, board and panel stack; the panel scrolls into view when opened.
- [x] Remove: the header bar with search/type/Needs you, and the topic strip (`#topics`).

### 5.3 Sidebar
- [x] Project name and summary (`N open · N need you`).
- [x] Search button with a `Ctrl F` hint; it opens the search (5.6).
- [x] Views:
  - All cards, Needs you, Agents working, Archived, each with a count.
  - Views are exclusive; Needs you, Agents working and Archived toggle off when clicked again.
- [x] Type filter: Bugs, Features, Tasks, Decisions, each with a swatch and an open count. Click toggles.
- [x] Labels: one row per label (the order today's topic strip uses: recent activity first, finished last), plus "No label".
  - Each row shows a dot, the name, `done/total` and a 3px bar (done in `--done-bar`, verify in `--verify-bar`). Finished labels show regular weight.
  - Click filters the board; click again clears the filter.
  - Label dot colour: a stable colour picked from a fixed set of 8 by hashing the name. Users don't choose colours yet.
- [x] Footer: Dark mode toggle, Notify me (the existing `#notify` behaviour), version.
- [x] Active filters show as one removable chip next to the board title ("J1979 · Bugs ✕").

### 5.4 Cards
- [x] Id row:
  - a priority button (28px; 44px under `hover: none`), then `#id · taskId`;
  - at the right end, the age, or the live agent name with a dot while an agent holds the card;
  - the existing copy and move buttons swap in on hover/focus, as `.meta-end` does now.
- [x] Priority icon:
  - three bars; levels low, medium and high fill 1, 2 or 3 bars in `--bar-on`, the rest `--bar-off`;
  - urgent is a 16px red (`#dc2626`) square with a white `!`;
  - on Done cards everything uses `--bar-done` / `#64748b`.
- [x] The priority button opens a popover (native Popover API, like `#movePop`) listing the 5 levels, with the current one marked "Current". A pick PUTs `{priority}`.
- [x] Title is the existing `button.card-open` (keep the drag and Firefox notes in DESIGN.md).
- [x] Chips: type pill, label chip (dot and name; hidden while that label is the filter), Needs you, Blocked, Merge proposed, covers N, `done/total`, N commits.
- [x] The open card gets a 1px accent ring.
- [x] Remove the lane chip.
- [x] Sort control per column gains a "Priority" option (Manual / Priority / Newest / Oldest).

### 5.5 Card panel (replaces the `#dlg` modal)
- [x] A non-modal `<aside>`, opened by clicking a card. Opening another card swaps the content; Esc or ✕ closes it; the open card id is kept in the URL hash (`#card-24`) so reloads reopen it.
- [x] Header:
  - `project-board › #24 · OTA.2` in muted 12px, with a close button;
  - the title as a borderless textarea (19px bold) that saves on blur or Enter and reverts on Esc;
  - the Details and History tabs.
- [x] Details tab, in order:
  1. Agent row (when an agent is live), Archived note (when archived).
  2. Property rows: icon, name, and a value pill that opens a picker popover. Status, Type, Priority, Label.
     - Each pick saves immediately with a one-field PUT.
     - The Label picker lists existing labels, "No label", and a text field to type a new one (`statusLabel` refusal shown inline).
     - Status from the panel uses the move API (keeps order rules), as the move popover does.
  3. Task id: pill-shaped input, saves on blur or Enter.
  4. Flags: Needs you and Blocked as toggle pills, saved immediately.
  5. Decision options box (type decision): unchanged behaviour, restyled.
  6. Linked cards (`#linksBox`), unchanged actions.
  7. Description, Verify notes and How to verify: rendered markdown with Edit.
     - Edit switches to the textarea with Save and Cancel per field (replaces the single "Save card").
     - Ticking a checkbox still saves at once. Image paste and "Lists → subtasks" keep working.
     - How to verify sits on the `--steps-bg` box with its `x of y` count.
- [x] History tab: the history list (`when · text · source`), then Commits.
- [x] Footer: Copy prompt (left), Archive / Unarchive (right). No Delete.
- [x] Live updates (SSE) refresh the panel unless a field is being edited. Never overwrite a focused input or an open textarea, the same guard `askDirty` gives the question dialog.
- [x] The question dialog (`#askDlg`) stays a dialog; restyle it to the new tokens. "Edit card" in it opens the panel.

### 5.6 Search (Ctrl+F / Ctrl+K)
- [x] A modal `<dialog>` near the top of the page, 600px wide, input autofocused.
- [x] Keys:
  - a document `keydown` with Ctrl/⌘ + K, or Ctrl/⌘ + F while the dialog is closed, opens it (`preventDefault`);
  - Ctrl+F while it is open is not intercepted;
  - Esc closes; ↑ ↓ move the highlight; Enter runs it.
- [x] Results, cards first:
  - Cards match title, task id, label or `#id` (keep the existing "merged into" rule from `hasId`), excluding archived, up to 7. With an empty query, list the cards that need you.
  - Commands: "Filter board by "…"" (applies today's text filter and shows it as a chip), Add card, Needs you, Agents working, Archived, Filter by label X, Switch to dark/light mode.
- [x] Footer hint: `↑ ↓ to move · Enter to open · Esc to close · Ctrl F again for the browser's find`.
- [x] No match: `Nothing matches "q". Archived cards are not searched.`

### 5.7 Archived view
- [x] Shows archived cards in their columns with a note above the board: "Archived cards are off the board and out of search. Their files and history stay; open one to put it back."
- [x] No drag, no move or priority popovers there; the panel offers Unarchive.

### 5.8 Accessibility (check before finishing)
- [x] Every control is a real `<button>`, `<input>` or `<select>`. Pills and tabs use `aria-pressed` / `aria-expanded`, and popovers are labelled.
- [x] Text contrast is at least 4.5:1 in both themes, chips at least 7:1 as today. Focus ring 3px. Touch targets 44px under `hover: none`.
- [x] `prefers-reduced-motion` keeps transitions off.

## Phase 6: docs

- [x] `README.md`:
  - "topic" → "label" (aliases noted); remove lane;
  - add priority, archive and the new CLI commands;
  - Ctrl+F / Ctrl+K search, dark mode, card panel.
- [x] `DESIGN.md`: rewrite to the new system: flat sheets on a page background, tokens for both themes, the sidebar, cards, the panel and its property rows, the search dialog, popovers (the only shadowed surfaces), scale and contrast notes. Drop the glass and wallpaper sections.
- [x] Bump the version only as part of the user's release step, not in this work.

## Done when

- `bun test` passes.
- On a scratch board (`board init` in a temp dir, add cards with each type, label and priority):
  - the three-column layout matches the mockup in light and dark;
  - the priority popover changes a card and the history shows it;
  - the label filter and the search (both shortcuts) work;
  - archiving hides the card and Unarchive brings it back;
  - an old card file with `phase:` and `lane:` shows its label and loses `lane:` after an edit;
  - at 390px wide nothing overflows sideways except the board columns.
