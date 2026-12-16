-- @loopfactory/files: file metadata. The bytes live in the object store.
-- Idempotent: safe to run again. Run it with your own migration tool or `migrate()`.

CREATE TABLE IF NOT EXISTS files (
  id           uuid        PRIMARY KEY,
  tenant       text        NOT NULL CHECK (tenant ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  owner        text        NOT NULL CHECK (owner ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  object_key   text        NOT NULL UNIQUE,
  name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  size         bigint      NOT NULL CHECK (size >= 0),
  content_type text        NOT NULL,
  checksum     text,
  status       text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  upload_id    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  ready_at     timestamptz,
  deleted_at   timestamptz,
  CHECK (status = 'pending' OR (checksum IS NOT NULL AND ready_at IS NOT NULL))
);

-- Listing an owner's or a tenant's files, newest first.
CREATE INDEX IF NOT EXISTS files_tenant_owner_created ON files (tenant, owner, created_at DESC) WHERE deleted_at IS NULL;
-- The quota: bytes per tenant.
CREATE INDEX IF NOT EXISTS files_tenant_size ON files (tenant) INCLUDE (size);
-- The sweeper: stale pending uploads and soft-deleted files.
CREATE INDEX IF NOT EXISTS files_pending_created ON files (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS files_deleted ON files (deleted_at) WHERE deleted_at IS NOT NULL;
