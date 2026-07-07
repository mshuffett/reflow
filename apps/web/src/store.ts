import type { EdgeSpec, NodeSpec, UiSpec } from "@reflow/core";
import { useSyncExternalStore } from "react";

/** The engine lives in the hub (apps/server); the browser is a thin client.
 * State arrives over SSE as ready-to-render payloads; edits go back as ops. */

export interface NodeView {
  id: string;
  spec: NodeSpec;
  value: string;
  uiSpec: UiSpec | null;
  error: string | null;
}

interface StatePayload {
  nodes: NodeView[];
  edges: EdgeSpec[];
  implicitDeps: { from: string; to: string }[];
  functionNames: string[];
}

class Store {
  nodes = new Map<string, NodeView>();
  order: string[] = [];
  edges: EdgeSpec[] = [];
  implicitDeps: { from: string; to: string }[] = [];
  connected = false;

  private version = 0;
  private listeners = new Set<() => void>();

  constructor() {
    void this.refresh();
    const es = new EventSource("/api/events");
    es.onmessage = (ev) => this.apply(JSON.parse(ev.data as string) as StatePayload);
    es.onerror = () => {
      if (this.connected) {
        this.connected = false;
        this.bump();
      }
    };
  }

  async refresh(): Promise<void> {
    try {
      const res = await fetch("/api/state");
      if (res.ok) this.apply((await res.json()) as StatePayload);
    } catch {
      // hub not up yet — SSE reconnect will recover
    }
  }

  private apply(s: StatePayload): void {
    this.nodes = new Map(s.nodes.map((n) => [n.id, n]));
    this.order = s.nodes.map((n) => n.id);
    this.edges = s.edges;
    this.implicitDeps = s.implicitDeps;
    this.connected = true;
    this.bump();
  }

  node(id: string): NodeView | undefined {
    return this.nodes.get(id);
  }

  op(body: Record<string, unknown>): void {
    void fetch("/api/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {});
  }

  dispatch(action: unknown, payload?: unknown): void {
    this.op({ op: "dispatch", action, payload });
  }

  resetToDemo(): void {
    this.op({ op: "reset" });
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

export function useEngineVersion(): number {
  return useSyncExternalStore(store.subscribe, store.getVersion);
}
