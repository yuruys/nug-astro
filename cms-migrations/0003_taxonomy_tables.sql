CREATE TABLE IF NOT EXISTS cms_categories (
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
    color TEXT NOT NULL CHECK (color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
    parent_id TEXT REFERENCES cms_categories(id) ON DELETE RESTRICT,
    sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 1000000),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT,
    CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_categories_active_slug
    ON cms_categories(type, slug)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_categories_active_name
    ON cms_categories(type, name_key)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cms_categories_parent
    ON cms_categories(parent_id);

CREATE INDEX IF NOT EXISTS idx_cms_categories_type_order
    ON cms_categories(type, sort_order, name);

CREATE TABLE IF NOT EXISTS cms_tags (
    id TEXT PRIMARY KEY,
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
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_tags_active_slug
    ON cms_tags(slug)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_tags_active_name
    ON cms_tags(name_key)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cms_tags_created
    ON cms_tags(created_at DESC);
