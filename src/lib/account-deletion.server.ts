import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";

const STORAGE_LIST_PAGE_SIZE = 1_000;
const STORAGE_REMOVE_BATCH_SIZE = 100;
const DB_SELECT_PAGE_SIZE = 1_000;
const MAX_STORAGE_ENTRIES = 100_000;
const DATASET_STORAGE_BUCKET = "lumetra-dataset-versions";
const ALLOWED_STORAGE_BUCKETS = new Set<string>([DATASET_STORAGE_BUCKET]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATASET_OBJECT_SUFFIX_PATTERN = /^datasets\/[0-9A-Fa-f-]+\/[0-9]+-[0-9A-Fa-f-]+\.csv$/i;
const VERSION_OBJECT_SUFFIX_PATTERN = /^[0-9A-Fa-f-]+\.json$/i;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  Vary: "Authorization",
};

export type AccountDeletionStage =
  "claim" | "manifest" | "storage" | "records" | "auth" | "job_update";

export type AccountDeletionStatus =
  "requested" | "storage_cleaned" | "records_cleaned" | "auth_deletion_started" | "completed";

export class AccountDeletionError extends Error {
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

export interface AccountStorageAdmin {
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

export interface SupabaseAuthAdminError {
  status?: number | undefined;
  code?: string | undefined;
  message?: string | undefined;
  name?: string | undefined;
}

export interface SupabaseAuthAdminClient {
  getUserById(userId: string): Promise<{
    data: { user: { id: string } | null } | null;
    error: SupabaseAuthAdminError | null;
  }>;
  deleteUser(userId: string): Promise<{
    data?: unknown;
    error: SupabaseAuthAdminError | null;
  }>;
}

export interface AccountDeletionManifest {
  version: 1;
  userId: string;
  capturedAt: string;
  buckets: string[];
  projectIds: string[];
  datasetIds: string[];
  datasetVersionIds: string[];
  knownObjectPaths: string[];
}

export type AccountDeletionClaimResult =
  | {
      outcome: "claimed";
      status: AccountDeletionStatus;
      manifest: AccountDeletionManifest | null;
    }
  | { outcome: "completed" }
  | { outcome: "busy" };

interface AccountDeletionIdentity {
  userId: string;
}

export interface AccountDeletionDependencies {
  authenticate(request: Request): Promise<AccountDeletionIdentity | null>;
  claim(userId: string, leaseToken: string): Promise<AccountDeletionClaimResult>;
  captureManifest(userId: string, leaseToken: string): Promise<AccountDeletionManifest>;
  deleteStorage(userId: string, manifest: AccountDeletionManifest): Promise<void>;
  deleteRecords(userId: string): Promise<void>;
  setStage(
    userId: string,
    leaseToken: string,
    status: "storage_cleaned" | "records_cleaned" | "auth_deletion_started" | "completed",
  ): Promise<void>;
  release(
    userId: string,
    leaseToken: string,
    errorCode: string,
    errorStage: AccountDeletionStage,
  ): Promise<void>;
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

function safeAuthErrorCode(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      status?: unknown;
      name?: unknown;
      message?: unknown;
    };
    if (typeof candidate.code === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(candidate.code)) {
      return candidate.code;
    }
    const name = typeof candidate.name === "string" ? candidate.name : "";
    const message = typeof candidate.message === "string" ? candidate.message : "";
    if (
      name === "TimeoutError" ||
      name === "AbortError" ||
      /timeout|timed out|aborted/i.test(message)
    ) {
      return "AUTH_REQUEST_TIMEOUT";
    }
    if (
      typeof candidate.status === "number" &&
      Number.isInteger(candidate.status) &&
      candidate.status >= 100 &&
      candidate.status <= 599
    ) {
      return `AUTH_HTTP_${candidate.status}`;
    }
    if (name === "AuthRetryableFetchError" || /network|fetch failed|econn/i.test(message)) {
      return "AUTH_NETWORK_ERROR";
    }
  }
  return fallback;
}

function safeAuthStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isInteger(status)) return status;
  }
  return null;
}

