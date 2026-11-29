import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

const STORAGE_LIST_PAGE_SIZE = 1_000;
const STORAGE_REMOVE_BATCH_SIZE = 100;
const MAX_STORAGE_ENTRIES = 100_000;
const DATASET_STORAGE_BUCKET = "lumetra-dataset-versions";
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  Vary: "Authorization",
};

type AccountDeletionStage = "storage" | "records" | "auth" | "claim" | "job_update";

class AccountDeletionError extends Error {
  constructor(
    readonly stage: AccountDeletionStage,
    readonly code: string,
  ) {
    super(code);
  }
}

interface StorageObject {
  name: string;
  id: string | null;
}

interface AccountStorageAdmin {
  listBuckets(): Promise<{
    data: Array<{ id: string }> | null;
    error: { code?: string; message?: string } | null;
  }>;
  from(bucket: string): {
    list(
      path: string,
      options: { limit: number; offset: number; sortBy: { column: string; order: "asc" } },
    ): Promise<{
      data: StorageObject[] | null;
      error: { code?: string; message?: string } | null;
    }>;
    remove(paths: string[]): Promise<{ error: { code?: string; message?: string } | null }>;
  };
}

interface AccountDeletionIdentity {
  userId: string;
}

export interface AccountDeletionDependencies {
  authenticate(request: Request): Promise<AccountDeletionIdentity | null>;
  claim(userId: string, leaseToken: string): Promise<"claimed" | "completed" | "busy">;
  deleteStorage(userId: string): Promise<void>;
  deleteRecords(userId: string): Promise<void>;
  setStage(
    userId: string,
    leaseToken: string,
    status: "storage_cleaned" | "records_cleaned" | "auth_deletion_started" | "completed",
  ): Promise<void>;
  release(userId: string, leaseToken: string, errorCode: string): Promise<void>;
  deleteAuthUser(userId: string): Promise<void>;
}

function jsonResponse(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function getPublicCredentials(): { url: string; key: string } | null {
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

function getServiceRoleKey(): string | null {
  if (typeof process === "undefined") return null;
  return process.env["SUPABASE_SERVICE_ROLE_KEY"] || process.env["SUPABASE_SECRET_KEY"] || null;
}

function createServiceClient(): SupabaseClient<Database> {
  const credentials = getPublicCredentials();
  const serviceKey = getServiceRoleKey();
  if (!credentials || !serviceKey) {
    throw new AccountDeletionError("claim", "SERVER_CONFIGURATION_MISSING");
  }
  return createClient<Database>(credentials.url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function safeErrorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Za-z0-9_-]{1,48}$/.test(error.code)
  ) {
    return error.code;
  }
  return error instanceof AccountDeletionError ? error.code : "UNEXPECTED_ERROR";
}

async function authenticateSupabaseUser(request: Request): Promise<AccountDeletionIdentity | null> {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer ([A-Za-z0-9._~-]{32,8192})$/)?.[1];
  if (!token) return null;
  const credentials = getPublicCredentials();
  if (!credentials) throw new AccountDeletionError("claim", "AUTH_CONFIGURATION_MISSING");

  const client = createClient<Database>(credentials.url, credentials.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error) {
    if ([400, 401, 403].includes(error.status ?? 0)) return null;
    throw new AccountDeletionError("claim", "AUTH_VERIFICATION_FAILED");
  }
  if (!data.user || data.user.is_anonymous) return null;
  return { userId: data.user.id };
}

