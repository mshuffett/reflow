import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";
import type { LlmRequest } from "../src/types.ts";

/** Controllable provider: requests resolve only when the test says so. */
function makeProvider() {
  const calls: LlmRequest[] = [];
  const pending: { req: LlmRequest; resolve: (t: string) => void; reject: (e: Error) => void }[] = [];
  const provider = (req: LlmRequest): Promise<string> => {
    calls.push(req);
    return new Promise((resolve, reject) => pending.push({ req, resolve, reject }));
  };
  return { provider, calls, pending };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("llm() in cells", () => {
  it("returns null while pending, then the text once the response lands", async () => {
    const { provider, calls, pending } = makeProvider();
    const e = new Engine({ llmProvider: provider });
    e.addCell("haiku = llm('write a haiku')");
    e.addCell("display = haiku ?? '…thinking'");
    expect(e.getOutput("display")).toBe("…thinking");
    expect(calls).toEqual([{ prompt: "write a haiku", system: undefined, model: undefined }]);

    pending[0]!.resolve("silent pond / a frog leaps in / splash");
    await tick();
    expect(e.getOutput("haiku")).toBe("silent pond / a frog leaps in / splash");
    expect(e.getOutput("display")).toBe("silent pond / a frog leaps in / splash");
  });

  it("dedupes identical prompts across recomputes, re-requests when the prompt changes", async () => {
    const { provider, calls, pending } = makeProvider();
    const e = new Engine({ llmProvider: provider });
    e.addCell("topic = var('rivers')");
    e.addCell("poem = llm('poem about ' + topic)");
    e.flush();
    expect(calls.length).toBe(1);

    pending[0]!.resolve("river poem");
    await tick();
    expect(e.getOutput("poem")).toBe("river poem");
    expect(calls.length).toBe(1); // cached — completion recompute did not re-request

    e.setVariable("topic", "mountains");
    e.flush();
    expect(calls.length).toBe(2);
    expect(calls[1]!.prompt).toBe("poem about mountains");
    expect(e.getOutput("poem")).toBeNull(); // new request in flight
    pending[1]!.resolve("mountain poem");
    await tick();
    expect(e.getOutput("poem")).toBe("mountain poem");
  });

  it("passes system/model options through", async () => {
    const { provider, calls } = makeProvider();
    const e = new Engine({ llmProvider: provider });
    e.addCell("a = llm('hi', {system: 'be terse', model: 'claude-haiku-4-5'})");
    e.flush();
    expect(calls[0]).toEqual({ prompt: "hi", system: "be terse", model: "claude-haiku-4-5" });
  });

  it("provider failures surface as cell errors", async () => {
    const { provider, pending } = makeProvider();
    const e = new Engine({ llmProvider: provider });
    e.addCell("a = llm('hi')");
    e.flush();
    pending[0]!.reject(new Error("rate limited"));
    await tick();
    expect(e.getError("a")).toMatch(/llm: rate limited/);
  });

  it("errors cleanly without a provider and on bad arguments", () => {
    const e = new Engine();
    e.addCell("a = llm('hi')");
    expect(e.getError("a")).toMatch(/no LLM provider/);
    const { provider } = makeProvider();
    const e2 = new Engine({ llmProvider: provider });
    e2.addCell("b = llm(42)");
    expect(e2.getError("b")).toMatch(/prompt must be a string/);
  });
});

describe("agent() in cells", () => {
  it("returns text and applies graph edits (creates new cells) when the response lands", async () => {
    const graphs: unknown[] = [];
    const e = new Engine({
      agentProvider: (req) => {
        graphs.push(req.graph);
        return Promise.resolve({
          text: "I created total for you",
          edits: [{ op: "addCell" as const, text: "total = 6 * 7" }],
        });
      },
    });
    e.addCell("reply = agent('please add a total cell')");
    expect(e.getOutput("reply")).toBeNull(); // pending
    await tick();
    expect(e.getOutput("reply")).toBe("I created total for you");
    expect(e.getOutput("total")).toBe(42); // the agent created a live cell
    expect(graphs.length).toBe(1); // request carried the graph snapshot
  });

  it("agent errors surface on the calling cell", async () => {
    const e = new Engine({ agentProvider: () => Promise.reject(new Error("boom")) });
    e.addCell("reply = agent('hi')");
    e.flush();
    await tick();
    expect(e.getError("reply")).toMatch(/agent: boom/);
  });

  it("applyEdits updates and removes cells by name, skipping bad edits", () => {
    const e = new Engine();
    e.addCell("a = 1");
    e.addCell("b = 2");
    e.applyEdits([
      { op: "updateCell", name: "a", text: "a = 10" },
      { op: "removeCell", name: "b" },
      { op: "updateCell", name: "nope", text: "x = 1" }, // unknown name — skipped
    ]);
    expect(e.getOutput("a")).toBe(10);
    expect(e.getOutput("b")).toBeUndefined();
  });
});

describe("llm node type", () => {
  it("computes via the prompt port with loading → done status", async () => {
    const { provider, pending } = makeProvider();
    const e = new Engine({ llmProvider: provider });
    e.addNode({ id: "p", type: "literal", params: { value: "summarize this" } });
    e.addNode({ id: "ai", type: "llm", params: { system: "short" } });
    e.addEdge({ id: "e1", from: "p", fromPort: "out", to: "ai", toPort: "prompt" });
    expect(e.getOutput("ai", "status")).toBe("loading");
    expect(e.getOutput("ai")).toBeNull();
    pending[0]!.resolve("a summary");
    await tick();
    expect(e.getOutput("ai")).toBe("a summary");
    expect(e.getOutput("ai", "status")).toBe("done");
  });
});
