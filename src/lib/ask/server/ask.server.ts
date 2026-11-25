import { createOpenAI } from "@ai-sdk/openai";
import {
  convertToModelMessages,
  jsonSchema,
  streamText,
  tool,
  type ToolSet,
  type UIMessage,
} from "ai";
import { createClient } from "@supabase/supabase-js";
import { TOOL_NAMES, TOOL_SPECS } from "../tools";
import type { Database } from "@/integrations/supabase/types";
import {
  createLovableAiGatewayRunIdFetch,
  getLovableAiGatewayRunId,
  withLovableAiGatewayRunIdHeader,
} from "./run-id.server";

const MODEL = "openai/gpt-6-astra";
const GATEWAY = "https://ai.gateway.lovable.dev/v1";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_CONTEXT_CHARS = 60_000;
const MAX_MESSAGE_COUNT = 200;
const MAX_MESSAGE_TEXT_CHARS = 128_000;
const BODY_READ_TIMEOUT_MS = 10_000;
const AI_REQUEST_TIMEOUT_MS = 120_000;
const AUTH_REQUEST_TIMEOUT_MS = 8_000;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  Vary: "Authorization",
};

const INSTRUCTIONS = `You are Lumetra's analysis assistant. You help analysts answer questions about ONE dataset that lives in the user's browser.

Rules — these are strict:
- Every number you state MUST come from a tool result in this conversation. Never estimate, recall or invent statistics. If you need a number, call a tool.
- Prefer computing over guessing; call several tools if needed (e.g. describe, then compare_groups).
- Report sample sizes (n), missing-data exclusions, the method/test used and p-values where relevant.
- Never claim causation from observational data. Say "associated with", not "causes".
- If a question cannot be answered with the available tools or columns, say so plainly and suggest what would be needed.
- If a tool returns an error, explain it or retry with corrected arguments.
- Be concise. Use short paragraphs, bullet points and small markdown tables. Round sensibly (3 significant figures) but don't change values.`;

export interface AskBody {
  messages: UIMessage[];
  dataset: DatasetContext;
}

interface DatasetContext {
  name: string;
  source: "upload" | "sample";
  rows: number;
  columns: {
    name: string;
    type: "numeric" | "categorical" | "date" | "text" | "empty";
    missing: number;
    distinct: number;
  }[];
  sample_rows: (string | null)[][];
}

interface QuotaDecision {
  allowed: boolean;
  reason: string | null;
  reset_at: string | null;
}

interface AskIdentity {
  userId: string;
  reserveUsage: () => Promise<QuotaDecision>;
}

interface AskDependencies {
  authenticate: (request: Request) => Promise<AskIdentity | null>;
  generate: (request: Request, body: AskBody) => Promise<Response>;
}

class AskServiceUnavailableError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => key in value);
}

function isBoundedString(value: unknown, maxLength: number, allowEmpty = false): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxLength &&
    (allowEmpty || value.trim().length > 0)
  );
}

function isDatasetContext(value: unknown): value is DatasetContext {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["name", "source", "rows", "columns", "sample_rows"]) ||
    !isBoundedString(value["name"], 200) ||
    (value["source"] !== "upload" && value["source"] !== "sample") ||
    !Number.isSafeInteger(value["rows"]) ||
    (value["rows"] as number) < 0 ||
    (value["rows"] as number) > 10_000_000 ||
    !Array.isArray(value["columns"]) ||
    value["columns"].length === 0 ||
    value["columns"].length > 200 ||
    !Array.isArray(value["sample_rows"]) ||
    value["sample_rows"].length > 20
  ) {
    return false;
  }

  const rows = value["rows"] as number;
  const columns = value["columns"];
  if (
    !columns.every(
      (column) =>
        isRecord(column) &&
        hasExactKeys(column, ["name", "type", "missing", "distinct"]) &&
        isBoundedString(column["name"], 256) &&
        ["numeric", "categorical", "date", "text", "empty"].includes(column["type"] as string) &&
        Number.isSafeInteger(column["missing"]) &&
        (column["missing"] as number) >= 0 &&
        (column["missing"] as number) <= rows &&
        Number.isSafeInteger(column["distinct"]) &&
        (column["distinct"] as number) >= 0 &&
        (column["distinct"] as number) <= rows,
    )
  ) {
    return false;
  }

  return value["sample_rows"].every(
    (row) =>
      Array.isArray(row) &&
      row.length === columns.length &&
      row.every((cell) => cell === null || isBoundedString(cell, 2_000, true)),
  );
}

function isSafeJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return value.length <= 16_000;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.length <= 1_000 && value.every((item) => isSafeJsonValue(item, depth + 1));
  }
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 100 &&
    entries.every(
      ([key, item]) =>
        key !== "__proto__" &&
        key !== "constructor" &&
        key !== "prototype" &&
        isSafeJsonValue(item, depth + 1),
    )
  );
}

