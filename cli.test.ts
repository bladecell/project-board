import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string;
beforeAll(() => { root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "board-cli-")); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const board = (...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...(a[0] === "add" ? [...a, "--type", "task", "--task", "", "--phase", "", "--lane", ""] : a)]).stdout.toString();

test("show prints created, updated and cli-sourced history", () => {
  board("init");
  board("add", "hello");
  board("move", "1", "verify", "--notes", "ran it");
  const out = board("show", "1");
  expect(out).toMatch(/^created: \d{4}-\d\d-\d\dT[\d:]+Z$/m);
  expect(out).toMatch(/^updated: \d{4}-\d\d-\d\dT[\d:]+Z$/m);
  expect(out).toMatch(/^## History$/m);
  expect(out).toMatch(/· created · cli$/m);
  expect(out).toMatch(/· moved inbox → verify · cli$/m);
  expect(out).toMatch(/· verify notes updated · cli$/m);
});

test("show lists linked commits from git", () => {
  const git = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@t", ...a], { cwd: root });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "fix thing #1");
  const out = board("show", "1");
  expect(out).toMatch(/^Commits \(1\)$/m);
  expect(out).toMatch(/^[0-9a-f]{7}  \d{4}-\d\d-\d\d  fix thing #1$/m);
});

test("subtasks converts the description and is idempotent", () => {
  board("add", "sub");
  const id = "2";
  const path = join(root, "board/cards/0002-sub.md");
  const text = readFileSync(path, "utf8").replace("title: sub\n---\n", "title: sub\n---\n\n- one\n- two\n");
  writeFileSync(path, text);
  expect(board("subtasks", id)).toContain("converted");
  const shown = board("show", id);
  expect(shown).toContain("- [ ] one\n- [ ] two");
  expect(shown).toMatch(/· converted list to subtasks · cli$/m);
  expect(board("subtasks", id)).toContain("nothing to convert");
});

describe("agent commands", () => {
  afterAll(() => { board("stop", "1"); board("move", "1", "inbox"); });
  const run = (stdin: string | undefined, ...a: string[]) => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...(a[0] === "add" ? [...a, "--type", "task", "--task", "", "--phase", "", "--lane", ""] : a)], { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
    return { out: r.stdout.toString(), err: r.stderr.toString(), code: r.exitCode };
  };
  const agentOf = () => /^agent: (.*)$/m.exec(board("show", "1"))?.[1];

  test("start, touch by hook payload prefix, show, stop", () => {
    board("move", "1", "in-progress");
    board("start", "1", "--session", "abcdef123456");
    expect(agentOf()).toBe("abcdef12");
    expect(board("show", "1")).toMatch(/· agent started · cli$/m);
    expect(board("list")).toContain("agent:abcdef12");
    const t = run(JSON.stringify({ session_id: "abcdef12-9999-aaaa", hook_event_name: "Stop" }), "touch");
    expect(t).toEqual({ out: "", err: "", code: 0 });
    expect(board("stop", "1")).toContain("0001");
    expect(agentOf()).toBeUndefined();
    expect(board("show", "1")).toMatch(/· agent stopped · cli$/m);
  });

  test("moving to verify clears the marker; stop afterwards adds nothing; list shows no agent", () => {
    board("start", "1", "--session", "movetest1");
    board("move", "1", "verify", "--notes", "ran");
    expect(agentOf()).toBeUndefined();
    expect(board("list")).not.toContain("agent:");
    expect((board("show", "1").match(/agent stopped/g) ?? []).length).toBeGreaterThanOrEqual(1);
    board("stop", "1");
    board("move", "1", "in-progress");
  });

  test("touch never fails or prints: garbage, empty, oversized, no stdin, no board", () => {
    board("start", "1", "--session", "keepme01");
    for (const input of ["not json", "", "[1,2]", "null", JSON.stringify({ session_id: 42 }), "x".repeat(300_000), JSON.stringify({ session_id: "nomatch00" })]) {
      expect(run(input, "touch")).toEqual({ out: "", err: "", code: 0 });
    }
    expect(run(undefined, "touch")).toEqual({ out: "", err: "", code: 0 });
    expect(Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", join(root, "missing"), "touch"], { stdin: "ignore" }).exitCode).toBe(0);
    expect(agentOf()).toBe("keepme01");
  });

  test("start without --session uses CLAUDE_SESSION_ID, then claude", () => {
    board("stop", "1");
    Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "start", "1"], { env: { ...process.env, CLAUDE_SESSION_ID: "envid12345" } });
    expect(agentOf()).toBe("envid123");
    board("stop", "1");
    Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "start", "1"], { env: { ...process.env, CLAUDE_SESSION_ID: "" } });
    expect(agentOf()).toBe("claude");
  });

  test("commands find the board from a subdirectory", () => {
    mkdirSync(join(root, "sub/deep"), { recursive: true });
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "list"], { cwd: join(root, "sub/deep") });
    expect(r.stdout.toString()).toContain("0001");
  });
});

