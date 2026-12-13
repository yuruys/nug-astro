import type { CmsUser } from "./_auth";
import {
	loadCmsTaxonomy,
	isCmsTaxonomyId,
	normalizeTaxonomyName,
	taxonomyNameKey,
	taxonomyErrorResponse,
} from "./_taxonomy";
import type {
	CmsTaxonomy,
	CmsTaxonomyCategory,
	CmsTaxonomyContentType,
	CmsTaxonomyTag,
} from "./_taxonomy";
import { withCmsApi } from "./_handler";
import { errorResponse, successResponse } from "./_response";
import { getCmsDatabase } from "../../../src/lib/cms/db";

interface TaxonomyUsage {
	categories: Map<string, number>;
	tags: Map<string, { total: number; guideNews: number }>;
	tagsComplete: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validSlug(value: unknown): value is string {
	return typeof value === "string" &&
		value.length >= 1 &&
		value.length <= 100 &&
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function validateDescription(value: unknown): value is string {
	return typeof value === "string" &&
		value.trim() === value &&
		value.length <= 1000;
}

function validVersion(value: unknown): value is number {
	return typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 1;
}

function isUniqueConstraintError(error: unknown): boolean {
	return error instanceof Error &&
		error.message.toLowerCase().includes("unique constraint");
}

async function loadUsage(env: Env): Promise<TaxonomyUsage> {
	const db = getCmsDatabase(env);

	const result = await db.prepare(`
		SELECT a.type, d.category_id, d.tags_json
		FROM cms_articles AS a
		INNER JOIN cms_drafts AS d ON d.article_id = a.id
	`).all<{
		type: CmsTaxonomyContentType;
		category_id: string | null;
		tags_json: string;
	}>();

	const categories = new Map<string, number>();
	const tags = new Map<string, { total: number; guideNews: number }>();
	let tagsComplete = true;

	for (const row of result.results ?? []) {
		if (row.category_id) {
			categories.set(
				row.category_id,
				(categories.get(row.category_id) ?? 0) + 1,
			);
		}

		let articleTags: unknown;

		try {
			articleTags = JSON.parse(row.tags_json);
		} catch {
			tagsComplete = false;
			continue;
		}

		if (
			!Array.isArray(articleTags) ||
			articleTags.some((tag) => typeof tag !== "string")
		) {
			tagsComplete = false;
			continue;
		}

		for (const tagId of articleTags) {
			const count = tags.get(tagId) ?? {
				total: 0,
				guideNews: 0,
			};

			count.total++;

			if (row.type !== "wiki") {
				count.guideNews++;
			}

			tags.set(tagId, count);
		}
	}

	return { categories, tags, tagsComplete };
}

function requireEditorScope(
	user: CmsUser,
	type: CmsTaxonomyContentType,
): Response | null {
	if (user.role === "editor" && type !== "wiki") {
		return errorResponse(
			"編集者はWikiのカテゴリーのみ管理できます。",
			403,
		);
	}

	return null;
}

function countUsage(taxonomy: CmsTaxonomy, usage: TaxonomyUsage) {
	return {
		categories: taxonomy.categories.map((category) => ({
			...category,
			articleCount: usage.categories.get(category.id) ?? 0,
			childCount: taxonomy.categories.filter(
				(entry) => entry.parentId === category.id && !entry.deletedAt,
			).length,
		})),
		tags: taxonomy.tags.map((tag) => {
			const count = usage.tags.get(tag.id) ?? {
				total: 0,
				guideNews: 0,
			};

			return {
				...tag,
				articleCount: count.total,
				guideNewsArticleCount: count.guideNews,
			};
		}),
	};
}

async function taxonomyResponseData(
	env: Env,
	taxonomy: CmsTaxonomy,
	isEditor: boolean,
	usage?: TaxonomyUsage,
) {
	const resolvedUsage = usage ?? await loadUsage(env);
	const counted = countUsage(taxonomy, resolvedUsage);

	return {
		categories: isEditor
			? counted.categories.filter(
					(category) => category.type === "wiki",
				)
			: counted.categories,
		tags: counted.tags,
	};
}

async function respondWithTaxonomy(
	env: Env,
	taxonomy: CmsTaxonomy,
	isEditor: boolean,
	status = 200,
usage?: TaxonomyUsage,
): Promise<Response> {
	return successResponse(
		await taxonomyResponseData(env, taxonomy, isEditor, usage),
		status,
	);
}

function readName(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}

	const name = normalizeTaxonomyName(value);

	return name.length > 0 && name.length <= 100
		? name
		: null;
}

function hasOnlyKeys(
	body: Record<string, unknown>,
	allowed: readonly string[],
): boolean {
	const keys = new Set(allowed);

	return Object.keys(body).every((key) => keys.has(key));
}

function categoryFields(
	body: Record<string, unknown>,
): Omit<CmsTaxonomyCategory, "id" | "version" | "type" | "deletedAt"> | null {
	const name = readName(body.name);
	const parentId = body.parentId;
	const sortOrder = body.sortOrder;

	if (
		!name ||
		!validSlug(body.slug) ||
		!validateDescription(body.description) ||
		typeof body.color !== "string" ||
		!/^#[0-9a-fA-F]{6}$/.test(body.color) ||
		(parentId !== null &&
			(typeof parentId !== "string" ||
				!isCmsTaxonomyId(parentId))) ||
		typeof sortOrder !== "number" ||
		!Number.isSafeInteger(sortOrder) ||
		sortOrder < 0 ||
		sortOrder > 1_000_000
	) {
		return null;
	}

	return {
		slug: body.slug,
		name,
		description: body.description,
		color: body.color.toUpperCase(),
		parentId,
		sortOrder,
	};
}

function tagFields(
	body: Record<string, unknown>,
): Omit<CmsTaxonomyTag, "id" | "version" | "deletedAt"> | null {
	const name = readName(body.name);

	if (
		!name ||
		!validSlug(body.slug) ||
		!validateDescription(body.description)
	) {
		return null;
	}

	return {
		slug: body.slug,
		name,
		description: body.description,
	};
}

function validateCategoryParent(
	categories: CmsTaxonomyCategory[],
	categoryId: string | null,
	parentId: string | null,
	type: CmsTaxonomyContentType,
): string | null {
	if (parentId === null) {
		return null;
	}

	if (!isCmsTaxonomyId(parentId)) {
		return "親カテゴリーIDが不正です。";
	}

	if (parentId === categoryId) {
		return "自分自身を親カテゴリーには設定できません。";
	}

	const parent = categories.find(
		(category) =>
			category.id === parentId && !category.deletedAt,
	);

	if (!parent) {
		return "親カテゴリーが見つかりません。";
	}

	if (parent.type !== type) {
		return "異なる種別のカテゴリーを親には設定できません。";
	}

	if (parent.parentId !== null) {
		return "カテゴリーは最大2階層までです。";
	}

	if (
		categoryId &&
		categories.some(
			(category) =>
				category.parentId === categoryId && !category.deletedAt,
		)
	) {
		return "子カテゴリーを持つ親カテゴリーは子カテゴリーに変更できません。";
	}

	return null;
}

function hasDuplicateCategory(
	categories: CmsTaxonomyCategory[],
	type: CmsTaxonomyContentType,
	fields: Pick<CmsTaxonomyCategory, "slug" | "name">,
	excludingId?: string,
): boolean {
	return categories.some(
		(category) =>
			category.id !== excludingId &&
			category.type === type &&
			(
				category.slug === fields.slug ||
				taxonomyNameKey(category.name) ===
					taxonomyNameKey(fields.name)
			),
	);
}

function hasDuplicateTag(
	tags: CmsTaxonomyTag[],
	fields: Pick<CmsTaxonomyTag, "slug" | "name">,
	excludingId?: string,
): boolean {
	return tags.some(
		(tag) =>
			tag.id !== excludingId &&
			(
				tag.slug === fields.slug ||
				taxonomyNameKey(tag.name) ===
					taxonomyNameKey(fields.name)
			),
	);
}

function createAuditStatement(
	env: Env,
	userId: string,
	action: string,
	targetType: "category" | "tag",
	targetId: string,
	details: Record<string, unknown>,
) {
	return getCmsDatabase(env).prepare(`
		INSERT INTO cms_audit_logs (
			id,
			actor_id,
			action,
			target_type,
			target_id,
			details_json
		)
		VALUES (?, ?, ?, ?, ?, ?)
	`).bind(
		crypto.randomUUID(),
		userId,
		action,
		targetType,
		targetId,
		JSON.stringify(details),
	);
}

export const onRequestGet = withCmsApi(
	{ roles: ["admin", "editor"], csrf: false },
	async ({ env }, user) => {
		try {
			const taxonomy = await loadCmsTaxonomy(getCmsDatabase(env));

			return await respondWithTaxonomy(
				env,
				taxonomy,
				user.role === "editor",
			);
		} catch (error) {
			return taxonomyErrorResponse(error);
		}
	},
);

export const onRequestPost = withCmsApi(
	{ roles: ["admin", "editor"] },
	async ({ request, env }, user) => {
		try {
			const db = getCmsDatabase(env);
			const body: unknown = await request.json().catch(() => null);

			if (
				!isRecord(body) ||
				(body.kind !== "category" && body.kind !== "tag")
			) {
				return errorResponse(
					"作成する種別と内容を正しく指定してください。",
					400,
				);
			}

			const taxonomy = await loadCmsTaxonomy(db);

			if (body.kind === "category") {
				if (
					!hasOnlyKeys(body, [
						"kind",
						"type",
						"slug",
						"name",
						"description",
						"color",
						"parentId",
						"sortOrder",
					]) ||
					(
						body.type !== "guide" &&
						body.type !== "news" &&
						body.type !== "wiki"
					)
				) {
					return errorResponse(
						"カテゴリーの内容が不正です。",
						400,
					);
				}

				const type = body.type;
				const scopeError = requireEditorScope(user, type);

				if (scopeError) {
					return scopeError;
				}

				const fields = categoryFields(body);

				if (!fields) {
					return errorResponse(
						"カテゴリー名・slug・説明・色・並び順を確認してください。",
						400,
					);
				}

				const parentError = validateCategoryParent(
					taxonomy.categories,
					null,
					fields.parentId,
					type,
				);

				if (parentError) {
					return errorResponse(parentError, 400);
				}

				if (
					hasDuplicateCategory(
						taxonomy.categories,
						type,
						fields,
					)
				) {
					return errorResponse(
						"同じ種別のカテゴリー名またはslugが既にあります。",
						409,
					);
				}

				const id = crypto.randomUUID();
				const usage = await loadUsage(env);

				await db.batch([
					db.prepare(`
						INSERT INTO cms_categories (
							id,
							type,
							slug,
							name,
							name_key,
							description,
							color,
							parent_id,
							sort_order
						)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					`).bind(
						id,
						type,
						fields.slug,
						fields.name,
						taxonomyNameKey(fields.name),
						fields.description,
						fields.color,
						fields.parentId,
						fields.sortOrder,
					),
					createAuditStatement(
						env,
						user.id,
						"category.created",
						"category",
						id,
						{
							type,
							slug: fields.slug,
							name: fields.name,
						},
					),
				]);

				const updated: CmsTaxonomy = {
					...taxonomy,
					categories: [...taxonomy.categories, {
						id,
						version: 1,
						type,
						...fields,
					}],
				};

				return await respondWithTaxonomy(
					env,
					updated,
					user.role === "editor",
					201,
					usage,
				);
			}

			if (!hasOnlyKeys(body, ["kind", "slug", "name", "description"])) {
				return errorResponse("タグの内容が不正です。", 400);
			}

			const fields = tagFields(body);

			if (!fields) {
				return errorResponse(
					"タグ名・slug・説明を確認してください。",
					400,
				);
			}

			if (hasDuplicateTag(taxonomy.tags, fields)) {
				return errorResponse(
					"同じタグ名またはslugが既にあります。",
					409,
				);
			}

			const id = crypto.randomUUID();
			const usage = await loadUsage(env);

			await db.batch([
				db.prepare(`
					INSERT INTO cms_tags (
						id,
						slug,
						name,
						name_key,
						description
					)
					VALUES (?, ?, ?, ?, ?)
				`).bind(
					id,
					fields.slug,
					fields.name,
					taxonomyNameKey(fields.name),
					fields.description,
				),
				createAuditStatement(
					env,
					user.id,
					"tag.created",
					"tag",
					id,
					{
						slug: fields.slug,
						name: fields.name,
					},
				),
			]);

			const updated: CmsTaxonomy = {
				...taxonomy,
				tags: [...taxonomy.tags, {
					id,
					version: 1,
					...fields,
				}],
			};

			return await respondWithTaxonomy(
				env,
				updated,
				user.role === "editor",
				201,
				usage,
			);
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				return errorResponse(
					"同じ名前またはslugが既に登録されています。",
					409,
				);
			}

			return taxonomyErrorResponse(error);
		}
	},
);

