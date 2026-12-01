import type { CmsUser } from "../../_auth";

import {
    canManageArticleType,
    isValidArticleId,
} from "../../_articles";

import { withCmsApi } from "../../_handler";
import { getCmsDatabase } from "../../../../../src/lib/cms/db";
import {
    errorResponse,
    successResponse,
} from "../../_response";

interface LockRow {
    user_id: string;
    expires_at: string;
}

interface LockExtensionDiagnostics {
    lock_row_exists: number;
    user_id_matches: number;
    token_hash_matches: number;
    lock_unexpired: number;
    article_editable: number;
}

interface ArticleRow {
    id: string;
    type: "guide" | "news" | "wiki";
    status: "draft" | "published" | "trash";
}

const LOCK_DURATION_MINUTES = 5;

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

/**
 * Generate a cryptographically secure lock token.
 */
function generateLockToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));

    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

/**
 * Hash a lock token using SHA-256.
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
 * Read and validate a lock token from the request body.
 */
async function readLockToken(request: Request): Promise<string | null> {
    try {
        const body: unknown = await request.json();

        if (
            typeof body !== "object" ||
            body === null ||
            !("lock_token" in body)
        ) {
            return null;
        }

        const token = (body as { lock_token?: unknown }).lock_token;

        if (
            typeof token !== "string" ||
            !/^[a-f0-9]{64}$/i.test(token)
        ) {
            return null;
        }

        return token;
    } catch {
        return null;
    }
}

/**
 * Get the display name of the lock owner.
 *
 * User information is stored in the existing DB,
 * while lock information is stored in CMS_DB.
 */
async function getLockOwner(
    db: D1Database,
    userId: string,
): Promise<string> {
    const user = await db.prepare(`
        SELECT display_name
        FROM users
        WHERE id = ?
        LIMIT 1
    `)
        .bind(userId)
        .first<{ display_name: string }>();

    return user?.display_name ?? "不明なユーザー";
}

/**
 * Check whether the current user can manage the article.
 */
async function getAccessibleArticle(
    env: Env,
    articleId: string,
    user: CmsUser,
): Promise<
    | { success: true; article: ArticleRow }
    | { success: false; response: Response }
> {
    const db = getCmsDatabase(env);

    const article = await db.prepare(`
        SELECT id, type, status
        FROM cms_articles
        WHERE id = ?
        LIMIT 1
    `)
        .bind(articleId)
        .first<ArticleRow>();

    if (!article) {
        return {
            success: false,
            response: errorResponse("記事が見つかりません。", 404),
        };
    }

    if (!canManageArticleType(user, article.type)) {
        return {
            success: false,
            response: errorResponse(
                "この記事を編集する権限がありません。",
                403,
            ),
        };
    }

    if (article.status === "trash") {
        return {
            success: false,
            response: errorResponse(
                "ゴミ箱内の記事は編集できません。",
                409,
            ),
        };
    }

    return {
        success: true,
        article,
    };
}

/**
 * Validate the article ID.
 */
function validateArticleId(articleId: string): Response | null {
    if (!isValidArticleId(articleId)) {
        return errorResponse("記事IDが不正です。", 400);
    }

    return null;
}

/**
 * GET /api/cms/articles/:id/lock
 *
 * Return the current lock status.
 */
export const onRequestGet = withCmsApi(
    {},
    async ({ env, params }, user) => {
        const articleId = getArticleId(params.id);

        if (!articleId) {
            return errorResponse("記事IDが指定されていません。", 400);
        }

        const invalidId = validateArticleId(articleId);
        if (invalidId) return invalidId;

        const accessible = await getAccessibleArticle(
            env,
            articleId,
            user,
        );

        if (!accessible.success) {
            return accessible.response;
        }

        const db = getCmsDatabase(env);

        const lock = await db.prepare(`
            SELECT user_id, expires_at
            FROM cms_edit_locks
            WHERE article_id = ?
                AND datetime(expires_at) > datetime('now')
            LIMIT 1
        `)
            .bind(articleId)
            .first<LockRow>();

        if (!lock) {
            return successResponse({
                locked: false,
                owner: null,
                isMine: false,
            });
        }

        const displayName = await getLockOwner(
            env.DB,
            lock.user_id,
        );

        return successResponse({
            locked: true,
            owner: {
                id: lock.user_id,
                display_name: displayName,
            },
            isMine: lock.user_id === user.id,
            expires_at: lock.expires_at,
        });
    },
);

