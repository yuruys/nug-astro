import type { CmsUser } from "../../_auth";
import {
	canManageArticleType,
	isValidArticleId,
	readJsonObject,
} from "../../_articles";
import type { CmsArticleType, CmsArticleStatus } from "../../_articles";
import { withCmsApi } from "../../_handler";
import {
	CmsPublicDataError,
	generateCmsPublicJsonFromDatabase,
} from "../../_public-data";
import type {
	CmsPublicDataResult,
	CmsPublicInputVersions,
} from "../../_public-data";
import { getCmsDatabase } from "../../../../../src/lib/cms/db";
import { errorResponse, successResponse } from "../../_response";

interface ArticleRow {
	id: string;
	type: CmsArticleType;
	status: CmsArticleStatus;
	slug: string;
	published_at: string | null;
	published_revision_number: number | null;
}

interface OperationRow {
	id: string;
	target_id: string;
	actor_id: string;
	type: string;
	status: string;
	idempotency_key: string;
	expected_version: number | null;
	expected_revision_number: number | null;
	snapshot_json: string | null;
	snapshot_hash: string | null;
	created_at: string;
	updated_at?: string;
	pull_request_number?: number | null;
	pull_request_url?: string | null;
	last_error?: string | null;
	completed_at?: string | null;
}

interface OperationStatusRow {
	id: string;
	status: string;
	expected_version: number | null;
	expected_revision_number: number | null;
	pull_request_number: number | null;
	pull_request_url: string | null;
	last_error: string | null;
	created_at: string;
	updated_at: string;
	completed_at: string | null;
}

interface D1ExecResult {
	meta?: {
		changes?: number;
	};
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const ACTIVE_OPERATION_STATUSES = [
	"queued",
	"validating",
	"preparing",
	"github_processing",
	"awaiting_review",
	"merging",
	"deploying",
	"finalizing",
	"needs_attention",
] as const;

function getArticleId(value: string | string[] | undefined): string | null {
	const articleId = Array.isArray(value) ? value[0] : value;
	return typeof articleId === "string" && articleId.length > 0
		? articleId
		: null;
}

function hasOnlyAllowedKeys(body: Record<string, unknown>): boolean {
	return Object.keys(body).every((key) =>
		key === "expected_version" || key === "lock_token"
	);
}

async function hashSha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function findOperation(
	db: D1Database,
	idempotencyKey: string,
): Promise<OperationRow | null> {
	return db.prepare(`
		SELECT
			id, target_id, actor_id, type, status, idempotency_key,
			expected_version, expected_revision_number, snapshot_json,
			snapshot_hash, created_at
		FROM cms_operations
		WHERE idempotency_key = ?
		LIMIT 1
	`).bind(idempotencyKey).first<OperationRow>();
}

async function operationResponse(
	operation: OperationRow,
	replayed: boolean,
): Promise<Response> {
	if (!operation.snapshot_json || !operation.snapshot_hash) {
		return errorResponse("保存済みスナップショットを確認できません。", 409);
	}
	const actualHash = await hashSha256(operation.snapshot_json);
	if (actualHash !== operation.snapshot_hash) {
		return errorResponse("保存済みスナップショットの整合性を確認できません。", 409);
	}

	let snapshot: unknown;
	try {
		snapshot = JSON.parse(operation.snapshot_json) as unknown;
	} catch {
		return errorResponse("保存済みスナップショットを確認できません。", 409);
	}

	return successResponse({
		operation: {
			id: operation.id,
			type: operation.type,
			status: operation.status,
			expected_version: operation.expected_version,
			expected_revision_number: operation.expected_revision_number,
			created_at: operation.created_at,
		},
		snapshot,
		snapshot_hash: operation.snapshot_hash,
		replayed,
	}, replayed ? 200 : 201);
}

function versionsMatch(
	first: CmsPublicInputVersions,
	second: CmsPublicInputVersions,
): boolean {
	return JSON.stringify(first) === JSON.stringify(second);
}

function snapshotsMatch(
	first: CmsPublicDataResult,
	second: CmsPublicDataResult,
): boolean {
	return (
		versionsMatch(first.inputVersions, second.inputVersions) &&
		first.githubPath === second.githubPath &&
		JSON.stringify(first.publicJson) === JSON.stringify(second.publicJson)
	);
}

async function getAuthorizedArticle(
	db: D1Database,
	articleId: string,
	user: CmsUser,
): Promise<ArticleRow | Response> {
	const article = await db.prepare(`
		SELECT id, type, status, slug, published_at, published_revision_number
		FROM cms_articles
		WHERE id = ?
		LIMIT 1
	`).bind(articleId).first<ArticleRow>();

	if (!article) {
		return errorResponse("記事が見つかりません。", 404);
	}
	if (!canManageArticleType(user, article.type)) {
		return errorResponse("この記事を公開する権限がありません。", 403);
	}
	return article;
}

function isResponse(value: ArticleRow | Response): value is Response {
	return value instanceof Response;
}

async function createSnapshot(
	context: Parameters<PagesFunction<Env>>[0],
	user: CmsUser,
): Promise<Response> {
	const articleId = getArticleId(context.params.id);
	if (!articleId) {
		return errorResponse("記事IDが指定されていません。", 400);
	}
	if (!isValidArticleId(articleId)) {
		return errorResponse("記事IDが不正です。", 400);
	}

	const idempotencyKey = context.request.headers.get("Idempotency-Key");
	if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
		return errorResponse("有効なIdempotency-Keyヘッダーが必要です。", 400);
	}

