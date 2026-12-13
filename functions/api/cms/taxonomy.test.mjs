import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { onRequestDelete, onRequestPatch, onRequestPost } from "./taxonomy.ts";
import { parseTags } from "./_articles.ts";

const CATEGORY_ID = "4d18521a-ecb7-4a14-9df5-8d256f4c8649";
const TAG_ID = "5d18521a-ecb7-4a14-9df5-8d256f4c8649";

const category = {
	id: CATEGORY_ID,
	version: 3,
	type: "wiki",
	slug: "basics",
	name: "Basics",
	description: "Getting started",
	color: "#3569C8",
	parent_id: null,
	sort_order: 0,
	deleted_at: null,
};

const tag = {
	id: TAG_ID,
	version: 3,
	slug: "setup",
	name: "Setup",
	description: "Setup guide",
	deleted_at: null,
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

	all() {
		return this.database.all(this.sql);
	}

	first() {
		return this.database.first(this.sql, this.bindings);
	}
}

class MockDatabase {
	constructor({ categories = [category], tags = [tag], auth = false } = {}) {
		this.categories = structuredClone(categories);
		this.tags = structuredClone(tags);
		this.auth = auth;
		this.batchCalls = 0;
		this.auditCount = 0;
		this.failNextUpdate = false;
		this.raceBeforeNextBatch = false;
		this.raceDuringNoOpCheck = false;
		this.noOpVersionChecks = 0;
		this.noOpChecks = [];
		this.batches = [];
	}

	prepare(sql) {
		return new MockStatement(this, sql);
	}

	async first(sql, bindings = []) {
		if (this.auth && sql.includes("FROM sessions")) {
			return { id: "admin-id", display_name: "Admin", role: "admin" };
		}
		if (
			sql.includes("FROM cms_categories") ||
			sql.includes("FROM cms_tags")
		) {
			this.noOpVersionChecks++;
			this.noOpChecks.push({ sql, bindings });
			const rows = sql.includes("FROM cms_categories")
				? this.categories
				: this.tags;
			const row = rows.find((entry) => entry.id === bindings[0]);
			if (this.raceDuringNoOpCheck) {
				this.raceDuringNoOpCheck = false;
				if (row) row.version++;
			}
			return row &&
				row.version === bindings[1] &&
				!row.deleted_at
				? { id: row.id }
				: null;
		}
		throw new Error(`Unexpected first() query: ${sql}`);
	}

	async all(sql) {
		if (sql.includes("FROM cms_categories")) {
			return { results: structuredClone(this.categories) };
		}
		if (sql.includes("FROM cms_tags")) {
			return { results: structuredClone(this.tags) };
		}
		if (sql.includes("FROM cms_articles")) {
			return { results: [] };
		}
		throw new Error(`Unexpected all() query: ${sql}`);
	}

	async batch(statements) {
		this.batchCalls++;
		this.batches.push(statements.map(({ sql, bindings }) => ({ sql, bindings })));

		if (this.raceBeforeNextBatch) {
			this.raceBeforeNextBatch = false;
			const rows = statements[0].sql.includes("UPDATE cms_categories")
				? this.categories
				: this.tags;
			rows[0].version++;
		}

		let changes = 0;
		const update = statements[0];
		const sql = update.sql;
		const isCategory = sql.includes("UPDATE cms_categories");
		const rows = isCategory ? this.categories : this.tags;
		const isDelete = sql.includes("deleted_at = datetime");
		const idIndex = isDelete ? 0 : (isCategory ? 7 : 4);
		const versionIndex = isDelete ? 1 : (isCategory ? 8 : 5);
		const row = rows.find((entry) => entry.id === update.bindings[idIndex]);
		const hasVersionGuard = /AND\s+version\s*=\s*\?/i.test(sql);

		if (
			row &&
			!row.deleted_at &&
			hasVersionGuard &&
			row.version === update.bindings[versionIndex] &&
			!this.failNextUpdate
		) {
			changes = 1;
			row.version++;
			if (isDelete) {
				row.deleted_at = "2026-12-06 00:00:00";
			} else if (isCategory) {
				[
					row.slug,
					row.name,
					,
					row.description,
					row.color,
					row.parent_id,
					row.sort_order,
				] = update.bindings;
			} else {
				[row.slug, row.name, , row.description] = update.bindings;
			}
		}
		this.failNextUpdate = false;

		if (changes === 1) this.auditCount++;
		return [
			{ meta: { changes } },
			{ meta: { changes: changes === 1 ? 1 : 0 } },
		];
	}
}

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
		return this.database.first(this.sql, this.bindings);
	}
}

class SqliteDatabase {
	constructor() {
		this.sqlite = new DatabaseSync(":memory:");
		this.beforeNoOpCheck = null;
		this.beforeNextBatch = null;
		this.batches = [];
		this.noOpChecks = [];
	}

