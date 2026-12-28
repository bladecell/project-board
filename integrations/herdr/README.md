# Herdr Project Board

This is a read-only standalone Herdr tab for a running Project Board server. It
does not start a server, run a shell command, or change cards.

## Open

Start Project Board separately, then open a standalone tab with its explicit
loopback URL:

```sh
herdr-app do tab.new --name "Project Board" --mod integrations/herdr --props '{"url":"http://127.0.0.1:4747"}'
```

Use the port printed by `board`. The URL must be plain HTTP on `127.0.0.1`,
`localhost`, or `[::1]`, with no path, query, credentials, or fragment. The
final API response is accepted only when its URL has the same origin as the
configured board URL. Herdr 0.1.21's fetch declarations expose no redirect
option; this integration has not established whether its native fetch follows
cross-origin redirects before returning. Do not treat the post-response origin
check as protection against such a request.

## Native smoke check

1. Run `herdr-app check integrations/herdr` from the repository root.
2. Start a Project Board server separately, then use the command above.
3. Confirm Plan combines legacy inbox and planned cards; archived and merged
   cards do not appear. Confirm the other four columns, priority, type, task ID,
   label, blocked/Needs you flags, and detail fields.
4. Click a card and Close, select cards with Up/Down (or j/k), dismiss details
   with Escape, refresh with the button and Ctrl/Cmd+R, and verify Herdr's
   `focus` command returns keyboard control to the board.
5. On a narrow tab, horizontally scroll the board row to reach each column and
   the optional detail panel.
6. Try an unused loopback port to confirm the visible load error. Restart the
   server and refresh to recover. Try a non-loopback or non-HTTP URL in props
   and confirm the URL is refused.