/**
 * POST /api/cms/articles/:id/lock
 *
 * Acquire an editing lock.
 *
 * An expired lock can be replaced.
 * An active lock held by the same user can be renewed
 * with a newly generated token.
 */
export const onRequestPost = withCmsApi(
    {},
    async ({ env, params }, user) => {
        const articleId = getArticleId(params.id);

        if (!articleId) {
            return errorResponse("記事IDが指定されていません。", 400);
        }

        const invalidId = validateArticleId(articleId);
        if (invalidId) return invalidId;

        const accessible = await getAccessibleArticle(
            env,
            articleId,
            user,
        );

        if (!accessible.success) {
            return accessible.response;
        }

        const db = getCmsDatabase(env);

        const token = generateLockToken();
        const tokenHash = await hashLockToken(token);

        const result = await db.prepare(`
            INSERT INTO cms_edit_locks (
                article_id,
                user_id,
                token_hash,
                heartbeat_at,
                expires_at
            )
            SELECT
                ?,
                ?,
                ?,
                datetime('now'),
                datetime('now', '+${LOCK_DURATION_MINUTES} minutes')
            WHERE EXISTS (
                SELECT 1
                FROM cms_articles
                WHERE id = ?
                    AND type = ?
                    AND status IN ('draft', 'published')
            )
            ON CONFLICT(article_id) DO UPDATE SET
                user_id = excluded.user_id,
                token_hash = excluded.token_hash,
                heartbeat_at = datetime('now'),
                expires_at = datetime(
                    'now',
                    '+${LOCK_DURATION_MINUTES} minutes'
                )
            WHERE
                datetime(cms_edit_locks.expires_at) <= datetime('now')
                OR (
                    cms_edit_locks.user_id = excluded.user_id
                    AND datetime(cms_edit_locks.expires_at) > datetime('now')
                )
        `)
            .bind(
                articleId,
                user.id,
                tokenHash,
                articleId,
                accessible.article.type,
            )
            .run();

        if ((result.meta?.changes ?? 0) !== 1) {
            const currentLock = await db.prepare(`
                SELECT user_id
                FROM cms_edit_locks
                WHERE article_id = ?
                    AND datetime(expires_at) > datetime('now')
                LIMIT 1
            `)
                .bind(articleId)
                .first<{ user_id: string }>();

            if (currentLock) {
                const displayName = await getLockOwner(
                    env.DB,
                    currentLock.user_id,
                );

                return errorResponse(
                    `この記事は現在「${displayName}」が編集中です。`,
                    409,
                );
            }

            return errorResponse(
                "ロックを取得できませんでした。記事の状態を確認してください。",
                409,
            );
        }

        return successResponse({
            locked: true,
            lock_token: token,
            expires_in_seconds: LOCK_DURATION_MINUTES * 60,
        });
    },
);

/**
 * PUT /api/cms/articles/:id/lock
 *
 * Extend an existing editing lock.
 */
