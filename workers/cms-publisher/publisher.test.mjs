import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
	processCmsOperation,
	runCmsPublisher,
} from "./publisher.ts";

const ARTICLE_ID = "6d18521a-ecb7-4a14-9df5-8d256f4c8649";
const OPERATION_ID = "7d18521a-ecb7-4a14-9df5-8d256f4c8649";
const ACTOR_ID = "8d18521a-ecb7-4a14-9df5-8d256f4c8649";
const TOKEN = "test-github-token";
const GUIDE_PATH = "src/content/cms/guide/example-server/setup.json";
const NEWS_PATH = "src/content/cms/news/setup.json";
const WIKI_PATH = "src/content/cms/wiki/setup.json";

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
		return this.database.sqlite.prepare(this.sql).get(...this.bindings) ?? null;
	}

	async all() {
		return {
			success: true,
			results: this.database.sqlite.prepare(this.sql).all(...this.bindings),
		};
	}

	async run() {
		const result = this.database.sqlite.prepare(this.sql).run(...this.bindings);
		return { success: true, meta: { changes: Number(result.changes) } };
	}
}

class SqliteD1 {
	constructor() {
		this.sqlite = new DatabaseSync(":memory:");
		this.sqlite.exec(`
			CREATE TABLE cms_articles (
				id TEXT PRIMARY KEY, type TEXT NOT NULL, slug TEXT NOT NULL, status TEXT NOT NULL,
				published_at TEXT, published_commit_sha TEXT, public_path TEXT,
				public_updated_at TEXT, published_revision_number INTEGER
			);
			CREATE TABLE cms_operations (
				id TEXT PRIMARY KEY, type TEXT NOT NULL, target_id TEXT NOT NULL,
				actor_id TEXT NOT NULL, status TEXT NOT NULL,
				snapshot_json TEXT, snapshot_hash TEXT,
				expected_version INTEGER, expected_revision_number INTEGER, branch_name TEXT,
				commit_sha TEXT, pull_request_number INTEGER, pull_request_url TEXT,
				attempt_count INTEGER NOT NULL DEFAULT 0, last_error TEXT,
				updated_at TEXT NOT NULL, completed_at TEXT,
				worker_lease_token TEXT, worker_lease_expires_at TEXT
			);
			CREATE TABLE cms_revisions (
				id TEXT PRIMARY KEY, article_id TEXT NOT NULL, operation_id TEXT NOT NULL,
				revision_number INTEGER NOT NULL, content_json TEXT NOT NULL,
				commit_sha TEXT NOT NULL, published_at TEXT NOT NULL, created_by TEXT NOT NULL,
				public_json TEXT, public_path TEXT, snapshot_hash TEXT,
				UNIQUE(article_id, revision_number),
				UNIQUE(article_id, operation_id)
			);
			CREATE TABLE cms_audit_logs (
				id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
				target_type TEXT NOT NULL, target_id TEXT, details_json TEXT
			);
			CREATE INDEX idx_cms_operations_worker_lease
				ON cms_operations(status, worker_lease_expires_at, updated_at);
		`);
		this.leaseExpiryHistory = [];
		this.delayNextLeaseResponseMs = 0;
	}

	prepare(sql) {
		return new SqliteStatement(this, sql);
	}

