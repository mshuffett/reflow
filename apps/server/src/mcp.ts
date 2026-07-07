/** Reflow MCP server (stdio): lets Claude Code (or any MCP client) read and
 * edit the live program AND subscribe to **channels** — named node outputs
 * whose changes are buffered per channel and drained via get_updates.
 *
 * Bridges to the hub over REST + SSE, so code and data stay together in the
 * hub process and every client sees the same live state.
 *
 *   claude mcp add reflow -- pnpm --dir <repo>/apps/server mcp
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const HUB = process.env["REFLOW_HUB"] ?? "http://localhost:5200";

interface NodePayload {
  id: string;
  spec: { id: string; type: string; name?: string; params: Record<string, unknown> };
  value: string;
  uiSpec: unknown;
  error: string | null;
}
interface State {
  nodes: NodePayload[];
  edges: unknown[];
  functionNames: string[];
}

// ---------------- hub bridge ----------------

async function getState(): Promise<State> {
  const res = await fetch(`${HUB}/api/state`);
  if (!res.ok) throw new Error(`hub returned ${res.status}`);
  return (await res.json()) as State;
}

async function postOp(op: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${HUB}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(op),
  });
  const body = (await res.json()) as { ok: boolean; error?: string };
  if (!body.ok) throw new Error(body.error ?? "op failed");
}

function findNode(state: State, idOrName: string): NodePayload | undefined {
  return state.nodes.find((n) => n.id === idOrName || n.spec.name === idOrName);
}

// ---------------- channels ----------------

interface Update {
  at: string;
  value: string;
  error: string | null;
}
interface Channel {
  last: string | null; // JSON of {value, error} for change detection
  buffer: Update[];
  waiters: (() => void)[];
}
const channels = new Map<string, Channel>();

function onState(state: State): void {
  for (const [name, ch] of channels) {
    const node = findNode(state, name);
    if (!node) continue;
    const key = JSON.stringify([node.value, node.error]);
    if (ch.last === key) continue;
    ch.last = key;
    ch.buffer.push({ at: new Date().toISOString(), value: node.value, error: node.error });
    if (ch.buffer.length > 200) ch.buffer.shift();
    for (const w of ch.waiters.splice(0)) w();
  }
}

/** Minimal SSE consumer with auto-reconnect. */
async function watchHub(): Promise<void> {
  for (;;) {
    try {
      const res = await fetch(`${HUB}/api/events`);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (line) {
            try {
              onState(JSON.parse(line.slice(6)) as State);
            } catch {
              // ignore malformed frames
            }
          }
        }
      }
    } catch {
      // hub down — retry
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---------------- tools ----------------

const server = new McpServer({ name: "reflow", version: "0.1.0" });
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

server.registerTool(
  "list_nodes",
  { description: "List all nodes/cells in the live Reflow program with their current values and errors." },
  async () => {
    const s = await getState();
    const lines = s.nodes.map(
      (n) =>
        `${n.spec.name ?? n.id} [${n.spec.type}${n.spec.name ? `, id=${n.id}` : ""}] = ${n.error ? `ERROR: ${n.error}` : n.value}`,
    );
    return text(lines.join("\n") || "(empty program)");
  },
);

server.registerTool(
  "read_node",
  {
    description: "Read one node/cell by name or id: its code/params, current value, and error state.",
    inputSchema: { idOrName: z.string() },
  },
  async ({ idOrName }) => {
    const node = findNode(await getState(), idOrName);
    if (!node) return text(`No node named '${idOrName}'`);
    return text(JSON.stringify({ id: node.id, spec: node.spec, value: node.value, error: node.error }, null, 2));
  },
);

server.registerTool(
  "add_cell",
  {
    description:
      "Add a cell (code) to the live program. Text is `name = expression` in the Reflow language, e.g. 'total = price * qty' or 'hi = pvar(0)'.",
    inputSchema: { text: z.string() },
  },
  async ({ text: cellText }) => {
    await postOp({ op: "addCell", text: cellText });
    return text("added");
  },
);

server.registerTool(
  "update_cell",
  {
    description: "Replace a cell's text (code) by its current name.",
    inputSchema: { name: z.string(), text: z.string() },
  },
  async ({ name, text: cellText }) => {
    const node = findNode(await getState(), name);
    if (!node) return text(`No cell named '${name}'`);
    await postOp({ op: "updateCell", id: node.id, text: cellText });
    return text("updated");
  },
);

server.registerTool(
  "remove_cell",
  { description: "Remove a node/cell by name or id.", inputSchema: { idOrName: z.string() } },
  async ({ idOrName }) => {
    const node = findNode(await getState(), idOrName);
    if (!node) return text(`No node named '${idOrName}'`);
    await postOp({ op: "removeNode", id: node.id });
    return text("removed");
  },
);

server.registerTool(
  "set_variable",
  {
    description:
      "Set a Reflow variable (data flows reactively to everything that reads it). valueJson is parsed as JSON, e.g. '42', '\"hi\"', '[1,2]'.",
    inputSchema: { name: z.string(), valueJson: z.string() },
  },
  async ({ name, valueJson }) => {
    await postOp({ op: "setVariable", name, value: JSON.parse(valueJson) });
    return text("set");
  },
);

server.registerTool(
  "subscribe",
  {
    description:
      "Subscribe to a channel: the output of a node/cell (by name or id). Subsequent value changes are buffered; drain them with get_updates.",
    inputSchema: { channel: z.string() },
  },
  async ({ channel }) => {
    const node = findNode(await getState(), channel);
    if (!node) return text(`No node named '${channel}' to subscribe to`);
    if (!channels.has(channel)) {
      channels.set(channel, {
        last: JSON.stringify([node.value, node.error]),
        buffer: [],
        waiters: [],
      });
    }
    return text(`subscribed to '${channel}' (current value: ${node.error ? `ERROR: ${node.error}` : node.value})`);
  },
);

server.registerTool(
  "get_updates",
  {
    description:
      "Drain buffered updates for a subscribed channel. Long-polls up to timeoutMs (default 10000) if the buffer is empty; returns [] on timeout.",
    inputSchema: { channel: z.string(), timeoutMs: z.number().optional() },
  },
  async ({ channel, timeoutMs }) => {
    const ch = channels.get(channel);
    if (!ch) return text(`Not subscribed to '${channel}' — call subscribe first`);
    if (ch.buffer.length === 0) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, timeoutMs ?? 10_000);
        ch.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    const updates = ch.buffer.splice(0);
    return text(JSON.stringify(updates));
  },
);

server.registerTool(
  "unsubscribe",
  { description: "Unsubscribe from a channel.", inputSchema: { channel: z.string() } },
  async ({ channel }) => {
    channels.delete(channel);
    return text("unsubscribed");
  },
);

void watchHub();
await server.connect(new StdioServerTransport());
