import assert from "node:assert/strict";
import test from "node:test";
import {
	CmsPublicDataError,
	generateCmsPublicJsonFromDatabase,
} from "./_public-data.ts";

const ARTICLE_ID = "4d18521a-ecb7-4a14-9df5-8d256f4c8649";
const CATEGORY_ID = "5d18521a-ecb7-4a14-9df5-8d256f4c8649";
const TAG_ID = "6d18521a-ecb7-4a14-9df5-8d256f4c8649";

const baseArticle = {
	id: ARTICLE_ID,
	type: "news",
	slug: "release-notes",
	status: "published",
	updated_at: "2026-12-02 11:22:33",
	published_at: "2026-12-01 10:20:30",
	published_revision_number: 3,
	public_updated_at: null,
	public_path: "/news/cms/release-notes/",
	server_id: null,
	wiki_path: null,
	parent_path: null,
	sort_order: 0,
	author_id: "internal-user-id",
	operation_id: "internal-operation-id",
};

const baseDraft = {
	content_json: JSON.stringify([{ type: "paragraph", content: [] }]),
	title: "Release notes",
	description: "A short update",
	category_id: null,
	tags_json: "[]",
	thumbnail_url: null,
	thumbnail_alt: null,
	seo_title: null,
	seo_description: null,
	seo_og_image: null,
	article_date: "2026-12-01",
	source_name: null,
	source_url: null,
	version: 99,
	updated_by: "internal-editor-id",
};

class MockStatement {
	constructor(database, sql) {
		this.database = database;
		this.sql = sql;
		this.bindings = [];
	}

	bind(...bindings) {
		this.bindings = bindings;
		return this;
	}

	first() {
		return this.database.first(this.sql, this.bindings);
	}

	all() {
		return this.database.all(this.sql, this.bindings);
	}
}

class MockDatabase {
	constructor(data) {
		this.data = data;
		this.queries = [];
	}

	prepare(sql) {
		return new MockStatement(this, sql);
	}

	async first(sql, bindings) {
		this.queries.push({ sql, bindings });
		if (sql.includes("FROM cms_articles")) return this.data.article;
		if (sql.includes("FROM cms_drafts")) return this.data.draft;
		if (sql.includes("FROM cms_categories")) {
			return this.data.categories.find((category) => category.id === bindings[0]) ?? null;
		}
		if (sql.includes("FROM servers")) return this.data.server;
		throw new Error(`Unexpected first() query: ${sql}`);
	}

	async all(sql, bindings) {
		this.queries.push({ sql, bindings });
		if (sql.includes("FROM cms_tags")) {
			return {
				success: true,
				results: this.data.tags.filter((tag) => bindings.includes(tag.id)),
			};
		}
		throw new Error(`Unexpected all() query: ${sql}`);
	}
}

function createEnvironment({
	article = {},
	draft = {},
	categories = [],
	tags = [],
	server = null,
} = {}) {
	const cmsDb = new MockDatabase({
		article: article === null ? null : { ...baseArticle, ...article },
		draft: draft === null ? null : { ...baseDraft, ...draft },
		categories,
		tags,
	});
	const db = new MockDatabase({ server });
	return { env: { CMS_DB: cmsDb, DB: db }, cmsDb, db };
}

test("generates Guide JSON from CMS_DB taxonomy and the legacy server row", async () => {
	const { env, cmsDb, db } = createEnvironment({
		article: {
			type: "guide",
			server_id: "23",
			public_path: "/guide/cms/game-server/release-notes/",
			server_slug: "stale-cms-slug",
			server_name: "Untrusted CMS server name",
		},
		draft: {
			category_id: CATEGORY_ID,
			tags_json: JSON.stringify([TAG_ID]),
		},
		categories: [{
			id: CATEGORY_ID,
			version: 4,
			type: "guide",
			slug: "basics",
			name: "Basics",
			color: "#3569C8",
			deleted_at: null,
		}],
		tags: [{ id: TAG_ID, version: 6, slug: "setup", name: "Setup", deleted_at: null }],
		server: { id: 23, slug: "game-server", name: "Game Server", enabled: 0 },
	});

	const result = await generateCmsPublicJsonFromDatabase(env, ARTICLE_ID, "https://yuruport.com");

	assert.equal(result.publicJson.url, "/guide/cms/game-server/release-notes/");
	assert.equal(result.githubPath, "src/content/cms/guide/game-server/release-notes.json");
	assert.deepEqual(result.publicJson.server, { slug: "game-server", name: "Game Server" });
	assert.deepEqual(result.publicJson.category, {
		id: CATEGORY_ID,
		slug: "basics",
		name: "Basics",
		color: "#3569C8",
	});
	assert.deepEqual(result.publicJson.tags, [{ id: TAG_ID, slug: "setup", name: "Setup" }]);
	assert.deepEqual(result.inputVersions, {
		article: {
			status: "published",
			updatedAt: "2026-12-02 11:22:33",
			slug: "release-notes",
			type: "guide",
			publishedAt: "2026-12-01 10:20:30",
			publishedRevisionNumber: 3,
			publicPath: "/guide/cms/game-server/release-notes/",
			serverId: "23",
			wikiPath: null,
			parentPath: null,
			sortOrder: 0,
		},
		draft: {
			version: 99,
			categoryId: CATEGORY_ID,
			tags: [{ id: TAG_ID, version: 6 }],
		},
		category: { id: CATEGORY_ID, version: 4 },
		server: { id: 23, slug: "game-server", name: "Game Server" },
	});
	assert.equal(db.queries.length, 1);
	assert.match(db.queries[0].sql, /FROM servers/);
	assert.doesNotMatch(db.queries[0].sql, /enabled\s*=/i);
	assert.ok([...cmsDb.queries, ...db.queries].every(({ sql }) => /^\s*SELECT/i.test(sql)));

	const serialized = JSON.stringify(result.publicJson);
	for (const internalValue of [
		"internal-user-id",
		"internal-editor-id",
		"internal-operation-id",
		"stale-cms-slug",
		"server_id",
		"version",
	]) {
		assert.equal(serialized.includes(internalValue), false);
	}
});

