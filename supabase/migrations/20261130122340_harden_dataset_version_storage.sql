-- Forward-only Storage hardening migration (Phase 4)
-- Ensures private bucket configuration, fixes the unqualified `name` shadowing bug
-- in storage.objects policies (where `name` resolved to `lumetra_projects.name`),
-- enforces strict user/project/dataset/version path validation, and optimizes auth.uid() calls.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'lumetra-dataset-versions',
    'lumetra-dataset-versions',
    false,
    67108864,
    ARRAY['text/csv', 'text/plain', 'application/octet-stream', 'application/json']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 67108864,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

ALTER POLICY "Users can read own dataset version files"
    ON storage.objects
    TO authenticated
    USING (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(objects.name))[1] = (select auth.uid())::text
        AND (
            objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$'
            OR objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/datasets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv$'
        )
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(objects.name))[2])::uuid
              AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can upload own dataset version files"
    ON storage.objects
    TO authenticated
    WITH CHECK (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(objects.name))[1] = (select auth.uid())::text
        AND NOT (select public.account_deletion_in_progress())
        AND (
            objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$'
            OR objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/datasets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv$'
        )
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(objects.name))[2])::uuid
              AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can update own dataset version files"
    ON storage.objects
    TO authenticated
    USING (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(objects.name))[1] = (select auth.uid())::text
        AND (
            objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$'
            OR objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/datasets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv$'
        )
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(objects.name))[2])::uuid
              AND p.user_id = (select auth.uid())
        )
    )
    WITH CHECK (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(objects.name))[1] = (select auth.uid())::text
        AND NOT (select public.account_deletion_in_progress())
        AND (
            objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$'
            OR objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/datasets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv$'
        )
        AND EXISTS (
            SELECT 1 FROM public.lumetra_projects p
            WHERE p.id = ((storage.foldername(objects.name))[2])::uuid
              AND p.user_id = (select auth.uid())
        )
    );

ALTER POLICY "Users can delete own dataset version files"
    ON storage.objects
    TO authenticated
    USING (
        bucket_id = 'lumetra-dataset-versions'
        AND (storage.foldername(objects.name))[1] = (select auth.uid())::text
        AND (
            objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$'
            OR objects.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/datasets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv$'
        )
    );