export const onRequestPatch = withCmsApi(
	{ roles: ["admin", "editor"] },
	async ({ request, env }, user) => {
		try {
			const db = getCmsDatabase(env);
			const body: unknown = await request.json().catch(() => null);

			if (
				!isRecord(body) ||
				(body.kind !== "category" && body.kind !== "tag") ||
				!isCmsTaxonomyId(body.id)
			) {
				return errorResponse(
					"更新対象と内容を正しく指定してください。",
					400,
				);
			}

			const taxonomy = await loadCmsTaxonomy(db);
			let updatedTaxonomy: CmsTaxonomy;
			let responseUsage: TaxonomyUsage;

			if (body.kind === "category") {
				if (
					!hasOnlyKeys(body, [
						"kind",
						"id",
						"version",
						"slug",
						"name",
						"description",
						"color",
						"parentId",
						"sortOrder",
					])
				) {
					return errorResponse(
						"カテゴリーの内容が不正です。",
						400,
					);
				}

				if (!validVersion(body.version)) {
					return errorResponse("保存元のバージョンを指定してください。", 400);
				}

				const current = taxonomy.categories.find(
					(category) => category.id === body.id,
				);

				if (!current) {
					return errorResponse("カテゴリーが見つかりません。", 404);
				}

				if (current.deletedAt) {
					return errorResponse(
						"削除済みカテゴリーは編集できません。",
						409,
					);
				}

				if (current.version !== body.version) {
					return errorResponse(
						"カテゴリーが他のユーザーによって更新されています。再読み込みしてください。",
						409,
					);
				}

				const scopeError = requireEditorScope(user, current.type);

				if (scopeError) {
					return scopeError;
				}

				const fields = categoryFields(body);

				if (!fields) {
					return errorResponse(
						"カテゴリー名・slug・説明・色・並び順を確認してください。",
						400,
					);
				}

				const parentError = validateCategoryParent(
					taxonomy.categories,
					current.id,
					fields.parentId,
					current.type,
				);

				if (parentError) {
					return errorResponse(parentError, 400);
				}

				if (
					hasDuplicateCategory(
						taxonomy.categories,
						current.type,
						fields,
						current.id,
					)
				) {
					return errorResponse(
						"同じ種別のカテゴリー名またはslugが既にあります。",
						409,
					);
				}

				responseUsage = await loadUsage(env);

				if (
					current.slug === fields.slug &&
					current.name === fields.name &&
					current.description === fields.description &&
					current.color === fields.color &&
					current.parentId === fields.parentId &&
					current.sortOrder === fields.sortOrder
				) {
					const unchanged = await db.prepare(`
						SELECT id
						FROM cms_categories
						WHERE id = ?
							AND version = ?
							AND deleted_at IS NULL
					`).bind(current.id, body.version).first<{ id: string }>();

					if (!unchanged) {
						return errorResponse(
							"カテゴリーが他のユーザーによって更新されています。再読み込みしてください。",
							409,
						);
					}

					return await respondWithTaxonomy(
						env,
						taxonomy,
						user.role === "editor",
						200,
						responseUsage,
					);
				}

				const results = await db.batch([
					db.prepare(`
						UPDATE cms_categories
						SET
							slug = ?,
							name = ?,
							name_key = ?,
							description = ?,
							color = ?,
							parent_id = ?,
							sort_order = ?,
							version = version + 1,
							updated_at = datetime('now')
						WHERE id = ?
							AND deleted_at IS NULL
							AND version = ?
					`).bind(
						fields.slug,
						fields.name,
						taxonomyNameKey(fields.name),
						fields.description,
						fields.color,
						fields.parentId,
						fields.sortOrder,
						current.id,
						body.version,
					),
					db.prepare(`
						INSERT INTO cms_audit_logs (
							id,
							actor_id,
							action,
							target_type,
							target_id,
							details_json
						)
						SELECT ?, ?, 'category.updated', 'category', ?, ?
						WHERE changes() = 1
					`).bind(
						crypto.randomUUID(),
						user.id,
						current.id,
						JSON.stringify({
							type: current.type,
							slug: fields.slug,
							name: fields.name,
						}),
					),
				]);

				if (results[0]?.meta?.changes !== 1) {
					return errorResponse(
						"カテゴリーが他のユーザーによって更新されたか、更新されていません。再読み込みして確認してください。",
						409,
					);
				}

				updatedTaxonomy = {
					...taxonomy,
					categories: taxonomy.categories.map((category) =>
						category.id === current.id
							? { ...category, ...fields, version: current.version + 1 }
							: category,
					),
				};
			} else {
				if (
					!hasOnlyKeys(body, [
						"kind",
						"id",
						"version",
						"slug",
						"name",
						"description",
					])
				) {
					return errorResponse("タグの内容が不正です。", 400);
				}

				if (!validVersion(body.version)) {
					return errorResponse("保存元のバージョンを指定してください。", 400);
				}

				const current = taxonomy.tags.find(
					(tag) => tag.id === body.id,
				);

				if (!current) {
					return errorResponse("タグが見つかりません。", 404);
				}

				if (current.deletedAt) {
					return errorResponse(
						"削除済みタグは編集できません。",
						409,
					);
				}

				if (current.version !== body.version) {
					return errorResponse(
						"タグが他のユーザーによって更新されています。再読み込みしてください。",
						409,
					);
				}

				const usage = await loadUsage(env);
				if (user.role === "editor" && !usage.tagsComplete) {
					return errorResponse(
						"既存記事のタグ形式が不正なため、使用状況を確認できずタグを編集できません。記事データを修正してから再試行してください。",
						409,
					);
				}

				if (
					user.role === "editor" &&
					(usage.tags.get(current.id)?.guideNews ?? 0) > 0
				) {
					return errorResponse(
						"Guide・News記事で使用中のタグは編集できません。",
						403,
					);
				}

				const fields = tagFields(body);

				if (!fields) {
					return errorResponse(
						"タグ名・slug・説明を確認してください。",
						400,
					);
				}

				if (
					hasDuplicateTag(
						taxonomy.tags,
						fields,
						current.id,
					)
				) {
					return errorResponse(
						"同じタグ名またはslugが既にあります。",
						409,
					);
				}

				if (
					current.slug === fields.slug &&
					current.name === fields.name &&
					current.description === fields.description
				) {
					const unchanged = await db.prepare(`
						SELECT id
						FROM cms_tags
						WHERE id = ?
							AND version = ?
							AND deleted_at IS NULL
					`).bind(current.id, body.version).first<{ id: string }>();

					if (!unchanged) {
						return errorResponse(
							"タグが他のユーザーによって更新されています。再読み込みしてください。",
							409,
						);
					}

					return await respondWithTaxonomy(
						env,
						taxonomy,
						user.role === "editor",
						200,
						usage,
					);
				}

				const results = await db.batch([
					db.prepare(`
						UPDATE cms_tags
						SET
							slug = ?,
							name = ?,
							name_key = ?,
							description = ?,
							version = version + 1,
							updated_at = datetime('now')
						WHERE id = ?
							AND deleted_at IS NULL
							AND version = ?
					`).bind(
						fields.slug,
						fields.name,
						taxonomyNameKey(fields.name),
						fields.description,
						current.id,
						body.version,
					),
					db.prepare(`
						INSERT INTO cms_audit_logs (
							id,
							actor_id,
							action,
							target_type,
							target_id,
							details_json
						)
						SELECT ?, ?, 'tag.updated', 'tag', ?, ?
						WHERE changes() = 1
					`).bind(
						crypto.randomUUID(),
						user.id,
						current.id,
						JSON.stringify({
							slug: fields.slug,
							name: fields.name,
						}),
					),
				]);

				if (results[0]?.meta?.changes !== 1) {
					return errorResponse(
						"タグが他のユーザーによって更新されたか、更新されていません。再読み込みして確認してください。",
						409,
					);
				}

				responseUsage = usage;
				updatedTaxonomy = {
					...taxonomy,
					tags: taxonomy.tags.map((tag) =>
						tag.id === current.id
							? { ...tag, ...fields, version: current.version + 1 }
							: tag,
					),
				};
			}

			return await respondWithTaxonomy(
				env,
				updatedTaxonomy,
				user.role === "editor",
				200,
				responseUsage,
			);
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				return errorResponse(
					"同じ名前またはslugが既に登録されています。",
					409,
				);
			}

			return taxonomyErrorResponse(error);
		}
	},
);

