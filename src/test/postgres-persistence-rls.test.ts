import { describe, expect, it, beforeEach, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  getSupabaseClient,
  isValidUuid,
  generateUuid,
  toValidUuid,
  createDatasetContentPath,
} from "@/lib/persistence/supabase";
import { computeSyncStatus } from "@/lib/store";
import type { ProjectMeta } from "@/lib/persistence/projects";
import type { SavedAnalysis } from "@/lib/stats/analysis";

const USER_A_ID = "11111111-1111-4111-8111-111111111111";
const USER_B_ID = "22222222-2222-4222-8222-222222222222";

describe("Phase 4B: SQL Schema and Migration Integrity", () => {
  it("adds version snapshots, record revisions, and owner-restricted recovery metadata", () => {
    const migrationPath = resolve(
      process.cwd(),
      "supabase/migrations/20261102000100_add_recovery_versions_and_revisions.sql",
    );
    expect(existsSync(migrationPath)).toBe(true);

    const sql = readFileSync(migrationPath, "utf-8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.dataset_versions");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.project_history");
    expect(sql).toContain("ALTER TABLE public.dataset_versions ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.project_history ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("p.id = project_id AND p.user_id = auth.uid()");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS revision BIGINT");
    expect(sql).not.toContain("UNIQUE (dataset_id, version_number)");

    const storageMigrationPath = resolve(
      process.cwd(),
      "supabase/migrations/20261112000100_dataset_version_json_snapshots.sql",
    );
    expect(existsSync(storageMigrationPath)).toBe(true);
    const recoveryUpdate = readFileSync(storageMigrationPath, "utf-8");
    expect(recoveryUpdate).toContain("'application/json'");
    expect(recoveryUpdate).toContain("dataset_version_id UUID");
    expect(recoveryUpdate).toContain("saved_analyses_dataset_version_project_fkey");
    expect(recoveryUpdate).toContain(
      "DROP CONSTRAINT IF EXISTS dataset_versions_dataset_id_version_number_key",
    );
  });

  it("grants authenticated users table access while leaving ownership to RLS", () => {
    const migrationPath = resolve(
      process.cwd(),
      "supabase/migrations/20261113000200_grant_authenticated_application_access.sql",
    );
    expect(existsSync(migrationPath)).toBe(true);

    const sql = readFileSync(migrationPath, "utf-8");
    expect(sql).toContain("GRANT USAGE ON SCHEMA public TO authenticated");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE");
    for (const table of [
      "lumetra_projects",
      "datasets",
      "saved_analyses",
      "reports",
      "user_preferences",
    ]) {
      expect(sql).toContain(`public.${table}`);
    }
    expect(sql).toContain("GRANT SELECT, INSERT, DELETE");
    for (const table of ["dataset_versions", "project_history"]) {
      expect(sql).toContain(`public.${table}`);
    }
    expect(sql).toContain("TO authenticated");
    expect(sql).not.toContain("TO anon");
  });

  it("includes version-controlled migration with required tables and RLS policies", () => {
    const migrationPath = resolve(
      process.cwd(),
      "supabase/migrations/20261029101800_create_lumetra_schema_and_rls.sql",
    );
    expect(existsSync(migrationPath)).toBe(true);

    const sql = readFileSync(migrationPath, "utf-8");

    // 1. Required Tables
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.lumetra_projects");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.datasets");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.saved_analyses");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.reports");

    // 2. Foreign Keys & Cascading Deletions
    expect(sql).toContain("REFERENCES auth.users(id) ON DELETE CASCADE");
    expect(sql).toContain("REFERENCES public.lumetra_projects(id) ON DELETE CASCADE");

    // 3. Row Level Security Enabled
    expect(sql).toContain("ALTER TABLE public.lumetra_projects ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("ALTER TABLE public.datasets ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("ALTER TABLE public.saved_analyses ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;");

    // 4. Every table has explicit owner policies for all CRUD operations.
    const policyLabels = ["projects", "datasets", "analyses", "reports"];
    for (const label of policyLabels) {
      for (const action of ["select", "insert", "update", "delete"]) {
        expect(sql).toContain(`CREATE POLICY "Users can ${action} own ${label}"`);
      }
    }
    expect(sql.match(/auth\.uid\(\) = user_id/g)).toHaveLength(20);

    // 5. Child records check ownership via project relationship
    expect(sql).toContain("EXISTS (");
    expect(sql).toContain("SELECT 1 FROM public.lumetra_projects p");
    expect(sql).toContain("p.id = project_id AND p.user_id = auth.uid()");
  });

  it("keeps every CRUD policy owner-scoped and the dataset bucket private", () => {
    const initial = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261029101800_create_lumetra_schema_and_rls.sql",
      ),
      "utf-8",
    );
    const hardening = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261113000100_cloud_content_and_preferences.sql",
      ),
      "utf-8",
    );
    const recovery = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261102000100_add_recovery_versions_and_revisions.sql",
      ),
      "utf-8",
    );

    const cases = [
      { table: "lumetra_projects", label: "projects", sql: initial, child: false },
      { table: "datasets", label: "datasets", sql: hardening, child: true },
      { table: "saved_analyses", label: "analyses", sql: hardening, child: true },
      { table: "reports", label: "reports", sql: hardening, child: true },
    ];
    for (const { table, label, sql, child } of cases) {
      for (const action of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const policy = sql.match(
          new RegExp(
            `CREATE POLICY "Users can ${action.toLowerCase()} own ${label}"\\s+ON public\\.${table}\\s+FOR ${action}([\\s\\S]*?);`,
            "i",
          ),
        )?.[1];
        expect(policy, `${table} ${action} owner policy`).toBeTruthy();
        expect(policy).toContain("auth.uid() = user_id");
        if (child) {
          expect(policy).toContain("SELECT 1 FROM public.lumetra_projects p");
          expect(policy).toContain("p.user_id = auth.uid()");
        }
        if (action === "UPDATE") {
          expect(policy).toContain("USING");
          expect(policy).toContain("WITH CHECK");
        }
      }
    }

    for (const policyName of [
      "Users can select own dataset versions",
      "Users can insert own dataset versions",
      "Users can delete own dataset versions",
      "Users can select own project history",
      "Users can insert own project history",
      "Users can delete own project history",
    ]) {
      const policy = recovery.match(
        new RegExp(`CREATE POLICY "${policyName}"([\\s\\S]*?);`, "i"),
      )?.[1];
      expect(policy, policyName).toContain("auth.uid() = user_id");
      expect(policy).toContain("p.user_id = auth.uid()");
    }

    expect(recovery).toMatch(/'lumetra-dataset-versions',[\s\S]*?false,/);
    expect(hardening).toContain("(storage.foldername(name))[1] = auth.uid()::text");
    expect(hardening).toContain("bucket_id = 'lumetra-dataset-versions'");
  });

  it("keeps AI usage quotas private and reserves usage only for authenticated users", () => {
    const migration = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261125000100_secure_ai_usage_quotas.sql"),
      "utf-8",
    );
    expect(migration).toContain("ALTER TABLE public.ai_usage_limits ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain(
      "REVOKE ALL ON TABLE public.ai_usage_limits FROM PUBLIC, anon, authenticated",
    );
    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain("SET search_path = ''");
    expect(migration).toContain("requesting_user UUID := auth.uid()");
    expect(migration).toContain("minute_requests >= 5");
    expect(migration).toContain("daily_requests >= 40");
    expect(migration).toContain("monthly_requests >= 300");
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.reserve_ai_request() TO authenticated",
    );
    expect(migration).not.toContain("TO anon");
  });

  it("handles UUID generation and deterministic conversion properly", () => {
    const freshUuid = generateUuid();
    expect(isValidUuid(freshUuid)).toBe(true);

    // Existing valid UUID is preserved
    const standardUuid = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
    expect(toValidUuid(standardUuid)).toBe(standardUuid);

    // Legacy project prefix ID is deterministically converted to a valid UUID
    const legacyId = "proj_test_12345";
    const converted = toValidUuid(legacyId);
    expect(isValidUuid(converted)).toBe(true);
    // Deterministic check
    expect(toValidUuid(legacyId)).toBe(converted);
  });

  it("allocates a distinct object path for each dataset content write", () => {
    const userId = generateUuid();
    const projectId = generateUuid();
    const datasetId = generateUuid();

    const first = createDatasetContentPath(userId, projectId, datasetId, 3);
    const second = createDatasetContentPath(userId, projectId, datasetId, 3);

    expect(first).toContain(`${userId}/${projectId}/datasets/${datasetId}/3-`);
    expect(second).toContain(`${userId}/${projectId}/datasets/${datasetId}/3-`);
    expect(first).not.toBe(second);
  });
});

