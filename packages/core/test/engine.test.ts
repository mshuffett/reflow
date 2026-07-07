import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";

const lit = (id: string, value: unknown) => ({ id, type: "literal", params: { value } });

describe("engine: primitive nodes and edges", () => {
  it("computes through explicit edges", () => {
    const e = new Engine();
    e.addNode(lit("a", 2));
    e.addNode(lit("b", 3));
    e.addNode({ id: "sum", type: "add", params: {} });
    e.addEdge({ id: "e1", from: "a", fromPort: "out", to: "sum", toPort: "a" });
    e.addEdge({ id: "e2", from: "b", fromPort: "out", to: "sum", toPort: "b" });
    expect(e.getOutput("sum")).toBe(5);
  });

  it("falls back to params for unconnected ports", () => {
    const e = new Engine();
    e.addNode({ id: "n", type: "mul", params: { a: 6, b: 7 } });
    expect(e.getOutput("n")).toBe(42);
  });

  it("updates propagate incrementally", () => {
    const e = new Engine();
    e.addNode(lit("a", 1));
    e.addNode({ id: "double", type: "mul", params: { b: 2 } });
    e.addNode({ id: "plus10", type: "add", params: { b: 10 } });
    e.addEdge({ id: "e1", from: "a", fromPort: "out", to: "double", toPort: "a" });
    e.addEdge({ id: "e2", from: "double", fromPort: "out", to: "plus10", toPort: "a" });
    expect(e.getOutput("plus10")).toBe(12);
    e.updateNodeParams("a", { value: 5 });
    expect(e.getOutput("plus10")).toBe(20);
  });

  it("only recomputes the affected subgraph", () => {
    const e = new Engine();
    e.addNode(lit("a", 1));
    e.addNode(lit("b", 100));
    e.addNode({ id: "fromA", type: "add", params: { b: 1 } });
    e.addNode({ id: "fromB", type: "add", params: { b: 1 } });
    e.addEdge({ id: "e1", from: "a", fromPort: "out", to: "fromA", toPort: "a" });
    e.addEdge({ id: "e2", from: "b", fromPort: "out", to: "fromB", toPort: "a" });
    e.flush();
    const before = e.stats.computes;
    e.updateNodeParams("a", { value: 2 });
    e.flush();
    // only 'a' and 'fromA' recompute — the b branch is untouched
    expect(e.stats.computes - before).toBe(2);
    expect(e.getOutput("fromB")).toBe(101);
  });

  it("prunes propagation when a recomputed value is unchanged", () => {
    const e = new Engine();
    e.addNode(lit("a", 5));
    e.addNode({ id: "clamp", type: "if", params: { then: 1, else: 0 } });
    e.addNode({ id: "down", type: "add", params: { b: 0 } });
    e.addEdge({ id: "e1", from: "a", fromPort: "out", to: "clamp", toPort: "cond" });
    e.addEdge({ id: "e2", from: "clamp", fromPort: "out", to: "down", toPort: "a" });
    expect(e.getOutput("down")).toBe(1);
    const before = e.stats.computes;
    e.updateNodeParams("a", { value: 7 }); // still truthy → clamp output unchanged
    e.flush();
    expect(e.stats.computes - before).toBe(2); // a + clamp recompute, 'down' pruned
  });

  it("errors propagate to downstream nodes", () => {
    const e = new Engine();
    e.addNode(lit("s", "oops"));
    e.addNode({ id: "bad", type: "add", params: { b: 1 } });
    e.addNode({ id: "after", type: "add", params: { b: 1 } });
    e.addEdge({ id: "e1", from: "s", fromPort: "out", to: "bad", toPort: "a" });
    e.addEdge({ id: "e2", from: "bad", fromPort: "out", to: "after", toPort: "a" });
    expect(e.getError("bad")).toMatch(/must be a number/);
    expect(e.getError("after")).toMatch(/input 'a'/);
    // fixing upstream clears downstream errors
    e.updateNodeParams("s", { value: 10 });
    expect(e.getError("after")).toBeNull();
    expect(e.getOutput("after")).toBe(12);
  });

  it("removing nodes and edges recovers cleanly", () => {
    const e = new Engine();
    e.addNode(lit("a", 1));
    e.addNode({ id: "n", type: "add", params: { b: 1 } });
    e.addEdge({ id: "e1", from: "a", fromPort: "out", to: "n", toPort: "a" });
    expect(e.getOutput("n")).toBe(2);
    e.removeEdge("e1");
    expect(e.getError("n")).toMatch(/must be a number/); // port now undefined
    e.updateNodeParams("n", { a: 41 });
    expect(e.getOutput("n")).toBe(42);
    e.removeNode("a");
    expect(e.getOutput("n")).toBe(42);
  });
});

