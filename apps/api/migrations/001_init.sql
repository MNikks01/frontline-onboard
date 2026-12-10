CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One staffing agency per API key. wa_phone_number_id is the WhatsApp Business number workers write to.
CREATE TABLE agencies (
  api_key_id          bigint PRIMARY KEY REFERENCES api_keys(id),
  name                text NOT NULL,
  wa_phone_number_id  text UNIQUE,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Answers the agent may give. keywords let the rule matcher answer without a model.
CREATE TABLE faqs (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  question    text NOT NULL,
  answer_en   text NOT NULL,
  answer_hi   text NOT NULL,
  keywords    text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX faqs_owner_idx ON faqs (api_key_id, id);

CREATE TABLE shifts (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  site        text NOT NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL CHECK (ends_at > starts_at),
  slots       int NOT NULL CHECK (slots > 0),
  booked      int NOT NULL DEFAULT 0 CHECK (booked >= 0 AND booked <= slots),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shifts_open_idx ON shifts (api_key_id, starts_at);

-- One worker being onboarded. step is where the conversation is; status is where the onboarding is.
-- Aadhaar is kept as the last four digits only. The bank account is kept whole because payroll needs it, and is
-- shown masked everywhere. locked_until is a lease so one worker's messages are handled one at a time, in order.
CREATE TABLE candidates (
  id                 bigserial PRIMARY KEY,
  api_key_id         bigint NOT NULL REFERENCES api_keys(id),
  phone              text NOT NULL,
  language           text CHECK (language IN ('en', 'hi')),
  step               text NOT NULL DEFAULT 'language' CHECK (step IN ('language', 'name', 'aadhaar', 'bank', 'shift', 'done')),
  status             text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'needs_human', 'review', 'approved', 'rejected')),
  name               text,
  aadhaar_last4      text,
  aadhaar_source     text CHECK (aadhaar_source IN ('document', 'typed')),
  document_name      text,
  bank_account       text,
  ifsc               text,
  shift_id           bigint REFERENCES shifts(id),
  -- The shifts last listed to the worker, in order: their reply "2" means the second of these, even if the list changed.
  offered_shifts     bigint[] NOT NULL DEFAULT '{}',
  escalation         text,
  review_note        text,
  locked_until       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, phone)
);
CREATE INDEX candidates_list_idx ON candidates (api_key_id, status, id DESC);
-- The unfiltered worker list: newest first per agency.
CREATE INDEX candidates_owner_idx ON candidates (api_key_id, id DESC);

-- Messages from workers, queued for the agent. Unique on the WhatsApp message id, so redeliveries are dropped.
CREATE TABLE inbound (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  candidate_id  bigint NOT NULL REFERENCES candidates(id),
  wa_message_id text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('text', 'image', 'document', 'other')),
  text          text,
  media_id      text,
  media_type    text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  error         text,
  UNIQUE (api_key_id, wa_message_id)
);
CREATE INDEX inbound_pending_idx ON inbound (candidate_id, id) WHERE processed_at IS NULL;
CREATE INDEX inbound_due_idx ON inbound (run_after) WHERE processed_at IS NULL;

CREATE TABLE documents (
  id            bigserial PRIMARY KEY,
  candidate_id  bigint NOT NULL REFERENCES candidates(id),
  media_type    text NOT NULL,
  data          bytea NOT NULL,
  size_bytes    int NOT NULL,
  extracted     jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_candidate_idx ON documents (candidate_id, id);

-- Everything that happened to a worker's onboarding, for the timeline and the audit trail.
CREATE TABLE events (
  id            bigserial PRIMARY KEY,
  candidate_id  bigint NOT NULL REFERENCES candidates(id),
  kind          text NOT NULL,
  detail        text NOT NULL,
  actor         text NOT NULL,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_candidate_idx ON events (candidate_id, id);

-- Outbound WhatsApp messages, written in the same transaction as the change they report and sent by the worker.
CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  candidate_id  bigint REFERENCES candidates(id),
  to_phone      text NOT NULL,
  body          text NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  provider_id   text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX outbox_due_idx ON outbox (run_after) WHERE status IN ('queued', 'sending');
CREATE INDEX outbox_candidate_idx ON outbox (candidate_id);
