/** Non-trivial programs written IN the Reflow language, verified against
 * independent plain-JS reference implementations. These are the Turing-
 * completeness and robustness proof for the backend. */
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";
import type { UiSpec } from "../src/stdlib.ts";

describe("recursion programs", () => {
  it("recursive fibonacci via lambda cells", () => {
    const e = new Engine();
    e.addCell("fib = n => n < 2 ? n : fib(n - 1) + fib(n - 2)");
    e.addCell("f20 = fib(20)");
    expect(e.getOutput("f20")).toBe(6765);
  });

  it("ackermann(2, 3) — nested recursion", () => {
    const e = new Engine();
    e.addCell("ack = (m, n) => m == 0 ? n + 1 : n == 0 ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1))");
    e.addCell("a23 = ack(2, 3)");
    expect(e.getOutput("a23")).toBe(9);
  });

  it("mutual recursion between cells", () => {
    const e = new Engine();
    e.addCell("isEven = n => n == 0 ? true : isOdd(n - 1)");
    e.addCell("isOdd = n => n == 0 ? false : isEven(n - 1)");
    e.addCell("check = [isEven(10), isOdd(7), isEven(3)]");
    expect(e.getOutput("check")).toEqual([true, true, false]);
  });
});

describe("Turing machine simulator (in-language, vs JS reference)", () => {
  // 3-state, 2-symbol machine table. The test does not rely on remembered
  // busy-beaver constants: the same table drives a plain-JS reference and
  // the in-language simulator, and the results must agree exactly.
  const RULES: Record<string, { write: number; move: number; next: string }> = {
    "A,0": { write: 1, move: 1, next: "B" },
    "A,1": { write: 1, move: -1, next: "C" },
    "B,0": { write: 1, move: -1, next: "A" },
    "B,1": { write: 1, move: 1, next: "B" },
    "C,0": { write: 1, move: -1, next: "B" },
    "C,1": { write: 1, move: 1, next: "H" },
  };

  function referenceTM(maxSteps = 10_000): { ones: number; steps: number; tape: Record<string, number> } {
    const tape: Record<string, number> = {};
    let pos = 0;
    let state = "A";
    let steps = 0;
    while (state !== "H") {
      const sym = tape[String(pos)] ?? 0;
      const rule = RULES[`${state},${sym}`]!;
      tape[String(pos)] = rule.write;
      pos += rule.move;
      state = rule.next;
      steps++;
      if (steps > maxSteps) throw new Error("reference TM did not halt");
    }
    const ones = Object.values(tape).filter((v) => v === 1).length;
    return { ones, steps, tape };
  }

  it("runs the machine to halt and matches the reference exactly", () => {
    const e = new Engine();
    e.addCell(`rules = ${JSON.stringify(RULES)}`);
    e.addCell(
      "tmStep = s => ((rule) => {tape: assoc(s.tape, str(s.pos), rule.write), pos: s.pos + rule.move, state: rule.next, steps: s.steps + 1})(rules[s.state + ',' + get(s.tape, str(s.pos), 0)])",
    );
    e.addCell(
      "final = while({tape: {}, pos: 0, state: 'A', steps: 0}, s => s.state != 'H', s => tmStep(s), 100000)",
    );
    e.addCell("ones = len(filter(values(final.tape), v => v == 1))");
    e.addCell("steps = final.steps");

    const ref = referenceTM();
    expect(e.getError("final")).toBeNull();
    expect(e.getOutput("steps")).toBe(ref.steps);
    expect(e.getOutput("ones")).toBe(ref.ones);
    expect((e.getOutput("final") as { tape: Record<string, number> }).tape).toEqual(ref.tape);
    // sanity: this is a real computation, not a one-step toy
    expect(ref.steps).toBeGreaterThan(10);
  });

  it("the same machine runs via the while NODE in node mode", () => {
    const e = new Engine();
    e.addCell(`rules = ${JSON.stringify(RULES)}`);
    e.defineFunction({
      name: "tmStep",
      params: ["s"],
      nodes: [
        {
          id: "body",
          type: "expr",
          params: {
            code: "((rule) => {tape: assoc(s.tape, str(s.pos), rule.write), pos: s.pos + rule.move, state: rule.next, steps: s.steps + 1})(get({'A,0': {write: 1, move: 1, next: 'B'}, 'A,1': {write: 1, move: -1, next: 'C'}, 'B,0': {write: 1, move: -1, next: 'A'}, 'B,1': {write: 1, move: 1, next: 'B'}, 'C,0': {write: 1, move: -1, next: 'B'}, 'C,1': {write: 1, move: 1, next: 'H'}}, s.state + ',' + get(s.tape, str(s.pos), 0)))",
          },
        },
        { id: "r", type: "fn.return", params: {} },
      ],
      edges: [{ id: "e1", from: "body", fromPort: "out", to: "r", toPort: "value" }],
    });
    e.addNode({ id: "init", type: "literal", params: { value: { tape: {}, pos: 0, state: "A", steps: 0 } } });
    e.addNode({
      id: "run",
      type: "while",
      params: { cond: "state.state != 'H'", body: "tmStep(state)", maxIter: 100000 },
    });
    e.addEdge({ id: "e1", from: "init", fromPort: "out", to: "run", toPort: "init" });

    const ref = referenceTM();
    const out = e.getOutput("run") as { steps: number; tape: Record<string, number> };
    expect(e.getError("run")).toBeNull();
    expect(out.steps).toBe(ref.steps);
    expect(out.tape).toEqual(ref.tape);
  });
});

