import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectAndRemoveAccountStorage,
  deleteSupabaseAuthUser,
  handleAccountDeletion,
  validateManifestForUser,
  type AccountDeletionDependencies,
  type AccountDeletionManifest,
  type AccountDeletionStatus,
  type AccountStorageAdmin,
  type SupabaseAuthAdminClient,
} from "@/lib/account-deletion.server";

const USER_A = "33333333-3333-4333-8333-333333333333";
const USER_B = "44444444-4444-4444-8444-444444444444";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DATASET_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const VERSION_A1 = "11111111-1111-4111-8111-111111111111";
const VERSION_A2 = "22222222-2222-4222-8222-222222222222";

function createRequest(token = `Bearer ${"a".repeat(32)}`, body?: string): Request {
  return new Request("https://lumetra.test/api/account/delete", {
    method: "POST",
    headers: {
      authorization: token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body }),
  });
}

function createManifest(overrides: Partial<AccountDeletionManifest> = {}): AccountDeletionManifest {
  const userId = overrides.userId ?? USER_A;
  return {
    version: 1,
    userId,
    capturedAt: "2026-11-30T10:00:00.000Z",
    buckets: ["lumetra-dataset-versions"],
    projectIds: [PROJECT_A],
    datasetIds: [DATASET_A],
    datasetVersionIds: [VERSION_A1],
    knownObjectPaths: [`${userId}/${PROJECT_A}/${VERSION_A1}.json`],
    ...overrides,
  };
}

function createDependencies(
  overrides: Partial<AccountDeletionDependencies> = {},
): AccountDeletionDependencies & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    authenticate: vi.fn(async () => ({ userId: USER_A })),
    claim: vi.fn(async () => ({
      outcome: "claimed" as const,
      status: "requested" as const,
      manifest: null,
    })),
    captureManifest: vi.fn(async (userId) => {
      events.push(`manifest:${userId}`);
      return createManifest({ userId });
    }),
    deleteStorage: vi.fn(async (userId) => {
      events.push(`storage:${userId}`);
    }),
    deleteRecords: vi.fn(async (userId) => {
      events.push(`records:${userId}`);
    }),
    setStage: vi.fn(async (_userId, _leaseToken, stage) => {
      events.push(`stage:${stage}`);
    }),
    release: vi.fn(async (_userId, _leaseToken, errorCode, errorStage) => {
      events.push(`release:${errorStage}:${errorCode}`);
    }),
    deleteAuthUser: vi.fn(async (userId) => {
      events.push(`auth:${userId}`);
    }),
    ...overrides,
  };
}