	async batch(statements) {
		if (this.failNextOperationStateUpdate && statements.some((statement) =>
			statement.sql.includes("UPDATE cms_operations") &&
			statement.sql.includes("SET\n\t\t\t\tstatus = ?")
		)) {
			this.failNextOperationStateUpdate = false;
			throw new Error("simulated operation state update failure");
		}
		if (this.failNextLeaseRefresh && statements.some((statement) =>
			statement.sql.includes("SET worker_lease_expires_at =")
		)) {
			this.failNextLeaseRefresh = false;
			throw new Error("simulated lease heartbeat failure");
		}
		const isFinalization = statements.some((statement) =>
			statement.sql.includes("publisher.finalization_guard")
		);
		const forcedZeroIndex = isFinalization
			? this.finalizationZeroChangesAt
			: null;
		const forcedSqlErrorIndex = isFinalization
			? this.finalizationSqlErrorAt
			: null;
		if (isFinalization) {
			this.finalizationZeroChangesAt = null;
			this.finalizationSqlErrorAt = null;
		}
		const isLeaseRefresh = statements.some((statement) =>
			statement.sql.includes("SET worker_lease_expires_at =")
		);
		this.sqlite.exec("BEGIN");
		try {
			const results = statements.map((statement, index) => {
				if (index === forcedSqlErrorIndex) {
					throw new Error("simulated finalization SQL exception");
				}
				if (index === forcedZeroIndex) {
					const result = this.sqlite.prepare(`
						UPDATE cms_audit_logs SET action = action WHERE 0
					`).run();
					return { success: true, meta: { changes: Number(result.changes) } };
				}
				const prepared = this.sqlite.prepare(statement.sql);
				if (/^\s*SELECT\b/i.test(statement.sql)) {
					return {
						success: true,
						results: prepared.all(...statement.bindings),
						meta: { changes: 0 },
					};
				}
				const result = prepared.run(...statement.bindings);
				return { success: true, meta: { changes: Number(result.changes) } };
			});
			this.sqlite.exec("COMMIT");
			if (isLeaseRefresh) {
				this.leaseRefreshCount = (this.leaseRefreshCount ?? 0) + 1;
				const expiry = results[1]?.results?.[0]?.worker_lease_expires_at;
				if (typeof expiry === "string") this.leaseExpiryHistory.push(expiry);
			}
			const delay = isLeaseRefresh ? this.delayNextLeaseResponseMs : 0;
			if (isLeaseRefresh) this.delayNextLeaseResponseMs = 0;
			if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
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

function base64(value) {
	return btoa(value);
}

class FakeGitHub {
	constructor() {
		this.branches = new Map([["main", "main-initial"]]);
		this.files = new Map();
		this.pullRequests = [];
		this.writeCount = 0;
		this.requestCount = 0;
		this.writeAttempts = [];
		this.failNextMainPut = null;
		this.failNextBranchPost = null;
		this.failNextPullRequestPost = false;
		this.failGetPath = null;
		this.beforeRequest = null;
	}

	fileKey(branch, path) {
		return `${branch}:${path}`;
	}

	addFile(branch, path, value) {
		const sha = `blob-${Math.random().toString(16).slice(2)}`;
		const text = `${JSON.stringify(value, null, 2)}\n`;
		this.files.set(this.fileKey(branch, path), { sha, text });
		this.branches.set(branch, `commit-${sha}`);
	}

	response(value, status = 200) {
		return Response.json(value, { status });
	}

	async fetch(input, init = {}) {
		this.requestCount++;
		const url = new URL(String(input));
		const method = init.method ?? "GET";
		const pathname = url.pathname.replace("/repos/yuruys/nug-astro", "");
		if (method !== "GET") this.writeAttempts.push({ method, pathname });
		if (this.beforeRequest) await this.beforeRequest({ method, pathname, url });
		if (method === "GET" && this.failGetPath === pathname) {
			return this.response({ message: "simulated read failure" }, 503);
		}

		if (pathname.startsWith("/branches/") && method === "GET") {
			const branch = decodeURIComponent(pathname.slice("/branches/".length));
			const sha = this.branches.get(branch);
			if (!sha) return this.response({ message: "Not Found" }, 404);
			return this.response({ name: branch, commit: { sha } });
		}

		if (pathname === "/git/refs" && method === "POST") {
			if (this.failNextBranchPost) {
				const status = this.failNextBranchPost;
				this.failNextBranchPost = null;
				return this.response({ message: "simulated branch failure" }, status);
			}
			const body = JSON.parse(init.body);
			const branch = body.ref.replace("refs/heads/", "");
			if (this.branches.has(branch)) {
				return this.response({ message: "Reference already exists" }, 422);
			}
			this.branches.set(branch, body.sha);
			for (const [key, file] of this.files) {
				if (key.startsWith("main:")) {
					this.files.set(`${branch}:${key.slice("main:".length)}`, { ...file });
				}
			}
			return this.response({ ref: body.ref }, 201);
		}

		if (pathname.startsWith("/contents/")) {
			const path = pathname.slice("/contents/".length).split("/").map(decodeURIComponent).join("/");
			const branch = url.searchParams.get("ref") ?? JSON.parse(init.body ?? "{}").branch;
			const key = this.fileKey(branch, path);
			const current = this.files.get(key);
			if (method === "GET") {
				if (!current) return this.response({ message: "Not Found" }, 404);
				return this.response({
					type: "file",
					path,
					sha: current.sha,
					encoding: "base64",
					content: base64(current.text),
				});
			}
			if (method === "PUT") {
				const body = JSON.parse(init.body);
				if (branch === "main" && this.failNextMainPut) {
					const mode = this.failNextMainPut;
					this.failNextMainPut = null;
					if (typeof mode === "number") {
						return this.response({ message: "simulated write failure" }, mode);
					}
					if (mode === "apply-then-timeout") {
						this.writeCount++;
						this.addFile(branch, path, JSON.parse(atob(body.content)));
						throw new Error("simulated network timeout after commit");
					}
					if (mode === "reject") return this.response({ message: "Rejected" }, 422);
					throw new Error("simulated network timeout before commit");
				}
				if ((current && body.sha !== current.sha) || (!current && body.sha)) {
					return this.response({ message: "sha conflict" }, 409);
				}
				this.writeCount++;
				const value = JSON.parse(atob(body.content));
				this.addFile(branch, path, value);
				const saved = this.files.get(key);
				return this.response({
					content: { path, sha: saved.sha },
					commit: { sha: this.branches.get(branch) },
				}, 201);
			}
		}

		if (pathname === "/pulls" && method === "GET") {
			const head = url.searchParams.get("head");
			const branchName = head?.slice(`${"yuruys"}:`.length);
			return this.response(this.pullRequests.filter((pr) => pr.head.ref === branchName));
		}

		if (pathname === "/pulls" && method === "POST") {
			const body = JSON.parse(init.body);
			const existing = this.pullRequests.find((pr) => pr.head.ref === body.head);
			if (existing) return this.response({ message: "already exists" }, 422);
			if (typeof this.failNextPullRequestPost === "number") {
				const status = this.failNextPullRequestPost;
				this.failNextPullRequestPost = false;
				return this.response({ message: "simulated PR failure" }, status);
			}
			const pr = {
				number: this.pullRequests.length + 1,
				state: "open",
				merged: false,
				html_url: `https://github.com/yuruys/nug-astro/pull/${this.pullRequests.length + 1}`,
				head: { ref: body.head },
				base: { ref: body.base },
				merge_commit_sha: null,
			};
			this.pullRequests.push(pr);
			if (this.failNextPullRequestPost === true) {
				this.failNextPullRequestPost = false;
				throw new Error("simulated PR response timeout");
			}
			return this.response(pr, 201);
		}

		if (pathname.startsWith("/pulls/") && method === "PATCH") {
			const number = Number(pathname.slice("/pulls/".length));
			const pr = this.pullRequests.find((item) => item.number === number);
			if (!pr) return this.response({ message: "Not Found" }, 404);
			pr.state = JSON.parse(init.body).state;
			return this.response(pr);
		}

		return this.response({ message: `Unhandled mock ${method} ${pathname}` }, 500);
	}

	merge(prNumber, path) {
		const pr = this.pullRequests.find((item) => item.number === prNumber);
		assert.ok(pr);
		pr.state = "closed";
		pr.merged = true;
		pr.merge_commit_sha = `merge-${prNumber}`;
		const branchFile = this.files.get(this.fileKey(pr.head.ref, path));
		assert.ok(branchFile);
		this.files.set(this.fileKey("main", path), { ...branchFile });
		this.branches.set("main", pr.merge_commit_sha);
	}

	closeUnmerged(prNumber) {
		const pr = this.pullRequests.find((item) => item.number === prNumber);
		assert.ok(pr);
		pr.state = "closed";
	}
}

function buildArticle(type, revision = 1) {
	const base = {
		schemaVersion: 1,
		id: ARTICLE_ID,
		type,
		slug: "setup",
		title: "Setup",
		description: "CMS article",
		body: [{ type: "paragraph", content: [] }],
		category: null,
		tags: [],
		thumbnail: null,
		seo: { title: "Setup", description: "CMS article", canonicalUrl: null, ogImage: null },
		revision,
		publishedAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:00.000Z",
	};
	if (type === "guide") {
		return { ...base, type, url: "/guide/cms/example-server/setup/", server: { slug: "example-server", name: "Example Server" } };
	}
	if (type === "news") {
		return { ...base, type, url: "/news/cms/setup/", articleDate: "2026-12-07" };
	}
	return { ...base, type, url: "/wiki/cms/setup/", path: "setup", parentPath: null, order: 0 };
}

async function hash(value) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function createFixture({
	type = "guide",
	status = "queued",
	revision = 1,
	snapshotHash,
} = {}) {
	const db = new SqliteD1();
	const github = new FakeGitHub();
	const article = buildArticle(type, revision);
	const path = type === "guide" ? GUIDE_PATH : type === "news" ? NEWS_PATH : WIKI_PATH;
	const snapshot = {
		public_json: article,
		github_path: path,
		public_path: article.url,
		input_versions: {
			draft: { version: 1 },
			article: {
				status: revision === 1 ? "draft" : "published",
				publishedRevisionNumber: revision === 1 ? null : revision - 1,
				publicPath: revision === 1 ? null : article.url,
				publishedAt: revision === 1 ? null : article.publishedAt,
				type,
				slug: article.slug,
			},
		},
	};
	const snapshotJson = JSON.stringify(snapshot);
	db.sqlite.prepare(`
		INSERT INTO cms_articles (
			id, type, slug, status, published_at, published_revision_number, public_path
		) VALUES (?, ?, 'setup', ?, ?, ?, ?)
	`).run(
		ARTICLE_ID,
		type,
		revision === 1 ? "draft" : "published",
		revision === 1 ? null : article.publishedAt,
		revision === 1 ? null : revision - 1,
		revision === 1 ? null : article.url,
	);
	if (revision > 1) {
		const previousArticle = buildArticle(type, revision - 1);
		db.sqlite.prepare(`
			INSERT INTO cms_revisions (
				id, article_id, operation_id, revision_number, content_json,
				commit_sha, published_at, created_by, public_json, public_path,
				snapshot_hash
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`).run(
			crypto.randomUUID(),
			ARTICLE_ID,
			"previous-operation",
			revision - 1,
			JSON.stringify(previousArticle.body),
			"previous-commit",
			previousArticle.publishedAt,
			ACTOR_ID,
			JSON.stringify(previousArticle),
			previousArticle.url,
			"previous-hash",
		);
		github.addFile("main", path, previousArticle);
	}
	db.sqlite.prepare(`
		INSERT INTO cms_operations (
			id, type, target_id, actor_id, status, snapshot_json, snapshot_hash,
			expected_version, expected_revision_number, updated_at
		) VALUES (?, 'publish_snapshot', ?, ?, ?, ?, ?, 1, ?, datetime('now'))
	`).run(
		OPERATION_ID,
		ARTICLE_ID,
		ACTOR_ID,
		status,
		snapshotJson,
		snapshotHash ?? await hash(snapshotJson),
		revision,
	);
	return {
		db,
		github,
		path,
		article,
		env: { CMS_DB: db, GITHUB_TOKEN: TOKEN },
	};
}

function operation(db) {
	return db.sqlite.prepare(`
		SELECT status, attempt_count, commit_sha, branch_name,
			pull_request_number, pull_request_url, last_error
		FROM cms_operations WHERE id = ?
	`).get(OPERATION_ID);
}

function makeOperationDue(db) {
	db.sqlite.prepare(`
		UPDATE cms_operations
		SET updated_at = datetime('now', '-6 minutes')
		WHERE id = ?
	`).run(OPERATION_ID);
}

test("publishes Guide and News snapshots to main and finalizes revision metadata", async () => {
	for (const type of ["guide", "news"]) {
		const fixture = await createFixture({ type });
		try {
			assert.equal(await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github)), true);
			assert.equal(operation(fixture.db).status, "succeeded");
			assert.equal(operation(fixture.db).commit_sha, fixture.github.branches.get("main"));
			assert.equal(fixture.github.writeCount, 1);
			const article = fixture.db.sqlite.prepare("SELECT * FROM cms_articles WHERE id = ?").get(ARTICLE_ID);
			assert.equal(article.status, "published");
			assert.equal(article.published_revision_number, 1);
			assert.equal(article.public_path, fixture.article.url);
			const revision = fixture.db.sqlite.prepare("SELECT * FROM cms_revisions WHERE article_id = ?").get(ARTICLE_ID);
			assert.equal(revision.revision_number, 1);
			assert.deepEqual(JSON.parse(revision.public_json), fixture.article);
			assert.equal(fixture.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_audit_logs").get().count, 3);
		} finally {
			fixture.db.close();
		}
	}
});

test("Wiki creates an operation branch and review PR, then finalizes only after merge", async () => {
	const fixture = await createFixture({ type: "wiki" });
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		const waiting = operation(fixture.db);
		assert.equal(waiting.status, "awaiting_review");
		assert.equal(waiting.branch_name, `cms/publish/${OPERATION_ID}`);
		assert.equal(waiting.pull_request_number, 1);
		assert.equal(fixture.github.writeCount, 1);
		assert.equal(fixture.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_revisions").get().count, 0);

		fixture.github.merge(1, WIKI_PATH);
		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "succeeded");
		assert.equal(operation(fixture.db).commit_sha, "merge-1");
		assert.equal(fixture.db.sqlite.prepare("SELECT published_revision_number FROM cms_articles WHERE id = ?").get(ARTICLE_ID).published_revision_number, 1);
	} finally {
		fixture.db.close();
	}
});

test("simultaneous processing claims an operation once", async () => {
	const fixture = await createFixture();
	try {
		const fetcher = fixture.github.fetch.bind(fixture.github);
		const results = await Promise.all([
			processCmsOperation(fixture.env, OPERATION_ID, fetcher),
			processCmsOperation(fixture.env, OPERATION_ID, fetcher),
		]);
		assert.equal(results.filter(Boolean).length, 1);
		assert.equal(operation(fixture.db).status, "succeeded");
		assert.equal(fixture.github.writeCount, 1);
		assert.equal(operation(fixture.db).attempt_count, 1);
	} finally {
		fixture.db.close();
	}
});

test("reclaims an expired in-progress lease after a Worker stop", async () => {
	const fixture = await createFixture();
	fixture.db.sqlite.prepare(`
		UPDATE cms_operations
		SET status = 'github_processing',
			worker_lease_token = 'abandoned-lease',
			worker_lease_expires_at = datetime('now', '-1 minute')
		WHERE id = ?
	`).run(OPERATION_ID);
	try {
		assert.equal(
			await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github)),
			true,
		);
		assert.equal(operation(fixture.db).status, "succeeded");
		assert.equal(operation(fixture.db).attempt_count, 1);
		assert.equal(fixture.github.writeCount, 1);
	} finally {
		fixture.db.close();
	}
});

