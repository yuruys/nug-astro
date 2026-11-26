/**
 * yuruport CMS CSRF protection.
 *
 * Mutating requests must have an Origin header
 * matching the request's own origin.
 */

export interface CmsCsrfResult {
    success: boolean;
    message?: string;
}

const SAFE_METHODS = new Set([
    "GET",
    "HEAD",
    "OPTIONS",
]);

/**
 * Check whether the request requires CSRF verification.
 */
export function requiresCsrfVerification(request: Request): boolean {
    return !SAFE_METHODS.has(request.method.toUpperCase());
}

/**
 * Verify the Origin header for mutating requests.
 */
export function verifyCmsCsrf(request: Request): CmsCsrfResult {
    if (!requiresCsrfVerification(request)) {
        return {
            success: true,
        };
    }

    const origin = request.headers.get("Origin");

    if (!origin) {
        return {
            success: false,
            message: "Originヘッダーがありません。",
        };
    }

    try {
        const requestOrigin = new URL(request.url).origin;
        const suppliedOrigin = new URL(origin).origin;

        if (suppliedOrigin !== requestOrigin) {
            return {
                success: false,
                message: "不正なリクエストです。",
            };
        }
    } catch {
        return {
            success: false,
            message: "Originヘッダーが不正です。",
        };
    }

    return {
        success: true,
    };
}