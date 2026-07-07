/** Reflow expression language: a small, pure, JS-flavoured expression grammar.
 *
 *   literals: 1, 2.5, "s", 's', true, false, null
 *   arrays [1,2], objects {a: 1, "b": 2}
 *   arithmetic + - * / % **, comparison < > <= >= == !=, logic && || ! ??
 *   ternary c ? a : b
 *   lambdas: x => x + 1, (a, b) => a * b, () => 0
 *   calls f(x), member obj.key, index arr[i]
 *   comments: // to end of line
 *
 * There are no statements and no mutation — cells are single expressions.
 */

export type Ast =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "bool"; value: boolean }
  | { kind: "null" }
  | { kind: "ident"; name: string }
  | { kind: "array"; items: Ast[] }
  | { kind: "object"; entries: { key: string; value: Ast }[] }
  | { kind: "unary"; op: "!" | "-"; operand: Ast }
  | { kind: "binary"; op: string; left: Ast; right: Ast }
  | { kind: "logic"; op: "&&" | "||" | "??"; left: Ast; right: Ast }
  | { kind: "ternary"; cond: Ast; then: Ast; else: Ast }
  | { kind: "call"; callee: Ast; args: Ast[] }
  | { kind: "member"; object: Ast; property: string }
  | { kind: "index"; object: Ast; index: Ast }
  | { kind: "lambda"; params: string[]; body: Ast };

export class ParseError extends Error {
  constructor(message: string, public pos: number) {
    super(message);
    this.name = "ParseError";
  }
}

interface Tok {
  kind: "num" | "str" | "ident" | "punc" | "eof";
  text: string;
  num?: number;
  pos: number;
}

const PUNC2 = ["=>", "**", "==", "!=", "<=", ">=", "&&", "||", "??"];
const PUNC1 = "+-*/%<>!?:()[]{},.";

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c >= "0" && c <= "9") {
      const start = i;
      while (i < n && /[0-9]/.test(src[i]!)) i++;
      if (src[i] === "." && /[0-9]/.test(src[i + 1] ?? "")) {
        i++;
        while (i < n && /[0-9]/.test(src[i]!)) i++;
      }
      if (src[i] === "e" || src[i] === "E") {
        let j = i + 1;
        if (src[j] === "+" || src[j] === "-") j++;
        if (/[0-9]/.test(src[j] ?? "")) {
          i = j;
          while (i < n && /[0-9]/.test(src[i]!)) i++;
        }
      }
      const text = src.slice(start, i);
      toks.push({ kind: "num", text, num: Number(text), pos: start });
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      i++;
      let s = "";
      while (i < n && src[i] !== c) {
        if (src[i] === "\\") {
          const e = src[i + 1];
          if (e === "n") s += "\n";
          else if (e === "t") s += "\t";
          else if (e === "\\") s += "\\";
          else if (e === c) s += c;
          else if (e === undefined) throw new ParseError("Unterminated string", start);
          else s += e;
          i += 2;
        } else {
          s += src[i];
          i++;
        }
      }
      if (i >= n) throw new ParseError("Unterminated string", start);
      i++;
      toks.push({ kind: "str", text: s, pos: start });
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(src[i]!)) i++;
      toks.push({ kind: "ident", text: src.slice(start, i), pos: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (PUNC2.includes(two)) {
      toks.push({ kind: "punc", text: two, pos: i });
      i += 2;
      continue;
    }
    if (PUNC1.includes(c)) {
      toks.push({ kind: "punc", text: c, pos: i });
      i++;
      continue;
    }
    throw new ParseError(`Unexpected character '${c}'`, i);
  }
  toks.push({ kind: "eof", text: "", pos: n });
  return toks;
}

class Parser {
  private pos = 0;
  constructor(private toks: Tok[]) {}

  parse(): Ast {
    const e = this.expr();
    const t = this.peek();
    if (t.kind !== "eof") throw new ParseError(`Unexpected '${t.text}'`, t.pos);
    return e;
  }

  private peek(k = 0): Tok {
    return this.toks[Math.min(this.pos + k, this.toks.length - 1)]!;
  }
  private next(): Tok {
    return this.toks[this.pos++]!;
  }
  private isPunc(text: string, k = 0): boolean {
    const t = this.peek(k);
    return t.kind === "punc" && t.text === text;
  }
  private expectPunc(text: string): void {
    const t = this.next();
    if (t.kind !== "punc" || t.text !== text)
      throw new ParseError(`Expected '${text}' but got '${t.text || "end of input"}'`, t.pos);
  }

