-- Forward-only migration: persist a server-controlled deletion manifest on account_deletion_jobs
-- so partial database or Storage failures remain safely recoverable without retaining live ownership rows.

ALTER TABLE public.account_deletion_jobs
    ADD COLUMN IF NOT EXISTS deletion_manifest JSONB,
    ADD COLUMN IF NOT EXISTS manifest_captured_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_error_stage TEXT
        CHECK (
            last_error_stage IS NULL
            OR last_error_stage IN ('claim', 'manifest', 'storage', 'records', 'auth', 'job_update')
        ),
    ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ;

ALTER TABLE public.account_deletion_jobs
    DROP CONSTRAINT IF EXISTS account_deletion_jobs_manifest_owner_check;

ALTER TABLE public.account_deletion_jobs
    ADD CONSTRAINT account_deletion_jobs_manifest_owner_check
    CHECK (
        deletion_manifest IS NULL
        OR (
            jsonb_typeof(deletion_manifest) = 'object'
            AND deletion_manifest ->> 'userId' = user_id::text
        )
    );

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
        last_error_stage = NULL,
        last_error_at = NULL,
        updated_at = statement_timestamp()
    WHERE user_id = p_user_id
      AND status <> 'completed'
      AND (lease_expires_at IS NULL OR lease_expires_at < statement_timestamp());

    RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_account_deletion(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_account_deletion(UUID, UUID) TO service_role;
