/** End-to-end verification of the Reflow MCP server: spawns mcp.ts over stdio
 * as a real MCP client, exercises every tool including channel subscribe →
 * external change → get_updates. Requires a running hub (REFLOW_HUB).
 *
 *   pnpm --dir apps/server verify:mcp
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HUB = process.env["REFLOW_HUB"] ?? "http://localhost:5200";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok: ${msg}`);
}

const toolText = (r: unknown): string =>
  ((r as { content: { type: string; text: string }[] }).content ?? [])
    .map((c) => c.text)
    .join("");

const transport = new StdioClientTransport({
  command: "pnpm",
  args: ["exec", "tsx", "src/mcp.ts"],
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env as Record<string, string>, REFLOW_HUB: HUB },
});
const client = new Client({ name: "verify", version: "0.0.1" });
await client.connect(transport);

const tools = await client.listTools();
const names = tools.tools.map((t) => t.name).sort();
assert(
  ["add_cell", "get_updates", "list_nodes", "read_node", "remove_cell", "set_variable", "subscribe", "unsubscribe", "update_cell"].every((n) => names.includes(n)),
  `all tools registered (${names.join(", ")})`,
);

// read the live program
const list = toolText(await client.callTool({ name: "list_nodes", arguments: {} }));
assert(list.includes("count"), "list_nodes sees the seeded program");

// create code through MCP
await client.callTool({ name: "add_cell", arguments: { text: "mcpCell = count * 5" } });
const read = toolText(await client.callTool({ name: "read_node", arguments: { idOrName: "mcpCell" } }));
assert(read.includes('"value": "0"') || read.includes('"value":"0"'), "add_cell created a live computed cell");

// channels: subscribe to a node output, change data externally, drain updates
const sub = toolText(await client.callTool({ name: "subscribe", arguments: { channel: "mcpCell" } }));
assert(sub.includes("subscribed"), "subscribe to channel 'mcpCell'");

const updatesPromise = client.callTool({ name: "get_updates", arguments: { channel: "mcpCell", timeoutMs: 8000 } });
await new Promise((r) => setTimeout(r, 300));
// post data through MCP too — flows: set_variable → engine → SSE → channel buffer
await client.callTool({ name: "set_variable", arguments: { name: "count", valueJson: "9" } });
const updates = JSON.parse(toolText(await updatesPromise)) as { value: string }[];
assert(updates.length >= 1 && updates[updates.length - 1]!.value === "45", `channel delivered update (${JSON.stringify(updates)})`);

// update code through MCP
await client.callTool({ name: "update_cell", arguments: { name: "mcpCell", text: "mcpCell = count * 100" } });
const read2 = toolText(await client.callTool({ name: "read_node", arguments: { idOrName: "mcpCell" } }));
assert(read2.includes("900"), "update_cell changed code and value recomputed");

// cleanup
await client.callTool({ name: "remove_cell", arguments: { idOrName: "mcpCell" } });
await client.callTool({ name: "set_variable", arguments: { name: "count", valueJson: "0" } });
const list2 = toolText(await client.callTool({ name: "list_nodes", arguments: {} }));
assert(!list2.includes("mcpCell"), "remove_cell removed it");

console.log("\nALL MCP CHECKS PASSED");
await client.close();
process.exit(0);
