import { EvalError } from "./expr/eval.ts";
import { isPlainObject, truthy } from "./values.ts";

/** Serializable action objects — returned by set()/toggle(), dispatched by the host UI. */
export interface SetAction {
  __action: "set";
  name: string;
  /** Omitted → use the event payload (e.g. text input value) at dispatch time. */
  value?: unknown;
  hasValue: boolean;
}

export function isAction(v: unknown): v is SetAction {
  return isPlainObject(v) && v["__action"] === "set";
}

/** UI spec node — a serializable, React-like element tree built by ui.* helpers. */
export interface UiSpec {
  __ui: string;
  props: Record<string, unknown>;
  children: UiSpec[];
}

export function isUiSpec(v: unknown): v is UiSpec {
  return isPlainObject(v) && typeof v["__ui"] === "string";
}

function uiNode(tag: string, props: Record<string, unknown>, children: unknown[] = []): UiSpec {
  const flat: UiSpec[] = [];
  const push = (c: unknown): void => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) {
      for (const x of c) push(x);
      return;
    }
    if (isUiSpec(c)) flat.push(c);
    else flat.push(uiNode("text", { value: c }));
  };
  for (const c of children) push(c);
  return { __ui: tag, props, children: flat };
}

const num = (v: unknown, fn: string): number => {
  if (typeof v !== "number") throw new EvalError(`${fn}: expected a number`);
  return v;
};
const arr = (v: unknown, fn: string): unknown[] => {
  if (!Array.isArray(v)) throw new EvalError(`${fn}: expected an array`);
  return v;
};
const func = (v: unknown, fn: string): ((...a: unknown[]) => unknown) => {
  if (typeof v !== "function") throw new EvalError(`${fn}: expected a function`);
  return v as (...a: unknown[]) => unknown;
};

