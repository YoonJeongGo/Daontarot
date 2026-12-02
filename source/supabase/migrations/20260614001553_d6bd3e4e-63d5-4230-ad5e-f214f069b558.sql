ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS kakao_id TEXT,
  ADD COLUMN IF NOT EXISTS nickname TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_kakao_id_unique
  ON public.profiles(kakao_id)
  WHERE kakao_id IS NOT NULL;