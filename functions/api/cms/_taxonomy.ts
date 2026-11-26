
import { errorResponse } from "./_response";

export type CmsTaxonomyContentType = "guide" | "news" | "wiki";

export interface CmsTaxonomyCategory {
        id: string;
        type: CmsTaxonomyContentType;
        slug: string;
        name: string;
        description: string;
        color: string;
        parentId: string | null;
        sortOrder: number;
        deletedAt?: string;
}

export interface CmsTaxonomyTag {
        id: string;
        slug: string;
        name: string;
        description: string;
        deletedAt?: string;
}

export interface CmsTaxonomy {
        schemaVersion: 1;
        categories: CmsTaxonomyCategory[];
        tags: CmsTaxonomyTag[];
}

export class CmsTaxonomyError extends Error {
        constructor(readonly status: number, message: string) {
                super(message);
        }
}

const ID_PATTERN =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isCmsTaxonomyId(value: unknown): value is string {
        return typeof value === "string" && ID_PATTERN.test(value);
}

export function normalizeTaxonomyName(value: string): string {
        return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function taxonomyNameKey(value: string): string {
        return normalizeTaxonomyName(value).toLocaleLowerCase("ja-JP");
}

interface CategoryRow {
        id: string;
        type: CmsTaxonomyContentType;
        slug: string;
        name: string;
        description: string;
        color: string;
        parent_id: string | null;
        sort_order: number;
        deleted_at: string | null;
}

interface TagRow {
        id: string;
        slug: string;
        name: string;
        description: string;
        deleted_at: string | null;
}

function mapCategory(row: CategoryRow): CmsTaxonomyCategory {
        return {
                id: row.id,
                type: row.type,
                slug: row.slug,
                name: row.name,
                description: row.description,
                color: row.color,
                parentId: row.parent_id,
                sortOrder: row.sort_order,
                ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
        };
}

function mapTag(row: TagRow): CmsTaxonomyTag {
        return {
                id: row.id,
                slug: row.slug,
                name: row.name,
                description: row.description,
                ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
        };
}

/**
 * CMS D1からカテゴリ・タグを取得する。
 * 論理削除済みのデータも含めて取得する。
 */
export async function loadCmsTaxonomy(db: D1Database): Promise<CmsTaxonomy> {
        try {
                const [categoryResult, tagResult] = await Promise.all([
                        db.prepare(`
                                SELECT
                                        id,
                                        type,
                                        slug,
                                        name,
                                        description,
                                        color,
                                        parent_id,
                                        sort_order,
                                        deleted_at
                                FROM cms_categories
                                ORDER BY type, sort_order, name
                        `).all<CategoryRow>(),

                        db.prepare(`
                                SELECT
                                        id,
                                        slug,
                                        name,
                                        description,
                                        deleted_at
                                FROM cms_tags
                                ORDER BY name
                        `).all<TagRow>(),
                ]);

                return {
                        schemaVersion: 1,
                        categories: (categoryResult.results ?? []).map(mapCategory),
                        tags: (tagResult.results ?? []).map(mapTag),
                };
        } catch (error) {
                console.error("Failed to load CMS taxonomy from D1:", error);
                throw new CmsTaxonomyError(
                        500,
                        "カテゴリ・タグの読み込みに失敗しました。",
                );
        }
}

/**
 * 記事に設定するカテゴリ・タグが有効か検証する。
 *
 * 論理削除済みの分類は、編集前から同じ記事に設定されていた場合のみ
 * 維持できる。新規設定や別の分類への変更には使用できない。
 */
export async function validateCmsArticleTaxonomy(
        db: D1Database,
        type: CmsTaxonomyContentType,
        categoryId: string | null,
        tagIds: string[],
        existingCategoryId: string | null,
        existingTagIds: string[],
): Promise<Response | null> {
        if (tagIds.length > 10) {
                return errorResponse(
                        "タグは1記事につき10個までです。",
                        400,
                );
        }

        if (new Set(tagIds).size !== tagIds.length) {
                return errorResponse(
                        "同じタグを複数回設定することはできません。",
                        400,
                );
        }

        try {
                if (categoryId !== null) {
                        const category = await db.prepare(`
                                SELECT id, type, deleted_at
                                FROM cms_categories
                                WHERE id = ?
                        `).bind(categoryId).first<{
                                id: string;
                                type: CmsTaxonomyContentType;
                                deleted_at: string | null;
                        }>();

                        if (!category) {
                                if (categoryId !== existingCategoryId) {
                                        return errorResponse(
                                                "指定されたカテゴリが見つかりません。",
                                                400,
                                        );
                                }
                        } else if (category.type !== type) {
                                return errorResponse(
                                        "記事種別と異なるカテゴリは設定できません。",
                                        400,
                                );
                        } else if (
                                category.deleted_at &&
                                categoryId !== existingCategoryId
                        ) {
                                return errorResponse(
                                        "削除済みカテゴリは新たに設定できません。",
                                        400,
                                );
                        }
                }

                for (const tagId of tagIds) {
                        const tag = await db.prepare(`
                                SELECT id, deleted_at
                                FROM cms_tags
                                WHERE id = ?
                        `).bind(tagId).first<{
                                id: string;
                                deleted_at: string | null;
                        }>();

                        if (!tag) {
                                if (!existingTagIds.includes(tagId)) {
                                        return errorResponse(
                                                "指定されたタグが見つかりません。",
                                                400,
                                        );
                                }
                        } else if (
                                tag.deleted_at &&
                                !existingTagIds.includes(tagId)
                        ) {
                                return errorResponse(
                                        "削除済みタグは新たに設定できません。",
                                        400,
                                );
                        }
                }

                return null;
        } catch (error) {
                console.error("Failed to validate CMS article taxonomy:", error);
                return errorResponse(
                        "カテゴリ・タグの検証に失敗しました。",
                        500,
                );
        }
}

export function taxonomyErrorResponse(error: unknown): Response {
        if (error instanceof CmsTaxonomyError) {
                return errorResponse(error.message, error.status);
        }

        console.error("CMS taxonomy request failed:", error);

        return errorResponse(
                "カテゴリ・タグの処理に失敗しました。",
                500,
        );
}