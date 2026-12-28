const COLUMNS = ["plan", "todo", "in-progress", "verify", "done"];

export function groupCards(cards) {
  const grouped = COLUMNS.map((column) => ({ column, cards: [] }));
  const lanes = new Map([
    ["inbox", "plan"],
    ["planned", "plan"],
    ["plan", "plan"],
    ["todo", "todo"],
    ["in-progress", "in-progress"],
    ["verify", "verify"],
    ["done", "done"],
  ]);
  for (const card of cards) {
    const column = lanes.get(card.column);
    if (!column || card.archived || card.coveredBy) continue;
    grouped.find((group) => group.column === column).cards.push(card);
  }
  for (const group of grouped) group.cards.sort((a, b) => a.order - b.order || a.id - b.id);
  return grouped;
}

export function validateBoardUrl(value) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) return null;
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i.exec(value);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) return null;
  const host = match[1].toLowerCase();
  return `http://${host}${port && port !== 80 ? `:${port}` : ""}`;
}

export function acceptsBoardResponse(response, baseUrl) {
  const origin = validateBoardUrl(baseUrl);
  if (!origin || !response || response.status !== 200) return false;
  if (typeof response.url !== "string") return false;
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?(?:[/?#][^\s]*)?$/i.exec(response.url);
  if (!match) return false;
  const port = match[2] ? Number(match[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) return false;
  const host = match[1].toLowerCase();
  const responseOrigin = `http://${host}${port && port !== 80 ? `:${port}` : ""}`;
  return responseOrigin === origin;
}

export function shouldFocusBoard(command) {
  return command === "focus";
}
