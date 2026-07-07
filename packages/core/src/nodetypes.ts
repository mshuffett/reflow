import { EvalError } from "./expr/eval.ts";
import type { ComputeCtx, NodeSpec, NodeTypeDef } from "./types.ts";
import { truthy } from "./values.ts";

const registry = new Map<string, NodeTypeDef>();

export function registerNodeType(def: NodeTypeDef): void {
  registry.set(def.type, def);
}

export function getNodeType(type: string): NodeTypeDef | undefined {
  return registry.get(type);
}

export function nodeTypeList(): NodeTypeDef[] {
  return [...registry.values()];
}

const num = (v: unknown, port: string): number => {
  if (typeof v !== "number") throw new EvalError(`input '${port}' must be a number`);
  return v;
};

function binaryNode(type: string, label: string, fn: (a: number, b: number) => unknown): void {
  registerNodeType({
    type,
    label,
    inputs: ["a", "b"],
    outputs: ["out"],
    compute: ({ inputs }) => ({ out: fn(num(inputs["a"], "a"), num(inputs["b"], "b")) }),
  });
}

binaryNode("add", "Add (+)", (a, b) => a + b);
binaryNode("sub", "Subtract (−)", (a, b) => a - b);
binaryNode("mul", "Multiply (×)", (a, b) => a * b);
binaryNode("div", "Divide (÷)", (a, b) => a / b);
binaryNode("mod", "Modulo (%)", (a, b) => a % b);
binaryNode("pow", "Power (**)", (a, b) => a ** b);
binaryNode("lt", "Less than (<)", (a, b) => a < b);
binaryNode("gt", "Greater than (>)", (a, b) => a > b);
binaryNode("lte", "≤", (a, b) => a <= b);
binaryNode("gte", "≥", (a, b) => a >= b);

registerNodeType({
  type: "eq",
  label: "Equals (==)",
  inputs: ["a", "b"],
  outputs: ["out"],
  compute: ({ inputs }) => ({ out: inputs["a"] === inputs["b"] }),
});

registerNodeType({
  type: "and",
  label: "And (&&)",
  inputs: ["a", "b"],
  outputs: ["out"],
  compute: ({ inputs }) => ({ out: truthy(inputs["a"]) && truthy(inputs["b"]) }),
});

registerNodeType({
  type: "or",
  label: "Or (||)",
  inputs: ["a", "b"],
  outputs: ["out"],
  compute: ({ inputs }) => ({ out: truthy(inputs["a"]) || truthy(inputs["b"]) }),
});

registerNodeType({
  type: "not",
  label: "Not (!)",
  inputs: ["a"],
  outputs: ["out"],
  compute: ({ inputs }) => ({ out: !truthy(inputs["a"]) }),
});

registerNodeType({
  type: "if",
  label: "If",
  inputs: ["cond", "then", "else"],
  outputs: ["out"],
  compute: ({ inputs }) => ({ out: truthy(inputs["cond"]) ? inputs["then"] : inputs["else"] }),
});

registerNodeType({
  type: "literal",
  label: "Literal",
  inputs: [],
  outputs: ["out"],
  compute: ({ params }) => ({ out: params["value"] }),
});

registerNodeType({
  type: "concat",
  label: "Concat",
  inputs: ["a", "b"],
  outputs: ["out"],
  compute: ({ inputs }) => {
    const a = inputs["a"];
    const b = inputs["b"];
    if (Array.isArray(a) && Array.isArray(b)) return { out: [...a, ...b] };
    const s = (v: unknown): string =>
      typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v) ?? "";
    return { out: s(a) + s(b) };
  },
});

/** Declares a variable and outputs its current value. Persistence is a param —
 * this is where "automatically persistent or ephemeral" lives in node mode. */
