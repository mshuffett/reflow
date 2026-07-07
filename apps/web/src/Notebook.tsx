import { formatValue } from "@reflow/core";
import { useState } from "react";
import { store, useEngineVersion } from "./store";

/** Notebook mode: every expr node in the graph, as an editable cell. */
export function Notebook(): JSX.Element {
  useEngineVersion();
  const e = store.engine;
  const cells = e
    .nodeIds()
    .map((id) => e.getNode(id)!)
    .filter((n) => n.type === "expr");

  return (
    <div className="notebook" data-testid="notebook">
      {cells.map((spec) => (
        <Cell key={spec.id} id={spec.id} />
      ))}
      <button
        className="add-cell"
        data-testid="add-cell"
        onClick={() => store.mutate((eng) => eng.addCell("newCell = 0"))}
      >
        + Add cell
      </button>
    </div>
  );
}

function cellText(id: string): string {
  const spec = store.engine.getNode(id);
  if (!spec) return "";
  const code = String(spec.params["code"] ?? "");
  return spec.name ? `${spec.name} = ${code}` : code;
}

function Cell({ id }: { id: string }): JSX.Element {
  useEngineVersion();
  const e = store.engine;
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? cellText(id);
  const error = e.getError(id);
  const value = error ? null : e.getOutput(id);

  const commit = (): void => {
    if (draft !== null && draft !== cellText(id)) {
      store.mutate((eng) => eng.updateCell(id, draft));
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
        <button
          className="cell-delete"
          data-testid="cell-delete"
          title="Delete cell"
          onClick={() => store.mutate((eng) => eng.removeNode(id))}
        >
          ×
        </button>
      </div>
      {error ? (
        <div className="cell-error" data-testid="cell-error">
          {error}
        </div>
      ) : (
        <div className="cell-value" data-testid="cell-value">
          {formatValue(value, 500)}
        </div>
      )}
    </div>
  );
}
