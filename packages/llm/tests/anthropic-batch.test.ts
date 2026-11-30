/**
 * The Message Batches path: the chat's request without streaming, cached for
 * an hour, and each finished reply turned back into the chat's own events.
 */
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, expect, it, vi } from "vitest";
import { ANTHROPIC, AnthropicBatchApi, AnthropicModel, LlmError, userMessage } from "@tomradex/llm";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Batches = Anthropic.Messages.Batches.prototype;
const api = () => new AnthropicBatchApi({ apiKey: "k", model: "claude" });
const resultsOf = (lines: unknown[]) => vi.spyOn(Batches, "results").mockResolvedValue((async function* () { yield* lines; })() as never);
const drain = async (it: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const x of it) out.push(x); return out; };

const usage = { input_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 2, output_tokens: 7 };
const message = (text: string) => ({
  id: "m", type: "message", role: "assistant", model: "claude", stop_reason: "tool_use", stop_sequence: null, usage,
  content: [{ type: "thinking", thinking: "hm", signature: "s" }, { type: "text", text, citations: null }, { type: "tool_use", id: "t1", name: "lookup", input: { q: "x" } }]
});

it("submits each request without stream, with one-hour cache markers", async () => {
  const create = vi.spyOn(Batches, "create").mockResolvedValue({ id: "batch_1" } as never);
  const id = await api().submit([{ customId: "a", request: { system: "stable", messages: [userMessage("hi")] } }]);
  expect(id).toBe("batch_1");
  const { requests } = create.mock.calls[0]![0];
  expect(requests[0]!.custom_id).toBe("a");
  const params = requests[0]!.params as unknown as Record<string, unknown>;
  expect(params).not.toHaveProperty("stream");
  expect(params.system).toEqual([{ type: "text", text: "stable", cache_control: { type: "ephemeral", ttl: "1h" } }]);
  expect((params.messages as { content: Record<string, unknown>[] }[])[0]!.content[0]).toMatchObject({ text: "hi", cache_control: { type: "ephemeral", ttl: "1h" } });
});

it("refuses web search and media the profile does not take before sending", async () => {
  const create = vi.spyOn(Batches, "create");
  await expect(api().submit([{ customId: "a", request: { system: "", messages: [userMessage("hi")], webSearch: true } }])).rejects.toBeInstanceOf(LlmError);
  const media = { role: "user" as const, content: [{ type: "media" as const, media: { mime: "image/png", base64: "AA" } }] };
  await expect(new AnthropicBatchApi({ apiKey: "k", model: "claude", inputModalities: [] }).submit([{ customId: "a", request: { system: "", messages: [media] } }])).rejects.toBeInstanceOf(LlmError);
  expect(create).not.toHaveBeenCalled();
});

it("reads the batch's processing status", async () => {
  vi.spyOn(Batches, "retrieve").mockResolvedValue({ processing_status: "ended" } as never);
  expect(await api().status("batch_1")).toBe("ended");
});

it("turns a succeeded reply into the events the streaming chat yields for it", async () => {
  const sse = [
    { type: "message_start", message: { usage: { input_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 2 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Looking" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "lookup", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"q":"x"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } },
    { type: "message_stop" }
  ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  vi.stubGlobal("fetch", async () => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
  const streamed = await drain(new AnthropicModel({ baseURL: "http://localhost", apiKey: "k", model: "claude" }).chat({ system: "", messages: [userMessage("hi")] }));

  resultsOf([{ custom_id: "a", result: { type: "succeeded", message: message("Looking") } }]);
  const [result] = await drain(api().results("batch_1")) as { events: unknown[] }[];
  expect(result).toMatchObject({ customId: "a", outcome: "succeeded" });
  expect(result!.events).toEqual(streamed);
});

it("passes errored, expired and canceled results through, matched by custom_id in any order", async () => {
  resultsOf([
    { custom_id: "d", result: { type: "canceled" } },
    { custom_id: "c", result: { type: "expired" } },
    { custom_id: "b", result: { type: "errored", error: { type: "error", request_id: null, error: { type: "invalid_request_error", message: "bad" } } } },
    { custom_id: "a", result: { type: "succeeded", message: message("for a") } }
  ]);
  const byId = Object.fromEntries((await drain(api().results("batch_1")) as { customId: string }[]).map((r) => [r.customId, r]));
  expect(byId.d).toEqual({ customId: "d", outcome: "canceled", events: [] });
  expect(byId.c).toEqual({ customId: "c", outcome: "expired", events: [] });
  expect(byId.b).toEqual({ customId: "b", outcome: "errored", events: [], error: "invalid_request_error: bad" });
  expect(byId.a).toMatchObject({ outcome: "succeeded", events: expect.arrayContaining([{ type: "text", delta: "for a" }]) });
});

it("offers batches only at Anthropic's own address", () => {
  const profile = { id: "p", title: "p", provider: "anthropic", apiKey: "k", model: "claude" };
  expect(ANTHROPIC.batch!(profile)).toBeInstanceOf(AnthropicBatchApi);
  expect(ANTHROPIC.batch!({ ...profile, baseURL: "https://api.anthropic.com" })).toBeInstanceOf(AnthropicBatchApi);
  expect(ANTHROPIC.batch!({ ...profile, baseURL: "https://proxy.example/v1" })).toBeUndefined();
});