registerNodeType({
  type: "variable",
  label: "Variable",
  inputs: [],
  outputs: ["out"],
  varDeps: (spec: NodeSpec) => (typeof spec.params["name"] === "string" ? [spec.params["name"]] : []),
  declares: (spec: NodeSpec) => {
    const name = spec.params["name"];
    if (typeof name !== "string" || !name) return null;
    return { name, initial: spec.params["initial"] ?? null, persistent: !!spec.params["persistent"] };
  },
  compute: (ctx) => {
    const name = ctx.params["name"];
    if (typeof name !== "string" || !name) throw new EvalError("variable: missing name");
    return { out: ctx.getVar(name) };
  },
});

registerNodeType({
  type: "var.get",
  label: "Get Variable",
  inputs: [],
  outputs: ["out"],
  varDeps: (spec: NodeSpec) => (typeof spec.params["name"] === "string" ? [spec.params["name"]] : []),
  compute: (ctx) => {
    const name = ctx.params["name"];
    if (typeof name !== "string" || !name) throw new EvalError("var.get: missing name");
    return { out: ctx.getVar(name) };
  },
});

/** Call a graph function: params.fn names it, ports a..d are the arguments. */
registerNodeType({
  type: "call",
  label: "Call Function",
  inputs: ["a", "b", "c", "d"],
  outputs: ["out"],
  compute: (ctx) => {
    const fn = ctx.params["fn"];
    if (typeof fn !== "string" || !fn) throw new EvalError("call: missing function name");
    const ports = ["a", "b", "c", "d"];
    const args: unknown[] = [];
    for (const p of ports) if (ctx.connected.has(p) || ctx.params[p] !== undefined) args.push(ctx.inputs[p]);
    return { out: ctx.call(fn, args) };
  },
});

/** Bounded while loop over a threaded state value. cond/body are expression
 * code with `state` in scope, e.g. cond: "state < 10", body: "state + 1". */
registerNodeType({
  type: "while",
  label: "While Loop",
  inputs: ["init"],
  outputs: ["out"],
  compute: (ctx: ComputeCtx) => {
    const cond = ctx.params["cond"];
    const body = ctx.params["body"];
    if (typeof cond !== "string" || typeof body !== "string")
      throw new EvalError("while: cond and body expression params are required");
    const rawMax = ctx.params["maxIter"];
    const maxIter = typeof rawMax === "number" ? rawMax : 1_000_000;
    let state = ctx.inputs["init"];
    let i = 0;
    while (truthy(ctx.evalExpr(cond, { state }))) {
      state = ctx.evalExpr(body, { state });
      if (++i > maxIter) throw new EvalError(`while: exceeded ${maxIter} iterations`);
    }
    return { out: state };
  },
});

/** Async LLM completion. Prompt arrives on a port (or param); output is null
 * while the request is in flight and flips to the text when it lands. */
registerNodeType({
  type: "llm",
  label: "LLM",
  inputs: ["prompt"],
  outputs: ["out", "status"],
  compute: (ctx) => {
    const prompt = ctx.inputs["prompt"];
    if (typeof prompt !== "string") throw new EvalError("llm: input 'prompt' must be a string");
    const opts: Record<string, unknown> = {};
    if (typeof ctx.params["system"] === "string" && ctx.params["system"]) opts["system"] = ctx.params["system"];
    if (typeof ctx.params["model"] === "string" && ctx.params["model"]) opts["model"] = ctx.params["model"];
    const out = ctx.llm(prompt, opts);
    return { out, status: out === null ? "loading" : "done" };
  },
});

/** Function-graph plumbing nodes (only valid inside FunctionSpec bodies). */
registerNodeType({
  type: "fn.param",
  label: "Function Param",
  inputs: [],
  outputs: ["out"],
  compute: () => {
    throw new EvalError("fn.param outside a function body");
  },
});

registerNodeType({
  type: "fn.return",
  label: "Function Return",
  inputs: ["value"],
  outputs: [],
  compute: () => {
    throw new EvalError("fn.return outside a function body");
  },
});

/** `expr` is registered for palette/port metadata; the engine computes it
 * specially (name-based dependencies, var/pvar declarations, AST cache). */
registerNodeType({
  type: "expr",
  label: "Expression",
  inputs: [],
  outputs: ["out"],
  compute: () => {
    throw new EvalError("expr nodes are computed by the engine");
  },
});
