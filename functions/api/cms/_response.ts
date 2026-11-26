/**
 * yuruport CMS API response helpers.
 */

export interface CmsApiError {
    success: false;
    error: {
        message: string;
    };
}

export interface CmsApiSuccess<T = unknown> {
    success: true;
    data: T;
}

/**
 * Create a JSON response.
 */
export function jsonResponse<T>(
    data: T,
    status = 200,
    additionalHeaders?: HeadersInit,
): Response {
    const headers = new Headers(additionalHeaders);

    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");

    return new Response(JSON.stringify(data), {
        status,
        headers,
    });
}

/**
 * Create a successful API response.
 */
export function successResponse<T>(
    data: T,
    status = 200,
): Response {
    const body: CmsApiSuccess<T> = {
        success: true,
        data,
    };

    return jsonResponse(body, status);
}

/**
 * Create an error API response.
 */
export function errorResponse(
    message: string,
    status: number,
): Response {
    const body: CmsApiError = {
        success: false,
        error: {
            message,
        },
    };

    return jsonResponse(body, status);
}

/**
 * Create a generic internal server error response.
 */
export function internalServerErrorResponse(): Response {
    return errorResponse(
        "サーバー内部でエラーが発生しました。",
        500,
    );
}