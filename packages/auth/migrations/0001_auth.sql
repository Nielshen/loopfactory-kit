-- @loopfactory/auth: started sign-ins and sessions, in the app's own schema.
-- No row lets its reader in: what the browser holds is stored as SHA-256 only,
-- and no token of the issuer is stored at all.

-- One row per started sign-in, for ten minutes. The callback takes it, once.
CREATE TABLE auth_sign_ins (
  state_digest   text        PRIMARY KEY,
  -- The browser that started: a sign-in ends where it began.
  browser_digest text        NOT NULL,
  nonce_digest   text        NOT NULL,
  -- PKCE. In clear, since it is sent when the code is redeemed. Worth nothing
  -- without the code and the client's key.
  verifier       text        NOT NULL,
  host           text        NOT NULL,
  return_to      text        NOT NULL,
  started_at     timestamptz NOT NULL
);

CREATE INDEX auth_sign_ins_started ON auth_sign_ins (started_at);

CREATE TABLE auth_sessions (
  id_digest    text        PRIMARY KEY,
  user_id      text        NOT NULL,
  name         text        NOT NULL,
  organisation text,
  -- A list of role names, as of the sign-in.
  roles        jsonb       NOT NULL,
  signed_in_at timestamptz NOT NULL,
  seen_at      timestamptz NOT NULL,
  -- SHA-256 of the issuer, the client and whose users came in: with another
  -- configuration the session is worth nothing.
  admission    text        NOT NULL
);

-- Ending every session of one user.
CREATE INDEX auth_sessions_user ON auth_sessions (user_id);
