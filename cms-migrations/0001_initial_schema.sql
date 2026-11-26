PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cms_articles (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL CHECK (type IN ('guide', 'news', 'wiki')),
	slug TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'trash')),
	author_id TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	published_at TEXT,
	published_commit_sha TEXT,
	UNIQUE (type, slug)
);

CREATE TABLE IF NOT EXISTS cms_drafts (
	article_id TEXT PRIMARY KEY REFERENCES cms_articles(id) ON DELETE CASCADE,
	content_json TEXT NOT NULL CHECK (json_valid(content_json)),
	version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
	updated_by TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cms_revisions (
	id TEXT PRIMARY KEY,
	article_id TEXT NOT NULL REFERENCES cms_articles(id) ON DELETE CASCADE,
	operation_id TEXT NOT NULL,
	revision_number INTEGER NOT NULL CHECK (revision_number > 0),
	content_json TEXT NOT NULL CHECK (json_valid(content_json)),
	commit_sha TEXT NOT NULL,
	published_at TEXT NOT NULL,
	created_by TEXT NOT NULL,
	UNIQUE (article_id, revision_number)
);

CREATE INDEX IF NOT EXISTS idx_cms_revisions_article_published
	ON cms_revisions (article_id, published_at DESC);

CREATE TABLE IF NOT EXISTS cms_trash (
	id TEXT PRIMARY KEY,
	article_id TEXT NOT NULL REFERENCES cms_articles(id) ON DELETE CASCADE,
	deleted_by TEXT NOT NULL,
	deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
	expires_at TEXT NOT NULL,
	previous_status TEXT NOT NULL CHECK (previous_status IN ('draft', 'published'))
);

CREATE INDEX IF NOT EXISTS idx_cms_trash_expires_at ON cms_trash (expires_at);

CREATE TABLE IF NOT EXISTS cms_edit_locks (
	article_id TEXT PRIMARY KEY REFERENCES cms_articles(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL,
	token_hash TEXT NOT NULL,
	heartbeat_at TEXT NOT NULL DEFAULT (datetime('now')),
	expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cms_edit_locks_expires_at ON cms_edit_locks (expires_at);

CREATE TABLE IF NOT EXISTS cms_edit_requests (
	id TEXT PRIMARY KEY,
	article_id TEXT NOT NULL REFERENCES cms_articles(id) ON DELETE CASCADE,
	requester_id TEXT NOT NULL,
	content_json TEXT NOT NULL CHECK (json_valid(content_json)),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
	reviewer_id TEXT,
	review_comment TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_cms_edit_requests_status_created
	ON cms_edit_requests (status, created_at);

CREATE TABLE IF NOT EXISTS cms_operations (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL,
	target_id TEXT NOT NULL,
	actor_id TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('queued', 'validating', 'preparing', 'github_processing', 'awaiting_review', 'merging', 'deploying', 'finalizing', 'succeeded', 'failed', 'canceled', 'needs_attention')),
	idempotency_key TEXT NOT NULL UNIQUE,
	snapshot_json TEXT CHECK (snapshot_json IS NULL OR json_valid(snapshot_json)),
	snapshot_hash TEXT,
	expected_version INTEGER,
	branch_name TEXT,
	commit_sha TEXT,
	pull_request_number INTEGER,
	pull_request_url TEXT,
	deployment_id TEXT,
	deployment_status TEXT,
	attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
	last_error TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_cms_operations_target_created
	ON cms_operations (target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_operations_status_updated
	ON cms_operations (status, updated_at);

CREATE TABLE IF NOT EXISTS cms_schedules (
	id TEXT PRIMARY KEY,
	article_id TEXT NOT NULL REFERENCES cms_articles(id) ON DELETE CASCADE,
	scheduled_at TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'processing', 'succeeded', 'failed', 'canceled')),
	operation_id TEXT REFERENCES cms_operations(id),
	created_by TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cms_schedules_due
	ON cms_schedules (status, scheduled_at);

CREATE TABLE IF NOT EXISTS cms_audit_logs (
	id TEXT PRIMARY KEY,
	actor_id TEXT NOT NULL,
	action TEXT NOT NULL,
	target_type TEXT NOT NULL,
	target_id TEXT,
	details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cms_audit_logs_created ON cms_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_audit_logs_target ON cms_audit_logs (target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cms_notifications (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	type TEXT NOT NULL,
	title TEXT NOT NULL,
	body TEXT NOT NULL,
	target_url TEXT,
	read_at TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cms_notifications_user_created
	ON cms_notifications (user_id, created_at DESC);
