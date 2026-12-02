-- 1. updated_at 자동 갱신 함수
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- 2. profiles 테이블
CREATE TABLE public.profiles (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  avatar_url TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Profiles are viewable by everyone"
  ON public.profiles FOR SELECT USING (true);

CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own profile"
  ON public.profiles FOR DELETE USING (auth.uid() = user_id);

CREATE TRIGGER update_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. 회원가입 시 프로필 자동 생성 트리거
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (user_id, display_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'display_name', split_part(NEW.email, '@', 1))
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. tarotists 테이블 (상담사)
CREATE TABLE public.tarotists (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  specialty TEXT NOT NULL,
  years INTEGER NOT NULL DEFAULT 0,
  rating NUMERIC(2,1) NOT NULL DEFAULT 5.0,
  reviews_count INTEGER NOT NULL DEFAULT 0,
  price_30min INTEGER NOT NULL,
  bio TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

ALTER TABLE public.tarotists ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tarotists are viewable by everyone"
  ON public.tarotists FOR SELECT USING (is_active = true);

CREATE TRIGGER update_tarotists_updated_at
  BEFORE UPDATE ON public.tarotists
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 5. bookings 테이블 (예약)
CREATE TYPE public.booking_status AS ENUM ('confirmed', 'completed', 'cancelled');

CREATE TABLE public.bookings (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tarotist_id UUID NOT NULL REFERENCES public.tarotists(id) ON DELETE RESTRICT,
  booking_date DATE NOT NULL,
  booking_time TIME NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 30,
  price INTEGER NOT NULL,
  memo TEXT,
  status public.booking_status NOT NULL DEFAULT 'confirmed',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX idx_bookings_user ON public.bookings(user_id);
CREATE INDEX idx_bookings_tarotist_date ON public.bookings(tarotist_id, booking_date);

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own bookings"
  ON public.bookings FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can create their own bookings"
  ON public.bookings FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own bookings"
  ON public.bookings FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own bookings"
  ON public.bookings FOR DELETE USING (auth.uid() = user_id);

CREATE TRIGGER update_bookings_updated_at
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 6. tarot_readings 테이블 (AI 타로 기록)
CREATE TABLE public.tarot_readings (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  cards JSONB NOT NULL,
  interpretation TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX idx_readings_user ON public.tarot_readings(user_id, created_at DESC);

ALTER TABLE public.tarot_readings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own readings"
  ON public.tarot_readings FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can create their own readings"
  ON public.tarot_readings FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete their own readings"
  ON public.tarot_readings FOR DELETE USING (auth.uid() = user_id);

-- 7. 시범용 상담사 데이터 삽입
INSERT INTO public.tarotists (slug, name, title, specialty, years, rating, reviews_count, price_30min, bio) VALUES
  ('daon', '다온', '수석 타로마스터', '연애 · 결혼', 15, 4.9, 1240, 30000, '15년 경력의 수석 타로마스터. 연애와 결혼 운세 전문.'),
  ('yuna', '유나', '전문 상담사', '직업 · 진로', 8, 4.8, 820, 25000, '직업과 진로 상담 전문. 따뜻한 공감의 상담을 지향합니다.'),
  ('harin', '하린', '심리 타로 전문가', '관계 · 심리', 10, 4.9, 970, 28000, '심리학 기반의 타로 해석. 깊이 있는 자기 이해를 돕습니다.');