import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, nextCommand, props, theme } from "herdr";
import { acceptsBoardResponse, groupCards, shouldFocusBoard, validateBoardUrl } from "./board.js";

const PRIORITY = {
  none: "dim",
  low: "muted",
  medium: "accent",
  high: "working",
  urgent: "blocked",
};

function cardFrom(value) {
  return value && typeof value === "object" &&
    Number.isInteger(value.id) &&
    typeof value.title === "string" &&
    typeof value.column === "string" &&
    typeof value.order === "number"
    ? value
    : null;
}

export default class ProjectBoard extends View {
  init(_props, cx) {
    this.url = validateBoardUrl(props()?.url);
    this.cards = [];
    this.selected = null;
    this.loading = false;
    this.error = this.url ? null : "Open this tab with an explicit http://127.0.0.1:<port> URL.";
    this.handle = cx.focus_handle();
    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (shouldFocusBoard(command)) {
            this.handle.focus();
            cx.notify();
          }
        }
      });
    }
    if (this.url) this.refresh(cx);
  }

  refresh(cx) {
    if (!this.url || this.loading) return;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const response = await fetch(`${this.url}/api/cards`, {
          method: "GET",
          headers: { accept: "application/json" },
        });
        if (!acceptsBoardResponse(response, this.url)) {
          throw new Error("The board endpoint returned an unexpected response or redirect.");
        }
        const body = await response.json();
        if (!Array.isArray(body) || !body.every((item) => cardFrom(item))) {
          throw new Error("The board endpoint returned invalid card data.");
        }
        this.cards = body;
        if (!this.cards.some((card) => card.id === this.selected)) this.selected = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : "Could not load the board.";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  moveSelection(delta) {
    const groups = groupCards(this.cards);
    const cards = groups.flatMap((group) => group.cards);
    if (!cards.length) return;
    const index = cards.findIndex((card) => card.id === this.selected);
    const next = index < 0 ? 0 : (index + delta + cards.length) % cards.length;
    this.selected = cards[next].id;
  }

  render() {
    const t = theme();
    const groups = groupCards(this.cards);
    const selected = this.cards.find((card) => card.id === this.selected);
    const text = (value, size = 12) => div().text_size(size).text_color(t.foreground).child(value);
    const chip = (value, color) => div()
      .px(6).py(2).rounded(5).bg(t.hover).text_size(10).text_color(t[color] ?? t.muted).child(value);
    const cardView = (card) => v_flex()
      .id(`board-card-${card.id}`)
      .p(10)
      .gap(6)
      .rounded(7)
      .border_1()
      .border_color(card.id === this.selected ? t.accent : t.border)
      .bg(t.surface)
      .cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .on_click(() => { this.selected = this.selected === card.id ? null : card.id; })
      .child(h_flex().gap(5).items_center()
        .child(chip(`#${card.id}${card.taskId ? ` · ${card.taskId}` : ""}`, "dim"))
        .when(Boolean(card.priority && card.priority !== "none"), (el) => el.child(chip(card.priority, PRIORITY[card.priority] ?? "muted")))
        .when(Boolean(card.agent), (el) => el.child(chip(`${card.agent} working`, "working"))))
      .child(text(card.title, 13).font_medium())
      .child(h_flex().gap(5)
        .when(Boolean(card.type), (el) => el.child(chip(card.type, "muted")))
        .when(Boolean(card.label), (el) => el.child(chip(card.label, "accent")))
        .when(Boolean(card.blocked), (el) => el.child(chip("Blocked", "blocked")))
        .when(Boolean(card.needsYou), (el) => el.child(chip("Needs you", "working"))));

    return v_flex()
      .id("project-board")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .gap(12)
      .p(14)
      .bg(t.canvas)
      .text_color(t.foreground)
      .on_key_down((event, cx) => {
        if (event.key === "r" && (event.modifiers.control || event.modifiers.platform)) {
          this.refresh(cx);
          cx.stop_propagation();
        } else if (event.key === "arrowdown" || event.key === "j") {
          this.moveSelection(1);
          cx.notify();
          cx.stop_propagation();
        } else if (event.key === "arrowup" || event.key === "k") {
          this.moveSelection(-1);
          cx.notify();
          cx.stop_propagation();
        } else if (event.key === "escape") {
          this.selected = null;
          cx.notify();
        }
      })
      .child(h_flex().items_center().gap(10)
        .child(div().flex_1().text_size(17).font_semibold().text_color(t.foreground).child("Project Board"))
        .child(div().text_size(11).text_color(t.dim).child(this.url ?? "Loopback URL required"))
        .child(div().id("board-refresh").px(10).py(6).rounded(6).bg(t.raised).cursor_pointer()
          .hover((el) => el.bg(t.hover))
          .on_click((_event, cx) => this.refresh(cx))
          .child(this.loading ? "Loading…" : "Refresh · ⌘/Ctrl+R")))
      .when(Boolean(this.error), (el) => el.child(div().px(10).py(8).rounded(6).bg(t.popover).text_color(t.blocked).child(this.error)))
      .when(!this.error && this.loading && !this.cards.length, (el) =>
        el.child(div().flex_1().items_center().justify_center().text_color(t.muted).child("Loading board…")))
      .when(!this.error && !this.loading && !this.cards.length, (el) =>
        el.child(div().flex_1().items_center().justify_center().text_color(t.muted).child("No open cards.")))
      .when(Boolean(this.cards.length), (el) => el.child(h_flex().flex_1().min_h(0).min_w(0).gap(10).overflow_x_scrollbar()
        .children(groups.map(({ column, cards }) => v_flex()
          .id(`board-column-${column}`)
          .w(220)
          .flex_none()
          .min_h(0)
          .gap(8)
          .p(9)
          .rounded(9)
          .bg(t.chrome)
          .child(h_flex().items_center().justify_between()
            .child(div().font_semibold().text_size(12).text_color(t.foreground).child(column === "plan" ? "Plan" : column))
            .child(div().text_size(11).text_color(t.dim).child(String(cards.length))))
          .child(v_flex().min_h(0).flex_1().gap(7).overflow_y_scrollbar()
            .children(cards.map(cardView))))))
        .when(Boolean(selected), (row) => row.child(v_flex().id("board-detail").w(300).flex_none().min_h(0)
          .gap(10).p(12).rounded(9).bg(t.popover)
          .child(h_flex().items_center().child(div().flex_1().font_semibold().child(`#${selected.id} · ${selected.title}`))
            .child(div().id("board-detail-close").px(8).py(4).cursor_pointer().on_click(() => { this.selected = null; }).child("Close")))
          .child(text(`${selected.column} · ${selected.type}${selected.taskId ? ` · ${selected.taskId}` : ""}`))
          .when(Boolean(selected.label), (detail) => detail.child(chip(selected.label, "accent")))
          .when(Boolean(selected.priority && selected.priority !== "none"), (detail) => detail.child(text(`Priority: ${selected.priority}`)))
          .when(Boolean(selected.blocked || selected.needsYou), (detail) => detail.child(text([
            selected.blocked ? "Blocked" : "",
            selected.needsYou ? "Needs you" : "",
          ].filter(Boolean).join(" · "))))
          .when(Boolean(selected.description), (detail) => detail.child(v_flex().min_h(0).overflow_y_scrollbar().child(text(selected.description, 12))))
          .when(Boolean(selected.howToVerify), (detail) => detail.child(v_flex().min_h(0).overflow_y_scrollbar()
            .child(div().text_size(11).text_color(t.dim).child("How to verify"))
            .child(text(selected.howToVerify, 12)))))))
      .child(div().text_size(10).text_color(t.dim).child("Read only · ↑/↓ or j/k select · Esc close · ⌘/Ctrl+R refresh"));
  }
}
