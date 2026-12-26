-- @loopfactory/auth: portable end-user accounts and single-use tokens in the
-- app's own Postgres schema (TECH-05). Zero external identity provider needed:
-- when the app exports its database (`pg_dump`), all end-user accounts and
-- password hashes move cleanly with it.

CREATE TABLE auth_users (
  id             text        PRIMARY KEY,
  email          text        NOT NULL UNIQUE,
  name           text        NOT NULL,
  password_hash  text        NOT NULL,
  roles          jsonb       NOT NULL DEFAULT '["user"]'::jsonb,
  email_verified boolean     NOT NULL DEFAULT false,
  disabled_at    timestamptz,
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL
);

CREATE INDEX auth_users_email ON auth_users (email);

-- Single-use hashed tokens for password reset, magic-link sign-in and email
-- verification. Only the SHA-256 hex digest is stored; raw tokens are never kept.
CREATE TABLE auth_tokens (
  token_digest text        PRIMARY KEY,
  user_id      text        NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  purpose      text        NOT NULL CHECK (purpose IN ('reset', 'magic', 'verify')),
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL
);

CREATE INDEX auth_tokens_expires ON auth_tokens (expires_at);
CREATE INDEX auth_tokens_user ON auth_tokens (user_id);
