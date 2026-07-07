import type { NodeSpec } from "@reflow/core";
import { useEffect, useState } from "react";
import { store } from "./store";

/** Right-hand panel for editing the selected canvas node. */
export function Inspector({ spec }: { spec: NodeSpec }): JSX.Element {
  return (
    <div className="inspector" data-testid="inspector">
      <div className="inspector-title">
        {spec.type} <span className="inspector-id">#{spec.id}</span>
      </div>
      <label>
        name
        <Field
          testid="inspector-name"
          value={spec.name ?? ""}
          onCommit={(v) => store.mutate((e) => e.renameNode(spec.id, v.trim() || null))}
        />
      </label>
      {spec.type === "expr" && (
        <label>
          code
          <Field
            testid="inspector-code"
            multiline
            value={String(spec.params["code"] ?? "")}
            onCommit={(v) => store.mutate((e) => e.updateNodeParams(spec.id, { code: v }))}
          />
        </label>
      )}
      {spec.type === "variable" && (
        <>
          <label>
            variable name
            <Field
              testid="inspector-varname"
              value={String(spec.params["name"] ?? "")}
              onCommit={(v) => store.mutate((e) => e.updateNodeParams(spec.id, { name: v }))}
            />
          </label>
          <label className="inspector-check">
            <input
              type="checkbox"
              data-testid="inspector-persistent"
              checked={!!spec.params["persistent"]}
              onChange={(ev) =>
                store.mutate((e) => e.updateNodeParams(spec.id, { persistent: ev.target.checked }))
              }
            />
            persistent
          </label>
        </>
      )}
      <label>
        params (JSON)
        <Field
          testid="inspector-params"
          multiline
          value={JSON.stringify(spec.params, null, 2)}
          onCommit={(v) => {
            try {
              const params = JSON.parse(v) as Record<string, unknown>;
              store.mutate((e) => e.updateNodeParams(spec.id, params));
            } catch {
              // invalid JSON — ignore commit
            }
          }}
        />
      </label>
      <button
        className="inspector-delete"
        data-testid="inspector-delete"
        onClick={() => store.mutate((e) => e.removeNode(spec.id))}
      >
        Delete node
      </button>
    </div>
  );
}

function Field({
  value,
  onCommit,
  multiline,
  testid,
}: {
  value: string;
  onCommit: (v: string) => void;
  multiline?: boolean;
  testid: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    if (draft !== value) onCommit(draft);
  };
  return multiline ? (
    <textarea
      data-testid={testid}
      value={draft}
      rows={Math.min(10, Math.max(2, draft.split("\n").length))}
      spellCheck={false}
      onChange={(ev) => setDraft(ev.target.value)}
      onBlur={commit}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) (ev.target as HTMLElement).blur();
      }}
    />
  ) : (
    <input
      data-testid={testid}
      value={draft}
      spellCheck={false}
      onChange={(ev) => setDraft(ev.target.value)}
      onBlur={commit}
      onKeyDown={(ev) => {
        if (ev.key === "Enter") (ev.target as HTMLElement).blur();
      }}
    />
  );
}
