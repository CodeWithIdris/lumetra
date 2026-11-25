CREATE TABLE public.ai_usage_limits (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    minute_window TIMESTAMPTZ NOT NULL,
    minute_requests INTEGER NOT NULL DEFAULT 0 CHECK (minute_requests >= 0),
    day_window DATE NOT NULL,
    daily_requests INTEGER NOT NULL DEFAULT 0 CHECK (daily_requests >= 0),
    month_window DATE NOT NULL,
    monthly_requests INTEGER NOT NULL DEFAULT 0 CHECK (monthly_requests >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.ai_usage_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_usage_limits FROM PUBLIC, anon, authenticated;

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

REVOKE ALL ON FUNCTION public.reserve_ai_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_ai_request() TO authenticated;