test("rejects Guide server IDs that do not resolve to an integer server row", async () => {
	const missingServer = createEnvironment({
		article: { type: "guide", server_id: "23" },
		server: null,
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(missingServer.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("server_id=23"),
	);

	const invalidServerId = createEnvironment({
		article: { type: "guide", server_id: "23.5" },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(invalidServerId.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("正の整数"),
	);
});

test("requires a non-empty public_path that matches the generated URL", async () => {
	for (const publicPath of [null, ""]) {
		const missingPath = createEnvironment({ article: { public_path: publicPath } });
		await assert.rejects(
			generateCmsPublicJsonFromDatabase(missingPath.env, ARTICLE_ID),
			(error) => error instanceof CmsPublicDataError && error.message.includes("public_path"),
		);
	}
});

test("generates News JSON without a source and accepts a complete HTTPS source", async () => {
	const withoutSource = createEnvironment();
	const omittedSource = await generateCmsPublicJsonFromDatabase(withoutSource.env, ARTICLE_ID);
	assert.equal(omittedSource.publicJson.type, "news");
	assert.equal("source" in omittedSource.publicJson, false);

	const withSource = createEnvironment({
		draft: { source_name: "Example", source_url: "https://example.com/news" },
	});
	const sourced = await generateCmsPublicJsonFromDatabase(withSource.env, ARTICLE_ID);
	assert.deepEqual(sourced.publicJson.source, {
		name: "Example",
		url: "https://example.com/news",
	});
});

test("rejects incomplete or non-HTTPS News source data", async () => {
	const incomplete = createEnvironment({ draft: { source_name: "Example" } });
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(incomplete.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("両方設定"),
	);

	const insecure = createEnvironment({
		draft: { source_name: "Example", source_url: "http://example.com/news" },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(insecure.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("source.url"),
	);
});

test("generates Wiki JSON from stored path, parent path, and order", async () => {
	const { env } = createEnvironment({
		article: {
			type: "wiki",
			wiki_path: "getting-started/setup",
			parent_path: "getting-started",
			sort_order: 17,
			public_path: "/wiki/cms/getting-started/setup/",
		},
	});
	const result = await generateCmsPublicJsonFromDatabase(env, ARTICLE_ID);

	assert.equal(result.publicJson.url, "/wiki/cms/getting-started/setup/");
	assert.equal(result.githubPath, "src/content/cms/wiki/getting-started/setup.json");
	assert.equal(result.publicJson.path, "getting-started/setup");
	assert.equal(result.publicJson.parentPath, "getting-started");
	assert.equal(result.publicJson.order, 17);
});

test("reports missing articles, trash, missing drafts, and missing taxonomy rows", async () => {
	const notFound = createEnvironment({ article: null });
	await assert.rejects(generateCmsPublicJsonFromDatabase(notFound.env, ARTICLE_ID), /記事が見つかりません/);

	const trash = createEnvironment({ article: { status: "trash" } });
	await assert.rejects(generateCmsPublicJsonFromDatabase(trash.env, ARTICLE_ID), /ゴミ箱/);

	const noDraft = createEnvironment({ draft: null });
	await assert.rejects(generateCmsPublicJsonFromDatabase(noDraft.env, ARTICLE_ID), /下書きが見つかりません/);

	const missingCategory = createEnvironment({
		draft: { category_id: CATEGORY_ID },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(missingCategory.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("カテゴリー"),
	);

	const missingTag = createEnvironment({
		draft: { tags_json: JSON.stringify([TAG_ID]) },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(missingTag.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("タグ"),
	);
});

test("rejects deleted categories and tags distinctly from missing taxonomy rows", async () => {
	const deletedCategory = createEnvironment({
		draft: { category_id: CATEGORY_ID },
		categories: [{
			id: CATEGORY_ID,
			version: 1,
			type: "news",
			slug: "updates",
			name: "Updates",
			color: "#3569C8",
			deleted_at: "2026-12-01 10:00:00",
		}],
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(deletedCategory.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("カテゴリーは削除済み"),
	);

	const deletedTag = createEnvironment({
		draft: { tags_json: JSON.stringify([TAG_ID]) },
		tags: [{
			id: TAG_ID,
			version: 1,
			slug: "old-tag",
			name: "Old tag",
			deleted_at: "2026-12-01 10:00:00",
		}],
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(deletedTag.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("タグは削除済み"),
	);
});

test("rejects invalid Wiki metadata and public_path mismatches", async () => {
	const invalidWiki = createEnvironment({
		article: { type: "wiki", wiki_path: null },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(invalidWiki.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("wiki_path"),
	);

	const pathMismatch = createEnvironment({
		article: { public_path: "/news/cms/old-slug/" },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(pathMismatch.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("public_path"),
	);
});

test("reports missing publication metadata without assigning replacement values", async () => {
	const missingRevision = createEnvironment({
		article: { published_revision_number: null },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(missingRevision.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("published_revision_number"),
	);

	const missingPublishedAt = createEnvironment({
		article: { published_at: null },
	});
	await assert.rejects(
		generateCmsPublicJsonFromDatabase(missingPublishedAt.env, ARTICLE_ID),
		(error) => error instanceof CmsPublicDataError && error.message.includes("published_at"),
	);
});