function isMessagePart(
  value: unknown,
  role: "user" | "assistant",
): value is Record<string, unknown> {
  if (!isRecord(value) || typeof value["type"] !== "string") return false;
  if (value["type"] === "text") {
    return role === "user" || role === "assistant"
      ? isBoundedString(value["text"], 16_000, true)
      : false;
  }
  if (value["type"] === "reasoning") {
    return role === "assistant" && isBoundedString(value["text"], 16_000, true);
  }
  if (value["type"] === "step-start") return role === "assistant";
  if (value["type"].startsWith("tool-") && role === "assistant") {
    const toolName = value["type"].slice(5);
    return (
      TOOL_NAMES.includes(toolName as (typeof TOOL_NAMES)[number]) &&
      isBoundedString(value["toolCallId"], 128) &&
      ["input-streaming", "input-available", "output-available", "output-error"].includes(
        value["state"] as string,
      ) &&
      (value["input"] === undefined ||
        (isRecord(value["input"]) && isSafeJsonValue(value["input"]))) &&
      (value["output"] === undefined || isSafeJsonValue(value["output"])) &&
      (value["errorText"] === undefined || isBoundedString(value["errorText"], 2_000, true))
    );
  }
  return false;
}

function isAskBody(value: unknown): value is AskBody {
  if (
    !isRecord(value) ||
    !Array.isArray(value["messages"]) ||
    value["messages"].length === 0 ||
    value["messages"].length > MAX_MESSAGE_COUNT ||
    !isDatasetContext(value["dataset"])
  ) {
    return false;
  }

  const ids = new Set<string>();
  let totalTextLength = 0;
  for (const message of value["messages"]) {
    if (
      !isRecord(message) ||
      !isBoundedString(message["id"], 128) ||
      ids.has(message["id"]) ||
      (message["role"] !== "user" && message["role"] !== "assistant") ||
      !Array.isArray(message["parts"]) ||
      message["parts"].length === 0 ||
      message["parts"].length > 64 ||
      !message["parts"].every((part) =>
        isMessagePart(part, message["role"] as "user" | "assistant"),
      )
    ) {
      return false;
    }

    ids.add(message["id"]);
    for (const part of message["parts"]) {
      if (isRecord(part) && typeof part["text"] === "string") {
        totalTextLength += part["text"].length;
        if (totalTextLength > MAX_MESSAGE_TEXT_CHARS) return false;
      }
    }
  }

  const context = JSON.stringify(value["dataset"]);
  return context.length <= MAX_CONTEXT_CHARS;
}

function jsonResponse(
  payload: Record<string, unknown>,
  status: number,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readRequestBody(request: Request): Promise<unknown | Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }
  const contentEncoding = request.headers.get("content-encoding");
  if (contentEncoding && contentEncoding.toLowerCase() !== "identity") {
    return jsonResponse({ error: "Compressed request bodies are not supported." }, 415);
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      return jsonResponse({ error: "Invalid Content-Length." }, 400);
    }
    if (Number(contentLength) > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request body is too large." }, 413);
    }
  }

  if (!request.body) return jsonResponse({ error: "Invalid request body." }, 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const bodyReadTimeout = AbortSignal.timeout(BODY_READ_TIMEOUT_MS);
  const bodyReadSignal = AbortSignal.any([request.signal, bodyReadTimeout]);
  let rejectBodyRead: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectBodyRead = () => reject(bodyReadSignal.reason);
    if (bodyReadSignal.aborted) rejectBodyRead();
    else bodyReadSignal.addEventListener("abort", rejectBodyRead, { once: true });
  });
  const cancelReader = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (bodyReadSignal.aborted) cancelReader();
  else bodyReadSignal.addEventListener("abort", cancelReader, { once: true });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), abortPromise]);
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        cancelReader();
        return jsonResponse({ error: "Request body is too large." }, 413);
      }
      chunks.push(value);
    }
  } catch {
    if (bodyReadTimeout.aborted && !request.signal.aborted) {
      return jsonResponse({ error: "Request body timed out." }, 408);
    }
    return jsonResponse({ error: "Unable to read request body." }, 400);
  } finally {
    if (rejectBodyRead) bodyReadSignal.removeEventListener("abort", rejectBodyRead);
    bodyReadSignal.removeEventListener("abort", cancelReader);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return jsonResponse({ error: "Invalid JSON request body." }, 400);
  }
}

function getPublicSupabaseCredentials(): { url: string; key: string } | null {
  const env = typeof process === "undefined" ? undefined : process.env;
  const url = env?.["SUPABASE_URL"] || env?.["VITE_SUPABASE_URL"] || "";
  const key =
    env?.["SUPABASE_PUBLISHABLE_KEY"] ||
    env?.["SUPABASE_ANON_KEY"] ||
    env?.["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
    env?.["VITE_SUPABASE_ANON_KEY"] ||
    "";
  if (!url || !key) return null;
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:" && parsedUrl.hostname !== "localhost") return null;
  } catch {
    return null;
  }
  return { url, key };
}

function createTimedFetch(requestSignal: AbortSignal): typeof fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, requestSignal, timeoutSignal])
      : AbortSignal.any([requestSignal, timeoutSignal]);
    return fetch(input, { ...init, signal });
  };
}

