import { getNodeType } from "@reflow/core";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useState } from "react";
import { Inspector } from "./Inspector";
import { store, useEngineVersion } from "./store";
import { ViewRenderer } from "./ViewRenderer";

const PALETTE = [
  "expr",
  "literal",
  "add",
  "sub",
  "mul",
  "div",
  "mod",
  "eq",
  "lt",
  "gt",
  "if",
  "and",
  "or",
  "not",
  "concat",
  "variable",
  "var.get",
  "call",
  "while",
  "llm",
];

type RfNode = Node<{ label: string }>;

function buildNodes(): RfNode[] {
  let autoIdx = 0;
  return store.order.map((id) => {
    const spec = store.node(id)!.spec;
    const position =
      spec.position ?? { x: 60 + (autoIdx % 4) * 260, y: 60 + Math.floor(autoIdx++ / 4) * 160 };
    return { id, type: "reflow", position, data: { label: id } };
  });
}

function buildEdges(): Edge[] {
  const explicit: Edge[] = store.edges.map((ed) => ({
    id: ed.id,
    source: ed.from,
    sourceHandle: ed.fromPort,
    target: ed.to,
    targetHandle: ed.toPort,
    className: "rf-explicit",
  }));
  const implicit: Edge[] = store.implicitDeps.map((d) => ({
    id: `imp:${d.from}->${d.to}`,
    source: d.from,
    sourceHandle: "out",
    target: d.to,
    targetHandle: null,
    animated: true,
    deletable: false,
    style: { strokeDasharray: "5 4", opacity: 0.55 },
  }));
  return [...explicit, ...implicit];
}

function ReflowNode({ id, selected }: NodeProps): JSX.Element {
  useEngineVersion();
  const [showRaw, setShowRaw] = useState(false);
  const view = store.node(id);
  if (!view) return <div />;
  const spec = view.spec;
  const def = getNodeType(spec.type);
  const summary =
    spec.type === "expr"
      ? String(spec.params["code"] ?? "")
      : spec.type === "literal"
        ? JSON.stringify(spec.params["value"])
        : spec.type === "variable" || spec.type === "var.get"
          ? String(spec.params["name"] ?? "?") + (spec.params["persistent"] ? " (persistent)" : "")
          : spec.type === "call"
            ? `${spec.params["fn"] ?? "?"}(…)`
            : spec.type === "llm"
              ? String(spec.params["model"] ?? "llm")
              : "";
  const renderUi = view.uiSpec && !view.error && !showRaw;

  return (
    <div
      className={`rfnode${selected ? " selected" : ""}${view.error ? " has-error" : ""}${renderUi ? " has-ui" : ""}`}
      data-testid={`node-${id}`}
    >
      <div className="rfnode-head">
        <span className="rfnode-type">{def?.label ?? spec.type}</span>
        {spec.name && <span className="rfnode-name">{spec.name}</span>}
        {view.uiSpec && !view.error && (
          <button
            className="rfnode-toggle nodrag"
            data-testid={`node-toggle-${id}`}
            title={showRaw ? "Show rendered UI" : "Show raw value"}
            onClick={(ev) => {
              ev.stopPropagation();
              setShowRaw((v) => !v);
            }}
          >
            {showRaw ? "ui" : "{}"}
          </button>
        )}
      </div>
      {!renderUi && summary && (
        <div className="rfnode-summary">{summary.length > 60 ? summary.slice(0, 59) + "…" : summary}</div>
      )}
      {view.error ? (
        <div className="rfnode-error" data-testid={`node-error-${id}`}>
          {view.error.length > 80 ? view.error.slice(0, 79) + "…" : view.error}
        </div>
      ) : renderUi ? (
        <div className="rfnode-ui nodrag nowheel" data-testid={`node-ui-${id}`}>
          <ViewRenderer spec={view.uiSpec} dispatch={(a, p) => store.dispatch(a, p)} />
        </div>
      ) : (
        <div className="rfnode-value" data-testid={`node-value-${id}`}>
          {view.value.length > 80 ? view.value.slice(0, 79) + "…" : view.value}
        </div>
      )}
      {(def?.inputs ?? []).map((port, i) => (
        <Handle
          key={port}
          id={port}
          type="target"
          position={Position.Left}
          style={{ top: 34 + i * 16 }}
          className="rf-handle"
        >
          <span className="rf-portlabel in">{port}</span>
        </Handle>
      ))}
      {(def?.outputs ?? ["out"]).map((port) => (
        <Handle key={port} id={port} type="source" position={Position.Right} className="rf-handle">
          <span className="rf-portlabel out">{port}</span>
        </Handle>
      ))}
    </div>
  );
}

