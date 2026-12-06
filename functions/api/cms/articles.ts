import type { CmsArticleStatus, CmsArticleType } from "./_articles";
import {
	canListArticleType,
	escapeLikeQuery,
	isValidArticleSlug,
	isValidThumbnailUrl,
	isCmsArticleStatus,
	isCmsArticleType,
	parseBlockNoteContent,
	parseTags,
	parseStoredTags,
	readJsonObject,
} from "./_articles";
import { withCmsApi } from "./_handler";
import { validateCmsArticleTaxonomy } from "./_taxonomy";
import { getCmsDatabase } from "../../../src/lib/cms/db";
import { errorResponse, successResponse } from "./_response";

interface ArticleListRow {
	id: string;
	type: CmsArticleType;
	slug: string;
	status: CmsArticleStatus;
	author_id: string;
	created_at: string;
	updated_at: string;
	published_at: string | null;
	published_commit_sha: string | null;
	title: string;
	description: string;
	category_id: string | null;
	tags_json: string;
	thumbnail_url: string | null;
	seo_title: string | null;
	seo_description: string | null;
}

const SORT_COLUMNS: Readonly<Record<string, string>> = {
	created_at: "a.created_at",
	updated_at: "a.updated_at",
	published_at: "a.published_at",
	slug: "a.slug",
	title: "d.title",
};

function isValidPage(value: string | null, fallback: number, maximum: number): number | null {
	if (value === null) {
		return fallback;
	}

	if (!/^\d+$/.test(value)) {
		return null;
	}

	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : null;
}

export const onRequestGet = withCmsApi({}, async ({ request, env }, user) => {
	if (user.role === "user") {
		return errorResponse("この操作を実行する権限がありません。", 403);
	}

	const url = new URL(request.url);
	const typeFilter = url.searchParams.get("type");
	const statusFilter = url.searchParams.get("status");
	const query = url.searchParams.get("q")?.trim() ?? "";
	const page = isValidPage(url.searchParams.get("page"), 1, 1_000_000);
	const pageSize = isValidPage(url.searchParams.get("page_size"), 20, 100);
	const sort = url.searchParams.get("sort") ?? "updated_at";
	const order = (url.searchParams.get("order") ?? "desc").toLowerCase();

	if (typeFilter !== null && !isCmsArticleType(typeFilter)) {
		return errorResponse("記事種別が不正です。", 400);
	}
	if (statusFilter !== null && !isCmsArticleStatus(statusFilter)) {
		return errorResponse("記事状態が不正です。", 400);
	}
	if (query.length > 200) {
		return errorResponse("検索キーワードは200文字以内で指定してください。", 400);
	}
	if (page === null || pageSize === null) {
		return errorResponse("ページ番号またはページサイズが不正です。", 400);
	}
	if (!Object.prototype.hasOwnProperty.call(SORT_COLUMNS, sort) || (order !== "asc" && order !== "desc")) {
		return errorResponse("並び替え条件が不正です。", 400);
	}
	if (typeFilter && !canListArticleType(user, typeFilter)) {
		return errorResponse("この記事種別を閲覧する権限がありません。", 403);
	}

	const conditions: string[] = [];
	const bindings: unknown[] = [];

	if (typeFilter) {
		conditions.push("a.type = ?");
		bindings.push(typeFilter);
	} else if (user.role === "editor") {
		conditions.push("a.type = ?");
		bindings.push("wiki");
	}

	if (statusFilter) {
		conditions.push("a.status = ?");
		bindings.push(statusFilter);
	}

	if (query) {
		const pattern = `%${escapeLikeQuery(query)}%`;
		conditions.push("(a.slug LIKE ? ESCAPE '\\' OR d.title LIKE ? ESCAPE '\\' OR d.description LIKE ? ESCAPE '\\')");
		bindings.push(pattern, pattern, pattern);
	}

	const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
	const db = getCmsDatabase(env);
	const count = await db.prepare(`
		SELECT COUNT(*) AS total
		FROM cms_articles AS a
		LEFT JOIN cms_drafts AS d ON d.article_id = a.id
		${whereClause}
	`).bind(...bindings).first<{ total: number }>();

	const offset = (page - 1) * pageSize;
	const rows = await db.prepare(`
		SELECT
			a.id,
			a.type,
			a.slug,
			a.status,
			a.author_id,
			a.created_at,
			a.updated_at,
			a.published_at,
			a.published_commit_sha,
			COALESCE(d.title, '') AS title,
			COALESCE(d.description, '') AS description,
			d.category_id,
			COALESCE(d.tags_json, '[]') AS tags_json,
			d.thumbnail_url,
			d.seo_title,
			d.seo_description
		FROM cms_articles AS a
		LEFT JOIN cms_drafts AS d ON d.article_id = a.id
		${whereClause}
		ORDER BY ${SORT_COLUMNS[sort]} ${order.toUpperCase()}, a.id ASC
		LIMIT ? OFFSET ?
	`).bind(...bindings, pageSize, offset).all<ArticleListRow>();

	const articles = rows.results.map((row) => ({
		id: row.id,
		type: row.type,
		slug: row.slug,
		status: row.status,
		author_id: row.author_id,
		created_at: row.created_at,
		updated_at: row.updated_at,
		published_at: row.published_at,
		published_commit_sha: row.published_commit_sha,
		title: row.title,
		description: row.description,
		category_id: row.category_id,
		tags: parseStoredTags(row.tags_json),
		thumbnail_url: row.thumbnail_url,
		seo_title: row.seo_title,
		seo_description: row.seo_description,
	}));

	return successResponse({
		articles,
		pagination: {
			page,
			page_size: pageSize,
			total: count?.total ?? 0,
			total_pages: Math.ceil((count?.total ?? 0) / pageSize),
		},
	});
});

