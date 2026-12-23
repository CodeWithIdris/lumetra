import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// Security headers applied to every response from the Cloudflare Worker.
//
// CSP origins verified against actual application dependencies:
//   - fonts.googleapis.com / fonts.gstatic.com: IBM Plex fonts loaded in __root.tsx
//   - tkmnbedbxhvlsgvkzclz.supabase.co: Supabase project (auth, database, storage)
//   - *.supabase.co covers realtime/storage sub-domains used by the Supabase JS client
//   - ai.gateway.lovable.dev: AI gateway (server-to-server only; listed for completeness)
//   - 'self': all application scripts, styles, images and fetch API calls to same origin
//   - 'unsafe-inline': required by TanStack Start SSR for injected style tags at hydration
//     (a nonce-based approach requires framework-level support not available in this build)
//
// frame-ancestors 'none' replaces the legacy X-Frame-Options: DENY.
const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' https://tkmnbedbxhvlsgvkzclz.supabase.co https://*.supabase.co https://ai.gateway.lovable.dev",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    // Do not override headers already set by the API route handlers
    // (e.g. /api/ask and /api/account/delete set their own Cache-Control).
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    // Validate required server-side environment variables on first request.
    // This surfaces misconfiguration immediately in Worker logs without exposing values.
    if (!process.env["LOVABLE_API_KEY"]) {
      console.warn(
        "[lumetra] LOVABLE_API_KEY is not set — the AI assistant (/api/ask) will return 503.",
      );
    }
    if (!process.env["SUPABASE_SERVICE_ROLE_KEY"] && !process.env["SUPABASE_SECRET_KEY"]) {
      console.warn(
        "[lumetra] SUPABASE_SERVICE_ROLE_KEY is not set — account deletion (/api/account/delete) will return 503.",
      );
    }
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalized = await normalizeCatastrophicSsrResponse(response);
      return applySecurityHeaders(normalized);
    } catch (error) {
      console.error(error);
      return applySecurityHeaders(
        new Response(renderErrorPage(), {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    }
  },
};
