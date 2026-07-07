import { EvalError, evaluate, type NameResolver } from "./expr/eval.ts";
import { type Ast, freeVarsDetailed, parseCellText, parseExpr } from "./expr/parser.ts";
import { getNodeType } from "./nodetypes.ts";
import { isAction, STDLIB, type SetAction } from "./stdlib.ts";
import type {
  AgentProvider,
  ComputeCtx,
  EdgeSpec,
  FunctionSpec,
  GraphEdit,
  GraphSpec,
  LlmProvider,
  NodeSpec,
} from "./types.ts";
import { deepEqual, isPlainObject } from "./values.ts";
import { type PersistenceAdapter, VariableStore } from "./variables.ts";

type LlmEntry =
  | { status: "pending" }
  | { status: "done"; value: string }
  | { status: "error"; error: string };

interface RtNode {
  spec: NodeSpec;
  /** Async request cache (llm calls), keyed by request hash. Not serialized. */
  scratch: Map<string, LlmEntry> | null;
  ast: Ast | null;
  astError: string | null;
  /** expr cells of the form `name = var(init)` / `pvar(init)` declare variables. */
  declKind: "var" | "pvar" | null;
  /** Cached free identifiers of the expression (for cheap re-resolution on renames). */
  freeNames: Set<string>;
  /** Upstream node ids implied by name references (expr cells). */
  nodeDeps: Set<string>;
  outputs: Record<string, unknown>;
  error: string | null;
  dirty: boolean;
  topoIndex: number;
  inCycle: boolean;
}

interface PreparedFn {
  spec: FunctionSpec;
  byId: Map<string, NodeSpec>;
  edgesInto: Map<string, Map<string, EdgeSpec>>;
  returnId: string | null;
}

/** Min-heap of runtime nodes keyed by topoIndex. */
class Heap {
  private a: RtNode[] = [];
  get size(): number {
    return this.a.length;
  }
  push(n: RtNode): void {
    const a = this.a;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.topoIndex <= a[i]!.topoIndex) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): RtNode | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.topoIndex < a[m]!.topoIndex) m = l;
        if (r < a.length && a[r]!.topoIndex < a[m]!.topoIndex) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

export interface EngineOptions {
  adapter?: PersistenceAdapter | null;
  /** Backend for the language's llm() function. Absent → llm() errors cleanly. */
  llmProvider?: LlmProvider | null;
  /** Backend for the language's agent() function (chat + graph edits). */
  agentProvider?: AgentProvider | null;
}

let cellCounter = 0;

export class Engine {
  readonly vars: VariableStore;
  private nodes = new Map<string, RtNode>();
  private edges = new Map<string, EdgeSpec>();
  /** nodeId -> input port -> incoming edge */
  private edgesInto = new Map<string, Map<string, EdgeSpec>>();
  private nameToId = new Map<string, string>();
  /** variable/unresolved name -> subscribed node ids */
  private varSubs = new Map<string, Set<string>>();
  /** targetNodeId -> nodes whose lambdas reference it late-bound (no topo edge). */
  private deferredSubs = new Map<string, Set<string>>();
  private functions = new Map<string, PreparedFn>();
  /** nodeId -> direct dependents (explicit edges + name references) */
  private downstreamMap = new Map<string, Set<string>>();
  private topoStale = true;
  private dirtySet = new Set<string>();
  private activeHeap: Heap | null = null;
  private flushScheduled = false;
  private flushing = false;
  private changeListeners = new Set<(changed: Set<string>) => void>();
  private callDepth = 0;
  private static MAX_CALL_DEPTH = 512;

  /** Instrumentation for tests and the perf benchmark. */
  stats = { computes: 0, flushes: 0 };

  private llmProvider: LlmProvider | null;
  private agentProvider: AgentProvider | null;

  constructor(opts: EngineOptions = {}) {
    this.vars = new VariableStore(opts.adapter ?? null);
    this.vars.onChange((name) => this.onVarChanged(name));
    this.llmProvider = opts.llmProvider ?? null;
    this.agentProvider = opts.agentProvider ?? null;
  }