test("rejects a changed snapshot hash before any GitHub request", async () => {
	const fixture = await createFixture({ snapshotHash: "0".repeat(64) });
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "failed");
		assert.equal(fixture.github.writeCount, 0);
		assert.match(operation(fixture.db).last_error, /SHA-256/);
	} finally {
		fixture.db.close();
	}
});

test("an ambiguous successful main write is reconciled without a duplicate commit", async () => {
	const fixture = await createFixture();
	fixture.github.failNextMainPut = "apply-then-timeout";
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.github.writeCount, 1);

		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "succeeded");
		assert.equal(fixture.github.writeCount, 1);
		assert.equal(fixture.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_revisions").get().count, 1);
	} finally {
		fixture.db.close();
	}
});

test("a rejected main write retains its reservation for reconciliation", async () => {
	const fixture = await createFixture();
	fixture.github.failNextMainPut = "reject";
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(fixture.db.sqlite.prepare("SELECT status FROM cms_operations WHERE id = ?").get(OPERATION_ID).status, "needs_attention");
	} finally {
		fixture.db.close();
	}
});

test("retries a timed-out write only after verifying the stored baseline", async () => {
	const fixture = await createFixture();
	fixture.github.failNextMainPut = "timeout-before-commit";
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.github.writeCount, 0);

		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "succeeded");
		assert.equal(fixture.github.writeCount, 1);
	} finally {
		fixture.db.close();
	}
});

