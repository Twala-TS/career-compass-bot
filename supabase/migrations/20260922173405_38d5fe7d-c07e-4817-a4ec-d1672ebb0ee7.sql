
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
  email text,
  full_name text,
  course text,
  keywords text[] NOT NULL DEFAULT '{}',
  email_alerts boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own profile" ON public.profiles FOR ALL TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

CREATE TABLE public.sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  url text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true,
  last_checked_at timestamptz,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.sources TO authenticated;
GRANT ALL ON public.sources TO service_role;
ALTER TABLE public.sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read sources" ON public.sources FOR SELECT TO authenticated USING (true);

CREATE TABLE public.postings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid REFERENCES public.sources ON DELETE SET NULL,
  source_name text NOT NULL,
  title text NOT NULL,
  url text NOT NULL UNIQUE,
  snippet text,
  category text NOT NULL DEFAULT 'opportunity',
  found_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.postings TO authenticated;
GRANT ALL ON public.postings TO service_role;
ALTER TABLE public.postings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read postings" ON public.postings FOR SELECT TO authenticated USING (true);
CREATE INDEX postings_found_at_idx ON public.postings (found_at DESC);

CREATE TABLE public.matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  posting_id uuid NOT NULL REFERENCES public.postings ON DELETE CASCADE,
  matched_terms text[] NOT NULL DEFAULT '{}',
  seen boolean NOT NULL DEFAULT false,
  emailed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, posting_id)
);
GRANT SELECT, UPDATE ON public.matches TO authenticated;
GRANT ALL ON public.matches TO service_role;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own matches read" ON public.matches FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own matches update" ON public.matches FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.scan_state (
  id integer PRIMARY KEY DEFAULT 1,
  lock_until timestamptz,
  last_run_at timestamptz,
  last_finished_at timestamptz,
  status text NOT NULL DEFAULT 'idle',
  paused_reason text,
  last_error text,
  sources_scanned integer NOT NULL DEFAULT 0,
  postings_found integer NOT NULL DEFAULT 0,
  CONSTRAINT scan_state_single_row CHECK (id = 1)
);
GRANT SELECT ON public.scan_state TO authenticated;
GRANT ALL ON public.scan_state TO service_role;
ALTER TABLE public.scan_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read scan state" ON public.scan_state FOR SELECT TO authenticated USING (true);
INSERT INTO public.scan_state (id) VALUES (1);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (NEW.id, NEW.email, NEW.raw_user_meta_data ->> 'full_name')
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.sources (name, url) VALUES
  ('MICT SETA', 'https://www.mict.org.za/category/vacancies/'),
  ('FoodBev SETA', 'https://foodbev.co.za/careers/'),
  ('Eskom Careers', 'https://www.eskom.co.za/careers/vacancies/'),
  ('Sasol Careers', 'https://www.sasol.com/careers/current-vacancies'),
  ('SITA Careers', 'https://www.sita.co.za/careers'),
  ('Cum Laude Institute', 'https://cumlaudeinstitute.co.za/'),
  ('SA Youth Learnerships', 'https://www.sayouth.mobi/');
