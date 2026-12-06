import type { z } from "zod";

export type LlmRole = "worker" | "advisor";
export type InputModality = "image" | "audio" | "video" | "pdf";
export type OutputModality = "image" | "audio";
export interface MediaData { mime: string; base64: string; name: string }
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export function inputMimes(modalities: readonly InputModality[]): string[] {
  return modalities.flatMap(mode => mode === "image" ? IMAGE_MIMES : mode === "audio" ? ["audio/wav", "audio/mpeg"] : mode === "video" ? ["video/mp4", "video/webm"] : ["application/pdf"]);
}
export function modalityOf(mime: string): InputModality | undefined {
  return mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : mime === "application/pdf" ? "pdf" : undefined;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "media"; media: MediaData }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; content: string; isError?: boolean }
  /** The provider's own record of a reply that used its server-side tools; replayed only by the adapter that wrote it. */
  | { type: "native"; provider: string; data: unknown };

export interface Message {
  role: "user" | "assistant";
  content: ContentBlock[];
}

/** Model-facing tool description; `inputSchema` is JSON Schema. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ChatRequest {
  /** The stable system text: identical from one turn of a conversation to the next, so a provider can cache it. */
  system: string;
  /** System text that changes between turns (cards, a pending question, the files index). A provider with cache blocks sends it after the cached one; the others append it to `system`. */
  systemTail?: string;
  messages: Message[];
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none" | { name: string };
  maxTokens?: number;
  temperature?: number;
  /** Reasoning effort where the endpoint has the knob (OpenAI-compatible `reasoning_effort`); others ignore it. */
  effort?: string;
  /** Ask for a single JSON document; adapters that can enforce it do. */
  json?: boolean;
  /** Let the model search the web itself; only for a model whose capabilities say `nativeWebSearch`. */
  webSearch?: boolean;
  /** Media the reply should carry; only for a model whose capabilities list it in `mediaOutput`. An ordinary turn asks for none. */
  mediaOutput?: OutputModality[];
  /** Names a request to a batched model, which answers it once per key; other adapters ignore it. */
  batch?: { key: string; purpose: string | null; source: string; title: string; role?: string };
}

export type StopReason = "end" | "tool_use" | "max_tokens" | "refusal";

export type ChatEvent =
  | { type: "text"; delta: string }
  | { type: "media"; media: MediaData }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "native"; provider: string; data: unknown }
  /** `inputTokens` is every prompt token read, cached ones included; the cache counts are parts of it, absent when the provider does not say. */
  | { type: "usage"; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  /** The request failed before anything streamed and is sent again after `delayMs`; `attempt` counts the retries. */
  | { type: "retry"; attempt: number; max: number; reason: string; delayMs: number }
  | { type: "stop"; reason: StopReason };

export interface ChatCapabilities {
  mediaInput?: string[];
  mediaOutput?: string[];
  tools: boolean;
  streaming: boolean;
  json: boolean;
  /** The provider can search the web on its own when a request sets `webSearch`. */
  nativeWebSearch?: boolean;
  /** How long its answer may take to arrive, for a model that answers much later than one that streams (a batch). */
  answerWithinMs?: number;
}

/** The conversational seam: anything that can stream one assistant turn, tools included. */
export interface ChatModel {
  capabilities: ChatCapabilities;
  chat(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatEvent>;
}

export const text = (t: string): ContentBlock => ({ type: "text", text: t });
export const userMessage = (t: string): Message => ({ role: "user", content: [text(t)] });

export interface Collected {
  media?: MediaData[];
  text: string;
  toolCalls: { id: string; name: string; args: unknown }[];
  native?: { provider: string; data: unknown }[];
  stop: StopReason;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
}

/** Drain one turn; `onText` sees deltas as they stream. */
export async function collect(events: AsyncIterable<ChatEvent>, onText?: (delta: string) => void, onRetry?: (retry: ChatEvent & { type: "retry" }) => void): Promise<Collected> {
  const out: Collected = { text: "", toolCalls: [], stop: "end", usage: { inputTokens: 0, outputTokens: 0 } };
  for await (const event of events) {
    if (event.type === "text") {
      out.text += event.delta;
      onText?.(event.delta);
    } else if (event.type === "media") {
      (out.media ??= []).push(event.media);
    } else if (event.type === "tool_call") {
      out.toolCalls.push({ id: event.id, name: event.name, args: event.args });
    } else if (event.type === "native") {
      (out.native ??= []).push({ provider: event.provider, data: event.data });
    } else if (event.type === "usage") {
      out.usage.inputTokens += event.inputTokens ?? 0;
      out.usage.outputTokens += event.outputTokens ?? 0;
      if (event.cacheReadTokens !== undefined) out.usage.cacheReadTokens = (out.usage.cacheReadTokens ?? 0) + event.cacheReadTokens;
      if (event.cacheWriteTokens !== undefined) out.usage.cacheWriteTokens = (out.usage.cacheWriteTokens ?? 0) + event.cacheWriteTokens;
    } else if (event.type === "retry") {
      onRetry?.(event);
    } else {
      out.stop = event.reason;
    }
  }
  if (out.toolCalls.length && out.stop === "end") out.stop = "tool_use";
  return out;
}

/** The turn an assistant message with tool calls becomes in the transcript. */
export function assistantMessage(collected: Pick<Collected, "text" | "toolCalls" | "native">): Message {
  const content: ContentBlock[] = (collected.native ?? []).map((n) => ({ type: "native", provider: n.provider, data: n.data }));
  if (collected.text) content.push(text(collected.text));
  for (const call of collected.toolCalls) content.push({ type: "tool_call", id: call.id, name: call.name, args: call.args });
  return { role: "assistant", content };
}

/** A conversation as one prompt, for a model that takes a single message (a CLI's print mode). Text only. */
export function transcriptOf(messages: Message[]): string {
  const textOf = (m: Message) => m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  if (messages.length === 1) return textOf(messages[0]);
  return messages.map((m) => `${m.role === "user" ? "USER" : "YOU (earlier)"}:\n${textOf(m)}`).join("\n\n");
}

export function toolResultsMessage(results: { id: string; content: string; isError?: boolean }[]): Message {
  return { role: "user", content: results.map((r) => ({ type: "tool_result" as const, id: r.id, content: r.content, isError: r.isError })) };
}

export type { z };

/** The whole system text, for a provider that takes one string. */
export const systemText = (request: Pick<ChatRequest, "system" | "systemTail">): string => (request.systemTail ? `${request.system}\n\n${request.systemTail}` : request.system);
