-- @loopfactory/files: file metadata. The bytes live in the object store.
-- Idempotent: safe to run again. Run it with your own migration tool or `migrate()`.

CREATE TABLE IF NOT EXISTS files (
  id           uuid        PRIMARY KEY,
  tenant       text        NOT NULL CHECK (tenant ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  owner        text        NOT NULL CHECK (owner ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  -- Where the verified bytes live, and where the browser uploads to (the same for multipart).
  object_key   text        NOT NULL UNIQUE,
  upload_key   text        NOT NULL UNIQUE,
  name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  size         bigint      NOT NULL CHECK (size >= 0),
  content_type text        NOT NULL,
  checksum     text,
  -- cancelled: a tombstone that counts against the quota until its upload URLs expired.
  status       text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'cancelled')),
  upload_id    text,
  -- The latest expiry of an upload URL signed for upload_key.
  signed_until timestamptz,
  -- The right to copy and verify a pending file: only one complete at a time.
  verify_token text,
  verify_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  ready_at     timestamptz,
  deleted_at   timestamptz,
  CHECK (status <> 'ready' OR (checksum IS NOT NULL AND ready_at IS NOT NULL))
);

-- Listing an owner's or a tenant's files, newest ready first, a page at a time.
CREATE INDEX IF NOT EXISTS files_owner_list ON files (tenant, owner, ready_at DESC, id DESC) WHERE status = 'ready' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS files_tenant_list ON files (tenant, ready_at DESC, id DESC) WHERE status = 'ready' AND deleted_at IS NULL;
-- The quota: bytes per tenant.
CREATE INDEX IF NOT EXISTS files_tenant_size ON files (tenant) INCLUDE (size);
-- The sweeper: stale pending uploads, soft-deleted files, tombstones and leftovers.
CREATE INDEX IF NOT EXISTS files_pending_created ON files (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS files_deleted ON files (deleted_at) WHERE deleted_at IS NOT NULL AND status = 'ready';
CREATE INDEX IF NOT EXISTS files_tombstones ON files (signed_until) WHERE status = 'cancelled';
CREATE INDEX IF NOT EXISTS files_leftovers ON files (signed_until) WHERE status = 'ready' AND signed_until IS NOT NULL;
