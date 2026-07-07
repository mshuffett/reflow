import type { Ast } from "./parser.ts";
import { deepEqual, isPlainObject, truthy } from "../values.ts";

/** Resolves free identifiers (cells, variables, stdlib, graph functions). */
export interface NameResolver {
  resolve(name: string): unknown; // throws EvalError for unknown names
}

export class EvalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalError";
  }
}

interface Scope {
  vars: Map<string, unknown>;
  parent: Scope | null;
}

function lookup(scope: Scope | null, name: string): { found: boolean; value?: unknown } {
  for (let s = scope; s; s = s.parent) {
    if (s.vars.has(name)) return { found: true, value: s.vars.get(name) };
  }
  return { found: false };
}

export function evaluate(ast: Ast, resolver: NameResolver, locals?: Map<string, unknown>): unknown {
  const root: Scope | null = locals ? { vars: locals, parent: null } : null;
  try {
    return ev(ast, root, resolver);
  } catch (e) {
    if (e instanceof RangeError && /stack/i.test(e.message)) {
      throw new EvalError("Maximum recursion depth exceeded");
    }
    throw e;
  }
}

function ev(node: Ast, scope: Scope | null, r: NameResolver): unknown {
  switch (node.kind) {
    case "num":
    case "str":
    case "bool":
      return node.value;
    case "null":
      return null;
    case "ident": {
      const hit = lookup(scope, node.name);
      if (hit.found) return hit.value;
      return r.resolve(node.name);
    }
    case "array":
      return node.items.map((it) => ev(it, scope, r));
    case "object": {
      const o: Record<string, unknown> = {};
      for (const e of node.entries) o[e.key] = ev(e.value, scope, r);
      return o;
    }
    case "unary": {
      const v = ev(node.operand, scope, r);
      if (node.op === "!") return !truthy(v);
      if (typeof v !== "number") throw new EvalError(`Cannot negate ${typeName(v)}`);
      return -v;
    }
    case "logic": {
      const l = ev(node.left, scope, r);
      if (node.op === "&&") return truthy(l) ? ev(node.right, scope, r) : l;
      if (node.op === "||") return truthy(l) ? l : ev(node.right, scope, r);
      return l ?? ev(node.right, scope, r); // ??
    }
    case "binary":
      return binop(node.op, ev(node.left, scope, r), ev(node.right, scope, r));
    case "ternary":
      return truthy(ev(node.cond, scope, r))
        ? ev(node.then, scope, r)
        : ev(node.else, scope, r);
    case "lambda": {
      const { params, body } = node;
      return (...args: unknown[]) => {
        const vars = new Map<string, unknown>();
        for (let i = 0; i < params.length; i++) vars.set(params[i]!, args[i]);
        return ev(body, { vars, parent: scope }, r);
      };
    }
    case "call": {
      const fn = ev(node.callee, scope, r);
      if (typeof fn !== "function")
        throw new EvalError(`${describeCallee(node.callee)} is not a function`);
      const args = node.args.map((a) => ev(a, scope, r));
      return fn(...args);
    }
    case "member": {
      const obj = ev(node.object, scope, r);
      return member(obj, node.property);
    }
    case "index": {
      const obj = ev(node.object, scope, r);
      const idx = ev(node.index, scope, r);
      return index(obj, idx);
    }
  }
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function describeCallee(c: Ast): string {
  if (c.kind === "ident") return `'${c.name}'`;
  if (c.kind === "member") return `'.${c.property}'`;
  return "value";
}

function binop(op: string, l: unknown, rv: unknown): unknown {
  switch (op) {
    case "+":
      if (typeof l === "number" && typeof rv === "number") return l + rv;
      if (typeof l === "string" || typeof rv === "string") return toStr(l) + toStr(rv);
      if (Array.isArray(l) && Array.isArray(rv)) return [...l, ...rv];
      throw new EvalError(`Cannot add ${typeName(l)} and ${typeName(rv)}`);
    case "-":
    case "*":
    case "/":
    case "%":
    case "**": {
      if (typeof l !== "number" || typeof rv !== "number")
        throw new EvalError(`Cannot apply '${op}' to ${typeName(l)} and ${typeName(rv)}`);
      if (op === "-") return l - rv;
      if (op === "*") return l * rv;
      if (op === "/") return l / rv;
      if (op === "%") return l % rv;
      return l ** rv;
    }
    case "==":
      return deepEqual(l, rv, 100_000);
    case "!=":
      return !deepEqual(l, rv, 100_000);
    case "<":
    case ">":
    case "<=":
    case ">=": {
      if (typeof l === "number" && typeof rv === "number") return compare(op, l, rv);
      if (typeof l === "string" && typeof rv === "string") return compare(op, l, rv);
      throw new EvalError(`Cannot compare ${typeName(l)} and ${typeName(rv)}`);
    }
    default:
      throw new EvalError(`Unknown operator '${op}'`);
  }
}

function compare(op: string, l: number | string, r: number | string): boolean {
  if (op === "<") return l < r;
  if (op === ">") return l > r;
  if (op === "<=") return l <= r;
  return l >= r;
}

function toStr(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return String(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function member(obj: unknown, prop: string): unknown {
  if (obj === null || obj === undefined)
    throw new EvalError(`Cannot read '${prop}' of ${obj === null ? "null" : "undefined"}`);
  if (typeof obj === "string" || Array.isArray(obj)) {
    if (prop === "length") return obj.length;
    throw new EvalError(`Unknown property '${prop}' on ${typeName(obj)} (only .length)`);
  }
  if (isPlainObject(obj)) return obj[prop];
  throw new EvalError(`Cannot read '${prop}' of ${typeName(obj)}`);
}

function index(obj: unknown, idx: unknown): unknown {
  if (Array.isArray(obj) || typeof obj === "string") {
    if (typeof idx !== "number") throw new EvalError(`Index must be a number`);
    return obj[idx < 0 ? obj.length + idx : idx];
  }
  if (isPlainObject(obj)) {
    if (typeof idx !== "string" && typeof idx !== "number")
      throw new EvalError(`Object key must be a string`);
    return obj[String(idx)];
  }
  throw new EvalError(`Cannot index ${typeName(obj)}`);
}
