import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

// The handler accepts localhost-class hosts by default, which is what
// `wrangler dev` uses. A made-up workers.dev hostname would fail its Host check.
const MCP_URL = "http://localhost:8787/mcp";

type ToolResult = {
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type ToolInfo = {
  name: string;
  annotations?: Record<string, boolean>;
};

type JsonRpcReply<T = ToolResult> = {
  id?: number;
  result?: T;
  error?: { message: string };
};

/** Sends one JSON-RPC message and returns the reply with the matching id. */
async function send<T = ToolResult>(body: unknown, id: number): Promise<JsonRpcReply<T>> {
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

  const replies: JsonRpcReply<T>[] = response.headers
    .get("content-type")
    ?.includes("application/json")
    ? [JSON.parse(text) as JsonRpcReply<T>]
    : text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)) as JsonRpcReply<T>);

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

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

const noteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
});

const listOutputSchema = z.object({
  notes: z.array(noteSummarySchema),
  count: z.number().int(),
});

const noteOutputSchema = z.object({
  note: noteSchema,
});

const deleteOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
});

type Note = z.infer<typeof noteSchema>;

async function createNote(title: string, body: string, id: number): Promise<Note> {
  const result = await callTool("create_note", { title, body }, id);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return noteOutputSchema.parse(result.structuredContent).note;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  // Tests share one local KV namespace, so start each test with no notes.
  const listed = await env.NOTES.list({ prefix: "note:" });
  await Promise.all(listed.keys.map((key) => env.NOTES.delete(key.name)));
});

describe("notes MCP server", () => {
  it("lists the notes tools with safe annotations", async () => {
    const reply = await send<{ tools: ToolInfo[] }>(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      1,
    );

    const tools = reply.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.list_notes?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note?.annotations?.readOnlyHint).toBe(true);
    expect(byName.create_note?.annotations?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.annotations?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.annotations?.destructiveHint).toBe(true);
  });

  it("creates a note and reads it back with structured content and a text summary", async () => {
    const created = await callTool(
      "create_note",
      { title: "Call Ali", body: "Called Ali at Karachi Foods; wants a price list on Friday." },
      1,
    );
    expect(created.isError, created.content[0]?.text).toBeFalsy();
    const note = noteOutputSchema.parse(created.structuredContent).note;
    expect(note.title).toBe("Call Ali");
    expect(created.content[0]?.text).toContain("Call Ali");
    expect(created.content[0]?.text).toContain(note.id);

    const fetched = await callTool("get_note", { id: note.id }, 2);
    expect(fetched.isError, fetched.content[0]?.text).toBeFalsy();
    expect(fetched.structuredContent).toEqual({ note });
    expect(fetched.content[0]?.text).toContain(note.body);
  });

  it("lists summaries newest first, oldest first, and within the limit", async () => {
    const first = await createNote("First", "Body one", 1);
    await wait(30);
    const second = await createNote("Second", "Body two", 2);
    await wait(30);
    const third = await createNote("Third", "Body three", 3);

    const newest = listOutputSchema.parse(
      (await callTool("list_notes", {}, 10)).structuredContent,
    );
    expect(newest.count).toBe(3);
    expect(newest.notes.map((item) => item.id)).toEqual([third.id, second.id, first.id]);
    expect(newest.notes[0]).not.toHaveProperty("body");

    const oldest = listOutputSchema.parse(
      (await callTool("list_notes", { sort: "oldest" }, 11)).structuredContent,
    );
    expect(oldest.notes.map((item) => item.id)).toEqual([first.id, second.id, third.id]);

    const limited = listOutputSchema.parse(
      (await callTool("list_notes", { limit: 2 }, 12)).structuredContent,
    );
    expect(limited.notes.map((item) => item.id)).toEqual([third.id, second.id]);
  });

  it("returns clear recoverable errors when a note is not found", async () => {
    const missingId = crypto.randomUUID();

    const read = await callTool("get_note", { id: missingId }, 1);
    expect(read.isError).toBe(true);
    expect(read.content[0]?.text).toContain(missingId);
    expect(read.content[0]?.text).toContain("list_notes");

    const deleted = await callTool("delete_note", { id: missingId }, 2);
    expect(deleted.isError).toBe(true);
    expect(deleted.content[0]?.text).toContain(missingId);
    expect(deleted.content[0]?.text).toContain("list_notes");
  });

  it("deletes a note and reports it gone afterwards", async () => {
    const note = await createNote("Price list", "Send the Friday price list.", 1);

    const deleted = await callTool("delete_note", { id: note.id }, 2);
    expect(deleted.isError, deleted.content[0]?.text).toBeFalsy();
    expect(deleteOutputSchema.parse(deleted.structuredContent)).toEqual({
      id: note.id,
      title: note.title,
    });
    expect(deleted.content[0]?.text).toContain("Deleted");

    const fetched = await callTool("get_note", { id: note.id }, 3);
    expect(fetched.isError).toBe(true);

    const listed = await callTool("list_notes", {}, 4);
    const output = listOutputSchema.parse(listed.structuredContent);
    expect(output.notes).toEqual([]);
    expect(output.count).toBe(0);
    expect(listed.content[0]?.text).toBe("No notes found.");
  });

  it("rejects input outside the schemas before a handler runs", async () => {
    const emptyTitle = await callTool("create_note", { title: "   ", body: "x" }, 1);
    expect(emptyTitle.isError).toBe(true);
    expect(emptyTitle.content[0]?.text?.toLowerCase()).toContain("title");

    const hugeLimit = await callTool("list_notes", { limit: 500 }, 2);
    expect(hugeLimit.isError).toBe(true);
    expect(hugeLimit.content[0]?.text).toContain("50");

    const badId = await callTool("get_note", { id: "not-a-uuid" }, 3);
    expect(badId.isError).toBe(true);
    expect(badId.content[0]?.text).toContain("UUID");

    const badSort = await callTool("list_notes", { sort: "recent" }, 4);
    expect(badSort.isError).toBe(true);
  });

  it("keeps 20 concurrent create_note calls apart", async () => {
    const titles = Array.from({ length: 20 }, (_, index) => `Note ${index + 1}`);

    const results = await Promise.all(
      titles.map((title, index) =>
        callTool("create_note", { title, body: `Body for ${title}` }, index + 1),
      ),
    );

    const ids = new Set(
      results.map((result, index) => {
        expect(result.isError, `call ${index + 1}: ${result.content[0]?.text}`).toBeFalsy();
        return noteOutputSchema.parse(result.structuredContent).note.id;
      }),
    );
    expect(ids.size).toBe(20);

    const listed = await callTool("list_notes", { limit: 50 }, 100);
    const output = listOutputSchema.parse(listed.structuredContent);
    expect(output.count).toBe(20);
    expect(new Set(output.notes.map((note) => note.title))).toEqual(new Set(titles));
  });
});
