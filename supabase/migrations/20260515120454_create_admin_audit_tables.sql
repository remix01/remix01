
CREATE TABLE IF NOT EXISTS admin_log (
  id          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  admin_id    TEXT        NOT NULL,
  akcija      TEXT        NOT NULL,
  tabela      TEXT        NOT NULL,
  zapis_id    TEXT        NOT NULL,
  staro_stanje JSONB,
  novo_stanje  JSONB,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_log_admin_id_idx  ON admin_log(admin_id);
CREATE INDEX IF NOT EXISTS admin_log_zapis_id_idx  ON admin_log(zapis_id);
CREATE INDEX IF NOT EXISTS admin_log_created_at_idx ON admin_log(created_at DESC);

CREATE TABLE IF NOT EXISTS provider_approval_transitions (
  id          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  provider_id UUID        NOT NULL REFERENCES obrtnik_profiles(id) ON DELETE CASCADE,
  from_state  TEXT,
  to_state    TEXT        NOT NULL,
  actor       TEXT        NOT NULL,
  reason      TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pat_provider_id_idx  ON provider_approval_transitions(provider_id);
CREATE INDEX IF NOT EXISTS pat_created_at_idx   ON provider_approval_transitions(created_at DESC);
