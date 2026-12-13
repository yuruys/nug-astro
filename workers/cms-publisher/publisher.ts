interface CmsPublisherEnvironment {
	CMS_DB: D1Database;
	GITHUB_TOKEN: string;
}

type OperationStatus =
	| "queued"
	| "validating"
	| "preparing"
	| "github_processing"
	| "awaiting_review"
	| "merging"
	| "deploying"
	| "finalizing"
	| "succeeded"
	| "failed"
	| "canceled"
	| "needs_attention";

interface OperationRow {
	id: string;
	type: string;
	target_id: string;
	actor_id: string;
	status: OperationStatus;
	snapshot_json: string | null;
	snapshot_hash: string | null;
	expected_version: number | null;
	expected_revision_number: number | null;
	branch_name: string | null;
	pull_request_number: number | null;
	pull_request_url: string | null;
	worker_lease_token: string | null;
}

interface PublicArticle {
	schemaVersion: 1;
	id: string;
	type: "guide" | "news" | "wiki";
	slug: string;
	url: string;
	title: string;
	revision: number;
	publishedAt: string;
	updatedAt: string;
	body: unknown[];
	server?: { slug: string; name: string };
	path?: string;
}

interface Snapshot {
	public_json: PublicArticle;
	github_path: string;
	public_path: string;
	input_versions: {
		draft: { version: number };
		article: {
			status: "draft" | "published";
			publishedRevisionNumber: number | null;
			publicPath: string | null;
			publishedAt: string | null;
			type: "guide" | "news" | "wiki";
			slug: string;
		};
	};
}

interface StoredOperation extends OperationRow {
	snapshot: Snapshot;
	snapshotHash: string;
}

interface GitHubFile {
	exists: false;
}

interface ExistingGitHubFile {
	exists: true;
	sha: string;
	text: string;
	value: unknown;
}

type GitHubFileState = GitHubFile | ExistingGitHubFile;

interface PullRequest {
	number: number;
	state: "open" | "closed";
	merged: boolean;
	html_url: string;
	head?: { ref?: string };
	base?: { ref?: string };
	merge_commit_sha?: string | null;
}

interface GitHubCommitResponse {
	commit?: { sha?: string };
	content?: { sha?: string };
}

export interface CmsPublisherOptions {
	heartbeatIntervalMs?: number;
	operationTimeoutMs?: number;
	requestTimeoutMs?: number;
	leaseMinutes?: number;
	leaseSafetySeconds?: number;
}

interface ResolvedPublisherOptions {
	heartbeatIntervalMs: number;
	operationTimeoutMs: number;
	requestTimeoutMs: number;
	leaseMinutes: number;
	leaseSafetySeconds: number;
}

interface LeaseRow {
	worker_lease_expires_at: string;
}

class PublisherError extends Error {
	readonly certainty: "definite" | "unknown";

	constructor(message: string, certainty: "definite" | "unknown" = "definite") {
		super(message);
		this.name = "PublisherError";
		this.certainty = certainty;
	}
}

class LeaseGuardError extends PublisherError {
	constructor(message: string) {
		super(message, "unknown");
		this.name = "LeaseGuardError";
	}
}

class OperationLease {
	readonly signal: AbortSignal;
	readonly options: ResolvedPublisherOptions;
	private readonly controller = new AbortController();
	private readonly operationId: string;
	private readonly leaseToken: string;
	private readonly env: CmsPublisherEnvironment;
	private readonly deadline: number;
	private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
	private deadlineTimer: ReturnType<typeof setTimeout> | null = null;
	private renewal: Promise<void> | null = null;
	private safeLeaseUntil = 0;
	private active = true;
	private failureReason: string | null = null;
	private possibleSideEffects: boolean;

	constructor(
		env: CmsPublisherEnvironment,
		operationId: string,
		leaseToken: string,
		previousStatus: OperationStatus,
		options: ResolvedPublisherOptions,
	) {
		this.env = env;
		this.operationId = operationId;
		this.leaseToken = leaseToken;
		this.options = options;
		this.deadline = Date.now() + options.operationTimeoutMs;
		this.signal = this.controller.signal;
		this.possibleSideEffects = previousStatus !== "queued";
	}

	get mayHaveSideEffects(): boolean {
		return this.possibleSideEffects;
	}

	get failedReason(): string | null {
		return this.failureReason;
	}

	get remainingOperationMs(): number {
		return Math.max(0, this.deadline - Date.now());
	}

	start(): void {
		this.deadlineTimer = setTimeout(
			() => this.invalidate("CMS publication operation exceeded its deadline"),
			this.options.operationTimeoutMs,
		);
		this.scheduleHeartbeat();
	}

	async initialize(): Promise<void> {
		this.start();
		await this.refreshLease();
		this.assertActive();
	}

	async ensureLease(): Promise<void> {
		this.assertActive();
		await this.refreshLease();
		this.assertActive();
	}

	assertActive(): void {
		if (this.active && Date.now() >= this.deadline) {
			this.invalidate("CMS publication operation exceeded its deadline");
		}
		if (!this.active) {
			throw new LeaseGuardError(
				this.failureReason ?? "CMS publication lease is no longer active",
			);
		}
	}

	async beforeWrite(): Promise<void> {
		this.assertActive();
		await this.refreshLease();
		this.assertActive();
		const safetyMs = this.options.leaseSafetySeconds * 1000;
		if (
			this.safeLeaseUntil - Date.now() <
				this.options.requestTimeoutMs + safetyMs ||
			this.remainingOperationMs <= this.options.requestTimeoutMs
		) {
			this.invalidate("CMS publication has insufficient remaining time");
			this.assertActive();
		}
	}

	assertDispatchAllowed(timeoutMs: number, write: boolean): void {
		this.assertActive();
		const now = Date.now();
		const remainingOperationMs = this.deadline - now;
		const safetyMs = this.options.leaseSafetySeconds * 1000;
		if (
			!Number.isFinite(timeoutMs) ||
			timeoutMs <= 0 ||
			remainingOperationMs <= timeoutMs ||
			(write &&
				this.safeLeaseUntil - now <
					timeoutMs + safetyMs)
		) {
			this.invalidate("CMS publication request has insufficient remaining time");
			this.assertActive();
		}
		if (write) this.possibleSideEffects = true;
	}