	const body = await readJsonObject(context.request);
	if (!body || !hasOnlyAllowedKeys(body)) {
		return errorResponse("リクエストJSONまたは項目が不正です。", 400);
	}
	if (
		!Number.isSafeInteger(body.expected_version) ||
		(body.expected_version as number) < 1
	) {
		return errorResponse("下書きのversionを指定してください。", 400);
	}
	const expectedVersion = body.expected_version as number;

	const db = getCmsDatabase(context.env);
	const authorized = await getAuthorizedArticle(db, articleId, user);
	if (isResponse(authorized)) {
		return authorized;
	}

	const priorOperation = await findOperation(db, idempotencyKey);
	if (priorOperation) {
		if (
			priorOperation.target_id !== articleId ||
			priorOperation.actor_id !== user.id ||
			priorOperation.expected_version !== expectedVersion ||
			priorOperation.type !== "publish_snapshot"
		) {
			return errorResponse(
				"Idempotency-Keyは異なる記事または入力で既に使用されています。",
				409,
			);
		}
		return operationResponse(priorOperation, true);
	}

	if (authorized.status !== "draft" && authorized.status !== "published") {
		return errorResponse("この記事の状態では公開スナップショットを作成できません。", 409);
	}

	const activeOperation = await db.prepare(`
		SELECT id
		FROM cms_operations
		WHERE target_id = ?
			AND type = 'publish_snapshot'
			AND status IN (${ACTIVE_OPERATION_STATUSES.map(() => "?").join(", ")})
		LIMIT 1
	`).bind(articleId, ...ACTIVE_OPERATION_STATUSES).first<{ id: string }>();
	if (activeOperation) {
		return errorResponse("この記事には処理中の公開スナップショットがあります。", 409);
	}

	if (
		typeof body.lock_token !== "string" ||
		!/^[a-f0-9]{64}$/i.test(body.lock_token)
	) {
		return errorResponse("有効な編集ロックトークンを指定してください。", 400);
	}
	const lockTokenHash = await hashSha256(body.lock_token);
	const lock = await db.prepare(`
		SELECT 1 AS active
		FROM cms_edit_locks
		WHERE article_id = ?
			AND user_id = ?
			AND token_hash = ?
			AND datetime(expires_at) > datetime('now')
		LIMIT 1
	`).bind(articleId, user.id, lockTokenHash).first<{ active: number }>();
	if (!lock) {
		return errorResponse("有効な編集ロックがありません。ロックを再取得してください。", 409);
	}

	if (
		authorized.status === "published" &&
		authorized.published_at === null
	) {
		return errorResponse("公開日時を確認できないため処理できません。", 409);
	}

	const timestamp = new Date().toISOString();
	const [revisionRow, publishedRevisionRow, operationRevisionRow] = await Promise.all([
		db.prepare(`
			SELECT MAX(revision_number) AS revision_number
			FROM cms_revisions
			WHERE article_id = ?
		`).bind(articleId).first<{ revision_number: number | null }>(),
		db.prepare(`
			SELECT published_revision_number AS revision_number
			FROM cms_articles
			WHERE id = ?
			LIMIT 1
		`).bind(articleId).first<{ revision_number: number | null }>(),
		db.prepare(`
			SELECT MAX(expected_revision_number) AS revision_number
			FROM cms_operations
			WHERE target_id = ?
				AND type = 'publish_snapshot'
				AND status NOT IN ('failed', 'canceled')
		`).bind(articleId).first<{ revision_number: number | null }>(),
	]);
	const revision = authorized.status === "draft"
		? 1
		: Math.max(
			revisionRow?.revision_number ?? 0,
			publishedRevisionRow?.revision_number ?? 0,
			operationRevisionRow?.revision_number ?? 0,
		) + 1;
	const publishedAt = authorized.status === "draft"
		? timestamp
		: authorized.published_at!;