	prepare(sql) {
		return new SqliteStatement(this, sql);
	}

	async first(sql, bindings = []) {
		if (sql.includes("FROM sessions")) {
			return {
				id: "admin-id",
				display_name: "Admin",
				role: "admin",
			};
		}
		if (this.beforeNoOpCheck && /SELECT id\s+FROM cms_(categories|tags)/i.test(sql)) {
			const beforeCheck = this.beforeNoOpCheck;
			this.beforeNoOpCheck = null;
			beforeCheck(this.sqlite, sql, bindings);
		}
		if (/SELECT id\s+FROM cms_(categories|tags)/i.test(sql)) {
			this.noOpChecks.push({ sql, bindings });
		}
		return this.sqlite.prepare(sql).get(...bindings) ?? null;
	}

	async all(sql) {
		return {
			results: this.sqlite.prepare(sql).all(),
		};
	}

	async batch(statements) {
		if (this.beforeNextBatch) {
			const beforeBatch = this.beforeNextBatch;
			this.beforeNextBatch = null;
			beforeBatch(this.sqlite);
		}
		this.batches.push(
			statements.map(({ sql, bindings }) => ({ sql, bindings })),
		);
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
}

function createSqliteDatabase() {
	const db = new SqliteDatabase();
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
		CREATE TABLE cms_categories (
			id TEXT PRIMARY KEY,
			version INTEGER NOT NULL DEFAULT 1,
			type TEXT NOT NULL,
			slug TEXT NOT NULL,
			name TEXT NOT NULL,
			name_key TEXT NOT NULL,
			description TEXT NOT NULL,
			color TEXT NOT NULL CHECK (
				length(color) = 7
				AND substr(color, 1, 1) = '#'
				AND substr(color, 2) NOT GLOB '*[^0-9A-Fa-f]*'
			),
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
		CREATE TABLE cms_articles (
			id TEXT PRIMARY KEY,
			type TEXT NOT NULL,
			status TEXT NOT NULL
		);
		CREATE TABLE cms_drafts (
			article_id TEXT PRIMARY KEY,
			category_id TEXT,
			tags_json TEXT NOT NULL
		);
		CREATE TABLE cms_audit_logs (
			id TEXT PRIMARY KEY,
			actor_id TEXT NOT NULL,
			action TEXT NOT NULL,
			target_type TEXT NOT NULL,
			target_id TEXT NOT NULL,
			details_json TEXT NOT NULL
		);
		CREATE UNIQUE INDEX idx_test_categories_active_slug
			ON cms_categories(type, slug) WHERE deleted_at IS NULL;
		CREATE UNIQUE INDEX idx_test_categories_active_name
			ON cms_categories(type, name_key) WHERE deleted_at IS NULL;
		CREATE UNIQUE INDEX idx_test_tags_active_slug
			ON cms_tags(slug) WHERE deleted_at IS NULL;
		CREATE UNIQUE INDEX idx_test_tags_active_name
			ON cms_tags(name_key) WHERE deleted_at IS NULL;
		INSERT INTO users VALUES ('admin-id', 'Admin', 'admin');
		INSERT INTO sessions VALUES ('session-id', 'admin-id', '2999-01-01 00:00:00');
		INSERT INTO cms_categories (
			id, version, type, slug, name, name_key, description,
			color, parent_id, sort_order
		) VALUES (
			'${CATEGORY_ID}', 3, 'wiki', 'basics', 'Basics', 'basics',
			'Getting started', '#3569C8', NULL, 0
		);
		INSERT INTO cms_tags (
			id, version, slug, name, name_key, description
		) VALUES (
			'${TAG_ID}', 3, 'setup', 'Setup', 'setup', 'Setup guide'
		);
	`);
	return db;
}

function createContext(db, method, body) {
	const cmsDb = db;
	const authDb = new MockDatabase({ auth: true });

	return {
		request: new Request("https://example.test/api/cms/taxonomy", {
			method,
			headers: {
				Cookie: "nug_session=session-id",
				Origin: "https://example.test",
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		}),
		env: { CMS_DB: cmsDb, DB: authDb },
	};
}

function createSqliteContext(db, method, body) {
	return {
		request: new Request("https://example.test/api/cms/taxonomy", {
			method,
			headers: {
				Cookie: "nug_session=session-id",
				Origin: "https://example.test",
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		}),
		env: { CMS_DB: db, DB: db },
	};
}

async function callRoute(route, db, method, body) {
	const response = await route(createContext(db, method, body));
	return { response, payload: await response.json() };
}

async function callSqliteRoute(route, db, method, body) {
	const response = await route(createSqliteContext(db, method, body));
	return { response, payload: await response.json() };
}

function sqliteTaxonomyRow(db, kind) {
	const table = kind === "category" ? "cms_categories" : "cms_tags";
	const id = kind === "category" ? CATEGORY_ID : TAG_ID;
	return db.sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

function sqliteAuditCount(db) {
	return db.sqlite.prepare(
		"SELECT COUNT(*) AS count FROM cms_audit_logs",
	).get().count;
}

test("category color migration preserves data, indexes, foreign keys, and triggers", async () => {
	const db = new DatabaseSync(":memory:");
	const migrationFiles = [
		"0001_initial_schema.sql",
		"0002_article_metadata.sql",
		"0003_taxonomy_tables.sql",
		"0004_audit_logs_immutable.sql",
		"0005_publication_metadata.sql",
		"0006_cms_publisher_leases.sql",
	];
	try {
		db.exec("PRAGMA foreign_keys = ON");
		for (const file of migrationFiles) {
			db.exec(await readFile(
				new URL(`../../../cms-migrations/${file}`, import.meta.url),
				"utf8",
			));
		}

		const parentId = "parent-category";
		const childId = "child-category";
		const tagId = "existing-tag";
		db.prepare(`
			INSERT INTO cms_categories (
				id, type, slug, name, name_key, description, color, parent_id,
				sort_order, version
			) VALUES (?, 'wiki', ?, ?, ?, 'kept', '#123456', ?, 2, ?)
		`).run(parentId, "parent", "Parent", "parent", null, 4);
		db.prepare(`
			INSERT INTO cms_categories (
				id, type, slug, name, name_key, description, color, parent_id,
				sort_order, version
			) VALUES (?, 'wiki', ?, ?, ?, 'kept', '#ABCDEF', ?, 3, ?)
		`).run(childId, "child", "Child", "child", parentId, 7);
		db.prepare(`
			INSERT INTO cms_tags (id, slug, name, name_key, description)
			VALUES (?, 'existing', 'Existing', 'existing', 'kept')
		`).run(tagId);
		db.prepare(`
			INSERT INTO cms_articles (id, type, slug, author_id)
			VALUES ('article', 'wiki', 'article', 'author')
		`).run();
		db.prepare(`
			INSERT INTO cms_drafts (
				article_id, content_json, updated_by, category_id, tags_json
			) VALUES ('article', '[]', 'author', ?, ?)
		`).run(childId, JSON.stringify([tagId]));
		db.prepare(`
			INSERT INTO cms_audit_logs (
				id, actor_id, action, target_type, target_id, details_json
			) VALUES ('audit', 'author', 'category.created', 'category', ?, '{}')
		`).run(parentId);

		db.exec("BEGIN");
		try {
			db.exec(await readFile(
				new URL("../../../cms-migrations/0007_cms_category_color_constraint.sql", import.meta.url),
				"utf8",
			));
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}

		const categories = db.prepare(`
			SELECT id, parent_id, color, version
			FROM cms_categories
			ORDER BY id
		`).all();
		assert.deepEqual(
			categories.map(({ id, parent_id, color, version }) => ({ id, parent_id, color, version })),
			[
				{ id: childId, parent_id: parentId, color: "#ABCDEF", version: 7 },
				{ id: parentId, parent_id: null, color: "#123456", version: 4 },
			],
		);
		assert.equal(db.prepare(
			"SELECT category_id FROM cms_drafts WHERE article_id = 'article'",
		).get().category_id, childId);
		assert.equal(db.prepare("SELECT COUNT(*) AS count FROM cms_tags").get().count, 1);
		assert.equal(db.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count, 1);
		assert.deepEqual(
			db.prepare(`
				SELECT name FROM sqlite_master
				WHERE type = 'index' AND tbl_name = 'cms_categories'
					AND name NOT LIKE 'sqlite_%'
				ORDER BY name
			`).all().map(({ name }) => name),
			[
				"idx_cms_categories_active_name",
				"idx_cms_categories_active_slug",
				"idx_cms_categories_parent",
				"idx_cms_categories_type_order",
			],
		);
		assert.equal(
			db.prepare("PRAGMA foreign_key_list(cms_categories)").get().table,
			"cms_categories",
		);
		assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
		assert.deepEqual(
			db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
				.all().map(({ name }) => name),
			["trg_cms_audit_logs_no_delete", "trg_cms_audit_logs_no_update"],
		);
		assert.throws(
			() => db.prepare("DELETE FROM cms_categories WHERE id = ?").run(parentId),
			/FOREIGN KEY constraint failed/,
		);

		for (const [index, color] of ["#a1B2c3", "#000000", "#FFFFFF"].entries()) {
			db.prepare(`
				INSERT INTO cms_categories (id, type, slug, name, name_key, color)
				VALUES (?, 'wiki', ?, ?, ?, ?)
			`).run(`valid-color-${index}`, `valid-color-${index}`, `Valid ${index}`, `valid-${index}`, color);
		}
		for (const [index, color] of ["#12345", "#1234567", "#GGGGGG", "123456"].entries()) {
			assert.throws(() => db.prepare(`
				INSERT INTO cms_categories (id, type, slug, name, name_key, color)
				VALUES (?, 'wiki', ?, ?, ?, ?)
			`).run(`invalid-color-${index}`, `invalid-color-${index}`, `Invalid ${index}`, `invalid-${index}`, color));
		}
	} finally {
		db.close();
	}
});

test("category create validates six-digit hexadecimal colors", async () => {
	const db = createSqliteDatabase();
	try {
		for (const [index, color] of ["#a1B2c3", "#000000", "#FFFFFF"].entries()) {
			const slug = `valid-color-${index}`;
			const { response } = await callSqliteRoute(onRequestPost, db, "POST", {
				kind: "category",
				type: "wiki",
				slug,
				name: `Valid color ${index}`,
				description: "",
				color,
				parentId: null,
				sortOrder: 1,
			});
			assert.equal(response.status, 201);
			assert.equal(
				db.sqlite.prepare("SELECT color FROM cms_categories WHERE slug = ?").get(slug).color,
				color.toUpperCase(),
			);
		}

		for (const [index, color] of ["#12345", "#1234567", "#GGGGGG", "123456"].entries()) {
			const { response } = await callSqliteRoute(onRequestPost, db, "POST", {
				kind: "category",
				type: "wiki",
				slug: `invalid-color-${index}`,
				name: `Invalid color ${index}`,
				description: "",
				color,
				parentId: null,
				sortOrder: 1,
			});
			assert.equal(response.status, 400);
		}
		assert.equal(sqliteAuditCount(db), 3);
	} finally {
		db.close();
	}
});

test("category edit accepts mixed-case hexadecimal colors", async () => {
	const db = createSqliteDatabase();
	try {
		const { response } = await callSqliteRoute(onRequestPatch, db, "PATCH", {
			kind: "category",
			id: CATEGORY_ID,
			version: 3,
			slug: "basics",
			name: "Basics",
			description: "Getting started",
			color: "#a1B2c3",
			parentId: null,
			sortOrder: 0,
		});
		assert.equal(response.status, 200);
		assert.equal(sqliteTaxonomyRow(db, "category").color, "#A1B2C3");
		assert.equal(sqliteAuditCount(db), 1);
	} finally {
		db.close();
	}
});

function insertUsageArticle(db, {
	id = "article-usage",
	type = "wiki",
	categoryId = null,
	tagsJson = "[]",
} = {}) {
	db.sqlite.prepare(
		"INSERT INTO cms_articles (id, type, status) VALUES (?, ?, 'draft')",
	).run(id, type);
	db.sqlite.prepare(
		"INSERT INTO cms_drafts (article_id, category_id, tags_json) VALUES (?, ?, ?)",
	).run(id, categoryId, tagsJson);
}

test("article tag input accepts only string arrays", () => {
	assert.deepEqual(parseTags([TAG_ID]), [TAG_ID]);
});

test("article tag input rejects an object", () => {
	assert.equal(parseTags({ tag: TAG_ID }), null);
});

test("article tag input rejects arrays containing non-strings", () => {
	assert.equal(parseTags([TAG_ID, 1]), null);
});

test("category create returns the saved category and matching usage", async () => {
	const db = createSqliteDatabase();
	try {
		const { response, payload } = await callSqliteRoute(onRequestPost, db, "POST", {
			kind: "category",
			type: "wiki",
			slug: "advanced",
			name: "Advanced",
			description: "Advanced topics",
			color: "#123456",
			parentId: null,
			sortOrder: 2,
		});
		const saved = db.sqlite.prepare(
			"SELECT * FROM cms_categories WHERE slug = 'advanced'",
		).get();
		const returned = payload.data.categories.find((entry) => entry.id === saved.id);

		assert.equal(response.status, 201);
		assert.equal(returned.slug, saved.slug);
		assert.equal(returned.version, saved.version);
		assert.equal(returned.articleCount, 0);
		assert.equal(sqliteAuditCount(db), 1);
	} finally {
		db.close();
	}
});

test("tag create returns the saved tag and matching usage", async () => {
	const db = createSqliteDatabase();
	try {
		const { response, payload } = await callSqliteRoute(onRequestPost, db, "POST", {
			kind: "tag",
			slug: "troubleshooting",
			name: "Troubleshooting",
			description: "Troubleshooting notes",
		});
		const saved = db.sqlite.prepare(
			"SELECT * FROM cms_tags WHERE slug = 'troubleshooting'",
		).get();
		const returned = payload.data.tags.find((entry) => entry.id === saved.id);

		assert.equal(response.status, 201);
		assert.equal(returned.slug, saved.slug);
		assert.equal(returned.version, saved.version);
		assert.equal(returned.articleCount, 0);
		assert.equal(sqliteAuditCount(db), 1);
	} finally {
		db.close();
	}
});

for (const [kind, body] of [
	["category", {
		kind: "category", type: "wiki", slug: "basics", name: "Another basics",
		description: "Duplicate slug", color: "#123456", parentId: null, sortOrder: 1,
	}],
	["tag", {
		kind: "tag", slug: "setup", name: "Another setup", description: "Duplicate slug",
	}],
]) {
	test(`${kind} duplicate create is rejected before saving`, async () => {
		const db = createSqliteDatabase();
		try {
			const { response } = await callSqliteRoute(onRequestPost, db, "POST", body);
			assert.equal(response.status, 409);
			assert.equal(db.batches.length, 0);
			assert.equal(sqliteAuditCount(db), 0);
		} finally {
			db.close();
		}
	});

	test(`${kind} unique constraint race returns 409 without an audit row`, async () => {
		const db = createSqliteDatabase();
		try {
			const slug = `racing-${kind}`;
			db.beforeNextBatch = (sqlite) => {
				if (kind === "category") {
					sqlite.prepare(`
						INSERT INTO cms_categories (
							id, type, slug, name, name_key, description, color, parent_id, sort_order
						) VALUES ('competing-category', 'wiki', ?, 'Competing', 'competing', '', '#123456', NULL, 0)
					`).run(slug);
				} else {
					sqlite.prepare(`
						INSERT INTO cms_tags (id, slug, name, name_key, description)
						VALUES ('competing-tag', ?, 'Competing', 'competing', '')
					`).run(slug);
				}
			};
			const body = kind === "category"
				? {
					kind, type: "wiki", slug, name: "Racing category", description: "Race",
					color: "#123456", parentId: null, sortOrder: 1,
				}
				: { kind, slug, name: "Racing tag", description: "Race" };
			const { response } = await callSqliteRoute(onRequestPost, db, "POST", body);

			assert.equal(response.status, 409);
			assert.equal(sqliteAuditCount(db), 0);
			assert.equal(db.sqlite.prepare(
				kind === "category"
					? "SELECT COUNT(*) AS count FROM cms_categories WHERE slug = ?"
					: "SELECT COUNT(*) AS count FROM cms_tags WHERE slug = ?",
			).get(slug).count, 1);
		} finally {
			db.close();
		}
	});
}

for (const [kind, id, fields, expectedUsage] of [
	["category", CATEGORY_ID, {
		slug: "fundamentals",
		name: "Fundamentals",
		description: "Updated category",
		color: "#123456",
		parentId: null,
		sortOrder: 1,
	}, { articleCount: 1 }],
	["tag", TAG_ID, {
		slug: "installation",
		name: "Installation",
		description: "Updated tag",
	}, { articleCount: 1, guideNewsArticleCount: 1 }],
]) {
	test(`${kind} edit response matches the saved row and usage counts`, async () => {
		const db = createSqliteDatabase();
		try {
			insertUsageArticle(db, {
				id: `article-${kind}-usage`,
				type: "news",
				categoryId: kind === "category" ? id : null,
				tagsJson: JSON.stringify(kind === "tag" ? [id] : []),
			});
			const { response, payload } = await callSqliteRoute(onRequestPatch, db, "PATCH", {
				kind,
				id,
				version: 3,
				...fields,
			});
			const row = sqliteTaxonomyRow(db, kind);
			const returned = (kind === "category" ? payload.data.categories : payload.data.tags)
				.find((entry) => entry.id === id);

			assert.equal(response.status, 200);
			assert.equal(returned.slug, row.slug);
			assert.equal(returned.version, row.version);
			for (const [field, value] of Object.entries(expectedUsage)) {
				assert.equal(returned[field], value);
			}
			assert.equal(sqliteAuditCount(db), 1);
		} finally {
			db.close();
		}
	});
}

for (const [description, tagsJson, kind, route, method, body] of [
	["object", JSON.stringify({ tag: TAG_ID }), "category", onRequestPost, "POST", {
		kind: "category", type: "wiki", slug: "object-safe", name: "Object safe",
		description: "Safe", color: "#123456", parentId: null, sortOrder: 1,
	}],
	["non-string array", JSON.stringify([TAG_ID, 7]), "tag", onRequestPost, "POST", {
		kind: "tag", slug: "array-safe", name: "Array safe", description: "Safe",
	}],
	["object on edit", JSON.stringify({ tag: TAG_ID }), "category", onRequestPatch, "PATCH", {
		kind: "category", id: CATEGORY_ID, version: 3, slug: "object-edit",
		name: "Object edit", description: "Safe", color: "#123456", parentId: null, sortOrder: 1,
	}],
	["non-string array on edit", JSON.stringify([TAG_ID, false]), "tag", onRequestPatch, "PATCH", {
		kind: "tag", id: TAG_ID, version: 3, slug: "array-edit", name: "Array edit", description: "Safe",
	}],
]) {
	test(`${kind} save succeeds when existing tags_json is a ${description}`, async () => {
		const db = createSqliteDatabase();
		try {
			insertUsageArticle(db, { tagsJson });
			const { response, payload } = await callSqliteRoute(route, db, method, body);
			const saved = kind === "category"
				? db.sqlite.prepare("SELECT * FROM cms_categories WHERE slug = ?").get(body.slug)
				: db.sqlite.prepare("SELECT * FROM cms_tags WHERE slug = ?").get(body.slug);

			assert.equal(response.status, method === "POST" ? 201 : 200, JSON.stringify(payload));
			assert.ok(saved);
			assert.equal(sqliteAuditCount(db), 1);
		} finally {
			db.close();
		}
	});
}

for (const [kind, id, changedFields, unchangedFields] of [
	["category", CATEGORY_ID, {
		slug: "foundations",
		name: "Foundations",
		description: "Revised description",
		color: "#123456",
		parentId: null,
		sortOrder: 1,
	}, {
		slug: "basics",
		name: "Basics",
		description: "Getting started",
		color: "#3569C8",
		parentId: null,
		sortOrder: 0,
	}],
	["tag", TAG_ID, {
		slug: "installation",
		name: "Installation",
		description: "Revised description",
	}, {
		slug: "setup",
		name: "Setup",
		description: "Setup guide",
	}],
]) {
	test(`SQLite ${kind} PATCH increments version and inserts one audit row`, async () => {
		const db = createSqliteDatabase();
		try {
			const { response } = await callSqliteRoute(
				onRequestPatch,
				db,
				"PATCH",
				{ kind, id, version: 3, ...changedFields },
			);
			const row = sqliteTaxonomyRow(db, kind);
			assert.equal(response.status, 200);
			assert.equal(row.version, 4);
			assert.equal(row.slug, changedFields.slug);
			assert.equal(sqliteAuditCount(db), 1);
			assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} DELETE increments version and inserts one audit row`, async () => {
		const db = createSqliteDatabase();
		try {
			const { response } = await callSqliteRoute(
				onRequestDelete,
				db,
				"DELETE",
				{ kind, id, version: 3 },
			);
			const row = sqliteTaxonomyRow(db, kind);
			assert.equal(response.status, 200);
			assert.equal(row.version, 4);
			assert.ok(row.deleted_at);
			assert.equal(sqliteAuditCount(db), 1);
			assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
			assert.match(db.batches[0][0].sql, /NOT EXISTS\s*\(/i);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} no-op PATCH verifies current row without changing version or audit`, async () => {
		const db = createSqliteDatabase();
		try {
			const { response } = await callSqliteRoute(
				onRequestPatch,
				db,
				"PATCH",
				{ kind, id, version: 3, ...unchangedFields },
			);
			assert.equal(response.status, 200);
			assert.equal(sqliteTaxonomyRow(db, kind).version, 3);
			assert.equal(db.batches.length, 0);
			assert.equal(sqliteAuditCount(db), 0);
			assert.equal(db.noOpChecks.length, 1);
			assert.match(db.noOpChecks[0].sql, /id\s*=\s*\?/i);
			assert.match(db.noOpChecks[0].sql, /version\s*=\s*\?/i);
			assert.match(db.noOpChecks[0].sql, /deleted_at\s+IS\s+NULL/i);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} no-op PATCH returns 409 if version changes before its recheck`, async () => {
		const db = createSqliteDatabase();
		try {
			db.beforeNoOpCheck = (sqlite) => {
				const table = kind === "category" ? "cms_categories" : "cms_tags";
				sqlite.prepare(`UPDATE ${table} SET version = version + 1 WHERE id = ?`).run(id);
			};
			const { response } = await callSqliteRoute(
				onRequestPatch,
				db,
				"PATCH",
				{ kind, id, version: 3, ...unchangedFields },
			);
			assert.equal(response.status, 409);
			assert.equal(sqliteTaxonomyRow(db, kind).version, 4);
			assert.equal(db.batches.length, 0);
			assert.equal(sqliteAuditCount(db), 0);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} PATCH rejects a version changed before conditional UPDATE`, async () => {
		const db = createSqliteDatabase();
		try {
			db.beforeNextBatch = (sqlite) => {
				const table = kind === "category" ? "cms_categories" : "cms_tags";
				sqlite.prepare(`UPDATE ${table} SET version = version + 1 WHERE id = ?`).run(id);
			};
			const { response } = await callSqliteRoute(
				onRequestPatch,
				db,
				"PATCH",
				{ kind, id, version: 3, ...changedFields },
			);
			const row = sqliteTaxonomyRow(db, kind);
			assert.equal(response.status, 409);
			assert.equal(row.version, 4);
			assert.equal(row.slug, unchangedFields.slug);
			assert.equal(sqliteAuditCount(db), 0);
			assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} DELETE rejects a version changed before conditional UPDATE`, async () => {
		const db = createSqliteDatabase();
		try {
			db.beforeNextBatch = (sqlite) => {
				const table = kind === "category" ? "cms_categories" : "cms_tags";
				sqlite.prepare(`UPDATE ${table} SET version = version + 1 WHERE id = ?`).run(id);
			};
			const { response } = await callSqliteRoute(
				onRequestDelete,
				db,
				"DELETE",
				{ kind, id, version: 3 },
			);
			const row = sqliteTaxonomyRow(db, kind);
			assert.equal(response.status, 409);
			assert.equal(row.version, 4);
			assert.equal(row.deleted_at, null);
			assert.equal(sqliteAuditCount(db), 0);
			assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
		} finally {
			db.close();
		}
	});

	test(`SQLite ${kind} DELETE checks usage at UPDATE time`, async () => {
		const db = createSqliteDatabase();
		try {
			db.beforeNextBatch = (sqlite) => {
				sqlite.prepare(`
					INSERT INTO cms_articles (id, type, status)
					VALUES ('article-inserted-after-precheck', 'wiki', 'published')
				`).run();
				sqlite.prepare(`
					INSERT INTO cms_drafts (article_id, category_id, tags_json)
					VALUES (?, ?, ?)
				`).run(
					"article-inserted-after-precheck",
					kind === "category" ? id : null,
					JSON.stringify(kind === "tag" ? [id] : []),
				);
			};
			const { response } = await callSqliteRoute(
				onRequestDelete,
				db,
				"DELETE",
				{ kind, id, version: 3 },
			);
			const row = sqliteTaxonomyRow(db, kind);
			assert.equal(response.status, 409);
			assert.equal(row.version, 3);
			assert.equal(row.deleted_at, null);
			assert.equal(sqliteAuditCount(db), 0);
			assert.match(db.batches[0][0].sql, /NOT EXISTS\s*\(/i);
			assert.match(db.batches[0][0].sql, /cms_drafts/i);
			if (kind === "tag") assert.match(db.batches[0][0].sql, /json_each/i);
		} finally {
			db.close();
		}
	});
}

for (const [kind, id, fields] of [
	["category", CATEGORY_ID, {
		slug: "fundamentals",
		name: "Fundamentals",
		description: "Updated category",
		color: "#123456",
		parentId: null,
		sortOrder: 1,
	}],
	["tag", TAG_ID, {
		slug: "installation",
		name: "Installation",
		description: "Updated tag",
	}],
]) {
	test(`${kind} update increments version and writes its audit record`, async () => {
		const db = new MockDatabase();
		const { response, payload } = await callRoute(
			onRequestPatch,
			db,
			"PATCH",
			{ kind, id, version: 3, ...fields },
		);

		assert.equal(response.status, 200);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 4);
		assert.equal(
			(kind === "category" ? payload.data.categories : payload.data.tags)[0].version,
			4,
		);
		assert.equal(db.auditCount, 1);
		assert.match(db.batches[0][0].sql, /version\s*=\s*version\s*\+\s*1/i);
		assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
	});

	test(`${kind} delete increments version and writes its audit record`, async () => {
		const db = new MockDatabase();
		const { response, payload } = await callRoute(
			onRequestDelete,
			db,
			"DELETE",
			{ kind, id, version: 3 },
		);

		assert.equal(response.status, 200);
		const row = (kind === "category" ? db.categories : db.tags)[0];
		assert.equal(row.version, 4);
		assert.equal(
			(kind === "category" ? payload.data.categories : payload.data.tags)[0].version,
			4,
		);
		assert.ok(row.deleted_at);
		assert.equal(db.auditCount, 1);
		assert.match(db.batches[0][0].sql, /version\s*=\s*version\s*\+\s*1/i);
		assert.match(db.batches[0][0].sql, /AND\s+version\s*=\s*\?/i);
	});

	test(`${kind} unchanged update does not increment version or write an audit record`, async () => {
		const unchanged = kind === "category"
			? {
				slug: "basics",
				name: "Basics",
				description: "Getting started",
				color: "#3569C8",
				parentId: null,
				sortOrder: 0,
			}
			: {
				slug: "setup",
				name: "Setup",
				description: "Setup guide",
			};
		const db = new MockDatabase();
		const { response } = await callRoute(
			onRequestPatch,
			db,
			"PATCH",
			{ kind, id, version: 3, ...unchanged },
		);

		assert.equal(response.status, 200);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 3);
		assert.equal(db.batchCalls, 0);
		assert.equal(db.auditCount, 0);
		assert.equal(db.noOpVersionChecks, 1);
		assert.match(db.noOpChecks[0].sql, /id\s*=\s*\?/i);
		assert.match(db.noOpChecks[0].sql, /version\s*=\s*\?/i);
		assert.match(db.noOpChecks[0].sql, /deleted_at\s+IS\s+NULL/i);
	});

	test(`${kind} failed update leaves its version and audit log unchanged`, async () => {
		const db = new MockDatabase();
		db.failNextUpdate = true;
		const { response } = await callRoute(
			onRequestPatch,
			db,
			"PATCH",
			{ kind, id, version: 3, ...fields },
		);

		assert.equal(response.status, 409);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 3);
		assert.equal(db.auditCount, 0);
	});

	test(`${kind} failed delete leaves its version and audit log unchanged`, async () => {
		const db = new MockDatabase();
		db.failNextUpdate = true;
		const { response } = await callRoute(
			onRequestDelete,
			db,
			"DELETE",
			{ kind, id, version: 3 },
		);

		assert.equal(response.status, 409);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 3);
		assert.equal(db.auditCount, 0);
	});
}

test("rejects a concurrent version change in the conditional update", async () => {
	const db = new MockDatabase();
	db.raceBeforeNextBatch = true;
	const { response, payload } = await callRoute(
		onRequestPatch,
		db,
		"PATCH",
		{
			kind: "category",
			id: CATEGORY_ID,
			version: 3,
			slug: "fundamentals",
			name: "Fundamentals",
			description: "Updated category",
			color: "#123456",
			parentId: null,
			sortOrder: 1,
		},
	);

	assert.equal(response.status, 409);
	assert.match(payload.error.message, /他のユーザー/);
	assert.equal(db.categories[0].version, 4);
	assert.equal(db.auditCount, 0);
});

for (const [kind, id, fields] of [
	["category", CATEGORY_ID, {
		slug: "basics",
		name: "Basics",
		description: "Getting started",
		color: "#3569C8",
		parentId: null,
		sortOrder: 0,
	}],
	["tag", TAG_ID, {
		slug: "setup",
		name: "Setup",
		description: "Setup guide",
	}],
]) {
	test(`${kind} no-op PATCH returns 409 when its version changes during recheck`, async () => {
		const db = new MockDatabase();
		db.raceDuringNoOpCheck = true;
		const { response } = await callRoute(
			onRequestPatch,
			db,
			"PATCH",
			{ kind, id, version: 3, ...fields },
		);

		assert.equal(response.status, 409);
		assert.equal(db.noOpVersionChecks, 1);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 4);
		assert.equal(db.batchCalls, 0);
		assert.equal(db.auditCount, 0);
		assert.match(db.noOpChecks[0].sql, /id\s*=\s*\?/i);
		assert.match(db.noOpChecks[0].sql, /version\s*=\s*\?/i);
		assert.match(db.noOpChecks[0].sql, /deleted_at\s+IS\s+NULL/i);
	});