	markSideEffectsPossible(): void {
		this.assertActive();
		this.possibleSideEffects = true;
	}

	stop(): void {
		this.active = false;
		if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
		if (this.deadlineTimer !== null) clearTimeout(this.deadlineTimer);
		this.heartbeatTimer = null;
		this.deadlineTimer = null;
	}

	private invalidate(reason: string): void {
		if (!this.active) return;
		this.active = false;
		this.failureReason = reason;
		if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
		if (this.deadlineTimer !== null) clearTimeout(this.deadlineTimer);
		this.heartbeatTimer = null;
		this.deadlineTimer = null;
		this.controller.abort();
	}

	private scheduleHeartbeat(): void {
		if (!this.active) return;
		this.heartbeatTimer = setTimeout(() => {
			void this.refreshLease()
				.then(() => this.scheduleHeartbeat())
				.catch(() => {
					this.invalidate("CMS publication lease heartbeat failed");
				});
		}, this.options.heartbeatIntervalMs);
	}

	private async refreshLease(): Promise<void> {
		this.assertActive();
		if (this.renewal) {
			await this.renewal;
			this.assertActive();
			return;
		}
		const renewal = this.renewLease();
		this.renewal = renewal;
		try {
			await renewal;
		} catch {
			this.invalidate("CMS publication lease ownership could not be confirmed");
			throw new LeaseGuardError(
				this.failureReason ?? "CMS publication lease ownership could not be confirmed",
			);
		} finally {
			this.renewal = null;
		}
		this.assertActive();
	}

	private async renewLease(): Promise<void> {
		const safetySeconds = this.options.leaseSafetySeconds;
		const requestStartedAt = performance.now();
		const result = await this.env.CMS_DB.batch<LeaseRow>([
			this.env.CMS_DB.prepare(`
				UPDATE cms_operations
				SET worker_lease_expires_at = datetime('now', '+${this.options.leaseMinutes} minutes')
				WHERE id = ?
					AND worker_lease_token = ?
					AND status IN ('validating', 'github_processing')
					AND datetime(worker_lease_expires_at) >
						datetime('now', '+${safetySeconds} seconds')
			`).bind(this.operationId, this.leaseToken),
			this.env.CMS_DB.prepare(`
				SELECT worker_lease_expires_at
				FROM cms_operations
				WHERE id = ?
					AND worker_lease_token = ?
					AND status IN ('validating', 'github_processing')
					AND datetime(worker_lease_expires_at) >
						datetime('now', '+${safetySeconds} seconds')
				LIMIT 1
			`).bind(this.operationId, this.leaseToken),
		]);
		if (
			changes(result[0]) !== 1 ||
			result[1]?.results?.length !== 1 ||
			!result[1].results[0]?.worker_lease_expires_at
		) {
			throw new Error("CMS publication lease has expired or changed owners");
		}
		const responseReceivedAt = Date.now();
		const leaseExpiresAt = Date.parse(
			`${result[1].results[0].worker_lease_expires_at.replace(" ", "T")}Z`,
		);
		const responseDelayMs = performance.now() - requestStartedAt;
		const conservativeLeaseUntil =
			leaseExpiresAt - responseDelayMs - LEASE_RESPONSE_SAFETY_MS;
		const minimumRemainingMs =
			this.options.requestTimeoutMs + safetySeconds * 1000;
		if (
			!Number.isFinite(leaseExpiresAt) ||
			!Number.isFinite(responseDelayMs) ||
			conservativeLeaseUntil - responseReceivedAt < minimumRemainingMs
		) {
			throw new Error("CMS publication lease has insufficient confirmed time remaining");
		}
		this.safeLeaseUntil = conservativeLeaseUntil;
	}
}

interface OperationContext {
	env: CmsPublisherEnvironment;
	guard: OperationLease;
	leaseToken: string;
	token: string;
	fetcher: typeof fetch;
}

const OWNER = "yuruys";
const REPOSITORY = "nug-astro";
const BASE_BRANCH = "main";
const API_BASE = `https://api.github.com/repos/${OWNER}/${REPOSITORY}`;
const LEASE_MINUTES = 5;
const RETRY_DELAY_MINUTES = 5;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_OPERATION_TIMEOUT_MS = 4 * 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
const LEASE_SAFETY_SECONDS = 30;
const LEASE_RESPONSE_SAFETY_MS = 2_000;
const MAX_OPERATIONS_PER_TICK = 10;

function resolveOptions(options: CmsPublisherOptions = {}): ResolvedPublisherOptions {
	const resolved: ResolvedPublisherOptions = {
		heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
		operationTimeoutMs: options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS,
		requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
		leaseMinutes: options.leaseMinutes ?? LEASE_MINUTES,
		leaseSafetySeconds: options.leaseSafetySeconds ?? LEASE_SAFETY_SECONDS,
	};
	if (
		!Number.isSafeInteger(resolved.heartbeatIntervalMs) ||
		resolved.heartbeatIntervalMs < 1 ||
		!Number.isSafeInteger(resolved.operationTimeoutMs) ||
		resolved.operationTimeoutMs < 1 ||
		!Number.isSafeInteger(resolved.requestTimeoutMs) ||
		resolved.requestTimeoutMs < 1 ||
		!Number.isSafeInteger(resolved.leaseMinutes) ||
		resolved.leaseMinutes < 1 ||
		!Number.isSafeInteger(resolved.leaseSafetySeconds) ||
		resolved.leaseSafetySeconds < 1 ||
		resolved.leaseMinutes * 60_000 <=
			resolved.requestTimeoutMs + resolved.leaseSafetySeconds * 2_000 ||
		resolved.heartbeatIntervalMs >=
			resolved.leaseMinutes * 60_000 - resolved.leaseSafetySeconds * 1000
	) {
		throw new Error("CMS publisher timing options are unsafe");
	}
	return resolved;
}

