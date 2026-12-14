import type {
	CmsPublicArticleType,
	CmsPublicCategory,
	CmsPublicTag,
	CmsPublicJsonResult,
} from "./_public-json";
// @ts-ignore TypeScript is imported directly by the Node test runner.
import { CmsPublicJsonError, generateCmsPublicJson } from "./_public-json.ts";

export interface CmsPublicDataEnvironment {
	DB: D1Database;
	CMS_DB: D1Database;
}

export class CmsPublicDataError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CmsPublicDataError";
	}
}

interface ArticleRow {
	id: string;
	type: CmsPublicArticleType;
	slug: string;
	status: string;
	updated_at: string;
	published_at: string | null;
	published_revision_number: number | null;
	public_updated_at: string | null;
	public_path: string | null;
	server_id: string | null;
	wiki_path: string | null;
	parent_path: string | null;
	sort_order: number;
}

interface DraftRow {
	content_json: string;
	version: number;
	title: string;
	description: string;
	category_id: string | null;
	tags_json: string;
	thumbnail_url: string | null;
	thumbnail_alt: string | null;
	seo_title: string | null;
	seo_description: string | null;
	seo_og_image: string | null;
	article_date: string | null;
	source_name: string | null;
	source_url: string | null;
}

interface CategoryRow extends CmsPublicCategory {
	type: CmsPublicArticleType;
	version: number;
	deleted_at: string | null;
}

interface TagRow extends CmsPublicTag {
	version: number;
	deleted_at: string | null;
}

interface ServerRow {
	id: number;
	slug: string;
	name: string;
	enabled?: number;
}

const ARTICLE_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CmsPublicInputVersions {
	article: {
		status: string;
		updatedAt: string;
		slug: string;
		type: CmsPublicArticleType;
		publishedAt: string | null;
		publishedRevisionNumber: number | null;
		publicPath: string | null;
		serverId: string | null;
		wikiPath: string | null;
		parentPath: string | null;
		sortOrder: number;
	};
	draft: {
		version: number;
		categoryId: string | null;
		tags: { id: string; version: number }[];
	};
	category: { id: string; version: number } | null;
	server: { id: number; slug: string; name: string } | null;
}

export interface CmsPublicDataResult extends CmsPublicJsonResult {
	inputVersions: CmsPublicInputVersions;
}

export interface CmsPublicJsonPublication {
	revision: number;
	publishedAt: string;
	updatedAt: string;
	allowUnsetPublicPath?: boolean;
}

function parseTagIds(value: string): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value) as unknown;
	} catch {
		throw new CmsPublicDataError("cms_drafts.tags_json に不正なJSONが含まれています。");
	}
	if (
		!Array.isArray(parsed) ||
		parsed.length > 10 ||
		parsed.some((id) => typeof id !== "string" || id.length === 0 || id.length > 100)
	) {
		throw new CmsPublicDataError("cms_drafts.tags_json は最大10個のタグID配列である必要があります。");
	}
	if (new Set(parsed).size !== parsed.length) {
		throw new CmsPublicDataError("cms_drafts.tags_json に重複したタグIDがあります。");
	}
	return parsed;
}

function requiredServerId(value: string | null): number {
	if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
		throw new CmsPublicDataError("Guide記事のserver_idは正の整数文字列である必要があります。");
	}
	const serverId = Number(value);
	if (!Number.isSafeInteger(serverId)) {
		throw new CmsPublicDataError("Guide記事のserver_idが安全な整数の範囲外です。");
	}
	return serverId;
}

/**
 * Load CMS data and build the public JSON without modifying either database.
 * The legacy DB lookup deliberately includes disabled servers so existing
 * Guide articles remain publishable after a server is disabled.
 */