describe("server-side account deletion workflow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("captures a manifest, then deletes storage and records before deleting the authenticated account", async () => {
    const dependencies = createDependencies();

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(dependencies.events).toEqual([
      `manifest:${USER_A}`,
      `storage:${USER_A}`,
      "stage:storage_cleaned",
      `records:${USER_A}`,
      `storage:${USER_A}`,
      "stage:records_cleaned",
      "stage:auth_deletion_started",
      `auth:${USER_A}`,
      "stage:completed",
    ]);
  });

  it("can resume after partial storage deletion and only removes Auth after cleanup succeeds", async () => {
    const remaining = new Set(["first.csv", "second.csv"]);
    let failOnce = true;
    const preservedManifest = createManifest();
    let storedManifest: AccountDeletionManifest | null = null;
    const dependencies = createDependencies({
      claim: vi.fn(async () => ({
        outcome: "claimed" as const,
        status: "requested" as const,
        manifest: storedManifest,
      })),
      captureManifest: vi.fn(async () => {
        storedManifest = preservedManifest;
        return preservedManifest;
      }),
      deleteStorage: vi.fn(async () => {
        const [first] = remaining;
        if (first) remaining.delete(first);
        if (failOnce) {
          failOnce = false;
          throw new Error("temporary Storage failure");
        }
        remaining.clear();
      }),
    });

    expect((await handleAccountDeletion(createRequest(), dependencies)).status).toBe(500);
    expect(remaining.size).toBe(1);
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalled();

    expect((await handleAccountDeletion(createRequest(), dependencies)).status).toBe(200);
    expect(remaining.size).toBe(0);
    expect(dependencies.captureManifest).toHaveBeenCalledOnce();
    expect(dependencies.deleteAuthUser).toHaveBeenCalledOnce();
  });

  it("recovers remaining Storage objects using the preserved manifest after database ownership rows are deleted", async () => {
    // Simulate stateful DB + Storage + Auth + deletion job store.
    const ownedProjects = new Set<string>([PROJECT_A]);
    const dbDatasets = new Map<string, { projectId: string; contentPath: string }>([
      [
        DATASET_A,
        {
          projectId: PROJECT_A,
          contentPath: `${USER_A}/${PROJECT_A}/datasets/${DATASET_A}/1-00000000-0000-4000-8000-000000000001.csv`,
        },
      ],
    ]);
    const dbVersions = new Map<
      string,
      { projectId: string; datasetId: string; contentPath: string }
    >([
      [
        VERSION_A1,
        {
          projectId: PROJECT_A,
          datasetId: DATASET_A,
          contentPath: `${USER_A}/${PROJECT_A}/${VERSION_A1}.json`,
        },
      ],
      [
        VERSION_A2,
        {
          projectId: PROJECT_A,
          datasetId: DATASET_A,
          contentPath: `${USER_A}/${PROJECT_A}/${VERSION_A2}.json`,
        },
      ],
    ]);

    const storageObjects = new Map<string, string[]>([
      [`${USER_A}/${PROJECT_A}`, [`${VERSION_A1}.json`, `${VERSION_A2}.json`]],
      [
        `${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`,
        ["1-00000000-0000-4000-8000-000000000001.csv"],
      ],
      // Foreign user's objects that must never be touched
      [`${USER_B}/${PROJECT_B}`, [`${VERSION_A1}.json`]],
    ]);

    let failSecondStorageSweepOnce = true;
    const storageAdmin: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "lumetra-dataset-versions" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (prefix: string) => {
          if (prefix === USER_A) {
            return { data: [{ name: PROJECT_A, id: null }], error: null };
          }
          if (prefix === `${USER_A}/${PROJECT_A}`) {
            const files = (storageObjects.get(`${USER_A}/${PROJECT_A}`) ?? []).map((name) => ({
              name,
              id: `id-${name}`,
            }));
            const hasDatasetFolder =
              (storageObjects.get(`${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`)?.length ?? 0) > 0;
            return {
              data: hasDatasetFolder ? [{ name: "datasets", id: null }, ...files] : files,
              error: null,
            };
          }
          if (prefix === `${USER_A}/${PROJECT_A}/datasets`) {
            return { data: [{ name: DATASET_A, id: null }], error: null };
          }
          if (prefix === `${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`) {
            const files = (
              storageObjects.get(`${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`) ?? []
            ).map((name) => ({ name, id: `id-${name}` }));
            return { data: files, error: null };
          }
          return { data: [], error: null };
        }),
        remove: vi.fn(async (paths: string[]) => {
          // Simulate partial Storage failure: first file removed, then fails before removing remaining files
          if (failSecondStorageSweepOnce && paths.length > 0) {
            failSecondStorageSweepOnce = false;
            const firstPath = paths[0]!;
            const slash = firstPath.lastIndexOf("/");
            const folder = firstPath.slice(0, slash);
            const file = firstPath.slice(slash + 1);
            storageObjects.set(
              folder,
              (storageObjects.get(folder) ?? []).filter((entry) => entry !== file),
            );
            return { error: { code: "PARTIAL_STORAGE_TIMEOUT" } };
          }
          for (const path of paths) {
            const slash = path.lastIndexOf("/");
            const folder = path.slice(0, slash);
            const file = path.slice(slash + 1);
            storageObjects.set(
              folder,
              (storageObjects.get(folder) ?? []).filter((entry) => entry !== file),
            );
          }
          return { error: null };
        }),
      }),
    };

    const jobState: {
      status: AccountDeletionStatus;
      manifest: AccountDeletionManifest | null;
      leaseToken: string | null;
      attemptCount: number;
      lastErrorCode: string | null;
    } = {
      status: "requested",
      manifest: null,
      leaseToken: null,
      attemptCount: 0,
      lastErrorCode: null,
    };

    const authUsers = new Set<string>([USER_A, USER_B]);
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async (id) =>
        authUsers.has(id)
          ? { data: { user: { id } }, error: null }
          : { data: { user: null }, error: { status: 404, code: "user_not_found" } },
      ),
      deleteUser: vi.fn(async (id) => {
        if (!authUsers.has(id)) {
          return { data: { user: null }, error: { status: 404, code: "user_not_found" } };
        }
        authUsers.delete(id);
        return { data: { user: { id } }, error: null };
      }),
    };

    const dependencies: AccountDeletionDependencies = {
      authenticate: vi.fn(async () => ({ userId: USER_A })),
      claim: vi.fn(async (_userId, leaseToken) => {
        if (jobState.status === "completed") return { outcome: "completed" as const };
        if (jobState.leaseToken !== null) return { outcome: "busy" as const };
        jobState.leaseToken = leaseToken;
        jobState.attemptCount += 1;
        return {
          outcome: "claimed" as const,
          status: jobState.status,
          manifest: jobState.manifest,
        };
      }),
      captureManifest: vi.fn(async (userId) => {
        if (jobState.manifest) return jobState.manifest;
        const manifest: AccountDeletionManifest = {
          version: 1,
          userId,
          capturedAt: new Date().toISOString(),
          buckets: ["lumetra-dataset-versions"],
          projectIds: Array.from(ownedProjects),
          datasetIds: Array.from(dbDatasets.keys()),
          datasetVersionIds: Array.from(dbVersions.keys()),
          knownObjectPaths: [
            ...Array.from(dbDatasets.values()).map((d) => d.contentPath),
            ...Array.from(dbVersions.values()).map((v) => v.contentPath),
          ],
        };
        jobState.manifest = manifest;
        return manifest;
      }),
      deleteStorage: vi.fn(async (userId, manifest) => {
        const validated = validateManifestForUser(userId, manifest, "storage");
        await collectAndRemoveAccountStorage(
          storageAdmin,
          userId,
          new Set(validated.projectIds),
          new Set(validated.knownObjectPaths),
          validated.buckets,
        );
      }),
      deleteRecords: vi.fn(async () => {
        ownedProjects.clear();
        dbDatasets.clear();
        dbVersions.clear();
      }),
      setStage: vi.fn(async (_userId, leaseToken, status) => {
        if (jobState.leaseToken !== leaseToken) throw new Error("LEASE_LOST");
        jobState.status = status;
        if (status === "completed") {
          jobState.leaseToken = null;
          jobState.manifest = null;
        }
      }),
      release: vi.fn(async (_userId, leaseToken, errorCode) => {
        if (jobState.leaseToken === leaseToken) {
          jobState.leaseToken = null;
          jobState.lastErrorCode = errorCode;
        }
      }),
      deleteAuthUser: vi.fn(async (userId) => {
        await deleteSupabaseAuthUser(authAdmin, userId);
      }),
    };

    // Attempt 1: Storage removes 1 of 3 objects (the dataset CSV) and fails before DB deletion.
    const firstTry = await handleAccountDeletion(createRequest(), dependencies);
    expect(firstTry.status).toBe(500);
    expect(jobState.status).toBe("requested");
    expect(jobState.manifest).not.toBeNull();
    expect(authUsers.has(USER_A)).toBe(true);
    expect(storageObjects.get(`${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`)).toEqual([]);
    expect(storageObjects.get(`${USER_A}/${PROJECT_A}`)).toEqual([
      `${VERSION_A1}.json`,
      `${VERSION_A2}.json`,
    ]);

    // Now simulate database project ownership loss before retry (e.g., partial/completed DB cleanup)
    ownedProjects.clear();
    dbDatasets.clear();
    dbVersions.clear();

    // Attempt 2: Retry uses preserved manifest even though DB ownership records are gone!
    const secondTry = await handleAccountDeletion(createRequest(), dependencies);
    expect(secondTry.status).toBe(200);
    expect(await secondTry.json()).toEqual({ deleted: true });

    // All of User A's Storage objects and Auth record are deleted, User B is untouched.
    expect(storageObjects.get(`${USER_A}/${PROJECT_A}`)).toEqual([]);
    expect(storageObjects.get(`${USER_A}/${PROJECT_A}/datasets/${DATASET_A}`)).toEqual([]);
    expect(storageObjects.get(`${USER_B}/${PROJECT_B}`)).toEqual([`${VERSION_A1}.json`]);
    expect(authUsers.has(USER_A)).toBe(false);
    expect(authUsers.has(USER_B)).toBe(true);
    expect(jobState.status).toBe("completed");
    expect(dependencies.captureManifest).toHaveBeenCalledOnce();

    // Attempt 3: Retry after completion is an idempotent no-op.
    const thirdTry = await handleAccountDeletion(createRequest(), dependencies);
    expect(thirdTry.status).toBe(200);
    expect(await thirdTry.json()).toEqual({ deleted: true });
    expect(authUsers.has(USER_B)).toBe(true);
  });

  it("does not delete database records or Auth when storage deletion fails", async () => {
    const dependencies = createDependencies({
      deleteStorage: vi.fn(async () => {
        throw new Error("storage provider failure");
      }),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(500);
    expect(dependencies.deleteRecords).not.toHaveBeenCalled();
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalled();
    expect(dependencies.release).toHaveBeenCalled();
  });

  it("leaves the account available when record cleanup fails so the operation can be retried", async () => {
    const dependencies = createDependencies({
      deleteRecords: vi.fn(async () => {
        throw new Error("database failure");
      }),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(500);
    expect(dependencies.deleteStorage).toHaveBeenCalledOnce();
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalled();
    expect(dependencies.release).toHaveBeenCalled();
  });

  it("retries safely after some owned records have already been removed", async () => {
    let remainingRecords = 2;
    let failOnce = true;
    const dependencies = createDependencies({
      deleteRecords: vi.fn(async () => {
        remainingRecords--;
        if (failOnce) {
          failOnce = false;
          throw new Error("temporary database failure");
        }
        remainingRecords = 0;
      }),
    });

    expect((await handleAccountDeletion(createRequest(), dependencies)).status).toBe(500);
    expect(remainingRecords).toBe(1);
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalled();

    expect((await handleAccountDeletion(createRequest(), dependencies)).status).toBe(200);
    expect(remainingRecords).toBe(0);
    expect(dependencies.deleteAuthUser).toHaveBeenCalledOnce();
  });

  it("refuses a concurrent deletion claim", async () => {
    const dependencies = createDependencies({
      claim: vi.fn(async () => ({ outcome: "busy" as const })),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(409);
    expect(dependencies.deleteStorage).not.toHaveBeenCalled();
  });

  it("treats a completed deletion retry as a successful no-op", async () => {
    const dependencies = createDependencies({
      claim: vi.fn(async () => ({ outcome: "completed" as const })),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(200);
    expect(dependencies.deleteStorage).not.toHaveBeenCalled();
  });

  it("rejects missing or invalid authentication before claiming a job", async () => {
    const dependencies = createDependencies({
      authenticate: vi.fn(async () => null),
    });

    const response = await handleAccountDeletion(createRequest("Basic invalid"), dependencies);

    expect(response.status).toBe(401);
    expect(dependencies.claim).not.toHaveBeenCalled();
  });

  it("accepts an empty POST body stream used by the Cloudflare Workers runtime", async () => {
    const request = new Request("https://lumetra.test/api/account/delete", {
      method: "POST",
      headers: { authorization: `Bearer ${"a".repeat(32)}` },
      body: "",
    });
    const dependencies = createDependencies();

    const response = await handleAccountDeletion(request, dependencies);

    expect(response.status).toBe(200);
    expect(dependencies.deleteAuthUser).toHaveBeenCalledWith(USER_A);
  });

  it("rejects a non-empty request body before authenticating or claiming a job", async () => {
    const dependencies = createDependencies();

    const response = await handleAccountDeletion(
      createRequest(`Bearer ${"a".repeat(32)}`, "unexpected"),
      dependencies,
    );

    expect(response.status).toBe(400);
    expect(dependencies.authenticate).not.toHaveBeenCalled();
    expect(dependencies.claim).not.toHaveBeenCalled();
  });

  it("uses only the verified identity and does not accept a caller-selected account ID", async () => {
    const dependencies = createDependencies({
      authenticate: vi.fn(async () => ({ userId: USER_B })),
    });

    const response = await handleAccountDeletion(
      createRequest(`Bearer ${"b".repeat(32)}`, JSON.stringify({ userId: USER_A })),
      dependencies,
    );

    expect(response.status).toBe(400);
    expect(dependencies.deleteStorage).not.toHaveBeenCalled();
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalled();
  });

  it("scopes every deletion phase to the account authenticated by the server", async () => {
    const dependencies = createDependencies({
      authenticate: vi.fn(async () => ({ userId: USER_B })),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(200);
    expect(dependencies.deleteStorage).toHaveBeenCalledWith(
      USER_B,
      expect.objectContaining({ userId: USER_B }),
    );
    expect(dependencies.deleteRecords).toHaveBeenCalledWith(USER_B);
    expect(dependencies.deleteAuthUser).toHaveBeenCalledWith(USER_B);
    expect(dependencies.deleteStorage).not.toHaveBeenCalledWith(USER_A, expect.anything());
    expect(dependencies.deleteRecords).not.toHaveBeenCalledWith(USER_A);
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalledWith(USER_A);
  });

  it("does not mark job completed if completion-status update fails after Auth deletion, and recovers on retry", async () => {
    let status: AccountDeletionStatus = "requested";
    let failCompletionOnce = true;
    const manifest = createManifest();
    const authUsers = new Set<string>([USER_A]);
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async (id) =>
        authUsers.has(id)
          ? { data: { user: { id } }, error: null }
          : { data: { user: null }, error: { status: 404, code: "user_not_found" } },
      ),
      deleteUser: vi.fn(async (id) => {
        authUsers.delete(id);
        return { data: { user: { id } }, error: null };
      }),
    };

    const dependencies = createDependencies({
      claim: vi.fn(async () => {
        if (status === "completed") return { outcome: "completed" as const };
        return { outcome: "claimed" as const, status, manifest };
      }),
      setStage: vi.fn(async (_userId, _leaseToken, nextStage) => {
        if (nextStage === "completed" && failCompletionOnce) {
          failCompletionOnce = false;
          throw new Error("TRANSIENT_JOB_UPDATE_ERROR");
        }
        status = nextStage;
      }),
      deleteAuthUser: vi.fn(async (userId) => {
        await deleteSupabaseAuthUser(authAdmin, userId);
      }),
    });

    // Attempt 1: Auth user is deleted, but marking completed fails -> 500 and status stays auth_deletion_started
    const first = await handleAccountDeletion(createRequest(), dependencies);
    expect(first.status).toBe(500);
    expect(status).toBe("auth_deletion_started");
    expect(authUsers.has(USER_A)).toBe(false);
    expect(dependencies.release).toHaveBeenCalledOnce();

    // Attempt 2: Retry from auth_deletion_started sees Auth user is missing, skips Storage/DB, marks completed
    const second = await handleAccountDeletion(createRequest(), dependencies);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ deleted: true });
    expect(status).toBe("completed");
    expect(dependencies.deleteStorage).toHaveBeenCalledTimes(2); // only from Attempt 1
    expect(dependencies.deleteRecords).toHaveBeenCalledOnce(); // only from Attempt 1
  });
});

describe("strictly idempotent Auth user deletion", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("1. deletes an existing Auth user when deletion succeeds", async () => {
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
    };

    await expect(deleteSupabaseAuthUser(authAdmin, USER_A)).resolves.toBeUndefined();
    expect(authAdmin.getUserById).toHaveBeenCalledOnce();
    expect(authAdmin.deleteUser).toHaveBeenCalledWith(USER_A);
  });

  it("2. succeeds idempotently when the Auth user is already positively missing", async () => {
    const missingByCode: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({
        data: { user: null },
        error: { status: 404, code: "user_not_found", message: "User not found" },
      })),
      deleteUser: vi.fn(),
    };
    await expect(deleteSupabaseAuthUser(missingByCode, USER_A)).resolves.toBeUndefined();
    expect(missingByCode.deleteUser).not.toHaveBeenCalled();

    const missingByNull: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
      deleteUser: vi.fn(),
    };
    await expect(deleteSupabaseAuthUser(missingByNull, USER_A)).resolves.toBeUndefined();
    expect(missingByNull.deleteUser).not.toHaveBeenCalled();
  });

  it("3. treats an unrelated HTTP 400 from Auth deletion as a failure, never as deleted", async () => {
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => ({
        data: null,
        error: { status: 400, code: "validation_failed", message: "Bad request" },
      })),
    };

    await expect(deleteSupabaseAuthUser(authAdmin, USER_A)).rejects.toMatchObject({
      stage: "auth",
      code: "validation_failed",
    });

    const generic400WithoutCode: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => ({
        data: null,
        error: { status: 400, message: "Invalid request payload" },
      })),
    };
    await expect(deleteSupabaseAuthUser(generic400WithoutCode, USER_A)).rejects.toMatchObject({
      stage: "auth",
      code: "AUTH_HTTP_400",
    });
  });

  it("4. treats HTTP 403 permission error as a failure", async () => {
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => ({
        data: null,
        error: { status: 403, code: "not_admin", message: "Forbidden" },
      })),
    };

    await expect(deleteSupabaseAuthUser(authAdmin, USER_A)).rejects.toMatchObject({
      stage: "auth",
      code: "not_admin",
    });
  });

  it("5. treats HTTP 500 provider error as a failure", async () => {
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => ({
        data: null,
        error: { status: 500, message: "Internal Server Error" },
      })),
    };

    await expect(deleteSupabaseAuthUser(authAdmin, USER_A)).rejects.toMatchObject({
      stage: "auth",
      code: "AUTH_HTTP_500",
    });
  });

  it("6. treats network timeouts during deletion as retryable failures", async () => {
    const timeoutError = new DOMException("The operation timed out.", "TimeoutError");
    const authAdmin: SupabaseAuthAdminClient = {
      getUserById: vi.fn(async () => ({ data: { user: { id: USER_A } }, error: null })),
      deleteUser: vi.fn(async () => {
        throw timeoutError;
      }),
    };

    await expect(deleteSupabaseAuthUser(authAdmin, USER_A)).rejects.toMatchObject({
      stage: "auth",
      code: "AUTH_REQUEST_TIMEOUT",
    });
  });
});