function waitForRequest<T>(
	request: Promise<T>,
	controller: AbortController,
	signal: AbortSignal,
	timeoutMs: number,
	timeoutError: () => PublisherError,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			signal.removeEventListener("abort", onAbort);
			callback();
		};
		const onAbort = () => {
			controller.abort();
			finish(() => reject(new PublisherError(
				"CMS publication request was aborted",
				"unknown",
			)));
		};
		const timeout = setTimeout(() => {
			controller.abort();
			finish(() => reject(timeoutError()));
		}, timeoutMs);
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		request.then(
			(value) => finish(() => resolve(value)),
			(error) => finish(() => reject(error)),
		);
	});
}

function changes(result: D1ExecResult | undefined): number {
	return Number(result?.meta?.changes ?? 0);
}

async function sha256(value: string): Promise<string> {
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(bytes))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function encodeBase64(value: string): string {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(
			...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)),
		);
	}
	return btoa(binary);
}

function decodeBase64(value: string): string {
	const binary = atob(value.replace(/\s/g, ""));
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function encodedPath(path: string): string {
	return path.split("/").map(encodeURIComponent).join("/");
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonicalJson).join(",")}]`;
	}
	if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record).sort().map((key) =>
			`${JSON.stringify(key)}:${canonicalJson(record[key])}`
		).join(",")}}`;
	}
	return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectedPath(article: PublicArticle): string | null {
	if (article.type === "guide" && article.server?.slug) {
		return `src/content/cms/guide/${article.server.slug}/${article.slug}.json`;
	}
	if (article.type === "news") {
		return `src/content/cms/news/${article.slug}.json`;
	}
	if (article.type === "wiki" && article.path) {
		return `src/content/cms/wiki/${article.path}.json`;
	}
	return null;
}

async function readStoredOperation(
	db: D1Database,
	id: string,
): Promise<OperationRow | null> {
	return db.prepare(`
		SELECT
			id, type, target_id, actor_id, status, snapshot_json, snapshot_hash,
			expected_version,
			expected_revision_number, branch_name, pull_request_number,
			pull_request_url, worker_lease_token
		FROM cms_operations
		WHERE id = ?
		LIMIT 1
	`).bind(id).first<OperationRow>();
}

async function claimOperation(
	env: CmsPublisherEnvironment,
	id: string,
): Promise<{ operation: OperationRow; previousStatus: OperationStatus; leaseToken: string } | null> {
	const db = env.CMS_DB;
	const operation = await readStoredOperation(db, id);
	if (!operation || operation.type !== "publish_snapshot") return null;

	const previousStatus = operation.status;
	const leaseToken = crypto.randomUUID();
	const result = await db.batch<D1ExecResult>([
		db.prepare(`
			UPDATE cms_operations
			SET
				status = 'validating',
				attempt_count = attempt_count + 1,
				worker_lease_token = ?,
				worker_lease_expires_at = datetime('now', '+${LEASE_MINUTES} minutes'),
				updated_at = datetime('now')
			WHERE id = ?
				AND status = ?
				AND (
					status = 'queued'
					OR (
						status IN ('needs_attention', 'awaiting_review')
						AND datetime(updated_at) <= datetime('now', '-${RETRY_DELAY_MINUTES} minutes')
					)
					OR (
						status IN ('validating', 'github_processing')
						AND (
							worker_lease_expires_at IS NULL
							OR datetime(worker_lease_expires_at) <= datetime('now')
						)
					)
				)
		`).bind(leaseToken, id, previousStatus),
		db.prepare(`
			INSERT INTO cms_audit_logs (
				id, actor_id, action, target_type, target_id, details_json
			)
			SELECT ?, ?, 'operation.claimed', 'operation', ?, ?
			WHERE changes() = 1
		`).bind(
			crypto.randomUUID(),
			operation.actor_id,
			id,
			JSON.stringify({ previous_status: previousStatus }),
		),
	]);
	if (changes(result[0]) !== 1) return null;
	if (changes(result[1]) !== 1) {
		throw new Error("CMS operation claim audit could not be persisted");
	}
	return { operation: { ...operation, status: "validating" }, previousStatus, leaseToken };
}

async function updateOperation(
	env: CmsPublisherEnvironment,
	operation: OperationRow,
	leaseToken: string,
	status: OperationStatus,
	details: {
		message?: string | null;
		branchName?: string;
		pullRequestNumber?: number;
		pullRequestUrl?: string;
		commitSha?: string;
		completed?: boolean;
		failureVerifiedNoSideEffects?: boolean;
	} = {},
	guard?: OperationLease,
	previousStatus?: OperationStatus,
): Promise<void> {
	if (guard) await guard.ensureLease();
	if (
		status === "failed" &&
		(!guard ||
			guard.mayHaveSideEffects ||
			guard.failedReason !== null ||
			previousStatus !== "queued" ||
			details.failureVerifiedNoSideEffects !== true)
	) {
		throw new Error("CMS operation cannot fail while GitHub side effects are possible");
	}
	const timestamp = new Date().toISOString();
	const result = await env.CMS_DB.batch<D1ExecResult>([
		env.CMS_DB.prepare(`
			UPDATE cms_operations
			SET
				status = ?,
				last_error = ?,
				branch_name = COALESCE(?, branch_name),
				pull_request_number = COALESCE(?, pull_request_number),
				pull_request_url = COALESCE(?, pull_request_url),
				commit_sha = COALESCE(?, commit_sha),
				worker_lease_token = CASE
					WHEN ? IN ('validating', 'github_processing') THEN worker_lease_token
					ELSE NULL
				END,
				worker_lease_expires_at = CASE
					WHEN ? IN ('validating', 'github_processing') THEN worker_lease_expires_at
					ELSE NULL
				END,
				updated_at = ?,
				completed_at = ?
			WHERE id = ?
				AND worker_lease_token = ?
				AND status IN ('validating', 'github_processing')
				AND datetime(worker_lease_expires_at) > datetime('now')
		`).bind(
			status,
			details.message ?? null,
			details.branchName ?? null,
			details.pullRequestNumber ?? null,
			details.pullRequestUrl ?? null,
			details.commitSha ?? null,
			status,
			status,
			timestamp,
			details.completed ? timestamp : null,
			operation.id,
			leaseToken,
		),
		env.CMS_DB.prepare(`
			INSERT INTO cms_audit_logs (
				id, actor_id, action, target_type, target_id, details_json
			)
			SELECT ?, ?, ?, 'operation', ?, ?
			WHERE changes() = 1
		`).bind(
			crypto.randomUUID(),
			operation.actor_id,
			`operation.${status}`,
			operation.id,
			JSON.stringify({
				message: details.message ?? null,
				branch_name: details.branchName ?? operation.branch_name,
				pull_request_number: details.pullRequestNumber ?? operation.pull_request_number,
				commit_sha: details.commitSha ?? null,
			}),
		),
	]);
	if (changes(result[0]) !== 1 || changes(result[1]) !== 1) {
		throw new Error("CMS operation state transition lost its lease");
	}
}

