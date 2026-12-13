PRAGMA defer_foreign_keys = ON;

CREATE TABLE cms_categories_new (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL CHECK (type IN ('guide', 'news', 'wiki')),
	slug TEXT NOT NULL CHECK (
		length(slug) BETWEEN 1 AND 100
		AND slug NOT GLOB '*[^a-z0-9-]*'
		AND slug NOT LIKE '-%'
		AND slug NOT LIKE '%-'
		AND slug NOT LIKE '%--%'
	),
	name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
	name_key TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
	color TEXT NOT NULL CHECK (
		length(color) = 7
		AND substr(color, 1, 1) = '#'
		AND substr(color, 2) NOT GLOB '*[^0-9A-Fa-f]*'
	),
	parent_id TEXT REFERENCES cms_categories_new(id) ON DELETE RESTRICT,
	sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 1000000),
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	deleted_at TEXT,
	version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
	CHECK (parent_id IS NULL OR parent_id <> id)
);

INSERT INTO cms_categories_new (
	id,
	type,
	slug,
	name,
	name_key,
	description,
	color,
	parent_id,
	sort_order,
	created_at,
	updated_at,
	deleted_at,
	version
)
SELECT
	id,
	type,
	slug,
	name,
	name_key,
	description,
	color,
	parent_id,
	sort_order,
	created_at,
	updated_at,
	deleted_at,
	version
FROM cms_categories;

DROP TABLE cms_categories;
ALTER TABLE cms_categories_new RENAME TO cms_categories;

CREATE UNIQUE INDEX idx_cms_categories_active_slug
	ON cms_categories(type, slug)
	WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX idx_cms_categories_active_name
	ON cms_categories(type, name_key)
	WHERE deleted_at IS NULL;

CREATE INDEX idx_cms_categories_parent
	ON cms_categories(parent_id);

CREATE INDEX idx_cms_categories_type_order
	ON cms_categories(type, sort_order, name);
