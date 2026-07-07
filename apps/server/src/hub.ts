/** The Reflow hub: hosts THE live engine (program + state in one process) and
 * exposes it to every client — the web editor, the MCP server, curl — over a
 * tiny REST + SSE surface. Persistence: vars via FileAdapter, graph doc as JSON. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import {
  Engine,
  formatValue,
  isUiSpec,
  type EdgeSpec,
  type GraphSpec,
  type NodeSpec,
} from "@reflow/core";
import { FileAdapter } from "@reflow/core/src/persistence/file.ts";
import { agentProvider, llmProvider } from "./providers.ts";
import { seedGraph } from "./seed.ts";

const PORT = Number(process.env["REFLOW_PORT"] ?? 5200);
const DATA_DIR = process.env["REFLOW_DATA_DIR"] ?? join(process.cwd(), ".reflow-data");
const GRAPH_PATH = join(DATA_DIR, "graph.json");
const VARS_PATH = join(DATA_DIR, "vars.json");
mkdirSync(DATA_DIR, { recursive: true });

// ---------------- engine lifecycle ----------------

let engine: Engine;

function createEngine(seedIfEmpty = true): Engine {
  const e = new Engine({ adapter: new FileAdapter(VARS_PATH), llmProvider, agentProvider });
  let loaded = false;
  if (existsSync(GRAPH_PATH)) {
    try {
      e.loadGraph(JSON.parse(readFileSync(GRAPH_PATH, "utf8")) as GraphSpec);
      loaded = true;
    } catch {
      loaded = false;
    }
  }
  if (!loaded && seedIfEmpty) seedGraph(e);
  e.flush();
  e.onChange(() => {
    scheduleBroadcast();
    scheduleGraphSave(); // values changed → maybe var-backed; graph itself saved on ops too
  });
  return e;
}

let graphSaveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleGraphSave(): void {
  if (graphSaveTimer) clearTimeout(graphSaveTimer);
  graphSaveTimer = setTimeout(() => {
    try {
      writeFileSync(GRAPH_PATH, JSON.stringify(engine.toJSON(), null, 2));
    } catch (err) {
      console.error("graph save failed", err);
    }
  }, 200);
}

// ---------------- state snapshot + SSE ----------------

interface NodePayload {
  id: string;
  spec: NodeSpec;
  value: string;
  uiSpec: unknown;
  error: string | null;
}

function statePayload(): {
  nodes: NodePayload[];
  edges: EdgeSpec[];
  implicitDeps: { from: string; to: string }[];
  functionNames: string[];
} {
  engine.flush();
  const nodes = engine.nodeIds().map((id) => {
    const spec = engine.getNode(id)!;
    const error = engine.getError(id);
    const out = error ? undefined : engine.getOutput(id);
    return {
      id,
      spec,
      value: error ? "" : formatValue(out, 500),
      uiSpec: isUiSpec(out) ? out : null,
      error,
    };
  });
  return {
    nodes,
    edges: engine.edgeList(),
    implicitDeps: engine.implicitDepEdges(),
    functionNames: engine.functionNames(),
  };
}

const sseClients = new Set<ServerResponse>();
let broadcastTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleBroadcast(): void {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (sseClients.size === 0) return;
    const data = `data: ${JSON.stringify(statePayload())}\n\n`;
    for (const res of sseClients) res.write(data);
  }, 15);
}

// ---------------- ops ----------------

interface Op {
  op: string;
  [k: string]: unknown;
}

function applyOp(op: Op): void {
  const s = (k: string): string => String(op[k] ?? "");
  switch (op.op) {
    case "addCell":
      engine.addCell(s("text"), {
        id: typeof op["id"] === "string" ? (op["id"] as string) : undefined,
        position: op["position"] as { x: number; y: number } | undefined,
      });
      break;
    case "updateCell":
      engine.updateCell(s("id"), s("text"));
      break;
    case "addNode":
      engine.addNode(op["spec"] as NodeSpec);
      break;
    case "removeNode":
      engine.removeNode(s("id"));
      break;
    case "updateNodeParams":
      engine.updateNodeParams(s("id"), op["params"] as Record<string, unknown>);
      break;
    case "renameNode":
      engine.renameNode(s("id"), (op["name"] as string | null) || null);
      break;
    case "setPosition":
      engine.setNodePosition(s("id"), op["position"] as { x: number; y: number });
      break;
    case "addEdge":
      engine.addEdge(op["edge"] as EdgeSpec);
      break;
    case "removeEdge":
      engine.removeEdge(s("id"));
      break;
    case "dispatch":
      engine.dispatch(op["action"], op["payload"]);
      break;
    case "setVariable":
      engine.setVariable(s("name"), op["value"]);
      break;
    case "reset": {
      // wipe persisted state and reseed the demo
      engine.flushPersistence();
      writeFileSync(VARS_PATH, "{}");
      if (existsSync(GRAPH_PATH)) writeFileSync(GRAPH_PATH, "");
      engine = createEngine();
      break;
    }
    case "reloadEngine": {
      // simulate a process restart: persistent vars survive, ephemeral reset
      engine.flushPersistence();
      writeFileSync(GRAPH_PATH, JSON.stringify(engine.toJSON(), null, 2));
      engine = createEngine();
      break;
    }
    default:
      throw new Error(`Unknown op '${op.op}'`);
  }
  engine.flush();
  scheduleGraphSave();
  scheduleBroadcast();
}

// ---------------- http ----------------

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end();
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    json(res, 200, { ok: true, mock: process.env["REFLOW_LLM_MOCK"] === "1" });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    json(res, 200, statePayload());
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "access-control-allow-origin": "*",
    });
    res.write(`data: ${JSON.stringify(statePayload())}\n\n`);
    sseClients.add(res);
    const keepalive = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(keepalive);
      sseClients.delete(res);
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/op") {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      try {
        applyOp(JSON.parse(body) as Op);
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
    return;
  }
  json(res, 404, { ok: false, error: "not found" });
});

engine = createEngine();

server.listen(PORT, () => {
  console.log(`[reflow-hub] listening on http://localhost:${PORT} (data: ${DATA_DIR})`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    engine.flushPersistence();
    process.exit(0);
  });
}