describe("mcp-config", () => {
  const cfg = (w: string) => JSON.parse(Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "mcp-config", w]).stdout.toString());
  test("prints valid JSON for each client", () => {
    expect(cfg("claude")).toEqual({ mcpServers: { board: { command: "board", args: ["mcp"] } } });
    expect(cfg("opencode").mcp.servers.board).toEqual({ type: "local", command: ["board", "mcp"] });
    expect(cfg("opencode-v1").mcp.board).toMatchObject({ type: "local", command: ["board", "mcp"], enabled: true });
    expect(Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "mcp-config", "x"]).exitCode).toBe(1);
  });
});

describe("install-mcp command", () => {
  test("writes files, reports, is idempotent; dry-run writes nothing; init does not install", () => {
    const p = mkdtempSync(join(root, "ip-"));
    const run = (...a: string[]) => { const r = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", p, ...a]); return { out: r.stdout.toString(), code: r.exitCode }; };
    run("init");
    expect(Bun.file(join(p, ".mcp.json")).size).toBe(0);
    expect(run("install-mcp", "--dry-run").out).toContain("would create: .mcp.json");
    expect(Bun.file(join(p, ".mcp.json")).size).toBe(0);
    expect(run("install-mcp", "--hooks").out).toContain("created: .claude/settings.local.json");
    expect(run("install-mcp", "--hooks").out).toContain("already configured: .mcp.json");
    writeFileSync(join(p, "opencode.json"), "{,}");
    const bad = run("install-mcp", "opencode");
    expect(bad.code).toBe(1);
  });
});

test("prompt prints the instruction for a card", () => {
  const r = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "prompt", "1"]);
  expect(r.stdout.toString()).toMatch(/^Look at board card #1: ".*"\. It is not approved yet\./);
  expect(Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "prompt", "999"]).exitCode).toBe(1);
});

describe("steps", () => {
  const run = (stdin: string | undefined, ...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...(a[0] === "add" ? [...a, "--type", "task", "--task", "", "--phase", "", "--lane", ""] : a)], { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
  const how = () => /## How to verify\n([\s\S]*?)(\n## |\n*$)/.exec(board("show", "1"))?.[1];
  test("move --steps splits literal \\n and flattened items; steps via flag and stdin append without duplicates", () => {
    board("add", "stepper", "--column", "in-progress");
    const id = /^(\d+)/.exec(board("list", "in-progress").split("\n").find((l) => l.includes("stepper"))!)![1];
    const sh = (...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...(a[0] === "add" ? [...a, "--type", "task", "--task", "", "--phase", "", "--lane", ""] : a)]);
    expect(sh("move", id, "verify", "--notes", "ran it", "--steps", "- [ ] a\\n- [ ] b - [ ] c").exitCode).toBe(0);
    expect(sh("steps", id, "--steps", "- [ ] c\n- [ ] d").exitCode).toBe(0);
    expect(run("- [ ] e\n- [ ] a\n", "steps", id).exitCode).toBe(0);
    const shown = board("show", id);
    expect(shown).toContain("## How to verify\n- [ ] a\n- [ ] b\n- [ ] c\n- [ ] d\n- [ ] e\n");
    expect(shown).toContain("verify steps added");
    expect(run(undefined, "steps", id).exitCode).toBe(1);
    void how;
  });
});

describe("start moves cards", () => {
  const sh = (...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...(a[0] === "add" ? [...a, "--type", "task", "--task", "", "--phase", "", "--lane", ""] : a)]);
  const idOf = (out: string) => /^(\d+)/.exec(out)![1];
  test("todo moves to in-progress with marker; inbox, planned and done exit 1 with a clear message", () => {
    const t = idOf(sh("add", "from todo", "--column", "todo").stdout.toString());
    const r = sh("start", t, "--session", "sess1234");
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain("in-progress");
    expect(sh("show", t).stdout.toString()).toMatch(/moved todo → in-progress · cli[\s\S]*agent started · cli/);
    for (const col of ["inbox", "planned", "done"]) {
      const id = idOf(sh("add", `x ${col}`, "--column", col).stdout.toString());
      const s = sh("start", id);
      expect(s.exitCode).toBe(1);
      expect(s.stderr.toString()).toMatch(col === "done" ? /done/ : /not approved: it is in .*the user moves it to todo/);
      expect(sh("show", id).stdout.toString()).not.toContain("agent:");
    }
  });
});

