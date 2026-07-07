import { Engine, LocalStorageAdapter } from "@reflow/core";
import { useSyncExternalStore } from "react";
import { seedGraph } from "./seed";

const GRAPH_KEY = "reflow:graph";

/** Single engine instance bridged to React via a version counter. */
class Store {
  readonly engine: Engine;
  private version = 0;
  private listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.engine = new Engine({ adapter: new LocalStorageAdapter() });
    const raw = localStorage.getItem(GRAPH_KEY);
    let loaded = false;
    if (raw) {
      try {
        this.engine.loadGraph(JSON.parse(raw));
        loaded = true;
      } catch {
        loaded = false;
      }
    }
    if (!loaded) seedGraph(this.engine);
    this.engine.flush();
    this.engine.onChange(() => this.bump());
    window.addEventListener("beforeunload", () => this.engine.flushPersistence());
  }

  /** All structural edits go through here so the graph doc auto-saves. */
  mutate(fn: (engine: Engine) => void): void {
    fn(this.engine);
    this.engine.flush();
    this.scheduleGraphSave();
    this.bump();
  }

  dispatch(action: unknown, payload?: unknown): void {
    this.engine.dispatch(action, payload);
    this.engine.flush();
  }

  resetToDemo(): void {
    localStorage.removeItem(GRAPH_KEY);
    localStorage.removeItem("reflow:vars");
    location.reload();
  }

  private scheduleGraphSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      localStorage.setItem(GRAPH_KEY, JSON.stringify(this.engine.toJSON()));
    }, 150);
  }

  private bump(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;
}

export const store = new Store();

/** Re-render subscribers whenever the engine changes anything. */
export function useEngineVersion(): number {
  return useSyncExternalStore(store.subscribe, store.getVersion);
}
