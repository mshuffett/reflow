import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRequest, AgentResponse, GraphEdit, LlmRequest } from "@reflow/core";
import { z } from "zod";

const MOCK = process.env["REFLOW_LLM_MOCK"] === "1";
const LLM_MODEL = process.env["REFLOW_LLM_MODEL"] ?? "claude-haiku-4-5";
const AGENT_MODEL = process.env["REFLOW_AGENT_MODEL"] ?? "claude-opus-4-8";

const LLM_SYSTEM =
  "You are llm(), a pure text function inside Reflow, a reactive visual programming language. " +
  "Your return value flows into other cells. Reply with plain text only — no markdown fences, no preamble.";

async function runQuery(prompt: string, options: Parameters<typeof query>[0]["options"]): Promise<string> {
  for await (const m of query({ prompt, options })) {
    if (m.type === "result") {
      if (m.subtype === "success") return m.result;
      throw new Error(`agent run failed: ${m.subtype}${"errors" in m && m.errors.length ? ` — ${m.errors.join("; ")}` : ""}`);
    }
  }
  throw new Error("no result message from Claude");
}

export async function llmProvider(req: LlmRequest): Promise<string> {
  if (MOCK) return `Mock reply to: ${req.prompt}`;
  return runQuery(req.prompt, {
    model: req.model ?? LLM_MODEL,
    systemPrompt: req.system ? `${LLM_SYSTEM}\n\n${req.system}` : LLM_SYSTEM,
    maxTurns: 1,
    allowedTools: [],
    permissionMode: "dontAsk",
  });
}

const LANGUAGE_CHEATSHEET = `Reflow cells are single pure expressions: \`name = expression\`.
Language: numbers/strings/bools, arrays [..], objects {k: v}, lambdas (a, b) => expr,
ternary c ? a : b, == is structural. Stdlib: map filter reduce range len sum sort join split
slice push assoc merge keys values get str num while(init, cond, body) llm(prompt).
Variables: \`name = var(initial)\` (ephemeral) or \`name = pvar(initial)\` (persistent, auto-saved).
UI: ui.column/row/card/h1/h2/text/button/input/checkbox; actions: set('varName', value).
Cells reference each other by name and recompute reactively.`;

export async function agentProvider(req: AgentRequest): Promise<AgentResponse> {
  if (MOCK) {
    const lastUser =
      req.prompt
        .split("\n")
        .reverse()
        .find((l) => l.startsWith("user: "))
        ?.slice(6) ?? req.prompt;
    if (/add|create/i.test(lastUser)) {
      return {
        text: "I created the cell aiCell = 42 for you (mock).",
        edits: [{ op: "addCell", text: "aiCell = 42" }],
      };
    }
    return { text: `Mock chat reply to: ${lastUser}` };
  }

  const edits: GraphEdit[] = [];
  const editTool = tool(
    "apply_edits",
    "Create, update, or remove cells in the user's live Reflow program. " +
      "addCell needs {op:'addCell', text:'name = expression'}; updateCell needs {op:'updateCell', name, text}; " +
      "removeCell needs {op:'removeCell', name}.",
    {
      edits: z.array(
        z.object({
          op: z.enum(["addCell", "updateCell", "removeCell"]),
          text: z.string().optional(),
          name: z.string().optional(),
        }),
      ),
    },
    async (args) => {
      edits.push(...(args.edits as GraphEdit[]));
      return { content: [{ type: "text", text: `queued ${args.edits.length} edit(s)` }] };
    },
  );
  const server = createSdkMcpServer({ name: "reflow", tools: [editTool] });

  const systemPrompt = `You are the assistant inside Reflow, a reactive visual programming editor.
You are chatting with the user THROUGH a chat app that is itself written in Reflow cells.
Answer conversationally and briefly (plain text, no markdown). When the user asks you to create,
change, or remove cells/nodes, call the apply_edits tool — edits apply to the live program immediately.

${LANGUAGE_CHEATSHEET}

Current program (graph JSON):
${JSON.stringify(req.graph)}`;

  const text = await runQuery(req.prompt, {
    model: req.model ?? AGENT_MODEL,
    systemPrompt,
    maxTurns: 8,
    mcpServers: { reflow: server },
    allowedTools: ["mcp__reflow__apply_edits"],
    permissionMode: "dontAsk",
  });
  return { text, edits };
}
