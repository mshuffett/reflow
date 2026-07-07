/** Shared value utilities. Values in Reflow are plain JS data: numbers, strings,
 * booleans, null/undefined, arrays, plain objects, and functions (lambdas). */

export type Value = unknown;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Structural equality with a work budget. Used to prune change propagation —
 * returning `false` for actually-equal values is safe (just extra recompute),
 * so when the budget runs out we bail with `false` instead of scanning huge values.
 */
export function deepEqual(a: unknown, b: unknown, budget = 2000): boolean {
  return eq(a, b, { n: budget });
}

function eq(a: unknown, b: unknown, budget: { n: number }): boolean {
  if (--budget.n < 0) return false;
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!eq(a[i], b[i], budget)) return false;
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!eq(a[k], b[k], budget)) return false;
    }
    return true;
  }
  return false;
}

export function truthy(v: unknown): boolean {
  return !!v;
}

/** Human-readable rendering of a value for notebook/node display. */
export function formatValue(v: unknown, maxLen = 200): string {
  const s = fmt(v);
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

function fmt(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "function") return "ƒ";
  if (typeof v === "string") return JSON.stringify(v);
  try {
    return JSON.stringify(v, (_k, val) => (typeof val === "function" ? "ƒ" : val)) ?? String(v);
  } catch {
    return String(v);
  }
}
