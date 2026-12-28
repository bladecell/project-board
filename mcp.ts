import { randomBytes } from "node:crypto";
import {
  appendNotes, boardDir, priorities, statusLabel, labelHint, cleanOptions, cleanQuestions, optLabel, claimCard, setSteps, setTicks, mergeCards, proposeMerge, linkCards, mergeCheck, nextCard, sameApproval, approved, relationText, similarCards, createCard, hasBoard, isAgentLive, loadCards, moveCard, sortCards, startAgent, stopAgent, touchAgents, types, updateCard,
  type Card, type Ctx,
} from "./lib";

export const supportedVersions = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
export const latestVersion = supportedVersions[supportedVersions.length - 1];
export const maxLine = 1024 * 1024;
const caps = { title: 200, description: 10000, notes: 2000, text: 1000, steps: 5000 };

type Json = Record<string, unknown>;
type Reply = { content: { type: "text"; text: string }[]; structuredContent?: Json; isError?: boolean };
class ToolError extends Error {}
const refuse = (m: string): never => { throw new ToolError(m); };

const line = (c: Card) =>
  [String(c.id).padStart(4, "0"), c.column, c.type, c.taskId || "-", c.label || "-", c.priority, c.title,
    c.agent ? `[agent:${c.agent} ${isAgentLive(c) ? "live" : "idle"}]` : ""].filter(Boolean).join("  ");
const brief = (c: Card): Json => ({ id: c.id, column: c.column, type: c.type, taskId: c.taskId, label: c.label, priority: c.priority, archived: c.archived, title: c.title, agent: c.agent, agentLive: isAgentLive(c), ...((c.options.length || c.questions.length) && { answered: !!c.answer }) });

