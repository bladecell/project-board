import { describe, expect, test } from "bun:test";
import { groupCards, validateBoardUrl, acceptsBoardResponse, shouldFocusBoard } from "./board.js";

const card = (id, column, extra = {}) => ({
  id,
  column,
  archived: false,
  coveredBy: 0,
  order: id,
  ...extra,
});

describe("groupCards", () => {
  test("combines legacy Plan columns and excludes archived and merged cards", () => {
    const groups = groupCards([
      card(4, "planned"),
      card(2, "inbox"),
      card(3, "todo", { archived: true }),
      card(5, "verify", { coveredBy: 2 }),
      card(1, "todo"),
    ]);

    expect(groups.map(({ column, cards }) => [column, cards.map(({ id }) => id)])).toEqual([
      ["plan", [2, 4]],
      ["todo", [1]],
      ["in-progress", []],
      ["verify", []],
      ["done", []],
    ]);
  });
});

describe("validateBoardUrl", () => {
  test("accepts only explicit plain HTTP loopback origins", () => {
    expect(validateBoardUrl("http://127.0.0.1:4747")).toBe("http://127.0.0.1:4747");
    expect(validateBoardUrl("https://127.0.0.1:4747")).toBeNull();
    expect(validateBoardUrl("http://192.168.1.3:4747")).toBeNull();
    expect(validateBoardUrl("http://localhost:4747/path")).toBeNull();
    expect(validateBoardUrl("http://user@localhost:4747")).toBeNull();
  });

  test("accepts only same-origin successful API responses", () => {
    const url = "http://127.0.0.1:4747";
    expect(acceptsBoardResponse({ status: 200, redirected: false, url: `${url}/api/cards` }, url)).toBe(true);
    expect(acceptsBoardResponse({ status: 302, url: `${url}/api/cards` }, url)).toBe(false);
    expect(acceptsBoardResponse({ status: 200, redirected: false, url: "http://example.org/api/cards" }, url)).toBe(false);
  });
});

describe("shouldFocusBoard", () => {
  test("focuses only for Herdr's focus command", () => {
    expect(shouldFocusBoard("focus")).toBe(true);
    expect(shouldFocusBoard("refresh")).toBe(false);
    expect(shouldFocusBoard(null)).toBe(false);
  });
});