	test(`${kind} PATCH returns 409 when another write wins the version race`, async () => {
		const db = new MockDatabase();
		db.raceBeforeNextBatch = true;
		const changedFields = kind === "category"
			? {
				slug: "fundamentals",
				name: "Fundamentals",
				description: "Updated category",
				color: "#123456",
				parentId: null,
				sortOrder: 1,
			}
			: {
				slug: "installation",
				name: "Installation",
				description: "Updated tag",
			};
		const { response } = await callRoute(
			onRequestPatch,
			db,
			"PATCH",
			{ kind, id, version: 3, ...changedFields },
		);

		assert.equal(response.status, 409);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 4);
		assert.equal(db.auditCount, 0);
	});

	test(`${kind} DELETE returns 409 when another write wins the version race`, async () => {
		const db = new MockDatabase();
		db.raceBeforeNextBatch = true;
		const { response } = await callRoute(
			onRequestDelete,
			db,
			"DELETE",
			{ kind, id, version: 3 },
		);
		const sql = db.batches[0][0].sql;

		assert.equal(response.status, 409);
		assert.equal((kind === "category" ? db.categories : db.tags)[0].version, 4);
		assert.equal(db.auditCount, 0);
		assert.match(sql, /NOT EXISTS\s*\(\s*SELECT 1\s+FROM cms_articles/i);
		assert.match(sql, /INNER JOIN cms_drafts/i);
		if (kind === "tag") assert.match(sql, /json_each\(draft\.tags_json\)/i);
	});
}
