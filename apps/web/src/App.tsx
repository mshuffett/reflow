import { useState } from "react";
import { Canvas } from "./Canvas";
import { Notebook } from "./Notebook";
import { store, useEngineVersion } from "./store";
import { ViewRenderer } from "./ViewRenderer";

type Mode = "notebook" | "canvas";

export function App(): JSX.Element {
  const [mode, setMode] = useState<Mode>("notebook");
  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">
          Reflow <span className="logo-sub">reactive visual programming</span>
        </div>
        <div className="mode-toggle">
          <button
            data-testid="mode-notebook"
            className={mode === "notebook" ? "active" : ""}
            onClick={() => setMode("notebook")}
          >
            Notebook
          </button>
          <button
            data-testid="mode-canvas"
            className={mode === "canvas" ? "active" : ""}
            onClick={() => setMode("canvas")}
          >
            Canvas
          </button>
        </div>
        <button className="reset" data-testid="reset-demo" onClick={() => store.resetToDemo()}>
          Reset demo
        </button>
      </header>
      <main className="main">
        <section className="workspace">{mode === "notebook" ? <Notebook /> : <Canvas />}</section>
        <aside className="view-panel" data-testid="view-panel">
          <div className="view-panel-title">View</div>
          <LiveView />
        </aside>
      </main>
    </div>
  );
}

function LiveView(): JSX.Element {
  useEngineVersion();
  const e = store.engine;
  const err = e.nodeIds().some((id) => e.getNode(id)?.name === "view") ? e.getError("view") : null;
  const spec = err ? null : e.getOutput("view");
  if (err) return <div className="view-error">view error: {err}</div>;
  if (!spec)
    return (
      <div className="view-empty">
        Define a cell named <code>view</code> using <code>ui.*</code> to render an app here.
      </div>
    );
  return <ViewRenderer spec={spec} dispatch={(a, p) => store.dispatch(a, p)} />;
}
