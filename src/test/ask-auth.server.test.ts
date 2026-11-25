import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: mocks.createClient,
}));

import { handleAsk } from "@/lib/ask/server/ask.server";

const accessToken = `Bearer ${"a".repeat(32)}`;
const body = {
  messages: [
    { id: "message-1", role: "user", parts: [{ type: "text", text: "Summarize this data." }] },
  ],
  dataset: {
    name: "sample.csv",
    source: "sample",
    rows: 1,
    columns: [{ name: "score", type: "numeric", missing: 0, distinct: 1 }],
    sample_rows: [["1"]],
  },
};

function request(authorization = accessToken) {
  return new Request("https://lumetra.test/api/ask", {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mockSupabase(userResult: unknown) {
  mocks.getUser.mockResolvedValue(userResult);
  mocks.rpc.mockResolvedValue({
    data: [{ allowed: true, reason: null, reset_at: null }],
    error: null,
  });
  mocks.createClient.mockReturnValue({
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("server-side Supabase session verification", () => {
  it("rejects malformed or missing bearer tokens without creating a Supabase client", async () => {
    vi.stubEnv("SUPABASE_URL", "https://lumetra-test.supabase.co");
    vi.stubEnv("SUPABASE_ANON_KEY", "public-anon-key");
    mockSupabase({ data: { user: null }, error: null });

    expect((await handleAsk(request("Basic token"))).status).toBe(401);
    expect((await handleAsk(request("Bearer short"))).status).toBe(401);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects invalid and anonymous Supabase sessions", async () => {
    vi.stubEnv("SUPABASE_URL", "https://lumetra-test.supabase.co");
    vi.stubEnv("SUPABASE_ANON_KEY", "public-anon-key");
    mockSupabase({ data: { user: null }, error: { status: 401 } });

    expect((await handleAsk(request())).status).toBe(401);

    mockSupabase({
      data: { user: { id: "11111111-1111-4111-8111-111111111111", is_anonymous: true } },
      error: null,
    });
    expect((await handleAsk(request())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("validates the token with Supabase and reserves quota before provider access", async () => {
    vi.stubEnv("SUPABASE_URL", "https://lumetra-test.supabase.co");
    vi.stubEnv("SUPABASE_ANON_KEY", "public-anon-key");
    vi.stubEnv("LOVABLE_API_KEY", "");
    mockSupabase({
      data: { user: { id: "11111111-1111-4111-8111-111111111111", is_anonymous: false } },
      error: null,
    });

    const response = await handleAsk(request());

    expect(response.status).toBe(503);
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://lumetra-test.supabase.co",
      "public-anon-key",
      expect.objectContaining({
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: expect.objectContaining({
          headers: { Authorization: accessToken },
          fetch: expect.any(Function),
        }),
      }),
    );
    expect(mocks.getUser).toHaveBeenCalledWith(accessToken.slice("Bearer ".length));
    expect(mocks.rpc).toHaveBeenCalledWith("reserve_ai_request");
  });
});
