import { withCmsApi } from "./_handler";
import { errorResponse, successResponse } from "./_response";

export const onRequestGet = withCmsApi(
	{ roles: ["admin"], csrf: false },
	async ({ env, request }) => {
		const url = new URL(request.url);
		const q = url.searchParams.get("q")?.trim() ?? "";
		const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
		const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get("page_size") ?? "50") || 50));
		const offset = (page - 1) * pageSize;

		const where = q ? "WHERE u.display_name LIKE ? OR u.email LIKE ?" : "";
		const bindings = q ? [`%${q}%`, `%${q}%`] : [];
		const count = await env.DB.prepare(`
			SELECT COUNT(*) AS total FROM users AS u ${where}
		`).bind(...bindings).first<{ total: number }>();
		const rows = await env.DB.prepare(`
			SELECT u.id, u.display_name, u.email, u.avatar_url, u.role, u.created_at, u.updated_at,
				COUNT(CASE WHEN s.expires_at > datetime('now') THEN 1 ELSE NULL END) AS active_sessions
			FROM users AS u
			LEFT JOIN sessions AS s ON s.user_id = u.id
			${where}
			GROUP BY u.id, u.display_name, u.email, u.avatar_url, u.role, u.created_at, u.updated_at
			ORDER BY u.created_at DESC
			LIMIT ? OFFSET ?
		`).bind(...bindings, pageSize, offset).all();

		return successResponse({
			users: rows.results,
			pagination: {
				page,
				page_size: pageSize,
				total: count?.total ?? 0,
				total_pages: Math.ceil((count?.total ?? 0) / pageSize),
			},
		});
	},
);

export const onRequestPut = withCmsApi(
	{ roles: ["admin"] },
	async ({ request, env }, user) => {
		const body = await request.json().catch(() => null);
		if (!body || typeof body !== "object" || Array.isArray(body)) {
			return errorResponse("JSONオブジェクトのリクエストが必要です。", 400);
		}
		const values = body as Record<string, unknown>;
		if (typeof values.id !== "string" || typeof values.role !== "string") {
			return errorResponse("idとroleは必須です。", 400);
		}
		if (!["user", "editor", "admin"].includes(values.role)) {
			return errorResponse("roleが不正です。", 400);
		}
		if (values.id === user.id && values.role !== "admin") {
			return errorResponse("自分自身の管理者権限は外せません。", 409);
		}

		const current = await env.DB.prepare(`
			SELECT id, role FROM users WHERE id = ? LIMIT 1
		`).bind(values.id).first<{ id: string; role: string }>();
		if (!current) {
			return errorResponse("ユーザーが見つかりません。", 404);
		}

		const now = new Date().toISOString();
		await env.DB.batch([
			env.DB.prepare(`
				UPDATE users SET role = ?, updated_at = ? WHERE id = ?
			`).bind(values.role, now, values.id),
			env.DB.prepare(`
				INSERT INTO audit_logs (id, user_id, action, target_type, target_id, metadata, created_at)
				VALUES (?, ?, 'admin.user.role.update', 'user', ?, ?, ?)
			`).bind(
				crypto.randomUUID(),
				user.id,
				values.id,
				JSON.stringify({ before: current.role, after: values.role }),
				now,
			),
		]);
		const updated = await env.DB.prepare(`
			SELECT id, display_name, email, avatar_url, role, created_at, updated_at
			FROM users WHERE id = ? LIMIT 1
		`).bind(values.id).first();
		return successResponse({ user: updated });
	},
);