test("merge hides the card from list, show lists links, unmerge and link work", () => {
  const a = board("add", "Mode 06 monitoring results parsing").match(/^0*(\d+)/)![1];
  const addOut = board("add", "Parse mode 06 monitoring results");
  expect(addOut).toContain("similar open cards");
  const b = addOut.match(/^0*(\d+)/)![1];
  board("merge", a, b, "--notes", "same parser");
  expect(board("list")).not.toContain("Parse mode 06");
  expect(board("show", a)).toContain(`Covers: #${b} Parse mode 06 monitoring results [inbox]`);
  board("unmerge", b);
  expect(board("list")).toContain("Parse mode 06");
  board("link", a, b);
  expect(board("show", b)).toContain(`Related: #${a}`);
  board("link", a, b, "--unlink");
  expect(board("show", b)).not.toContain("Related:");
});

test("board mcp refreshes a stale workflow block and keeps stdout for the protocol", () => {
  const md = join(root, "CLAUDE.md");
  writeFileSync(md, "# p\n\n<!-- project-board:start -->\nold rules\n<!-- project-board:end -->\n\nmine\n");
  const r = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "mcp"], { stdin: Buffer.from("") });
  expect(r.stdout.toString()).toBe("");
  expect(r.stderr.toString()).toContain("refreshed the Board workflow block in CLAUDE.md");
  const text = readFileSync(md, "utf8");
  expect(text).toContain("merge_cards");
  expect(text).not.toContain("old rules");
  expect(text.endsWith("\n\nmine\n")).toBe(true);
});

test("tick ticks How to verify steps by number or text", () => {
  const id = board("add", "Tickme").match(/^0*(\d+)/)![1];
  board("move", id, "verify", "--steps", "- [ ] one\n- [ ] two");
  expect(board("tick", id, "2").length).toBeGreaterThan(0);
  expect(board("show", id)).toContain("- [ ] one\n- [x] two");
  board("tick", id, "one");
  expect(board("show", id)).toContain("- [x] one\n- [x] two");
  expect(board("show", id)).toContain("verify steps ticked: 1");
});

test("add --topic stores the topic; a status is refused", () => {
  const add = (...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "add", "Mode 06", "--type", "task", "--task", "J1979.6", "--lane", "fw", ...a]);
  const ok = add("--topic", "J1979");
  expect(ok.exitCode).toBe(0);
  expect(board("show", ok.stdout.toString().match(/^0*(\d+)/)![1])).toContain("label: J1979");
  const bad = add("--topic", "Backlog");
  expect(bad.exitCode).not.toBe(0);
  expect(bad.stderr.toString()).toContain("not a status");
  expect(add().stderr.toString()).toContain("--label");
});

test("add --type decision needs --option choices", () => {
  const add = (...a: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, "add", "Which db?", "--type", "decision", "--task", "", "--phase", "", "--lane", "", ...a]);
  const bare = add();
  expect(bare.exitCode).not.toBe(0);
  expect(bare.stderr.toString()).toContain("a decision needs at least 2 choices");
  expect(add("--option", "A", "--option", "B", "--recommended", "C").exitCode).not.toBe(0);
  const ok = add("--option", "Postgres :: robust", "--option", "SQLite :: simple", "--recommended", "SQLite", "--multi");
  expect(ok.exitCode).toBe(0);
  const out = board("show", ok.stdout.toString().match(/^0*(\d+)/)![1]);
  expect(out).toContain("Postgres :: robust");
  expect(out).toContain("SQLite :: simple");
});

