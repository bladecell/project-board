import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { countTasks, listToTasks, splitInlineTasks } from "./public/markdown.js";

export const columns = ["inbox", "planned", "todo", "in-progress", "verify", "done"] as const;
export const types = ["bug", "feature", "task", "decision"] as const;
export const priorities = ["none", "low", "medium", "high", "urgent"] as const;
export type Column = (typeof columns)[number];
export type CardType = (typeof types)[number];
export type Priority = (typeof priorities)[number];

export type Source = "ui" | "cli" | `mcp:${string}`;
export type Ctx = { by: Source; now?: Date };
export type HistoryEntry = { at: string; text: string; by: Source };

export type Card = {
  id: number;
  file: string;
  column: Column;
  order: number;
  type: CardType;
  taskId: string;
  label: string;
  priority: Priority;
  archived: boolean;
  needsYou: boolean;
  blocked: boolean;
  title: string;
  description: string;
  verifyNotes: string;
  howToVerify: string;
  options: string[];
  recommended: string;
  multi: boolean;
  questions: Question[];
  answer: string;
  created: string;
  updated: string;
  history: HistoryEntry[];
  agent: string;
  agentAt: string;
  related: number[];
  coveredBy: number;
  proposals: Proposal[];
};
export type Proposal = { id: number; reason: string };

export type Patch = Partial<Omit<Card, "id" | "file" | "order" | "created" | "updated" | "history" | "agent" | "agentAt" | "answer" | "related" | "coveredBy" | "proposals">>;

const isColumn = (v: unknown): v is Column => columns.includes(v as Column);
const isType = (v: unknown): v is CardType => types.includes(v as CardType);
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export const idOf = (file: string) => {
  const m = /^(\d+)-.*\.md$/.exec(file);
  return m ? Number(m[1]) : null;
};

export const slugify = (title: string) =>
  title.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "") || "card";

export const fileName = (id: number, title: string) => `${String(id).padStart(4, "0")}-${slugify(title)}.md`;

