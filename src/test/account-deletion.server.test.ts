import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectAndRemoveAccountStorage,
  handleAccountDeletion,
  type AccountDeletionDependencies,
} from "@/lib/account-deletion.server";

const USER_A = "33333333-3333-4333-8333-333333333333";
const USER_B = "44444444-4444-4444-8444-444444444444";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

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

function createDependencies(
  overrides: Partial<AccountDeletionDependencies> = {},
): AccountDeletionDependencies & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    authenticate: vi.fn(async () => ({ userId: USER_A })),
    claim: vi.fn(async () => "claimed" as const),
    deleteStorage: vi.fn(async (userId) => {
      events.push(`storage:${userId}`);
    }),
    deleteRecords: vi.fn(async (userId) => {
      events.push(`records:${userId}`);
    }),
    setStage: vi.fn(async (_userId, _leaseToken, stage) => {
      events.push(`stage:${stage}`);
    }),
    release: vi.fn(async (_userId, _leaseToken, errorCode) => {
      events.push(`release:${errorCode}`);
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

  it("deletes storage and records before deleting the authenticated account", async () => {
    const dependencies = createDependencies();

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(dependencies.events).toEqual([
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
    const dependencies = createDependencies({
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
    expect(dependencies.deleteAuthUser).toHaveBeenCalledOnce();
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
      claim: vi.fn(async () => "busy" as const),
    });

    const response = await handleAccountDeletion(createRequest(), dependencies);

    expect(response.status).toBe(409);
    expect(dependencies.deleteStorage).not.toHaveBeenCalled();
  });

  it("treats a completed deletion retry as a successful no-op", async () => {
    const dependencies = createDependencies({
      claim: vi.fn(async () => "completed" as const),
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
    expect(dependencies.deleteStorage).toHaveBeenCalledWith(USER_B);
    expect(dependencies.deleteRecords).toHaveBeenCalledWith(USER_B);
    expect(dependencies.deleteAuthUser).toHaveBeenCalledWith(USER_B);
    expect(dependencies.deleteStorage).not.toHaveBeenCalledWith(USER_A);
    expect(dependencies.deleteRecords).not.toHaveBeenCalledWith(USER_A);
    expect(dependencies.deleteAuthUser).not.toHaveBeenCalledWith(USER_A);
  });
});

describe("account storage cleanup", () => {
  it("recursively lists nested objects and removes only paths under the account prefix", async () => {
    const removed: string[] = [];
    const storage = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "private-files" }],
        error: null,
      })),
      from: (bucket: string) => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_A, id: null }]
              : path === `${USER_A}/${PROJECT_A}`
                ? [{ name: "11111111-1111-4111-8111-111111111111.json", id: "object-1" }]
                : [],
          error: null,
        })),
        remove: vi.fn(async (paths: string[]) => {
          removed.push(...paths.map((value) => `${bucket}:${value}`));
          return { error: null };
        }),
      }),
    };

    await collectAndRemoveAccountStorage(storage, USER_A, new Set([PROJECT_A]), new Set());

    expect(removed).toEqual([
      `lumetra-dataset-versions:${USER_A}/${PROJECT_A}/11111111-1111-4111-8111-111111111111.json`,
    ]);
  });

  it("fails closed and preserves the caller-visible failure when Storage removal fails", async () => {
    const storage = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "private-files" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: PROJECT_A, id: null }]
              : [{ name: "11111111-1111-4111-8111-111111111111.json", id: "object-1" }],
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
    const foreignProject = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const storage = {
      listBuckets: vi.fn(async () => ({
        data: [{ id: "lumetra-dataset-versions" }],
        error: null,
      })),
      from: () => ({
        list: vi.fn(async (path: string) => ({
          data:
            path === USER_A
              ? [{ name: foreignProject, id: null }]
              : [
                  {
                    name: "11111111-1111-4111-8111-111111111111.json",
                    id: "object-1",
                  },
                ],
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
    const storage = {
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
});
