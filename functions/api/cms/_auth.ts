/**
 * yuruport CMS authentication and authorization.
 *
 * Authentication uses the existing DB and nug_session cookie.
 * CMS data is stored separately in CMS_DB.
 */

export type CmsRole = "user" | "editor" | "admin";

export interface CmsUser {
    id: string;
    displayName: string;
    role: CmsRole;
}

export interface CmsAuthEnvironment {
    DB: D1Database;
}

export type CmsAuthResult =
    | {
          success: true;
          user: CmsUser;
      }
    | {
          success: false;
          status: 401;
          message: string;
      };

function getSessionId(request: Request): string | null {
    const cookieHeader = request.headers.get("Cookie");

    if (!cookieHeader) {
        return null;
    }

    const matchingCookies = cookieHeader
        .split(";")
        .map((cookie) => cookie.trim())
        .filter((cookie) => cookie.startsWith("nug_session="));

    // Reject missing or duplicate session cookies.
    if (matchingCookies.length !== 1) {
        return null;
    }

    const rawValue = matchingCookies[0].slice("nug_session=".length);

    if (!rawValue) {
        return null;
    }

    try {
        const sessionId = decodeURIComponent(rawValue);

        return sessionId.length > 0 ? sessionId : null;
    } catch {
        return null;
    }
}

/**
 * Authenticate the current request using the existing login session.
 */
export async function authenticateCmsUser(
    request: Request,
    env: CmsAuthEnvironment,
): Promise<CmsAuthResult> {
    const sessionId = getSessionId(request);

    if (!sessionId) {
        return {
            success: false,
            status: 401,
            message: "ログインが必要です。",
        };
    }

    const user = await env.DB.prepare(`
        SELECT
            u.id,
            u.display_name,
            u.role
        FROM sessions AS s
        INNER JOIN users AS u
            ON s.user_id = u.id
        WHERE
            s.id = ?
            AND s.expires_at > datetime('now')
        LIMIT 1
    `)
        .bind(sessionId)
        .first<{
            id: string;
            display_name: string;
            role: string;
        }>();

    if (!user) {
        return {
            success: false,
            status: 401,
            message: "ログインセッションが無効です。",
        };
    }

    if (
        user.role !== "user" &&
        user.role !== "editor" &&
        user.role !== "admin"
    ) {
        return {
            success: false,
            status: 401,
            message: "ユーザー情報を確認できません。",
        };
    }

    return {
        success: true,
        user: {
            id: user.id,
            displayName: user.display_name,
            role: user.role,
        },
    };
}

/**
 * Check whether a user has one of the required roles.
 */
export function hasCmsRole(
    user: CmsUser,
    allowedRoles: readonly CmsRole[],
): boolean {
    return allowedRoles.includes(user.role);
}