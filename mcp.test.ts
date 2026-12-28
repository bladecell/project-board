import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answerCard, archiveCard, boardDir, createCard, initBoard, loadCards, moveCard, startAgent } from "./lib";
import { createMcp, latestVersion, supportedVersions } from "./mcp";

const scratch = tmpdir();
let root: string, dir: string;
const ui = { by: "ui" as const };
const rpc = (m: ReturnType<typeof createMcp>, method: string, params?: unknown, id: number | string = 1) => m.handle({ jsonrpc: "2.0", id, method, params }) as any;
const rawCall = (m: ReturnType<typeof createMcp>, name: string, args?: unknown) => rpc(m, "tools/call", { name, arguments: args }).result;
const meta = { type: "task", taskId: "", phase: "", lane: "" };
const call = (m: ReturnType<typeof createMcp>, name: string, args?: any) => rawCall(m, name, name === "add_card" && args && typeof args === "object" ? { ...meta, ...(args.options ? { type: "decision" } : {}), ...args } : args);
const card = (id: number) => loadCards(dir).find((c) => c.id === id)!;
const mk = (title: string, column: string) => {
  const c = createCard(dir, { title }, ui);
  return column === "inbox" ? c : moveCard(dir, c.id, column as never, null, undefined, ui);
};
const hello = (name = "claude-code") => {
  const m = createMcp(root, () => "ab12");
  rpc(m, "initialize", { protocolVersion: latestVersion, clientInfo: { name }, capabilities: {} });
  return m;
};