export const onRequestPut = withCmsApi(
    {},
    async ({ request, env, params }, user) => {
        const articleId = getArticleId(params.id);

        if (!articleId) {
            return errorResponse("記事IDが指定されていません。", 400);
        }

        const invalidId = validateArticleId(articleId);
        if (invalidId) return invalidId;

        const accessible = await getAccessibleArticle(
            env,
            articleId,
            user,
        );

        if (!accessible.success) {
            return accessible.response;
        }

        const token = await readLockToken(request);

        if (!token) {
            return errorResponse(
                "ロックトークンが必要です。",
                400,
            );
        }

        const tokenHash = await hashLockToken(token);
        const db = getCmsDatabase(env);

        const result = await db.prepare(`
            UPDATE cms_edit_locks
            SET
                heartbeat_at = datetime('now'),
                expires_at = datetime(
                    'now',
                    '+${LOCK_DURATION_MINUTES} minutes'
                )
            WHERE article_id = ?
                AND user_id = ?
                AND token_hash = ?
                AND datetime(expires_at) > datetime('now')
                AND EXISTS (
                    SELECT 1
                    FROM cms_articles
                    WHERE cms_articles.id = cms_edit_locks.article_id
                        AND cms_articles.status IN ('draft', 'published')
                )
        `)
            .bind(
                articleId,
                user.id,
                tokenHash,
            )
            .run();

        if ((result.meta?.changes ?? 0) !== 1) {
            try {
                const diagnostics = await db.prepare(`
                    SELECT
                        EXISTS (
                            SELECT 1
                            FROM cms_edit_locks
                            WHERE article_id = ?
                        ) AS lock_row_exists,
                        EXISTS (
                            SELECT 1
                            FROM cms_edit_locks
                            WHERE article_id = ?
                                AND user_id = ?
                        ) AS user_id_matches,
                        EXISTS (
                            SELECT 1
                            FROM cms_edit_locks
                            WHERE article_id = ?
                                AND token_hash = ?
                        ) AS token_hash_matches,
                        EXISTS (
                            SELECT 1
                            FROM cms_edit_locks
                            WHERE article_id = ?
                                AND datetime(expires_at) > datetime('now')
                        ) AS lock_unexpired,
                        EXISTS (
                            SELECT 1
                            FROM cms_articles
                            WHERE id = ?
                                AND status IN ('draft', 'published')
                        ) AS article_editable
                `)
                    .bind(
                        articleId,
                        articleId,
                        user.id,
                        articleId,
                        tokenHash,
                        articleId,
                        articleId,
                    )
                    .first<LockExtensionDiagnostics>();

                if (!diagnostics) {
                    throw new Error("Lock diagnostics query returned no result.");
                }

                console.warn("[CMS lock] extension rejected", {
                    lockRowExists: diagnostics.lock_row_exists === 1,
                    userIdMatches: diagnostics.user_id_matches === 1,
                    tokenHashMatches: diagnostics.token_hash_matches === 1,
                    lockUnexpired: diagnostics.lock_unexpired === 1,
                    articleEditable: diagnostics.article_editable === 1,
                });
            } catch {
                console.error("[CMS lock] extension diagnostics unavailable");
            }

            return errorResponse(
                "ロックを延長できませんでした。ロックが失効している可能性があります。",
                409,
            );
        }

        return successResponse({
            locked: true,
            expires_in_seconds: LOCK_DURATION_MINUTES * 60,
        });
    },
);

/**
 * DELETE /api/cms/articles/:id/lock
 *
 * Release the current user's editing lock.
 */
export const onRequestDelete = withCmsApi(
    {},
    async ({ request, env, params }, user) => {
        const articleId = getArticleId(params.id);

        if (!articleId) {
            return errorResponse("記事IDが指定されていません。", 400);
        }

        const invalidId = validateArticleId(articleId);
        if (invalidId) return invalidId;

        const accessible = await getAccessibleArticle(
            env,
            articleId,
            user,
        );

        if (!accessible.success) {
            return accessible.response;
        }

        const token = await readLockToken(request);

        if (!token) {
            return errorResponse(
                "ロックトークンが必要です。",
                400,
            );
        }

        const tokenHash = await hashLockToken(token);
        const db = getCmsDatabase(env);

        const result = await db.prepare(`
            DELETE FROM cms_edit_locks
            WHERE article_id = ?
                AND user_id = ?
                AND token_hash = ?
        `)
            .bind(
                articleId,
                user.id,
                tokenHash,
            )
            .run();

        if ((result.meta?.changes ?? 0) !== 1) {
            return errorResponse(
                "ロックを解除できませんでした。既に解除されている可能性があります。",
                409,
            );
        }

        return successResponse({
            locked: false,
        });
    },
);