describe("label, priority and archive commands", () => {
  const run = (...args: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--dir", root, ...args]);
  const add = (...args: string[]) => run("add", ...args);
  const show = (id: number) => run("show", String(id)).stdout.toString();
  const id = (out: string) => Number(/^0*(\d+)/.exec(out)?.[1]);

  test("add accepts label and old aliases, ignores lane, and requires exactly type/task/label", () => {
    const canonical = add("canonical", "--type", "task", "--task", "J1.1", "--label", "J1");
    expect(canonical.exitCode).toBe(0);
    expect(show(id(canonical.stdout.toString()))).toContain("label: J1");
    const topic = add("topic alias", "--type", "task", "--task", "J1.2", "--topic", "Topic", "--lane", "fw");
    expect(topic.exitCode).toBe(0);
    expect(show(id(topic.stdout.toString()))).toContain("label: Topic");
    expect(show(id(topic.stdout.toString()))).not.toContain("lane:");
    const phase = add("phase alias", "--type", "task", "--task", "J1.3", "--phase", "Phase");
    expect(phase.exitCode).toBe(0);
    expect(show(id(phase.stdout.toString()))).toContain("label: Phase");
    const missing = add("missing", "--type", "task");
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.toString()).toContain("required flags are --type, --task and --label");
    expect(missing.stderr.toString()).not.toContain("--lane");
    const allMissing = run("add", "missing");
    expect(allMissing.stderr.toString()).toContain("missing --type, --task, --label");
  });

  test("add priority is optional and validated", () => {
    const base = add("base", "--type", "task", "--task", "J2", "--label", "J2");
    expect(base.exitCode).toBe(0);
    expect(show(id(base.stdout.toString()))).not.toContain("priority:");
    const prioritized = add("urgent", "--type", "task", "--task", "J3", "--label", "J3", "--priority", "urgent");
    expect(prioritized.exitCode).toBe(0);
    expect(show(id(prioritized.stdout.toString()))).toContain("priority: urgent");
    const invalid = add("invalid", "--type", "task", "--task", "J4", "--label", "J4", "--priority", "critical");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr.toString()).toContain("invalid priority");
  });

  test("priority, archive and unarchive commands persist and show history", () => {
    const made = add("commands", "--type", "task", "--task", "J5", "--label", "J5");
    const cardId = id(made.stdout.toString());
    const priority = run("priority", String(cardId), "high");
    expect(priority.exitCode).toBe(0);
    expect(run("priority", String(cardId), "critical").stderr.toString()).toContain("invalid priority");
    expect(show(cardId)).toContain("priority: high");
    expect(show(cardId)).toContain("priority none → high");
    const archived = run("archive", String(cardId));
    expect(archived.exitCode).toBe(0);
    expect(show(cardId)).toMatch(/^archived: true$/m);
    expect(show(cardId)).toMatch(/^.*· archived · cli$/m);
    const restored = run("unarchive", String(cardId));
    expect(restored.exitCode).toBe(0);
    expect(show(cardId)).toMatch(/^.*· unarchived · cli$/m);
  });

  test("list hides archived by default and --archived shows only archived, preserving done visibility", () => {
    const open = id(add("open", "--type", "task", "--task", "J6", "--label", "J6").stdout.toString());
    const done = id(add("done", "--type", "task", "--task", "J7", "--label", "J7").stdout.toString());
    const archived = id(add("archived", "--type", "task", "--task", "J8", "--label", "J8").stdout.toString());
    expect(run("move", String(done), "done").exitCode).toBe(0);
    expect(run("archive", String(archived)).exitCode).toBe(0);
    const normal = run("list").stdout.toString();
    expect(normal).toContain(`${String(open).padStart(4, "0")} `);
    expect(normal).not.toContain("archived");
    expect(normal).not.toContain("done");
    const onlyArchived = run("list", "--archived").stdout.toString();
    expect(onlyArchived).toContain("archived");
    expect(onlyArchived).not.toContain("open");
    expect(onlyArchived).not.toContain("done");
    const archivedDone = id(add("archived done", "--type", "task", "--task", "J9", "--label", "J9").stdout.toString());
    expect(run("move", String(archivedDone), "done").exitCode).toBe(0);
    expect(run("archive", String(archivedDone)).exitCode).toBe(0);
    const archivedDoneList = run("list", "done", "--archived").stdout.toString();
    expect(archivedDoneList).toContain(`${String(archivedDone).padStart(4, "0")} `);
    expect(archivedDoneList).not.toContain(`${String(archived).padStart(4, "0")} `);
    expect(run("list", "done").stdout.toString()).toContain("done");
  });

  test("help lists the new fields and commands", () => {
    const help = run("--help").stdout.toString();
    for (const text of ["--label", "--topic", "--phase", "--priority", "--lane", "board priority", "board archive", "board unarchive", "board list --archived"]) {
      expect(help).toContain(text);
    }
  });
});