const obj = (props: Json, required: string[] = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const idProp = { type: "integer", minimum: 1, description: "Card id" };
const addCardSchema = {
  ...obj({
    title: { type: "string", maxLength: caps.title },
    description: { type: "string", maxLength: caps.description },
    type: { type: "string", enum: [...types] },
    taskId: { type: "string", maxLength: 60, description: "Plan step id, e.g. P2.3. Always set." },
    label: { type: "string", maxLength: 60, description: "Feature or area the card belongs to, never a status. Always set; \"\" for one-off items." },
    topic: { type: "string", maxLength: 60, description: "Legacy alias for label." },
    phase: { type: "string", maxLength: 60, description: "Legacy alias for label." },
    priority: { type: "string", enum: [...priorities], description: "Optional priority; defaults to none." },
    lane: { type: "string", maxLength: 60, description: "Legacy field, accepted and ignored." },
    needsYou: { type: "boolean" },
    options: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 12, description: "Choices for the user. Makes the card a decision." },
    recommended: { type: "string", maxLength: 300, description: "Label of the option you recommend. Must match an option label." },
    multi: { type: "boolean", description: "Let the user pick several options (checkboxes) instead of one (radio)." },
    questions: { type: "array", maxItems: 10, description: "Several decisions in one card, shown as tabs and answered together: [{tab, text, options, multi, recommended}]. When one task raises several decisions, put them all here in a single card instead of creating one card per decision. Use instead of options.", items: { type: "object", properties: { tab: { type: "string", maxLength: 40, description: "Short tab name, 1 to 3 words, e.g. \"Database\"." }, text: { type: "string", maxLength: 300 }, options: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 12 }, multi: { type: "boolean" }, recommended: { type: "string", maxLength: 300 } }, required: ["text"] } },
  }, ["title", "type", "taskId"]),
  anyOf: [{ required: ["label"] }, { required: ["topic"] }, { required: ["phase"] }],
};
const tools = [
  { name: "board_list", description: "List cards, one per line. Done is hidden unless column is done.", inputSchema: obj({ column: { type: "string", description: "inbox, planned, todo, in-progress, verify or done" } }) },
  { name: "board_show", description: "Show one card in full: fields, description, verify notes, how to verify, history, linked commits.", inputSchema: obj({ id: idProp }, ["id"]) },
  { name: "next_card", description: "Top card in todo that no live agent holds.", inputSchema: obj({}) },
  { name: "claim_card", description: "Take a card from todo, in-progress or verify (rework): moves it to in-progress and marks this agent as working on it.", inputSchema: obj({ id: idProp }, ["id"]) },
  { name: "move_to_verify", description: "Move an in-progress card to verify. Verify notes (what ran and the result) are required. Optional howToVerify: manual checks for the user as `- [ ]` lines, one per check (appended, never replaces). Clears the agent marker.", inputSchema: obj({ id: idProp, notes: { type: "string", maxLength: caps.notes }, howToVerify: { type: "string", maxLength: caps.steps } }, ["id", "notes"]) },
  { name: "tick_how_to_verify", description: "Tick How to verify steps on an in-progress or verify card after you ran the whole check and saw it pass on the current build. Pick steps by number (1-based, in order of the tick boxes in How to verify, as board_show shows them) or by exact step text. Never edits step text, never unticks, never moves the card. Leave a step unticked if any part is unrun, blocked or needs the user; say in add_note what each tick rests on.", inputSchema: obj({ id: idProp, steps: { type: "array", minItems: 1, maxItems: 100, items: { type: ["integer", "string"] } } }, ["id", "steps"]) },
  { name: "set_how_to_verify", description: "Append manual checks to How to verify as `- [ ]` lines, one per check. Only for in-progress or verify cards. Existing text is kept; steps already present are skipped.", inputSchema: obj({ id: idProp, steps: { type: "string", maxLength: caps.steps } }, ["id", "steps"]) },
  { name: "add_card", description: "Create a card in inbox for the user to triage. To ask the user a question, pass options (2 to 12 short choices; write \"Label :: one-line reason\" to explain a choice) and recommended (the label of the option you suggest) and optionally multi: true for a pick-several question. The card becomes a decision the user answers in the board (type decision without options or questions is refused); it moves to done on answer. Read the result with board_show (the Answer section).", inputSchema: addCardSchema },
  { name: "merge_cards", description: "Fold cards into one when one piece of work does them all: before work (two cards are the same change) or during it (the fix for `into` also solves another card). Each card in ids becomes covered by `into`: it leaves the board, its How to verify steps are copied to `into` tagged (#id), and it goes to done when `into` does. Approval is kept: a card in the same approval state as `into` (both in plan, or both approved: todo, in-progress, verify) is merged now; otherwise it becomes a merge proposal the user accepts or rejects in the board. Always give the reason.", inputSchema: obj({ into: idProp, ids: { type: "array", minItems: 1, maxItems: 20, items: { type: "integer", minimum: 1 } }, reason: { type: "string", maxLength: 300, description: "Why one piece of work covers these cards." } }, ["into", "ids", "reason"]) },
  { name: "link_cards", description: "Mark cards as related (two-way, informational: same area, one informs the other). Use merge_cards instead when one piece of work completes both.", inputSchema: obj({ id: idProp, related: { type: "array", minItems: 1, maxItems: 20, items: { type: "integer", minimum: 1 } } }, ["id", "related"]) },
  { name: "add_note", description: "Append a line to a card's verify notes.", inputSchema: obj({ id: idProp, text: { type: "string", maxLength: caps.text } }, ["id", "text"]) },
  { name: "release_card", description: "Clear the agent marker and leave the card in its column.", inputSchema: obj({ id: idProp }, ["id"]) },
];

const text = (s: string, structuredContent?: Json): Reply => ({ content: [{ type: "text", text: s }], ...(structuredContent && { structuredContent }) });

const argId = (a: Json) => {
  const v = typeof a.id === "string" && /^\d{1,9}$/.test(a.id) ? Number(a.id) : a.id;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : refuse("id must be a positive integer");
};
const argIds = (v: unknown, name: string) =>
  Array.isArray(v) && v.length && v.length <= 20 && v.every((x) => Number.isSafeInteger(x) && (x as number) > 0) ? [...new Set(v as number[])] : refuse(`${name} must be a list of 1 to 20 card ids`);
const argStr = (a: Json, k: keyof typeof caps | string, max: number, required = true) => {
  const v = a[k];
  if (v === undefined || v === null) return required ? refuse(`${k} is required`) : "";
  if (typeof v !== "string") return refuse(`${k} must be a string`);
  const s = v.trim();
  if (required && !s) refuse(`${k} must not be empty`);
  return s.length > max ? refuse(`${k} is longer than ${max} characters`) : s;
};

