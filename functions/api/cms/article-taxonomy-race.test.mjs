import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { onRequestPut } from "./articles/[id].ts";
import { onRequestPost } from "./articles.ts";
import { onRequestDelete, onRequestPatch } from "./taxonomy.ts";

const ARTICLE_ID = "6d18521a-ecb7-4a14-9df5-8d256f4c8649";
const CATEGORY_ID = "4d18521a-ecb7-4a14-9df5-8d256f4c8649";
const TAG_ID = "5d18521a-ecb7-4a14-9df5-8d256f4c8649";
const USER_ID = "7d18521a-ecb7-4a14-9df5-8d256f4c8649";
const SESSION_ID = "8d18521a-ecb7-4a14-9df5-8d256f4c8649";
const LOCK_TOKEN = "a".repeat(64);

class SqliteStatement {
	constructor(database, sql) {
		this.database = database;
		this.sql = sql;
		this.bindings = [];
	}

	bind(...bindings) {
		this.bindings = bindings;
		return this;
	}

	all() {
		return {
			results: this.database.sqlite
				.prepare(this.sql)
				.all(...this.bindings),
		};
	}

	first() {
		return this.database.sqlite
			.prepare(this.sql)
			.get(...this.bindings) ?? null;
	}
}

class SqliteD1 {
	constructor() {
		this.sqlite = new DatabaseSync(":memory:");
		this.batchBarrier = null;
	}

	prepare(sql) {
		return new SqliteStatement(this, sql);
	}

	async batch(statements) {
		const barrier = this.batchBarrier;
		if (barrier) {
			barrier.remaining--;
			if (barrier.remaining === 0) {
				this.batchBarrier = null;
				barrier.release();
			}
			await barrier.promise;
		}

		this.sqlite.exec("BEGIN");
		try {
			const results = statements.map((statement) => {
				const result = this.sqlite
					.prepare(statement.sql)
					.run(...statement.bindings);
				return { meta: { changes: Number(result.changes) } };
			});
			this.sqlite.exec("COMMIT");
			return results;
		} catch (error) {
			this.sqlite.exec("ROLLBACK");
			throw error;
		}
	}

	close() {
		this.sqlite.close();
	}

	waitForBatches(count) {
		let release;
		const promise = new Promise((resolve) => {
			release = resolve;
		});
		this.batchBarrier = { promise, release, remaining: count };
	}
}

