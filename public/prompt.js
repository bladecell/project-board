// Shared by the page and the CLI. Only id and title go in: card text is untrusted, the agent reads it through the tool.
const maxTitle = 120;

export const promptTitle = (t) => {
  const s = String(t ?? "").replace(/\p{Cc}+/gu, " ").replace(/[\u2028\u2029]+/g, " ").replace(/["`\\]+/g, "'").replace(/\s+/g, " ").trim();
  return s.length > maxTitle ? `${s.slice(0, maxTitle - 1).trimEnd()}…` : s;
};

const approved = new Set(["todo", "in-progress"]);

export const buildPrompt = (card) => {
  const id = Number(card.id);
  const title = promptTitle(card.title);
  if (approved.has(card.column) || card.column === undefined) {
    return `Work on board card #${id}: "${title}". Read it with the board_show MCP tool (or run \`board show ${id}\`), claim it (claim_card / \`board start ${id}\`, which moves it to in-progress), follow the Board workflow in CLAUDE.md or AGENTS.md, and when finished move it to verify with notes on what you ran and the result. If there is anything I should check by hand, put it in How to verify as \`- [ ]\` lines, one per check (move_to_verify howToVerify, set_how_to_verify, or \`board move ${id} verify --steps\`), not in the verify notes; the notes are for what you ran and the result. Do not move it to done.`;
  }
  if (card.column === "verify") {
    return `Verify board card #${id}: "${title}". Read it with the board_show MCP tool (or run \`board show ${id}\`) and run the checks you can. Reuse earlier evidence only if it applies to the current build. Report what passed, failed, or is blocked, plus exact remaining human actions. Distinguish checks you ran from evidence you reused. Tick each How to verify step whose whole check you ran and saw pass on the current build (tick_how_to_verify, or \`board tick ${id} <step number>\`); leave a step unticked if any part is unrun, blocked, reused from an older build, or needs me; a step naming the device, a car, a phone or a real browser is not met by emulation or a local render. Add one result note with add_note when MCP is available, saying what each tick rests on; otherwise report the result in chat. Do not claim the card, move it, edit step text, or change code.`;
  }
  return `Look at board card #${id}: "${title}". It is not approved yet. Read it with the board_show MCP tool (or run \`board show ${id}\`) and investigate: report what it involves, open questions, risks and a proposed plan. Do not claim it, do not change any files, and do not move it.`;
};