describe("engine: expression cells (notebook)", () => {
  it("cells reference each other by name and update reactively", () => {
    const e = new Engine();
    e.addCell("price = 10");
    const qty = e.addCell("qty = 3");
    e.addCell("total = price * qty");
    e.addCell("label = 'Total: ' + total");
    expect(e.getOutput("total")).toBe(30);
    expect(e.getOutput("label")).toBe("Total: 30");
    e.updateCell(qty, "qty = 5");
    expect(e.getOutput("label")).toBe("Total: 50");
  });

  it("cells can be defined in any order (forward references)", () => {
    const e = new Engine();
    e.addCell("total = price * 2");
    expect(e.getError("total")).toMatch(/'price' is not defined/);
    e.addCell("price = 21");
    expect(e.getOutput("total")).toBe(42);
  });

  it("renaming a cell re-resolves dependents", () => {
    const e = new Engine();
    const a = e.addCell("a = 1");
    e.addCell("b = a + 1");
    expect(e.getOutput("b")).toBe(2);
    e.updateCell(a, "z = 1");
    expect(e.getError("b")).toMatch(/'a' is not defined/);
    e.updateCell(a, "a = 10");
    expect(e.getOutput("b")).toBe(11);
  });

  it("detects cycles and recovers when broken", () => {
    const e = new Engine();
    const a = e.addCell("a = b + 1");
    e.addCell("b = a + 1");
    expect(e.getError("a")).toMatch(/[Cc]ycle/);
    expect(e.getError("b")).toMatch(/[Cc]ycle/);
    e.updateCell(a, "a = 1");
    expect(e.getOutput("a")).toBe(1);
    expect(e.getOutput("b")).toBe(2);
  });

  it("parse errors surface on the cell, not the engine", () => {
    const e = new Engine();
    const id = e.addCell("broken = 1 +");
    expect(e.getError(id)).toMatch(/Unexpected/);
    e.updateCell(id, "broken = 1 + 1");
    expect(e.getOutput(id)).toBe(2);
  });

  it("recursive lambda cells work (late-bound self-reference)", () => {
    const e = new Engine();
    e.addCell("fact = n => n <= 1 ? 1 : n * fact(n - 1)");
    e.addCell("answer = fact(10)");
    expect(e.getOutput("answer")).toBe(3628800);
  });

  it("editing a lambda-only (deferred) dependency updates callers", () => {
    const e = new Engine();
    const helper = e.addCell("helper = x => x * 2");
    e.addCell("results = map([1, 2, 3], x => helper(x))");
    expect(e.getOutput("results")).toEqual([2, 4, 6]);
    e.updateCell(helper, "helper = x => x * 10");
    expect(e.getOutput("results")).toEqual([10, 20, 30]);
  });

  it("deferred deps self-heal regardless of definition order", () => {
    const e = new Engine();
    e.addCell("results = map([1, 2], x => later(x))");
    expect(e.getError("results")).toMatch(/'later' is not defined/);
    e.addCell("later = x => x + 100");
    expect(e.getOutput("results")).toEqual([101, 102]);
  });

  it("cells can shadow stdlib names", () => {
    const e = new Engine();
    e.addCell("len = 99");
    e.addCell("x = len");
    expect(e.getOutput("x")).toBe(99);
  });

  it("onChange emits the changed set once per flush", () => {
    const e = new Engine();
    e.addCell("a = 1");
    e.addCell("b = a * 2");
    e.flush();
    const batches: Set<string>[] = [];
    e.onChange((changed) => batches.push(new Set(changed)));
    const aId = e.nodeIds().find((id) => e.getNode(id)?.name === "a")!;
    e.updateCell(aId, "a = 2");
    e.flush();
    expect(batches.length).toBe(1);
    expect(batches[0]!.size).toBe(2);
  });
});

describe("engine: variables", () => {
  it("var() cells declare ephemeral variables; set() reactively updates dependents", () => {
    const e = new Engine();
    e.addCell("count = var(0)");
    e.addCell("doubled = count * 2");
    expect(e.getOutput("doubled")).toBe(0);
    e.setVariable("count", 21);
    expect(e.getOutput("doubled")).toBe(42);
  });

  it("dispatching set actions updates variables (with and without payload)", () => {
    const e = new Engine();
    e.addCell("name = var('')");
    e.addCell("greeting = 'Hello ' + name");
    e.dispatch({ __action: "set", name: "name", value: "Ada", hasValue: true });
    expect(e.getOutput("greeting")).toBe("Hello Ada");
    e.dispatch({ __action: "set", name: "name", hasValue: false }, "Grace");
    expect(e.getOutput("greeting")).toBe("Hello Grace");
  });

  it("variable node type declares and reads", () => {
    const e = new Engine();
    e.addNode({ id: "v", type: "variable", params: { name: "speed", initial: 10, persistent: false } });
    e.addNode({ id: "d", type: "mul", params: { b: 2 } });
    e.addEdge({ id: "e1", from: "v", fromPort: "out", to: "d", toPort: "a" });
    expect(e.getOutput("d")).toBe(20);
    e.setVariable("speed", 15);
    expect(e.getOutput("d")).toBe(30);
  });

  it("cells referencing a variable set later resolve once it exists", () => {
    const e = new Engine();
    e.addCell("msg = 'v=' + v");
    expect(e.getError("msg")).toMatch(/'v' is not defined/);
    e.setVariable("v", 7);
    expect(e.getOutput("msg")).toBe("v=7");
  });
});