test("does not overwrite a newer GitHub revision", async () => {
	const fixture = await createFixture({ type: "news", revision: 3 });
	const newer = { ...buildArticle("news", 9), title: "Newer upstream content" };
	fixture.github.addFile("main", NEWS_PATH, newer);
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "failed");
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(JSON.parse(fixture.github.files.get(`main:${NEWS_PATH}`).text).revision, 9);
	} finally {
		fixture.db.close();
	}
});

test("does not overwrite changed content even when the revision number matches", async () => {
	const fixture = await createFixture({ type: "news", revision: 3 });
	const changed = { ...buildArticle("news", 2), title: "Changed upstream at same revision" };
	fixture.github.addFile("main", NEWS_PATH, changed);
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "failed");
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(JSON.parse(fixture.github.files.get(`main:${NEWS_PATH}`).text).title, changed.title);
	} finally {
		fixture.db.close();
	}
});

test("an unmerged closed Wiki pull request retains its reservation", async () => {
	const fixture = await createFixture({ type: "wiki" });
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		fixture.github.closeUnmerged(1);
		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_revisions").get().count, 0);
	} finally {
		fixture.db.close();
	}
});

test("closes a Wiki review PR if main advances before it is merged", async () => {
	const fixture = await createFixture({ type: "wiki" });
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		fixture.github.addFile("main", WIKI_PATH, buildArticle("wiki", 4));
		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(fixture.github.pullRequests[0].state, "closed");
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cms_revisions").get().count, 0);
	} finally {
		fixture.db.close();
	}
});

