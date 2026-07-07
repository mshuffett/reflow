# Reflow

A reactive, node-based visual programming language and editor. One reactive graph,
two synchronized views — a **notebook** of expression cells and a **canvas** of wired
nodes — plus a live **React view** rendered from the program itself.

| Notebook mode | Canvas (node) mode |
| --- | --- |
| ![notebook](docs/notebook.png) | ![canvas](docs/canvas.png) |

## Highlights

- **Reactive engine** (`@reflow/core`): dirty-propagation scheduler over a DAG with
  memoized outputs and equality-pruned change events. Recompute cost is **O(affected
  subgraph)**, not graph size. Measured: a 10,000-node chain updates end-to-end in
  ~17 ms (**≈560k node updates/sec**); a 10,000-node fanout in ~10 ms.
- **Turing complete**: recursion via lambda cells and function subgraphs (`call` node,
  lazy `if`), unbounded-but-guarded iteration via `while`. Verified by real programs run
  as tests: a Turing machine simulator and Rule 110, both checked against independent
  plain-JS reference implementations, plus fib/ackermann/mutual recursion.
- **Automatically persistent or ephemeral variables**: `count = var(0)` is
  session-only; `best = pvar(0)` auto-loads on startup and auto-saves on every write
  (debounced) through a pluggable adapter — file on Node, localStorage in the browser.
  Writes look identical either way; persistence is a property of the variable.
- **One graph, two views**: a notebook cell *is* a graph node (type `expr`); its
  dependencies are auto-wired from the free identifiers in its code. Primitive nodes
  (`add`, `if`, `while`, `variable`, `call`, …) connect with explicit port edges.
  Edit in either mode; the other updates live.
- **React views from the language**: a cell named `view` built with `ui.*` produces a
  serializable element tree that the frontend renders as real React components. Event
  handlers are serializable actions (`set('count', count + 1)`) dispatched back into
  the engine, which reactively rebuilds the view.

## The language

Cells are single pure expressions (`name = expr`), JS-flavoured:

```text
count   = var(0)                          // ephemeral variable
best    = pvar(0)                         // persistent variable (auto-saved/restored)
doubled = count * 2                       // reactive: recomputes when count changes
fib     = n => n < 2 ? n : fib(n-1) + fib(n-2)
fibs    = map(range(10), i => fib(i))
view    = ui.column(
            ui.h1('Counter'),
            ui.text('Count: ' + count),
            ui.row(ui.button('+1', set('count', count + 1)))
          )
```

Literals, arrays `[..]`, objects `{a: 1}`, lambdas `(a, b) => ...`, ternary, `&&`/`||`/`??`,
member/index access, and a pure stdlib: `map filter reduce range len sum sort join split
slice push assoc merge keys values get str num while(init, cond, body) …` and the `ui.*`
builders. Mutual recursion between cells works (lambda-body references are late-bound and
create no definition-order cycle). Iteration state is threaded functionally:

```text
final = while({tape: {}, pos: 0, state: 'A', steps: 0},
              s => s.state != 'H',
              s => tmStep(s), 100000)      // a Turing machine, from the test suite
```

## Architecture

```
packages/core      the language + engine (no DOM deps)
  src/expr/        lexer, Pratt parser, evaluator, free-variable analysis
  src/engine.ts    reactive scheduler (topo order via Kahn, min-heap flush, cycle
                   detection & recovery), name resolution, function-graph evaluator
  src/stdlib.ts    pure stdlib, ui.* spec builders, set() actions
  src/variables.ts VariableStore + persistence adapters (memory/localStorage; file
                   adapter in src/persistence/file.ts, Node-only)
  src/nodetypes.ts primitive node registry (add/if/while/variable/call/…)
apps/web           React + Vite + @xyflow/react editor
  Notebook / Canvas / Inspector / ViewRenderer, engine bridged via
  useSyncExternalStore; graph doc auto-saved to localStorage
```

Design notes:

- The reactive graph is **acyclic**; Turing-completeness lives in the *function layer*
  (recursion + `while`), so evaluation always terminates or errors cleanly (call-depth
  cap, iteration caps) — the editor never hangs.
- Free identifiers referenced only inside lambda bodies are **deferred deps**: resolved
  at call time, no topological edge (enabling mutual recursion), with change propagation
  through a separate subscription channel that converges on cycles.
- Errors are first-class per node: parse errors, eval errors, cycles, and upstream
  errors propagate with provenance and recover automatically when fixed.

## Run it

```bash
pnpm install
pnpm test        # 88 core tests: parser/eval/engine/variables/functions/programs/perf
pnpm dev         # web editor at http://localhost:5199
pnpm e2e         # 9 Playwright end-to-end tests (needs: pnpm --filter @reflow/web exec playwright install chromium)
```

## Verification

- **Core (vitest, 88 tests)**: parser + evaluator semantics; incremental recompute
  proofs (compute-count assertions); cycle detection/recovery; error propagation;
  persistence round-trips through a real file; recursive/mutually-recursive programs;
  Turing machine + Rule 110 vs JS references; performance bounds.
- **E2E (Playwright, 9 tests)**: seeded app renders; view buttons dispatch actions and
  update notebook + canvas live; cell add/edit/delete with inline errors; fib program
  typed into the notebook; **pvar survives page reload while var resets**; palette +
  inspector editing on the canvas; edge creation by dragging between ports; cross-mode
  sync (edit in canvas, verify in notebook). No uncaught page errors allowed.