async function hashLockToken(token) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	);
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function createDatabase(kind) {
	const db = new SqliteD1();
	db.sqlite.exec(`
		CREATE TABLE users (
			id TEXT PRIMARY KEY,
			display_name TEXT NOT NULL,
			role TEXT NOT NULL
		);
		CREATE TABLE sessions (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE cms_articles (
			id TEXT PRIMARY KEY,
			type TEXT NOT NULL,
			slug TEXT NOT NULL,
			status TEXT NOT NULL,
			author_id TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			published_at TEXT,
			published_commit_sha TEXT,
			server_id TEXT,
			wiki_path TEXT,
			parent_path TEXT,
			sort_order INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE cms_drafts (
			article_id TEXT PRIMARY KEY,
			content_json TEXT NOT NULL,
			version INTEGER NOT NULL,
			updated_by TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			title TEXT NOT NULL,
			description TEXT NOT NULL,
			category_id TEXT,
			tags_json TEXT NOT NULL,
			thumbnail_url TEXT,
			seo_title TEXT,
			seo_description TEXT,
			article_date TEXT,
			thumbnail_alt TEXT,
			seo_og_image TEXT
		);
		CREATE TABLE cms_edit_locks (
			article_id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			token_hash TEXT NOT NULL,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE cms_categories (
			id TEXT PRIMARY KEY,
			version INTEGER NOT NULL DEFAULT 1,
			type TEXT NOT NULL,
			slug TEXT NOT NULL,
			name TEXT NOT NULL,
			name_key TEXT NOT NULL,
			description TEXT NOT NULL,
			color TEXT NOT NULL,
			parent_id TEXT,
			sort_order INTEGER NOT NULL,
			deleted_at TEXT,
			updated_at TEXT
		);
		CREATE TABLE cms_tags (
			id TEXT PRIMARY KEY,
			version INTEGER NOT NULL DEFAULT 1,
			slug TEXT NOT NULL,
			name TEXT NOT NULL,
			name_key TEXT NOT NULL,
			description TEXT NOT NULL,
			deleted_at TEXT,
			updated_at TEXT
		);
		CREATE TABLE cms_audit_logs (
			id TEXT PRIMARY KEY,
			actor_id TEXT NOT NULL,
			action TEXT NOT NULL,
			target_type TEXT NOT NULL,
			target_id TEXT NOT NULL,
			details_json TEXT NOT NULL
		);
		INSERT INTO users VALUES ('${USER_ID}', 'Admin', 'admin');
		INSERT INTO sessions VALUES ('${SESSION_ID}', '${USER_ID}', '2999-01-01 00:00:00');
		INSERT INTO cms_articles (
			id, type, slug, status, author_id, created_at, updated_at,
			published_at, published_commit_sha
		) VALUES (
			'${ARTICLE_ID}', 'wiki', 'setup', 'draft', '${USER_ID}',
			'2026-01-01', '2026-01-01', NULL, NULL
		);
		INSERT INTO cms_drafts (
			article_id, content_json, version, updated_by, created_at, updated_at,
			title, description, category_id, tags_json, thumbnail_url,
			seo_title, seo_description
		) VALUES (
			'${ARTICLE_ID}', '[{"type":"paragraph"}]', 1, '${USER_ID}',
			'2026-01-01', '2026-01-01', 'Setup', 'Description',
			NULL, '[]', NULL, NULL, NULL
		);
	`);

	db.sqlite.prepare(`
		INSERT INTO cms_edit_locks (article_id, user_id, token_hash, expires_at)
		VALUES (?, ?, ?, '2999-01-01 00:00:00')
	`).run(ARTICLE_ID, USER_ID, await hashLockToken(LOCK_TOKEN));

	if (kind === "category") {
		db.sqlite.prepare(`
			INSERT INTO cms_categories (
				id, version, type, slug, name, name_key, description,
				color, parent_id, sort_order
			)
			VALUES (?, 1, 'wiki', 'basics', 'Basics', 'basics', '', '#3569C8', NULL, 0)
		`).run(CATEGORY_ID);
	} else {
		db.sqlite.prepare(`
			INSERT INTO cms_tags (id, version, slug, name, name_key, description)
			VALUES (?, 1, 'setup', 'Setup', 'setup', '')
		`).run(TAG_ID);
	}

	return db;
}