const nodeTypes = { reflow: ReflowNode };

export function Canvas(): JSX.Element {
  const version = useEngineVersion();
  const [nodes, setNodes, onNodesChange] = useNodesState<RfNode>(buildNodes());
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(buildEdges());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [paletteType, setPaletteType] = useState("expr");

  useEffect(() => {
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return buildNodes().map((n) => {
        const old = prevById.get(n.id);
        return old ? { ...n, position: old.position, selected: old.selected } : n;
      });
    });
    setEdges(buildEdges());
  }, [version, setNodes, setEdges]);

  const onConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target || !conn.targetHandle) return;
    store.op({
      op: "addEdge",
      edge: {
        id: `e_${Math.random().toString(36).slice(2, 10)}`,
        from: conn.source,
        fromPort: conn.sourceHandle ?? "out",
        to: conn.target,
        toPort: conn.targetHandle,
      },
    });
  }, []);

  const addNode = useCallback(() => {
    const id = `n_${Math.random().toString(36).slice(2, 10)}`;
    const count = store.order.length;
    const params: Record<string, unknown> =
      paletteType === "expr"
        ? { code: "1 + 1" }
        : paletteType === "literal"
          ? { value: 0 }
          : paletteType === "variable"
            ? { name: "myVar", initial: 0, persistent: false }
            : paletteType === "var.get"
              ? { name: "myVar" }
              : paletteType === "while"
                ? { init: 0, cond: "state < 10", body: "state + 1" }
                : paletteType === "call"
                  ? { fn: "" }
                  : paletteType === "llm"
                    ? { prompt: "Say hello" }
                    : {};
    store.op({
      op: "addNode",
      spec: {
        id,
        type: paletteType,
        params,
        position: { x: 120 + (count % 5) * 60, y: 120 + (count % 7) * 40 },
      },
    });
    setSelectedId(id);
  }, [paletteType]);

  const inspectorView = selectedId ? store.node(selectedId) : undefined;

  return (
    <div className="canvas-wrap" data-testid="canvas">
      <div className="canvas-toolbar">
        <select
          data-testid="palette-select"
          value={paletteType}
          onChange={(ev) => setPaletteType(ev.target.value)}
        >
          {PALETTE.map((t) => (
            <option key={t} value={t}>
              {getNodeType(t)?.label ?? t}
            </option>
          ))}
        </select>
        <button data-testid="add-node" onClick={addNode}>
          + Add node
        </button>
      </div>
      <div className="canvas-body">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDragStop={(_ev, node) =>
            store.op({ op: "setPosition", id: node.id, position: { x: node.position.x, y: node.position.y } })
          }
          onNodesDelete={(deleted) => {
            for (const n of deleted) store.op({ op: "removeNode", id: n.id });
            setSelectedId(null);
          }}
          onEdgesDelete={(deleted) => {
            for (const ed of deleted) if (!ed.id.startsWith("imp:")) store.op({ op: "removeEdge", id: ed.id });
          }}
          onNodeClick={(_ev, node) => setSelectedId(node.id)}
          onPaneClick={() => setSelectedId(null)}
          fitView
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background gap={18} />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
        {inspectorView && <Inspector view={inspectorView} />}
      </div>
    </div>
  );
}