function parseSnapshot(operation: OperationRow): Promise<StoredOperation["snapshot"]> {
	return Promise.resolve().then(async () => {
		if (!operation.snapshot_json || !operation.snapshot_hash) {
			throw new PublisherError("Stored snapshot or hash is missing");
		}
		if (!/^[a-f0-9]{64}$/i.test(operation.snapshot_hash)) {
			throw new PublisherError("Stored snapshot hash has an invalid format");
		}
		const actualHash = await sha256(operation.snapshot_json);
		if (actualHash !== operation.snapshot_hash.toLowerCase()) {
			throw new PublisherError("Stored snapshot SHA-256 does not match");
		}

		let value: unknown;
		try {
			value = JSON.parse(operation.snapshot_json) as unknown;
		} catch {
			throw new PublisherError("Stored snapshot is not valid JSON");
		}
		if (!isRecord(value) || !isRecord(value.public_json) || !isRecord(value.input_versions)) {
			throw new PublisherError("Stored snapshot has an invalid structure");
		}
		const article = value.public_json as unknown as PublicArticle;
		const versions = value.input_versions as Snapshot["input_versions"];
		if (
			article.schemaVersion !== 1 ||
			(article.type !== "guide" && article.type !== "news" && article.type !== "wiki") ||
			article.id !== operation.target_id ||
			!Number.isSafeInteger(article.revision) ||
			article.revision !== operation.expected_revision_number ||
			!Array.isArray(article.body) ||
			typeof article.url !== "string" ||
			typeof article.slug !== "string" ||
			typeof article.publishedAt !== "string" ||
			typeof article.updatedAt !== "string" ||
			typeof value.github_path !== "string" ||
			typeof value.public_path !== "string" ||
			value.public_path !== article.url ||
			!isRecord(value.input_versions.draft) ||
			!isRecord(value.input_versions.article) ||
			!["draft", "published"].includes(String(value.input_versions.article.status))
		) {
			throw new PublisherError("Stored snapshot fields do not match the operation");
		}
		if (
			!Number.isSafeInteger(versions.draft.version) ||
			versions.draft.version !== operation.expected_version
		) {
			throw new PublisherError("Stored snapshot draft version does not match the operation");
		}
		const previousRevision = versions.article.publishedRevisionNumber;
		if (
			(previousRevision !== null &&
				(!Number.isSafeInteger(previousRevision) || previousRevision < 1)) ||
			(versions.article.status === "draft" && previousRevision !== null) ||
			(versions.article.status === "published" && previousRevision === null) ||
			versions.article.type !== article.type ||
			versions.article.slug !== article.slug ||
			(typeof versions.article.publicPath !== "string" &&
				versions.article.publicPath !== null) ||
			(typeof versions.article.publishedAt !== "string" &&
				versions.article.publishedAt !== null)
		) {
			throw new PublisherError("Stored snapshot article baseline is invalid");
		}
		const expectedRevision = Number(previousRevision ?? 0) + 1;
		if (expectedRevision !== article.revision) {
			throw new PublisherError("Stored snapshot revision is not the next article revision");
		}
		if (expectedPath(article) !== value.github_path) {
			throw new PublisherError("Stored snapshot GitHub path is inconsistent");
		}
		return value as unknown as Snapshot;
	});
}

function githubHeaders(token: string): HeadersInit {
	return {
		Authorization: `Bearer ${token}`,
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "yuruport-cms-publisher",
	};
}