export async function generateCmsPublicJsonFromDatabase(
	env: CmsPublicDataEnvironment,
	articleId: string,
	siteOrigin?: string | null,
	publication?: CmsPublicJsonPublication,
): Promise<CmsPublicDataResult> {
	if (!ARTICLE_ID_PATTERN.test(articleId)) {
		throw new CmsPublicDataError("記事IDの形式が不正です。");
	}

	const cmsDb = env.CMS_DB;
	const article = await cmsDb.prepare(`
		SELECT
			id, type, slug, status, updated_at, published_at,
			published_revision_number, public_updated_at, public_path,
			server_id, wiki_path, parent_path, sort_order
		FROM cms_articles
		WHERE id = ?
		LIMIT 1
	`).bind(articleId).first<ArticleRow>();

	if (!article) {
		throw new CmsPublicDataError("CMS_DBに記事が見つかりません。");
	}
	if (article.status === "trash") {
		throw new CmsPublicDataError("ゴミ箱内の記事から公開JSONは生成できません。");
	}
	if (article.status !== "draft" && article.status !== "published") {
		throw new CmsPublicDataError(`記事のstatusが不正です: ${article.status}`);
	}
	if (article.type !== "guide" && article.type !== "news" && article.type !== "wiki") {
		throw new CmsPublicDataError(`記事のtypeが不正です: ${article.type}`);
	}

	const draft = await cmsDb.prepare(`
		SELECT
			content_json, version, title, description, category_id, tags_json,
			thumbnail_url, thumbnail_alt, seo_title, seo_description, seo_og_image,
			article_date, source_name, source_url
		FROM cms_drafts
		WHERE article_id = ?
		LIMIT 1
	`).bind(articleId).first<DraftRow>();

	if (!draft) {
		throw new CmsPublicDataError("CMS_DBに記事の下書きが見つかりません。");
	}
	let articleDate: string | undefined;
	if (article.type === "news") {
		if (draft.article_date === null) {
			throw new CmsPublicDataError("Newsの記事日付（article_date）が未設定です。");
		}
		articleDate = draft.article_date;
	}
	let wikiPath: string | undefined;
	if (article.type === "wiki") {
		if (article.wiki_path === null) throw new CmsPublicDataError("Wikiのpath（wiki_path）が未設定です。");
		wikiPath = article.wiki_path;
	}

	let category: CmsPublicCategory | null = null;
	let versionedCategory: CmsPublicInputVersions["category"] = null;
	if (draft.category_id !== null) {
		const categoryRow = await cmsDb.prepare(`
			SELECT id, version, type, slug, name, color, deleted_at
			FROM cms_categories
			WHERE id = ?
			LIMIT 1
		`).bind(draft.category_id).first<CategoryRow>();
		if (!categoryRow) {
			throw new CmsPublicDataError(`指定されたカテゴリーがCMS_DBにありません: ${draft.category_id}`);
		}
		if (categoryRow.deleted_at !== null) {
			throw new CmsPublicDataError(`指定されたカテゴリーは削除済みです: ${draft.category_id}`);
		}
		if (categoryRow.type !== article.type) {
			throw new CmsPublicDataError("記事種別とカテゴリーのtypeが一致しません。");
		}
		category = {
			id: categoryRow.id,
			slug: categoryRow.slug,
			name: categoryRow.name,
			color: categoryRow.color,
		};
		versionedCategory = {
			id: categoryRow.id,
			version: categoryRow.version,
		};
	}

	const tagIds = parseTagIds(draft.tags_json);
	let tags: CmsPublicTag[] = [];
	let versionedTags: { id: string; version: number }[] = [];
	if (tagIds.length > 0) {
		const placeholders = tagIds.map(() => "?").join(", ");
		const tagResult = await cmsDb.prepare(`
			SELECT id, version, slug, name, deleted_at
			FROM cms_tags
			WHERE id IN (${placeholders})
		`).bind(...tagIds).all<TagRow>();
		if (!tagResult.success) {
			throw new CmsPublicDataError("CMS_DBからタグを取得できませんでした。");
		}
		const tagsById = new Map(tagResult.results.map((tag) => [tag.id, tag]));
		const missingTagId = tagIds.find((id) => !tagsById.has(id));
		if (missingTagId) {
			throw new CmsPublicDataError(`指定されたタグがCMS_DBにありません: ${missingTagId}`);
		}
		const deletedTagId = tagIds.find((id) => tagsById.get(id)?.deleted_at !== null);
		if (deletedTagId) {
			throw new CmsPublicDataError(`指定されたタグは削除済みです: ${deletedTagId}`);
		}
		tags = tagIds.map((id) => {
			const tag = tagsById.get(id);
			if (!tag) {
				throw new CmsPublicDataError(`指定されたタグがCMS_DBにありません: ${id}`);
			}
			return { id: tag.id, slug: tag.slug, name: tag.name };
		});
		versionedTags = tagIds.map((id) => {
			const tag = tagsById.get(id);
			if (!tag) {
				throw new CmsPublicDataError(`指定されたタグがCMS_DBにありません: ${id}`);
			}
			return { id: tag.id, version: tag.version };
		});
	}

	let server: { slug: string; name: string } | undefined;
	let versionedServer: CmsPublicInputVersions["server"] = null;
	if (article.type === "guide") {
		const serverId = requiredServerId(article.server_id);
		const serverRow = await env.DB.prepare(`
			SELECT id, slug, name
			FROM servers
			WHERE id = ?
			LIMIT 1
		`).bind(serverId).first<ServerRow>();
		if (!serverRow) {
			throw new CmsPublicDataError(`DB.serversにserver_id=${serverId}のサーバーが見つかりません。`);
		}
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(serverRow.slug)) {
			throw new CmsPublicDataError(`DB.serversのslugが公開URLとして不正です: server_id=${serverId}`);
		}
		if (serverRow.id !== serverId) {
			throw new CmsPublicDataError("DB.serversのIDがCMS_DBのserver_idと一致しません。");
		}
		server = { slug: serverRow.slug, name: serverRow.name };
		versionedServer = {
			id: serverRow.id,
			slug: serverRow.slug,
			name: serverRow.name,
		};
	}

	const sourceName = draft.source_name;
	const sourceUrl = draft.source_url;
	let source: { name: string; url: string } | null = null;
	if (sourceName !== null || sourceUrl !== null) {
		if (sourceName === null || sourceUrl === null) {
			throw new CmsPublicDataError("Newsの出典はsource_nameとsource_urlを両方設定してください。");
		}
		source = { name: sourceName, url: sourceUrl };
	}

	let result: CmsPublicJsonResult;
	const revision = publication?.revision ?? article.published_revision_number;
	const publishedAt = publication?.publishedAt ?? article.published_at;
	const updatedAt = publication?.updatedAt
		?? article.public_updated_at
		?? article.updated_at;
	if (revision === null) {
		throw new CmsPublicDataError("公開revision番号（published_revision_number）が未設定です。");
	}
	if (publishedAt === null) {
		throw new CmsPublicDataError("公開日時（published_at）が未設定です。");
	}
	try {
		result = generateCmsPublicJson({
			id: article.id,
			type: article.type,
			slug: article.slug,
			title: draft.title,
			description: draft.description,
			body: draft.content_json,
			category,
			tags,
			thumbnailUrl: draft.thumbnail_url,
			thumbnailAlt: draft.thumbnail_alt,
			seoTitle: draft.seo_title,
			seoDescription: draft.seo_description,
			seoOgImage: draft.seo_og_image,
			revision,
			publishedAt,
			updatedAt,
			siteOrigin,
			...(server === undefined ? {} : { server }),
			...(articleDate === undefined ? {} : { articleDate }),
			...(wikiPath !== undefined
				? {
					wikiPath,
					parentPath: article.parent_path,
					order: article.sort_order,
				}
				: {}),
			...(source === null ? {} : { source }),
		});
	} catch (error) {
		if (error instanceof CmsPublicJsonError) {
			throw new CmsPublicDataError(`公開JSONの検証に失敗しました: ${error.message}`);
		}
		throw error;
	}

	if (
		typeof article.public_path !== "string" ||
		article.public_path.trim().length === 0
	) {
		if (!(publication?.allowUnsetPublicPath && article.public_path === null)) {
			throw new CmsPublicDataError("cms_articles.public_pathが未設定です。");
		}
	}
	if (article.public_path !== null && article.public_path !== result.publicJson.url) {
		throw new CmsPublicDataError(
			`保存済みpublic_pathと生成URLが一致しません: ${article.public_path} != ${result.publicJson.url}`,
		);
	}
	if (article.public_path === null && !publication?.allowUnsetPublicPath) {
		throw new CmsPublicDataError("cms_articles.public_pathが未設定です。");
	}

	return {
		...result,
		inputVersions: {
			article: {
				status: article.status,
				updatedAt: article.updated_at,
				slug: article.slug,
				type: article.type,
				publishedAt: article.published_at,
				publishedRevisionNumber: article.published_revision_number,
				publicPath: article.public_path,
				serverId: article.server_id,
				wikiPath: article.wiki_path,
				parentPath: article.parent_path,
				sortOrder: article.sort_order,
			},
			draft: {
				version: draft.version,
				categoryId: draft.category_id,
				tags: versionedTags,
			},
			category: versionedCategory,
			server: versionedServer,
		},
	};
}