	const publication = {
		revision,
		publishedAt,
		updatedAt: timestamp,
		allowUnsetPublicPath: true,
	};

	let generated: CmsPublicDataResult;
	let confirmed: CmsPublicDataResult;
	try {
		generated = await generateCmsPublicJsonFromDatabase(
			context.env,
			articleId,
			new URL(context.request.url).origin,
			publication,
		);
		if (
			generated.inputVersions.draft.version !== expectedVersion ||
			generated.inputVersions.article.status !== authorized.status
		) {
			return errorResponse("記事または下書きが更新されています。再読み込みしてください。", 409);
		}
		confirmed = await generateCmsPublicJsonFromDatabase(
			context.env,
			articleId,
			new URL(context.request.url).origin,
			publication,
		);
	} catch (error) {
		if (error instanceof CmsPublicDataError) {
			console.error("CMS publication snapshot validation failed", {
				articleId,
				type: authorized.type,
				reason: error.message,
			});
			return errorResponse(`公開可能な記事データを確認できません。${error.message}`, 422);
		}
		throw error;
	}
	if (!snapshotsMatch(generated, confirmed)) {
		return errorResponse("スナップショット生成中に記事または分類情報が更新されました。", 409);
	}

	const snapshot = {
		public_json: generated.publicJson,
		github_path: generated.githubPath,
		public_path: generated.publicJson.url,
		input_versions: generated.inputVersions,
	};
	const snapshotJson = JSON.stringify(snapshot);
	const snapshotHash = await hashSha256(snapshotJson);
	const operationId = crypto.randomUUID();
	const auditId = crypto.randomUUID();
	const activeStatuses = ACTIVE_OPERATION_STATUSES;

	let results: D1ExecResult[];
	try {
		results = await db.batch<D1ExecResult>([
			db.prepare(`
				INSERT INTO cms_operations (
					id, type, target_id, actor_id, status, idempotency_key,
					snapshot_json, snapshot_hash, expected_version,
					expected_revision_number
				)
				SELECT
					?, 'publish_snapshot', ?, ?, 'queued', ?,
					?, ?, ?, ?
				WHERE EXISTS (
					SELECT 1
					FROM cms_articles AS article
					INNER JOIN cms_drafts AS draft
						ON draft.article_id = article.id
					WHERE article.id = ?
						AND article.type = ?
						AND article.status = ?
						AND article.slug = ?
						AND article.updated_at = ?
						AND article.published_at IS ?
						AND article.published_revision_number IS ?
						AND article.public_path IS ?
						AND article.server_id IS ?
						AND article.wiki_path IS ?
						AND article.parent_path IS ?
						AND article.sort_order = ?
						AND draft.version = ?
						AND draft.category_id IS ?
						AND EXISTS (
							SELECT 1
							FROM cms_edit_locks AS lock
							WHERE lock.article_id = article.id
								AND lock.user_id = ?
								AND lock.token_hash = ?
								AND datetime(lock.expires_at) > datetime('now')
						)
						AND (
							? IS NULL
							OR EXISTS (
								SELECT 1
								FROM cms_categories AS category
								WHERE category.id = ?
									AND category.version = ?
									AND category.deleted_at IS NULL
							)
						)
						AND NOT EXISTS (
							SELECT 1
							FROM json_each(?) AS selected_tag
							LEFT JOIN cms_tags AS tag
								ON tag.id = json_extract(selected_tag.value, '$.id')
							WHERE tag.id IS NULL
								OR tag.version != json_extract(selected_tag.value, '$.version')
								OR tag.deleted_at IS NOT NULL
						)
						AND NOT EXISTS (
							SELECT 1
							FROM cms_operations AS active_operation
							WHERE active_operation.target_id = article.id
								AND active_operation.type = 'publish_snapshot'
								AND active_operation.status IN (${activeStatuses.map(() => "?").join(", ")})
						)
						AND NOT EXISTS (
							SELECT 1
							FROM cms_articles AS other_article
							WHERE other_article.public_path = ?
								AND other_article.id <> article.id
						)
						AND NOT EXISTS (
							SELECT 1
							FROM cms_operations AS reserved_operation
							WHERE reserved_operation.type = 'publish_snapshot'
								AND reserved_operation.target_id <> article.id
								AND reserved_operation.status NOT IN ('failed', 'canceled')
								AND CASE
									WHEN json_valid(reserved_operation.snapshot_json)
									THEN json_extract(
										reserved_operation.snapshot_json,
										'$.public_path'
									)
									ELSE NULL
								END = ?
						)
				)
			`).bind(
				operationId,
				articleId,
				user.id,
				idempotencyKey,
				snapshotJson,
				snapshotHash,
				expectedVersion,
				revision,
				articleId,
				generated.inputVersions.article.type,
				generated.inputVersions.article.status,
				generated.inputVersions.article.slug,
				generated.inputVersions.article.updatedAt,
				generated.inputVersions.article.publishedAt,
				generated.inputVersions.article.publishedRevisionNumber,
				generated.inputVersions.article.publicPath,
				generated.inputVersions.article.serverId,
				generated.inputVersions.article.wikiPath,
				generated.inputVersions.article.parentPath,
				generated.inputVersions.article.sortOrder,
				expectedVersion,
				generated.inputVersions.draft.categoryId,
				user.id,
				lockTokenHash,
				generated.inputVersions.category?.id ?? null,
				generated.inputVersions.category?.id ?? null,
				generated.inputVersions.category?.version ?? null,
				JSON.stringify(generated.inputVersions.draft.tags),
				...ACTIVE_OPERATION_STATUSES,
				generated.publicJson.url,
				generated.publicJson.url,
			),
			db.prepare(`
				INSERT INTO cms_audit_logs (
					id, actor_id, action, target_type, target_id, details_json
				)
				SELECT ?, ?, 'article.snapshot_saved', 'article', ?, ?
				WHERE changes() = 1
			`).bind(
				auditId,
				user.id,
				articleId,
				JSON.stringify({
					operation_id: operationId,
					revision,
					snapshot_hash: snapshotHash,
				}),
			),
		]);
	} catch {
		const racedOperation = await findOperation(db, idempotencyKey);
		if (racedOperation) {
			if (
				racedOperation.target_id === articleId &&
				racedOperation.actor_id === user.id &&
				racedOperation.expected_version === expectedVersion &&
				racedOperation.type === "publish_snapshot"
			) {
				return operationResponse(racedOperation, true);
			}
			return errorResponse(
				"Idempotency-Keyは異なる記事または入力で既に使用されています。",
				409,
			);
		}
		throw new Error("CMS snapshot transaction failed");
	}