function isConfirmedMissingAuthUserError(error: SupabaseAuthAdminError): boolean {
  if (error.code === "user_not_found") {
    return true;
  }
  if (
    error.status === 404 &&
    !error.code &&
    typeof error.message === "string" &&
    /\buser\b.*\bnot found\b/i.test(error.message)
  ) {
    return true;
  }
  return false;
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
    if ([400, 401, 403, 404].includes(error.status ?? 0)) return null;
    throw new AccountDeletionError("claim", "AUTH_VERIFICATION_FAILED");
  }
  if (!data.user || data.user.is_anonymous) return null;
  return { userId: data.user.id };
}

function parseOwnedApplicationObjectPath(
  userId: string,
  path: string,
  stage: AccountDeletionStage = "storage",
): { projectId: string; suffix: string } {
  if (!path.startsWith(`${userId}/`)) {
    throw new AccountDeletionError(stage, "OBJECT_OWNERSHIP_MISMATCH");
  }
  const relativePath = path.slice(`${userId}/`.length);
  const slashIndex = relativePath.indexOf("/");
  const projectId = slashIndex === -1 ? relativePath : relativePath.slice(0, slashIndex);
  const suffix = slashIndex === -1 ? "" : relativePath.slice(slashIndex + 1);
  if (!UUID_PATTERN.test(projectId)) {
    throw new AccountDeletionError(stage, "INVALID_PROJECT_PATH");
  }
  if (!DATASET_OBJECT_SUFFIX_PATTERN.test(suffix) && !VERSION_OBJECT_SUFFIX_PATTERN.test(suffix)) {
    throw new AccountDeletionError(stage, "INVALID_APPLICATION_PATH");
  }
  return { projectId, suffix };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * Validates that a persisted deletion manifest belongs strictly to the authenticated user,
 * names only allowed private buckets, and contains no foreign object paths.
 */
export function validateManifestForUser(
  userId: string,
  rawManifest: unknown,
  stage: AccountDeletionStage = "storage",
): AccountDeletionManifest {
  if (typeof rawManifest !== "object" || rawManifest === null || Array.isArray(rawManifest)) {
    throw new AccountDeletionError(stage, "INVALID_DELETION_MANIFEST");
  }
  const candidate = rawManifest as Record<string, unknown>;
  if (candidate["version"] !== 1 || typeof candidate["capturedAt"] !== "string") {
    throw new AccountDeletionError(stage, "INVALID_DELETION_MANIFEST");
  }
  if (candidate["userId"] !== userId) {
    throw new AccountDeletionError(stage, "MANIFEST_OWNERSHIP_MISMATCH");
  }
  if (
    !isStringArray(candidate["buckets"]) ||
    candidate["buckets"].length === 0 ||
    candidate["buckets"].some((bucket) => !ALLOWED_STORAGE_BUCKETS.has(bucket))
  ) {
    throw new AccountDeletionError(stage, "INVALID_STORAGE_BUCKET");
  }
  if (
    !isStringArray(candidate["projectIds"]) ||
    !isStringArray(candidate["datasetIds"]) ||
    !isStringArray(candidate["datasetVersionIds"]) ||
    !isStringArray(candidate["knownObjectPaths"])
  ) {
    throw new AccountDeletionError(stage, "INVALID_DELETION_MANIFEST");
  }
  const projectIds = Array.from(new Set(candidate["projectIds"]));
  for (const projectId of projectIds) {
    if (!UUID_PATTERN.test(projectId)) {
      throw new AccountDeletionError(stage, "INVALID_PROJECT_PATH");
    }
  }
  const ownedProjectSet = new Set(projectIds);
  const knownObjectPaths = Array.from(new Set(candidate["knownObjectPaths"]));
  for (const path of knownObjectPaths) {
    const parsed = parseOwnedApplicationObjectPath(userId, path, stage);
    if (ownedProjectSet.size > 0 && !ownedProjectSet.has(parsed.projectId)) {
      throw new AccountDeletionError(stage, "OBJECT_PROJECT_MISMATCH");
    }
  }
  return {
    version: 1,
    userId,
    capturedAt: candidate["capturedAt"],
    buckets: Array.from(new Set(candidate["buckets"])),
    projectIds,
    datasetIds: Array.from(new Set(candidate["datasetIds"])),
    datasetVersionIds: Array.from(new Set(candidate["datasetVersionIds"])),
    knownObjectPaths,
  };
}

/**
 * Lists and removes Storage objects under the authenticated user's prefix using
 * paginated listing, batched deletion, and strict manifest/ownership validation.
 */
async function collectAndRemoveAccountStorage(
  storage: AccountStorageAdmin,
  userId: string,
  ownedProjectIds: ReadonlySet<string>,
  ownedObjectPaths: ReadonlySet<string>,
  buckets: readonly string[] = [DATASET_STORAGE_BUCKET],
): Promise<void> {
  if (buckets.length === 0 || buckets.some((bucket) => !ALLOWED_STORAGE_BUCKETS.has(bucket))) {
    throw new AccountDeletionError("storage", "INVALID_STORAGE_BUCKET");
  }
  for (const path of ownedObjectPaths) {
    const parsed = parseOwnedApplicationObjectPath(userId, path, "storage");
    if (ownedProjectIds.size > 0 && !ownedProjectIds.has(parsed.projectId)) {
      throw new AccountDeletionError("storage", "OBJECT_PROJECT_MISMATCH");
    }
  }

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
        if (entry.id === null) {
          await walk(bucket, path);
        } else {
          const { projectId } = parseOwnedApplicationObjectPath(userId, path, "storage");
          if (!ownedProjectIds.has(projectId) && !ownedObjectPaths.has(path)) {
            throw new AccountDeletionError("storage", "OBJECT_PROJECT_MISMATCH");
          }
          objects.push({ bucket, path });
        }
      }
      offset += data.length;
      if (data.length < STORAGE_LIST_PAGE_SIZE) break;
    }
  };

  for (const bucket of buckets) {
    await walk(bucket, userId);
  }

  for (let index = 0; index < objects.length; index += STORAGE_REMOVE_BATCH_SIZE) {
    const batch = objects.slice(index, index + STORAGE_REMOVE_BATCH_SIZE);
    const bucket = batch[0]?.bucket;
    if (!bucket || !ALLOWED_STORAGE_BUCKETS.has(bucket) || batch.some((o) => o.bucket !== bucket)) {
      throw new AccountDeletionError("storage", "INVALID_REMOVE_BATCH");
    }
    const { error } = await storage.from(bucket).remove(batch.map((object) => object.path));
    if (error) {
      throw new AccountDeletionError("storage", error.code ?? "OBJECT_REMOVE_FAILED");
    }
  }
}

