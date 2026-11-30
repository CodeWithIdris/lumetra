-- Forward-only security hardening migration (Phase 3)
-- 1. Fix default table privileges for postgres-created tables in public schema
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;

-- 2. Revoke excessive table privileges (including TRUNCATE, REFERENCES, TRIGGER, MAINTAIN)
-- and restore exact minimum required privileges atomically.
REVOKE ALL PRIVILEGES ON TABLE
    public.lumetra_projects,
    public.datasets,
    public.saved_analyses,
    public.reports,
    public.user_preferences,
    public.dataset_versions,
    public.project_history,
    public.ai_usage_limits,
    public.account_deletion_jobs
FROM PUBLIC, anon, authenticated, service_role;

GRANT USAGE ON SCHEMA public TO authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.lumetra_projects,
    public.datasets,
    public.saved_analyses,
    public.reports,
    public.user_preferences
TO authenticated;

GRANT SELECT, INSERT, DELETE ON TABLE
    public.dataset_versions,
    public.project_history
TO authenticated;

-- Service role requires SELECT + DELETE for manifest capture and record cleanup,
-- and SELECT + UPDATE on account_deletion_jobs.
GRANT SELECT, DELETE ON TABLE
    public.lumetra_projects,
    public.datasets,
    public.saved_analyses,
    public.reports,
    public.user_preferences,
    public.dataset_versions,
    public.project_history,
    public.ai_usage_limits
TO service_role;

GRANT SELECT, UPDATE ON TABLE
    public.account_deletion_jobs
TO service_role;

-- 3. Harden function search_path and execution privileges
ALTER FUNCTION public.handle_updated_at() SET search_path = '';
REVOKE ALL ON FUNCTION public.handle_updated_at() FROM PUBLIC, anon, authenticated, service_role;

-- rls_auto_enable() is a SECURITY DEFINER event trigger function owned by postgres
-- with search_path = pg_catalog. Restrict direct EXECUTE from API/public roles.
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated, service_role;

-- Ensure existing SECURITY DEFINER RPC/helper privileges remain locked down
REVOKE ALL ON FUNCTION public.reserve_ai_request() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_ai_request() TO authenticated;

REVOKE ALL ON FUNCTION public.account_deletion_in_progress() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_in_progress() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_account_deletion(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_account_deletion(UUID, UUID) TO service_role;

-- 4. Optimize RLS policies for auth_rls_initplan and scope to authenticated role

-- lumetra_projects
ALTER POLICY "Users can select own projects"
    ON public.lumetra_projects
    TO authenticated
    USING ((select auth.uid()) = user_id);

ALTER POLICY "Users can insert own projects"
    ON public.lumetra_projects
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
    );

ALTER POLICY "Users can update own projects"
    ON public.lumetra_projects
    TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
    );

ALTER POLICY "Users can delete own projects"
    ON public.lumetra_projects
    TO authenticated
    USING ((select auth.uid()) = user_id);

-- datasets
ALTER POLICY "Users can select own datasets"
    ON public.datasets
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can insert own datasets"
    ON public.datasets
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can update own datasets"
    ON public.datasets
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    )
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own datasets"
    ON public.datasets
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

-- saved_analyses
ALTER POLICY "Users can select own analyses"
    ON public.saved_analyses
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can insert own analyses"
    ON public.saved_analyses
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can update own analyses"
    ON public.saved_analyses
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    )
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own analyses"
    ON public.saved_analyses
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

-- reports
ALTER POLICY "Users can select own reports"
    ON public.reports
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can insert own reports"
    ON public.reports
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can update own reports"
    ON public.reports
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    )
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own reports"
    ON public.reports
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

-- user_preferences
ALTER POLICY "Users can select own preferences"
    ON public.user_preferences
    TO authenticated
    USING ((select auth.uid()) = user_id);

ALTER POLICY "Users can insert own preferences"
    ON public.user_preferences
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
    );

ALTER POLICY "Users can update own preferences"
    ON public.user_preferences
    TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
    );

ALTER POLICY "Users can delete own preferences"
    ON public.user_preferences
    TO authenticated
    USING ((select auth.uid()) = user_id);

-- dataset_versions
ALTER POLICY "Users can select own dataset versions"
    ON public.dataset_versions
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can insert own dataset versions"
    ON public.dataset_versions
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own dataset versions"
    ON public.dataset_versions
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

-- project_history
ALTER POLICY "Users can select own project history"
    ON public.project_history
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can insert own project history"
    ON public.project_history
    TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND NOT (select public.account_deletion_in_progress())
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own project history"
    ON public.project_history
    TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = (select auth.uid())
        )
    );

-- 5. Add covering indexes for foreign keys
CREATE INDEX IF NOT EXISTS idx_project_history_user_id
    ON public.project_history(user_id);

CREATE INDEX IF NOT EXISTS idx_saved_analyses_project_dataset_version
    ON public.saved_analyses(project_id, dataset_version_id);
