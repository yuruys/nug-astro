import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { onRequestGet, onRequestPost } from "./snapshot.ts";
import { onRequestPut as onRequestSave } from "../[id].ts";
import { onRequestPost as onRequestLock } from "../[id]/lock.ts";

const ARTICLE_ID = "6d18521a-ecb7-4a14-9df5-8d256f4c8649";
const USER_ID = "7d18521a-ecb7-4a14-9df5-8d256f4c8649";
const SESSION_ID = "8d18521a-ecb7-4a14-9df5-8d256f4c8649";
const SECOND_ARTICLE_ID = "9d18521a-ecb7-4a14-9df5-8d256f4c8649";
const SECOND_USER_ID = "1d18521a-ecb7-4a14-9df5-8d256f4c8649";
const SECOND_SESSION_ID = "2d18521a-ecb7-4a14-9df5-8d256f4c8649";
const LOCK_TOKEN = "a".repeat(64);
const SECOND_LOCK_TOKEN = "b".repeat(64);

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

	async first() {
		await this.database.waitForFirst(this.sql);
		return this.database.sqlite.prepare(this.sql).get(...this.bindings) ?? null;
	}

	all() {
		return {
			success: true,
			results: this.database.sqlite.prepare(this.sql).all(...this.bindings),
		};
	}

	async run() {
		const result = this.database.sqlite.prepare(this.sql).run(...this.bindings);
		return { meta: { changes: Number(result.changes) } };
	}
}

