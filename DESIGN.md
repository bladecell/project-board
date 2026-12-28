# Design

The board is a flat workspace: a page background surrounds solid sheets, columns, cards and a separate details panel. There is no wallpaper, glass, blur or general-purpose shadow. The only shadowed surfaces are the anchored move, priority and property popovers.

## Tokens and type

The implementation is in `public/index.html`. Light is the default token set; dark follows `prefers-color-scheme`, unless the sidebar theme toggle stores an override in localStorage. Both themes define the same semantic roles: `--bg` page, `--sheet` and `--sheet-line` workspace, `--lane` column, `--card`, `--panel`, `--line`, `--soft`, `--text`, `--text-2`, `--muted`, `--accent` and `--accent-text`, plus state, type and progress colors. Keep values in sync with the CSS rather than duplicating an independent palette here. Typography uses system sans and monospace stacks; no downloaded font is required.

Measured contrast on a scratch board in Firefox: 18 text, chip and focus pairings per theme. The lowest tested text ratios were 5.17:1 light and 6.79:1 dark. Chips measured at least 7.39:1 light and 7.59:1 dark; focus rings measured at least 3.96:1 light and 5.66:1 dark. The focus ring is 3px. Under `hover: none`, compact actions and priority controls expand to 44px. Reduced motion disables transitions and animation.

## Layout and components

The 248px sidebar holds search, views, type and label filters, and theme and notification controls. Label rows pair done/total counts with green Done and amber Verify progress. The board sheet scrolls horizontally; each of its five columns has a status dot and count, and its own scrolling list. An open card adds a 384px non-modal panel beside the board. The layout uses 8px gaps and 12px sheet radii. At 860px and below, the sidebar, board and panel stack.

Card faces show priority, `#id · taskId` and either age or an agent indicator above the title. Type, label and flags use compact chips. Copy and Move replace the age or agent indicator on hover or keyboard focus; on touch they stay available. The open card gets an accent ring so it remains easy to find next to the panel.

The panel's Details tab has Status, Type, Priority and Label pickers, a task ID input, flags, links and rendered Markdown. Each Markdown field has its own Save and Cancel. The Lists → subtasks action appears while the description is being edited. Live updates refresh the panel without replacing focused inputs or active drafts. History and linked commits live in the History tab. The URL hash restores the panel after reload. Questions still open in a separate dialog.

Search opens with Ctrl+F or Ctrl+K (⌘ on Mac), supports arrow-key selection, and returns matching cards plus commands. Results match title, task id, label and card id; archived cards are excluded. Ctrl+F again while open is left to browser find. Board file changes and API updates are broadcast over server-sent events, so the UI refreshes without polling.

## Interaction caveats

Move, priority and property popovers are compact, labelled, keyboard-operable controls. Card titles are real buttons, but pointer events pass through to the draggable card: a button directly receiving the pointer press breaks native drag behavior in Firefox. Touch users move cards with the panel's Status picker. Keep keyboard focus visible, and do not rely on hover to expose the only way to activate a control.