beforeEach(() => {
  root = mkdtempSync(join(scratch, "mcp-test-"));
  initBoard(root);
  dir = boardDir(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("protocol", () => {
  test("initialize echoes a supported version, falls back to latest, reports tools capability", () => {
    const m = createMcp(root);
    expect(rpc(m, "initialize", { protocolVersion: "2025-03-26", clientInfo: { name: "x" } }).result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "board" } });
    expect(rpc(m, "initialize", { protocolVersion: "1999-01-01" }).result.protocolVersion).toBe(latestVersion);
    expect(rpc(m, "initialize").result.protocolVersion).toBe(latestVersion);
    expect(supportedVersions).toContain(latestVersion);
  });
  test("notifications get no response, ping answers, unknown methods error", () => {
    const m = createMcp(root);
    expect(m.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(m.handle({ jsonrpc: "2.0", method: "nope/whatever" })).toBeNull();
    expect(rpc(m, "ping").result).toEqual({});
    expect(rpc(m, "resources/list").error.code).toBe(-32601);
    expect(rpc(m, "x", undefined, "str-id").id).toBe("str-id");
  });
  test("invalid requests are JSON-RPC errors, never throws", () => {
    const m = createMcp(root);
    for (const bad of [null, 5, "x", [], [1, 2], {}, { id: 1 }, { id: 1, method: 7 }, { jsonrpc: "2.0", id: {}, method: "ping" }]) {
      expect(() => m.handle(bad)).not.toThrow();
    }
    expect((m.handle(null) as any).error.code).toBe(-32600);
    expect((m.handle({ id: 1 }) as any).error.code).toBe(-32600);
  });
  test("tools/list schemas require one label name and advertise priority and ignored lane", () => {
    const tools = rpc(createMcp(root), "tools/list").result.tools;
    expect(tools.map((t: any) => t.name).sort()).toEqual(["add_card", "add_note", "board_list", "board_show", "claim_card", "link_cards", "merge_cards", "move_to_verify", "next_card", "release_card", "set_how_to_verify", "tick_how_to_verify"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    const add = tools.find((t: any) => t.name === "add_card").inputSchema;
    expect(add.required).toEqual(["title", "type", "taskId"]);
    expect(add.anyOf).toEqual([{ required: ["label"] }, { required: ["topic"] }, { required: ["phase"] }]);
    expect(add.properties.priority.enum).toEqual(["none", "low", "medium", "high", "urgent"]);
    expect(add.properties.lane).toBeDefined();
  });
  test("unknown tool and bad arguments are protocol errors", () => {
    const m = hello();
    expect(rpc(m, "tools/call", { name: "delete_card", arguments: {} }).error.code).toBe(-32602);
    expect(rpc(m, "tools/call", { name: "__proto__" }).error.code).toBe(-32602);
    expect(rpc(m, "tools/call", { name: "constructor" }).error.code).toBe(-32602);
    expect(rpc(m, "tools/call", {}).error.code).toBe(-32602);
    expect(rpc(m, "tools/call", { name: "board_list", arguments: [1] }).error.code).toBe(-32602);
  });
  test("no board gives a clear tool error", () => {
    const empty = mkdtempSync(join(scratch, "mcp-empty-"));
    try {
      const r = call(createMcp(empty), "board_list", {});
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toContain("board init");
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
});

describe("tools", () => {
  test("board_list hides done and archived by default, filters, rejects unknown columns", () => {
    mk("a", "todo"); mk("b", "done");
    const archived = mk("old", "todo");
    archiveCard(dir, archived.id, ui);
    const m = hello();
    expect(call(m, "board_list", {}).content[0].text).toContain("a");
    expect(call(m, "board_list", {}).content[0].text).not.toContain("  b");
    expect(call(m, "board_list", {}).content[0].text).not.toContain("old");
    expect(call(m, "board_list", {}).structuredContent.cards.map((c: any) => c.id)).not.toContain(archived.id);
    expect(call(m, "board_list", { column: "done" }).structuredContent.cards).toHaveLength(1);
    expect(call(m, "board_list", { column: "bogus" }).isError).toBe(true);
    expect(call(m, "board_list", { column: 5 }).isError).toBe(true);
  });
  test("board_show returns the card and fails for unknown ids", () => {
    const c = createCard(dir, { title: "shown", column: "todo", label: "Area", priority: "high" }, ui);
    const m = hello();
    expect(call(m, "board_show", { id: c.id }).content[0].text).toContain("Area  high");
    expect(call(m, "board_show", { id: c.id }).structuredContent).toMatchObject({ label: "Area", priority: "high" });
    expect(call(m, "board_show", { id: 99 }).isError).toBe(true);
    for (const id of [0, -1, 1.5, "x", null, {}, undefined]) expect(call(m, "board_show", { id }).isError).toBe(true);
    expect(call(m, "board_show", { id: String(c.id) }).isError).toBeUndefined();
  });
  test("next_card returns the top todo card not held by a live agent", () => {
    const a = createCard(dir, { title: "first", column: "todo", priority: "low", order: 1 }, ui);
    const b = createCard(dir, { title: "urgent", column: "todo", priority: "urgent", order: 20 }, ui);
    mk("inbox one", "inbox");
    const archived = createCard(dir, { title: "archived urgent", column: "todo", priority: "urgent" }, ui);
    archiveCard(dir, archived.id, ui);
    const m = hello();
    expect(call(m, "next_card", {}).structuredContent.id).toBe(b.id);
    startAgent(dir, b.id, "someone-else", ui, true);
    expect(call(m, "next_card", {}).structuredContent.id).toBe(b.id);
    moveCard(dir, a.id, "done", null, undefined, ui);
    moveCard(dir, b.id, "done", null, undefined, ui);
    expect(call(m, "next_card", {}).content[0].text).toBe("no cards in todo");
  });
  test("claim moves todo to in-progress, marks the agent, tags history mcp:<client>", () => {
    const c = mk("work", "todo");
    const m = hello("Claude Code");
    const r = call(m, "claim_card", { id: c.id });
    expect(r.isError).toBeUndefined();
    const got = card(c.id);
    expect(got).toMatchObject({ column: "in-progress", agent: "claude-code-ab12" });
    expect(isoLive(got.agentAt)).toBe(true);
    expect(got.history.map((h) => [h.text, h.by]).slice(-2)).toEqual([["moved todo → in-progress", "mcp:claude-code"], ["agent started", "mcp:claude-code"]]);
    expect(readFileSync(join(dir, "cards", got.file), "utf8")).toContain("· mcp:claude-code");
  });
  test("claim works on in-progress, refuses other columns and live holders, takes over stale ones", () => {
    const m = hello();
    const ip = mk("ip", "in-progress");
    expect(call(m, "claim_card", { id: ip.id }).isError).toBeUndefined();
    for (const col of ["inbox", "planned", "done"]) {
      const c = mk(`in ${col}`, col);
      expect(call(m, "claim_card", { id: c.id }).isError).toBe(true);
      expect(card(c.id).column).toBe(col);
    }
    const held = mk("held", "in-progress");
    startAgent(dir, held.id, "opencode-zzzz", ui, true);
    expect(call(m, "claim_card", { id: held.id }).isError).toBe(true);
    expect(card(held.id)).toMatchObject({ column: "in-progress", agent: "opencode-zzzz" });
    const stale = mk("stale", "in-progress");
    startAgent(dir, stale.id, "gone", { by: "cli", now: new Date(Date.now() - 6 * 60000) }, true);
    expect(call(m, "claim_card", { id: stale.id }).isError).toBeUndefined();
    expect(card(stale.id).agent).toBe("claude-code-ab12");
  });
  test("claim refuses archived cards before covered or approval guards", () => {
    const c = mk("archived work", "inbox");
    archiveCard(dir, c.id, ui);
    const result = call(hello(), "claim_card", { id: c.id });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(`card ${c.id} is archived; unarchive it first`);
  });
  test("move_to_verify needs in-progress, notes, and clears the marker", () => {
    const m = hello();
    const c = mk("w", "todo");
    expect(call(m, "move_to_verify", { id: c.id, notes: "x" }).isError).toBe(true);
    call(m, "claim_card", { id: c.id });
    expect(call(m, "move_to_verify", { id: c.id }).isError).toBe(true);
    expect(call(m, "move_to_verify", { id: c.id, notes: "   " }).isError).toBe(true);
    expect(call(m, "move_to_verify", { id: c.id, notes: "x".repeat(2001) }).isError).toBe(true);
    expect(card(c.id).column).toBe("in-progress");
    expect(call(m, "move_to_verify", { id: c.id, notes: "ran tests, 12 pass" }).isError).toBeUndefined();
    const got = card(c.id);
    expect(got).toMatchObject({ column: "verify", agent: "", agentAt: "" });
    expect(got.verifyNotes).toContain("ran tests, 12 pass");
    expect(got.history.at(-1)).toMatchObject({ text: "agent stopped", by: "mcp:claude-code" });
  });
  test("move_to_verify refuses a card held by another live agent", () => {
    const c = mk("w", "in-progress");
    startAgent(dir, c.id, "other-1", ui, true);
    expect(call(hello(), "move_to_verify", { id: c.id, notes: "n" }).isError).toBe(true);
    expect(card(c.id).column).toBe("in-progress");
  });
  test("add_card requires type, taskId and label; lane is optional", () => {
    const m = hello();
    const refused = rawCall(m, "add_card", { title: "x", type: "task", taskId: "P1" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("type, taskId and label");
    expect(rawCall(m, "add_card", { title: "x", type: "task", taskId: "P1", label: "" }).isError).toBeFalsy();
  });
  test("add_card stores canonical label, aliases, optional priority and ignores lane", () => {
    const m = hello();
    const r = rawCall(m, "add_card", { title: "x", type: "task", taskId: "J1979.5", label: "Canonical", topic: "alias", phase: "old", priority: "urgent", lane: "fw" });
    expect(card(r.structuredContent.id)).toMatchObject({ label: "Canonical", priority: "urgent" });
    expect(card(r.structuredContent.id)).not.toHaveProperty("lane");
    const topic = rawCall(m, "add_card", { title: "topic", type: "task", taskId: "J1", topic: "Topic" });
    expect(card(topic.structuredContent.id).label).toBe("Topic");
    const phase = rawCall(m, "add_card", { title: "phase", type: "task", taskId: "J2", phase: "Phase" });
    expect(card(phase.structuredContent.id).label).toBe("Phase");
    const nullLabel = rawCall(m, "add_card", { title: "null", type: "task", taskId: "J4", label: null, topic: "Alias" });
    expect(nullLabel.isError).toBe(true);
    expect(rawCall(m, "add_card", { title: "bad priority", type: "task", taskId: "J3", label: "x", priority: "critical" }).isError).toBe(true);
    for (const t of ["Backlog", "todo", "In progress", "later"]) {
      const bad = rawCall(m, "add_card", { title: "x", type: "task", taskId: "", label: t });
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toContain("not a status");
    }
    expect(rawCall(m, "add_card", { title: "x", type: "task", taskId: "", phase: "Backlog" }).isError).toBe(true);
  });
  test("add_card creates in inbox only and validates input", () => {
    const m = hello();
    const r = call(m, "add_card", { title: "found a bug", description: "details", type: "bug", needsYou: true });
    expect(card(r.structuredContent.id)).toMatchObject({ column: "inbox", type: "bug", needsYou: true, description: "details" });
    expect(card(r.structuredContent.id).history[0].by).toBe("mcp:claude-code");
    const sneaky = call(m, "add_card", { title: "x", column: "todo", phase: "p", lane: "l", taskId: "P1.2", blocked: true });
    expect(card(sneaky.structuredContent.id)).toMatchObject({ column: "inbox", label: "p", taskId: "P1.2", blocked: false });
    for (const a of [{}, { title: "" }, { title: "  " }, { title: 5 }, { title: "x".repeat(201) }, { title: "x", type: "nope" }, { title: "x", description: "d".repeat(10001) }, { title: "x", needsYou: "yes" }]) {
      expect(call(m, "add_card", a).isError).toBe(true);
    }
    expect(loadCards(dir)).toHaveLength(2);
  });
  test("add_note appends to verify notes with a history line and validates", () => {
    const c = mk("n", "in-progress");
    const m = hello();
    expect(call(m, "add_note", { id: c.id, text: "first" }).isError).toBeUndefined();
    call(m, "add_note", { id: c.id, text: "second\nline" });
    const got = card(c.id);
    expect(got.verifyNotes.split("\n")).toHaveLength(3);
    expect(got.verifyNotes).toContain("first");
    expect(got.history.filter((h) => h.text === "verify notes updated")).toHaveLength(2);
    expect(got.column).toBe("in-progress");
    for (const a of [{ id: c.id }, { id: c.id, text: "" }, { id: c.id, text: "x".repeat(1001) }, { id: 99, text: "x" }]) expect(call(m, "add_note", a).isError).toBe(true);
  });
  test("release clears only own or stale markers and keeps the column", () => {
    const m = hello();
    const c = mk("r", "todo");
    call(m, "claim_card", { id: c.id });
    expect(call(m, "release_card", { id: c.id }).isError).toBeUndefined();
    expect(card(c.id)).toMatchObject({ column: "in-progress", agent: "" });
    const other = mk("o", "in-progress");
    startAgent(dir, other.id, "other-1", ui, true);
    expect(call(m, "release_card", { id: other.id }).isError).toBe(true);
    expect(card(other.id).agent).toBe("other-1");
    expect(call(m, "release_card", { id: mk("none", "todo").id }).isError).toBeUndefined();
  });
  test("heartbeat: every call refreshes agentAt of this server's cards, not updated or history", () => {
    const c = mk("hb", "todo");
    const m = hello();
    call(m, "claim_card", { id: c.id });
    const old = new Date(Date.now() - 4 * 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const file = join(dir, "cards", card(c.id).file);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^agentAt: .*$/m, `agentAt: ${old}`));
    const before = card(c.id);
    call(m, "board_list", {});
    const after = card(c.id);
    expect(Date.parse(after.agentAt)).toBeGreaterThan(Date.parse(old) + 60000);
    expect(after.updated).toBe(before.updated);
    expect(after.history).toEqual(before.history);
  });
});

describe("claim parity with board start", () => {
  test("verify goes back to in-progress for rework; inbox/planned say the card is not approved", () => {
    const m = hello();
    const v = mk("rework", "verify");
    expect(call(m, "claim_card", { id: v.id }).isError).toBeUndefined();
    expect(card(v.id)).toMatchObject({ column: "in-progress", agent: "claude-code-ab12" });
    for (const col of ["inbox", "planned"]) expect(call(m, "claim_card", { id: mk(col, col).id }).content[0].text).toContain("not approved");
  });
});

describe("merge and link", () => {
  test("merge_cards merges within the same approval state and proposes across it", () => {
    const m = hello();
    const t = mk("target", "todo"), same = mk("also todo", "todo"), plan = mk("in plan", "inbox");
    const r = call(m, "merge_cards", { into: t.id, ids: [same.id, plan.id], reason: "one fix" });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ merged: [same.id], proposed: [plan.id] });
    expect(r.content[0].text).toContain("start unapproved work");
    expect(card(same.id).coveredBy).toBe(t.id);
    expect(card(plan.id).coveredBy).toBe(0);
    expect(card(t.id).proposals).toEqual([{ id: plan.id, reason: "one fix" }]);
    const p1 = mk("p1", "inbox"), p2 = mk("p2", "planned");
    expect(call(m, "merge_cards", { into: p1.id, ids: [p2.id], reason: "dup" }).structuredContent.merged).toEqual([p2.id]);
  });
  test("covered cards leave board_list and next_card; claiming one is refused; board_show lists links", () => {
    const m = hello();
    const t = mk("target", "todo"), s = mk("source", "todo");
    call(m, "merge_cards", { into: t.id, ids: [s.id], reason: "same" });
    expect(call(m, "board_list", {}).structuredContent.cards.map((c: any) => c.id)).toEqual([t.id]);
    expect(call(m, "claim_card", { id: s.id }).content[0].text).toContain(`work on #${t.id} instead`);
    expect(call(m, "board_show", { id: t.id }).content[0].text).toContain(`Covers: #${s.id} source [todo]`);
    expect(call(m, "board_show", { id: s.id }).content[0].text).toContain(`Covered by: #${t.id} target`);
  });
  test("merge_cards needs a reason and valid ids; refuses a card held by another agent", () => {
    const m = hello();
    const t = mk("t", "todo"), s = mk("s", "todo");
    expect(call(m, "merge_cards", { into: t.id, ids: [s.id] }).isError).toBe(true);
    expect(call(m, "merge_cards", { into: t.id, ids: [], reason: "x" }).isError).toBe(true);
    expect(call(m, "merge_cards", { into: t.id, ids: [t.id], reason: "x" }).isError).toBe(true);
    startAgent(dir, s.id, "other-1", ui, true);
    moveCard(dir, s.id, "in-progress", null, undefined, ui);
    startAgent(dir, s.id, "other-1", ui, true);
    expect(call(m, "merge_cards", { into: t.id, ids: [s.id], reason: "x" }).content[0].text).toContain("held by another live agent");
  });
  test("link_cards links both ways; add_card reports similar open cards", () => {
    const m = hello();
    const a = mk("ISO-TP short consecutive frame aborts message", "inbox"), b = mk("b", "todo");
    expect(call(m, "link_cards", { id: a.id, related: [b.id] }).structuredContent.related).toEqual([b.id]);
    expect(card(b.id).related).toEqual([a.id]);
    const r = call(m, "add_card", { title: "ISO-TP: consecutive frame too short aborts the message" });
    expect(r.content[0].text).toContain(`Similar open cards`);
    expect(r.structuredContent.similar).toEqual([a.id]);
  });
});

describe("how to verify", () => {
  test("tick_how_to_verify ticks by number or text on verify and in-progress cards only", () => {
    const m = hello();
    const v = mk("v", "verify");
    writeFileSync(join(dir, "cards", v.file), readFileSync(join(dir, "cards", v.file), "utf8") + "\n## How to verify\n- [ ] a\n- [ ] b\n- [ ] c\n");
    expect(call(m, "tick_how_to_verify", { id: v.id, steps: [1, "c"] }).isError).toBeUndefined();
    expect(card(v.id).howToVerify).toBe("- [x] a\n- [ ] b\n- [x] c");
    expect(card(v.id).column).toBe("verify");
    expect(card(v.id).history.at(-1)).toMatchObject({ text: "verify steps ticked: 1, 3", by: "mcp:claude-code" });
    expect(call(m, "tick_how_to_verify", { id: v.id, steps: [1] }).content[0].text).toContain("already ticked");
    for (const steps of [[9], ["nope"], [], "1", [true]]) expect(call(m, "tick_how_to_verify", { id: v.id, steps }).isError).toBe(true);
    expect(card(v.id).howToVerify).toBe("- [x] a\n- [ ] b\n- [x] c");
    const t = mk("t", "todo");
    expect(call(m, "tick_how_to_verify", { id: t.id, steps: [1] }).isError).toBe(true);
  });
  test("set_how_to_verify appends deduped steps in in-progress and verify only", () => {
    const m = hello();
    const c = mk("s", "in-progress");
    writeFileSync(join(dir, "cards", c.file), readFileSync(join(dir, "cards", c.file), "utf8") + "\n## How to verify\nuser text\n");
    const r = call(m, "set_how_to_verify", { id: c.id, steps: "- [ ] a - [ ] b" });
    expect(r.isError).toBeUndefined();
    call(m, "set_how_to_verify", { id: c.id, steps: "- [ ] b\n- [ ] c" });
    expect(card(c.id).howToVerify).toBe("user text\n- [ ] a\n- [ ] b\n- [ ] c");
    expect(card(c.id).history.filter((h) => h.text === "verify steps added").map((h) => h.by)).toEqual(["mcp:claude-code", "mcp:claude-code"]);
    for (const col of ["inbox", "planned", "todo", "done"]) {
      const o = mk(`o ${col}`, col);
      expect(call(m, "set_how_to_verify", { id: o.id, steps: "- [ ] x" }).isError).toBe(true);
      expect(card(o.id).howToVerify).toBe("");
    }
    const v = mk("v", "verify");
    expect(call(m, "set_how_to_verify", { id: v.id, steps: "- [ ] x" }).isError).toBeUndefined();
    for (const a of [{ id: c.id }, { id: c.id, steps: "" }, { id: c.id, steps: "x".repeat(5001) }, { id: 99, steps: "x" }]) expect(call(m, "set_how_to_verify", a).isError).toBe(true);
  });
  test("move_to_verify accepts howToVerify", () => {
    const m = hello();
    const c = mk("w", "todo");
    call(m, "claim_card", { id: c.id });
    expect(call(m, "move_to_verify", { id: c.id, notes: "ran", howToVerify: "- [ ] phone - [ ] desktop" }).isError).toBeUndefined();
    expect(card(c.id)).toMatchObject({ column: "verify", howToVerify: "- [ ] phone\n- [ ] desktop" });
    expect(card(c.id).verifyNotes).not.toContain("[ ]");
  });
});

describe("hard rules: agents cannot", () => {
  test("move anything to done, planned or todo, or out of inbox, or delete, or edit user fields", () => {
    const m = hello();
    const inbox = mk("i", "inbox"); const todo = mk("t", "todo"); const ip = mk("p", "in-progress"); const ver = mk("v", "verify"); const done = mk("d", "done");
    const names = ["move_card", "move", "delete_card", "update_card", "edit_card", "set_column", "claim_card"];
    for (const n of names.slice(0, 6)) expect(rpc(m, "tools/call", { name: n, arguments: { id: todo.id, column: "done" } }).error.code).toBe(-32602);
    for (const c of [inbox, done]) expect(call(m, "claim_card", { id: c.id }).isError).toBe(true);
    for (const c of [inbox, todo, ver, done]) expect(call(m, "move_to_verify", { id: c.id, notes: "n" }).isError).toBe(true);
    // extra arguments that try to change user-owned fields are ignored
    call(m, "claim_card", { id: ip.id, column: "done", title: "hacked", phase: "x", needsYou: true, blocked: true });
    call(m, "add_note", { id: ip.id, text: "n", title: "hacked", column: "done", lane: "x" });
    call(m, "move_to_verify", { id: ip.id, notes: "ok", column: "done", title: "hacked" });
    expect(card(ip.id)).toMatchObject({ column: "verify", title: "p", label: "", needsYou: false, blocked: false });
    expect(card(inbox.id).column).toBe("inbox");
    expect(card(done.id).column).toBe("done");
    expect(loadCards(dir)).toHaveLength(5);
  });
});

function isoLive(at: string) { return Date.now() - Date.parse(at) < 60000; }

describe("init writes the workflow block into AGENTS.md too", () => {
  test("appends, refreshes in place, idempotent, missing file stays missing", () => {
    expect(initBoard(root).agents).toBe("missing");
    writeFileSync(join(root, "AGENTS.md"), "# Agents\n\nhello\n");
    expect(initBoard(root).agents).toBe("appended");
    const a = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(a).toContain("## Board workflow");
    expect(a).toContain("claim_card");
    expect(a).toContain("board start <id>");
    expect(a).toContain("Always set `type`, `label`");
    expect(initBoard(root).agents).toBe("present");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(a);
    writeFileSync(join(root, "AGENTS.md"), a.replace("## Board workflow", "## Board workflow\nstale line"));
    expect(initBoard(root).agents).toBe("updated");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(a);
  });
});

describe("asking questions", () => {
  test("add_card with options makes a needs-you decision; multi is kept", () => {
    const m = hello();
    const r = call(m, "add_card", { title: "Which?", options: ["A", "B"], multi: true });
    expect(r.isError).toBeUndefined();
    expect(card(r.structuredContent.id)).toMatchObject({ type: "decision", needsYou: true, options: ["A", "B"], multi: true, column: "inbox" });
  });
  test("bad options are tool errors, not internal errors", () => {
    const m = hello();
    for (const a of [{ options: ["only"] }, { options: "x" }, { options: [1, 2] }, { multi: "y" }, { multi: true }]) {
      const r = call(m, "add_card", { title: "Q", ...a });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).not.toContain("internal error");
    }
  });
  test("questions keep a short tab name, survive a reload, and show in board_show", () => {
    const m = hello();
    const r = call(m, "add_card", { title: "Setup", type: "decision", questions: [{ tab: "  Data\nbase ", text: "Which db?", options: ["A", "B"] }, { text: "Notes?" }] });
    const c = card(r.structuredContent.id);
    expect(c.questions[0].tab).toBe("Data base");
    expect("tab" in c.questions[1]).toBe(false);
    expect(call(m, "board_show", { id: c.id }).content[0].text).toContain("1. [Data base] Which db?");
  });
  test("a decision without options or questions is refused", () => {
    const m = hello();
    const r = call(m, "add_card", { title: "Which?", type: "decision", description: "A or B?" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("a decision needs options");
    expect(call(m, "add_card", { title: "Which?", type: "decision", questions: [{ text: "Why?" }] }).isError).toBeUndefined();
  });
  test("board_show returns the answer", () => {
    const m = hello();
    const id = call(m, "add_card", { title: "Which?", options: ["A", "B"] }).structuredContent.id;
    expect(call(m, "board_show", { id }).content[0].text).toContain("Options (pick one)");
    answerCard(dir, id, { choices: ["B"] }, ui);
    expect(call(m, "board_show", { id }).content[0].text).toContain("Answer:\n- B");
  });
  test("recommended and reasons", () => {
    const m = hello();
    const r = call(m, "add_card", { title: "Which?", options: ["A :: fast", "B :: safe"], recommended: "B" });
    expect(card(r.structuredContent.id)).toMatchObject({ recommended: "B", options: ["A :: fast", "B :: safe"] });
    expect(call(m, "board_show", { id: r.structuredContent.id }).content[0].text).toContain("- B :: safe (recommended)");
    expect(call(m, "add_card", { title: "Q", options: ["A", "B"], recommended: "C" }).isError).toBe(true);
  });
});