export function createMcp(root: string, suffix = () => randomBytes(2).toString("hex")) {
  const rand = suffix();
  let client = "agent";
  let label = `agent-${rand}`;
  const dir = boardDir(root);
  const ctx = (): Ctx => ({ by: `mcp:${client}` });

  const find = (id: number) => loadCards(dir).find((c) => c.id === id) ?? refuse(`no card ${id}`);
  const heldByOther = (c: Card) => c.agent && c.agent !== label && isAgentLive(c);
  const guardOther = (c: Card) => { if (heldByOther(c)) refuse(`card ${c.id} is held by another live agent (${c.agent})`); };

  const run: Record<string, (a: Json) => Reply> = {
    board_list(a) {
      const col = argStr(a, "column", 20, false);
      const cards = sortCards(loadCards(dir)).filter((c) => !c.coveredBy && !c.archived && (col ? c.column === col : c.column !== "done"));
      if (col && !["inbox", "planned", "todo", "in-progress", "verify", "done"].includes(col)) refuse(`unknown column "${col}"`);
      return text(cards.length ? cards.map(line).join("\n") : "(no cards)", { cards: cards.map(brief) });
    },
    board_show(a) {
      const c = find(argId(a));
      const { file, ...rest } = c;
      return text(`${line(c)}\n\n${c.description}${c.questions.length ? `\n\nQuestions:\n${c.questions.map((q, i) => `${i + 1}. ${q.tab ? `[${q.tab}] ` : ""}${q.text}${q.options.length ? ` (${q.multi ? "pick several" : "pick one"})` : ""}${q.options.map((o) => `\n   - ${o}${optLabel(o) === q.recommended ? " (recommended)" : ""}`).join("")}`).join("\n")}` : ""}${c.options.length ? `\n\nOptions (${c.multi ? "pick several" : "pick one"}):\n${c.options.map((o) => `- ${o}${optLabel(o) === c.recommended ? " (recommended)" : ""}`).join("\n")}` : ""}${c.answer ? `\n\nAnswer:\n${c.answer}` : ""}${(() => { const r = relationText(loadCards(dir), c); return r ? `\n\nLinks:\n${r}` : ""; })()}\n\nVerify notes:\n${c.verifyNotes || "(none)"}\n\nHow to verify:\n${c.howToVerify || "(none)"}\n\nHistory:\n${c.history.map((h) => `${h.at} ${h.text} (${h.by})`).join("\n") || "(none)"}`, rest as unknown as Json);
    },
    next_card() {
      const c = nextCard(loadCards(dir), (x) => !heldByOther(x));
      return c ? text(line(c), brief(c)) : text("no cards in todo");
    },
    claim_card(a) {
      const c = find(argId(a));
      if (c.archived) refuse(`card ${c.id} is archived; unarchive it first`);
      if (c.coveredBy) refuse(`card ${c.id} is covered by #${c.coveredBy}; work on #${c.coveredBy} instead`);
      guardOther(c);
      const out = claimCard(dir, c.id, label, ctx(), true);
      return text(`claimed ${line(out)}`, brief(out));
    },
    move_to_verify(a) {
      const id = argId(a);
      const notes = argStr(a, "notes", caps.notes);
      const steps = argStr(a, "howToVerify", caps.steps, false);
      const c = find(id);
      if (c.column !== "in-progress") refuse(`card ${id} is in ${c.column}; only in-progress cards can move to verify`);
      guardOther(c);
      moveCard(dir, id, "verify", null, notes, ctx(), steps || undefined);
      const out = stopAgent(dir, id, ctx());
      return text(`moved to verify: ${line(out)}`, brief(out));
    },
    set_how_to_verify(a) {
      const id = argId(a);
      const steps = argStr(a, "steps", caps.steps);
      const c = find(id);
      if (c.column !== "in-progress" && c.column !== "verify") refuse(`card ${id} is in ${c.column}; steps can only be added to in-progress or verify cards`);
      guardOther(c);
      const out = setSteps(dir, id, steps, ctx());
      return text(out === c ? `no new steps for ${line(out)}` : `steps added to ${line(out)}`, brief(out));
    },
    tick_how_to_verify(a) {
      const id = argId(a);
      const c = find(id);
      if (c.column !== "in-progress" && c.column !== "verify") refuse(`card ${id} is in ${c.column}; steps can only be ticked on in-progress or verify cards`);
      guardOther(c);
      if (!Array.isArray(a.steps) || !a.steps.length || a.steps.length > 100 || !a.steps.every((s) => Number.isInteger(s) || (typeof s === "string" && s.trim() && s.length <= 1000))) refuse("steps must be a non-empty list of step numbers or exact step texts");
      try {
        const out = setTicks(dir, id, a.steps as (number | string)[], ctx());
        return text(out.howToVerify === c.howToVerify ? `already ticked: ${line(out)}` : `ticked on ${line(out)}`, brief(out));
      } catch (e) { return refuse((e as Error).message); }
    },
    merge_cards(a) {
      const into = argId({ id: a.into });
      const ids = argIds(a.ids, "ids");
      const reason = argStr(a, "reason", 300);
      const all = loadCards(dir);
      try { mergeCheck(all, into, ids); } catch (e) { refuse((e as Error).message); }
      const target = find(into);
      guardOther(target);
      const now = ids.map((id) => all.find((c) => c.id === id)!);
      for (const s of now) guardOther(s);
      const merge = now.filter((s) => sameApproval(s, target)).map((s) => s.id);
      const propose = now.filter((s) => !sameApproval(s, target)).map((s) => s.id);
      if (merge.length) mergeCards(dir, into, merge, reason, ctx());
      if (propose.length) proposeMerge(dir, into, propose, reason, ctx());
      const out = find(into);
      const said = [merge.length && `merged ${merge.map((n) => `#${n}`).join(", ")} into #${into}`, propose.length && `proposed ${propose.map((n) => `#${n}`).join(", ")} for the user to accept (approval differs: merging would ${approved(target) ? "start unapproved work" : "send approved work back to plan"})`].filter(Boolean).join("; ");
      return text(`${said}. ${line(out)}`, { ...brief(out), merged: merge, proposed: propose });
    },
    link_cards(a) {
      const id = argId(a);
      const ids = argIds(a.related, "related");
      try {
        const out = linkCards(dir, id, ids, ctx());
        return text(`related: ${line(out)} <-> ${out.related.map((n) => `#${n}`).join(", ")}`, { ...brief(out), related: out.related });
      } catch (e) { return refuse((e as Error).message); }
    },
    add_card(a) {
      const title = argStr(a, "title", caps.title);
      const description = argStr(a, "description", caps.description, false);
      if (a.lane !== undefined) argStr(a, "lane", 60, false); // accepted for older clients; lane is no longer stored
      if (a.type === undefined) refuse("type is required: set type, taskId and label on every card");
      if (a.taskId === undefined) refuse("taskId is required: set type, taskId and label on every card");
      if (a.label === undefined && a.topic === undefined && a.phase === undefined) refuse("label is required: set type, taskId and label on every card");
      const labelKey = a.label !== undefined ? "label" : a.topic !== undefined ? "topic" : "phase";
      if (typeof a[labelKey] !== "string") refuse(`${labelKey} must be a string`);
      const label = argStr(a, labelKey, 60, false);
      if (statusLabel(label)) refuse(labelHint);
      if (a.priority !== undefined && !priorities.includes(a.priority as typeof priorities[number])) refuse(`priority must be one of ${priorities.join(", ")}`);
      const options = a.options === undefined ? [] : (() => { try { return cleanOptions(a.options); } catch (e) { return refuse((e as Error).message); } })();
      if (a.multi !== undefined && typeof a.multi !== "boolean") refuse("multi must be a boolean");
      if (a.multi === true && options.length < 2) refuse("multi needs at least 2 options");
      if (options.length === 1) refuse("a question needs at least 2 options");
      const recommended = argStr(a, "recommended", 300, false);
      if (recommended && !options.some((o) => optLabel(o) === recommended)) refuse("recommended must match the label of one option");
      const questions = a.questions === undefined ? [] : (() => { try { return cleanQuestions(a.questions); } catch (e) { return refuse((e as Error).message); } })();
      if (questions.length && options.length) refuse("pass either options or questions, not both");
      const type = a.type === undefined ? (options.length || questions.length ? "decision" : "task") : a.type;
      if (!(types as readonly unknown[]).includes(type)) refuse(`type must be one of ${types.join(", ")}`);
      if (type === "decision" && !options.length && !questions.length) refuse('a decision needs options (2 to 12 choices, "Label :: one-line reason") or questions ([{text, options, multi, recommended}]) so the user gets a form; never leave the choices only in the title or description');
      if (a.needsYou !== undefined && typeof a.needsYou !== "boolean") refuse("needsYou must be a boolean");
      const similar = similarCards(loadCards(dir), title);
      const c = createCard(dir, { title, description, type, column: "inbox", needsYou: a.needsYou === true || options.length > 0 || questions.length > 0, options, questions, taskId: argStr(a, "taskId", 60, false), label, priority: a.priority ?? "none", recommended, multi: a.multi === true }, ctx());
      return text(`created ${line(c)}${similar.length ? `\nSimilar open cards (check for overlap; merge_cards or link_cards if they are one piece of work): ${similar.map((x) => `#${x.id} ${x.title} [${x.column}]`).join("; ")}` : ""}`, { ...brief(c), ...(similar.length && { similar: similar.map((x) => x.id) }) });
    },
    add_note(a) {
      const id = argId(a);
      const t = argStr(a, "text", caps.text);
      const c = find(id);
      const out = updateCard(dir, id, { verifyNotes: appendNotes(c, t).verifyNotes }, ctx());
      return text(`noted on ${line(out)}`, brief(out));
    },
    release_card(a) {
      const c = find(argId(a));
      guardOther(c);
      const out = stopAgent(dir, c.id, ctx());
      return text(c.agent ? `released ${line(out)}` : `card ${c.id} had no agent marker`, brief(out));
    },
  };

  const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });

  // Returns the response to send, or null for notifications.
  function handle(msg: unknown): Json | null {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid Request");
    const m = msg as Json;
    const hasId = typeof m.id === "string" || typeof m.id === "number";
    if (typeof m.method !== "string") return hasId ? err(m.id, -32600, "Invalid Request") : m.id === undefined ? null : err(null, -32600, "Invalid Request");
    if (!hasId) return null;
    const p = m.params && typeof m.params === "object" && !Array.isArray(m.params) ? (m.params as Json) : {};
    switch (m.method) {
      case "initialize": {
        const ci = p.clientInfo as Json | undefined;
        const name = typeof ci?.name === "string" ? ci.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) : "";
        if (name) client = name;
        label = `${client}-${rand}`;
        const v = typeof p.protocolVersion === "string" && supportedVersions.includes(p.protocolVersion) ? p.protocolVersion : latestVersion;
        return ok(m.id, {
          protocolVersion: v,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "board", version: "1.0.0" },
          instructions: "Local kanban board. Use next_card, claim_card, add_note, move_to_verify. Manual checks for the user go in How to verify as `- [ ]` lines (howToVerify / set_how_to_verify), not in notes. To ask the user a question use add_card with options (multi: true for pick-several), or, when the work raises several decisions at once, ONE card with questions (one tab per decision, each with a short tab name) rather than one card per question; never put the choices only in the title or description; when one piece of work completes several cards, merge_cards them (reason required; across approval states it becomes a proposal for the user), and link_cards for related cards; always set type, label and taskId on new cards (label = the feature or area, never a status like Backlog); read the answer with board_show. Agents cannot move cards to todo, planned or done.",
        });
      }
      case "ping": return ok(m.id, {});
      case "tools/list": return ok(m.id, { tools });
      case "tools/call": {
        const name = p.name;
        if (typeof name !== "string" || !Object.hasOwn(run, name)) return err(m.id, -32602, `Unknown tool: ${String(name).slice(0, 60)}`);
        const args = p.arguments === undefined ? {} : p.arguments;
        if (!args || typeof args !== "object" || Array.isArray(args)) return err(m.id, -32602, "arguments must be an object");
        let reply: Reply;
        try {
          if (!hasBoard(root)) refuse("no board in this project. Run `board init` first.");
          touchAgents(dir, label, new Date(), true);
          reply = run[name](args as Json);
          touchAgents(dir, label, new Date(), true);
        } catch (e) {
          reply = { ...text(e instanceof ToolError ? e.message : `internal error: ${(e as Error).message}`), isError: true };
        }
        return ok(m.id, reply);
      }
      default: return err(m.id, -32601, `Method not found: ${m.method.slice(0, 60)}`);
    }
  }
  return { handle, get label() { return label; } };
}

// Newline-delimited JSON-RPC on stdin/stdout. stdout carries protocol messages only.
export async function runStdio(dir: string) {
  const mcp = createMcp(dir);
  const send = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const onLine = (l: string) => {
    if (!l.trim()) return;
    let msg: unknown;
    try { msg = JSON.parse(l); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    try {
      const r = mcp.handle(msg);
      if (r) send(r);
    } catch (e) {
      console.error(`board mcp: ${(e as Error).message}`);
      send({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
    }
  };
  let buf = "";
  let skipping = false;
  const dec = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (skipping) skipping = false;
      else if (l.length > maxLine) send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } });
      else onLine(l);
    }
    if (buf.length > maxLine) {
      if (!skipping) send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } });
      skipping = true;
      buf = "";
    }
  }
  if (buf.trim() && !skipping) onLine(buf);
}
