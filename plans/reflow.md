---
status: active
updated: 2026-07-07
---

# Reflow — reactive node-based visual programming language

## Goal (from Michael, verbatim intent)
Fully working reactive node-based visual programming language/editor. Highly performant,
Turing complete, variables that are automatically persistent or ephemeral. Notebook mode
and node mode. Backend first, thoroughly tested on a non-trivial program; then frontend,
e2e-tested until verified. Must render React (or react-like) views.

## Definition of done
1. `@reflow/core` engine: reactive graph, incremental recompute, variables (persistent/ephemeral),
   functions + recursion + while-loop (Turing complete), expression language for notebook cells.
2. Backend verified by vitest: parser/evaluator/engine unit tests AND non-trivial programs —
   recursive fib + ackermann, a Turing machine simulator, Rule 110 vs JS reference,
   persistence round-trip. Perf benchmark with recorded numbers.
3. `@reflow/web`: node mode (React Flow canvas, live values), notebook mode (cells),
   React view rendering from `ui.*` specs with events dispatching back into the engine,
   localStorage persistence.
4. Playwright e2e green: graph editing, notebook reactivity, view interaction (counter),
   persistence across reload.
5. README + clean repo, small commits throughout.

## Architecture decisions
- **One graph, two views.** Notebook cells ARE nodes (type `expr`) in the same graph document;
  node mode shows primitive nodes and expr nodes alike. Dependencies of a cell are auto-wired
  edges derived from free identifiers in its expression.
- **Reactivity**: push dirty-marking on change → microtask/explicit flush → recompute dirty
  nodes in topological order → equality-pruned change events. Only the affected subgraph
  recomputes (O(dirty)). Compiled ASTs cached per node.
- **Turing completeness** comes from the *function layer*, not the reactive layer: the reactive
  graph stays acyclic; `fn` subgraphs / lambda expressions support recursion, and a `while`
  builtin/node gives unbounded iteration without deep stacks. Proof via TM simulator + Rule 110.
- **Variables**: VariableStore, each var `persistent: boolean`. Persistent vars auto-save
  (debounced) through a pluggable adapter — FileAdapter (Node/tests), LocalStorageAdapter
  (browser), MemoryAdapter (unit tests). Ephemeral vars reset per session. Reads are reactive.
- **Views**: expression stdlib `ui.text/button/input/row/column/...` builds a serializable
  VDOM spec; frontend renders spec → real React elements; handlers carry serializable actions
  (`set("count", count+1)`) dispatched to the engine, which triggers reactive recompute → new spec.
- **Perf**: benchmark deep chain (10k nodes) and wide fanout; report updates/sec in README.

## Stack
pnpm monorepo. core: TS + vitest. web: Vite + React 18 + @xyflow/react + Playwright e2e.

## Progress log
- 2026-07-07: repo scaffolded; tasks #1–#7 created (this file = plan of record).
