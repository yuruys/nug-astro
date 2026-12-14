import {
	canManageArticleType,
	isValidArticleId,
	isValidThumbnailUrl,
	parseBlockNoteContent,
	parseStoredTags,
	parseTags,
	readJsonObject,
} from "../_articles";
import type { CmsArticleType, CmsArticleStatus } from "../_articles";
import { withCmsApi } from "../_handler";
import { validateCmsArticleTaxonomy } from "../_taxonomy";
import { getCmsDatabase } from "../../../../src/lib/cms/db";
import { errorResponse, jsonResponse, successResponse } from "../_response";

interface ArticleRow {
	id: string;
	type: CmsArticleType;
	slug: string;
	status: CmsArticleStatus;
	author_id: string;
	created_at: string;
	updated_at: string;
	published_at: string | null;
	published_commit_sha: string | null;
	server_id?: string | null;
	wiki_path?: string | null;
	parent_path?: string | null;
	sort_order?: number;
}

interface DraftRow {
	content_json: string;
	version: number;
	updated_by: string;
	created_at: string;
	updated_at: string;
	title: string;
	description: string;
	category_id: string | null;
	tags_json: string;
	thumbnail_url: string | null;
	seo_title: string | null;
	seo_description: string | null;
	article_date?: string | null;
	source_name?: string | null;
	source_url?: string | null;
	thumbnail_alt?: string | null;
	seo_og_image?: string | null;
}

interface LockRow {
	user_id: string;
}

interface D1ExecResult {
	meta?: {
		changes?: number;
	};
}

type ArticleConflictCode = "lock_conflict" | "version_conflict" | "state_conflict";

function articleConflictResponse(
	message: string,
	code: ArticleConflictCode,
): Response {
	return jsonResponse({
		success: false,
		error: { message, code },
	}, 409);
}

/**
 * Normalize a dynamic route parameter into a single article ID.
 */
function getArticleId(
	value: string | string[] | undefined,
): string | null {
	const articleId = Array.isArray(value) ? value[0] : value;

	if (typeof articleId !== "string" || articleId.length === 0) {
		return null;
	}

	return articleId;
}

function hasOnlyAllowedKeys(
	body: Record<string, unknown>,
	allowedKeys: readonly string[],
): boolean {
	const allowed = new Set(allowedKeys);
	return Object.keys(body).every((key) => allowed.has(key));
}

function optionalText(
	body: Record<string, unknown>,
	key: string,
	maxLength: number,
	current: string | null,
): string | null | undefined {
	if (!(key in body)) {
		return current;
	}

	const value = body[key];

	if (
		value === null &&
		(key === "category_id" || key === "thumbnail_url" || key.startsWith("seo_"))
	) {
		return null;
	}

	if (typeof value !== "string" || value.length > maxLength) {
		return undefined;
	}

	return value;
}

/**
 * Hash a lock token using SHA-256.
 *
 * The plaintext token is never stored in the database.
 */
async function hashLockToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	);

	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/**
 * GET /api/cms/articles/:id
 *
 * Return article information and its current draft.
 */
export const onRequestGet = withCmsApi(
	{},
	async ({ env, params }, user) => {
		const articleId = getArticleId(params.id);

		if (!articleId) {
			return errorResponse("記事IDが指定されていません。", 400);
		}

		if (!isValidArticleId(articleId)) {
			return errorResponse("記事IDが不正です。", 400);
		}

		const db = getCmsDatabase(env);

		const article = await db.prepare(`
			SELECT
				id, type, slug, status, author_id,
				created_at, updated_at, published_at, published_commit_sha,
				server_id, wiki_path, parent_path, sort_order
			FROM cms_articles
			WHERE id = ?
			LIMIT 1
		`).bind(articleId).first<ArticleRow>();

		if (!article) {
			return errorResponse("記事が見つかりません。", 404);
		}

		if (!canManageArticleType(user, article.type)) {
			return errorResponse("この記事を閲覧する権限がありません。", 403);
		}

		const draft = await db.prepare(`
			SELECT
				content_json, version, updated_by, created_at, updated_at,
				title, description, category_id, tags_json,
				thumbnail_url, seo_title, seo_description,
				article_date, source_name, source_url, thumbnail_alt, seo_og_image
			FROM cms_drafts
			WHERE article_id = ?
			LIMIT 1
		`).bind(articleId).first<DraftRow>();

		if (!draft) {
			throw new Error("CMS article draft is missing");
		}

		const content = parseBlockNoteContent(draft.content_json);

		if (!content) {
			throw new Error("Stored CMS draft content is invalid");
		}

		return successResponse({
			article,
			draft: {
				content_json: content.content,
				version: draft.version,
				updated_by: draft.updated_by,
				created_at: draft.created_at,
				updated_at: draft.updated_at,
				title: draft.title,
				description: draft.description,
				category_id: draft.category_id,
				tags: parseStoredTags(draft.tags_json),
				thumbnail_url: draft.thumbnail_url,
				thumbnail_alt: draft.thumbnail_alt ?? null,
				seo_title: draft.seo_title,
				seo_description: draft.seo_description,
				seo_og_image: draft.seo_og_image ?? null,
				article_date: draft.article_date ?? null,
			},
		});
	},
);