  private expr(): Ast {
    return this.ternary();
  }

  private ternary(): Ast {
    const cond = this.binary(0);
    if (this.isPunc("?")) {
      this.next();
      const then = this.expr();
      this.expectPunc(":");
      const els = this.expr();
      return { kind: "ternary", cond, then, else: els };
    }
    return cond;
  }

  // Precedence climbing over binary/logic operators.
  private static LEVELS: string[][] = [
    ["??"],
    ["||"],
    ["&&"],
    ["==", "!="],
    ["<", ">", "<=", ">="],
    ["+", "-"],
    ["*", "/", "%"],
  ];

  private binary(level: number): Ast {
    if (level >= Parser.LEVELS.length) return this.exponent();
    let left = this.binary(level + 1);
    const ops = Parser.LEVELS[level]!;
    while (this.peek().kind === "punc" && ops.includes(this.peek().text)) {
      const op = this.next().text;
      const right = this.binary(level + 1);
      left =
        op === "&&" || op === "||" || op === "??"
          ? { kind: "logic", op: op as "&&" | "||" | "??", left, right }
          : { kind: "binary", op, left, right };
    }
    return left;
  }

  // '**' is right-associative and binds tighter than unary on the right: 2 ** 3 ** 2 = 512
  private exponent(): Ast {
    const base = this.unary();
    if (this.isPunc("**")) {
      this.next();
      const exp = this.exponent();
      return { kind: "binary", op: "**", left: base, right: exp };
    }
    return base;
  }