function requestContext(db, method, body, articleRequest = false) {
	return {
		request: new Request("https://example.test/api/cms/taxonomy", {
			method,
			headers: {
				Cookie: `nug_session=${SESSION_ID}`,
				Origin: "https://example.test",
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		}),
		env: { DB: db, CMS_DB: db },
		...(articleRequest ? { params: { id: ARTICLE_ID } } : {}),
	};
}

async function responseStatus(route, context) {
	return (await route(context)).status;
}

for (const kind of ["category", "tag"]) {
	test(`article save rejects an existing deleted ${kind}`, async () => {
		const db = await createDatabase(kind);
		try {
			if (kind === "category") {
				db.sqlite.prepare(`
					UPDATE cms_categories SET deleted_at = '2026-12-01'
					WHERE id = ?
				`).run(CATEGORY_ID);
				db.sqlite.prepare(`
					UPDATE cms_drafts SET category_id = ? WHERE article_id = ?
				`).run(CATEGORY_ID, ARTICLE_ID);
			} else {
				db.sqlite.prepare(`
					UPDATE cms_tags SET deleted_at = '2026-12-01'
					WHERE id = ?
				`).run(TAG_ID);
				db.sqlite.prepare(`
					UPDATE cms_drafts SET tags_json = ? WHERE article_id = ?
				`).run(JSON.stringify([TAG_ID]), ARTICLE_ID);
			}

			const status = await responseStatus(
				onRequestPut,
				requestContext(db, "PUT", {
					version: 1,
					lock_token: LOCK_TOKEN,
					content_json: [{ type: "paragraph" }],
				}, true),
			);
			assert.equal(status, 400);
			assert.equal(
				db.sqlite.prepare("SELECT version FROM cms_drafts WHERE article_id = ?").get(ARTICLE_ID).version,
				1,
			);
		} finally {
			db.close();
		}
	});

	test(`${kind} deletion and article save cannot both win the race`, async () => {
		const db = await createDatabase(kind);
		try {
			const taxonomyId = kind === "category" ? CATEGORY_ID : TAG_ID;
			const deleteContext = requestContext(db, "DELETE", {
				kind,
				id: taxonomyId,
				version: 1,
			});
			const articleBody = {
				version: 1,
				lock_token: LOCK_TOKEN,
				content_json: [{ type: "paragraph" }],
				category_id: kind === "category" ? CATEGORY_ID : null,
				tags: kind === "tag" ? [TAG_ID] : [],
			};
			const saveContext = requestContext(
				db,
				"PUT",
				articleBody,
				true,
			);

			db.waitForBatches(2);
			const [deleteStatus, saveStatus] = await Promise.all([
				responseStatus(onRequestDelete, deleteContext),
				responseStatus(onRequestPut, saveContext),
			]);
			const deleted = kind === "category"
				? db.sqlite.prepare("SELECT deleted_at FROM cms_categories WHERE id = ?").get(CATEGORY_ID).deleted_at
				: db.sqlite.prepare("SELECT deleted_at FROM cms_tags WHERE id = ?").get(TAG_ID).deleted_at;
			const draft = db.sqlite.prepare(`
				SELECT category_id, tags_json FROM cms_drafts WHERE article_id = ?
			`).get(ARTICLE_ID);

			assert.ok(
				(deleteStatus === 200 && saveStatus === 409) ||
				(deleteStatus === 409 && saveStatus === 200),
			);
			if (kind === "category") {
				assert.ok(deleted ? draft.category_id === null : draft.category_id === CATEGORY_ID);
			} else {
				assert.ok(
					deleted
						? JSON.parse(draft.tags_json).length === 0
						: JSON.parse(draft.tags_json).includes(TAG_ID),
				);
			}
		} finally {
			db.close();
		}
	});

	test(`${kind} deletion and CMS article creation cannot both win the race`, async () => {
		const db = await createDatabase(kind);
		try {
			const taxonomyId = kind === "category" ? CATEGORY_ID : TAG_ID;
			const deleteContext = requestContext(db, "DELETE", {
				kind,
				id: taxonomyId,
				version: 1,
			});
			const createContext = requestContext(db, "POST", {
				type: "wiki",
				slug: `new-${kind}`,
				title: "New article",
				description: "Description",
				category_id: kind === "category" ? CATEGORY_ID : null,
				tags: kind === "tag" ? [TAG_ID] : [],
				content_json: [{ type: "paragraph" }],
			});

			db.waitForBatches(2);
			const [deleteStatus, createStatus] = await Promise.all([
				responseStatus(onRequestDelete, deleteContext),
				responseStatus(onRequestPost, createContext),
			]);
			const deleted = kind === "category"
				? db.sqlite.prepare("SELECT deleted_at FROM cms_categories WHERE id = ?").get(CATEGORY_ID).deleted_at
				: db.sqlite.prepare("SELECT deleted_at FROM cms_tags WHERE id = ?").get(TAG_ID).deleted_at;
			const createdArticle = db.sqlite.prepare(`
				SELECT draft.category_id, draft.tags_json
				FROM cms_articles AS article
				INNER JOIN cms_drafts AS draft ON draft.article_id = article.id
				WHERE article.slug = ?
			`).get(`new-${kind}`);

			assert.ok(
				(deleteStatus === 200 && createStatus === 409) ||
				(deleteStatus === 409 && createStatus === 201),
			);
			if (kind === "category") {
				assert.ok(deleted ? !createdArticle : createdArticle?.category_id === CATEGORY_ID);
			} else {
				assert.ok(
					deleted
						? !createdArticle
						: JSON.parse(createdArticle?.tags_json ?? "[]").includes(TAG_ID),
				);
			}
		} finally {
			db.close();
		}
	});
}

test("audit insert failure rolls back the taxonomy delete and its version", async () => {
	const db = await createDatabase("category");
	try {
		db.sqlite.exec(`
			CREATE TRIGGER reject_taxonomy_audit
			BEFORE INSERT ON cms_audit_logs
			WHEN NEW.action = 'category.archived'
			BEGIN
				SELECT RAISE(ABORT, 'audit insert rejected');
			END;
		`);
		const originalConsoleError = console.error;
		console.error = () => {};
		let status;
		try {
			status = await responseStatus(
				onRequestDelete,
				requestContext(db, "DELETE", {
					kind: "category",
					id: CATEGORY_ID,
					version: 1,
				}),
			);
		} finally {
			console.error = originalConsoleError;
		}

		const categoryRow = db.sqlite.prepare(`
			SELECT deleted_at, version FROM cms_categories WHERE id = ?
		`).get(CATEGORY_ID);
		assert.equal(status, 500);
		assert.equal(categoryRow.deleted_at, null);
		assert.equal(categoryRow.version, 1);
		assert.equal(
			db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count,
			0,
		);
	} finally {
		db.close();
	}
});

test("audit insert failure rolls back the taxonomy update and its version", async () => {
	const db = await createDatabase("category");
	try {
		db.sqlite.exec(`
			CREATE TRIGGER reject_taxonomy_update_audit
			BEFORE INSERT ON cms_audit_logs
			WHEN NEW.action = 'category.updated'
			BEGIN
				SELECT RAISE(ABORT, 'audit insert rejected');
			END;
		`);
		const originalConsoleError = console.error;
		console.error = () => {};
		let status;
		try {
			status = await responseStatus(
				onRequestPatch,
				requestContext(db, "PATCH", {
					kind: "category",
					id: CATEGORY_ID,
					version: 1,
					slug: "foundations",
					name: "Foundations",
					description: "",
					color: "#123456",
					parentId: null,
					sortOrder: 1,
				}),
			);
		} finally {
			console.error = originalConsoleError;
		}

		const categoryRow = db.sqlite.prepare(`
			SELECT slug, version FROM cms_categories WHERE id = ?
		`).get(CATEGORY_ID);
		assert.equal(status, 500);
		assert.equal(categoryRow.slug, "basics");
		assert.equal(categoryRow.version, 1);
		assert.equal(
			db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count,
			0,
		);
	} finally {
		db.close();
	}
});

test("audit insert failure rolls back the article draft update", async () => {
	const db = await createDatabase("category");
	try {
		db.sqlite.exec(`
			CREATE TRIGGER reject_article_audit
			BEFORE INSERT ON cms_audit_logs
			WHEN NEW.action = 'article.draft_saved'
			BEGIN
				SELECT RAISE(ABORT, 'audit insert rejected');
			END;
		`);
		const status = await responseStatus(
			onRequestPut,
			requestContext(db, "PUT", {
				version: 1,
				lock_token: LOCK_TOKEN,
				content_json: [{ type: "paragraph", content: [{ type: "text", text: "Updated" }] }],
				title: "Updated",
				category_id: null,
				tags: [],
			}, true),
		);

		const draft = db.sqlite.prepare(`
			SELECT content_json, version FROM cms_drafts WHERE article_id = ?
		`).get(ARTICLE_ID);
		assert.equal(status, 500);
		assert.equal(draft.version, 1);
		assert.equal(draft.content_json, '[{"type":"paragraph"}]');
		assert.equal(
			db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count,
			0,
		);
	} finally {
		db.close();
	}
});