const sections = { "verify notes": "verifyNotes", "how to verify": "howToVerify", options: "options", questions: "questions", answer: "answer", "merge proposals": "proposals", history: "history" } as const;
export const maxOptions = 12;
export const maxQuestions = 10;
export const maxOptionLen = 300;
export const optLabel = (o: string) => o.split(" :: ")[0].trim();
export const optReason = (o: string) => o.split(" :: ").slice(1).join(" :: ").trim();
const sectionRe = "verify notes|how to verify|options|questions|answer|merge proposals|history";
const idList = (v: string | undefined) => [...new Set((v ?? "").split(/[\s,]+/).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
const maxHistory = 200;
const maxEventText = 160;
const isoRe = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const validIso = (v: string | undefined) => (v && isoRe.test(v) && Number.isFinite(Date.parse(v)) ? v : "");
export const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const cut = (s: string) => (s.length > maxEventText ? `${s.slice(0, maxEventText - 1)}…` : s);

export function parseHistoryLine(l: string): HistoryEntry | null {
  const m = /^- (\d{4}-\d\d-\d\dT[\d:.]+Z) · (.+) · (ui|cli|mcp:[A-Za-z0-9._-]{1,40})\s*$/.exec(l);
  return m ? { at: m[1], text: m[2], by: m[3] as Source } : null;
}

export function parseCard(file: string, text: string): Card | null {
  const id = idOf(file);
  if (id === null) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const meta: Record<string, string> = {};
  let bodyStart = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      for (const l of lines.slice(1, end)) {
        const i = l.indexOf(":");
        if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim();
      }
      bodyStart = end + 1;
    }
  }
  const parts = { description: [] as string[], verifyNotes: [] as string[], howToVerify: [] as string[], options: [] as string[], questions: [] as string[], answer: [] as string[], proposals: [] as string[], history: [] as string[] };
  let cur: keyof typeof parts = "description";
  for (const l of lines.slice(bodyStart)) {
    const m = new RegExp(`^##\\s+(${sectionRe})\\s*$`, "i").exec(l);
    if (m) cur = sections[m[1].toLowerCase() as keyof typeof sections];
    else parts[cur].push(l);
  }
  const order = Number(meta.order);
  return {
    id,
    file,
    column: isColumn(meta.column) ? meta.column : "inbox",
    order: Number.isFinite(order) && meta.order !== "" && meta.order !== undefined ? order : 0,
    type: isType(meta.type) ? meta.type : "task",
    taskId: meta.taskId ?? "",
    label: meta.label ?? meta.phase ?? "",
    priority: priorities.includes(meta.priority as Priority) ? meta.priority as Priority : "none",
    archived: meta.archived === "true",
    needsYou: meta.needsYou === "true",
    blocked: meta.blocked === "true",
    title: meta.title || file.replace(/^\d+-|\.md$/g, "") || "untitled",
    description: parts.description.join("\n").trim(),
    verifyNotes: parts.verifyNotes.join("\n").trim(),
    howToVerify: parts.howToVerify.join("\n").trim(),
    options: parts.options.flatMap((l) => { const m = /^- (.+)$/.exec(l); return m ? [oneLine(m[1]).slice(0, maxOptionLen)] : []; }).slice(0, maxOptions),
    recommended: oneLine(meta.recommended ?? "").slice(0, maxOptionLen),
    multi: meta.multi === "true",
    questions: parts.questions.flatMap((l) => { const m = /^- (\{.+\})$/.exec(l); try { return m ? [cleanQuestion(JSON.parse(m[1]))] : []; } catch { return []; } }).slice(0, maxQuestions),
    answer: parts.answer.join("\n").trim(),
    created: validIso(meta.created),
    updated: validIso(meta.updated),
    history: parts.history.flatMap((l) => parseHistoryLine(l) ?? []).slice(-maxHistory),
    agent: oneLine(meta.agent ?? "").slice(0, 40),
    agentAt: meta.agent ? validIso(meta.agentAt) : "",
    related: idList(meta.related).filter((n) => n !== id),
    coveredBy: idList(meta.coveredBy).find((n) => n !== id) ?? 0,
    proposals: parts.proposals.flatMap((l) => { const m = /^- #(\d{1,9})(?: :: (.*))?$/.exec(l); return m && Number(m[1]) !== id ? [{ id: Number(m[1]), reason: oneLine(m[2] ?? "").slice(0, maxOptionLen) }] : []; }),
  };
}

export function serializeCard(c: Card): string {
  const head = [`column: ${c.column}`, `order: ${c.order}`, `type: ${c.type}`];
  if (c.taskId) head.push(`taskId: ${oneLine(c.taskId)}`);
  if (c.label) head.push(`label: ${oneLine(c.label)}`);
  if (c.priority !== "none") head.push(`priority: ${c.priority}`);
  if (c.archived) head.push("archived: true");
  if (c.created) head.push(`created: ${c.created}`);
  if (c.updated) head.push(`updated: ${c.updated}`);
  if (c.agent) head.push(`agent: ${oneLine(c.agent)}`, ...(c.agentAt ? [`agentAt: ${c.agentAt}`] : []));
  if (c.multi) head.push("multi: true");
  if (c.recommended) head.push(`recommended: ${oneLine(c.recommended)}`);
  if (c.related.length) head.push(`related: ${c.related.join(", ")}`);
  if (c.coveredBy) head.push(`coveredBy: ${c.coveredBy}`);
  head.push(`needsYou: ${c.needsYou}`, `blocked: ${c.blocked}`, `title: ${oneLine(c.title)}`);
  // a leading space keeps user text from being read back as a section heading
  const safe = (t: string) => t.trim().replace(new RegExp(`^(##\\s+(?:${sectionRe})\\s*)$`, "gim"), " $1");
  const body = [safe(c.description)];
  if (c.verifyNotes.trim()) body.push(`## Verify notes\n${safe(c.verifyNotes)}`);
  if (c.howToVerify.trim()) body.push(`## How to verify\n${safe(c.howToVerify)}`);
  if (c.options.length) body.push(`## Options\n${c.options.map((o) => `- ${oneLine(o)}`).join("\n")}`);
  if (c.questions.length) body.push(`## Questions\n${c.questions.map((q) => `- ${JSON.stringify(q)}`).join("\n")}`);
  if (c.answer.trim()) body.push(`## Answer\n${safe(c.answer)}`);
  if (c.proposals.length) body.push(`## Merge proposals\n${c.proposals.map((p) => `- #${p.id}${p.reason ? ` :: ${oneLine(p.reason)}` : ""}`).join("\n")}`);
  if (c.history.length) body.push(`## History\n${c.history.slice(-maxHistory).map((h) => `- ${h.at} · ${cut(oneLine(h.text))} · ${h.by}`).join("\n")}`);
  return `---\n${head.join("\n")}\n---\n\n${body.filter(Boolean).join("\n\n")}\n`;
}

export const nextId = (cards: Card[]) => cards.reduce((m, c) => Math.max(m, c.id), 0) + 1;
export const endOrder = (cards: Card[], column: Column) =>
  cards.filter((c) => c.column === column).reduce((m, c) => Math.max(m, c.order), 0) + 1;
const isBacklog = (column: Column) => column === "inbox" || column === "planned";
const backlogCards = (cards: Card[]) => cards.filter((c) => isBacklog(c.column))
  .sort((a, b) => a.order - b.order || columns.indexOf(a.column) - columns.indexOf(b.column) || a.id - b.id);
const nextBacklogOrder = (cards: Card[]) => backlogCards(cards).reduce((max, c) => Math.max(max, c.order), 0) + 1;

export const sortCards = (cards: Card[]) =>
  [...cards].sort((a, b) => columns.indexOf(a.column) - columns.indexOf(b.column) || a.order - b.order || a.id - b.id);

// Returns only the cards whose column or order changed. Target column is renumbered 1..n.
export function placeCard(cards: Card[], id: number, column: Column, beforeId: number | null = null): Card[] {
  const moving = cards.find((c) => c.id === id);
  if (!moving) throw new Error(`no card ${id}`);
  const backlog = isBacklog(column);
  const target = backlog
    ? backlogCards(cards).filter((c) => c.id !== id)
    : sortCards(cards.filter((c) => c.column === column && c.id !== id));
  const at = beforeId === null ? -1 : target.findIndex((c) => c.id === beforeId);
  const next = [...target];
  next.splice(at < 0 ? next.length : at, 0, { ...moving, column });
  return next.flatMap((c, i) => {
    const old = cards.find((o) => o.id === c.id)!;
    return old.order === i + 1 && old.column === c.column ? [] : [{ ...c, order: i + 1 }];
  });
}

// Notes keep their line breaks: continuation lines are indented so they can never read as a section heading.
export function appendNotes(c: Card, notes: string, date = new Date()): Card {
  const [first = "", ...rest] = splitInlineTasks(notes.replace(/\r\n?/g, "\n")).split("\n").map((l) => l.trimEnd()).filter((l, i, a) => l || a.slice(i + 1).some(Boolean));
  const line = [`- ${date.toISOString().slice(0, 10)}: ${first.trim()}`, ...rest.map((l) => (l ? `  ${l}` : ""))].join("\n");
  return { ...c, verifyNotes: c.verifyNotes ? `${c.verifyNotes}\n${line}` : line };
}

// Steps text from an agent or the CLI: real newlines, CRLF and a literal backslash-n all count; one tick box per line.
export const normalizeSteps = (s: string) =>
  splitInlineTasks(s.replace(/\r\n?/g, "\n").replace(/\\n/g, "\n")).split("\n").map((l) => l.trimEnd()).join("\n").trim();

const stepKey = (l: string) => l.trim().replace(/^([-*+]\s+)\[[xX]\]/, "$1[ ]");

// Appends steps that are not already present (compared by trimmed text, tick state ignored). Never removes anything.
export function addSteps(c: Card, steps: string): Card {
  const have = new Set(c.howToVerify.split("\n").map(stepKey));
  const fresh = normalizeSteps(steps).split("\n").filter((l) => l.trim() && !have.has(stepKey(l)) && have.add(stepKey(l)));
  if (!fresh.length) return c;
  const howToVerify = c.howToVerify ? `${c.howToVerify}\n${fresh.join("\n")}` : fresh.join("\n");
  return howToVerify.length > 100_000 ? c : { ...c, howToVerify };
}

export function setSteps(dir: string, id: number, steps: string, ctx: Ctx): Card {
  const old = loadCards(dir).find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  const next = addSteps(old, steps);
  const out = stamp(old, next, ctx, ["verify steps added"]);
  if (out !== next || next !== old) writeCard(dir, out);
  return out;
}

const boxRe = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\]([ \t]*)(.*)$/;

// Ticks How to verify boxes picked by number (1-based, in order of the tick boxes) or by exact step text. All or nothing.
export function tickSteps(c: Card, picks: (number | string)[]): { card: Card; ticked: number[] } {
  const lines = c.howToVerify.split("\n");
  const boxes = lines.flatMap((l, i) => (boxRe.test(l) ? [i] : []));
  const nums = picks.map((p) => {
    const n = typeof p === "number" ? p : boxes.findIndex((i) => lines[i].match(boxRe)![4].trim() === p.trim()) + 1;
    if (!Number.isInteger(n) || n < 1 || n > boxes.length) throw new Error(`no How to verify step ${typeof p === "number" ? p : `"${p}"`} on card ${c.id} (it has ${boxes.length})`);
    return n;
  });
  for (const n of nums) lines[boxes[n - 1]] = lines[boxes[n - 1]].replace(boxRe, "$1[x]$3$4");
  return { card: { ...c, howToVerify: lines.join("\n") }, ticked: [...new Set(nums)].sort((a, b) => a - b) };
}

export function setTicks(dir: string, id: number, picks: (number | string)[], ctx: Ctx): Card {
  const old = loadCards(dir).find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  const { card, ticked } = tickSteps(old, picks);
  if (card.howToVerify === old.howToVerify) return old;
  const out = stamp(old, card, ctx, [`verify steps ticked: ${ticked.join(", ")}`]);
  writeCard(dir, out);
  return out;
}

const str = (v: unknown, name: string, max: number) => {
  if (typeof v !== "string") throw new Error(`${name} must be a string`);
  if (v.length > max) throw new Error(`${name} too long`);
  return v;
};

export function cleanOptions(v: unknown): string[] {
  if (!Array.isArray(v)) throw new Error("options must be a list of strings");
  const out = v.map((o) => {
    if (typeof o !== "string") throw new Error("options must be a list of strings");
    const t = oneLine(o);
    if (t.length > maxOptionLen) throw new Error(`an option is longer than ${maxOptionLen} characters`);
    return t;
  }).filter(Boolean);
  const seen = new Set<string>();
  const uniq = out.filter((o) => { const l = optLabel(o); if (!l || seen.has(l)) return false; seen.add(l); return true; });
  if (uniq.length > maxOptions) throw new Error(`at most ${maxOptions} options`);
  return uniq;
}

export type Question = { text: string; options: string[]; multi: boolean; recommended: string; tab?: string };

export function cleanQuestion(v: unknown): Question {
  const q = (v ?? {}) as Record<string, unknown>;
  if (typeof q !== "object" || typeof q.text !== "string") throw new Error("each question needs text");
  const text = oneLine(q.text).slice(0, 300);
  if (!text) throw new Error("each question needs text");
  const options = q.options === undefined ? [] : cleanOptions(q.options);
  if (options.length === 1) throw new Error("a question needs at least 2 options or none");
  const multi = q.multi === true && options.length > 1;
  const recommended = oneLine(typeof q.recommended === "string" ? q.recommended : "");
  const tab = oneLine(typeof q.tab === "string" ? q.tab : "").slice(0, 40);
  return { text, options, multi, recommended: options.some((o) => optLabel(o) === recommended) ? recommended : "", ...(tab && { tab }) };
}

export function cleanQuestions(v: unknown): Question[] {
  if (!Array.isArray(v)) throw new Error("questions must be a list");
  if (v.length > maxQuestions) throw new Error(`at most ${maxQuestions} questions`);
  return v.map(cleanQuestion);
}

export function applyPatch(c: Card, p: Record<string, unknown>): Card {
  const out = { ...c };
  if ("title" in p) {
    out.title = oneLine(str(p.title, "title", 200));
    if (!out.title) throw new Error("title required");
  }
  if ("column" in p) {
    if (!isColumn(p.column)) throw new Error("invalid column");
    out.column = p.column;
  }
  if ("type" in p) {
    if (!isType(p.type)) throw new Error("invalid type");
    out.type = p.type;
  }
  if ("taskId" in p) out.taskId = oneLine(str(p.taskId, "taskId", 60));
  const labelKey = ["label", "phase", "topic"].find((k) => k in p); // phase, topic: old names
  if (labelKey) out.label = oneLine(str(p[labelKey], labelKey, 60));
  if ("priority" in p) {
    if (!priorities.includes(p.priority as Priority)) throw new Error("invalid priority");
    out.priority = p.priority as Priority;
  }
  for (const k of ["needsYou", "blocked"] as const) {
    if (k in p) {
      if (typeof p[k] !== "boolean") throw new Error(`${k} must be boolean`);
      out[k] = p[k] as boolean;
    }
  }
  for (const k of ["description", "verifyNotes", "howToVerify"] as const) if (k in p) out[k] = str(p[k], k, 100_000);
  if ("options" in p) out.options = cleanOptions(p.options);
  if ("recommended" in p) out.recommended = oneLine(str(p.recommended, "recommended", maxOptionLen));
  if (out.recommended && !out.options.some((o) => optLabel(o) === out.recommended)) {
    if ("recommended" in p) throw new Error("recommended must be one of the options");
    out.recommended = "";
  }
  if ("questions" in p) out.questions = cleanQuestions(p.questions);
  if ("multi" in p) {
    if (typeof p.multi !== "boolean") throw new Error("multi must be boolean");
    out.multi = p.multi;
  }
  return out;
}

// A label is what the card is about (J1979, OTA, UI), never a status: the column already says that.
export const statusLabel = (t: string) => /^(backlog|inbox|plan|planned|todo|to-do|in[- ]progress|verify|done|later|someday)$/i.test(t.trim());
export const labelHint = 'label is the feature or area the card belongs to (e.g. "J1979", "OTA"), not a status like "Backlog"; leave it empty for work that fits no label';

const material = ["column", "type", "taskId", "label", "priority", "archived", "needsYou", "blocked", "title", "description", "verifyNotes", "howToVerify"] as const;
const none = (v: string) => v || "(none)";
// ticking a checkbox is not a notes edit: compare with every task mark normalised
const untick = (s: string) => s.replace(/^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[[xX]\]/gm, "$1[ ]");

export function taskCounts(c: Pick<Card, "description" | "howToVerify">) {
  const a = countTasks(c.description), b = countTasks(c.howToVerify);
  return { tasksDone: a.done + b.done, tasksTotal: a.total + b.total };
}

function diffEvents(a: Card, b: Card): string[] {
  const ev: string[] = [];
  if (a.column !== b.column) ev.push(`moved ${a.column} → ${b.column}`);
  for (const [k, label] of [["needsYou", "needs you"], ["blocked", "blocked"]] as const) {
    if (a[k] !== b[k]) ev.push(`${label} ${b[k] ? "set" : "cleared"}`);
  }
  if (a.type !== b.type) ev.push(`type ${a.type} → ${b.type}`);
  for (const k of ["title", "label", "taskId"] as const) {
    if (a[k] !== b[k]) ev.push(`${k} ${none(a[k])} → ${none(b[k])}`);
  }
  if (a.priority !== b.priority) ev.push(`priority ${a.priority} → ${b.priority}`);
  if (a.archived !== b.archived) ev.push(b.archived ? "archived" : "unarchived");
  if (untick(a.verifyNotes) !== untick(b.verifyNotes)) ev.push("verify notes updated");
  if (a.options.join("\n") !== b.options.join("\n") || a.multi !== b.multi || a.recommended !== b.recommended || JSON.stringify(a.questions) !== JSON.stringify(b.questions)) ev.push("options updated");
  if (a.answer !== b.answer) ev.push(b.answer ? "answered" : "answer cleared");
  return ev;
}

// Single place that owns created/updated/history. Returns `next` itself when nothing real changed.
export function stamp(old: Card | null, next: Card, ctx: Ctx, extra: string[] = []): Card {
  const at = iso(ctx.now ?? new Date());
  const entry = (text: string): HistoryEntry => ({ at, text: cut(oneLine(text)), by: ctx.by });
  if (!old) return { ...next, created: at, updated: at, history: [entry("created")] };
  if (!material.some((k) => old[k] !== next[k]) && old.options.join("\n") === next.options.join("\n") && old.multi === next.multi && old.recommended === next.recommended && JSON.stringify(old.questions) === JSON.stringify(next.questions) && old.answer === next.answer && JSON.stringify([old.related, old.coveredBy, old.proposals]) === JSON.stringify([next.related, next.coveredBy, next.proposals])) return next;
  const events = [...diffEvents(old, next), ...extra];
  if (next.column !== "in-progress" && next.agent && old.column !== next.column) {
    next = { ...next, agent: "", agentAt: "" };
    events.push("agent stopped");
  }
  const history = [...old.history, ...events.map(entry)].slice(-maxHistory);
  return { ...next, created: old.created || at, updated: at, history };
}

export function atomicWrite(path: string, data: string | Uint8Array) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

export function boardDir(root: string) {
  for (const rel of ["plan/board", "board"]) if (isDir(join(root, rel))) return join(root, rel);
  return join(root, isDir(join(root, "plan")) ? "plan/board" : "board");
}

export const boardRel = (root: string) => boardDir(root).slice(root.length + 1);
export const hasBoard = (root: string) => isDir(join(boardDir(root), "cards"));

export function loadCards(dir: string): Card[] {
  const cardsDir = join(dir, "cards");
  if (!existsSync(cardsDir)) return [];
  return readdirSync(cardsDir).flatMap((f) => {
    try {
      const path = join(cardsDir, f);
      const c = parseCard(f, readFileSync(path, "utf8"));
      if (!c) return [];
      if (!c.created || !c.updated) {
        const st = statSync(path);
        c.updated ||= iso(st.mtime);
        c.created ||= iso(st.birthtimeMs > 0 ? st.birthtime : st.mtime);
      }
      return [c];
    } catch {
      return [];
    }
  });
}

export const writeCard = (dir: string, c: Card) => atomicWrite(join(dir, "cards", c.file), serializeCard(c));

export function createCard(dir: string, input: Record<string, unknown>, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const id = nextId(cards);
  const base = applyPatch({
    id, file: "", column: "inbox", order: 0, type: "task", taskId: "", label: "", priority: "none", archived: false,
    needsYou: false, blocked: false, title: "", description: "", verifyNotes: "", howToVerify: "", options: [], recommended: "", multi: false, questions: [], answer: "",
    created: "", updated: "", history: [], agent: "", agentAt: "", related: [], coveredBy: 0, proposals: [],
  }, input);
  if (!base.title) throw new Error("title required");
  const card = stamp(null, { ...base, file: fileName(id, base.title), order: isBacklog(base.column) ? nextBacklogOrder(cards) : endOrder(cards, base.column) }, ctx);
  writeCard(dir, card);
  return card;
}

export function updateCard(dir: string, id: number, patch: Record<string, unknown>, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const old = cards.find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  let next = applyPatch(old, patch);
  if (old.archived && next.column !== old.column) assertUnarchived(old);
  if (!isBacklog(old.column) && isBacklog(next.column)) {
    next = { ...next, order: nextBacklogOrder(cards) };
  }
  const out = stamp(old, next, ctx);
  if (out !== next) writeCard(dir, out);
  if (out.column === "done" && old.column !== "done") doneCovered(dir, id, ctx);
  return out;
}

export function moveCard(dir: string, id: number, column: Column, beforeId: number | null, notes: string | undefined, ctx: Ctx, steps?: string): Card {
  const cards = loadCards(dir);
  const old = cards.find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  assertUnarchived(old);
  const changed = placeCard(cards, id, column, beforeId);
  let moved = changed.find((c) => c.id === id) ?? old;
  if (notes) moved = appendNotes(moved, notes);
  const extra: string[] = [];
  if (steps) {
    const s = addSteps(moved, steps);
    if (s !== moved) { moved = s; extra.push("verify steps added"); }
  }
  const out = stamp(old, moved, ctx, extra);
  for (const c of changed) if (c.id !== id) writeCard(dir, c);
  if (out !== moved || moved.order !== old.order) writeCard(dir, out);
  if (column === "done" && old.column !== "done") doneCovered(dir, id, ctx);
  return out;
}

// The user's answer to a question card: record it, clear the flags and move the card to done.
export function answerCard(dir: string, id: number, input: Record<string, unknown>, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const old = cards.find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  assertUnarchived(old);
  const comment = input.comment === undefined ? "" : str(input.comment, "comment", 5000).trim();
  const fmt = (picked: string[], note: string) => [...picked.map((o) => `- ${o}`), ...(picked.length && note ? [""] : []), ...(note ? [note] : [])].join("\n");
  let answer: string;
  if (old.questions.length) {
    const given = input.answers;
    if (!Array.isArray(given) || given.length !== old.questions.length) throw new Error("answer every question");
    answer = old.questions.map((q, i) => {
      const g = (given[i] ?? {}) as Record<string, unknown>;
      const picked = g.choices === undefined ? [] : cleanOptions(g.choices);
      const note = g.comment === undefined ? "" : str(g.comment, "comment", 5000).trim();
      for (const o of picked) if (q.options.length && !q.options.some((x) => optLabel(x) === o)) throw new Error(`"${o.slice(0, 40)}" is not one of the options`);
      if (!q.multi && picked.length > 1) throw new Error("choose one option per question");
      if (!picked.length && !note) throw new Error(`answer question ${i + 1}`);
      return `**${q.text}**\n${fmt(picked, note)}`;
    }).join("\n\n");
    if (comment) answer += `\n\n${comment}`;
  } else {
    const picked = input.choices === undefined ? [] : cleanOptions(input.choices);
    if (old.options.length) for (const o of picked) if (!old.options.some((x) => optLabel(x) === o)) throw new Error(`"${o.slice(0, 40)}" is not one of the options`);
    if (!old.multi && picked.length > 1) throw new Error("choose one option");
    if (!picked.length && !comment) throw new Error("choose an option or write an answer");
    answer = fmt(picked, comment);
  }
  const changed = placeCard(cards, id, "done", null);
  const next = { ...(changed.find((c) => c.id === id) ?? old), answer, needsYou: false, agent: "", agentAt: "" };
  const out = stamp(old, next, ctx);
  for (const c of changed) if (c.id !== id) writeCard(dir, c);
  writeCard(dir, out);
  return out;
}

// Undo an answer: back to inbox, flagged Needs you, answer cleared (the old one stays in history).
export function reopenCard(dir: string, id: number, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const old = cards.find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  assertUnarchived(old);
  if (!old.answer) throw new Error("invalid: card has no answer to reopen");
  const changed = placeCard(cards, id, "inbox", null);
  const next = { ...(changed.find((c) => c.id === id) ?? old), answer: "", needsYou: true };
  const out = stamp(old, next, ctx, [`previous answer: ${oneLine(old.answer)}`]);
  for (const c of changed) if (c.id !== id) writeCard(dir, c);
  writeCard(dir, out);
  return out;
}

export function convertSubtasks(dir: string, id: number, ctx: Ctx): Card {
  const old = loadCards(dir).find((c) => c.id === id);
  if (!old) throw new Error(`no card ${id}`);
  const next = { ...old, description: listToTasks(old.description) };
  const out = stamp(old, next, ctx, ["converted list to subtasks"]);
  if (out !== next) writeCard(dir, out);
  return out;
}

/* Relations. related: a two-way informational link. coveredBy: the card's work is done by another card;
   it leaves the columns, its tick boxes are copied to that card tagged (#id), and it goes to done with it.
   proposals (on the target): merges an agent may not make itself; the user accepts or rejects them. */
export const approved = (c: Pick<Card, "column">) => c.column === "todo" || c.column === "in-progress" || c.column === "verify";
// Merging must not change approval: an agent merges only within Plan or within approved work; the rest is a proposal.
export const sameApproval = (a: Card, b: Card) => approved(a) === approved(b);
export const coveredCards = (cards: Card[], id: number) => cards.filter((c) => c.coveredBy === id);
const event = (c: Card, text: string, ctx: Ctx): Card => {
  const at = iso(ctx.now ?? new Date());
  return { ...c, created: c.created || at, updated: at, history: [...c.history, { at, text: cut(oneLine(text)), by: ctx.by }].slice(-maxHistory) };
};
const tagRe = /^\(#\d{1,9}\)\s/;

// Checks a merge of `ids` into `into` would be valid. Returns the cards.
const pick = (cards: Card[], id: number) => cards.find((c) => c.id === id) ?? (() => { throw new Error(`no card ${id}`); })();

export function mergeCheck(cards: Card[], into: number, ids: number[]) {
  const get = (id: number) => pick(cards, id);
  const target = get(into);
  assertUnarchived(target);
  if (target.column === "done") throw new Error(`card ${into} is done; nothing can be merged into it`);
  if (target.coveredBy) throw new Error(`card ${into} is itself covered by #${target.coveredBy}; merge into #${target.coveredBy}`);
  if (!ids.length) throw new Error("no cards to merge");
  const sources = [...new Set(ids)].map((id) => {
    const s = get(id);
    assertUnarchived(s);
    if (id === into) throw new Error("a card cannot be merged into itself");
    if (s.column === "done") throw new Error(`card ${id} is done`);
    if (s.coveredBy) throw new Error(`card ${id} is already covered by #${s.coveredBy}`);
    return s;
  });
  return { target, sources };
}

export function mergeCards(dir: string, into: number, ids: number[], reason: string, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const { target, sources } = mergeCheck(cards, into, ids);
  const why = oneLine(reason).slice(0, 300);
  let t = target;
  for (const s of sources) {
    const lines = s.howToVerify.split("\n").filter((l) => boxRe.test(l)).map((l) => l.replace(boxRe, (_m, a, b, sp, rest) => `- [${b}]${sp || " "}${tagRe.test(rest) ? rest : `(#${s.id}) ${rest}`}`));
    t = { ...addSteps(t, lines.join("\n")), proposals: t.proposals.filter((p) => p.id !== s.id) };
    t = event(t, `merged #${s.id} ${s.title}${why ? `: ${why}` : ""}`, ctx);
    writeCard(dir, event({ ...s, coveredBy: into, proposals: [], agent: "", agentAt: "" }, `merged into #${into}${why ? `: ${why}` : ""}`, ctx));
    // what the source covered now rides with the new target
    for (const c of coveredCards(cards, s.id)) writeCard(dir, event({ ...c, coveredBy: into }, `now covered by #${into} (via #${s.id})`, ctx));
    for (const p of s.proposals) if (!t.proposals.some((x) => x.id === p.id) && p.id !== into) t = { ...t, proposals: [...t.proposals, p] };
    // a proposal to merge the source elsewhere is moot now
    for (const c of cards) if (c.id !== into && c.id !== s.id && c.proposals.some((p) => p.id === s.id)) writeCard(dir, event({ ...c, proposals: c.proposals.filter((p) => p.id !== s.id) }, `merge of #${s.id} dropped: merged into #${into}`, ctx));
  }
  writeCard(dir, t);
  return t;
}

export function unmergeCard(dir: string, id: number, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const s = cards.find((c) => c.id === id);
  if (!s) throw new Error(`no card ${id}`);
  if (!s.coveredBy) throw new Error(`card ${id} is not merged into another card`);
  const t = cards.find((c) => c.id === s.coveredBy);
  if (t) {
    const howToVerify = t.howToVerify.split("\n").filter((l) => !(boxRe.test(l) && l.match(boxRe)![4].startsWith(`(#${id}) `))).join("\n");
    writeCard(dir, event({ ...t, howToVerify }, `unmerged #${id}`, ctx));
  }
  const out = event({ ...s, coveredBy: 0 }, `unmerged from #${s.coveredBy}`, ctx);
  writeCard(dir, out);
  return out;
}

export function proposeMerge(dir: string, into: number, ids: number[], reason: string, ctx: Ctx): Card {
  const cards = loadCards(dir);
  const { target, sources } = mergeCheck(cards, into, ids);
  const why = oneLine(reason).slice(0, maxOptionLen);
  let t = target;
  for (const s of sources) {
    if (t.proposals.some((p) => p.id === s.id)) continue;
    t = event({ ...t, proposals: [...t.proposals, { id: s.id, reason: why }] }, `merge of #${s.id} proposed${why ? `: ${why}` : ""}`, ctx);
  }
  if (t !== target) writeCard(dir, t);
  return t;
}

export function rejectProposal(dir: string, into: number, id: number, ctx: Ctx): Card {
  const t = findCard(dir, into);
  if (!t.proposals.some((p) => p.id === id)) throw new Error(`no merge proposal for #${id} on card ${into}`);
  const out = event({ ...t, proposals: t.proposals.filter((p) => p.id !== id) }, `merge of #${id} rejected`, ctx);
  writeCard(dir, out);
  return out;
}

export function linkCards(dir: string, id: number, ids: number[], ctx: Ctx, unlink = false): Card {
  const cards = loadCards(dir);
  const get = (n: number) => pick(cards, n);
  let a = get(id);
  assertUnarchived(a);
  const peers = [...new Set(ids)].map((n) => {
    if (n === id) throw new Error("a card cannot be linked to itself");
    const b = get(n);
    assertUnarchived(b);
    return { id: n, card: b };
  });
  for (const { id: n, card: b } of peers) {
    if (a.related.includes(n) !== unlink) continue;
    const set = (x: number[], v: number) => (unlink ? x.filter((y) => y !== v) : [...x, v].sort((p, q) => p - q));
    a = event({ ...a, related: set(a.related, n) }, `${unlink ? "unlinked" : "linked"} #${n}`, ctx);
    writeCard(dir, event({ ...b, related: set(b.related, id) }, `${unlink ? "unlinked" : "linked"} #${id}`, ctx));
  }
  writeCard(dir, a);
  return a;
}

// Plain-text relations for `board show` and board_show. Empty when the card has none.
export function relationText(cards: Card[], c: Card): string {
  const ref = (id: number) => { const x = cards.find((y) => y.id === id); return `#${id} ${x ? `${x.title} [${x.column}]` : "(missing)"}`; };
  return [
    c.coveredBy && `Covered by: ${ref(c.coveredBy)}. Work on that card; this one goes to done with it.`,
    ...coveredCards(cards, c.id).map((x) => `Covers: ${ref(x.id)}`),
    ...c.related.map((id) => `Related: ${ref(id)}`),
    ...c.proposals.map((p) => `Merge proposed, waiting for the user: ${ref(p.id)}${p.reason ? ` (${p.reason})` : ""}`),
  ].filter(Boolean).join("\n");
}

// Covered cards follow their target into done.
function doneCovered(dir: string, id: number, ctx: Ctx) {
  for (const c of coveredCards(loadCards(dir), id)) if (!c.archived && c.column !== "done") moveCard(dir, c.id, "done", null, undefined, ctx);
}

const stop = new Set("the and for with from into that this when not are was but its has have all any one two can does".split(" "));
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !stop.has(w)));
// Open cards whose title shares most words with `title`: a duplicate hint, never a refusal.
export function similarCards(cards: Card[], title: string, self = 0, limit = 3): Card[] {
  const a = words(title);
  if (a.size < 2) return [];
  return cards.filter((c) => c.id !== self && c.column !== "done" && !c.coveredBy && !c.archived)
    .map((c) => { const b = words(c.title); const n = [...a].filter((w) => b.has(w)).length; return { c, s: n / Math.min(a.size, b.size || 1), n }; })
    .filter((x) => x.n >= 2 && x.s >= 0.6).sort((x, y) => y.s - x.s || y.c.id - x.c.id).slice(0, limit).map((x) => x.c);
}

const assertUnarchived = (c: Card) => {
  if (c.archived) throw new Error(`card ${c.id} is archived; unarchive it first`);
};

export function nextCard(cards: Card[], eligible: (card: Card) => boolean = () => true): Card | undefined {
  return cards.filter((c) => c.column === "todo" && !c.coveredBy && !c.archived && eligible(c))
    .sort((a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority) || a.order - b.order || a.id - b.id)[0];
}

export function archiveCard(dir: string, id: number, ctx: Ctx): Card {
  const old = findCard(dir, id);
  if (old.archived) return old;
  const out = stamp(old, { ...old, archived: true, agent: "", agentAt: "" }, ctx);
  writeCard(dir, out);
  return out;
}

export function unarchiveCard(dir: string, id: number, ctx: Ctx): Card {
  const old = findCard(dir, id);
  if (!old.archived) return old;
  const out = stamp(old, { ...old, archived: false }, ctx);
  writeCard(dir, out);
  return out;
}

export const AGENT_LIVE_MS = 5 * 60 * 1000;
const touchMinMs = 5000;
export const agentLabel = (s: string) => oneLine(s).slice(0, 8);

// A marker only means something while the card is in progress; elsewhere it is stale and ignored.
export const isAgentLive = (c: Pick<Card, "agent" | "agentAt" | "column">, now = new Date()) => {
  const t = Date.parse(c.agentAt);
  return c.column === "in-progress" && !!c.agent && Number.isFinite(t) && now.getTime() - t < AGENT_LIVE_MS;
};

const findCard = (dir: string, id: number) => {
  const c = loadCards(dir).find((x) => x.id === id);
  if (!c) throw new Error(`no card ${id}`);
  return c;
};

// raw keeps the full label (MCP servers); hook sessions are matched by their first 8 characters.
export function startAgent(dir: string, id: number, session: string, ctx: Ctx, raw = false): Card {
  const old = findCard(dir, id);
  assertUnarchived(old);
  if (old.column === "done") throw new Error(`card ${id} is done; move it back before starting an agent on it`);
  const agent = (raw ? oneLine(session).slice(0, 40) : agentLabel(session)) || "claude";
  const at = iso(ctx.now ?? new Date());
  const same = old.agent === agent;
  const out: Card = same
    ? { ...old, agentAt: at }
    : { ...old, agent, agentAt: at, created: old.created || at, updated: at, history: [...old.history, { at, text: "agent started", by: ctx.by }].slice(-maxHistory) };
  writeCard(dir, out);
  return out;
}

// Shared by `board start` and the MCP claim_card: todo/verify move to in-progress, in-progress is refreshed, the rest is refused.
export function claimCard(dir: string, id: number, session: string, ctx: Ctx, raw = false): Card {
  const c = findCard(dir, id);
  assertUnarchived(c);
  if (c.column === "inbox" || c.column === "planned") throw new Error(`card ${id} is not approved: it is in ${c.column}; the user moves it to todo`);
  if (c.column === "done") throw new Error(`card ${id} is done; the user moves it back before work can start`);
  if (c.column !== "in-progress") moveCard(dir, id, "in-progress", null, undefined, ctx);
  return startAgent(dir, id, session, ctx, raw);
}

export function stopAgent(dir: string, id: number, ctx: Ctx): Card {
  const old = findCard(dir, id);
  if (!old.agent) return old;
  const at = iso(ctx.now ?? new Date());
  const out: Card = { ...old, agent: "", agentAt: "", created: old.created || at, updated: at, history: [...old.history, { at, text: "agent stopped", by: ctx.by }].slice(-maxHistory) };
  writeCard(dir, out);
  return out;
}

// Heartbeat: refreshes agentAt only. Never touches updated or history, and skips writes within touchMinMs.
export function touchAgents(dir: string, session: string, now = new Date(), exact = false): number {
  const label = exact ? session : agentLabel(session);
  if (!label) return 0;
  let n = 0;
  for (const c of loadCards(dir)) {
    if (c.agent !== label || c.column !== "in-progress") continue;
    const last = Date.parse(c.agentAt);
    if (Number.isFinite(last) && now.getTime() - last < touchMinMs) continue;
    writeCard(dir, { ...c, agentAt: iso(now) });
    n++;
  }
  return n;
}

const start = "<!-- project-board:start -->";
const end = "<!-- project-board:end -->";

export const workflowBlock = (rel: string) => `${start}
## Board workflow
Work is tracked on a local kanban board (\`board\` command). Data lives in \`${rel}/\` and is gitignored.
- Visible workflow: Plan, Todo, In progress, Verify, Done. Plan combines the legacy inbox and planned card keys; new cards still use inbox storage. Blocked is a flag, not a column.
- Plan -> Todo is the user's explicit approval. Build only Todo items. The legacy storage keys \`inbox\` and \`planned\` remain accepted by existing commands and files.
- At the start of each session run \`board list todo\` and \`board list in-progress\`.
- \`board start <id>\` moves a todo card to in-progress and marks you as working on it; use it (or \`claim_card\`) before doing any work. When done, move it to verify with \`board move <id> verify --notes "what ran + result" --steps "- [ ] check one\\n- [ ] check two"\` and run \`board stop <id>\`. Notes are for what you ran and the result; anything the user should check by hand goes in How to verify as \`- [ ]\` lines (\`--steps\`).
- Only the user moves cards to done.
- When you verify a card, tick each How to verify step whose whole check you ran and saw pass on the current build (\`tick_how_to_verify\`, or \`board tick <id> <step number>...\`). Leave a step unticked if any part is unrun, blocked, reused from an older build or needs the user's judgement; a step naming the device, a car, a phone or a real browser is not met by emulation or a local render. Say in the verify note what each tick rests on. Ticking never moves the card.
- If the \`board\` MCP server is configured, use its tools instead (\`next_card\`, \`claim_card\`, \`add_note\`, \`move_to_verify\` with \`howToVerify\`, \`set_how_to_verify\`, \`tick_how_to_verify\`, \`add_card\`, \`merge_cards\`, \`link_cards\`, \`release_card\`); agents cannot move cards to todo, planned or done.
- Add new items you find with \`board add "title"\` (or \`add_card\`); they land in inbox. Use \`--needs-you\` for unsure items. Both report similar open cards: check them before adding a near-duplicate.
- One piece of work, several cards: when two cards are the same change, or the fix for your card also completes another, fold them with \`merge_cards\` (\`into\`, \`ids\`, \`reason\`; CLI \`board merge <into> <id>... --notes "reason"\`). Merged cards leave the board, their How to verify steps move to the target tagged \`(#id)\`, and they go to done with it, so verify every tagged step too. A card in a different approval state (Plan vs Todo/In progress/Verify) is not merged but proposed, and the user accepts or rejects it. Cards that only touch the same area get \`link_cards\` (\`board link\`). Never claim a merged card: work on the card that covers it.
- Always set \`type\`, \`label\` and task id (\`--task\`, \`taskId\`) on every card you create, decisions and questions included; \`--priority\` is optional. The label is the feature or area the card belongs to (\`J1979\`, \`OTA\`, \`Recorder\`); it groups cards on the board and has no order. Reuse a label already on the board when the work belongs to it; new feature work gets a new label named after the feature, and the task id starts with it (\`J1979.5\`). A label is never a status (\`Backlog\`, \`Todo\`, \`Later\`): unscheduled work is simply a card in Plan. Leave the label empty only for one-off items that fit no label.
- Plan to cards: when a plan is written or changed, every step that has no card gets one in Plan right away, with its label, the plan step in the description and a testable How to verify. Do not leave work only in plan files; the user explicitly approves work by moving cards from Plan to Todo. Before starting planned work, check \`board list\` for steps that are missing.
- Questions go on the board, not in chat. When you need a choice from the user (design option, library, scope, an open \`D#\` decision), do not ask in prose and do not guess. Create a question card with the MCP \`add_card\`: \`type\` decision, \`options\` (2 to 12 short labels, each \`"Label :: one-line reason"\`), \`recommended\` (your pick), \`multi: true\` when several can apply, and enough context in \`description\`. Never leave the choices only in the title or description: they must be \`options\`, so the user gets radio buttons or checkboxes. One card per label, not per question: when a task or plan raises several decisions at once (for one feature: a protocol detail, a UI label, a timeout, a limit), create ONE decision card with \`questions\` (a list of \`{tab, text, options, multi, recommended}\`, one entry per decision) instead of \`options\`. The board shows each as a tab named by \`tab\` (1 to 3 words) and the user answers them together. Separate decision cards are only for decisions about unrelated work. Collect the questions first, then create the card once. Then continue with unblocked work. The user answers in the board and the card moves to done; read the answer with \`board_show\` (CLI: \`board show <id>\`, Answer section) before building on it, and record it in the project's decision log. Without MCP: \`board add "question" --type decision --option "A :: why" --option "B :: why" --recommended A\` (add \`--multi\` for pick-several). A decision without options or questions is refused.
${end}
`;

export function isIgnored(gitignore: string, rel: string) {
  const parents = rel.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"));
  return gitignore.split(/\r?\n/).some((l) => parents.includes(l.trim().replace(/^\/+|\/+$/g, "")));
}

type FileSync = "appended" | "updated" | "present" | "missing" | "created";

// Put the workflow block into an agent doc. `create` makes the file when it is missing.
function syncDoc(root: string, name: string, rel: string, create: boolean, onlyIfPresent = false): FileSync {
  const p = join(root, name);
  if (!existsSync(p)) {
    if (!create || onlyIfPresent) return "missing";
    writeFileSync(p, `# ${basename(root)}\n\n${workflowBlock(rel)}`);
    return "created";
  }
  const cm = readFileSync(p, "utf8");
  const s = cm.indexOf(start);
  const e = s >= 0 ? cm.indexOf(end, s) : -1;
  if (s < 0) {
    if (onlyIfPresent) return "present";
    appendFileSync(p, `${cm.endsWith("\n") ? "" : "\n"}\n${workflowBlock(rel)}`);
    return "appended";
  }
  const next = e >= 0 ? `${cm.slice(0, s)}${workflowBlock(rel).trimEnd()}${cm.slice(e + end.length)}` : cm;
  if (next === cm) return "present";
  writeFileSync(p, next);
  return "updated";
}

// After an update: bring the marked block in a project's CLAUDE.md / AGENTS.md up to date. Never adds one.
export function refreshWorkflow(root: string): string[] {
  const rel = boardDir(root).slice(root.length + 1);
  return ["CLAUDE.md", "AGENTS.md"].filter((n) => syncDoc(root, n, rel, false, true) === "updated");
}
export type InitResult = { dir: string; gitignore: "added" | "already"; claude: FileSync; agents: FileSync };

export function initBoard(root: string): InitResult {
  const dir = boardDir(root);
  const rel = dir.slice(root.length + 1);
  mkdirSync(join(dir, "cards"), { recursive: true });
  mkdirSync(join(dir, "images"), { recursive: true });

  const giPath = join(root, ".gitignore");
  const gi = existsSync(giPath) ? readFileSync(giPath, "utf8") : "";
  let gitignore: InitResult["gitignore"] = "already";
  if (!isIgnored(gi, rel)) {
    appendFileSync(giPath, `${gi && !gi.endsWith("\n") ? "\n" : ""}${rel}/\n`);
    gitignore = "added";
  }

  const claude = syncDoc(root, "CLAUDE.md", rel, true);
  const agents = syncDoc(root, "AGENTS.md", rel, false);
  return { dir, gitignore, claude, agents };
}