  private unary(): Ast {
    if (this.isPunc("!") || this.isPunc("-")) {
      const op = this.next().text as "!" | "-";
      return { kind: "unary", op, operand: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Ast {
    let e = this.primary();
    for (;;) {
      if (this.isPunc("(")) {
        this.next();
        const args: Ast[] = [];
        while (!this.isPunc(")")) {
          args.push(this.expr());
          if (this.isPunc(",")) this.next();
          else break;
        }
        this.expectPunc(")");
        e = { kind: "call", callee: e, args };
      } else if (this.isPunc(".")) {
        this.next();
        const t = this.next();
        if (t.kind !== "ident") throw new ParseError("Expected property name after '.'", t.pos);
        e = { kind: "member", object: e, property: t.text };
      } else if (this.isPunc("[")) {
        this.next();
        const idx = this.expr();
        this.expectPunc("]");
        e = { kind: "index", object: e, index: idx };
      } else {
        return e;
      }
    }
  }

  /** Detect `( params ) =>` by scanning ahead for the matching ')' followed by '=>'. */
  private isParenLambda(): boolean {
    if (!this.isPunc("(")) return false;
    let depth = 0;
    for (let k = 0; ; k++) {
      const t = this.peek(k);
      if (t.kind === "eof") return false;
      if (t.kind === "punc" && (t.text === "(" || t.text === "[" || t.text === "{")) depth++;
      if (t.kind === "punc" && (t.text === ")" || t.text === "]" || t.text === "}")) {
        depth--;
        if (depth === 0) return this.isPunc("=>", k + 1);
      }
    }
  }

  private primary(): Ast {
    const t = this.peek();
    if (t.kind === "num") {
      this.next();
      return { kind: "num", value: t.num! };
    }
    if (t.kind === "str") {
      this.next();
      return { kind: "str", value: t.text };
    }
    if (t.kind === "ident") {
      if (this.isPunc("=>", 1)) {
        this.next();
        this.next();
        return { kind: "lambda", params: [t.text], body: this.expr() };
      }
      this.next();
      if (t.text === "true") return { kind: "bool", value: true };
      if (t.text === "false") return { kind: "bool", value: false };
      if (t.text === "null") return { kind: "null" };
      return { kind: "ident", name: t.text };
    }
    if (this.isParenLambda()) {
      this.next(); // (
      const params: string[] = [];
      while (!this.isPunc(")")) {
        const p = this.next();
        if (p.kind !== "ident") throw new ParseError("Expected parameter name", p.pos);
        params.push(p.text);
        if (this.isPunc(",")) this.next();
        else break;
      }
      this.expectPunc(")");
      this.expectPunc("=>");
      return { kind: "lambda", params, body: this.expr() };
    }
    if (this.isPunc("(")) {
      this.next();
      const e = this.expr();
      this.expectPunc(")");
      return e;
    }
    if (this.isPunc("[")) {
      this.next();
      const items: Ast[] = [];
      while (!this.isPunc("]")) {
        items.push(this.expr());
        if (this.isPunc(",")) this.next();
        else break;
      }
      this.expectPunc("]");
      return { kind: "array", items };
    }
    if (this.isPunc("{")) {
      this.next();
      const entries: { key: string; value: Ast }[] = [];
      while (!this.isPunc("}")) {
        const k = this.next();
        if (k.kind !== "ident" && k.kind !== "str")
          throw new ParseError("Expected object key", k.pos);
        this.expectPunc(":");
        entries.push({ key: k.text, value: this.expr() });
        if (this.isPunc(",")) this.next();
        else break;
      }
      this.expectPunc("}");
      return { kind: "object", entries };
    }
    throw new ParseError(`Unexpected '${t.text || "end of input"}'`, t.pos);
  }
}

const astCache = new Map<string, Ast | ParseError>();

/** Parse an expression, with a global memo cache (ASTs are immutable). */
export function parseExpr(src: string): Ast {
  let cached = astCache.get(src);
  if (cached === undefined) {
    try {
      cached = new Parser(lex(src)).parse();
    } catch (e) {
      cached = e instanceof ParseError ? e : new ParseError(String(e), 0);
    }
    if (astCache.size > 10_000) astCache.clear();
    astCache.set(src, cached);
  }
  if (cached instanceof ParseError) throw cached;
  return cached;
}

/** Free identifiers of an expression (references not bound by an enclosing lambda). */
export function freeVars(ast: Ast): Set<string> {
  return new Set(freeVarsDetailed(ast).keys());
}

/**
 * Free identifiers classified by when they are read:
 * - 'strict': read while computing the expression's value
 * - 'deferred': only referenced inside lambda bodies — resolved at call time,
 *   so they don't create definition-order (topological) dependencies.
 * A name seen both ways is 'strict'.
 */
export function freeVarsDetailed(ast: Ast): Map<string, "strict" | "deferred"> {
  const free = new Map<string, "strict" | "deferred">();
  walk(ast, new Set(), 0);
  return free;

  function note(name: string, depth: number): void {
    const mode = depth > 0 ? "deferred" : "strict";
    const prev = free.get(name);
    if (prev !== "strict") free.set(name, prev === undefined ? mode : mode === "strict" ? "strict" : prev);
  }

  function walk(node: Ast, bound: Set<string>, depth: number): void {
    switch (node.kind) {
      case "ident":
        if (!bound.has(node.name)) note(node.name, depth);
        return;
      case "lambda": {
        const inner = new Set(bound);
        for (const p of node.params) inner.add(p);
        walk(node.body, inner, depth + 1);
        return;
      }
      case "array":
        for (const it of node.items) walk(it, bound, depth);
        return;
      case "object":
        for (const e of node.entries) walk(e.value, bound, depth);
        return;
      case "unary":
        walk(node.operand, bound, depth);
        return;
      case "binary":
      case "logic":
        walk(node.left, bound, depth);
        walk(node.right, bound, depth);
        return;
      case "ternary":
        walk(node.cond, bound, depth);
        walk(node.then, bound, depth);
        walk(node.else, bound, depth);
        return;
      case "call":
        walk(node.callee, bound, depth);
        for (const a of node.args) walk(a, bound, depth);
        return;
      case "member":
        walk(node.object, bound, depth);
        return;
      case "index":
        walk(node.object, bound, depth);
        walk(node.index, bound, depth);
        return;
      default:
        return; // literals
    }
  }
}

/**
 * Split notebook cell text `name = expr` into a binding name and code.
 * `==`, `=>` and `<=`-style operators never match. Returns null name for bare expressions.
 */
export function parseCellText(text: string): { name: string | null; code: string } {
  const m = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?![=>])\s*([\s\S]*)$/.exec(text);
  if (m) return { name: m[1]!, code: m[2]! };
  return { name: null, code: text };
}
