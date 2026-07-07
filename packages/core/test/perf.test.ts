/** Performance characteristics. Assertions are generous (CI-safe); actual
 * numbers are logged and recorded in the README. The important invariant is
 * O(dirty): recompute cost tracks the affected subgraph, not graph size. */
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";

const CHAIN = 10_000;
const FANOUT = 10_000;

function buildChain(e: Engine, n: number): void {
  e.addNode({ id: "head", type: "variable", params: { name: "src", initial: 0, persistent: false } });
  let prev = "head";
  for (let i = 0; i < n; i++) {
    const id = `n${i}`;
    e.addNode({ id, type: "add", params: { b: 1 } });
    e.addEdge({ id: `e${i}`, from: prev, fromPort: "out", to: id, toPort: "a" });
    prev = id;
  }
}

describe("performance", () => {
  it(`deep chain: full update through ${CHAIN} nodes`, () => {
    const e = new Engine();
    const t0 = performance.now();
    buildChain(e, CHAIN);
    const tBuild = performance.now() - t0;

    e.flush(); // initial evaluation
    expect(e.getOutput(`n${CHAIN - 1}`)).toBe(CHAIN);

    const t1 = performance.now();
    e.setVariable("src", 100);
    e.flush();
    const tUpdate = performance.now() - t1;
    expect(e.getOutput(`n${CHAIN - 1}`)).toBe(CHAIN + 100);

    const rate = Math.round(CHAIN / (tUpdate / 1000));
    console.log(
      `[perf] chain build=${tBuild.toFixed(1)}ms initial+update of ${CHAIN} nodes: update=${tUpdate.toFixed(1)}ms (${rate.toLocaleString()} node updates/sec)`,
    );
    expect(tUpdate).toBeLessThan(2000); // generous CI bound; typically ~10-40ms
  });

  it(`wide fanout: one variable feeding ${FANOUT} nodes`, () => {
    const e = new Engine();
    e.addNode({ id: "head", type: "variable", params: { name: "w", initial: 1, persistent: false } });
    for (let i = 0; i < FANOUT; i++) {
      e.addNode({ id: `f${i}`, type: "mul", params: { b: i } });
      e.addEdge({ id: `e${i}`, from: "head", fromPort: "out", to: `f${i}`, toPort: "a" });
    }
    e.flush();
    const t = performance.now();
    e.setVariable("w", 3);
    e.flush();
    const ms = performance.now() - t;
    expect(e.getOutput(`f${FANOUT - 1}`)).toBe(3 * (FANOUT - 1));
    console.log(`[perf] fanout update of ${FANOUT} nodes: ${ms.toFixed(1)}ms`);
    expect(ms).toBeLessThan(2000);
  });

  it("recompute is O(dirty): mid-chain edits touch only downstream nodes", () => {
    const e = new Engine();
    buildChain(e, 2000);
    e.flush();
    const before = e.stats.computes;
    // bump the +1 increment of the node 75% down the chain to +2
    e.updateNodeParams("n1500", { b: 2 });
    e.flush();
    const recomputed = e.stats.computes - before;
    // n1500 plus its 499 descendants — nothing upstream
    expect(recomputed).toBe(500);
    expect(e.getOutput("n1999")).toBe(2001);
  });

  it("unchanged-value pruning stops propagation immediately", () => {
    const e = new Engine();
    buildChain(e, 2000);
    e.flush();
    const before = e.stats.computes;
    e.setVariable("src", 0); // same value → store suppresses; nothing recomputes
    e.flush();
    expect(e.stats.computes - before).toBe(0);
  });

  it("expression-cell chain also updates incrementally", () => {
    const e = new Engine();
    const N = 2000;
    e.addCell("c0 = var(0)");
    for (let i = 1; i < N; i++) e.addCell(`c${i} = c${i - 1} + 1`);
    e.flush();
    expect(e.getOutput(`c${N - 1}`)).toBe(N - 1);
    const t = performance.now();
    e.setVariable("c0", 50);
    e.flush();
    const ms = performance.now() - t;
    expect(e.getOutput(`c${N - 1}`)).toBe(N - 1 + 50);
    console.log(`[perf] expr-cell chain update of ${N} cells: ${ms.toFixed(1)}ms`);
    expect(ms).toBeLessThan(2000);
  });
});