test("a timed-out PR creation is discovered on retry without creating another PR", async () => {
	const fixture = await createFixture({ type: "wiki" });
	fixture.github.failNextPullRequestPost = true;
	try {
		await processCmsOperation(fixture.env, OPERATION_ID, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.github.pullRequests.length, 1);

		makeOperationDue(fixture.db);
		await runCmsPublisher(fixture.env, fixture.github.fetch.bind(fixture.github));
		assert.equal(operation(fixture.db).status, "awaiting_review");
		assert.equal(fixture.github.pullRequests.length, 1);
	} finally {
		fixture.db.close();
	}
});

test("the lease heartbeat extends ownership while GitHub processing is waiting", async () => {
	const fixture = await createFixture();
	let initialExpiry;
	fixture.github.beforeRequest = async () => {
		if (!initialExpiry) {
			initialExpiry = fixture.db.leaseExpiryHistory.slice(-1)[0];
			await new Promise((resolve) => setTimeout(resolve, 1_500));
		}
	};
	try {
		await processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{
				heartbeatIntervalMs: 100,
				operationTimeoutMs: 5_000,
				requestTimeoutMs: 3_000,
				leaseMinutes: 1,
				leaseSafetySeconds: 1,
			},
		);
		assert.ok(initialExpiry);
		assert.ok(
			Math.max(...fixture.db.leaseExpiryHistory.map((expiry) => Date.parse(`${expiry.replace(" ", "T")}Z`))) >
				Date.parse(`${initialExpiry.replace(" ", "T")}Z`),
		);
		assert.equal(operation(fixture.db).status, "succeeded");
	} finally {
		fixture.db.close();
	}
});