export const onRequestPost = withCmsApi({}, async ({ request, env }, user) => {
	const body = await readJsonObject(request);
	if (!body) {
		return errorResponse("JSONオブジェクトのリクエストが必要です。", 400);
	}

	const allowedKeys = new Set([
		"type",
		"slug",
		"title",
		"description",
		"category_id",
		"tags",
		"content_json",
		"thumbnail_url",
		"seo_title",
		"seo_description",
	]);
	if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
		return errorResponse("許可されていない項目が含まれています。", 400);
	}

	if (!isCmsArticleType(body.type)) {
		return errorResponse("記事種別が不正です。", 400);
	}
	if (!canListArticleType(user, body.type)) {
		return errorResponse("この記事種別を作成する権限がありません。", 403);
	}
	if (!isValidArticleSlug(body.slug)) {
		return errorResponse("スラッグは半角英小文字・数字・ハイフンで指定してください。", 400);
	}

	const title = body.title === undefined ? "" : body.title;
	const description = body.description === undefined ? "" : body.description;
	const categoryIdValue = body.category_id ?? null;
	const tags = body.tags === undefined ? [] : parseTags(body.tags);
	const content = parseBlockNoteContent(body.content_json === undefined ? [] : body.content_json);
	const thumbnailUrl = body.thumbnail_url ?? null;
	const seoTitle = body.seo_title ?? null;
	const seoDescription = body.seo_description ?? null;

	if (typeof title !== "string" || title.length > 300) {
		return errorResponse("タイトルは300文字以内で指定してください。", 400);
	}
	if (typeof description !== "string" || description.length > 5000) {
		return errorResponse("概要は5000文字以内で指定してください。", 400);
	}
	if (categoryIdValue !== null && (typeof categoryIdValue !== "string" || categoryIdValue.length > 200)) {
		return errorResponse("カテゴリーIDが不正です。", 400);
	}
	const categoryId = typeof categoryIdValue === "string" ? categoryIdValue : null;
	if (!tags) {
		return errorResponse("タグは文字列の配列で指定してください。", 400);
	}
	if (tags.length > 10) {
		return errorResponse("タグは1記事につき10個までです。", 400);
	}
	if (!content) {
		return errorResponse("本文はBlockNote形式のJSON配列で指定してください。", 400);
	}
	if (!isValidThumbnailUrl(thumbnailUrl)) {
		return errorResponse("サムネイルURLが不正です。", 400);
	}
	if (seoTitle !== null && (typeof seoTitle !== "string" || seoTitle.length > 300)) {
		return errorResponse("SEOタイトルは300文字以内で指定してください。", 400);
	}
	if (seoDescription !== null && (typeof seoDescription !== "string" || seoDescription.length > 5000)) {
		return errorResponse("SEO概要は5000文字以内で指定してください。", 400);
	}

	const articleId = crypto.randomUUID();
	const auditId = crypto.randomUUID();
	const db = getCmsDatabase(env);
	const taxonomyError = await validateCmsArticleTaxonomy(
		db,
		body.type,
		categoryId,
		tags,
	);
	if (taxonomyError) return taxonomyError;

	try {
		const results = await db.batch([
			db.prepare(`
				INSERT INTO cms_articles (id, type, slug, status, author_id)
				SELECT ?, ?, ?, 'draft', ?
				WHERE (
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
				articleId,
				body.type,
				body.slug,
				user.id,
				categoryId,
				categoryId,
				body.type,
				JSON.stringify(tags),
			),
			db.prepare(`
				INSERT INTO cms_drafts (
					article_id, content_json, version, updated_by,
					title, description, category_id, tags_json,
					thumbnail_url, seo_title, seo_description
				)
				SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?
				WHERE EXISTS (
					SELECT 1 FROM cms_articles WHERE id = ?
				)
			`).bind(
				articleId,
				content.serialized,
				user.id,
				title,
				description,
				categoryId,
				JSON.stringify(tags),
				thumbnailUrl,
				seoTitle,
				seoDescription,
				articleId,
			),
			db.prepare(`
				INSERT INTO cms_audit_logs (id, actor_id, action, target_type, target_id, details_json)
				SELECT ?, ?, 'article.created', 'article', ?, ?
				WHERE EXISTS (
					SELECT 1 FROM cms_drafts WHERE article_id = ?
				)
			`).bind(
				auditId,
				user.id,
				articleId,
				JSON.stringify({ type: body.type, slug: body.slug, version: 1 }),
				articleId,
			),
		]);

		if (
			results[0]?.meta?.changes !== 1 ||
			results[1]?.meta?.changes !== 1 ||
			results[2]?.meta?.changes !== 1
		) {
			return errorResponse(
				"カテゴリーまたはタグが他の操作で更新されています。再読み込みしてください。",
				409,
			);
		}
	} catch {
		const duplicate = await db.prepare(`
			SELECT id FROM cms_articles WHERE type = ? AND slug = ? LIMIT 1
		`).bind(body.type, body.slug).first<{ id: string }>();

		if (duplicate) {
			return errorResponse("同じ記事種別のスラッグは既に使用されています。", 409);
		}
		throw new Error("Failed to create CMS article");
	}

	return successResponse({
		article: {
			id: articleId,
			type: body.type,
			slug: body.slug,
			status: "draft",
			author_id: user.id,
		},
		draft: {
			content_json: content.content,
			version: 1,
			updated_by: user.id,
			title,
			description,
			category_id: categoryId,
			tags,
			thumbnail_url: thumbnailUrl,
			seo_title: seoTitle,
			seo_description: seoDescription,
		},
	}, 201);
});
