# Supabase production setup

## Required server configuration

The server-side account deletion route requires the following deployment secrets:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`)
- `SUPABASE_SERVICE_ROLE_KEY` (or the current `SUPABASE_SECRET_KEY`)

Keep the privileged key in the server/runtime secret manager only. Never prefix it with
`VITE_`, commit it, or place it in browser settings. The browser continues to use only
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.

The AI endpoint also requires its existing `LOVABLE_API_KEY` server secret.

## Applying and checking migrations

The repository migrations must be applied to the intended Supabase project in timestamp
order. In an authorized environment with the Supabase CLI installed:

1. Link the intended project: `supabase link --project-ref <project-ref>`.
2. Check migration state: `supabase migration list --linked`.
3. Review pending migrations, then apply them: `supabase db push`.
4. Run `supabase migration list --linked` again and verify the applied versions.

The AI quota migration is `20261125000100_secure_ai_usage_quotas.sql`. The staged deletion
workflow and its write-blocking RLS changes are in
`20261125000200_staged_account_deletion.sql`. Do not assume either is live until the linked
project's migration list confirms it.

## Account deletion operations

Deletion jobs are recorded in `public.account_deletion_jobs`. The endpoint lists and removes
objects under the verified user's prefix in every Storage bucket, deletes owned database
records, performs a second Storage sweep, then deletes the Auth user. A failed stage leaves
the Auth account in place where possible, records a safe error code, releases its lease, and
can be retried by the signed-in user. Expired claims can be retried after ten minutes.
RLS prevents new browser writes while deletion is in progress.

Operators can inspect incomplete jobs with:

```sql
SELECT user_id, status, attempt_count, last_error_code, updated_at
FROM public.account_deletion_jobs
WHERE status <> 'completed'
ORDER BY updated_at;
```

If a process stops after Auth deletion succeeds but before the final status update, verify
the account's absence through Supabase Auth administration before marking that job complete.
If the Auth user still exists, allow the user to retry or complete the deletion through the
authorized server workflow. Do not delete the job record as a cleanup shortcut.