/**
 * PUT /api/cms/articles/:id
 *
 * Save the current user's draft.
 * Saving requires a valid lock token and matching version.
 */
export const onRequestPut = withCmsApi(
	{},
	async ({ request, env, params }, user) => {
		const articleId = getArticleId(params.id);

		if (!articleId) {
			return errorResponse("記事IDが指定されていません。", 400);
		}

		if (!isValidArticleId(articleId)) {
			return errorResponse("記事IDが不正です。", 400);
		}

		const body = await readJsonObject(request);

		if (!body) {
			return errorResponse("JSONオブジェクトのリクエストが必要です。", 400);
		}

		const allowedKeys = [
			"version",
			"lock_token",
			"content_json",
			"title",
			"description",
			"category_id",
			"tags",
			"thumbnail_url",
			"seo_title",
			"seo_description",
			"article_date",
			"thumbnail_alt",
			"seo_og_image",
			"server_id",
			"wiki_path",
			"parent_path",
			"sort_order",
		];

		if (!hasOnlyAllowedKeys(body, allowedKeys)) {
			return errorResponse("許可されていない項目が含まれています。", 400);
		}

		if (!Number.isSafeInteger(body.version) || (body.version as number) < 1) {
			return errorResponse("保存元のバージョンを指定してください。", 400);
		}

		const expectedVersion = body.version as number;

		if (
			typeof body.lock_token !== "string" ||
			!/^[a-f0-9]{64}$/i.test(body.lock_token)
		) {
			return errorResponse("有効なロックトークンを指定してください。", 400);
		}

		const lockToken = body.lock_token;

		if (!("content_json" in body)) {
			return errorResponse("本文JSONを指定してください。", 400);
		}

		if ("thumbnail_url" in body && !isValidThumbnailUrl(body.thumbnail_url)) {
			return errorResponse("サムネイルURLが不正です。", 400);
		}

		const content = parseBlockNoteContent(body.content_json);

		if (!content) {
			return errorResponse("本文はBlockNote形式のJSON配列で指定してください。", 400);
		}

		const lockTokenHash = await hashLockToken(lockToken);

		const db = getCmsDatabase(env);

		const article = await db.prepare(`
			SELECT
				id, type, slug, status, author_id,
				created_at, updated_at, published_at, published_commit_sha,
				server_id, wiki_path, parent_path, sort_order
			FROM cms_articles
			WHERE id = ?
			LIMIT 1
		`).bind(articleId).first<ArticleRow>();

		if (!article) {
			return errorResponse("記事が見つかりません。", 404);
		}

		if (!canManageArticleType(user, article.type)) {
			return errorResponse("この記事を編集する権限がありません。", 403);
		}

		if (article.status === "trash") {
			return errorResponse("ゴミ箱内の記事は更新できません。", 409);
		}

		const current = await db.prepare(`
			SELECT
				content_json, version, updated_by, created_at, updated_at,
				title, description, category_id, tags_json,
				thumbnail_url, seo_title, seo_description,
				article_date, thumbnail_alt, seo_og_image
			FROM cms_drafts
			WHERE article_id = ?
			LIMIT 1
		`).bind(articleId).first<DraftRow>();

		if (!current) {
			throw new Error("CMS article draft is missing");
		}

		// The current user must own a valid, unexpired lock.
		const lock = await db.prepare(`
			SELECT user_id
			FROM cms_edit_locks
			WHERE article_id = ?
				AND user_id = ?
				AND token_hash = ?
				AND datetime(expires_at) > datetime('now')
			LIMIT 1
		`).bind(
			articleId,
			user.id,
			lockTokenHash,
		).first<LockRow>();

		if (!lock) {
			const activeLock = await db.prepare(`
				SELECT user_id
				FROM cms_edit_locks
				WHERE article_id = ?
					AND datetime(expires_at) > datetime('now')
				LIMIT 1
			`).bind(articleId).first<LockRow>();

			if (activeLock && activeLock.user_id !== user.id) {
				return articleConflictResponse(
					"この記事は他のユーザーが編集中です。保存できません。",
					"lock_conflict",
				);
			}

			return articleConflictResponse(
				"編集ロックが無効です。ロックを再取得してから保存してください。",
				"lock_conflict",
			);
		}

		if (current.version !== expectedVersion) {
			return articleConflictResponse(
				"記事が他のユーザーによって更新されています。再読み込みしてください。",
				"version_conflict",
			);
		}

		const title = optionalText(body, "title", 300, current.title);
		const description = optionalText(body, "description", 5000, current.description);
		const categoryId = optionalText(body, "category_id", 200, current.category_id);
		const thumbnailUrl = optionalText(body, "thumbnail_url", 2048, current.thumbnail_url);
		const thumbnailAlt = optionalText(body, "thumbnail_alt", 1000, current.thumbnail_alt ?? null);
		const seoTitle = optionalText(body, "seo_title", 300, current.seo_title);
		const seoDescription = optionalText(body, "seo_description", 5000, current.seo_description);
		const seoOgImage = optionalText(body, "seo_og_image", 2048, current.seo_og_image ?? null);
		const articleDate = optionalText(body, "article_date", 10, current.article_date ?? null);
		const serverId = optionalText(body, "server_id", 20, article.server_id ?? null);
		const wikiPath = optionalText(body, "wiki_path", 240, article.wiki_path ?? null);
		const parentPath = optionalText(body, "parent_path", 240, article.parent_path ?? null);
		const sortOrder = "sort_order" in body ? body.sort_order : (article.sort_order ?? 0);
		const tags = "tags" in body
			? parseTags(body.tags)
			: parseStoredTags(current.tags_json);

		if (
			title === undefined || title === null ||
			description === undefined || description === null ||
			categoryId === undefined ||
			thumbnailUrl === undefined ||
			thumbnailAlt === undefined || seoOgImage === undefined ||
			seoTitle === undefined ||
			seoDescription === undefined ||
			articleDate === undefined ||
			serverId === undefined || wikiPath === undefined || parentPath === undefined || !Number.isSafeInteger(sortOrder) || (sortOrder as number) < 0 || (sortOrder as number) > 1000000 ||
			!tags
		) {
			return errorResponse("記事メタデータの形式または文字数が不正です。", 400);
		}

		if (tags.length > 10) {
			return errorResponse("タグは1記事につき10個までです。", 400);
		}
		if (article.type === "guide" && (serverId === null || !/^[1-9]\d*$/.test(serverId))) return errorResponse("Guide記事には有効なserver_idが必要です。", 400);
		if (article.type === "news" && articleDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(articleDate)) return errorResponse("Newsの日付はYYYY-MM-DDで指定してください。", 400);
		if (article.type === "wiki") {
			if (wikiPath === null || !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){0,7}$/.test(wikiPath)) return errorResponse("Wikiの記事パスが不正です。", 400);
			const expectedParent = wikiPath.includes("/") ? wikiPath.slice(0, wikiPath.lastIndexOf("/")) : null;
			if (parentPath !== expectedParent) return errorResponse("Wikiの親パスが記事パスと一致しません。", 400);
		}

		const taxonomyError = await validateCmsArticleTaxonomy(
			db,
			article.type,
			categoryId,
			tags,
		);

		if (taxonomyError) {
			return taxonomyError;
		}

		const timestamp = new Date().toISOString();
		const auditId = crypto.randomUUID();

		const update = db.prepare(`
			UPDATE cms_drafts
			SET
				content_json = ?,
				version = version + 1,
				updated_by = ?,
				updated_at = ?,
				title = ?,
				description = ?,
				category_id = ?,
				tags_json = ?,
				thumbnail_url = ?,
				seo_title = ?,
				seo_description = ?,
				article_date = ?,
				thumbnail_alt = ?, seo_og_image = ?
			WHERE article_id = ?
				AND version = ?
				AND EXISTS (
					SELECT 1
					FROM cms_articles
					WHERE cms_articles.id = cms_drafts.article_id
						AND cms_articles.status IN ('draft', 'published')
						AND cms_articles.server_id IS ?
						AND cms_articles.wiki_path IS ?
						AND cms_articles.parent_path IS ?
						AND cms_articles.sort_order = ?
				)
				AND EXISTS (
					SELECT 1
					FROM cms_edit_locks
					WHERE cms_edit_locks.article_id = cms_drafts.article_id
						AND cms_edit_locks.user_id = ?
						AND cms_edit_locks.token_hash = ?
						AND datetime(cms_edit_locks.expires_at) > datetime('now')
				)
				AND (
					? IS NULL
					OR EXISTS (
						SELECT 1
						FROM cms_categories AS category
						WHERE category.id = ?
							AND category.type = ?
							AND category.deleted_at IS NULL
					)
				)
				AND NOT EXISTS (
					SELECT 1
					FROM json_each(?) AS requested_tag
					WHERE NOT EXISTS (
						SELECT 1
						FROM cms_tags AS tag
						WHERE tag.id = requested_tag.value
							AND tag.deleted_at IS NULL
					)
				)
		`).bind(
			content.serialized,
			user.id,
			timestamp,
			title,
			description,
			categoryId,
			JSON.stringify(tags),
			thumbnailUrl,
			seoTitle,
			seoDescription,
			articleDate,
			thumbnailAlt,
			seoOgImage,
			articleId,
			expectedVersion,
			serverId,
			wikiPath,
			parentPath,
			sortOrder,
			user.id,
			lockTokenHash,
			categoryId,
			categoryId,
			article.type,
			JSON.stringify(tags),
		);

		const results = await db.batch<D1ExecResult>([
			update,
			db.prepare(`
				UPDATE cms_articles
				SET server_id = ?, wiki_path = ?, parent_path = ?, sort_order = ?, updated_at = ?
				WHERE id = ? AND status IN ('draft', 'published')
					AND EXISTS (SELECT 1 FROM cms_drafts WHERE article_id = ? AND version = ?)
			`).bind(serverId, wikiPath, parentPath, sortOrder, timestamp, articleId, articleId, expectedVersion + 1),
			db.prepare(`
				INSERT INTO cms_audit_logs (
					id, actor_id, action, target_type, target_id, details_json
				)
				SELECT ?, ?, 'article.draft_saved', 'article', ?, ?
				WHERE changes() = 1
			`).bind(
				auditId,
				user.id,
				articleId,
				JSON.stringify({ version: expectedVersion + 1 }),
			),
			db.prepare(`
				UPDATE cms_articles
				SET updated_at = datetime('now')
				WHERE id = ?
					AND status IN ('draft', 'published')
				AND EXISTS (
						SELECT 1
						FROM cms_drafts
						WHERE cms_drafts.article_id = cms_articles.id
							AND cms_drafts.version = ?
							AND cms_drafts.updated_by = ?
							AND cms_drafts.updated_at = ?
					)
			`).bind(
				articleId,
				expectedVersion + 1,
				user.id,
				timestamp,
			),
		]);

		const changed = results[0]?.meta?.changes ?? 0;

		if (changed !== 1 || (results[1]?.meta?.changes ?? 0) !== 1) {
			const latest = await db.prepare(`
				SELECT
					d.version,
					a.status,
					(
						SELECT l.user_id
						FROM cms_edit_locks AS l
						WHERE l.article_id = a.id
							AND datetime(l.expires_at) > datetime('now')
						LIMIT 1
					) AS lock_user_id,
					EXISTS (
						SELECT 1
						FROM cms_edit_locks AS l
						WHERE l.article_id = a.id
							AND l.user_id = ?
							AND l.token_hash = ?
							AND datetime(l.expires_at) > datetime('now')
					) AS lock_valid
				FROM cms_articles AS a
				LEFT JOIN cms_drafts AS d ON d.article_id = a.id
				WHERE a.id = ?
				LIMIT 1
			`).bind(user.id, lockTokenHash, articleId).first<{
				version: number | null;
				status: CmsArticleStatus;
				lock_user_id: string | null;
				lock_valid: number;
			}>();

			if (!latest) {
				return errorResponse("記事が見つかりません。", 404);
			}

			if (latest.lock_user_id && latest.lock_user_id !== user.id) {
				return articleConflictResponse(
					"この記事は他のユーザーが編集中です。保存できません。",
					"lock_conflict",
				);
			}

			if (latest.status === "trash") {
				return articleConflictResponse(
					"ゴミ箱内の記事は更新できません。",
					"state_conflict",
				);
			}

			if (
				latest.version !== null &&
				latest.version !== expectedVersion
			) {
				return articleConflictResponse(
					"記事が他のユーザーによって更新されています。再読み込みしてください。",
					"version_conflict",
				);
			}

			if (latest.lock_valid !== 1) {
				return articleConflictResponse(
					"編集ロックが無効です。ロックを再取得してから保存してください。",
					"lock_conflict",
				);
			}

			return articleConflictResponse(
				"記事の状態または編集ロックが更新されています。再確認してください。",
				"state_conflict",
			);
		}

		return successResponse({
			article_id: articleId,
			version: expectedVersion + 1,
			updated_by: user.id,
			updated_at: timestamp,
		});
	},
);

