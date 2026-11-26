/**
 * yuruport CMS common API handler.
 *
 * Provides:
 * - Authentication
 * - Role authorization
 * - CSRF verification
 * - Common error handling
 */

import type {
    CmsRole,
    CmsUser,
} from "./_auth";

import {
    authenticateCmsUser,
    hasCmsRole,
} from "./_auth";

import {
    verifyCmsCsrf,
} from "./_csrf";

import {
    errorResponse,
    internalServerErrorResponse,
} from "./_response";

export interface CmsHandlerOptions {
    /**
     * Allowed roles.
     * When omitted, all authenticated roles are allowed.
     */
    roles?: readonly CmsRole[];

    /**
     * Whether to verify CSRF.
     * Defaults to true.
     */
    csrf?: boolean;
}

type CmsContext = Parameters<PagesFunction<Env>>[0];

type CmsRouteHandler = (
    context: CmsContext,
    user: CmsUser,
) => Response | Promise<Response>;

/**
 * Wrap a CMS API route with common security checks.
 */
export function withCmsApi(
    options: CmsHandlerOptions,
    handler: CmsRouteHandler,
): PagesFunction<Env> {
    return async (context) => {
        try {
            // CSRF verification
            if (options.csrf !== false) {
                const csrfResult = verifyCmsCsrf(context.request);

                if (!csrfResult.success) {
                    return errorResponse(
                        "不正なリクエストです。",
                        403,
                    );
                }
            }

            // Authentication
            const authResult = await authenticateCmsUser(
                context.request,
                context.env,
            );

            if (!authResult.success) {
                return errorResponse(
                    authResult.message,
                    authResult.status,
                );
            }

            // Authorization
            if (
                options.roles &&
                !hasCmsRole(authResult.user, options.roles)
            ) {
                return errorResponse(
                    "この操作を実行する権限がありません。",
                    403,
                );
            }

            // Execute the actual route handler
            return await handler(
                context,
                authResult.user,
            );
        } catch {
            // Do not expose internal errors to clients.
            return internalServerErrorResponse();
        }
    };
}