export const onRequestDelete = withCmsApi(
	{ roles: ["admin"] },
	async ({ request, env }, user) => {
		try {
			const db = getCmsDatabase(env);
			const body: unknown = await request.json().catch(() => null);

			if (
				!isRecord(body) ||
				(body.kind !== "category" && body.kind !== "tag") ||
				!isCmsTaxonomyId(body.id) ||
				!hasOnlyKeys(body, ["kind", "id", "version"]) ||
				!validVersion(body.version)
			) {
				return errorResponse("削除対象を正しく指定してください。", 400);
			}

			const taxonomy = await loadCmsTaxonomy(db);
			const usage = await loadUsage(env);

			if (body.kind === "tag" && !usage.tagsComplete) {
				return errorResponse(
					"既存記事のタグ形式が不正なため、使用状況を確認できずタグを削除できません。記事データを修正してから再試行してください。",
					409,
				);
			}

			if (body.kind === "category") {
				const category = taxonomy.categories.find(
					(entry) => entry.id === body.id,
				);

				if (!category) {
					return errorResponse("カテゴリーが見つかりません。", 404);
				}

				if (category.deletedAt) {
					return errorResponse(
						"カテゴリーは既に削除されています。",
						409,
					);
				}

				if (category.version !== body.version) {
					return errorResponse(
						"カテゴリーが他のユーザーによって更新されています。再読み込みしてください。",
						409,
					);
				}

				const count = usage.categories.get(category.id) ?? 0;

				if (count > 0) {
					return errorResponse(
						`このカテゴリーは${count}件の記事で使用中のため削除できません。`,
						409,
					);
				}

									if (
					taxonomy.categories.some(
						(entry) =>
							entry.parentId === category.id && !entry.deletedAt,
					)
				) {
					return errorResponse(
						"子カテゴリーがある親カテゴリーは削除できません。先に子カテゴリーを整理してください。",
						409,
					);
				}

				const results = await db.batch([
					db.prepare(`
						UPDATE cms_categories
						SET
							deleted_at = datetime('now'),
							version = version + 1,
							updated_at = datetime('now')
						WHERE id = ?
							AND deleted_at IS NULL
							AND version = ?
							AND NOT EXISTS (
								SELECT 1
								FROM cms_articles AS article
								INNER JOIN cms_drafts AS draft
									ON draft.article_id = article.id
								WHERE draft.category_id = cms_categories.id
							)
					`).bind(category.id, body.version),
					db.prepare(`
						INSERT INTO cms_audit_logs (
							id,
							actor_id,
							action,
							target_type,
							target_id,
							details_json
						)
						SELECT ?, ?, 'category.archived', 'category', ?, ?
						WHERE changes() = 1
					`).bind(
						crypto.randomUUID(),
						user.id,
						category.id,
						JSON.stringify({
							type: category.type,
							slug: category.slug,
							name: category.name,
						}),
					),
				]);

				if (results[0]?.meta?.changes !== 1) {
					return errorResponse(
						"カテゴリーは既に削除されているか、更新されていません。",
						409,
					);
				}
			} else {
				const tag = taxonomy.tags.find(
					(entry) => entry.id === body.id,
				);

				if (!tag) {
					return errorResponse("タグが見つかりません。", 404);
				}

				if (tag.deletedAt) {
					return errorResponse(
						"タグは既に削除されています。",
						409,
					);
				}

				if (tag.version !== body.version) {
					return errorResponse(
						"タグが他のユーザーによって更新されています。再読み込みしてください。",
						409,
					);
				}

				const count = usage.tags.get(tag.id)?.total ?? 0;

				if (count > 0) {
					return errorResponse(
						`このタグは${count}件の記事で使用中のため削除できません。`,
						409,
					);
				}

				const results = await db.batch([
					db.prepare(`
						UPDATE cms_tags
						SET
							deleted_at = datetime('now'),
							version = version + 1,
							updated_at = datetime('now')
						WHERE id = ?
							AND deleted_at IS NULL
							AND version = ?
							AND NOT EXISTS (
								SELECT 1
								FROM cms_articles AS article
								INNER JOIN cms_drafts AS draft
									ON draft.article_id = article.id
								INNER JOIN json_each(draft.tags_json) AS article_tag
									ON article_tag.value = cms_tags.id
							)
					`).bind(tag.id, body.version),
					db.prepare(`
						INSERT INTO cms_audit_logs (
							id,
							actor_id,
							action,
							target_type,
							target_id,
							details_json
						)
						SELECT ?, ?, 'tag.archived', 'tag', ?, ?
						WHERE changes() = 1
					`).bind(
						crypto.randomUUID(),
						user.id,
						tag.id,
						JSON.stringify({
							slug: tag.slug,
							name: tag.name,
						}),
					),
				]);

				if (results[0]?.meta?.changes !== 1) {
					return errorResponse(
						"タグは既に削除されているか、更新されていません。",
						409,
					);
				}
			}

			const updated = await loadCmsTaxonomy(db);

			return await respondWithTaxonomy(
				env,
				updated,
				user.role === "editor",
			);
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				return errorResponse(
					"同じ名前またはslugが既に登録されています。",
					409,
				);
			}

			return taxonomyErrorResponse(error);
		}
	},
);