/**
 * DELETE /api/cms/articles/:id
 *
 * Move an article to trash.
 * An active editing lock prevents deletion.
 */
export const onRequestDelete = withCmsApi(
	{},
	async ({ env, params }, user) => {
		const articleId = getArticleId(params.id);

		if (!articleId) {
			return errorResponse("記事IDが指定されていません。", 400);
		}

		if (!isValidArticleId(articleId)) {
			return errorResponse("記事IDが不正です。", 400);
		}

		const db = getCmsDatabase(env);

		const article = await db.prepare(`
			SELECT
				id, type, slug, status, author_id,
				created_at, updated_at, published_at, published_commit_sha
			FROM cms_articles
			WHERE id = ?
			LIMIT 1
		`).bind(articleId).first<ArticleRow>();

		if (!article) {
			return errorResponse("記事が見つかりません。", 404);
		}

		if (!canManageArticleType(user, article.type)) {
			return errorResponse("この記事をゴミ箱へ移動する権限がありません。", 403);
		}

		if (article.status === "trash") {
			return errorResponse("記事は既にゴミ箱にあります。", 409);
		}

		const trashId = crypto.randomUUID();
		const auditId = crypto.randomUUID();

		const lock = await db.prepare(`
			SELECT 1 AS active
			FROM cms_edit_locks
			WHERE article_id = ?
				AND datetime(expires_at) > datetime('now')
			LIMIT 1
		`).bind(articleId).first<{ active: number }>();

		if (lock) {
			return errorResponse(
				"有効な編集ロックがあるためゴミ箱へ移動できません。",
				409,
			);
		}

		const results = await db.batch<D1ExecResult>([
			db.prepare(`
				INSERT INTO cms_trash (
					id, article_id, deleted_by, expires_at, previous_status
				)
				SELECT
					?, id, ?, datetime('now', '+30 days'), status
				FROM cms_articles
				WHERE id = ?
					AND status = ?
					AND NOT EXISTS (
						SELECT 1
						FROM cms_edit_locks
						WHERE cms_edit_locks.article_id = cms_articles.id
							AND datetime(cms_edit_locks.expires_at) > datetime('now')
					)
			`).bind(
				trashId,
				user.id,
				articleId,
				article.status,
			),
			db.prepare(`
				UPDATE cms_articles
				SET status = 'trash', updated_at = datetime('now')
				WHERE id = ?
					AND status = ?
					AND EXISTS (
						SELECT 1
						FROM cms_trash
						WHERE id = ? AND article_id = ?
					)
			`).bind(
				articleId,
				article.status,
				trashId,
				articleId,
			),
			db.prepare(`
				INSERT INTO cms_audit_logs (
					id, actor_id, action, target_type, target_id, details_json
				)
				SELECT ?, ?, 'article.trashed', 'article', ?, ?
				WHERE changes() = 1
			`).bind(
				auditId,
				user.id,
				articleId,
				JSON.stringify({
					previous_status: article.status,
					trash_id: trashId,
					retention_days: 30,
				}),
			),
		]);

		if (
			(results[0]?.meta?.changes ?? 0) !== 1 ||
			(results[1]?.meta?.changes ?? 0) !== 1
		) {
			const current = await db.prepare(`
				SELECT
					status,
					(
						SELECT user_id
						FROM cms_edit_locks
						WHERE article_id = cms_articles.id
							AND datetime(expires_at) > datetime('now')
						LIMIT 1
					) AS lock_user_id
				FROM cms_articles
				WHERE id = ?
				LIMIT 1
			`).bind(articleId).first<{
				status: CmsArticleStatus;
				lock_user_id: string | null;
			}>();

			if (!current) {
				return errorResponse("記事が見つかりません。", 404);
			}

			if (current.lock_user_id) {
				return errorResponse(
					"有効な編集ロックがあるためゴミ箱へ移動できません。",
					409,
				);
			}

			return errorResponse(
				"記事の状態が更新されています。再読み込みしてください。",
				409,
			);
		}

		return successResponse({
			article_id: articleId,
			status: "trash",
			expires_in_days: 30,
		});
	},
);