test("a delayed D1 lease response is charged against the confirmed lease time", async () => {
	const fixture = await createFixture();
	fixture.github.beforeRequest = async ({ method }) => {
		if (method === "GET") fixture.db.delayNextLeaseResponseMs = 3_000;
	};
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{
				heartbeatIntervalMs: 10_000,
				operationTimeoutMs: 60_000,
				requestTimeoutMs: 55_000,
				leaseMinutes: 1,
				leaseSafetySeconds: 1,
			},
		));
		assert.equal(fixture.github.writeAttempts.length, 0);
		assert.equal(operation(fixture.db).status, "github_processing");
	} finally {
		fixture.db.close();
	}
});

test("a failed heartbeat aborts processing before a GitHub write", async () => {
	const fixture = await createFixture();
	let firstRequest = true;
	fixture.github.beforeRequest = async () => {
		if (!firstRequest) return;
		firstRequest = false;
		fixture.db.failNextLeaseRefresh = true;
		await new Promise((resolve) => setTimeout(resolve, 80));
	};
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{ heartbeatIntervalMs: 10, operationTimeoutMs: 1_000 },
		));
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(operation(fixture.db).status, "github_processing");
	} finally {
		fixture.db.close();
	}
});

test("a worker that loses its lease cannot write after a GitHub read", async () => {
	const fixture = await createFixture();
	let leaseStolen = false;
	fixture.github.beforeRequest = async ({ method }) => {
		if (method !== "GET" || leaseStolen) return;
		leaseStolen = true;
		fixture.db.sqlite.prepare(`
			UPDATE cms_operations SET worker_lease_token = 'new-owner' WHERE id = ?
		`).run(OPERATION_ID);
	};
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
		));
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(fixture.db.sqlite.prepare(`
			SELECT worker_lease_token FROM cms_operations WHERE id = ?
		`).get(OPERATION_ID).worker_lease_token, "new-owner");
	} finally {
		fixture.db.close();
	}
});