async function authenticateSupabaseUser(request: Request): Promise<AskIdentity | null> {
  const authorization = request.headers.get("authorization");
  const token = authorization?.match(/^Bearer ([A-Za-z0-9._~-]{32,8192})$/)?.[1];
  if (!token) return null;

  const credentials = getPublicSupabaseCredentials();
  if (!credentials) throw new AskServiceUnavailableError("Supabase authentication is unavailable.");

  const client = createClient<Database>(credentials.url, credentials.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: createTimedFetch(request.signal),
    },
  });

  let user;
  try {
    const result = await client.auth.getUser(token);
    if (result.error) {
      const status = result.error.status;
      if (status === 400 || status === 401 || status === 403) return null;
      throw new AskServiceUnavailableError("Supabase session validation failed.");
    }
    user = result.data.user;
  } catch (error) {
    if (error instanceof AskServiceUnavailableError) throw error;
    throw new AskServiceUnavailableError("Supabase session validation failed.");
  }
  if (!user || user.is_anonymous) return null;

  return {
    userId: user.id,
    reserveUsage: async () => {
      const { data, error } = await client.rpc("reserve_ai_request");
      if (error || !data?.[0]) {
        throw new AskServiceUnavailableError("AI usage limits are unavailable.");
      }
      return data[0];
    },
  };
}

async function generateAskResponse(request: Request, body: AskBody): Promise<Response> {
  const apiKey = process.env["LOVABLE_API_KEY"];
  if (!apiKey) throw new AskServiceUnavailableError("AI provider is unavailable.");

  const tools = Object.fromEntries(
    Object.entries(TOOL_SPECS).map(([name, spec]) => [
      name,
      tool({
        description: spec.description,
        inputSchema: jsonSchema(spec.schema as Parameters<typeof jsonSchema>[0]),
      }),
    ]),
  ) as unknown as ToolSet;

  const runIdFetch = createLovableAiGatewayRunIdFetch(getLovableAiGatewayRunId(request));
  const provider = createOpenAI({
    baseURL: GATEWAY,
    apiKey,
    headers: { "Lovable-API-Key": apiKey, "X-Lovable-AIG-SDK": "vercel-ai-sdk" },
    fetch: runIdFetch.fetch,
  });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS)]);
  const result = streamText({
    model: provider.responses(MODEL),
    instructions: `${INSTRUCTIONS}\n\nDataset context (schema and up to 20 sample rows; the full dataset is only reachable via tools):\n${JSON.stringify(body.dataset)}`,
    messages: await convertToModelMessages(body.messages),
    tools,
    maxRetries: 0,
    abortSignal: signal,
    providerOptions: {
      openai: {
        forceReasoning: true,
        reasoningEffort: "medium",
        reasoningSummary: "auto",
        store: false,
        include: ["reasoning.encrypted_content"],
      },
    },
  });

  return withLovableAiGatewayRunIdHeader(
    result.toUIMessageStreamResponse({
      originalMessages: body.messages,
      sendReasoning: true,
      headers: SECURITY_HEADERS,
      onError: (error) => {
        const status =
          isRecord(error) && typeof error["statusCode"] === "number"
            ? error["statusCode"]
            : undefined;
        if (status === 402)
          return "AI credits are used up. Add credits to your workspace to keep asking questions.";
        if (status === 429)
          return "Too many requests right now. Please wait a moment and try again.";
        if (status === 403) return "AI access is blocked for this workspace.";
        console.error("AI provider request failed", { status: status ?? null });
        return "The assistant could not answer. Please try again.";
      },
    }),
    runIdFetch,
    SECURITY_HEADERS,
  );
}

const productionDependencies: AskDependencies = {
  authenticate: authenticateSupabaseUser,
  generate: generateAskResponse,
};

export async function handleAsk(
  request: Request,
  dependencies: AskDependencies = productionDependencies,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
  }

  let identity: AskIdentity | null;
  try {
    identity = await dependencies.authenticate(request);
  } catch {
    return jsonResponse({ error: "Authentication service is temporarily unavailable." }, 503);
  }
  if (!identity) {
    return jsonResponse({ error: "A valid Supabase account session is required." }, 401, {
      "WWW-Authenticate": "Bearer",
    });
  }

  const body = await readRequestBody(request);
  if (body instanceof Response) return body;
  if (!isAskBody(body)) return jsonResponse({ error: "Invalid request." }, 400);

  let quota: QuotaDecision;
  try {
    quota = await identity.reserveUsage();
  } catch {
    return jsonResponse({ error: "AI usage limits are temporarily unavailable." }, 503);
  }
  if (!quota.allowed) {
    const resetAt = quota.reset_at ? Date.parse(quota.reset_at) : Number.NaN;
    const retryAfter = Number.isFinite(resetAt)
      ? Math.max(1, Math.ceil((resetAt - Date.now()) / 1_000))
      : 60;
    return jsonResponse({ error: "AI usage limit reached. Please try again later." }, 429, {
      "Retry-After": String(retryAfter),
    });
  }

  try {
    const response = await dependencies.generate(request, body);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    if (error instanceof AskServiceUnavailableError) {
      return jsonResponse({ error: "AI service is temporarily unavailable." }, 503);
    }
    return jsonResponse({ error: "The AI request could not be completed." }, 502);
  }
}