class SqliteD1 {
	constructor() {
		this.sqlite = new DatabaseSync(":memory:");
		this.batchBarrier = null;
		this.firstBarrier = null;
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

	holdNextBatches(count) {
		let release;
		const promise = new Promise((resolve) => {
			release = resolve;
		});
		this.batchBarrier = { promise, release, remaining: count };
	}

	holdFirstMatches(fragment, count) {
		let release;
		const promise = new Promise((resolve) => {
			release = resolve;
		});
		this.firstBarrier = { fragment, promise, release, remaining: count };
	}

	async waitForFirst(sql) {
		const barrier = this.firstBarrier;
		if (!barrier || !sql.includes(barrier.fragment)) return;
		barrier.remaining--;
		if (barrier.remaining === 0) {
			this.firstBarrier = null;
			barrier.release();
		}
		await barrier.promise;
	}
}

async function hashSha256(value) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

const hashLockToken = hashSha256;

async function createEnvironment({
	type = "wiki",
	role = "admin",
	status = "draft",
	category = false,
	tag = false,
	publishedRevision = null,
	articleDate = "2026-01-01",
} = {}) {
	const cmsDb = new SqliteD1();
	const authDb = new SqliteD1();
	cmsDb.sqlite.exec(`
		CREATE TABLE cms_articles (
			id TEXT PRIMARY KEY, type TEXT NOT NULL, slug TEXT NOT NULL,
			status TEXT NOT NULL, author_id TEXT NOT NULL,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
			published_at TEXT, published_commit_sha TEXT,
			public_path TEXT, server_id TEXT, server_slug TEXT, server_name TEXT,
			wiki_path TEXT, parent_path TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
			public_updated_at TEXT, published_revision_number INTEGER
		);
		CREATE TABLE cms_drafts (
			article_id TEXT PRIMARY KEY, content_json TEXT NOT NULL,
			version INTEGER NOT NULL, updated_by TEXT NOT NULL,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
			title TEXT NOT NULL, description TEXT NOT NULL,
			category_id TEXT, tags_json TEXT NOT NULL,
			thumbnail_url TEXT, thumbnail_alt TEXT,
			seo_title TEXT, seo_description TEXT, seo_og_image TEXT,
			article_date TEXT, source_name TEXT, source_url TEXT
		);
		CREATE TABLE cms_categories (
			id TEXT PRIMARY KEY, version INTEGER NOT NULL, type TEXT NOT NULL,
			slug TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL,
			deleted_at TEXT
		);
		CREATE TABLE cms_tags (
			id TEXT PRIMARY KEY, version INTEGER NOT NULL, slug TEXT NOT NULL,
			name TEXT NOT NULL, deleted_at TEXT
		);
		CREATE TABLE cms_edit_locks (
			article_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
			token_hash TEXT NOT NULL, heartbeat_at TEXT, expires_at TEXT NOT NULL
		);
		CREATE TABLE cms_revisions (
			article_id TEXT NOT NULL, revision_number INTEGER NOT NULL
		);
		CREATE TABLE cms_operations (
			id TEXT PRIMARY KEY, type TEXT NOT NULL, target_id TEXT NOT NULL,
			actor_id TEXT NOT NULL, status TEXT NOT NULL,
			idempotency_key TEXT NOT NULL UNIQUE,
			snapshot_json TEXT, snapshot_hash TEXT, expected_version INTEGER,
			expected_revision_number INTEGER,
			pull_request_number INTEGER, pull_request_url TEXT, last_error TEXT,
			completed_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE cms_audit_logs (
			id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
			target_type TEXT NOT NULL, target_id TEXT, details_json TEXT
		);
	`);

	authDb.sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, display_name TEXT, role TEXT);
		CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT, expires_at TEXT);
	`);
	authDb.sqlite.prepare("INSERT INTO users VALUES (?, 'Editor', ?)").run(USER_ID, role);
	authDb.sqlite.prepare("INSERT INTO sessions VALUES (?, ?, '2999-01-01')").run(SESSION_ID, USER_ID);

	const categoryId = "4d18521a-ecb7-4a14-9df5-8d256f4c8649";
	const tagId = "5d18521a-ecb7-4a14-9df5-8d256f4c8649";
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_articles (
			id, type, slug, status, author_id, created_at, updated_at,
			published_at, published_revision_number, wiki_path, parent_path
		) VALUES (?, ?, 'setup', ?, ?, '2026-01-01', '2026-01-01', ?, ?, 'setup', NULL)
	`).run(
		ARTICLE_ID,
		type,
		status,
		USER_ID,
		status === "published" ? "2026-01-01T00:00:00.000Z" : null,
		publishedRevision,
	);
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_drafts (
			article_id, content_json, version, updated_by, created_at, updated_at,
			title, description, category_id, tags_json, article_date
		) VALUES (?, '[{"type":"paragraph","content":[]}]', 1, ?, '2026-01-01',
			'2026-01-01', 'Setup', 'Description', ?, ?, ?)
	`).run(
		ARTICLE_ID,
		USER_ID,
		category ? categoryId : null,
		JSON.stringify(tag ? [tagId] : []),
		articleDate,
	);
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_edit_locks (article_id, user_id, token_hash, expires_at)
		VALUES (?, ?, ?, '2999-01-01 00:00:00')
	`).run(ARTICLE_ID, USER_ID, await hashLockToken(LOCK_TOKEN));
	if (category) {
		cmsDb.sqlite.prepare(`
			INSERT INTO cms_categories VALUES (?, 1, ?, 'basics', 'Basics', '#3569C8', NULL)
		`).run(categoryId, type);
	}
	if (tag) {
		cmsDb.sqlite.prepare(`
			INSERT INTO cms_tags VALUES (?, 1, 'setup', 'Setup', NULL)
		`).run(tagId);
	}
	if (type === "guide") {
		authDb.sqlite.exec("CREATE TABLE servers (id INTEGER PRIMARY KEY, slug TEXT, name TEXT)");
		authDb.sqlite.prepare("INSERT INTO servers VALUES (23, 'example-server', 'Example Server')").run();
		cmsDb.sqlite.prepare("UPDATE cms_articles SET server_id = '23' WHERE id = ?").run(ARTICLE_ID);
	}
	return {
		env: { DB: authDb, CMS_DB: cmsDb },
		cmsDb,
		authDb,
		categoryId,
		tagId,
	};
}

function requestContext(env, {
	key = "snapshot-key-0001",
	body = { expected_version: 1, lock_token: LOCK_TOKEN },
	articleId = ARTICLE_ID,
	sessionId = SESSION_ID,
} = {}) {
	return {
		request: new Request(`https://example.test/api/cms/articles/${articleId}/snapshot`, {
			method: "POST",
			headers: {
				Cookie: `nug_session=${sessionId}`,
				Origin: "https://example.test",
				"Content-Type": "application/json",
				"Idempotency-Key": key,
			},
			body: JSON.stringify(body),
		}),
		env,
		params: { id: articleId },
	};
}

