-- Tunako Sign. Sign keeps the request, its signers, fields, journal and proof table; no file bytes (Drive).

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per signature request. `doc` is the frozen Drive document (see src/documents.ts), `evidence` the
-- result once sealed. `sender_*` is kept so the mails and the card read well after the sender left.
CREATE TABLE requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id text NOT NULL,
  sender_name text NOT NULL,
  sender_email text,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'in_progress', 'signed', 'refused', 'expired', 'cancelled')),
  level text NOT NULL DEFAULT 'simple' CHECK (level IN ('simple', 'advanced', 'qualified')),
  subject text,
  body text,
  due_at timestamptz,
  reminders jsonb NOT NULL,
  amount jsonb,
  origin_urn text,
  origin_label text,
  doc jsonb NOT NULL,
  evidence jsonb,
  idempotency_key text,
  due_event_urn text,
  close_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  closed_at timestamptz,
  completed_at timestamptz,
  expires_notified boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX requests_idem ON requests (sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX requests_sender ON requests (sender_id, status);
CREATE INDEX requests_origin ON requests (origin_urn) WHERE origin_urn IS NOT NULL;
CREATE INDEX requests_file ON requests ((doc ->> 'fileUrn'));
CREATE INDEX requests_due ON requests (due_at) WHERE status IN ('sent', 'in_progress');

-- A person in a request. An external signer is identified by the link token (only its hash is searched; the
-- encrypted token lets the sender copy the link when Mail is off).
CREATE TABLE signers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  user_id text,
  name text NOT NULL,
  email text,
  phone text,
  source_urn text,
  role text NOT NULL CHECK (role IN ('signer', 'reviewer', 'copy')),
  step integer NOT NULL,
  position integer NOT NULL DEFAULT 0,
  internal boolean NOT NULL DEFAULT false,
  otp_channel text NOT NULL DEFAULT 'email',
  state text NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting', 'notified', 'opened', 'signed', 'reviewed', 'refused', 'unavailable', 'replaced', 'informed')),
  token_hash text UNIQUE,
  token_enc text,
  opened_at timestamptz,
  signed_at timestamptz,
  last_reminder_at timestamptz,
  next_reminder_at timestamptz,
  last_manual_reminder_at timestamptz,
  reminders_sent integer NOT NULL DEFAULT 0,
  replaced_by uuid,
  mark jsonb,
  consent jsonb,
  ip text,
  identity text,
  review jsonb,
  failed_codes integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  codes_sent_at timestamptz[] NOT NULL DEFAULT '{}'
);
CREATE INDEX signers_request ON signers (request_id);
CREATE INDEX signers_user ON signers (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX signers_remind ON signers (next_reminder_at) WHERE next_reminder_at IS NOT NULL;

-- Fields on the pages: positions are fractions of the page (0 to 1, from the top left).
CREATE TABLE fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  signer_id uuid NOT NULL REFERENCES signers (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('signature', 'initials', 'date', 'name', 'text', 'checkbox', 'attachment')),
  page integer NOT NULL CHECK (page >= 1),
  x double precision NOT NULL,
  y double precision NOT NULL,
  width double precision NOT NULL,
  height double precision NOT NULL,
  required boolean NOT NULL DEFAULT true,
  label text,
  value jsonb
);
CREATE INDEX fields_request ON fields (request_id);

-- One-time codes: only a hash is kept, six digits, ten minutes.
CREATE TABLE otp_codes (
  signer_id uuid PRIMARY KEY REFERENCES signers (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  channel text NOT NULL,
  expires_at timestamptz NOT NULL
);

-- The short session an external signer gets after the code (one hour); only the hash of it is kept.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  signer_id uuid NOT NULL REFERENCES signers (id) ON DELETE CASCADE,
  channel text NOT NULL DEFAULT 'email',
  expires_at timestamptz NOT NULL
);

-- Append only: a trigger refuses any UPDATE or DELETE, so the journal that goes in the proof cannot change.
CREATE TABLE journal (
  id bigserial PRIMARY KEY,
  request_id uuid,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  type text NOT NULL,
  actor jsonb NOT NULL,
  ip text,
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX journal_request ON journal (request_id, id);
CREATE INDEX journal_type ON journal (type, id);
CREATE FUNCTION journal_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'the journal is append only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER journal_no_change BEFORE UPDATE OR DELETE ON journal
  FOR EACH ROW EXECUTE FUNCTION journal_append_only();

-- The ID groups that give a Sign role (from `id.team.approles.changed`) and the ceilings the admin sets.
CREATE TABLE role_teams (
  team_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('sender', 'signatory')),
  PRIMARY KEY (team_id, role)
);
CREATE TABLE ceilings (
  user_id text PRIMARY KEY,
  amount numeric,
  currency text
);

-- Copies mailed after the seal ("Copies envoyées").
CREATE TABLE copies (
  id bigserial PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  signer_id uuid REFERENCES signers (id) ON DELETE SET NULL,
  name text NOT NULL,
  role text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  sent_at timestamptz
);

CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'running',
  request_count integer NOT NULL DEFAULT 0,
  file_urn text,
  error text,
  params jsonb NOT NULL DEFAULT '{}',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Directory of the people Sign has met (names for the admin rights table), from ID's events.
CREATE TABLE people (
  user_id text PRIMARY KEY,
  name text NOT NULL,
  email text,
  disabled boolean NOT NULL DEFAULT false
);