async function githubRequest<T>(
	context: OperationContext,
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const { guard, token, fetcher } = context;
	guard.assertActive();
	if (method !== "GET") await guard.beforeWrite();
	const controller = new AbortController();
	const abortRequest = () => controller.abort();
	const timeoutMs = Math.min(
		guard.options.requestTimeoutMs,
		guard.remainingOperationMs,
	);
	const timeout = setTimeout(abortRequest, timeoutMs);
	guard.signal.addEventListener("abort", abortRequest, { once: true });
	try {
		const requestInit: RequestInit = {
			method,
			headers: {
				...githubHeaders(token),
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: controller.signal,
		};
		guard.assertDispatchAllowed(timeoutMs, method !== "GET");
		const request = fetcher(`${API_BASE}${path}`, requestInit);
		const boundedResponse = await waitForRequest(
			request,
			controller,
			guard.signal,
			timeoutMs,
			() => new PublisherError(
				`GitHub ${method} request timed out`,
				method === "GET" ? "definite" : "unknown",
			),
		);
		if (!boundedResponse.ok) {
			throw new PublisherError(
				`GitHub ${method} request failed with HTTP ${boundedResponse.status}`,
				method === "GET" ? "definite" : "unknown",
			);
		}
		const result = await waitForRequest(
			boundedResponse.json() as Promise<T>,
			controller,
			guard.signal,
			timeoutMs,
			() => new PublisherError(
				`GitHub ${method} response timed out`,
				method === "GET" ? "definite" : "unknown",
			),
		);
		guard.assertActive();
		return result;
	} catch (error) {
		if (error instanceof PublisherError) throw error;
		throw new PublisherError(
			guard.failedReason ??
				`GitHub ${method} request outcome is unknown`,
			method === "GET" ? "definite" : "unknown",
		);
	} finally {
		clearTimeout(timeout);
		guard.signal.removeEventListener("abort", abortRequest);
	}
}

async function readFile(
	context: OperationContext,
	path: string,
	branch: string,
): Promise<GitHubFileState> {
	const { guard, token, fetcher } = context;
	guard.assertActive();
	const encoded = encodedPath(path);
	const controller = new AbortController();
	const abortRequest = () => controller.abort();
	const timeoutMs = Math.min(
		guard.options.requestTimeoutMs,
		guard.remainingOperationMs,
	);
	const timeout = setTimeout(abortRequest, timeoutMs);
	guard.signal.addEventListener("abort", abortRequest, { once: true });
	let file: {
		type?: string;
		path?: string;
		sha?: string;
		encoding?: string;
		content?: string;
	};
	try {
		const requestInit: RequestInit = {
			method: "GET",
			headers: githubHeaders(token),
			signal: controller.signal,
		};
		guard.assertDispatchAllowed(timeoutMs, false);
		const request = fetcher(
			`${API_BASE}/contents/${encoded}?ref=${encodeURIComponent(branch)}`,
			requestInit,
		);
		const response = await waitForRequest(
			request,
			controller,
			guard.signal,
			timeoutMs,
			() =>
			new PublisherError("GitHub file lookup timed out"));
		if (response.status === 404) {
			guard.assertActive();
			return { exists: false };
		}
		if (!response.ok) {
			throw new PublisherError(`GitHub file lookup failed with HTTP ${response.status}`);
		}
		file = await waitForRequest(
			response.json() as Promise<typeof file>,
			controller,
			guard.signal,
			timeoutMs,
			() => new PublisherError("GitHub file response timed out"),
		);
		guard.assertActive();
	} catch (error) {
		if (error instanceof PublisherError) throw error;
		throw new PublisherError(
			guard.failedReason ?? "GitHub file lookup failed",
		);
	} finally {
		clearTimeout(timeout);
		guard.signal.removeEventListener("abort", abortRequest);
	}
	if (
		file.type !== "file" ||
		file.path !== path ||
		typeof file.sha !== "string" ||
		file.encoding !== "base64" ||
		typeof file.content !== "string"
	) {
		throw new PublisherError("GitHub returned an incomplete file response");
	}
	let text: string;
	try {
		text = decodeBase64(file.content);
	} catch {
		throw new PublisherError("GitHub file content is not valid UTF-8");
	}
	let value: unknown;
	try {
		value = JSON.parse(text) as unknown;
	} catch {
		throw new PublisherError("Current GitHub file is not valid JSON");
	}
	return { exists: true, sha: file.sha, text, value };
}

function fileMatches(file: GitHubFileState, article: PublicArticle): boolean {
	return file.exists &&
		canonicalJson(file.value) === canonicalJson(article);
}

async function hasExpectedPreviousRevision(
	env: CmsPublisherEnvironment,
	operation: StoredOperation,
	file: GitHubFileState,
): Promise<boolean> {
	const { snapshot } = operation;
	const previousRevision =
		snapshot.input_versions.article.publishedRevisionNumber;
	if (previousRevision === null) return !file.exists;
	if (!file.exists || !isRecord(file.value)) return false;
	const previous = await env.CMS_DB.prepare(`
		SELECT public_json
		FROM cms_revisions
		WHERE article_id = ? AND revision_number = ?
		LIMIT 1
	`).bind(operation.target_id, previousRevision).first<{ public_json: string | null }>();
	if (!previous?.public_json) return false;
	let publishedJson: unknown;
	try {
		publishedJson = JSON.parse(previous.public_json) as unknown;
	} catch {
		throw new PublisherError("Previous CMS revision is not valid JSON", "unknown");
	}
	return canonicalJson(file.value) === canonicalJson(publishedJson);
}

async function getMainCommit(context: OperationContext): Promise<string> {
	const branch = await githubRequest<{ commit?: { sha?: string } }>(
		context,
		"GET",
		`/branches/${encodeURIComponent(BASE_BRANCH)}`,
	);
	if (!branch.commit?.sha) {
		throw new PublisherError("GitHub main branch did not return a commit SHA");
	}
	return branch.commit.sha;
}

async function writeFile(
	context: OperationContext,
	path: string,
	branch: string,
	file: GitHubFileState,
	article: PublicArticle,
	message: string,
): Promise<string> {
	const response = await githubRequest<GitHubCommitResponse>(
		context,
		"PUT",
		`/contents/${encodedPath(path)}`,
		{
			message,
			content: encodeBase64(`${JSON.stringify(article, null, 2)}\n`),
			branch,
			...(file.exists ? { sha: file.sha } : {}),
		},
	);
	const commitSha = response.commit?.sha;
	if (typeof commitSha !== "string" || !response.content?.sha) {
		throw new PublisherError(
			"GitHub write may have succeeded but did not return a commit SHA",
			"unknown",
		);
	}
	return commitSha;
}

async function finalizePublication(
	context: OperationContext,
	operation: StoredOperation,
	commitSha: string,
): Promise<void> {
	const { env, guard, leaseToken } = context;
	await guard.ensureLease();
	const { snapshot, snapshotHash } = operation;
	const article = snapshot.public_json;
	const input = snapshot.input_versions.article;
	const result = await env.CMS_DB.batch<D1ExecResult>([
		env.CMS_DB.prepare(`
			UPDATE cms_operations
			SET
				status = 'finalizing',
				updated_at = ?
			WHERE id = ?
				AND status = 'github_processing'
				AND worker_lease_token = ?
				AND datetime(worker_lease_expires_at) >
					datetime('now', '+${guard.options.leaseSafetySeconds} seconds')
				AND EXISTS (
					SELECT 1 FROM cms_articles
					WHERE id = ?
						AND status = ?
						AND published_revision_number IS ?
						AND public_path IS ?
						AND published_at IS ?
						AND type = ?
						AND slug = ?
				)
				AND NOT EXISTS (
					SELECT 1 FROM cms_revisions
					WHERE article_id = ? AND revision_number = ?
				)
				AND NOT EXISTS (
					SELECT 1 FROM cms_revisions
					WHERE article_id = ? AND operation_id = ?
				)
				AND NOT EXISTS (
					SELECT 1 FROM cms_audit_logs
					WHERE action = 'operation.succeeded'
						AND target_type = 'operation'
						AND target_id = ?
				)
		`).bind(
			new Date().toISOString(),
			operation.id,
			leaseToken,
			operation.target_id,
			input.status,
			input.publishedRevisionNumber,
			input.publicPath,
			input.publishedAt,
			input.type,
			input.slug,
			operation.target_id,
			article.revision,
			operation.target_id,
			operation.id,
			operation.id,
		),
		// The first statement validates the lease and locks the operation state for this atomic batch.
		env.CMS_DB.prepare(`
			UPDATE cms_articles
			SET
				status = 'published',
				published_at = ?,
				published_commit_sha = ?,
				public_path = ?,
				public_updated_at = ?,
				published_revision_number = ?
			WHERE changes() = 1
				AND id = ?
				AND status = ?
				AND published_revision_number IS ?
				AND public_path IS ?
				AND published_at IS ?
				AND type = ?
				AND slug = ?
				AND EXISTS (
					SELECT 1 FROM cms_operations
					WHERE id = ? AND status = 'finalizing'
						AND worker_lease_token = ?
				)
		`).bind(
			article.publishedAt,
			commitSha,
			snapshot.public_path,
			article.updatedAt,
			article.revision,
			operation.target_id,
			input.status,
			input.publishedRevisionNumber,
			input.publicPath,
			input.publishedAt,
			input.type,
			input.slug,
			operation.id,
			leaseToken,
		),
		env.CMS_DB.prepare(`
			INSERT INTO cms_revisions (
				id, article_id, operation_id, revision_number, content_json,
				commit_sha, published_at, created_by, public_json, public_path,
				snapshot_hash
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE changes() = 1
				AND EXISTS (
					SELECT 1 FROM cms_operations
					WHERE id = ? AND status = 'finalizing'
						AND worker_lease_token = ?
				)
		`).bind(
			crypto.randomUUID(),
			operation.target_id,
			operation.id,
			article.revision,
			JSON.stringify(article.body),
			commitSha,
			article.publishedAt,
			operation.actor_id,
			JSON.stringify(article),
			snapshot.public_path,
			snapshotHash,
			operation.id,
			leaseToken,
		),
		env.CMS_DB.prepare(`
			INSERT INTO cms_audit_logs (
				id, actor_id, action, target_type, target_id, details_json
			)
			SELECT ?, ?, 'operation.succeeded', 'operation', ?, ?
			WHERE changes() = 1
				AND EXISTS (
					SELECT 1 FROM cms_operations
					WHERE id = ? AND status = 'finalizing'
						AND worker_lease_token = ?
				)
		`).bind(
			crypto.randomUUID(),
			operation.actor_id,
			operation.id,
			JSON.stringify({
				revision: article.revision,
				commit_sha: commitSha,
				snapshot_hash: snapshotHash,
			}),
			operation.id,
			leaseToken,
		),
		env.CMS_DB.prepare(`
			UPDATE cms_operations
			SET
				status = 'succeeded',
				commit_sha = ?,
				last_error = NULL,
				worker_lease_token = NULL,
				worker_lease_expires_at = NULL,
				updated_at = ?,
				completed_at = ?
			WHERE id = ?
				AND status = 'finalizing'
				AND worker_lease_token = ?
				AND changes() = 1
		`).bind(
			commitSha,
			new Date().toISOString(),
			new Date().toISOString(),
			operation.id,
			leaseToken,
		),
		env.CMS_DB.prepare(`
			INSERT INTO cms_audit_logs (
				id, actor_id, action, target_type, target_id
			)
			SELECT ?, NULL, 'publisher.finalization_guard', 'operation', ?
			WHERE changes() = 0
		`).bind(
			crypto.randomUUID(),
			operation.id,
		),
	]);
	if (
		changes(result[0]) !== 1 ||
		changes(result[1]) !== 1 ||
		changes(result[2]) !== 1 ||
		changes(result[3]) !== 1 ||
		changes(result[4]) !== 1 ||
		changes(result[5]) !== 0
	) {
		throw new PublisherError(
			"GitHub publication succeeded but CMS revision finalization needs attention",
			"unknown",
		);
	}
}

async function readMainFile(
	context: OperationContext,
	snapshot: Snapshot,
): Promise<GitHubFileState> {
	return readFile(context, snapshot.github_path, BASE_BRANCH);
}

async function publishMainBranch(
	context: OperationContext,
	operation: StoredOperation,
): Promise<void> {
	const { env } = context;
	const { snapshot } = operation;
	const article = snapshot.public_json;
	const existing = await readMainFile(context, snapshot);
	if (fileMatches(existing, article)) {
		let commitSha: string;
		try {
			commitSha = await getMainCommit(context);
		} catch {
			throw new PublisherError(
				"GitHub main contains the snapshot but its commit could not be confirmed",
				"unknown",
			);
		}
		await finalizePublication(
			context,
			operation,
			commitSha,
		);
		return;
	}
	if (!await hasExpectedPreviousRevision(env, operation, existing)) {
		throw new PublisherError(
			"GitHub main has a different revision; refusing to overwrite it",
		);
	}

	const commitSha = await writeFile(
		context,
		snapshot.github_path,
		BASE_BRANCH,
		existing,
		article,
		`cms: publish ${article.type} ${article.slug} (revision ${article.revision})`,
	);
	let confirmed: GitHubFileState;
	try {
		confirmed = await readMainFile(context, snapshot);
	} catch {
		throw new PublisherError(
			"GitHub write may have succeeded but its result could not be verified",
			"unknown",
		);
	}
	if (!fileMatches(confirmed, article)) {
		throw new PublisherError(
			"GitHub write response was successful but main does not contain the snapshot",
			"unknown",
		);
	}
	await finalizePublication(context, operation, commitSha);
}

async function findPullRequests(
	context: OperationContext,
	branchName: string,
): Promise<PullRequest[]> {
	const head = encodeURIComponent(`${OWNER}:${branchName}`);
	const response = await githubRequest<PullRequest[]>(
		context,
		"GET",
		`/pulls?state=all&head=${head}&base=${encodeURIComponent(BASE_BRANCH)}`,
	);
	if (!Array.isArray(response)) {
		throw new PublisherError("GitHub pull request lookup returned an invalid response");
	}
	return response;
}

async function closePullRequest(
	context: OperationContext,
	pr: PullRequest,
): Promise<void> {
	let response: PullRequest;
	try {
		response = await githubRequest<PullRequest>(
			context,
			"PATCH",
			`/pulls/${pr.number}`,
			{ state: "closed" },
		);
	} catch {
		throw new PublisherError(
			"Wiki pull request close outcome could not be confirmed",
			"unknown",
		);
	}
	if (response.state !== "closed") {
		throw new PublisherError(
			"Stale Wiki pull request could not be confirmed closed",
			"unknown",
		);
	}
}

async function readBranch(
	context: OperationContext,
	branchName: string,
): Promise<{ exists: boolean; sha?: string }> {
	try {
		const branch = await githubRequest<{ commit?: { sha?: string } }>(
			context,
			"GET",
			`/branches/${encodeURIComponent(branchName)}`,
		);
		if (!branch.commit?.sha) {
			throw new PublisherError("GitHub branch did not return a commit SHA");
		}
		return { exists: true, sha: branch.commit.sha };
	} catch (error) {
		if (error instanceof PublisherError && error.message === "GitHub GET request failed with HTTP 404") {
			return { exists: false };
		}
		throw error;
	}
}

function validatePullRequest(pr: PullRequest, branchName: string): void {
	if (
		!Number.isSafeInteger(pr.number) ||
		typeof pr.html_url !== "string" ||
		pr.head?.ref !== branchName ||
		pr.base?.ref !== BASE_BRANCH ||
		(pr.state !== "open" && pr.state !== "closed")
	) {
		throw new PublisherError("GitHub pull request metadata does not match the CMS operation");
	}
}

async function trackReview(
	context: OperationContext,
	operation: StoredOperation,
	branchName: string,
	pr: PullRequest,
): Promise<void> {
	await updateOperation(
		context.env,
		operation,
		context.leaseToken,
		"awaiting_review",
		{
		branchName,
		pullRequestNumber: pr.number,
		pullRequestUrl: pr.html_url,
		},
		context.guard,
	);
}

async function publishWiki(
	context: OperationContext,
	operation: StoredOperation,
): Promise<void> {
	const { env, guard, leaseToken } = context;
	const { snapshot } = operation;
	const article = snapshot.public_json;
	const branchName = `cms/publish/${operation.id}`;
	const pullRequests = await findPullRequests(context, branchName);
	if (pullRequests.length > 1) {
		guard.markSideEffectsPossible();
		throw new PublisherError("Multiple pull requests exist for the CMS operation");
	}

	if (pullRequests.length === 1) {
		guard.markSideEffectsPossible();
		const pr = pullRequests[0];
		try {
			validatePullRequest(pr, branchName);
		} catch {
			throw new PublisherError(
				"GitHub created a pull request but returned unexpected metadata",
				"unknown",
			);
		}
		if (pr.merged) {
			const mainFile = await readMainFile(context, snapshot);
			if (!fileMatches(mainFile, article)) {
				throw new PublisherError(
					"Wiki pull request is merged but main does not match its snapshot",
					"unknown",
				);
			}
			await finalizePublication(
				context,
				operation,
				pr.merge_commit_sha || await getMainCommit(context),
			);
			return;
		}
		if (pr.state === "closed") {
			await updateOperation(env, operation, leaseToken, "needs_attention", {
				message: "Wiki pull request was closed without merging",
				branchName,
				pullRequestNumber: pr.number,
				pullRequestUrl: pr.html_url,
			}, guard);
			return;
		}
		const mainFile = await readMainFile(context, snapshot);
		if (fileMatches(mainFile, article)) {
			await closePullRequest(context, pr);
			let mainSha: string;
			try {
				mainSha = await getMainCommit(context);
			} catch {
				throw new PublisherError(
					"Wiki snapshot is on main but its commit could not be confirmed",
					"unknown",
				);
			}
			await finalizePublication(context, operation, mainSha);
			return;
		}
		if (!await hasExpectedPreviousRevision(env, operation, mainFile)) {
			await closePullRequest(context, pr);
			await updateOperation(env, operation, leaseToken, "needs_attention", {
				message: "GitHub main advanced while the Wiki pull request awaited review",
				branchName,
				pullRequestNumber: pr.number,
				pullRequestUrl: pr.html_url,
			}, guard);
			return;
		}
		const branchFile = await readFile(
			context,
			snapshot.github_path,
			branchName,
		);
		if (!fileMatches(branchFile, article)) {
			await closePullRequest(context, pr);
			await updateOperation(env, operation, leaseToken, "needs_attention", {
				message: "Wiki pull request branch differs from the stored snapshot",
				branchName,
				pullRequestNumber: pr.number,
				pullRequestUrl: pr.html_url,
			}, guard);
			return;
		}
		await trackReview(context, operation, branchName, pr);
		return;
	}

	const mainFile = await readMainFile(context, snapshot);
	if (fileMatches(mainFile, article)) {
		guard.markSideEffectsPossible();
		throw new PublisherError(
			"Wiki snapshot is on main without its operation pull request; manual review is required",
			"unknown",
		);
	}
	if (!await hasExpectedPreviousRevision(env, operation, mainFile)) {
		throw new PublisherError(
			"GitHub main has a different Wiki revision; refusing to create a stale pull request",
		);
	}

	const mainSha = await getMainCommit(context);
	let branch = await readBranch(context, branchName);
	if (branch.exists) guard.markSideEffectsPossible();
	if (!branch.exists) {
		try {
			await githubRequest(
				context,
				"POST",
				"/git/refs",
				{ ref: `refs/heads/${branchName}`, sha: mainSha },
			);
		} catch (error) {
			const afterCreate = await readBranch(context, branchName);
			if (afterCreate.exists) guard.markSideEffectsPossible();
			if (!afterCreate.exists) throw error;
		}
		branch = await readBranch(context, branchName);
		if (branch.exists) guard.markSideEffectsPossible();
	}
	if (!branch.exists) {
		throw new PublisherError("CMS Wiki branch could not be confirmed", "unknown");
	}

	let branchFile = await readFile(
		context,
		snapshot.github_path,
		branchName,
	);
	if (!fileMatches(branchFile, article)) {
		if (!await hasExpectedPreviousRevision(env, operation, branchFile)) {
			throw new PublisherError(
				"CMS Wiki branch contains a different revision; refusing to overwrite it",
				"unknown",
			);
		}
		await writeFile(
			context,
			snapshot.github_path,
			branchName,
			branchFile,
			article,
			`cms: prepare Wiki ${article.slug} (revision ${article.revision})`,
		);
		branchFile = await readFile(
			context,
			snapshot.github_path,
			branchName,
		);
		if (!fileMatches(branchFile, article)) {
			throw new PublisherError(
				"Wiki branch write could not be confirmed",
				"unknown",
			);
		}
	}

	const latestMainFile = await readMainFile(context, snapshot);
	if (!await hasExpectedPreviousRevision(env, operation, latestMainFile)) {
		throw new PublisherError(
			"GitHub main advanced while preparing the Wiki pull request",
		);
	}

	const pr = await githubRequest<PullRequest>(
		context,
		"POST",
		"/pulls",
		{
			title: `CMS: ${article.title}`,
			head: branchName,
			base: BASE_BRANCH,
			body: `CMS publication operation ${operation.id}\n\nSnapshot SHA-256: ${operation.snapshot_hash}`,
		},
	);
	try {
		validatePullRequest(pr, branchName);
	} catch {
		throw new PublisherError(
			"GitHub created a pull request but returned unexpected metadata",
			"unknown",
		);
	}
	if (pr.merged || pr.state !== "open") {
		throw new PublisherError(
			"New Wiki pull request did not remain open for review",
			"unknown",
		);
	}
	let postCreationMain: GitHubFileState;
	try {
		postCreationMain = await readMainFile(context, snapshot);
	} catch {
		throw new PublisherError(
			"Wiki pull request was created but main could not be rechecked",
			"unknown",
		);
	}
	if (fileMatches(postCreationMain, article)) {
		await closePullRequest(context, pr);
		let mainSha: string;
		try {
			mainSha = await getMainCommit(context);
		} catch {
			throw new PublisherError(
				"Wiki snapshot is on main but its commit could not be confirmed",
				"unknown",
			);
		}
		await finalizePublication(
			context,
			operation,
			mainSha,
		);
		return;
	}
	if (!await hasExpectedPreviousRevision(env, operation, postCreationMain)) {
		await closePullRequest(context, pr);
		await updateOperation(env, operation, leaseToken, "needs_attention", {
			message: "GitHub main advanced as the Wiki pull request was created",
			branchName,
			pullRequestNumber: pr.number,
			pullRequestUrl: pr.html_url,
		}, guard);
		return;
	}
	await trackReview(context, operation, branchName, pr);
}

async function processClaimedOperation(
	env: CmsPublisherEnvironment,
	claim: { operation: OperationRow; previousStatus: OperationStatus; leaseToken: string },
	fetcher: typeof fetch,
	options: ResolvedPublisherOptions,
): Promise<void> {
	const { operation, previousStatus, leaseToken } = claim;
	const guard = new OperationLease(
		env,
		operation.id,
		leaseToken,
		previousStatus,
		options,
	);
	const context: OperationContext = {
		env,
		guard,
		leaseToken,
		token: env.GITHUB_TOKEN,
		fetcher,
	};
	let stored: StoredOperation | null = null;
	try {
		await guard.initialize();
		const snapshot = await parseSnapshot(operation);
		stored = {
			...operation,
			snapshot,
			snapshotHash: operation.snapshot_hash!,
		};
		if (!env.GITHUB_TOKEN) {
			throw new PublisherError("GITHUB_TOKEN is not configured");
		}
		await updateOperation(
			env,
			operation,
			leaseToken,
			"github_processing",
			{},
			guard,
		);
		if (snapshot.public_json.type === "wiki") {
			await publishWiki(context, stored);
		} else {
			await publishMainBranch(context, stored);
		}
	} catch (error) {
		const message = error instanceof Error
			? error.message.slice(0, 1000)
			: "CMS publication failed with an unknown error";
		const definitelyNotPublished =
			error instanceof PublisherError &&
			error.certainty === "definite" &&
			previousStatus === "queued" &&
			!guard.mayHaveSideEffects &&
			guard.failedReason === null;
		await updateOperation(
			env,
			operation,
			leaseToken,
			definitelyNotPublished ? "failed" : "needs_attention",
			{
				message,
				...(stored?.snapshot.public_json.type === "wiki"
					? { branchName: `cms/publish/${operation.id}` }
					: {}),
				completed: definitelyNotPublished,
				failureVerifiedNoSideEffects: definitelyNotPublished,
			},
			guard,
			previousStatus,
		);
	} finally {
		guard.stop();
	}
}

export async function processCmsOperation(
	env: CmsPublisherEnvironment,
	id: string,
	fetcher: typeof fetch = fetch,
	options: CmsPublisherOptions = {},
): Promise<boolean> {
	const resolvedOptions = resolveOptions(options);
	const claim = await claimOperation(env, id);
	if (!claim) return false;
	await processClaimedOperation(env, claim, fetcher, resolvedOptions);
	return true;
}

export async function runCmsPublisher(
	env: CmsPublisherEnvironment,
	fetcher: typeof fetch = fetch,
	options: CmsPublisherOptions = {},
): Promise<void> {
	const due = await env.CMS_DB.prepare(`
		SELECT id
		FROM cms_operations
		WHERE type = 'publish_snapshot'
			AND (
				status = 'queued'
				OR (
					status IN ('needs_attention', 'awaiting_review')
					AND datetime(updated_at) <= datetime('now', '-${RETRY_DELAY_MINUTES} minutes')
				)
				OR (
					status IN ('validating', 'github_processing')
					AND (
						worker_lease_expires_at IS NULL
						OR datetime(worker_lease_expires_at) <= datetime('now')
					)
				)
			)
		ORDER BY updated_at ASC
		LIMIT ?
	`).bind(MAX_OPERATIONS_PER_TICK).all<{ id: string }>();
	if (!due.success) {
		throw new Error("CMS publisher could not query queued operations");
	}
	for (const item of due.results) {
		await processCmsOperation(env, item.id, fetcher, options);
	}
}