describe("Rule 110 cellular automaton (in-language, vs JS reference)", () => {
  const WIDTH = 64;
  const GENS = 50;

  function referenceRule110(width: number, gens: number): number[] {
    let row: number[] = Array.from({ length: width }, (_, i) => (i === width - 1 ? 1 : 0));
    for (let g = 0; g < gens; g++) {
      row = row.map((_, i) => {
        const l = i > 0 ? row[i - 1]! : 0;
        const c = row[i]!;
        const r = i < width - 1 ? row[i + 1]! : 0;
        return (110 >> (l * 4 + c * 2 + r)) & 1;
      });
    }
    return row;
  }

  it("evolves 50 generations and matches the reference row exactly", () => {
    const e = new Engine();
    e.addCell(`width = ${WIDTH}`);
    e.addCell("initRow = map(range(width), i => i == width - 1 ? 1 : 0)");
    e.addCell(
      "nextRow = row => map(range(len(row)), i => floor(110 / 2 ** ((i > 0 ? row[i-1] : 0) * 4 + row[i] * 2 + (i < len(row) - 1 ? row[i+1] : 0))) % 2)",
    );
    e.addCell(`final = while({row: initRow, g: 0}, s => s.g < ${GENS}, s => {row: nextRow(s.row), g: s.g + 1}).row`);

    expect(e.getError("final")).toBeNull();
    expect(e.getOutput("final")).toEqual(referenceRule110(WIDTH, GENS));
  });

  it("is reactive end-to-end: changing the width cell recomputes the automaton", () => {
    const e = new Engine();
    const w = e.addCell("width = 16");
    e.addCell("initRow = map(range(width), i => i == width - 1 ? 1 : 0)");
    e.addCell(
      "nextRow = row => map(range(len(row)), i => floor(110 / 2 ** ((i > 0 ? row[i-1] : 0) * 4 + row[i] * 2 + (i < len(row) - 1 ? row[i+1] : 0))) % 2)",
    );
    e.addCell("final = while({row: initRow, g: 0}, s => s.g < 8, s => {row: nextRow(s.row), g: s.g + 1}).row");
    expect(e.getOutput("final")).toEqual(referenceRule110(16, 8));
    e.updateCell(w, "width = 24");
    expect(e.getOutput("final")).toEqual(referenceRule110(24, 8));
  });
});

describe("notebook app: reactive counter with a rendered view", () => {
  it("view spec updates when actions are dispatched", () => {
    const e = new Engine();
    e.addCell("count = var(0)");
    e.addCell("doubled = count * 2");
    e.addCell(
      "view = ui.column(ui.h1('Counter'), ui.text('Count: ' + count + ' (doubled: ' + doubled + ')'), ui.button('Increment', set('count', count + 1)))",
    );

    let view = e.getOutput("view") as UiSpec;
    expect(view.__ui).toBe("column");
    expect(view.children[1]!.props["value"]).toBe("Count: 0 (doubled: 0)");

    // click the button: dispatch its action, view rebuilds reactively
    const button = view.children[2]!;
    e.dispatch(button.props["action"]);
    view = e.getOutput("view") as UiSpec;
    expect(view.children[1]!.props["value"]).toBe("Count: 1 (doubled: 2)");

    // click again — the new spec carries the NEXT precomputed value
    e.dispatch((view.children[2]!).props["action"]);
    view = e.getOutput("view") as UiSpec;
    expect(view.children[1]!.props["value"]).toBe("Count: 2 (doubled: 4)");
  });

  it("input actions use the event payload", () => {
    const e = new Engine();
    e.addCell("name = var('world')");
    e.addCell("view = ui.column(ui.input(name, set('name')), ui.text('Hello, ' + name + '!'))");
    let view = e.getOutput("view") as UiSpec;
    e.dispatch(view.children[0]!.props["action"], "Reflow");
    view = e.getOutput("view") as UiSpec;
    expect(view.children[1]!.props["value"]).toBe("Hello, Reflow!");
  });
});
