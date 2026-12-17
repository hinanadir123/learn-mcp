import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// The handler is created once, when the isolate starts. It keeps no request
// data: for every request it calls createServer(), which builds a fresh
// McpServer and registers the tools for that request alone.
const mcpHandler = createMcpHandler(createServer);

const LANDING_PAGE = `learn-mcp-step-02 is an MCP server.

MCP endpoint: POST /mcp (Streamable HTTP)
Tools: list_notes, get_note, create_note, delete_note

Add this Worker's /mcp URL as a custom connector in Claude or ChatGPT to use it.
`;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // A tiny plain-text page so a human who opens the Worker URL knows what
    // this is. Everything MCP lives at /mcp.
    if (new URL(request.url).pathname === "/") {
      return new Response(LANDING_PAGE, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