describe("Phase 4B: PostgreSQL Persistence & Project Lifecycle", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("saves, lists, and reopens a project with dataset and saved analyses", async () => {
    const supabaseService = getSupabaseClient();
    const projectId = generateUuid();
    const datasetId = generateUuid();
    const analysisId = generateUuid();

    const mockAnalysis: SavedAnalysis = {
      id: analysisId,
      name: "Latency vs QPS Correlation",
      type: "correlation",
      timestamp: new Date().toISOString(),
      datasetId,
      datasetName: "telemetry.csv",
      datasetSignature: "telemetry.csv:latency|qps:100:10,100",
      variables: ["latency", "qps"],
      configuration: { method: "pearson" },
      sampleSize: 100,
      missingCount: 0,
      missingHandling: "exclude",
      results: { r: 0.85, pValue: 0.001 },
      interpretation: {
        observedResults: ["Strong positive correlation observed."],
        statisticalInference: [],
        assumptions: [],
        recommendations: [],
        limitations: ["Observational telemetry data."],
      },
      methodNotes: ["Missing values excluded."],
    };

    const project: ProjectMeta = {
      id: projectId,
      userId: USER_A_ID,
      name: "Telemetry Investigation",
      description: "Root cause analysis for cluster latency",
      objective: "Verify load correlation",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "analysed",
      dataset: {
        id: datasetId,
        name: "telemetry.csv",
        rows: 100,
        columns: 2,
        source: "upload",
        stored: true,
      },
      cleaningSteps: [
        {
          id: "step_1",
          type: "handle_missing",
          params: {},
          timestamp: new Date().toISOString(),
          description: "Drop empty rows",
          effect: {
            rowsBefore: 105,
            rowsAfter: 100,
            missingBefore: 5,
            missingAfter: 0,
          },
        },
      ],
      savedAnalyses: [mockAnalysis],
    };

    const csvData = "latency,qps\n12.5,450\n15.1,510";

    let projectRow: Record<string, unknown> | null = null;
    let datasetRow: Record<string, unknown> | null = null;
    let analysisRow: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/session") || urlStr.includes("/auth/v1/settings")) {
        return new Response(JSON.stringify({}), { status: 200 });
      }

      const urlObject = new URL(urlStr);
      const table = urlObject.pathname.split("/").at(-1);
      const method = init?.method ?? "GET";
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });

      if (table === "lumetra_projects") {
        if (method === "POST") {
          projectRow = {
            id: projectId,
            user_id: USER_A_ID,
            name: project.name,
            status: project.status,
            objective: project.objective,
            created_at: project.createdAt,
            updated_at: project.updatedAt,
            revision: 1,
          };
          return json([{ revision: 1 }]);
        }
        return json([
          {
            ...projectRow,
            datasets: datasetRow ? [datasetRow] : [],
            saved_analyses: analysisRow ? [analysisRow] : [],
          },
        ]);
      }

      if (table === "datasets") {
        if (method === "POST") {
          datasetRow = {
            id: datasetId,
            project_id: projectId,
            user_id: USER_A_ID,
            name: "telemetry.csv",
            source: "upload",
            row_count: 100,
            column_count: 2,
            cleaning_steps: project.cleaningSteps,
            csv_content: csvData,
            revision: 1,
          };
          return json([{ revision: 1 }]);
        }
        return json(urlObject.searchParams.has("project_id") && datasetRow ? [datasetRow] : []);
      }

      if (table === "saved_analyses") {
        if (method === "POST") {
          analysisRow = {
            id: analysisId,
            project_id: projectId,
            user_id: USER_A_ID,
            name: mockAnalysis.name,
            type: mockAnalysis.type,
            dataset_id: datasetId,
            dataset_name: mockAnalysis.datasetName,
            dataset_signature: mockAnalysis.datasetSignature,
            variables: mockAnalysis.variables,
            configuration: mockAnalysis.configuration,
            sample_size: mockAnalysis.sampleSize,
            missing_count: mockAnalysis.missingCount,
            missing_handling: mockAnalysis.missingHandling,
            results: mockAnalysis.results,
            interpretation: mockAnalysis.interpretation,
            method_notes: mockAnalysis.methodNotes,
            created_at: mockAnalysis.timestamp,
            revision: 1,
          };
          return json([{ revision: 1 }]);
        }
        return json(urlObject.searchParams.has("project_id") && analysisRow ? [analysisRow] : []);
      }

      return json([]);
    });

    // 1. Save project
    const saveRes = await supabaseService.saveProject(project, csvData, USER_A_ID);
    expect(saveRes.ok, saveRes.error).toBe(true);

    // 2. Load project back
    const loaded = await supabaseService.loadProject(projectId);
    expect(loaded).not.toBeNull();
    expect(loaded?.name).toBe("Telemetry Investigation");
    expect(loaded?.dataset_name).toBe("telemetry.csv");
    expect(loaded?.csv_content).toBe(csvData);

    const restoredAnalyses = JSON.parse(loaded?.saved_analyses || "[]");
    expect(restoredAnalyses).toHaveLength(1);
    expect(restoredAnalyses[0].name).toBe("Latency vs QPS Correlation");
    expect(restoredAnalyses[0].results.r).toBe(0.85);
  });

  it("persists and reopens structured markdown reports linked to projects", async () => {
    const supabaseService = getSupabaseClient();
    const projectId = generateUuid();

    const mockReport = {
      projectId,
      userId: USER_A_ID,
      title: "Quarterly Performance Audit",
      objective: "Evaluate latency regression vs SLA",
      markdown: "# Executive Summary\nLatency remained within SLA limits.",
      summary: { totalRecords: 1000, violations: 0 },
    };

    let savedReport: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ session: { user: { id: USER_A_ID } } }), {
          status: 200,
        });
      }
      if (init?.method === "POST" && urlStr.includes("/rest/v1/reports")) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        savedReport = {
          ...body,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          revision: 1,
        };
        return new Response(JSON.stringify([{ revision: 1 }]), { status: 201 });
      }
      if (init?.method === "GET" && urlStr.includes("/rest/v1/reports")) {
        const urlObject = new URL(urlStr);
        const rows = urlObject.searchParams.has("project_id") && savedReport ? [savedReport] : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await supabaseService.saveReport(mockReport);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);

    const reports = await supabaseService.loadReports(projectId);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.title).toBe("Quarterly Performance Audit");
    expect(reports[0]?.content_markdown).toContain("Latency remained within SLA limits.");
  });
});

