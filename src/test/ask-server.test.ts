import { describe, expect, it, vi } from "vitest";
import { handleAsk } from "@/lib/ask/server/ask.server";

const validBody = {
  messages: [
    { id: "message-1", role: "user", parts: [{ type: "text", text: "Summarize this data." }] },
  ],
  dataset: {
    name: "sample.csv",
    source: "upload",
    rows: 2,
    columns: [{ name: "score", type: "numeric", missing: 0, distinct: 2 }],
    sample_rows: [["1"], ["2"]],
  },
};

function createRequest(
  body: unknown = validBody,
  headers: Record<string, string> = {
    authorization: "Bearer " + "a".repeat(32),
    "content-type": "application/json",
  },
) {
  return new Request("https://lumetra.test/api/ask", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function createDependencies(
  options: {
    authenticated?: boolean;
    allowed?: boolean;
    authError?: boolean;
    quotaError?: boolean;
  } = {},
) {
  const generate = vi.fn(async () => new Response("stream", { status: 200 }));
  const dependencies = {
    authenticate: vi.fn(async () => {
      if (options.authError) throw new Error("private infrastructure details");
      if (options.authenticated === false) return null;
      return {
        userId: "11111111-1111-4111-8111-111111111111",
        reserveUsage: async () => {
          if (options.quotaError) throw new Error("private infrastructure details");
          return {
            allowed: options.allowed ?? true,
            reason: options.allowed === false ? "daily_limit" : null,
            reset_at:
              options.allowed === false ? new Date(Date.now() + 60_000).toISOString() : null,
          };
        },
      };
    }),
    generate,
  };
  return { dependencies, generate };
}

describe("secure AI request handling", () => {
  it("rejects requests without a validated account before reading or generating", async () => {
    const { dependencies, generate } = createDependencies({ authenticated: false });
    const response = await handleAsk(createRequest(), dependencies);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(generate).not.toHaveBeenCalled();
  });

  it("fails closed when session verification or quota reservation is unavailable", async () => {
    const authFailure = await handleAsk(
      createRequest(),
      createDependencies({ authError: true }).dependencies,
    );
    const quotaFailure = await handleAsk(
      createRequest(),
      createDependencies({ quotaError: true }).dependencies,
    );

    expect(authFailure.status).toBe(503);
    expect(await authFailure.text()).not.toContain("private infrastructure details");
    expect(quotaFailure.status).toBe(503);
  });

  it("rejects invalid content types and malformed JSON", async () => {
    const { dependencies, generate } = createDependencies();
    const wrongType = await handleAsk(
      createRequest(validBody, { authorization: `Bearer ${"a".repeat(32)}` }),
      dependencies,
    );
    const invalidJson = await handleAsk(
      new Request("https://lumetra.test/api/ask", {
        method: "POST",
        headers: {
          authorization: `Bearer ${"a".repeat(32)}`,
          "content-type": "application/json",
        },
        body: "{",
      }),
      dependencies,
    );

    expect(wrongType.status).toBe(415);
    expect(invalidJson.status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  it("rejects schema-invalid dataset context and unsupported message roles", async () => {
    const { dependencies, generate } = createDependencies();
    const invalidDataset = structuredClone(validBody);
    invalidDataset.dataset.sample_rows[0]!.push("unexpected");
    const invalidRole = structuredClone(validBody);
    invalidRole.messages[0]!.role = "system";
    const invalidTool = {
      messages: [
        {
          id: "message-tool",
          role: "assistant",
          parts: [
            {
              type: "tool-unknown_tool",
              toolCallId: "tool-1",
              state: "input-available",
              input: {},
            },
          ],
        },
      ],
      dataset: validBody.dataset,
    };

    expect((await handleAsk(createRequest(invalidDataset), dependencies)).status).toBe(400);
    expect((await handleAsk(createRequest(invalidRole), dependencies)).status).toBe(400);
    expect((await handleAsk(createRequest(invalidTool), dependencies)).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  it("rejects an oversized request body without invoking the AI provider", async () => {
    const { dependencies, generate } = createDependencies();
    const request = new Request("https://lumetra.test/api/ask", {
      method: "POST",
      headers: {
        authorization: `Bearer ${"a".repeat(32)}`,
        "content-type": "application/json",
        "content-length": String(256 * 1024 + 1),
      },
      body: JSON.stringify(validBody),
    });

    expect((await handleAsk(request, dependencies)).status).toBe(413);
    expect(generate).not.toHaveBeenCalled();
  });

  it("cancels a stalled body read when the request is aborted", async () => {
    const { dependencies, generate } = createDependencies();
    const controller = new AbortController();
    const requestInit = {
      method: "POST",
      headers: {
        authorization: `Bearer ${"a".repeat(32)}`,
        "content-type": "application/json",
      },
      body: new ReadableStream<Uint8Array>({ start() {} }),
      signal: controller.signal,
      duplex: "half",
    };
    const request = new Request("https://lumetra.test/api/ask", {
      ...requestInit,
    });

    const responsePromise = handleAsk(request, dependencies);
    controller.abort();
    const response = await responsePromise;

    expect(response.status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  it("enforces quotas and streams only after a successful reservation", async () => {
    const blocked = createDependencies({ allowed: false });
    const blockedResponse = await handleAsk(createRequest(), blocked.dependencies);
    expect(blockedResponse.status).toBe(429);
    expect(blockedResponse.headers.get("retry-after")).toBeTruthy();
    expect(blocked.generate).not.toHaveBeenCalled();

    const allowed = createDependencies();
    const allowedResponse = await handleAsk(createRequest(), allowed.dependencies);
    expect(allowedResponse.status).toBe(200);
    expect(allowed.dependencies.authenticate).toHaveBeenCalledOnce();
    expect(allowed.generate).toHaveBeenCalledOnce();
    expect(allowedResponse.headers.get("x-content-type-options")).toBe("nosniff");
    expect(allowedResponse.headers.get("cache-control")).toBe("no-store");
  });
});
