import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";
import type { FunctionSpec } from "../src/types.ts";

/** double(x) = x * 2, built purely from primitive nodes. */
const doubleFn: FunctionSpec = {
  name: "double",
  params: ["x"],
  nodes: [
    { id: "p", type: "fn.param", params: { name: "x" } },
    { id: "m", type: "mul", params: { b: 2 } },
    { id: "r", type: "fn.return", params: {} },
  ],
  edges: [
    { id: "e1", from: "p", fromPort: "out", to: "m", toPort: "a" },
    { id: "e2", from: "m", fromPort: "out", to: "r", toPort: "value" },
  ],
};

/** Recursive factorial as a node graph: fact(n) = n <= 1 ? 1 : n * fact(n-1). */
const factFn: FunctionSpec = {
  name: "fact",
  params: ["n"],
  nodes: [
    { id: "n", type: "fn.param", params: { name: "n" } },
    { id: "isBase", type: "lte", params: { b: 1 } },
    { id: "minus1", type: "sub", params: { b: 1 } },
    { id: "rec", type: "call", params: { fn: "fact" } },
    { id: "times", type: "mul", params: {} },
    { id: "branch", type: "if", params: { then: 1 } },
    { id: "r", type: "fn.return", params: {} },
  ],
  edges: [
    { id: "e1", from: "n", fromPort: "out", to: "isBase", toPort: "a" },
    { id: "e2", from: "n", fromPort: "out", to: "minus1", toPort: "a" },
    { id: "e3", from: "minus1", fromPort: "out", to: "rec", toPort: "a" },
    { id: "e4", from: "n", fromPort: "out", to: "times", toPort: "a" },
    { id: "e5", from: "rec", fromPort: "out", to: "times", toPort: "b" },
    { id: "e6", from: "isBase", fromPort: "out", to: "branch", toPort: "cond" },
    { id: "e7", from: "times", fromPort: "out", to: "branch", toPort: "else" },
    { id: "e8", from: "r", fromPort: "out", to: "r", toPort: "value" },
  ],
};
// fix the return edge (from branch, not self)
factFn.edges[7] = { id: "e8", from: "branch", fromPort: "out", to: "r", toPort: "value" };

describe("function graphs", () => {
  it("evaluates a simple subgraph function from a call node", () => {
    const e = new Engine();
    e.defineFunction(doubleFn);
    e.addNode({ id: "c", type: "call", params: { fn: "double", a: 21 } });
    expect(e.getOutput("c")).toBe(42);
  });

  it("functions are callable from expression cells", () => {
    const e = new Engine();
    e.defineFunction(doubleFn);
    e.addCell("x = double(10) + 2");
    expect(e.getOutput("x")).toBe(22);
  });

  it("supports recursion through call nodes (graph-level factorial)", () => {
    const e = new Engine();
    e.defineFunction(factFn);
    e.addCell("f10 = fact(10)");
    expect(e.getOutput("f10")).toBe(3628800);
  });

  // `if` is lazy inside function bodies (only the taken branch evaluates) —
  // that is what lets call-node recursion bottom out at its base case.
  it("too-deep recursion errors cleanly instead of hanging", () => {
    const e = new Engine();
    e.defineFunction(factFn);
    e.addCell("boom = fact(600)"); // deeper than the 512 call-depth cap
    expect(e.getError("boom")).toMatch(/call depth/i);
  });

  it("lazy recursion via expr nodes inside functions terminates correctly", () => {
    const e = new Engine();
    e.defineFunction({
      name: "fib",
      params: ["n"],
      nodes: [
        { id: "body", type: "expr", params: { code: "n < 2 ? n : fib(n - 1) + fib(n - 2)" } },
        { id: "r", type: "fn.return", params: {} },
      ],
      edges: [{ id: "e1", from: "body", fromPort: "out", to: "r", toPort: "value" }],
    });
    e.addCell("f = fib(15)");
    expect(e.getOutput("f")).toBe(610);
  });

  it("while node loops without recursion depth limits", () => {
    const e = new Engine();
    e.addNode({
      id: "loop",
      type: "while",
      params: { init: 0, cond: "state < 100000", body: "state + 1" },
    });
    expect(e.getOutput("loop")).toBe(100000);
  });

  it("while node respects maxIter", () => {
    const e = new Engine();
    e.addNode({
      id: "loop",
      type: "while",
      params: { init: 0, cond: "true", body: "state + 1", maxIter: 50 },
    });
    expect(e.getError("loop")).toMatch(/exceeded 50/);
  });

  it("redefining a function dirties dependent cells", () => {
    const e = new Engine();
    e.defineFunction(doubleFn);
    e.addCell("y = double(4)");
    expect(e.getOutput("y")).toBe(8);
    e.defineFunction({ ...doubleFn, nodes: doubleFn.nodes.map((n) => (n.id === "m" ? { ...n, params: { b: 3 } } : n)) });
    expect(e.getOutput("y")).toBe(12);
  });
});

describe("serialization", () => {
  it("toJSON/loadGraph round-trips nodes, edges, functions, and results", () => {
    const e1 = new Engine();
    e1.defineFunction(doubleFn);
    e1.addCell("a = 4");
    e1.addCell("b = double(a) + 1");
    e1.addNode({ id: "lit", type: "literal", params: { value: 7 }, position: { x: 10, y: 20 } });
    e1.flush();
    const json = JSON.parse(JSON.stringify(e1.toJSON()));

    const e2 = new Engine();
    e2.loadGraph(json);
    expect(e2.getOutput("b")).toBe(9);
    expect(e2.getNode("lit")?.position).toEqual({ x: 10, y: 20 });
    expect(e2.functionNames()).toEqual(["double"]);
  });
});
