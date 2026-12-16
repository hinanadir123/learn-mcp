import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const SERVER_NAME = "learn-mcp-step-01";
const SERVER_VERSION = "1.0.0";

const greetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "A name is required.")
    .max(80, "Keep the name under 80 characters.")
    .describe("The name of the person to greet."),
});

const getTimeInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone such as Asia/Karachi or Europe/London. Defaults to UTC.",
    ),
});

/**
 * Builds a fresh MCP server for one request.
 *
 * The handler calls this once per request, never once per isolate: a server
 * must not carry anything from one request into the next.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Return a friendly greeting for one person. Use it when the user asks for a greeting, a hello, or a welcome message for a named person.",
      inputSchema: greetInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! 👋` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in an IANA time zone. Use it for questions such as 'what time is it in Lahore?' or 'what is today's date in UTC?'.",
      inputSchema: getTimeInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";

      try {
        const formatted = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: zone,
        }).format(new Date());

        return {
          content: [
            { type: "text" as const, text: `The current time in ${zone} is ${formatted}.` },
          ],
        };
      } catch {
        // A bad zone is the caller's mistake, so say what to fix and let the
        // model try again instead of failing the whole request.
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `"${zone}" is not a time zone I recognise. Use an IANA name such as Asia/Karachi or Europe/London.`,
            },
          ],
        };
      }
    },
  );

  return server;
}