  /** Externally invalidate a node (async results arriving, etc.). */
  touch(id: string): void {
    this.markDirty(id);
    this.schedule();
  }

  // ---------------- graph editing ----------------

  addNode(spec: NodeSpec): void {
    if (this.nodes.has(spec.id)) throw new Error(`Node '${spec.id}' already exists`);
    const rt: RtNode = {
      spec,
      scratch: null,
      ast: null,
      astError: null,
      declKind: null,
      freeNames: new Set(),
      nodeDeps: new Set(),
      outputs: {},
      error: null,
      dirty: false,
      topoIndex: 0,
      inCycle: false,
    };
    this.nodes.set(spec.id, rt);
    if (spec.name) this.nameChanged(spec.name);
    this.analyze(rt);
    this.structureChanged(rt.spec.id);
  }

  removeNode(id: string): void {
    const rt = this.nodes.get(id);
    if (!rt) return;
    for (const e of [...this.edges.values()]) {
      if (e.from === id || e.to === id) this.removeEdgeInternal(e.id);
    }
    this.unsubscribeVars(id);
    this.deferredSubs.delete(id);
    const name = rt.spec.name;
    this.nodes.delete(id);
    if (name) this.nameChanged(name);
    // Dependents now reference a missing node; re-resolve and recompute them.
    for (const other of this.nodes.values()) {
      if (other.nodeDeps.has(id)) this.analyze(other);
    }
    this.structureChanged(null);
    this.dirtyDependentsOfName(name);
  }

  updateNodeParams(id: string, params: Record<string, unknown>): void {
    const rt = this.mustGet(id);
    rt.spec.params = { ...rt.spec.params, ...params };
    this.analyze(rt);
    this.structureChanged(id);
  }

  renameNode(id: string, name: string | null): void {
    const rt = this.mustGet(id);
    const old = rt.spec.name;
    if (old === (name ?? undefined)) return;
    rt.spec.name = name ?? undefined;
    if (old) this.nameChanged(old);
    if (name) this.nameChanged(name);
    this.analyze(rt);
    this.structureChanged(id);
  }

  setNodePosition(id: string, position: { x: number; y: number }): void {
    this.mustGet(id).spec.position = position; // editor metadata; no recompute
  }

  addEdge(edge: EdgeSpec): void {
    if (this.edges.has(edge.id)) throw new Error(`Edge '${edge.id}' already exists`);
    if (!this.nodes.has(edge.from) || !this.nodes.has(edge.to))
      throw new Error(`Edge '${edge.id}' references a missing node`);
    if (edge.from === edge.to) throw new Error("Cannot connect a node to itself");
    this.edges.set(edge.id, edge);
    let into = this.edgesInto.get(edge.to);
    if (!into) this.edgesInto.set(edge.to, (into = new Map()));
    const prior = into.get(edge.toPort);
    if (prior) this.edges.delete(prior.id); // one edge per input port; replace
    into.set(edge.toPort, edge);
    this.structureChanged(edge.to);
  }

  removeEdge(id: string): void {
    this.removeEdgeInternal(id);
    this.structureChanged(null);
  }

  private removeEdgeInternal(id: string): void {
    const e = this.edges.get(id);
    if (!e) return;
    this.edges.delete(id);
    const into = this.edgesInto.get(e.to);
    if (into?.get(e.toPort)?.id === id) into.delete(e.toPort);
    this.markDirty(e.to);
    this.topoStale = true;
  }

  /** Notebook helper: add a cell from raw text like `total = price * qty`. */
  addCell(text: string, opts: { id?: string; position?: { x: number; y: number } } = {}): string {
    const { name, code } = parseCellText(text);
    const id = opts.id ?? `cell_${++cellCounter}_${Math.abs(hashCode(text)) % 1000}`;
    this.addNode({
      id,
      type: "expr",
      name: name ?? undefined,
      params: { code },
      position: opts.position,
    });
    return id;
  }

  /** Notebook helper: update a cell from raw text (rebinding its name if changed). */
  updateCell(id: string, text: string): void {
    const rt = this.mustGet(id);
    const { name, code } = parseCellText(text);
    rt.spec.params = { ...rt.spec.params, code };
    if ((rt.spec.name ?? null) !== name) {
      this.renameNode(id, name);
    } else {
      this.analyze(rt);
      this.structureChanged(id);
    }
  }