async function post(env, options) {
	return onRequestPost(requestContext(env, options));
}

function articleSaveContext(env, {
	version = 1,
	lockToken = LOCK_TOKEN,
	articleDate,
} = {}) {
	return {
		request: new Request(`https://example.test/api/cms/articles/${ARTICLE_ID}`, {
			method: "PUT",
			headers: {
				Cookie: `nug_session=${SESSION_ID}`,
				Origin: "https://example.test",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				version,
				lock_token: lockToken,
				content_json: [{ type: "paragraph", content: [] }],
				article_date: articleDate,
			}),
		}),
		env,
		params: { id: ARTICLE_ID },
	};
}

function lockAcquireContext(env) {
	return {
		request: new Request(`https://example.test/api/cms/articles/${ARTICLE_ID}/lock`, {
			method: "POST",
			headers: {
				Cookie: `nug_session=${SESSION_ID}`,
				Origin: "https://example.test",
			},
		}),
		env,
		params: { id: ARTICLE_ID },
	};
}

async function saveArticle(env, options) {
	return onRequestSave(articleSaveContext(env, options));
}

function statusRequestContext(env, {
	articleId = ARTICLE_ID,
	operationId,
	sessionId = SESSION_ID,
} = {}) {
	const url = new URL(`https://example.test/api/cms/articles/${articleId}/snapshot`);
	if (operationId) url.searchParams.set("operation_id", operationId);
	return {
		request: new Request(url, {
			headers: { Cookie: `nug_session=${sessionId}` },
		}),
		env,
		params: { id: articleId },
	};
}

async function getStatus(env, options) {
	return onRequestGet(statusRequestContext(env, options));
}

async function readJson(response) {
	return response.json();
}

async function addArticle(environment, {
	id = SECOND_ARTICLE_ID,
	userId = USER_ID,
	sessionId = SESSION_ID,
	lockToken = LOCK_TOKEN,
	slug = "setup-other",
	wikiPath = "other-page",
	version = 1,
} = {}) {
	const { cmsDb, authDb } = environment;
	if (userId !== USER_ID) {
		authDb.sqlite.prepare("INSERT INTO users VALUES (?, 'Other editor', 'admin')").run(userId);
		authDb.sqlite.prepare("INSERT INTO sessions VALUES (?, ?, '2999-01-01')").run(sessionId, userId);
	}
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_articles (
			id, type, slug, status, author_id, created_at, updated_at,
			wiki_path, parent_path
		) VALUES (?, 'wiki', ?, 'draft', ?, '2026-01-01', '2026-01-01', ?, NULL)
	`).run(id, slug, userId, wikiPath);
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_drafts (
			article_id, content_json, version, updated_by, created_at, updated_at,
			title, description, category_id, tags_json, article_date
		) VALUES (?, '[{"type":"paragraph","content":[]}]', ?, ?, '2026-01-01',
			'2026-01-01', 'Other page', 'Description', NULL, '[]', '2026-01-01')
	`).run(id, version, userId);
	cmsDb.sqlite.prepare(`
		INSERT INTO cms_edit_locks (article_id, user_id, token_hash, expires_at)
		VALUES (?, ?, ?, '2999-01-01 00:00:00')
	`).run(id, userId, await hashLockToken(lockToken));
	return { id, userId, sessionId, lockToken };
}

