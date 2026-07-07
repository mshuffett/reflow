import { useState } from "react";
import { store, useEngineVersion, type NodeView } from "./store";
import { ViewRenderer } from "./ViewRenderer";

/** Notebook mode: every expr node in the graph, as an editable cell. Cells whose
 * value is a UI spec render it inline (toggleable to the raw value). */
export function Notebook(): JSX.Element {
  useEngineVersion();
  const cells = store.order
    .map((id) => store.node(id)!)
    .filter((n) => n.spec.type === "expr");

  return (
    <div className="notebook" data-testid="notebook">
      {cells.map((view) => (
        <Cell key={view.id} view={view} />
      ))}
      <button
        className="add-cell"
        data-testid="add-cell"
        onClick={() => store.op({ op: "addCell", text: "newCell = 0" })}
      >
        + Add cell
      </button>
    </div>
  );
}

function cellText(view: NodeView): string {
  const code = String(view.spec.params["code"] ?? "");
  return view.spec.name ? `${view.spec.name} = ${code}` : code;
}

function Cell({ view }: { view: NodeView }): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const text = draft ?? cellText(view);

  const commit = (): void => {
    if (draft !== null && draft !== cellText(view)) {
      store.op({ op: "updateCell", id: view.id, text: draft });
    }
    setDraft(null);
  };

  return (
    <div className="cell" data-testid="cell">
      <div className="cell-main">
        <textarea
          className="cell-input"
          data-testid="cell-input"
          value={text}
          rows={Math.max(1, text.split("\n").length)}
          spellCheck={false}
          onChange={(ev) => setDraft(ev.target.value)}
          onBlur={commit}
          onKeyDown={(ev) => {
            if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
              ev.preventDefault();
              (ev.target as HTMLTextAreaElement).blur();
            }
          }}
        />
        {view.uiSpec && !view.error && (
          <button
            className="cell-toggle"
            data-testid="cell-toggle"
            title={showRaw ? "Show rendered UI" : "Show raw value"}
            onClick={() => setShowRaw((v) => !v)}
          >
            {showRaw ? "ui" : "{}"}
          </button>
        )}
        <button
          className="cell-delete"
          data-testid="cell-delete"
          title="Delete cell"
          onClick={() => store.op({ op: "removeNode", id: view.id })}
        >
          ×
        </button>
      </div>
      {view.error ? (
        <div className="cell-error" data-testid="cell-error">
          {view.error}
        </div>
      ) : view.uiSpec && !showRaw ? (
        <div className="cell-ui" data-testid="cell-ui">
          <ViewRenderer spec={view.uiSpec} dispatch={(a, p) => store.dispatch(a, p)} />
        </div>
      ) : (
        <div className="cell-value" data-testid="cell-value">
          {view.value}
        </div>
      )}
    </div>
  );
}