test("the operation deadline aborts an unresponsive GitHub request", async () => {
	const fixture = await createFixture();
	fixture.github.beforeRequest = () => new Promise(() => {});
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{ heartbeatIntervalMs: 10, operationTimeoutMs: 60, requestTimeoutMs: 500 },
		));
		assert.equal(fixture.github.writeCount, 0);
		assert.equal(operation(fixture.db).status, "github_processing");
	} finally {
		fixture.db.close();
	}
});

test("the accumulated GitHub read chain cannot start a write past the deadline", async () => {
	const fixture = await createFixture();
	fixture.github.beforeRequest = () =>
		new Promise((resolve) => setTimeout(resolve, 100));
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{
				heartbeatIntervalMs: 20,
				operationTimeoutMs: 250,
				requestTimeoutMs: 150,
			},
		));
		assert.ok(fixture.github.requestCount <= 2);
		assert.equal(fixture.github.writeAttempts.length, 0);
		assert.equal(operation(fixture.db).status, "github_processing");
	} finally {
		fixture.db.close();
	}
});

test("lease loss is checked before branch, Contents, and PR writes", async (t) => {
	const cases = [
		{
			name: "branch creation",
			revision: 1,
			getsBeforeWrite: 4,
			writePath: "/git/refs",
		},
		{
			name: "Contents update",
			revision: 2,
			getsBeforeWrite: 5,
			writePath: `/contents/${WIKI_PATH}`,
			prepare(fixture) {
				fixture.github.addFile(
					`cms/publish/${OPERATION_ID}`,
					WIKI_PATH,
					buildArticle("wiki", 1),
				);
			},
		},
		{
			name: "PR creation",
			revision: 1,
			getsBeforeWrite: 6,
			writePath: "/pulls",
			prepare(fixture) {
				fixture.github.addFile(
					`cms/publish/${OPERATION_ID}`,
					WIKI_PATH,
					fixture.article,
				);
			},
		},
	];
	for (const scenario of cases) {
		await t.test(scenario.name, async () => {
			const fixture = await createFixture({
				type: "wiki",
				revision: scenario.revision,
			});
			scenario.prepare?.(fixture);
			let getCount = 0;
			fixture.github.beforeRequest = async ({ method }) => {
				if (method !== "GET") return;
				getCount++;
				if (getCount === scenario.getsBeforeWrite) {
					fixture.db.sqlite.prepare(`
						UPDATE cms_operations
						SET worker_lease_token = 'new-owner'
						WHERE id = ?
					`).run(OPERATION_ID);
				}
			};
			try {
				await assert.rejects(processCmsOperation(
					fixture.env,
					OPERATION_ID,
					fixture.github.fetch.bind(fixture.github),
				));
				assert.equal(getCount, scenario.getsBeforeWrite);
				assert.equal(fixture.github.writeAttempts.length, 0);
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT status FROM cms_operations WHERE id = ?
				`).get(OPERATION_ID).status, "github_processing");
			} finally {
				fixture.db.close();
			}
		});
	}
});

test("a zero request timeout is rejected before claiming or calling GitHub", async () => {
	const fixture = await createFixture();
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
			{ requestTimeoutMs: 0 },
		));
		assert.equal(fixture.github.requestCount, 0);
		assert.equal(operation(fixture.db).status, "queued");
	} finally {
		fixture.db.close();
	}
});

test("GitHub write statuses never prove that a write had no side effects", async (t) => {
	for (const status of [403, 404, 409, 422, 429, 500, 503]) {
		await t.test(`HTTP ${status}`, async () => {
			const fixture = await createFixture();
			fixture.github.failNextMainPut = status;
			try {
				await processCmsOperation(
					fixture.env,
					OPERATION_ID,
					fixture.github.fetch.bind(fixture.github),
				);
				assert.equal(operation(fixture.db).status, "needs_attention");
				assert.equal(fixture.github.writeCount, 0);
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT COUNT(*) AS count FROM cms_revisions
				`).get().count, 0);
			} finally {
				fixture.db.close();
			}
		});
	}
});

test("a Wiki branch is retained for reconciliation when PR creation is rejected", async (t) => {
	for (const status of [403, 422]) {
		await t.test(`HTTP ${status}`, async () => {
			const fixture = await createFixture({ type: "wiki" });
			fixture.github.failNextPullRequestPost = status;
			try {
				await processCmsOperation(
					fixture.env,
					OPERATION_ID,
					fixture.github.fetch.bind(fixture.github),
				);
				assert.equal(operation(fixture.db).status, "needs_attention");
				assert.ok(fixture.github.branches.has(`cms/publish/${OPERATION_ID}`));
				assert.equal(fixture.github.pullRequests.length, 0);
			} finally {
				fixture.db.close();
			}
		});
	}
});