describe("account storage cleanup and manifest protection", () => {
  it("recursively lists nested objects with pagination and removes in batches under the account prefix", async () => {
    const removedBatches: string[][] = [];
    const totalFiles = 1_050;
    const filesPage1 = Array.from({ length: 1_000 }, (_, index) => ({
      name: `${String(index).padStart(4, "0")}0000-0000-4000-8000-000000000000.json`,
      id: `object-${index}`,
    }));
    const filesPage2 = Array.from({ length: 50 }, (_, index) => ({
      name: `${String(1_000 + index).padStart(4, "0")}0000-0000-4000-8000-000000000000.json`,
      id: `object-${1_000 + index}`,
    }));

    const storage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "lumetra-dataset-versions" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string, options) => {
          if (path === USER_A && options.offset === 0) {
            return { data: [{ name: PROJECT_A, id: null }], error: null };
          }
          if (path === `${USER_A}/${PROJECT_A}`) {
            if (options.offset === 0) return { data: filesPage1, error: null };
            if (options.offset === 1_000) return { data: filesPage2, error: null };
          }
          return { data: [], error: null };
        }),
        remove: vi.fn(async (paths: string[]) => {
          removedBatches.push(paths);
          return { error: null };
        }),
      }),
    };

    await collectAndRemoveAccountStorage(storage, USER_A, new Set([PROJECT_A]), new Set());

    expect(removedBatches).toHaveLength(11);
    expect(removedBatches.slice(0, 10).every((batch) => batch.length === 100)).toBe(true);
    expect(removedBatches[10]).toHaveLength(50);
    expect(removedBatches.flat()).toHaveLength(totalFiles);
    expect(removedBatches.flat().every((path) => path.startsWith(`${USER_A}/${PROJECT_A}/`))).toBe(
      true,
    );
  });

  it("fails closed and preserves the caller-visible failure when Storage removal fails", async () => {
    const storage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "private-files" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_A, id: null }]
              : [{ name: `${VERSION_A1}.json`, id: "object-1" }],
          error: null,
        })),
        remove: vi.fn(async () => ({ error: { code: "STORAGE_FAILURE" } })),
      }),
    };

    await expect(
      collectAndRemoveAccountStorage(storage, USER_A, new Set([PROJECT_A]), new Set()),
    ).rejects.toThrow("STORAGE_FAILURE");
  });

  it("rejects an object whose project folder is not owned by the account", async () => {
    const storage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "lumetra-dataset-versions" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_B, id: null }]
              : [{ name: `${VERSION_A1}.json`, id: "object-1" }],
          error: null,
        })),
        remove: vi.fn(async () => ({ error: null })),
      }),
    };

    await expect(
      collectAndRemoveAccountStorage(storage, USER_A, new Set([PROJECT_A]), new Set()),
    ).rejects.toThrow("OBJECT_PROJECT_MISMATCH");
  });

  it("rejects unknown folder structures instead of deleting arbitrary objects", async () => {
    const storage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({ data: [], error: null })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_A, id: null }]
              : [{ name: "arbitrary.bin", id: "object-1" }],
          error: null,
        })),
        remove: vi.fn(async () => ({ error: null })),
      }),
    };

    await expect(
      collectAndRemoveAccountStorage(storage, USER_A, new Set([PROJECT_A]), new Set()),
    ).rejects.toThrow("INVALID_APPLICATION_PATH");
  });

  it("never allows a foreign user's Storage objects or non-application buckets to be deleted through the recovery manifest", async () => {
    const removeSpy = vi.fn(async () => ({ error: null }));
    const storage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({ data: [], error: null })),
      from: () => ({
        list: vi.fn(async () => ({ data: [], error: null })),
        remove: removeSpy,
      }),
    };

    // 1. Manifest belonging to User B cannot be used while deleting User A
    expect(() => validateManifestForUser(USER_A, createManifest({ userId: USER_B }))).toThrow(
      "MANIFEST_OWNERSHIP_MISMATCH",
    );

    // 2. Manifest claiming to belong to User A but listing User B's object path is rejected
    expect(() =>
      validateManifestForUser(
        USER_A,
        createManifest({
          userId: USER_A,
          knownObjectPaths: [`${USER_B}/${PROJECT_B}/${VERSION_A1}.json`],
        }),
      ),
    ).toThrow("OBJECT_OWNERSHIP_MISMATCH");

    // 3. Manifest specifying an unauthorized bucket is rejected
    expect(() =>
      validateManifestForUser(
        USER_A,
        createManifest({
          buckets: ["public-exports"],
        }),
      ),
    ).toThrow("INVALID_STORAGE_BUCKET");

    // 4. Direct call to collectAndRemoveAccountStorage with a foreign object path is rejected
    await expect(
      collectAndRemoveAccountStorage(
        storage,
        USER_A,
        new Set([PROJECT_A]),
        new Set([`${USER_B}/${PROJECT_B}/${VERSION_A1}.json`]),
      ),
    ).rejects.toThrow("OBJECT_OWNERSHIP_MISMATCH");

    // 5. Empty manifest ownership cannot bypass verification to delete unowned objects under USER_A/
    const strayStorage: AccountStorageAdmin = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "lumetra-dataset-versions" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_B, id: null }]
              : [{ name: `${VERSION_A1}.json`, id: "object-1" }],
          error: null,
        })),
        remove: removeSpy,
      }),
    };
    await expect(
      collectAndRemoveAccountStorage(strayStorage, USER_A, new Set(), new Set()),
    ).rejects.toThrow("OBJECT_PROJECT_MISMATCH");

    expect(removeSpy).not.toHaveBeenCalled();
  });
});
