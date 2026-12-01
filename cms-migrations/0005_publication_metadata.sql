-- ============================================================
-- yuruport CMS 公開データ・公開処理用メタデータ
-- 既存データを保持したままカラムとインデックスを追加する
-- ============================================================

-- ------------------------------------------------------------
-- cms_articles: 公開URL・コンテンツ種別ごとの公開情報
-- ------------------------------------------------------------

ALTER TABLE cms_articles
ADD COLUMN public_path TEXT;

ALTER TABLE cms_articles
ADD COLUMN server_id TEXT;

ALTER TABLE cms_articles
ADD COLUMN server_slug TEXT;

ALTER TABLE cms_articles
ADD COLUMN server_name TEXT;

ALTER TABLE cms_articles
ADD COLUMN wiki_path TEXT;

ALTER TABLE cms_articles
ADD COLUMN parent_path TEXT;

ALTER TABLE cms_articles
ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0
CHECK (sort_order BETWEEN 0 AND 1000000);

ALTER TABLE cms_articles
ADD COLUMN public_updated_at TEXT;

ALTER TABLE cms_articles
ADD COLUMN published_revision_number INTEGER
CHECK (
    published_revision_number IS NULL
    OR published_revision_number > 0
);

-- 公開URLは設定済みのものだけ重複を禁止する。
-- 既存記事の public_path は NULL のまま保持する。
CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_articles_public_path
ON cms_articles(public_path)
WHERE public_path IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cms_articles_server_id
ON cms_articles(server_id)
WHERE server_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cms_articles_wiki_path
ON cms_articles(wiki_path)
WHERE wiki_path IS NOT NULL;


-- ------------------------------------------------------------
-- cms_drafts: 公開JSON生成に必要な記事情報
-- ------------------------------------------------------------

ALTER TABLE cms_drafts
ADD COLUMN thumbnail_alt TEXT;

ALTER TABLE cms_drafts
ADD COLUMN seo_og_image TEXT;

ALTER TABLE cms_drafts
ADD COLUMN article_date TEXT;

ALTER TABLE cms_drafts
ADD COLUMN source_name TEXT;

ALTER TABLE cms_drafts
ADD COLUMN source_url TEXT;


-- ------------------------------------------------------------
-- cms_revisions: 公開時点のJSONスナップショット
-- ------------------------------------------------------------

ALTER TABLE cms_revisions
ADD COLUMN public_json TEXT
CHECK (
    public_json IS NULL
    OR json_valid(public_json)
);

ALTER TABLE cms_revisions
ADD COLUMN public_path TEXT;

ALTER TABLE cms_revisions
ADD COLUMN snapshot_hash TEXT;

-- 同一記事・同一操作による公開リビジョンの重複を防止する。
CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_revisions_article_operation
ON cms_revisions(article_id, operation_id);


-- ------------------------------------------------------------
-- cms_operations: 公開処理の整合性管理
-- ------------------------------------------------------------

ALTER TABLE cms_operations
ADD COLUMN expected_revision_number INTEGER
CHECK (
    expected_revision_number IS NULL
    OR expected_revision_number > 0
);

ALTER TABLE cms_operations
ADD COLUMN parent_operation_id TEXT
REFERENCES cms_operations(id);

CREATE INDEX IF NOT EXISTS idx_cms_operations_parent
ON cms_operations(parent_operation_id)
WHERE parent_operation_id IS NOT NULL;


-- ------------------------------------------------------------
-- cms_categories / cms_tags: 公開JSONとの同期管理
-- ------------------------------------------------------------

ALTER TABLE cms_categories
ADD COLUMN version INTEGER NOT NULL DEFAULT 1
CHECK (version > 0);

ALTER TABLE cms_tags
ADD COLUMN version INTEGER NOT NULL DEFAULT 1
CHECK (version > 0);