test("each article type stops when its retry reconciliation read fails", async (t) => {
	for (const type of ["guide", "news", "wiki"]) {
		await t.test(type, async () => {
			const fixture = await createFixture({ type, status: "needs_attention" });
			makeOperationDue(fixture.db);
			fixture.github.failGetPath = type === "wiki"
				? "/pulls"
				: `/contents/${fixture.path}`;
			try {
				await runCmsPublisher(
					fixture.env,
					fixture.github.fetch.bind(fixture.github),
				);
				assert.equal(operation(fixture.db).status, "needs_attention");
				assert.equal(fixture.github.writeCount, 0);
				assert.equal(fixture.github.pullRequests.length, 0);
			} finally {
				fixture.db.close();
			}
		});
	}
});

test("a SQL exception after an article update rolls back the full finalization batch", async () => {
	const fixture = await createFixture();
	fixture.db.finalizationSqlErrorAt = 2;
	try {
		await processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
		);
		assert.equal(operation(fixture.db).status, "needs_attention");
		assert.equal(fixture.github.writeCount, 1);
		assert.equal(fixture.db.sqlite.prepare(`
			SELECT status FROM cms_articles WHERE id = ?
		`).get(ARTICLE_ID).status, "draft");
		assert.equal(fixture.db.sqlite.prepare(`
			SELECT COUNT(*) AS count FROM cms_revisions
		`).get().count, 0);
		assert.equal(fixture.db.sqlite.prepare(`
			SELECT COUNT(*) AS count FROM cms_audit_logs
			WHERE action = 'operation.succeeded'
		`).get().count, 0);
	} finally {
		fixture.db.close();
	}
});

test("each zero-change finalization condition rolls the full batch back", async (t) => {
	for (const [index, stage] of [
		[0, "lease and baseline claim"],
		[1, "article update"],
		[2, "revision insert"],
		[3, "success audit insert"],
		[4, "operation success update"],
	]) {
		await t.test(stage, async () => {
			const fixture = await createFixture();
			fixture.db.finalizationZeroChangesAt = index;
			try {
				await processCmsOperation(
					fixture.env,
					OPERATION_ID,
					fixture.github.fetch.bind(fixture.github),
				);
				assert.equal(operation(fixture.db).status, "needs_attention");
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT status FROM cms_articles WHERE id = ?
				`).get(ARTICLE_ID).status, "draft");
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT COUNT(*) AS count FROM cms_revisions
				`).get().count, 0);
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT COUNT(*) AS count FROM cms_audit_logs
					WHERE action = 'operation.succeeded'
				`).get().count, 0);
				assert.equal(fixture.db.sqlite.prepare(`
					SELECT COUNT(*) AS count FROM cms_operations
					WHERE id = ? AND status = 'finalizing'
				`).get(OPERATION_ID).count, 0);
			} finally {
				fixture.db.close();
			}
		});
	}
});

test("a failed operation-state update cannot release its reservation", async () => {
	const fixture = await createFixture();
	fixture.github.failNextMainPut = 422;
	fixture.github.beforeRequest = async ({ method }) => {
		if (method === "PUT") fixture.db.failNextOperationStateUpdate = true;
	};
	try {
		await assert.rejects(processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
		));
		assert.equal(operation(fixture.db).status, "github_processing");
		assert.equal(fixture.db.sqlite.prepare(`
			SELECT COUNT(*) AS count
			FROM cms_operations
			WHERE id = ? AND status NOT IN ('failed', 'canceled')
		`).get(OPERATION_ID).count, 1);
		assert.equal(fixture.github.writeCount, 0);
	} finally {
		fixture.db.close();
	}
});

test("a failed operation has no GitHub write side effects", async () => {
	const fixture = await createFixture({ snapshotHash: "0".repeat(64) });
	try {
		await processCmsOperation(
			fixture.env,
			OPERATION_ID,
			fixture.github.fetch.bind(fixture.github),
		);
		assert.equal(operation(fixture.db).status, "failed");
		assert.equal(fixture.github.requestCount, 0);
		assert.equal(fixture.github.writeCount, 0);
	} finally {
		fixture.db.close();
	}
});