export function makeStdlib(): Record<string, unknown> {
  const lib: Record<string, unknown> = {
    // ---- math ----
    abs: (x: unknown) => Math.abs(num(x, "abs")),
    min: (...xs: unknown[]) => Math.min(...xs.map((x) => num(x, "min"))),
    max: (...xs: unknown[]) => Math.max(...xs.map((x) => num(x, "max"))),
    floor: (x: unknown) => Math.floor(num(x, "floor")),
    ceil: (x: unknown) => Math.ceil(num(x, "ceil")),
    round: (x: unknown) => Math.round(num(x, "round")),
    sqrt: (x: unknown) => Math.sqrt(num(x, "sqrt")),
    pow: (a: unknown, b: unknown) => num(a, "pow") ** num(b, "pow"),

    // ---- sequences ----
    range: (a: unknown, b?: unknown, step?: unknown) => {
      const lo = b === undefined ? 0 : num(a, "range");
      const hi = b === undefined ? num(a, "range") : num(b, "range");
      const st = step === undefined ? 1 : num(step, "range");
      if (st === 0) throw new EvalError("range: step must not be 0");
      const out: number[] = [];
      if (st > 0) for (let i = lo; i < hi; i += st) out.push(i);
      else for (let i = lo; i > hi; i += st) out.push(i);
      if (out.length > 10_000_000) throw new EvalError("range: too large");
      return out;
    },
    len: (x: unknown) => {
      if (typeof x === "string" || Array.isArray(x)) return x.length;
      if (isPlainObject(x)) return Object.keys(x).length;
      throw new EvalError("len: expected string, array, or object");
    },
    map: (a: unknown, f: unknown) => arr(a, "map").map((v, i) => func(f, "map")(v, i)),
    filter: (a: unknown, f: unknown) =>
      arr(a, "filter").filter((v, i) => truthy(func(f, "filter")(v, i))),
    reduce: (a: unknown, f: unknown, init: unknown) =>
      arr(a, "reduce").reduce((acc, v, i) => func(f, "reduce")(acc, v, i), init),
    sum: (a: unknown) => arr(a, "sum").reduce((s: number, v) => s + num(v, "sum"), 0),
    sort: (a: unknown, f?: unknown) => {
      const copy = [...arr(a, "sort")];
      if (f !== undefined) {
        const cmp = func(f, "sort");
        copy.sort((x, y) => num(cmp(x, y), "sort comparator"));
      } else {
        copy.sort((x, y) => {
          if (typeof x === "number" && typeof y === "number") return x - y;
          return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
        });
      }
      return copy;
    },
    reverse: (a: unknown) => [...arr(a, "reverse")].reverse(),
    includes: (a: unknown, v: unknown) => arr(a, "includes").includes(v),
    concat: (...xs: unknown[]) => {
      if (xs.every((x) => Array.isArray(x))) return (xs as unknown[][]).flat(1);
      return xs.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("");
    },
    join: (a: unknown, sep: unknown = ",") =>
      arr(a, "join")
        .map((v) => (typeof v === "string" ? v : String(v)))
        .join(String(sep)),
    split: (s: unknown, sep: unknown) => {
      if (typeof s !== "string" || typeof sep !== "string")
        throw new EvalError("split: expected (string, string)");
      return s.split(sep);
    },
    slice: (x: unknown, a: unknown, b?: unknown) => {
      if (typeof x === "string" || Array.isArray(x))
        return x.slice(num(a, "slice"), b === undefined ? undefined : num(b, "slice"));
      throw new EvalError("slice: expected string or array");
    },
    push: (a: unknown, ...vs: unknown[]) => [...arr(a, "push"), ...vs],
    first: (a: unknown) => arr(a, "first")[0],
    last: (a: unknown) => {
      const xs = arr(a, "last");
      return xs[xs.length - 1];
    },
    indexOf: (a: unknown, v: unknown) => arr(a, "indexOf").indexOf(v),

    // ---- objects ----
    keys: (o: unknown) => {
      if (!isPlainObject(o)) throw new EvalError("keys: expected an object");
      return Object.keys(o);
    },
    values: (o: unknown) => {
      if (!isPlainObject(o)) throw new EvalError("values: expected an object");
      return Object.values(o);
    },
    get: (o: unknown, k: unknown, dflt?: unknown) => {
      let v: unknown;
      if (Array.isArray(o)) v = o[num(k, "get")];
      else if (isPlainObject(o)) v = o[String(k)];
      else throw new EvalError("get: expected object or array");
      return v === undefined ? dflt : v;
    },
    /** Immutable set: returns a copy of the array/object with key set. */
    assoc: (o: unknown, k: unknown, v: unknown) => {
      if (Array.isArray(o)) {
        const i = num(k, "assoc");
        const copy = [...o];
        copy[i] = v;
        return copy;
      }
      if (isPlainObject(o)) return { ...o, [String(k)]: v };
      throw new EvalError("assoc: expected object or array");
    },
    merge: (...os: unknown[]) => {
      const out: Record<string, unknown> = {};
      for (const o of os) {
        if (!isPlainObject(o)) throw new EvalError("merge: expected objects");
        Object.assign(out, o);
      }
      return out;
    },

    // ---- strings / conversion ----
    str: (v: unknown) => (typeof v === "string" ? v : v === undefined ? "undefined" : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)),
    num: (v: unknown) => {
      const n = typeof v === "number" ? v : Number(v);
      if (Number.isNaN(n)) throw new EvalError(`num: cannot convert ${JSON.stringify(v)}`);
      return n;
    },
    upper: (s: unknown) => String(s).toUpperCase(),
    lower: (s: unknown) => String(s).toLowerCase(),
    trim: (s: unknown) => String(s).trim(),
    replaceAll: (s: unknown, find: unknown, rep: unknown) =>
      String(s).split(String(find)).join(String(rep)),
    charCode: (s: unknown, i: unknown = 0) => String(s).charCodeAt(num(i, "charCode")),
    fromCharCode: (...codes: unknown[]) =>
      String.fromCharCode(...codes.map((c) => num(c, "fromCharCode"))),
    startsWith: (s: unknown, p: unknown) => String(s).startsWith(String(p)),

    // ---- control ----
    /**
     * The iteration primitive: while(init, cond, body) threads a state value
     * through body until cond(state) is falsy. Bounded to guard the UI thread.
     */
    while: (init: unknown, cond: unknown, body: unknown, maxIter: unknown = 1_000_000) => {
      const c = func(cond, "while");
      const b = func(body, "while");
      const cap = num(maxIter, "while");
      let state = init;
      let i = 0;
      while (truthy(c(state))) {
        state = b(state);
        if (++i > cap) throw new EvalError(`while: exceeded ${cap} iterations`);
      }
      return state;
    },

    // ---- actions (dispatched by the host on UI events) ----
    set: (name: unknown, ...rest: unknown[]): SetAction => {
      if (typeof name !== "string") throw new EvalError("set: first arg must be a variable name");
      return rest.length > 0
        ? { __action: "set", name, value: rest[0], hasValue: true }
        : { __action: "set", name, hasValue: false };
    },

    // ---- ui ----
    ui: {
      text: (value: unknown, props?: unknown) =>
        uiNode("text", { value, ...(isPlainObject(props) ? props : {}) }),
      h1: (value: unknown) => uiNode("h1", { value }),
      h2: (value: unknown) => uiNode("h2", { value }),
      button: (label: unknown, action?: unknown, props?: unknown) =>
        uiNode("button", { label, action, ...(isPlainObject(props) ? props : {}) }),
      input: (value: unknown, action?: unknown, props?: unknown) =>
        uiNode("input", { value, action, ...(isPlainObject(props) ? props : {}) }),
      checkbox: (checked: unknown, action?: unknown, props?: unknown) =>
        uiNode("checkbox", { checked, action, ...(isPlainObject(props) ? props : {}) }),
      row: (...children: unknown[]) => uiNode("row", {}, children),
      column: (...children: unknown[]) => uiNode("column", {}, children),
      card: (...children: unknown[]) => uiNode("card", {}, children),
    },
  };
  return lib;
}

export const STDLIB = makeStdlib();
export const STDLIB_NAMES = new Set<string>(Object.keys(STDLIB));