async function selectAllOwnedRows<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => Promise<{ data: T[] | null; error: { code?: string } | null }>,
  stage: AccountDeletionStage,
  fallbackErrorCode: string,
): Promise<T[]> {
  const rows: T[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await fetchPage(offset, offset + DB_SELECT_PAGE_SIZE - 1);
    if (error || !data) {
      throw new AccountDeletionError(stage, error?.code ?? fallbackErrorCode);
    }
    rows.push(...data);
    if (data.length < DB_SELECT_PAGE_SIZE) break;
    offset += data.length;
  }
  return rows;
}

/**
 * Deletes an Auth user via Supabase Admin API with strict idempotency:
 * only a positively confirmed missing user (`user_not_found` or verified `getUserById` absence)
 * is treated as already deleted; generic 400s, 403s, 5xx, and timeouts remain failures.
 */
export async function deleteSupabaseAuthUser(
  authAdmin: SupabaseAuthAdminClient,
  userId: string,
): Promise<void> {
  const lookupUserExists = async (): Promise<"exists" | "missing"> => {
    let existing: Awaited<ReturnType<SupabaseAuthAdminClient["getUserById"]>>;
    try {
      existing = await authAdmin.getUserById(userId);
    } catch (error) {
      const errorCode = safeAuthErrorCode(error, "AUTH_LOOKUP_FAILED");
      console.error("Supabase Auth user lookup failed", {
        stage: "auth",
        operation: "getUserById",
        errorCode,
        status: safeAuthStatus(error),
      });
      throw new AccountDeletionError("auth", errorCode);
    }

    if (existing.error) {
      if (isConfirmedMissingAuthUserError(existing.error)) {
        return "missing";
      }
      const errorCode = safeAuthErrorCode(existing.error, "AUTH_LOOKUP_FAILED");
      console.error("Supabase Auth user lookup returned error", {
        stage: "auth",
        operation: "getUserById",
        errorCode,
        status: safeAuthStatus(existing.error),
      });
      throw new AccountDeletionError("auth", errorCode);
    }

    if (!existing.data?.user) {
      return "missing";
    }
    if (existing.data.user.id && existing.data.user.id !== userId) {
      throw new AccountDeletionError("auth", "AUTH_IDENTITY_MISMATCH");
    }
    return "exists";
  };

  if ((await lookupUserExists()) === "missing") {
    return;
  }

  let deleteResult: Awaited<ReturnType<SupabaseAuthAdminClient["deleteUser"]>>;
  try {
    deleteResult = await authAdmin.deleteUser(userId);
  } catch (error) {
    const errorCode = safeAuthErrorCode(error, "AUTH_DELETE_FAILED");
    console.error("Supabase Auth user deletion threw error", {
      stage: "auth",
      operation: "deleteUser",
      errorCode,
      status: safeAuthStatus(error),
    });
    throw new AccountDeletionError("auth", errorCode);
  }

  if (!deleteResult.error) {
    return;
  }

  if (isConfirmedMissingAuthUserError(deleteResult.error)) {
    // Re-check Auth state before treating a missing-user error as already deleted.
    if ((await lookupUserExists()) === "missing") {
      return;
    }
  }

  const errorCode = safeAuthErrorCode(deleteResult.error, "AUTH_DELETE_FAILED");
  console.error("Supabase Auth user deletion returned error", {
    stage: "auth",
    operation: "deleteUser",
    errorCode,
    status: safeAuthStatus(deleteResult.error),
  });
  throw new AccountDeletionError("auth", errorCode);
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

      if (data) {
        const { data: claimedJob, error: claimedLookupError } = await client
          .from("account_deletion_jobs")
          .select("status, deletion_manifest")
          .eq("user_id", userId)
          .eq("lease_token", leaseToken)
          .maybeSingle();
        if (claimedLookupError || !claimedJob) {
          throw new AccountDeletionError("claim", claimedLookupError?.code ?? "JOB_LOOKUP_FAILED");
        }
        const manifest =
          claimedJob.deletion_manifest === null
            ? null
            : validateManifestForUser(userId, claimedJob.deletion_manifest, "claim");
        return {
          outcome: "claimed",
          status: claimedJob.status,
          manifest,
        };
      }

      const { data: job, error: lookupError } = await client
        .from("account_deletion_jobs")
        .select("status")
        .eq("user_id", userId)
        .maybeSingle();
      if (lookupError || !job) {
        throw new AccountDeletionError("claim", lookupError?.code ?? "JOB_LOOKUP_FAILED");
      }
      return { outcome: job.status === "completed" ? "completed" : "busy" };
    },
    captureManifest: async (userId, leaseToken) => {
      const client = createServiceClient();
      const { data: existingJob, error: existingError } = await client
        .from("account_deletion_jobs")
        .select("deletion_manifest")
        .eq("user_id", userId)
        .eq("lease_token", leaseToken)
        .maybeSingle();
      if (existingError || !existingJob) {
        throw new AccountDeletionError("manifest", existingError?.code ?? "JOB_LOOKUP_FAILED");
      }
      if (existingJob.deletion_manifest !== null) {
        return validateManifestForUser(userId, existingJob.deletion_manifest, "manifest");
      }

      const [projects, datasets, versions] = await Promise.all([
        selectAllOwnedRows(
          async (from, to) =>
            await client
              .from("lumetra_projects")
              .select("id")
              .eq("user_id", userId)
              .order("id", { ascending: true })
              .range(from, to),
          "manifest",
          "OWNERSHIP_INVENTORY_FAILED",
        ),
        selectAllOwnedRows(
          async (from, to) =>
            await client
              .from("datasets")
              .select("id, project_id, content_path")
              .eq("user_id", userId)
              .order("id", { ascending: true })
              .range(from, to),
          "manifest",
          "OWNERSHIP_INVENTORY_FAILED",
        ),
        selectAllOwnedRows(
          async (from, to) =>
            await client
              .from("dataset_versions")
              .select("id, project_id, dataset_id, content_path")
              .eq("user_id", userId)
              .order("id", { ascending: true })
              .range(from, to),
          "manifest",
          "OWNERSHIP_INVENTORY_FAILED",
        ),
      ]);

      const projectIds = Array.from(
        new Set(
          [
            ...projects.map((row) => row.id),
            ...datasets.map((row) => row.project_id),
            ...versions.map((row) => row.project_id),
          ].filter((id): id is string => Boolean(id)),
        ),
      );
      const datasetIds = Array.from(
        new Set(
          [...datasets.map((row) => row.id), ...versions.map((row) => row.dataset_id)].filter(
            (id): id is string => Boolean(id),
          ),
        ),
      );
      const datasetVersionIds = Array.from(
        new Set(versions.map((row) => row.id).filter((id): id is string => Boolean(id))),
      );
      const knownObjectPaths = Array.from(
        new Set(
          [
            ...datasets.map((row) => row.content_path),
            ...versions.map((row) => row.content_path),
          ].filter((path): path is string => Boolean(path)),
        ),
      );

      const capturedAt = new Date().toISOString();
      const manifest = validateManifestForUser(
        userId,
        {
          version: 1,
          userId,
          capturedAt,
          buckets: [DATASET_STORAGE_BUCKET],
          projectIds,
          datasetIds,
          datasetVersionIds,
          knownObjectPaths,
        },
        "manifest",
      );

      const { data: updated, error: updateError } = await client
        .from("account_deletion_jobs")
        .update({
          deletion_manifest: manifest as unknown as Json,
          manifest_captured_at: capturedAt,
          updated_at: capturedAt,
        })
        .eq("user_id", userId)
        .eq("lease_token", leaseToken)
        .is("deletion_manifest", null)
        .select("deletion_manifest")
        .maybeSingle();

      if (updateError) {
        throw new AccountDeletionError("manifest", updateError.code ?? "MANIFEST_PERSIST_FAILED");
      }
      if (updated?.deletion_manifest) {
        return validateManifestForUser(userId, updated.deletion_manifest, "manifest");
      }

      const { data: persisted, error: reloadError } = await client
        .from("account_deletion_jobs")
        .select("deletion_manifest")
        .eq("user_id", userId)
        .eq("lease_token", leaseToken)
        .maybeSingle();
      if (reloadError || !persisted?.deletion_manifest) {
        throw new AccountDeletionError("manifest", reloadError?.code ?? "MANIFEST_PERSIST_FAILED");
      }
      return validateManifestForUser(userId, persisted.deletion_manifest, "manifest");
    },
    deleteStorage: async (userId, rawManifest) => {
      const manifest = validateManifestForUser(userId, rawManifest, "storage");
      const client = createServiceClient();
      await collectAndRemoveAccountStorage(
        client.storage,
        userId,
        new Set(manifest.projectIds),
        new Set(manifest.knownObjectPaths),
        manifest.buckets,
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
      const now = new Date().toISOString();
      const patch =
        status === "completed"
          ? {
              status,
              lease_token: null,
              lease_expires_at: null,
              deletion_manifest: null,
              last_error_code: null,
              last_error_stage: null,
              last_error_at: null,
              updated_at: now,
            }
          : {
              status,
              lease_expires_at: new Date(Date.now() + 10 * 60 * 1_000).toISOString(),
              updated_at: now,
            };
      const { error, data } = await createServiceClient()
        .from("account_deletion_jobs")
        .update(patch)
        .eq("user_id", userId)
        .eq("lease_token", leaseToken)
        .select("user_id")
        .maybeSingle();
      if (error || !data) {
        throw new AccountDeletionError("job_update", error?.code ?? "JOB_STAGE_UPDATE_FAILED");
      }
    },
    release: async (userId, leaseToken, errorCode, errorStage) => {
      const now = new Date().toISOString();
      const { error } = await createServiceClient()
        .from("account_deletion_jobs")
        .update({
          last_error_code: errorCode,
          last_error_stage: errorStage,
          last_error_at: now,
          lease_token: null,
          lease_expires_at: null,
          updated_at: now,
        })
        .eq("user_id", userId)
        .eq("lease_token", leaseToken);
      if (error) throw new AccountDeletionError("job_update", error.code ?? "JOB_RELEASE_FAILED");
    },
    deleteAuthUser: async (userId) => {
      const client = createServiceClient();
      await deleteSupabaseAuthUser(client.auth.admin, userId);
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
  // Workers may expose an empty POST as a non-null, already-closed body stream.
  // Reject actual payload bytes while allowing the bodyless request sent by Settings.
  const bodyReader = request.body?.getReader();
  if (bodyReader) {
    let hasBody = false;
    try {
      while (true) {
        const { done, value } = await bodyReader.read();
        if (done) break;
        if (value?.byteLength) {
          hasBody = true;
          break;
        }
      }
    } finally {
      if (hasBody) await bodyReader.cancel().catch(() => undefined);
      bodyReader.releaseLock();
    }
    if (hasBody) {
      return jsonResponse({ error: "This endpoint does not accept a request body." }, 400);
    }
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
  let claim: AccountDeletionClaimResult;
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
  if (claim.outcome === "completed") return jsonResponse({ deleted: true }, 200);
  if (claim.outcome === "busy") {
    return jsonResponse(
      { error: "Account deletion is already being processed. Retry shortly." },
      409,
    );
  }

  let stage: AccountDeletionStage = "manifest";
  try {
    const manifest = claim.manifest
      ? validateManifestForUser(identity.userId, claim.manifest, "manifest")
      : validateManifestForUser(
          identity.userId,
          await dependencies.captureManifest(identity.userId, leaseToken),
          "manifest",
        );

    if (claim.status === "requested" || claim.status === "storage_cleaned") {
      if (claim.status === "requested") {
        stage = "storage";
        await dependencies.deleteStorage(identity.userId, manifest);
        stage = "job_update";
        await dependencies.setStage(identity.userId, leaseToken, "storage_cleaned");
      }

      stage = "records";
      await dependencies.deleteRecords(identity.userId);
      stage = "storage";
      await dependencies.deleteStorage(identity.userId, manifest);
      stage = "job_update";
      await dependencies.setStage(identity.userId, leaseToken, "records_cleaned");
    }

    if (claim.status !== "auth_deletion_started") {
      stage = "job_update";
      await dependencies.setStage(identity.userId, leaseToken, "auth_deletion_started");
    }

    stage = "auth";
    await dependencies.deleteAuthUser(identity.userId);
    stage = "job_update";
    await dependencies.setStage(identity.userId, leaseToken, "completed");
    return jsonResponse({ deleted: true }, 200);
  } catch (error) {
    const errorCode = safeErrorCode(error);
    const errorStage = error instanceof AccountDeletionError ? error.stage : stage;
    console.error("Account deletion step failed", {
      operationId: leaseToken,
      stage: errorStage,
      errorCode,
    });
    try {
      await dependencies.release(identity.userId, leaseToken, errorCode, errorStage);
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
