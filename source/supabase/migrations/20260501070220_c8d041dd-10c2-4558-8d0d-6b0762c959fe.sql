ALTER TABLE public.user_preferences
ADD COLUMN IF NOT EXISTS admin_timezone_notice_default_open boolean NOT NULL DEFAULT false;