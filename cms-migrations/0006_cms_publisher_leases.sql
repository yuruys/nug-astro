-- Recover CMS publication operations after a publisher Worker stops.
ALTER TABLE cms_operations
ADD COLUMN worker_lease_token TEXT;

ALTER TABLE cms_operations
ADD COLUMN worker_lease_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_cms_operations_worker_lease
ON cms_operations(status, worker_lease_expires_at, updated_at);