  defineFunction(spec: FunctionSpec): void {
    const byId = new Map(spec.nodes.map((n) => [n.id, n]));
    const edgesInto = new Map<string, Map<string, EdgeSpec>>();
    for (const e of spec.edges) {
      let m = edgesInto.get(e.to);
      if (!m) edgesInto.set(e.to, (m = new Map()));
      m.set(e.toPort, e);
    }
    const returnId = spec.nodes.find((n) => n.type === "fn.return")?.id ?? null;
    this.functions.set(spec.name, { spec, byId, edgesInto, returnId });
    this.dirtyDependentsOfName(spec.name);
    this.schedule();
  }

  removeFunction(name: string): void {
    this.functions.delete(name);
    this.dirtyDependentsOfName(name);
    this.schedule();
  }

  // ---------------- variables & actions ----------------

  setVariable(name: string, value: unknown): void {
    this.vars.set(name, value);
  }

  getVariable(name: string): unknown {
    return this.vars.get(name);
  }

  declareVariable(name: string, initial: unknown, persistent: boolean): void {
    this.vars.declare(name, initial, persistent);
  }

  dispatch(action: unknown, payload?: unknown): void {
    if (isAction(action)) {
      const a = action as SetAction;
      this.setVariable(a.name, a.hasValue ? a.value : payload);
      return;
    }
    if (Array.isArray(action)) {
      for (const a of action) this.dispatch(a, payload);
      return;
    }
    if (action === null || action === undefined) return;
    throw new Error("dispatch: not an action");
  }

  flushPersistence(): void {
    this.flush(); // declarations/writes may still be pending in the reactive queue
    this.vars.flushSave();
  }

  // ---------------- reads ----------------

  getOutput(idOrName: string, port = "out"): unknown {
    this.flush();
    return this.lookup(idOrName)?.outputs[port];
  }

  getError(idOrName: string): string | null {
    this.flush();
    return this.lookup(idOrName)?.error ?? null;
  }

  getNode(id: string): NodeSpec | undefined {
    return this.nodes.get(id)?.spec;
  }

  nodeIds(): string[] {
    return [...this.nodes.keys()];
  }

  edgeList(): EdgeSpec[] {
    return [...this.edges.values()];
  }

  functionNames(): string[] {
    return [...this.functions.keys()];
  }

  /** Name-based (implicit) dependency edges between cells, for canvas display. */
  implicitDepEdges(): { from: string; to: string }[] {
    const out: { from: string; to: string }[] = [];
    for (const rt of this.nodes.values()) {
      for (const dep of rt.nodeDeps) out.push({ from: dep, to: rt.spec.id });
    }
    return out;
  }

  private lookup(idOrName: string): RtNode | undefined {
    return this.nodes.get(idOrName) ?? this.nodes.get(this.nameToId.get(idOrName) ?? "");
  }

