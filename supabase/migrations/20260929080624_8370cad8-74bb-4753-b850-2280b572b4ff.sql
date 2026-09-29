CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE public.scan_tokens (
  id integer PRIMARY KEY DEFAULT 1,
  token text NOT NULL DEFAULT encode(extensions.gen_random_bytes(32), 'hex'),
  CONSTRAINT scan_tokens_single CHECK (id = 1)
);
GRANT ALL ON public.scan_tokens TO service_role;
ALTER TABLE public.scan_tokens ENABLE ROW LEVEL SECURITY;
INSERT INTO public.scan_tokens (id) VALUES (1);