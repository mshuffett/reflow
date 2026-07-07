import { describe, expect, it } from "vitest";
import { freeVars, parseCellText, ParseError, parseExpr } from "../src/expr/parser.ts";

describe("parser", () => {
  it("parses literals", () => {
    expect(parseExpr("42")).toEqual({ kind: "num", value: 42 });
    expect(parseExpr("4.5e2")).toEqual({ kind: "num", value: 450 });
    expect(parseExpr('"hi\\n"')).toEqual({ kind: "str", value: "hi\n" });
    expect(parseExpr("'a'")).toEqual({ kind: "str", value: "a" });
    expect(parseExpr("true")).toEqual({ kind: "bool", value: true });
    expect(parseExpr("null")).toEqual({ kind: "null" });
  });

  it("respects arithmetic precedence", () => {
    const ast = parseExpr("1 + 2 * 3");
    expect(ast).toMatchObject({
      kind: "binary",
      op: "+",
      right: { kind: "binary", op: "*" },
    });
  });

  it("parses comparison chains and logic levels", () => {
    expect(parseExpr("a < b && c == d || !e")).toMatchObject({ kind: "logic", op: "||" });
  });

  it("parses ternary right-associatively", () => {
    const ast = parseExpr("a ? 1 : b ? 2 : 3");
    expect(ast).toMatchObject({ kind: "ternary", else: { kind: "ternary" } });
  });

  it("parses exponent right-associatively", () => {
    expect(parseExpr("2 ** 3 ** 2")).toMatchObject({
      kind: "binary",
      op: "**",
      right: { kind: "binary", op: "**" },
    });
  });

  it("parses lambdas: single param, parens, zero params", () => {
    expect(parseExpr("x => x + 1")).toMatchObject({ kind: "lambda", params: ["x"] });
    expect(parseExpr("(a, b) => a * b")).toMatchObject({ kind: "lambda", params: ["a", "b"] });
    expect(parseExpr("() => 0")).toMatchObject({ kind: "lambda", params: [] });
    // grouped expression is NOT a lambda
    expect(parseExpr("(a)")).toEqual({ kind: "ident", name: "a" });
  });

  it("parses nested lambda in call args", () => {
    const ast = parseExpr("map(xs, (x) => x * 2)");
    expect(ast).toMatchObject({ kind: "call", args: [{ kind: "ident" }, { kind: "lambda" }] });
  });

  it("parses arrays, objects, member, index", () => {
    expect(parseExpr("[1, 2, 3]")).toMatchObject({ kind: "array" });
    expect(parseExpr("{a: 1, 'b c': 2}")).toMatchObject({
      kind: "object",
      entries: [{ key: "a" }, { key: "b c" }],
    });
    expect(parseExpr("a.b.c")).toMatchObject({
      kind: "member",
      property: "c",
      object: { kind: "member", property: "b" },
    });
    expect(parseExpr("a[i + 1]")).toMatchObject({ kind: "index" });
  });

  it("parses calls with member callees and chained calls", () => {
    expect(parseExpr("ui.button('hi', set('x', 1))")).toMatchObject({
      kind: "call",
      callee: { kind: "member", property: "button" },
    });
  });

  it("skips comments", () => {
    expect(parseExpr("1 + // comment\n 2")).toMatchObject({ kind: "binary", op: "+" });
  });

  it("reports errors with position", () => {
    expect(() => parseExpr("1 +")).toThrow(ParseError);
    expect(() => parseExpr("(1")).toThrow(/Expected '\)'/);
    expect(() => parseExpr("@")).toThrow(/Unexpected character/);
    expect(() => parseExpr("'oops")).toThrow(/Unterminated/);
  });
});

describe("freeVars", () => {
  const fv = (src: string): string[] => [...freeVars(parseExpr(src))].sort();

  it("finds identifiers", () => {
    expect(fv("a + b * c")).toEqual(["a", "b", "c"]);
  });

  it("excludes lambda-bound params", () => {
    expect(fv("x => x + y")).toEqual(["y"]);
    expect(fv("(a, b) => a + b + c")).toEqual(["c"]);
  });

  it("excludes member properties and object keys", () => {
    expect(fv("obj.prop + {key: v}.key")).toEqual(["obj", "v"]);
  });

  it("includes index expressions", () => {
    expect(fv("arr[i]")).toEqual(["arr", "i"]);
  });

  it("nested lambdas shadow correctly", () => {
    expect(fv("x => (x => x)(x) + z")).toEqual(["z"]);
  });
});

describe("parseCellText", () => {
  it("splits name = code", () => {
    expect(parseCellText("total = price * qty")).toEqual({ name: "total", code: "price * qty" });
  });
  it("does not split == or => or <=", () => {
    expect(parseCellText("a == b")).toEqual({ name: null, code: "a == b" });
    expect(parseCellText("x => x + 1")).toEqual({ name: null, code: "x => x + 1" });
  });
  it("named lambda cells work", () => {
    expect(parseCellText("f = x => x * 2")).toEqual({ name: "f", code: "x => x * 2" });
  });
  it("bare expressions have no name", () => {
    expect(parseCellText("1 + 2")).toEqual({ name: null, code: "1 + 2" });
  });
  it("multiline code preserved", () => {
    expect(parseCellText("m = [1,\n2]")).toEqual({ name: "m", code: "[1,\n2]" });
  });
});