  onChange(fn: (changed: Set<string>) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  // ---------------- serialization ----------------

  toJSON(): GraphSpec {
    return {
      nodes: [...this.nodes.values()].map((rt) => structuredCloneSpec(rt.spec)),
      edges: [...this.edges.values()].map((e) => ({ ...e })),
      functions: [...this.functions.values()].map((f) => f.spec),
    };
  }

  loadGraph(spec: GraphSpec): void {
    this.nodes.clear();
    this.edges.clear();
    this.edgesInto.clear();
    this.nameToId.clear();
    this.varSubs.clear();
    this.deferredSubs.clear();
    this.functions.clear();
    this.dirtySet.clear();
    for (const f of spec.functions ?? []) this.defineFunction(f);
    for (const n of spec.nodes) {
      if (!this.nodes.has(n.id)) this.addNode(structuredCloneSpec(n));
    }
    for (const e of spec.edges) {
      if (this.nodes.has(e.from) && this.nodes.has(e.to) && !this.edges.has(e.id))
        this.addEdge({ ...e });
    }
  }

  // ---------------- dependency analysis ----------------

  /** Re-derive AST, declarations, and name/var subscriptions for a node. */
  private analyze(rt: RtNode): void {
    this.unsubscribeVars(rt.spec.id);
    rt.nodeDeps.clear();
    rt.freeNames.clear();
    rt.ast = null;
    rt.astError = null;
    rt.declKind = null;

    if (rt.spec.type === "expr") {
      const code = String(rt.spec.params["code"] ?? "");
      try {
        rt.ast = parseExpr(code);
      } catch (e) {
        rt.astError = e instanceof Error ? e.message : String(e);
        return;
      }
      const ast = rt.ast;
      if (
        ast.kind === "call" &&
        ast.callee.kind === "ident" &&
        (ast.callee.name === "var" || ast.callee.name === "pvar")
      ) {
        rt.declKind = ast.callee.name;
        if (rt.spec.name) this.subscribeVar(rt.spec.name, rt.spec.id);
        // init expression free vars still resolve (stdlib only at compute time)
        return;
      }
      for (const [fv, mode] of freeVarsDetailed(ast)) {
        rt.freeNames.add(fv);
        const targetId = this.nameToId.get(fv);
        if (targetId && targetId !== rt.spec.id) {
          if (mode === "strict") {
            rt.nodeDeps.add(targetId); // topological dependency
          } else {
            // Referenced only inside lambda bodies: resolved at call time, so no
            // ordering edge (this is what permits mutual recursion between cells).
            // Changes still propagate via deferredSubs.
            let subs = this.deferredSubs.get(targetId);
            if (!subs) this.deferredSubs.set(targetId, (subs = new Set()));
            subs.add(rt.spec.id);
          }
        } else if (targetId === rt.spec.id) {
          // self-reference (recursive lambda) — resolved lazily, no dep edge
        } else {
          // Unknown today — may be a variable (now or later) or a function/stdlib name.
          this.subscribeVar(fv, rt.spec.id);
        }
      }
      return;
    }

    const def = getNodeType(rt.spec.type);
    if (!def) {
      rt.astError = `Unknown node type '${rt.spec.type}'`;
      return;
    }
    for (const v of def.varDeps?.(rt.spec) ?? []) this.subscribeVar(v, rt.spec.id);
    const decl = def.declares?.(rt.spec);
    if (decl) this.vars.declare(decl.name, decl.initial, decl.persistent);
  }

  private subscribeVar(name: string, nodeId: string): void {
    let subs = this.varSubs.get(name);
    if (!subs) this.varSubs.set(name, (subs = new Set()));
    subs.add(nodeId);
  }

  private unsubscribeVars(nodeId: string): void {
    for (const subs of this.varSubs.values()) subs.delete(nodeId);
    for (const subs of this.deferredSubs.values()) subs.delete(nodeId);
  }

  /** A binding name appeared/disappeared/moved: rebuild the name map and
   * re-resolve every expression that mentions it. */
  private nameChanged(name: string): void {
    this.rebuildNameMap();
    for (const rt of this.nodes.values()) {
      if (rt.freeNames.has(name)) {
        this.analyze(rt);
        this.markDirty(rt.spec.id);
      }
    }
    this.dirtyDependentsOfName(name);
    this.topoStale = true;
  }

  private rebuildNameMap(): void {
    this.nameToId.clear();
    for (const rt of this.nodes.values()) {
      const n = rt.spec.name;
      if (n && !this.nameToId.has(n)) this.nameToId.set(n, rt.spec.id);
    }
  }

  private dirtyDependentsOfName(name: string | undefined | null): void {
    if (!name) return;
    for (const id of this.varSubs.get(name) ?? []) this.markDirty(id);
  }

  private onVarChanged(name: string): void {
    for (const id of this.varSubs.get(name) ?? []) this.markDirty(id);
    this.schedule();
  }

  private structureChanged(dirtyId: string | null): void {
    this.topoStale = true;
    if (dirtyId) this.markDirty(dirtyId);
    this.schedule();
  }

  private markDirty(id: string): void {
    const rt = this.nodes.get(id);
    if (!rt || rt.dirty || rt.inCycle) return;
    rt.dirty = true;
    this.dirtySet.add(id);
    if (this.activeHeap) this.activeHeap.push(rt);
  }

  // ---------------- topology ----------------

  private rebuildTopo(): void {
    this.topoStale = false;
    const upstream = new Map<string, Set<string>>();
    this.downstreamMap = new Map();
    for (const id of this.nodes.keys()) {
      upstream.set(id, new Set());
      this.downstreamMap.set(id, new Set());
    }
    const link = (from: string, to: string): void => {
      if (!this.nodes.has(from) || !this.nodes.has(to) || from === to) return;
      upstream.get(to)!.add(from);
      this.downstreamMap.get(from)!.add(to);
    };
    for (const e of this.edges.values()) link(e.from, e.to);
    for (const rt of this.nodes.values()) {
      for (const dep of rt.nodeDeps) link(dep, rt.spec.id);
    }

    // Kahn's algorithm; leftovers are cycle members.
    const indegree = new Map<string, number>();
    const queue: string[] = [];
    for (const [id, ups] of upstream) {
      indegree.set(id, ups.size);
      if (ups.size === 0) queue.push(id);
    }
    let index = 0;
    let head = 0;
    const ordered = new Set<string>();
    while (head < queue.length) {
      const id = queue[head++]!;
      const rt = this.nodes.get(id)!;
      rt.topoIndex = index++;
      const wasCycle = rt.inCycle;
      rt.inCycle = false;
      if (wasCycle) {
        rt.error = null;
        this.markDirty(id);
      }
      ordered.add(id);
      for (const d of this.downstreamMap.get(id)!) {
        const deg = indegree.get(d)! - 1;
        indegree.set(d, deg);
        if (deg === 0) queue.push(d);
      }
    }
    for (const rt of this.nodes.values()) {
      if (!ordered.has(rt.spec.id)) {
        rt.inCycle = true;
        rt.topoIndex = Number.MAX_SAFE_INTEGER;
        rt.error = "Cycle detected";
        rt.outputs = {};
        rt.dirty = false;
        this.dirtySet.delete(rt.spec.id);
        for (const d of this.downstreamMap.get(rt.spec.id)!) this.markDirty(d);
      }
    }
  }

  // ---------------- evaluation ----------------

  private schedule(): void {
    if (this.flushScheduled || this.flushing) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      if (this.flushScheduled) this.flush();
    });
  }

  /** Synchronously bring every dirty node up to date (topological order, O(dirty)). */
  flush(): void {
    this.flushScheduled = false;
    if (this.flushing) return;
    if (this.dirtySet.size === 0 && !this.topoStale) return;
    this.flushing = true;
    this.stats.flushes++;
    const changed = new Set<string>();
    const deferredVisited = new Set<string>();
    try {
      if (this.topoStale) this.rebuildTopo();
      const heap = new Heap();
      this.activeHeap = heap;
      for (const id of this.dirtySet) {
        const rt = this.nodes.get(id);
        if (rt?.dirty) heap.push(rt);
      }
      this.dirtySet.clear();
      const maxComputes = this.nodes.size * 8 + 1024;
      let processed = 0;
      for (;;) {
        const rt = heap.pop();
        if (!rt) break;
        if (rt.inCycle) {
          rt.dirty = false; // never leave a stranded dirty flag on cycle members
          continue;
        }
        if (!rt.dirty || !this.nodes.has(rt.spec.id)) continue;
        rt.dirty = false;
        this.dirtySet.delete(rt.spec.id);
        if (++processed > maxComputes) {
          rt.error = "Evaluation did not stabilize (possible feedback via variables)";
          changed.add(rt.spec.id);
          continue;
        }
        if (this.recompute(rt)) {
          changed.add(rt.spec.id);
          for (const d of this.downstreamMap.get(rt.spec.id) ?? []) this.markDirty(d);
          // Late-bound (lambda) subscribers re-run too; the per-flush visited set
          // makes mutually recursive cells converge instead of ping-ponging.
          for (const sub of this.deferredSubs.get(rt.spec.id) ?? []) {
            if (!deferredVisited.has(sub)) {
              deferredVisited.add(sub);
              this.markDirty(sub);
            }
          }
        }
      }
    } finally {
      this.activeHeap = null;
      this.flushing = false;
    }
    if (changed.size > 0) {
      for (const fn of this.changeListeners) {
        try {
          fn(changed);
        } catch {
          // listener errors must not break the engine
        }
      }
    }
    // Work queued by change listeners (or self-redirty edge cases) gets a new pass.
    if (this.dirtySet.size > 0) this.schedule();
  }

  /** Returns true when outputs or error state changed. */
  private recompute(rt: RtNode): boolean {
    this.stats.computes++;
    const prevOutputs = rt.outputs;
    const prevError = rt.error;
    try {
      rt.outputs = rt.spec.type === "expr" ? this.computeExpr(rt) : this.computeTyped(rt);
      rt.error = null;
    } catch (e) {
      rt.outputs = {};
      rt.error = e instanceof Error ? e.message : String(e);
    }
    if (prevError !== rt.error) return true;
    return !deepEqual(prevOutputs, rt.outputs, 4096);
  }

  private computeExpr(rt: RtNode): Record<string, unknown> {
    if (rt.astError) throw new EvalError(rt.astError);
    const ast = rt.ast;
    if (!ast) throw new EvalError("Empty expression");
    if (rt.declKind) {
      const name = rt.spec.name;
      if (!name) throw new EvalError(`${rt.declKind}() requires a cell name: name = ${rt.declKind}(initial)`);
      if (ast.kind !== "call" || ast.args.length > 1)
        throw new EvalError(`${rt.declKind}(initial) takes a single initial value`);
      const initial = ast.args[0] ? evaluate(ast.args[0], this.stdlibOnlyResolver()) : null;
      this.vars.declare(name, initial, rt.declKind === "pvar");
      return { out: this.vars.get(name) };
    }
    const value = evaluate(ast, this.cellResolver(rt));
    return { out: value };
  }

  private computeTyped(rt: RtNode): Record<string, unknown> {
    const def = getNodeType(rt.spec.type);
    if (!def) throw new EvalError(rt.astError ?? `Unknown node type '${rt.spec.type}'`);
    const inputs: Record<string, unknown> = {};
    const connected = new Set<string>();
    const into = this.edgesInto.get(rt.spec.id);
    for (const port of def.inputs) {
      const edge = into?.get(port);
      if (edge) {
        const up = this.nodes.get(edge.from);
        if (!up) throw new EvalError(`input '${port}' is connected to a missing node`);
        if (up.inCycle || up.error) throw new EvalError(`input '${port}': ${up.error}`);
        inputs[port] = up.outputs[edge.fromPort];
        connected.add(port);
      } else if (rt.spec.params[port] !== undefined) {
        inputs[port] = rt.spec.params[port];
      }
    }
    const ctx: ComputeCtx = {
      inputs,
      connected,
      params: rt.spec.params,
      call: (fn, args) => this.callFunction(fn, args),
      getVar: (name) => this.vars.get(name),
      evalExpr: (code, locals) =>
        evaluate(
          parseExpr(code),
          this.globalResolver(),
          locals ? new Map(Object.entries(locals)) : undefined,
        ),
      llm: this.makeLlm(rt),
    };
    return def.compute(ctx);
  }

  /** Resolution for notebook cells: cells → variables → functions → stdlib. */
  private cellResolver(rt: RtNode): NameResolver {
    return {
      resolve: (name: string): unknown => {
        const selfName = rt.spec.name;
        if (name === selfName) {
          // Late-bound self reference enables recursive lambdas: fact = n => ... fact(n-1)
          return (...args: unknown[]) => {
            const v = rt.outputs["out"];
            if (typeof v !== "function")
              throw new EvalError(`'${name}' is not callable (self-reference before definition)`);
            return v(...args);
          };
        }
        const id = this.nameToId.get(name);
        if (id) {
          const up = this.nodes.get(id)!;
          if (up.inCycle || up.error) throw new EvalError(`'${name}': ${up.error}`);
          return up.outputs["out"];
        }
        if (this.vars.has(name)) return this.vars.get(name);
        if (this.functions.has(name)) return (...args: unknown[]) => this.callFunction(name, args);
        if (name === "llm") return this.makeLlm(rt);
        if (name === "agent") return this.makeAgent(rt);
        if (name in STDLIB) return STDLIB[name];
        throw new EvalError(`'${name}' is not defined`);
      },
    };
  }

  /**
   * llm() bound to a node: results cache on the node and arriving responses
   * re-dirty it, so async completions flow through the graph like any change.
   */
  private makeLlm(rt: RtNode): (prompt: unknown, opts?: unknown) => string | null {
    return (prompt: unknown, opts?: unknown) => {
      if (typeof prompt !== "string") throw new EvalError("llm: prompt must be a string");
      if (opts !== undefined && !isPlainObject(opts))
        throw new EvalError("llm: options must be an object like {system, model}");
      if (!this.llmProvider) throw new EvalError("llm: no LLM provider configured");
      const o = (opts ?? {}) as { system?: unknown; model?: unknown };
      const system = typeof o.system === "string" ? o.system : undefined;
      const model = typeof o.model === "string" ? o.model : undefined;
      const key = JSON.stringify([prompt, system ?? null, model ?? null]);
      const scratch = (rt.scratch ??= new Map());
      const entry = scratch.get(key);
      if (!entry) {
        scratch.set(key, { status: "pending" });
        void this.llmProvider({ prompt, system, model }).then(
          (text) => {
            scratch.set(key, { status: "done", value: String(text) });
            this.touch(rt.spec.id);
          },
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            scratch.set(key, { status: "error", error: msg });
            this.touch(rt.spec.id);
          },
        );
        return null;
      }
      if (entry.status === "pending") return null;
      if (entry.status === "error") throw new EvalError(`llm: ${entry.error}`);
      return entry.value;
    };
  }

  /**
   * agent() bound to a node: like llm(), but the response may carry graph edits
   * (create/update/remove cells), which are applied when it lands — this is how
   * the in-language chat can create new nodes.
   */
  private makeAgent(rt: RtNode): (prompt: unknown, opts?: unknown) => string | null {
    return (prompt: unknown, opts?: unknown) => {
      if (typeof prompt !== "string") throw new EvalError("agent: prompt must be a string");
      if (opts !== undefined && !isPlainObject(opts))
        throw new EvalError("agent: options must be an object like {system, model}");
      if (!this.agentProvider) throw new EvalError("agent: no agent provider configured");
      const o = (opts ?? {}) as { system?: unknown; model?: unknown };
      const system = typeof o.system === "string" ? o.system : undefined;
      const model = typeof o.model === "string" ? o.model : undefined;
      const key = "agent:" + JSON.stringify([prompt, system ?? null, model ?? null]);
      const scratch = (rt.scratch ??= new Map());
      const entry = scratch.get(key);
      if (!entry) {
        scratch.set(key, { status: "pending" });
        void this.agentProvider({ prompt, system, model, graph: this.toJSON() }).then(
          (res) => {
            scratch.set(key, { status: "done", value: String(res.text ?? "") });
            if (res.edits?.length) this.applyEdits(res.edits);
            this.touch(rt.spec.id);
          },
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            scratch.set(key, { status: "error", error: msg });
            this.touch(rt.spec.id);
          },
        );
        return null;
      }
      if (entry.status === "pending") return null;
      if (entry.status === "error") throw new EvalError(`agent: ${entry.error}`);
      return entry.value;
    };
  }

  /** Apply agent-proposed edits; a malformed edit is skipped, never fatal. */
  applyEdits(edits: GraphEdit[]): void {
    for (const ed of edits) {
      try {
        if (ed.op === "addCell" && typeof ed.text === "string") {
          this.addCell(ed.text);
        } else if (ed.op === "updateCell") {
          const id = this.nameToId.get(ed.name);
          if (id) this.updateCell(id, ed.text);
        } else if (ed.op === "removeCell") {
          const id = this.nameToId.get(ed.name);
          if (id) this.removeNode(id);
        }
      } catch {
        // skip bad edit; the rest still apply
      }
    }
    this.schedule();
  }

  /** Resolution outside cells (function bodies, while-node code): no cell access. */
  private globalResolver(): NameResolver {
    return {
      resolve: (name: string): unknown => {
        if (this.functions.has(name)) return (...args: unknown[]) => this.callFunction(name, args);
        if (name in STDLIB) return STDLIB[name];
        if (this.vars.has(name)) return this.vars.get(name);
        throw new EvalError(`'${name}' is not defined`);
      },
    };
  }

  private stdlibOnlyResolver(): NameResolver {
    return {
      resolve: (name: string): unknown => {
        if (name in STDLIB) return STDLIB[name];
        throw new EvalError(`var/pvar initial values may only use literals and stdlib ('${name}')`);
      },
    };
  }

  // ---------------- function graphs ----------------

  /** Evaluate a function subgraph as a pure function (non-reactive, memoized per call). */
  callFunction(name: string, args: unknown[]): unknown {
    const fn = this.functions.get(name);
    if (!fn) throw new EvalError(`Function '${name}' is not defined`);
    if (!fn.returnId) throw new EvalError(`Function '${name}' has no fn.return node`);
    this.callDepth++;
    if (this.callDepth > Engine.MAX_CALL_DEPTH) {
      this.callDepth--;
      throw new EvalError(`Maximum call depth exceeded in '${name}'`);
    }
    try {
      const argByParam = new Map<string, unknown>();
      fn.spec.params.forEach((p, i) => argByParam.set(p, args[i]));
      const memo = new Map<string, Record<string, unknown>>();

      const evalNode = (id: string): Record<string, unknown> => {
        const hit = memo.get(id);
        if (hit) return hit;
        const spec = fn.byId.get(id);
        if (!spec) throw new EvalError(`Function '${name}': missing node '${id}'`);
        const input = (port: string): unknown => {
          const e = fn.edgesInto.get(id)?.get(port);
          if (e) return evalNode(e.from)[e.fromPort];
          return spec.params[port];
        };
        let out: Record<string, unknown>;
        if (spec.type === "if") {
          // Lazy `if` inside function bodies: only the taken branch is evaluated.
          // This is what lets recursive call-node graphs bottom out at a base case.
          out = { out: input("cond") ? input("then") : input("else") };
        } else if (spec.type === "fn.param") {
          const p = String(spec.params["name"] ?? "");
          if (!argByParam.has(p)) throw new EvalError(`Function '${name}': unknown param '${p}'`);
          out = { out: argByParam.get(p) };
        } else if (spec.type === "fn.return") {
          out = { out: input("value") };
        } else if (spec.type === "expr") {
          const ast = parseExpr(String(spec.params["code"] ?? ""));
          out = { out: evaluate(ast, this.globalResolver(), new Map(argByParam)) };
        } else {
          const def = getNodeType(spec.type);
          if (!def) throw new EvalError(`Unknown node type '${spec.type}'`);
          const inputs: Record<string, unknown> = {};
          const connected = new Set<string>();
          for (const port of def.inputs) {
            const e = fn.edgesInto.get(id)?.get(port);
            if (e) {
              inputs[port] = evalNode(e.from)[e.fromPort];
              connected.add(port);
            } else if (spec.params[port] !== undefined) {
              inputs[port] = spec.params[port];
            }
          }
          out = def.compute({
            inputs,
            connected,
            params: spec.params,
            call: (f, a) => this.callFunction(f, a),
            getVar: (v) => this.vars.get(v),
            evalExpr: (code, locals) => {
              const merged = new Map(argByParam);
              if (locals) for (const [k, v] of Object.entries(locals)) merged.set(k, v);
              return evaluate(parseExpr(code), this.globalResolver(), merged);
            },
            llm: () => {
              throw new EvalError("llm() is not available inside function bodies (no node identity)");
            },
          });
        }
        memo.set(id, out);
        return out;
      };

      return evalNode(fn.returnId)["out"];
    } finally {
      this.callDepth--;
    }
  }

  private mustGet(id: string): RtNode {
    const rt = this.nodes.get(id);
    if (!rt) throw new Error(`No node '${id}'`);
    return rt;
  }
}

function structuredCloneSpec(spec: NodeSpec): NodeSpec {
  return JSON.parse(JSON.stringify(spec)) as NodeSpec;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}
