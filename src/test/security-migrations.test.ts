import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const quotaMigration = readFileSync(
  "supabase/migrations/20261125000100_secure_ai_usage_quotas.sql",
  "utf8",
);
const deletionMigration = readFileSync(
  "supabase/migrations/20261125000200_staged_account_deletion.sql",
  "utf8",
);
const manifestMigration = readFileSync(
  "supabase/migrations/20261130000100_account_deletion_manifest.sql",
  "utf8",
);

describe("security migration expectations", () => {
  it("keeps quota rows inaccessible to browser roles and limits reservation to authenticated users", () => {
    expect(quotaMigration).toContain(
      "ALTER TABLE public.ai_usage_limits ENABLE ROW LEVEL SECURITY",
    );
    expect(quotaMigration).toMatch(
      /REVOKE ALL ON TABLE public\.ai_usage_limits FROM PUBLIC, anon, authenticated/i,
    );
    expect(quotaMigration).toMatch(
      /REVOKE ALL ON FUNCTION public\.reserve_ai_request\(\) FROM PUBLIC, anon/i,
    );
    expect(quotaMigration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.reserve_ai_request\(\) TO authenticated/i,
    );
    expect(quotaMigration).toMatch(/requesting_user UUID := auth\.uid\(\)/i);
  });

  it("serializes reservations per user and checks limits before incrementing quota", () => {
    expect(quotaMigration).toMatch(/ON CONFLICT \(user_id\) DO NOTHING/i);
    expect(quotaMigration).toMatch(
      /UPDATE public\.ai_usage_limits[\s\S]*?WHERE user_id = requesting_user/i,
    );
    expect(quotaMigration.indexOf("IF usage_row.minute_requests >= 5")).toBeLessThan(
      quotaMigration.indexOf("minute_requests = minute_requests + 1"),
    );
    expect(quotaMigration).toContain("daily_requests >= 40");
    expect(quotaMigration).toContain("monthly_requests >= 300");
  });

  it("keeps deletion jobs private and makes the worker claim a time-limited lease", () => {
    expect(deletionMigration).toContain(
      "ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY",
    );
    expect(deletionMigration).toMatch(
      /REVOKE ALL ON TABLE public\.account_deletion_jobs FROM PUBLIC, anon, authenticated/i,
    );
    expect(deletionMigration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.claim_account_deletion\(UUID, UUID\) TO service_role/i,
    );
    expect(deletionMigration).toContain(
      "lease_expires_at = statement_timestamp() + interval '10 minutes'",
    );
    expect(deletionMigration).toContain("status <> 'completed'");
    expect(deletionMigration).toContain(
      "CREATE OR REPLACE FUNCTION public.account_deletion_in_progress()",
    );
    expect(deletionMigration).toMatch(
      /CREATE POLICY "Users can insert own projects"[\s\S]*?NOT public\.account_deletion_in_progress\(\)/,
    );
    expect(deletionMigration).toMatch(
      /CREATE POLICY "Users can upload own dataset version files"[\s\S]*?NOT public\.account_deletion_in_progress\(\)/,
    );
    expect(deletionMigration).toMatch(
      /REVOKE ALL ON FUNCTION public\.claim_account_deletion\(UUID, UUID\) FROM PUBLIC, anon, authenticated/i,
    );
    expect(deletionMigration).toMatch(
      /REVOKE ALL ON FUNCTION public\.account_deletion_in_progress\(\) FROM PUBLIC, anon/i,
    );
  });

  it("enforces server-owned deletion manifest constraints and keeps claim privileges restricted to service_role", () => {
    expect(manifestMigration).toContain("ADD COLUMN IF NOT EXISTS deletion_manifest JSONB");
    expect(manifestMigration).toContain("deletion_manifest ->> 'userId' = user_id::text");
    expect(manifestMigration).toMatch(
      /REVOKE ALL ON FUNCTION public\.claim_account_deletion\(UUID, UUID\) FROM PUBLIC, anon, authenticated/i,
    );
    expect(manifestMigration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.claim_account_deletion\(UUID, UUID\) TO service_role/i,
    );
  });
});
