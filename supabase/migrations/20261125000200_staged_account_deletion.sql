CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
    user_id UUID PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested', 'storage_cleaned', 'records_cleaned', 'auth_deletion_started', 'completed')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    last_error_code TEXT,
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_deletion_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.account_deletion_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.account_deletion_in_progress()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.account_deletion_jobs
        WHERE user_id = auth.uid()
          AND status <> 'completed'
    );
$function$;

REVOKE ALL ON FUNCTION public.account_deletion_in_progress() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_in_progress() TO authenticated, service_role;

DROP POLICY IF EXISTS "Users can insert own projects" ON public.lumetra_projects;
CREATE POLICY "Users can insert own projects"
    ON public.lumetra_projects FOR INSERT
    WITH CHECK (auth.uid() = user_id AND NOT public.account_deletion_in_progress());
DROP POLICY IF EXISTS "Users can update own projects" ON public.lumetra_projects;
CREATE POLICY "Users can update own projects"
    ON public.lumetra_projects FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id AND NOT public.account_deletion_in_progress());

DROP POLICY IF EXISTS "Users can insert own datasets" ON public.datasets;
CREATE POLICY "Users can insert own datasets"
    ON public.datasets FOR INSERT
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );
DROP POLICY IF EXISTS "Users can update own datasets" ON public.datasets;
CREATE POLICY "Users can update own datasets"
    ON public.datasets FOR UPDATE
    USING (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    )
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can insert own analyses" ON public.saved_analyses;
CREATE POLICY "Users can insert own analyses"
    ON public.saved_analyses FOR INSERT
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );
DROP POLICY IF EXISTS "Users can update own analyses" ON public.saved_analyses;
CREATE POLICY "Users can update own analyses"
    ON public.saved_analyses FOR UPDATE
    USING (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    )
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can insert own reports" ON public.reports;
CREATE POLICY "Users can insert own reports"
    ON public.reports FOR INSERT
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );
DROP POLICY IF EXISTS "Users can update own reports" ON public.reports;
CREATE POLICY "Users can update own reports"
    ON public.reports FOR UPDATE
    USING (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    )
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can insert own dataset versions" ON public.dataset_versions;
CREATE POLICY "Users can insert own dataset versions"
    ON public.dataset_versions FOR INSERT
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can insert own project history" ON public.project_history;
CREATE POLICY "Users can insert own project history"
    ON public.project_history FOR INSERT
    WITH CHECK (
        auth.uid() = user_id
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = project_id AND p.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can insert own preferences" ON public.user_preferences;
CREATE POLICY "Users can insert own preferences"
    ON public.user_preferences FOR INSERT
    WITH CHECK (auth.uid() = user_id AND NOT public.account_deletion_in_progress());
DROP POLICY IF EXISTS "Users can update own preferences" ON public.user_preferences;
CREATE POLICY "Users can update own preferences"
    ON public.user_preferences FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id AND NOT public.account_deletion_in_progress());

DROP POLICY IF EXISTS "Users can upload own dataset version files" ON storage.objects;
CREATE POLICY "Users can upload own dataset version files"
    ON storage.objects FOR INSERT
    WITH CHECK (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(name))[2])::uuid
              AND p.user_id = auth.uid()
        )
    );
DROP POLICY IF EXISTS "Users can update own dataset version files" ON storage.objects;
CREATE POLICY "Users can update own dataset version files"
    ON storage.objects FOR UPDATE
    USING (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(name))[2])::uuid
              AND p.user_id = auth.uid()
        )
    )
    WITH CHECK (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND NOT public.account_deletion_in_progress()
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(name))[2])::uuid
              AND p.user_id = auth.uid()
        )
    );

CREATE OR REPLACE FUNCTION public.reserve_ai_request()
RETURNS TABLE (allowed BOOLEAN, reason TEXT, reset_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    requesting_user UUID := auth.uid();
    request_time TIMESTAMPTZ := statement_timestamp();
    current_minute TIMESTAMPTZ := date_trunc('minute', statement_timestamp());
    current_day DATE := (statement_timestamp() AT TIME ZONE 'UTC')::date;
    current_month DATE := date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC')::date;
    usage_row public.ai_usage_limits%ROWTYPE;
BEGIN
    IF requesting_user IS NULL THEN
        RAISE insufficient_privilege USING MESSAGE = 'Authentication required';
    END IF;
    IF public.account_deletion_in_progress() THEN
        RAISE insufficient_privilege USING MESSAGE = 'Account deletion is in progress';
    END IF;

    INSERT INTO public.ai_usage_limits (
        user_id, minute_window, day_window, month_window
    )
    VALUES (requesting_user, current_minute, current_day, current_month)
    ON CONFLICT (user_id) DO NOTHING;

    UPDATE public.ai_usage_limits
    SET
        minute_requests = CASE WHEN minute_window <> current_minute THEN 0 ELSE minute_requests END,
        minute_window = current_minute,
        daily_requests = CASE WHEN day_window <> current_day THEN 0 ELSE daily_requests END,
        day_window = current_day,
        monthly_requests = CASE WHEN month_window <> current_month THEN 0 ELSE monthly_requests END,
        month_window = current_month,
        updated_at = request_time
    WHERE user_id = requesting_user
    RETURNING * INTO usage_row;

    IF usage_row.minute_requests >= 5 THEN
        RETURN QUERY SELECT FALSE, 'minute_limit'::text, current_minute + interval '1 minute';
        RETURN;
    END IF;
    IF usage_row.daily_requests >= 40 THEN
        RETURN QUERY SELECT FALSE, 'daily_limit'::text,
            ((current_day + 1)::timestamp AT TIME ZONE 'UTC');
        RETURN;
    END IF;
    IF usage_row.monthly_requests >= 300 THEN
        RETURN QUERY SELECT FALSE, 'monthly_limit'::text,
            (((current_month + interval '1 month')::date)::timestamp AT TIME ZONE 'UTC');
        RETURN;
    END IF;

    UPDATE public.ai_usage_limits
    SET
        minute_requests = minute_requests + 1,
        daily_requests = daily_requests + 1,
        monthly_requests = monthly_requests + 1,
        updated_at = request_time
    WHERE user_id = requesting_user;

    RETURN QUERY SELECT TRUE, NULL::text, NULL::timestamptz;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_account_deletion(
    p_user_id UUID,
    p_lease_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_user_id IS NULL OR p_lease_token IS NULL THEN
        RAISE invalid_parameter_value USING MESSAGE = 'Deletion claim parameters are required';
    END IF;

    INSERT INTO public.account_deletion_jobs (user_id)
    VALUES (p_user_id)
    ON CONFLICT (user_id) DO NOTHING;

    UPDATE public.account_deletion_jobs
    SET
        lease_token = p_lease_token,
        lease_expires_at = statement_timestamp() + interval '10 minutes',
        attempt_count = attempt_count + 1,
        last_error_code = NULL,
        updated_at = statement_timestamp()
    WHERE user_id = p_user_id
      AND status <> 'completed'
      AND (lease_expires_at IS NULL OR lease_expires_at < statement_timestamp());

    RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_account_deletion(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_account_deletion(UUID, UUID) TO service_role;
