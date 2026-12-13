-- Target: nugbase-db (the existing DB binding), never CMS_DB.
-- Abort unless the legacy editor's ledger tables are empty.
CREATE TABLE IF NOT EXISTS __legacy_article_cleanup_guard (
	can_drop INTEGER NOT NULL CHECK (can_drop = 1)
);

INSERT INTO __legacy_article_cleanup_guard (can_drop)
SELECT CASE
	WHEN (SELECT COUNT(*) FROM articles) = 0
		AND (SELECT COUNT(*) FROM article_id_history) = 0
	THEN 1
	ELSE 0
END;

DROP TABLE __legacy_article_cleanup_guard;
DROP TABLE article_id_history;
DROP TABLE articles;
