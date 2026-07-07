import { isUiSpec, type UiSpec } from "@reflow/core";
import { useEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  spec: unknown;
  dispatch: (action: unknown, payload?: unknown) => void;
}

/** Renders a serializable ui.* spec tree as real React elements. Event handlers
 * dispatch the spec's action objects back into the engine. */
export function ViewRenderer({ spec, dispatch }: Props): ReactNode {
  if (!isUiSpec(spec)) return null;
  return renderNode(spec, dispatch, "r");
}

function renderNode(node: UiSpec, dispatch: Props["dispatch"], key: string): ReactNode {
  const p = node.props;
  const testid = typeof p["testid"] === "string" ? p["testid"] : undefined;
  const kids = node.children.map((c, i) => renderNode(c, dispatch, `${key}.${i}`));
  switch (node.__ui) {
    case "text":
      return (
        <div key={key} data-testid={testid} className="rv-text">
          {asText(p["value"])}
        </div>
      );
    case "h1":
      return (
        <h1 key={key} data-testid={testid} className="rv-h1">
          {asText(p["value"])}
        </h1>
      );
    case "h2":
      return (
        <h2 key={key} data-testid={testid} className="rv-h2">
          {asText(p["value"])}
        </h2>
      );
    case "button":
      return (
        <button
          key={key}
          data-testid={testid}
          className="rv-button"
          onClick={() => dispatch(p["action"])}
        >
          {asText(p["label"])}
        </button>
      );
    case "input":
      return (
        <SyncedInput
          key={key}
          testid={testid}
          value={asText(p["value"])}
          placeholder={typeof p["placeholder"] === "string" ? p["placeholder"] : undefined}
          onValue={(v) => dispatch(p["action"], v)}
        />
      );
    case "checkbox":
      return (
        <input
          key={key}
          type="checkbox"
          data-testid={testid}
          className="rv-checkbox"
          checked={!!p["checked"]}
          onChange={(ev) => dispatch(p["action"], ev.target.checked)}
        />
      );
    case "row":
      return (
        <div key={key} data-testid={testid} className="rv-row">
          {kids}
        </div>
      );
    case "column":
      return (
        <div key={key} data-testid={testid} className="rv-column">
          {kids}
        </div>
      );
    case "card":
      return (
        <div key={key} data-testid={testid} className="rv-card">
          {kids}
        </div>
      );
    default:
      return (
        <div key={key} className="rv-unknown">
          unknown ui node: {node.__ui}
        </div>
      );
  }
}

/** Text input that stays locally editable while focused (engine state round-trips
 * through the hub, so a plain controlled input would fight the network echo). */
function SyncedInput({
  value,
  onValue,
  testid,
  placeholder,
}: {
  value: string;
  onValue: (v: string) => void;
  testid?: string;
  placeholder?: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  return (
    <input
      data-testid={testid}
      className="rv-input"
      value={draft}
      placeholder={placeholder}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        setDraft(value);
      }}
      onChange={(ev) => {
        setDraft(ev.target.value);
        onValue(ev.target.value);
      }}
    />
  );
}

function asText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
