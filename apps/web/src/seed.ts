import type { Engine } from "@reflow/core";

/** Demo program: a counter app showing ephemeral (count) vs persistent (best)
 * variables, a derived cell, and a live React view. */
export function seedGraph(e: Engine): void {
  e.addCell("count = var(0)", { id: "c_count", position: { x: 40, y: 60 } });
  e.addCell("best = pvar(0)", { id: "c_best", position: { x: 40, y: 220 } });
  e.addCell("doubled = count * 2", { id: "c_doubled", position: { x: 360, y: 60 } });
  e.addCell(
    [
      "view = ui.column(",
      "  ui.h1('Counter'),",
      "  ui.text('Count: ' + count, {testid: 'count-text'}),",
      "  ui.text('Doubled: ' + doubled, {testid: 'doubled-text'}),",
      "  ui.text('Best: ' + best, {testid: 'best-text'}),",
      "  ui.row(",
      "    ui.button('-1', set('count', count - 1), {testid: 'dec'}),",
      "    ui.button('+1', set('count', count + 1), {testid: 'inc'}),",
      "    ui.button('Save best', set('best', count > best ? count : best), {testid: 'save-best'})",
      "  )",
      ")",
    ].join("\n"),
    { id: "c_view", position: { x: 360, y: 220 } },
  );
}
