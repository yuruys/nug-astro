ALTER TABLE cms_drafts
ADD COLUMN title TEXT NOT NULL DEFAULT '';

ALTER TABLE cms_drafts
ADD COLUMN description TEXT NOT NULL DEFAULT '';

ALTER TABLE cms_drafts
ADD COLUMN category_id TEXT;

ALTER TABLE cms_drafts
ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'
CHECK (json_valid(tags_json));

ALTER TABLE cms_drafts
ADD COLUMN thumbnail_url TEXT;

ALTER TABLE cms_drafts
ADD COLUMN seo_title TEXT;

ALTER TABLE cms_drafts
ADD COLUMN seo_description TEXT;