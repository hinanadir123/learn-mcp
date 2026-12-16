import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The handler accepts localhost-class hosts by default, which is what
// `wrangler dev` uses. A made-up workers.dev hostname would fail its Host check.
const MCP_URL = "http://localhost:8787/mcp";

type ToolResult = {
  content: { type: string; text?: string }[];
  isError?: boolean;
};

type JsonRpcReply = {
  id?: number;
  result?: ToolResult;
  error?: { message: string };
};

/** Sends one JSON-RPC message and returns the reply with the matching id. */
async function send(body: unknown, id: number): Promise<JsonRpcReply> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // In-process fetch has no Host header of its own, and the handler
      // rejects requests without one (a guard against DNS rebinding).
      host: "localhost:8787",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  expect(response.status, text).toBe(200);

  const replies: JsonRpcReply[] = response.headers
    .get("content-type")
    ?.includes("application/json")
    ? [JSON.parse(text) as JsonRpcReply]
    : text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)) as JsonRpcReply);

  const reply = replies.find((message) => message.id === id);
  if (!reply) throw new Error(`No JSON-RPC reply with id ${id} in: ${text}`);

  return reply;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
): Promise<ToolResult> {
  const reply = await send(
    { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
    id,
  );

  if (reply.error) throw new Error(`tools/call failed: ${reply.error.message}`);
  if (!reply.result) throw new Error(`tools/call returned no result for id ${id}`);

  return reply.result;
}

describe("stateless MCP server", () => {
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Learner ${index + 1}`);

    const results = await Promise.all(
      names.map((name, index) => callTool("greet", { name }, index + 1)),
    );

    expect(results).toHaveLength(names.length);
    results.forEach((result, index) => {
      expect(result.content[0]?.text).toContain(names[index]);
    });
  });

  it("returns a recoverable error for an unknown time zone", async () => {
    const result = await callTool("get_time", { timezone: "Mars/Olympus_Mons" }, 1);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("IANA");
  });
});
