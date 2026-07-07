import { formatValue, getNodeType } from "@reflow/core";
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { store, useEngineVersion } from "./store";
import { Inspector } from "./Inspector";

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
];

type RfNode = Node<{ label: string }>;

function buildNodes(): RfNode[] {
  const e = store.engine;
  let autoIdx = 0;
  return e.nodeIds().map((id) => {
    const spec = e.getNode(id)!;
    const position = spec.position ?? { x: 60 + (autoIdx % 4) * 260, y: 60 + Math.floor(autoIdx++ / 4) * 160 };
    return { id, type: "reflow", position, data: { label: id } };
  });
}

function buildEdges(): Edge[] {
  const e = store.engine;
  const explicit: Edge[] = e.edgeList().map((ed) => ({
    id: ed.id,
    source: ed.from,
    sourceHandle: ed.fromPort,
    target: ed.to,
    targetHandle: ed.toPort,
    className: "rf-explicit",
  }));
  const implicit: Edge[] = e.implicitDepEdges().map((d) => ({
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
  const e = store.engine;
  const spec = e.getNode(id);
  if (!spec) return <div />;
  const def = getNodeType(spec.type);
  const error = e.getError(id);
  const value = error ? null : e.getOutput(id);
  const summary =
    spec.type === "expr"
      ? String(spec.params["code"] ?? "")
      : spec.type === "literal"
        ? JSON.stringify(spec.params["value"])
        : spec.type === "variable" || spec.type === "var.get"
          ? String(spec.params["name"] ?? "?") + (spec.params["persistent"] ? " (persistent)" : "")
          : spec.type === "call"
            ? `${spec.params["fn"] ?? "?"}(…)`
            : "";

  return (
    <div className={`rfnode${selected ? " selected" : ""}${error ? " has-error" : ""}`} data-testid={`node-${id}`}>
      <div className="rfnode-head">
        <span className="rfnode-type">{def?.label ?? spec.type}</span>
        {spec.name && <span className="rfnode-name">{spec.name}</span>}
      </div>
      {summary && <div className="rfnode-summary">{summary.length > 60 ? summary.slice(0, 59) + "…" : summary}</div>}
      {error ? (
        <div className="rfnode-error" data-testid={`node-error-${id}`}>
          {error.length > 80 ? error.slice(0, 79) + "…" : error}
        </div>
      ) : (
        <div className="rfnode-value" data-testid={`node-value-${id}`}>
          {formatValue(value, 80)}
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

  // Reconcile React Flow state with the engine whenever anything changes,
  // preserving in-flight drag positions from RF's own state.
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
    store.mutate((e) =>
      e.addEdge({
        id: `e_${Math.random().toString(36).slice(2, 10)}`,
        from: conn.source,
        fromPort: conn.sourceHandle ?? "out",
        to: conn.target,
        toPort: conn.targetHandle!,
      }),
    );
  }, []);

  const addNode = useCallback(() => {
    const id = `n_${Math.random().toString(36).slice(2, 10)}`;
    const count = store.engine.nodeIds().length;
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
                  : {};
    store.mutate((e) =>
      e.addNode({
        id,
        type: paletteType,
        params,
        position: { x: 120 + (count % 5) * 60, y: 120 + (count % 7) * 40 },
      }),
    );
    setSelectedId(id);
  }, [paletteType]);

  const inspectorSpec = useMemo(
    () => (selectedId ? store.engine.getNode(selectedId) : undefined),
    [selectedId, version],
  );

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
            store.mutate((e) => e.setNodePosition(node.id, { x: node.position.x, y: node.position.y }))
          }
          onNodesDelete={(deleted) => {
            store.mutate((e) => {
              for (const n of deleted) e.removeNode(n.id);
            });
            setSelectedId(null);
          }}
          onEdgesDelete={(deleted) =>
            store.mutate((e) => {
              for (const ed of deleted) if (!ed.id.startsWith("imp:")) e.removeEdge(ed.id);
            })
          }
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
        {inspectorSpec && <Inspector spec={inspectorSpec} />}
      </div>
    </div>
  );
}