async function collectAndRemoveAccountStorage(
  storage: AccountStorageAdmin,
  userId: string,
  ownedProjectIds: ReadonlySet<string>,
  ownedObjectPaths: ReadonlySet<string>,
): Promise<void> {
  const objects: Array<{ bucket: string; path: string }> = [];
  let entryCount = 0;
  const walk = async (bucket: string, prefix: string): Promise<void> => {
    let offset = 0;
    while (true) {
      const { data, error } = await storage.from(bucket).list(prefix, {
        limit: STORAGE_LIST_PAGE_SIZE,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (error || !data) {
        throw new AccountDeletionError("storage", error?.code ?? "OBJECT_LIST_FAILED");
      }

      entryCount += data.length;
      if (entryCount > MAX_STORAGE_ENTRIES) {
        throw new AccountDeletionError("storage", "OBJECT_LIMIT_EXCEEDED");
      }
      for (const entry of data) {
        if (!entry.name || entry.name === "." || entry.name === ".." || entry.name.includes("/")) {
          throw new AccountDeletionError("storage", "INVALID_OBJECT_PATH");
        }
        const path = `${prefix}/${entry.name}`;
        if (!path.startsWith(`${userId}/`)) {
          throw new AccountDeletionError("storage", "OBJECT_OWNERSHIP_MISMATCH");
        }
        if (entry.id !== null) {
          const relativePath = path.slice(`${userId}/`.length);
          const projectId = relativePath.split("/", 1)[0] ?? "";
          const suffix = relativePath.slice(projectId.length + 1);
          const knownDatasetPath = /^datasets\/[0-9A-Fa-f-]+\/[0-9]+-[0-9A-Fa-f-]+\.csv$/i.test(
            suffix,
          );
          const knownVersionPath = /^[0-9A-Fa-f-]+\.json$/i.test(suffix);
          if (
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              projectId,
            )
          ) {
            throw new AccountDeletionError("storage", "INVALID_PROJECT_PATH");
          }
          if (!knownDatasetPath && !knownVersionPath) {
            throw new AccountDeletionError("storage", "INVALID_APPLICATION_PATH");
          }
          if (
            ownedProjectIds.size > 0 &&
            !ownedProjectIds.has(projectId) &&
            !ownedObjectPaths.has(path)
          ) {
            throw new AccountDeletionError("storage", "OBJECT_PROJECT_MISMATCH");
          }
        }
        if (entry.id === null) {
          await walk(bucket, path);
        } else {
          objects.push({ bucket, path });
        }
      }
      offset += data.length;
      if (data.length < STORAGE_LIST_PAGE_SIZE) break;
    }
  };

  await walk(DATASET_STORAGE_BUCKET, userId);

  for (let index = 0; index < objects.length; index += STORAGE_REMOVE_BATCH_SIZE) {
    const batch = objects.slice(index, index + STORAGE_REMOVE_BATCH_SIZE);
    const bucket = batch[0]?.bucket;
    if (!bucket || batch.some((object) => object.bucket !== bucket)) {
      throw new AccountDeletionError("storage", "INVALID_REMOVE_BATCH");
    }
    const { error } = await storage.from(bucket).remove(batch.map((object) => object.path));
    if (error) {
      throw new AccountDeletionError("storage", error.code ?? "OBJECT_REMOVE_FAILED");
    }
  }
}

async function deleteOwnedTableRows(
  client: SupabaseClient<Database>,
  table:
    | "saved_analyses"
    | "reports"
    | "project_history"
    | "dataset_versions"
    | "datasets"
    | "lumetra_projects"
    | "user_preferences"
    | "ai_usage_limits",
  userId: string,
): Promise<void> {
  const { error } = await client.from(table).delete().eq("user_id", userId);
  if (error) throw new AccountDeletionError("records", error.code ?? "RECORD_DELETE_FAILED");
}

function createProductionDependencies(): AccountDeletionDependencies {
  return {
    authenticate: authenticateSupabaseUser,
    claim: async (userId, leaseToken) => {
      const client = createServiceClient();
      const { data, error } = await client.rpc("claim_account_deletion", {
        p_user_id: userId,
        p_lease_token: leaseToken,
      });
      if (error) throw new AccountDeletionError("claim", error.code ?? "JOB_CLAIM_FAILED");
      if (data) return "claimed";

      const { data: job, error: lookupError } = await client
        .from("account_deletion_jobs")
        .select("status")
        .eq("user_id", userId)
        .maybeSingle();
      if (lookupError || !job) {
        throw new AccountDeletionError("claim", lookupError?.code ?? "JOB_LOOKUP_FAILED");
      }
      return job.status === "completed" ? "completed" : "busy";
    },
    deleteStorage: async (userId) => {
      const client = createServiceClient();
      const [datasets, versions, projects] = await Promise.all([
        client.from("datasets").select("project_id, content_path").eq("user_id", userId),
        client.from("dataset_versions").select("project_id, content_path").eq("user_id", userId),
        client.from("lumetra_projects").select("id").eq("user_id", userId),
      ]);
      if (datasets.error || versions.error || projects.error) {
        throw new AccountDeletionError(
          "storage",
          datasets.error?.code ??
            versions.error?.code ??
            projects.error?.code ??
            "OWNERSHIP_INVENTORY_FAILED",
        );
      }
      const ownedProjectIds = new Set(
        (projects.data ?? []).map((row) => row.id).filter((id): id is string => Boolean(id)),
      );
      const ownedObjectPaths = new Set(
        [
          ...(datasets.data ?? []).map((row) => row.content_path),
          ...(versions.data ?? []).map((row) => row.content_path),
        ].filter((path): path is string => Boolean(path)),
      );
      await collectAndRemoveAccountStorage(
        client.storage,
        userId,
        ownedProjectIds,
        ownedObjectPaths,
      );
    },
    deleteRecords: async (userId) => {
      const client = createServiceClient();
      for (const table of [
        "saved_analyses",
        "reports",
        "project_history",
        "dataset_versions",
        "datasets",
        "lumetra_projects",
        "user_preferences",
        "ai_usage_limits",
      ] as const) {
        await deleteOwnedTableRows(client, table, userId);
      }
    },
    setStage: async (userId, leaseToken, status) => {
      const { error, data } = await createServiceClient()
        .from("account_deletion_jobs")
        .update({
          status,
          lease_expires_at: new Date(Date.now() + 10 * 60 * 1_000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("lease_token", leaseToken)
        .select("user_id")
        .maybeSingle();
      if (error || !data) {
        throw new AccountDeletionError("job_update", error?.code ?? "JOB_STAGE_UPDATE_FAILED");
      }
    },
    release: async (userId, leaseToken, errorCode) => {
      const { error } = await createServiceClient()
        .from("account_deletion_jobs")
        .update({
          last_error_code: errorCode,
          lease_token: null,
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("lease_token", leaseToken);
      if (error) throw new AccountDeletionError("job_update", error.code ?? "JOB_RELEASE_FAILED");
    },
    deleteAuthUser: async (userId) => {
      const client = createServiceClient();
      const existing = await client.auth.admin.getUserById(userId);
      if (existing.error) {
        if ([400, 404].includes(existing.error.status ?? 0)) return;
        throw new AccountDeletionError("auth", existing.error.code ?? "AUTH_LOOKUP_FAILED");
      }
      if (!existing.data?.user) return;
      const { error } = await client.auth.admin.deleteUser(userId);
      if (error) {
        if ([400, 404].includes(error.status ?? 0)) return;
        throw new AccountDeletionError("auth", error.code ?? "AUTH_DELETE_FAILED");
      }
    },
  };
}

export async function handleAccountDeletion(
  request: Request,
  dependencies: AccountDeletionDependencies = createProductionDependencies(),
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  if (request.body) {
    return jsonResponse({ error: "This endpoint does not accept a request body." }, 400);
  }

  let identity: AccountDeletionIdentity | null;
  try {
    identity = await dependencies.authenticate(request);
  } catch {
    return jsonResponse({ error: "Account deletion is temporarily unavailable." }, 503);
  }
  if (!identity) {
    return jsonResponse({ error: "A valid Supabase account session is required." }, 401);
  }

  const leaseToken = crypto.randomUUID();
  let claim: "claimed" | "completed" | "busy";
  try {
    claim = await dependencies.claim(identity.userId, leaseToken);
  } catch (error) {
    console.error("Account deletion job claim failed", {
      operationId: leaseToken,
      stage: "claim",
      errorCode: safeErrorCode(error),
    });
    return jsonResponse({ error: "Account deletion is temporarily unavailable." }, 503);
  }
  if (claim === "completed") return jsonResponse({ deleted: true }, 200);
  if (claim === "busy") {
    return jsonResponse(
      { error: "Account deletion is already being processed. Retry shortly." },
      409,
    );
  }

  let stage: AccountDeletionStage = "storage";
  try {
    await dependencies.deleteStorage(identity.userId);
    await dependencies.setStage(identity.userId, leaseToken, "storage_cleaned");

    stage = "records";
    await dependencies.deleteRecords(identity.userId);
    await dependencies.deleteStorage(identity.userId);
    await dependencies.setStage(identity.userId, leaseToken, "records_cleaned");

    stage = "auth";
    await dependencies.setStage(identity.userId, leaseToken, "auth_deletion_started");
    await dependencies.deleteAuthUser(identity.userId);
    await dependencies.setStage(identity.userId, leaseToken, "completed");
    return jsonResponse({ deleted: true }, 200);
  } catch (error) {
    const errorCode = safeErrorCode(error);
    console.error("Account deletion step failed", {
      operationId: leaseToken,
      stage: error instanceof AccountDeletionError ? error.stage : stage,
      errorCode,
    });
    try {
      await dependencies.release(identity.userId, leaseToken, errorCode);
    } catch (releaseError) {
      console.error("Account deletion job release failed", {
        operationId: leaseToken,
        stage: "job_update",
        errorCode: safeErrorCode(releaseError),
      });
    }
    return jsonResponse(
      {
        error:
          "Account deletion did not finish. Retry while signed in; if you can no longer sign in, contact support.",
      },
      500,
    );
  }
}

export { collectAndRemoveAccountStorage };