describe("Phase 4B: Row Level Security (RLS) & Multi-User Isolation", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("enforces tenant isolation so User A cannot read User B's projects", async () => {
    const supabaseService = getSupabaseClient();
    const userB_ProjectId = generateUuid();

    // Mock database response where PostgREST RLS filters by auth.uid()
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const urlStr = String(url);
      // When User A queries User B's project ID, PostgreSQL RLS returns empty array []
      if (urlStr.includes(`id=eq.${encodeURIComponent(userB_ProjectId)}`)) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await supabaseService.loadProject(userB_ProjectId);
    // User A cannot read User B's records
    expect(result).toBeNull();
  });

  it("prevents User A from inserting records with User B's ownership ID", async () => {
    const supabaseService = getSupabaseClient();
    const maliciousProjectId = generateUuid();

    const spoofedProject: ProjectMeta = {
      id: maliciousProjectId,
      userId: USER_B_ID, // Attempting to spoof User B
      name: "Spoofed Record",
      status: "no-data",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
    };

    // In a live RLS environment, inserting with auth.uid() != user_id violates WITH CHECK (auth.uid() = user_id)
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (init?.method === "POST" && urlStr.includes("/rest/v1/lumetra_projects")) {
        // PostgREST returns 403 / 42501 when RLS WITH CHECK policy is violated
        return new Response(
          JSON.stringify({
            code: "42501",
            message: 'new row violates row-level security policy for table "lumetra_projects"',
          }),
          { status: 403, statusText: "Forbidden", headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await supabaseService.saveProject(spoofedProject, null, USER_A_ID);
    expect(res.ok, res.error).toBe(false);
    expect(res.error).toContain("violates row-level security policy");
  });

  it("prevents unauthorized child-record creation through guessed project IDs", async () => {
    const supabaseService = getSupabaseClient();
    const userB_ProjectId = generateUuid();

    // User A tries to insert a dataset pointing to User B's project_id
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (init?.method === "POST" && urlStr.includes("/rest/v1/datasets")) {
        // Child policy check: EXISTS (SELECT 1 FROM lumetra_projects p WHERE p.id = project_id AND p.user_id = auth.uid())
        // Fails because project_id belongs to User B!
        return new Response(
          JSON.stringify({
            code: "42501",
            message: 'new row violates row-level security policy for table "datasets"',
          }),
          { status: 403, statusText: "Forbidden", headers: { "Content-Type": "application/json" } },
        );
      }
      if (init?.method === "POST" && urlStr.includes("/rest/v1/lumetra_projects")) {
        return new Response(JSON.stringify([{ revision: 1 }]), { status: 201 });
      }
      if (urlStr.includes("/rest/v1/datasets") && init?.method === "GET") {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const project: ProjectMeta = {
      id: userB_ProjectId,
      userId: USER_A_ID,
      name: "Attempted Hijack",
      status: "data-loaded",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: {
        id: generateUuid(),
        name: "hijack.csv",
        rows: 5,
        columns: 2,
        source: "upload",
        stored: true,
      },
    };

    const res = await supabaseService.saveProject(project, "a,b\n1,2", USER_A_ID);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("violates row-level security policy");
  });
});

describe("Phase 4B: Local Project Import & Resilience", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("rejects import when user is not authenticated", async () => {
    const supabaseService = getSupabaseClient();
    const localProjects: ProjectMeta[] = [
      {
        id: "proj_local_1",
        name: "Local Offline Work",
        status: "no-data",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        dataset: null,
      },
    ];

    // Mock no active Supabase session
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ session: null }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const result = await supabaseService.importLocalProjects(localProjects, async () => null);
    expect(result.success).toBe(false);
    expect(result.errors[0]).toContain("Authentication required");
    expect(result.imported).toBe(0);
  });

  it("prevents duplicate project imports when migration is retried", async () => {
    const supabaseService = getSupabaseClient();
    const project1Id = generateUuid();

    const localProjects: ProjectMeta[] = [
      {
        id: project1Id,
        name: "Existing Cloud Project",
        status: "no-data",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        dataset: null,
      },
    ];

    // Mock session and existing remote projects list containing "Existing Cloud Project"
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ session: { user: { id: USER_A_ID } } }), {
          status: 200,
        });
      }
      if (
        (!init?.method || init.method === "GET") &&
        urlStr.includes("/rest/v1/lumetra_projects")
      ) {
        return new Response(
          JSON.stringify([
            {
              id: project1Id,
              user_id: USER_A_ID,
              name: "Existing Cloud Project",
              status: "no-data",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              datasets: [],
              saved_analyses: [],
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const result = await supabaseService.importLocalProjects(localProjects, async () => null, {
      userId: USER_A_ID,
    });
    expect(result.success).toBe(true);
    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(1); // Safely skipped, no duplicate written!
  });

  it("handles remote database table absence (PGRST205) with clear guidance", async () => {
    const supabaseService = getSupabaseClient();
    const projectId = generateUuid();

    // Mock PostgREST PGRST205 table absence
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ session: { user: { id: USER_A_ID } } }), {
          status: 200,
        });
      }
      if (init?.method === "POST" && urlStr.includes("/rest/v1/lumetra_projects")) {
        return new Response(
          JSON.stringify({
            code: "PGRST205",
            message: "Could not find the table 'public.lumetra_projects' in the schema cache",
          }),
          { status: 404, statusText: "Not Found", headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const project: ProjectMeta = {
      id: projectId,
      userId: USER_A_ID,
      name: "Pending Migration Project",
      status: "no-data",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
    };

    const res = await supabaseService.saveProject(project, null, USER_A_ID);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("PGRST205");
    expect(res.error).toContain("20261029101800_create_lumetra_schema_and_rls.sql");
  });
});

describe("Phase 4B.1: Persistence Flow Diagnostics & Robustness", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated project save and does not report false success", async () => {
    const supabaseService = getSupabaseClient();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ user: null, session: null }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const project: ProjectMeta = {
      id: generateUuid(),
      name: "Unauthenticated Work",
      status: "no-data",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
    };

    const res = await supabaseService.saveProject(project, null);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Authentication required");
  });

  it("fails when an analysis child-record fails and does not produce a false success", async () => {
    const supabaseService = getSupabaseClient();
    const projectId = generateUuid();
    const analysisId = generateUuid();

    const analysis: SavedAnalysis = {
      id: analysisId,
      name: "Failing Analysis",
      type: "correlation",
      timestamp: new Date().toISOString(),
      datasetId: generateUuid(),
      datasetName: "data.csv",
      datasetSignature: "sig",
      variables: ["x", "y"],
      configuration: {},
      sampleSize: 10,
      missingCount: 0,
      missingHandling: "exclude",
      results: {},
      interpretation: {
        observedResults: ["test"],
        statisticalInference: [],
        assumptions: [],
        limitations: [],
        recommendations: [],
      },
      methodNotes: [],
    };

    const project: ProjectMeta = {
      id: projectId,
      userId: USER_A_ID,
      name: "Project with Failing Analysis",
      status: "analysed",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
      savedAnalyses: [analysis],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ user: { id: USER_A_ID } }), { status: 200 });
      }
      if (init?.method === "POST" && urlStr.includes("/rest/v1/saved_analyses")) {
        return new Response(
          JSON.stringify({
            code: "23503",
            message: 'violates foreign key constraint "saved_analyses_project_id_fkey"',
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (init?.method === "GET" && urlStr.includes("/rest/v1/saved_analyses")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: projectId }]), { status: 200 });
    });

    const res = await supabaseService.saveProject(project, null, USER_A_ID);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("violates foreign key constraint");
  });

  it("fails when remote read-back verification fails to confirm records", async () => {
    const supabaseService = getSupabaseClient();
    const projectId = generateUuid();

    const project: ProjectMeta = {
      id: projectId,
      userId: USER_A_ID,
      name: "Ghost Project",
      status: "no-data",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("/auth/v1/")) {
        return new Response(JSON.stringify({ user: { id: USER_A_ID } }), { status: 200 });
      }
      // Insert succeeds
      if (init?.method === "POST") {
        return new Response(JSON.stringify([{ id: projectId }]), { status: 201 });
      }
      // But read-back query returns empty (as if write was rolled back or deleted)
      if (!init?.method || init.method === "GET") {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await supabaseService.saveProject(project, null, USER_A_ID);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Remote verification read-back failed");
  });

  it("accurately computes cloud sync state diagnostics", () => {
    const mockUser = {
      id: USER_A_ID,
      email: "researcher@lumetra.io",
      name: "Researcher",
      persona: "engineer" as const,
      isCloudSynced: true,
      provider: "supabase" as const,
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };

    // 1. Not configured
    const s1 = computeSyncStatus(false, mockUser, []);
    expect(s1.state).toBe("not_configured");

    // 2. Not authenticated
    const s2 = computeSyncStatus(true, null, []);
    expect(s2.state).toBe("not_authenticated");

    // 3. Ready (authenticated, but projects not yet synced)
    const p1: ProjectMeta = {
      id: generateUuid(),
      userId: USER_A_ID,
      name: "Local Project",
      status: "no-data",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dataset: null,
      isCloudSynced: false,
    };
    const s3 = computeSyncStatus(true, mockUser, [p1]);
    expect(s3.state).toBe("ready");

    // 4. Synced
    const pSynced: ProjectMeta = {
      ...p1,
      isCloudSynced: true,
      cloudSyncedAt: new Date().toISOString(),
    };
    const s4 = computeSyncStatus(true, mockUser, [pSynced]);
    expect(s4.state).toBe("synced");

    // 5. Partially Synced
    const s5 = computeSyncStatus(true, mockUser, [pSynced, p1]);
    expect(s5.state).toBe("partially_synced");

    // 6. Failed
    const pFailed: ProjectMeta = {
      ...p1,
      isCloudSynced: false,
      cloudSyncError: "PostgreSQL constraint error",
    };
    const s6 = computeSyncStatus(true, mockUser, [pFailed]);
    expect(s6.state).toBe("failed");
  });
});
