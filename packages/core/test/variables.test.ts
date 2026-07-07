import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";
import { FileAdapter } from "../src/persistence/file.ts";
import { MemoryAdapter, VariableStore } from "../src/variables.ts";

describe("VariableStore", () => {
  it("ephemeral variables do not survive a new store", () => {
    const adapter = new MemoryAdapter();
    const s1 = new VariableStore(adapter);
    s1.declare("temp", 1, false);
    s1.set("temp", 99);
    s1.flushSave();
    const s2 = new VariableStore(adapter);
    s2.declare("temp", 1, false);
    expect(s2.get("temp")).toBe(1);
  });

  it("persistent variables auto-load their saved value over the initial", () => {
    const adapter = new MemoryAdapter();
    const s1 = new VariableStore(adapter);
    s1.declare("highScore", 0, true);
    s1.set("highScore", 12345);
    s1.flushSave();
    const s2 = new VariableStore(adapter);
    s2.declare("highScore", 0, true);
    expect(s2.get("highScore")).toBe(12345);
  });

  it("writes are debounced but flushSave forces them", async () => {
    const adapter = new MemoryAdapter();
    const s = new VariableStore(adapter, 10);
    s.declare("x", 0, true);
    s.set("x", 1);
    expect(adapter.data["x"]).toBeUndefined(); // not yet saved
    await new Promise((r) => setTimeout(r, 30));
    expect(adapter.data["x"]).toBe(1); // debounce fired
    s.set("x", 2);
    s.flushSave();
    expect(adapter.data["x"]).toBe(2);
  });

  it("flipping a variable to persistent starts saving it", () => {
    const adapter = new MemoryAdapter();
    const s = new VariableStore(adapter);
    s.declare("v", 5, false);
    s.declare("v", 5, true); // redeclare as persistent
    s.flushSave();
    expect(adapter.data["v"]).toBe(5);
  });
});

describe("FileAdapter persistence", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("round-trips persistent variables through a real file", () => {
    dir = mkdtempSync(join(tmpdir(), "reflow-"));
    const path = join(dir, "vars.json");

    const e1 = new Engine({ adapter: new FileAdapter(path) });
    e1.addCell("highScore = pvar(0)");
    e1.addCell("attempts = var(0)"); // ephemeral
    e1.setVariable("highScore", 777);
    e1.setVariable("attempts", 3);
    e1.flushPersistence();

    const onDisk = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(onDisk).toEqual({ highScore: 777 }); // ephemeral never touches disk

    // A fresh engine (new process, same file) restores the persistent value.
    const e2 = new Engine({ adapter: new FileAdapter(path) });
    e2.addCell("highScore = pvar(0)");
    e2.addCell("attempts = var(0)");
    e2.addCell("summary = 'best=' + highScore + ' tries=' + attempts");
    expect(e2.getOutput("summary")).toBe("best=777 tries=0");
  });
});

describe("engine pvar cells", () => {
  it("pvar initial only applies when nothing was persisted", () => {
    const adapter = new MemoryAdapter();
    const e1 = new Engine({ adapter });
    e1.addCell("theme = pvar('light')");
    expect(e1.getOutput("theme")).toBe("light");
    e1.setVariable("theme", "dark");
    e1.flushPersistence();

    const e2 = new Engine({ adapter });
    e2.addCell("theme = pvar('light')");
    expect(e2.getOutput("theme")).toBe("dark");
  });

  it("pvar/var require a cell name", () => {
    const e = new Engine();
    const id = e.addCell("var(0)");
    expect(e.getError(id)).toMatch(/requires a cell name/);
  });
});
