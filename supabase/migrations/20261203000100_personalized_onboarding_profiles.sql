-- Extend the existing per-user preferences record for onboarding and recommendations.
-- Existing persona values and preference rows are retained; the current RLS policies
-- continue to constrain every row to auth.uid() = user_id.
ALTER TABLE public.user_preferences
    ADD COLUMN IF NOT EXISTS primary_role TEXT,
    ADD COLUMN IF NOT EXISTS additional_roles TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS other_role_description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS experience_level TEXT,
    ADD COLUMN IF NOT EXISTS analytical_objectives TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS other_objective_description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS preferred_tools TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS other_tool_description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS field_of_study TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS additional_interests TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS analytical_challenges TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.user_preferences
    ADD CONSTRAINT user_preferences_primary_role_check
        CHECK (primary_role IS NULL OR primary_role IN (
            'Undergraduate student', 'Postgraduate student', 'PhD researcher',
            'Academic / university lecturer', 'Independent researcher', 'Data analyst',
            'Data scientist', 'Business professional',
            'Government / public sector professional',
            'NGO / monitoring and evaluation professional', 'Other'
        )),
    ADD CONSTRAINT user_preferences_experience_level_check
        CHECK (experience_level IS NULL OR experience_level IN ('Beginner', 'Intermediate', 'Advanced', 'Expert'));
