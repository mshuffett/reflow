/** Serializable graph document — the single source of truth that both the node
 * canvas and the notebook render. A notebook cell is just a named `expr` node. */

export interface NodeSpec {
  id: string;
  type: string;
  /** Binding name: cells and variables are referenced by this in expressions. */
  name?: string;
  params: Record<string, unknown>;
  /** Editor-only metadata (canvas position); ignored by the engine. */
  position?: { x: number; y: number };
}

export interface EdgeSpec {
  id: string;
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

/** A function is a named subgraph: `fn.param` nodes bind arguments, the single
 * `fn.return` node's input is the result. Functions may call themselves (recursion). */
export interface FunctionSpec {
  name: string;
  params: string[];
  nodes: NodeSpec[];
  edges: EdgeSpec[];
}

export interface GraphSpec {
  nodes: NodeSpec[];
  edges: EdgeSpec[];
  functions?: FunctionSpec[];
}

export interface ComputeCtx {
  /** Values on input ports (from edges, falling back to params of the same name). */
  inputs: Record<string, unknown>;
  /** Ports that actually have an incoming edge. */
  connected: Set<string>;
  params: Record<string, unknown>;
  /** Call a graph function by name. */
  call(fn: string, args: unknown[]): unknown;
  /** Read a variable (dependency must be declared via varDeps). */
  getVar(name: string): unknown;
  /** Evaluate expression code with extra local bindings (cached AST). */
  evalExpr(code: string, locals?: Record<string, unknown>): unknown;
}

export interface NodeTypeDef {
  type: string;
  label: string;
  inputs: string[];
  outputs: string[];
  /** Variable names this node reads reactively, derived from its spec. */
  varDeps?(spec: NodeSpec): string[];
  /** Variable this node declares (the `variable` node). */
  declares?(spec: NodeSpec): { name: string; initial: unknown; persistent: boolean } | null;
  compute(ctx: ComputeCtx): Record<string, unknown>;
}