test("saves a validated snapshot atomically and chooses initial publication metadata", async () => {
	const { env, cmsDb } = await createEnvironment({ category: true, tag: true });
	try {
		const response = await post(env);
		const body = await readJson(response);
		assert.equal(response.status, 201);
		assert.equal(body.success, true);
		assert.equal(body.data.operation.type, "publish_snapshot");
		assert.equal(body.data.operation.expected_revision_number, 1);
		assert.equal(body.data.snapshot.github_path, "src/content/cms/wiki/setup.json");
		assert.equal(body.data.snapshot.public_path, "/wiki/cms/setup/");
		assert.equal(body.data.snapshot.public_json.revision, 1);
		assert.equal(body.data.snapshot.public_json.publishedAt, body.data.snapshot.public_json.updatedAt);
		assert.equal(body.data.snapshot.input_versions.draft.version, 1);
		assert.equal(body.data.snapshot.input_versions.category.version, 1);
		assert.deepEqual(body.data.snapshot.input_versions.draft.tags, [{
			id: "5d18521a-ecb7-4a14-9df5-8d256f4c8649",
			version: 1,
		}]);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_revisions").get().count, 0);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count, 1);
		const storedOperation = cmsDb.sqlite.prepare(`
			SELECT snapshot_json, snapshot_hash FROM cms_operations
		`).get();
		assert.equal(storedOperation.snapshot_hash, body.data.snapshot_hash);
		assert.equal(storedOperation.snapshot_hash, await hashSha256(storedOperation.snapshot_json));
		assert.match(body.data.snapshot_hash, /^[a-f0-9]{64}$/);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("resolves Guide server information from the existing DB binding", async () => {
	const { env, cmsDb, authDb } = await createEnvironment({ type: "guide" });
	try {
		const response = await post(env);
		const body = await readJson(response);
		assert.equal(response.status, 201);
		assert.deepEqual(body.data.snapshot.public_json.server, {
			slug: "example-server",
			name: "Example Server",
		});
		assert.equal(
			body.data.snapshot.github_path,
			"src/content/cms/guide/example-server/setup.json",
		);
		assert.deepEqual(body.data.snapshot.input_versions.server, {
			id: 23,
			slug: "example-server",
			name: "Example Server",
		});
	} finally {
		cmsDb.close();
		authDb.close();
	}
});

test("returns only the authorized article's publication status and Wiki PR details", async () => {
	const { env, cmsDb } = await createEnvironment();
	try {
		const created = await readJson(await post(env));
		const operationId = created.data.operation.id;
		const latest = await readJson(await getStatus(env));
		assert.equal(latest.data.operation.id, operationId);
		assert.equal(latest.data.operation.status, "queued");

		cmsDb.sqlite.prepare(`
			UPDATE cms_operations
			SET status = 'awaiting_review',
				pull_request_number = 42,
				pull_request_url = 'https://github.com/example/repo/pull/42'
			WHERE id = ?
		`).run(operationId);

		const response = await getStatus(env, { operationId });
		const body = await readJson(response);
		assert.equal(response.status, 200);
		assert.equal(body.data.operation.id, operationId);
		assert.equal(body.data.operation.status, "awaiting_review");
		assert.equal(body.data.operation.pull_request_number, 42);
		assert.equal(body.data.operation.pull_request_url, "https://github.com/example/repo/pull/42");
		assert.equal("snapshot_json" in body.data.operation, false);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("denies publication status reads for article types the user cannot manage", async () => {
	const { env, cmsDb } = await createEnvironment({ type: "guide", role: "editor" });
	try {
		const response = await getStatus(env);
		assert.equal(response.status, 403);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("enforces article-type authorization and rejects stale draft versions", async () => {
	const unauthorized = await createEnvironment({ type: "news", role: "editor" });
	const editorWiki = await createEnvironment({ role: "editor" });
	const stale = await createEnvironment();
	try {
		assert.equal((await post(unauthorized.env)).status, 403);
		assert.equal((await post(editorWiki.env)).status, 201);
		assert.equal((await post(stale.env, {
			body: { expected_version: 2, lock_token: LOCK_TOKEN },
		})).status, 409);
		assert.equal(stale.cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count, 0);
	} finally {
		unauthorized.cmsDb.close();
		unauthorized.authDb.close();
		editorWiki.cmsDb.close();
		editorWiki.authDb.close();
		stale.cmsDb.close();
		stale.authDb.close();
	}
});

test("replays the stored snapshot after lock expiry and rejects idempotency-key reuse with other input", async () => {
	const { env, cmsDb } = await createEnvironment({ status: "published", publishedRevision: 4 });
	try {
		const first = await post(env);
		assert.equal(first.status, 201);
		const stored = await readJson(first);
		assert.equal(stored.data.operation.expected_revision_number, 5);
		cmsDb.sqlite.prepare("UPDATE cms_edit_locks SET expires_at = '2000-01-01'").run();
		const replay = await post(env, { body: { expected_version: 1 } });
		const replayBody = await readJson(replay);
		assert.equal(replay.status, 200);
		assert.equal(replayBody.data.replayed, true);
		assert.deepEqual(replayBody.data.snapshot, stored.data.snapshot);
		cmsDb.sqlite.prepare(`
			UPDATE cms_operations
			SET snapshot_json = snapshot_json || ' '
			WHERE idempotency_key = 'snapshot-key-0001'
		`).run();
		const tamperedReplay = await post(env, { body: { expected_version: 1 } });
		assert.equal(tamperedReplay.status, 409);
		assert.match((await readJson(tamperedReplay)).error.message, /整合性/);
		assert.equal((await post(env, {
			body: { expected_version: 2 },
		})).status, 409);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count, 1);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("reserves paths from active and succeeded operations but permits same-article republishing", async () => {
	const environment = await createEnvironment();
	const { env, cmsDb } = environment;
	try {
		const initial = await post(env);
		assert.equal(initial.status, 201);
		const initialBody = await readJson(initial);
		const other = await addArticle(environment, { wikiPath: "setup" });
		assert.equal((await post(env, {
			articleId: other.id,
			body: { expected_version: 1, lock_token: other.lockToken },
		})).status, 409);

		cmsDb.sqlite.prepare(`
			UPDATE cms_operations SET status = 'succeeded' WHERE id = ?
		`).run(initialBody.data.operation.id);
		assert.equal((await post(env, {
			articleId: other.id,
			body: { expected_version: 1, lock_token: other.lockToken },
		})).status, 409);

		cmsDb.sqlite.prepare(`
			UPDATE cms_articles
			SET status = 'published',
				public_path = '/wiki/cms/setup/',
				published_at = '2026-12-06T00:00:00.000Z',
				published_revision_number = 1
			WHERE id = ?
		`).run(ARTICLE_ID);
		const republished = await post(env, { key: "republish-same-path" });
		assert.equal(republished.status, 201);
		assert.equal((await readJson(republished)).data.operation.expected_revision_number, 2);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("failed and canceled snapshot operations release path reservations", async () => {
	for (const terminalStatus of ["failed", "canceled"]) {
		const environment = await createEnvironment();
		const { env, cmsDb } = environment;
		try {
			const initial = await post(env);
			const initialBody = await readJson(initial);
			assert.equal(initial.status, 201);
			cmsDb.sqlite.prepare(`
				UPDATE cms_operations SET status = ? WHERE id = ?
			`).run(terminalStatus, initialBody.data.operation.id);
			const other = await addArticle(environment, { wikiPath: "setup" });
			const released = await post(env, {
				articleId: other.id,
				key: `release-${terminalStatus}-path`,
				body: { expected_version: 1, lock_token: other.lockToken },
			});
			assert.equal(released.status, 201);
		} finally {
			cmsDb.close();
			env.DB.close();
		}
	}
});

test("two simultaneous articles competing for one public path produce one reservation", async () => {
	const environment = await createEnvironment();
	const { env, cmsDb } = environment;
	try {
		const other = await addArticle(environment, { wikiPath: "setup" });
		cmsDb.holdNextBatches(2);
		const responses = await Promise.all([
			post(env, { key: "path-reservation-one" }),
			post(env, {
				articleId: other.id,
				key: "path-reservation-two",
				body: { expected_version: 1, lock_token: other.lockToken },
			}),
		]);
		assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
		assert.equal(cmsDb.sqlite.prepare(`
			SELECT COUNT(*) AS count
			FROM cms_operations
			WHERE type = 'publish_snapshot'
		`).get().count, 1);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("concurrent retries with one idempotency key return the same saved operation", async () => {
	const { env, cmsDb } = await createEnvironment();
	try {
		cmsDb.holdFirstMatches("WHERE idempotency_key = ?", 2);
		cmsDb.holdNextBatches(2);
		const responses = await Promise.all([
			post(env, { key: "parallel-snapshot-key" }),
			post(env, { key: "parallel-snapshot-key" }),
		]);
		const payloads = await Promise.all(responses.map(readJson));
		assert.deepEqual(responses.map((response) => response.status).sort(), [200, 201]);
		assert.equal(cmsDb.sqlite.prepare(`
			SELECT COUNT(*) AS count FROM cms_operations
		`).get().count, 1);
		assert.deepEqual(payloads[0].data.snapshot, payloads[1].data.snapshot);
		assert.equal(payloads[0].data.snapshot_hash, payloads[1].data.snapshot_hash);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("concurrent replays reject a different article or actor using the same key", async () => {
	const environment = await createEnvironment();
	const { env, cmsDb, authDb } = environment;
	try {
		assert.equal((await post(env, { key: "shared-existing-key" })).status, 201);
		const other = await addArticle(environment);
		authDb.sqlite.prepare("INSERT INTO users VALUES (?, 'Other admin', 'admin')").run(SECOND_USER_ID);
		authDb.sqlite.prepare("INSERT INTO sessions VALUES (?, ?, '2999-01-01')").run(SECOND_SESSION_ID, SECOND_USER_ID);
		cmsDb.holdFirstMatches("WHERE idempotency_key = ?", 3);
		const responses = await Promise.all([
			post(env, {
				key: "shared-existing-key",
				body: { expected_version: 1 },
			}),
			post(env, {
				key: "shared-existing-key",
				articleId: other.id,
				body: { expected_version: 1, lock_token: other.lockToken },
			}),
			post(env, {
				key: "shared-existing-key",
				sessionId: SECOND_SESSION_ID,
				body: { expected_version: 1 },
			}),
		]);
		assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409, 409]);
		assert.equal(cmsDb.sqlite.prepare(`
			SELECT COUNT(*) AS count FROM cms_operations
		`).get().count, 1);
	} finally {
		cmsDb.close();
		authDb.close();
	}
});

test("concurrent reuse with a different article, actor, or version is rejected", async () => {
	const environment = await createEnvironment();
	const { env, cmsDb } = environment;
	try {
		const differentTarget = await addArticle(environment, {
			userId: SECOND_USER_ID,
			sessionId: SECOND_SESSION_ID,
			lockToken: SECOND_LOCK_TOKEN,
		});
		cmsDb.holdFirstMatches("WHERE idempotency_key = ?", 2);
		cmsDb.holdNextBatches(2);
		const sameKeyResponses = await Promise.all([
			post(env, { key: "different-actor-target" }),
			post(env, {
				key: "different-actor-target",
				articleId: differentTarget.id,
				sessionId: differentTarget.sessionId,
				body: { expected_version: 1, lock_token: differentTarget.lockToken },
			}),
		]);
		assert.deepEqual(sameKeyResponses.map((response) => response.status).sort(), [201, 409]);
		assert.equal(cmsDb.sqlite.prepare(`
			SELECT COUNT(*) AS count FROM cms_operations
		`).get().count, 1);
	} finally {
		cmsDb.close();
		env.DB.close();
	}

	const versionEnvironment = await createEnvironment();
	try {
		versionEnvironment.cmsDb.sqlite.prepare(`
			UPDATE cms_drafts SET version = 2 WHERE article_id = ?
		`).run(ARTICLE_ID);
		versionEnvironment.cmsDb.holdFirstMatches("WHERE idempotency_key = ?", 2);
		const responses = await Promise.all([
			post(versionEnvironment.env, {
				key: "different-version-key",
				body: { expected_version: 1, lock_token: LOCK_TOKEN },
			}),
			post(versionEnvironment.env, {
				key: "different-version-key",
				body: { expected_version: 2, lock_token: LOCK_TOKEN },
			}),
		]);
		assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
		assert.equal(versionEnvironment.cmsDb.sqlite.prepare(`
			SELECT expected_version FROM cms_operations
		`).get().expected_version, 2);
	} finally {
		versionEnvironment.cmsDb.close();
		versionEnvironment.authDb.close();
	}
});

test("detects taxonomy changes after generation and does not persist a partial operation", async () => {
	const { env, cmsDb, categoryId } = await createEnvironment({ category: true });
	try {
		const originalPrepare = cmsDb.prepare.bind(cmsDb);
		let categoryReads = 0;
		cmsDb.prepare = (sql) => {
			const statement = originalPrepare(sql);
			const originalFirst = statement.first.bind(statement);
			statement.first = async () => {
				const result = await originalFirst();
				if (sql.includes("FROM cms_categories") && ++categoryReads === 1) {
					cmsDb.sqlite.prepare("UPDATE cms_categories SET version = version + 1, name = 'Changed' WHERE id = ?").run(categoryId);
				}
				return result;
			};
			return statement;
		};
		const response = await post(env);
		assert.equal(response.status, 409);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count, 0);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count, 0);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("rolls back failed snapshot writes without leaving a path reservation", async () => {
	const environment = await createEnvironment();
	const { env, cmsDb } = environment;
	try {
		cmsDb.sqlite.exec(`
			CREATE TRIGGER reject_snapshot_audit
			BEFORE INSERT ON cms_audit_logs
			BEGIN
				SELECT RAISE(ABORT, 'audit unavailable');
			END;
		`);
		assert.equal((await post(env)).status, 500);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count, 0);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count, 0);
		cmsDb.sqlite.exec("DROP TRIGGER reject_snapshot_audit");
		const other = await addArticle(environment, { wikiPath: "setup" });
		const retry = await post(env, {
			articleId: other.id,
			key: "rollback-released-path",
			body: { expected_version: 1, lock_token: other.lockToken },
		});
		assert.equal(retry.status, 201);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("requires an idempotency key and valid edit lock for a new snapshot", async () => {
	const { env, cmsDb } = await createEnvironment();
	try {
		assert.equal((await post(env, { key: "" })).status, 400);
		assert.equal((await post(env, {
			body: { expected_version: 1, lock_token: "invalid" },
		})).status, 400);
		assert.equal(cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count, 0);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("rejects publishing a News article without an article date", async () => {
	const { env, cmsDb } = await createEnvironment({
		type: "news",
		articleDate: null,
	});
	try {
		const response = await post(env);
		assert.equal(response.status, 422);
		assert.match((await readJson(response)).error.message, /article_date/);
		assert.equal(
			cmsDb.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_operations").get().count,
			0,
		);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("reacquiring an expired lock lets News date save and publication continue", async () => {
	const { env, cmsDb } = await createEnvironment({
		type: "news",
		articleDate: null,
	});
	try {
		cmsDb.sqlite.prepare(`
			UPDATE cms_edit_locks SET expires_at = '2000-01-01 00:00:00'
			WHERE article_id = ?
		`).run(ARTICLE_ID);

		const rejectedSave = await saveArticle(env, {
			articleDate: "2026-12-14",
		});
		assert.equal(rejectedSave.status, 409);
		assert.equal((await readJson(rejectedSave)).error.code, "lock_conflict");

		const lockResponse = await onRequestLock(lockAcquireContext(env));
		const lockBody = await readJson(lockResponse);
		assert.equal(lockResponse.status, 200, JSON.stringify(lockBody));
		const lockToken = lockBody.data.lock_token;

		const saved = await saveArticle(env, {
			lockToken,
			articleDate: "2026-12-14",
		});
		const savedBody = await readJson(saved);
		assert.equal(saved.status, 200, JSON.stringify(savedBody));
		assert.equal(
			cmsDb.sqlite.prepare(
				"SELECT article_date FROM cms_drafts WHERE article_id = ?",
			).get(ARTICLE_ID).article_date,
			"2026-12-14",
		);

		const publication = await post(env, {
			key: "news-date-saved-0001",
			body: { expected_version: 2, lock_token: lockToken },
		});
		assert.equal(publication.status, 201);
		assert.equal(
			(await readJson(publication)).data.operation.expected_version,
			2,
		);
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});

test("returns distinct conflict codes for News lock and version conflicts", async () => {
	const { env, cmsDb } = await createEnvironment({ type: "news" });
	try {
		const versionConflict = await saveArticle(env, {
			version: 2,
			articleDate: "2026-12-14",
		});
		assert.equal(versionConflict.status, 409);
		assert.equal((await readJson(versionConflict)).error.code, "version_conflict");

		cmsDb.sqlite.prepare(`
			UPDATE cms_edit_locks SET user_id = ?
			WHERE article_id = ?
		`).run(SECOND_USER_ID, ARTICLE_ID);
		const lockConflict = await saveArticle(env, {
			articleDate: "2026-12-14",
		});
		assert.equal(lockConflict.status, 409);
		assert.equal((await readJson(lockConflict)).error.code, "lock_conflict");
	} finally {
		cmsDb.close();
		env.DB.close();
	}
});
