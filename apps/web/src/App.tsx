import { useState } from "react";
import { Canvas } from "./Canvas";
import { Notebook } from "./Notebook";
import { store, useEngineVersion } from "./store";

type Mode = "notebook" | "canvas";

export function App(): JSX.Element {
  const [mode, setMode] = useState<Mode>("notebook");
  useEngineVersion();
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
        {!store.connected && (
          <span className="conn-status" data-testid="conn-status">
            connecting to hub…
          </span>
        )}
        <button className="reset" data-testid="reset-demo" onClick={() => store.resetToDemo()}>
          Reset demo
        </button>
      </header>
      <main className="main">
        <section className="workspace">
          {!store.connected && store.order.length === 0 ? (
            <div className="hub-missing">
              Waiting for the Reflow hub on <code>:5200</code> — start it with <code>pnpm dev:hub</code>.
            </div>
          ) : mode === "notebook" ? (
            <Notebook />
          ) : (
            <Canvas />
          )}
        </section>
      </main>
    </div>
  );
}