	if ((results[0]?.meta?.changes ?? 0) !== 1) {
		const racedOperation = await findOperation(db, idempotencyKey);
		if (racedOperation) {
			if (
				racedOperation.target_id === articleId &&
				racedOperation.actor_id === user.id &&
				racedOperation.expected_version === expectedVersion &&
				racedOperation.type === "publish_snapshot"
			) {
				return operationResponse(racedOperation, true);
			}
			return errorResponse(
				"Idempotency-Keyは異なる記事または入力で既に使用されています。",
				409,
			);
		}
		return errorResponse(
			"記事、下書き、分類、ロック、または公開先が更新されています。再読み込みしてください。",
			409,
		);
	}

	const savedOperation = await findOperation(db, idempotencyKey);
	if (!savedOperation) {
		throw new Error("CMS snapshot operation was not persisted");
	}
	return operationResponse(savedOperation, false);
}

/**
 * POST /api/cms/articles/:id/snapshot
 *
 * Persist a validated public JSON snapshot in CMS_DB. GitHub is not modified.
 */
export const onRequestPost = withCmsApi(
	{},
	async (context, user) => createSnapshot(context, user),
);

export const onRequestGet = withCmsApi(
	{ csrf: false },
	async ({ params, request, env }, user) => {
		const articleId = getArticleId(params.id);
		if (!articleId || !isValidArticleId(articleId)) {
			return errorResponse("記事IDが不正です。", 400);
		}

		const db = getCmsDatabase(env);
		const authorized = await getAuthorizedArticle(db, articleId, user);
		if (isResponse(authorized)) {
			return authorized;
		}

		const operationId = new URL(request.url).searchParams.get("operation_id");
		let operation: OperationStatusRow | null;
		if (operationId) {
			operation = await db.prepare(`
				SELECT
					id, status, expected_version, expected_revision_number,
					pull_request_number, pull_request_url, last_error,
					created_at, updated_at, completed_at
				FROM cms_operations
				WHERE id = ?
					AND target_id = ?
					AND type = 'publish_snapshot'
				LIMIT 1
			`).bind(operationId, articleId).first<OperationStatusRow>();
		} else {
			operation = await db.prepare(`
				SELECT
					id, status, expected_version, expected_revision_number,
					pull_request_number, pull_request_url, last_error,
					created_at, updated_at, completed_at
				FROM cms_operations
				WHERE target_id = ?
					AND type = 'publish_snapshot'
				ORDER BY created_at DESC, rowid DESC
				LIMIT 1
			`).bind(articleId).first<OperationStatusRow>();
		}

		if (!operation) {
			return successResponse({ operation: null });
		}

		return successResponse({ operation });
	},
);
