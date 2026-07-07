import { describe, expect, it } from "vitest";
import { EvalError, evaluate, type NameResolver } from "../src/expr/eval.ts";
import { parseExpr } from "../src/expr/parser.ts";
import { STDLIB } from "../src/stdlib.ts";

const stdResolver: NameResolver = {
  resolve(name) {
    if (name in STDLIB) return STDLIB[name];
    throw new EvalError(`'${name}' is not defined`);
  },
};

const run = (src: string, locals?: Record<string, unknown>): unknown =>
  evaluate(parseExpr(src), stdResolver, locals ? new Map(Object.entries(locals)) : undefined);

describe("evaluator", () => {
  it("arithmetic and precedence", () => {
    expect(run("1 + 2 * 3 - 4 / 2")).toBe(5);
    expect(run("2 ** 3 ** 2")).toBe(512);
    expect(run("7 % 3")).toBe(1);
    expect(run("-3 + 1")).toBe(-2);
  });

  it("string concat and comparisons", () => {
    expect(run("'a' + 'b' + 1")).toBe("ab1");
    expect(run("'a' < 'b'")).toBe(true);
    expect(run("2 <= 2 && 3 > 1")).toBe(true);
  });

  it("structural equality for == on arrays/objects", () => {
    expect(run("[1, [2]] == [1, [2]]")).toBe(true);
    expect(run("{a: 1} == {a: 2}")).toBe(false);
    expect(run("{a: 1} != {b: 1}")).toBe(true);
  });

  it("logic short-circuits", () => {
    expect(run("false && missingFn()")).toBe(false);
    expect(run("true || missingFn()")).toBe(true);
    expect(run("null ?? 5")).toBe(5);
  });

  it("ternary", () => {
    expect(run("1 < 2 ? 'yes' : 'no'")).toBe("yes");
  });

  it("lambdas and closures", () => {
    expect(run("((x) => x * 2)(21)")).toBe(42);
    expect(run("((a) => (b) => a + b)(40)(2)")).toBe(42);
  });

  it("higher-order stdlib: map/filter/reduce/range", () => {
    expect(run("map(range(4), x => x * x)")).toEqual([0, 1, 4, 9]);
    expect(run("filter(range(10), x => x % 2 == 0)")).toEqual([0, 2, 4, 6, 8]);
    expect(run("reduce(range(5), (acc, x) => acc + x, 0)")).toBe(10);
    expect(run("sum(range(101))")).toBe(5050);
    expect(run("range(2, 8, 2)")).toEqual([2, 4, 6]);
  });

  it("while builtin threads state", () => {
    expect(run("while(0, s => s < 10, s => s + 3)")).toBe(12);
    // collatz steps from 27 (classic): state = {n, steps}
    expect(
      run("while({n: 27, steps: 0}, s => s.n != 1, s => {n: s.n % 2 == 0 ? s.n / 2 : 3 * s.n + 1, steps: s.steps + 1}).steps"),
    ).toBe(111);
  });

  it("while iteration cap raises", () => {
    expect(() => run("while(0, s => true, s => s + 1, 100)")).toThrow(/exceeded 100/);
  });

  it("member and index access", () => {
    expect(run("{a: {b: [10, 20]}}.a.b[1]")).toBe(20);
    expect(run("'hello'.length")).toBe(5);
    expect(run("[1,2,3][-1]")).toBe(3);
    expect(run("'abc'[1]")).toBe("b");
  });

  it("objects and arrays with locals", () => {
    expect(run("assoc(t, 2, 'x')", { t: ["a", "b", "c"] })).toEqual(["a", "b", "x"]);
    expect(run("merge({a: 1}, {b: 2})")).toEqual({ a: 1, b: 2 });
  });

  it("string helpers", () => {
    expect(run("join(split('a,b,c', ','), '-')")).toBe("a-b-c");
    expect(run("fromCharCode(72, 105)")).toBe("Hi");
    expect(run("charCode('A')")).toBe(65);
  });

  it("set() builds actions", () => {
    expect(run("set('count', 5)")).toEqual({ __action: "set", name: "count", value: 5, hasValue: true });
    expect(run("set('name')")).toEqual({ __action: "set", name: "name", hasValue: false });
  });

  it("ui builders create spec trees and flatten children", () => {
    const spec = run("ui.column(ui.h1('App'), map([1,2], i => ui.text(i)))") as {
      __ui: string;
      children: { __ui: string; props: Record<string, unknown> }[];
    };
    expect(spec.__ui).toBe("column");
    expect(spec.children.length).toBe(3);
    expect(spec.children[1]).toMatchObject({ __ui: "text", props: { value: 1 } });
  });

  it("clear errors for type mistakes", () => {
    expect(() => run("1 + [2]")).toThrow(/Cannot add number and array/);
    expect(() => run("'a' - 1")).toThrow(/Cannot apply '-'/);
    expect(() => run("nope(1)")).toThrow(/'nope' is not defined/);
    expect(() => run("(5)(1)")).toThrow(/is not a function/);
    expect(() => run("null.x")).toThrow(/Cannot read 'x' of null/);
  });

  it("deep recursion is reported, not a crash", () => {
    // self-recursion through a local binding
    expect(() =>
      run("(f => f(f))(self => self(self))"),
    ).toThrow(/recursion|call depth/i);
  });
});
