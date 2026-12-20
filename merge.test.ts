import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { boardDir, createCard, initBoard, linkCards, loadCards, mergeCards, moveCard, proposeMerge, rejectProposal, setSteps, similarCards, unmergeCard, updateCard } from "./lib";

let root: string, dir: string;
const cli = { by: "cli" as const };
const card = (id: number) => loadCards(dir).find((c) => c.id === id)!;
const mk = (title: string, column = "inbox", steps = "") => {
  const c = createCard(dir, { title, column }, cli);
  if (steps) setSteps(dir, c.id, steps, cli);
  return c.id;
};
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "merge-test-")); initBoard(root); dir = boardDir(root); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("merge", () => {
  test("covers the source, copies its tick boxes tagged, and records history on both", () => {
    const a = mk("A", "todo", "- [ ] a1"), b = mk("B", "todo", "- [ ] b1\n- [x] b2\nprose");
    mergeCards(dir, a, [b], "same fix", cli);
    expect(card(b).coveredBy).toBe(a);
    expect(card(a).howToVerify).toBe("- [ ] a1\n- [ ] (#2) b1\n- [x] (#2) b2");
    expect(card(a).history.at(-1)!.text).toBe("merged #2 B: same fix");
    expect(card(b).history.at(-1)!.text).toBe("merged into #1: same fix");
  });
  test("refuses self, done, already covered, and a covered or done target", () => {
    const a = mk("A"), b = mk("B"), c = mk("C"), d = mk("D", "done");
    expect(() => mergeCards(dir, a, [a], "", cli)).toThrow("itself");
    expect(() => mergeCards(dir, a, [d], "", cli)).toThrow("done");
    expect(() => mergeCards(dir, d, [a], "", cli)).toThrow("done");
    mergeCards(dir, a, [b], "", cli);
    expect(() => mergeCards(dir, c, [b], "", cli)).toThrow("already covered by #1");
    expect(() => mergeCards(dir, b, [c], "", cli)).toThrow("merge into #1");
    expect(() => mergeCards(dir, a, [99], "", cli)).toThrow("no card 99");
  });
  test("merging a card that covers others moves them along", () => {
    const a = mk("A"), b = mk("B"), c = mk("C", "inbox", "- [ ] c1");
    mergeCards(dir, b, [c], "", cli);
    mergeCards(dir, a, [b], "", cli);
    expect(card(c).coveredBy).toBe(a);
    expect(card(a).howToVerify).toBe("- [ ] (#3) c1");
  });
  test("unmerge restores the card and removes its tagged steps from the target", () => {
    const a = mk("A", "todo", "- [ ] a1"), b = mk("B", "todo", "- [ ] b1");
    mergeCards(dir, a, [b], "", cli);
    unmergeCard(dir, b, cli);
    expect(card(b).coveredBy).toBe(0);
    expect(card(a).howToVerify).toBe("- [ ] a1");
    expect(() => unmergeCard(dir, b, cli)).toThrow("not merged");
  });
  test("covered cards go to done with the target, by move or by edit", () => {
    const a = mk("A", "verify"), b = mk("B", "todo"), c = mk("C", "verify"), d = mk("D", "inbox");
    mergeCards(dir, a, [b], "", cli);
    mergeCards(dir, c, [d], "", cli);
    moveCard(dir, a, "done", null, undefined, cli);
    expect(card(b).column).toBe("done");
    updateCard(dir, c, { column: "done" }, cli);
    expect(card(d).column).toBe("done");
  });
});

describe("proposals and links", () => {
  test("propose, then reject; merging drops the proposal", () => {
    const a = mk("A", "todo"), b = mk("B"), c = mk("C");
    proposeMerge(dir, a, [b, c], "overlap", cli);
    proposeMerge(dir, a, [b], "again", cli);
    expect(card(a).proposals).toEqual([{ id: b, reason: "overlap" }, { id: c, reason: "overlap" }]);
    rejectProposal(dir, a, b, cli);
    expect(card(a).proposals.map((p) => p.id)).toEqual([c]);
    mergeCards(dir, a, [c], "", cli);
    expect(card(a).proposals).toEqual([]);
    expect(() => rejectProposal(dir, a, c, cli)).toThrow("no merge proposal");
  });
  test("merging a card drops proposals to merge it elsewhere", () => {
    const a = mk("A"), b = mk("B"), c = mk("C");
    proposeMerge(dir, a, [c], "", cli);
    mergeCards(dir, b, [c], "", cli);
    expect(card(a).proposals).toEqual([]);
  });
  test("links are two-way and unlink removes both sides", () => {
    const a = mk("A"), b = mk("B"), c = mk("C");
    linkCards(dir, a, [b, c], cli);
    expect([card(a).related, card(b).related, card(c).related]).toEqual([[b, c], [a], [a]]);
    linkCards(dir, a, [b], cli);
    expect(card(a).history.filter((h) => h.text === `linked #${b}`).length).toBe(1);
    linkCards(dir, b, [a], cli, true);
    expect([card(a).related, card(b).related]).toEqual([[c], []]);
    expect(() => linkCards(dir, a, [a], cli)).toThrow("itself");
  });
  test("similarCards finds open cards sharing most title words", () => {
    mk("J1979: mode 06 on-board monitoring test results");
    mk("ISO-TP: short consecutive frame aborts the message");
    mk("J1979 mode 06 monitoring results", "done");
    const hits = similarCards(loadCards(dir), "Mode 06 monitoring test results parsing");
    expect(hits.map((c) => c.id)).toEqual([1]);
    expect(similarCards(loadCards(dir), "Fix it")).toEqual([]);
  });
});
