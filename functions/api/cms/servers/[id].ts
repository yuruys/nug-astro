import { withCmsApi } from "../_handler";
import { errorResponse, successResponse } from "../_response";

export const onRequestPut = withCmsApi(
	{ roles: ["admin"] },
	async ({ request, env, params }, user) => {
		const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
		const id = Number(rawId);
		if (!Number.isInteger(id) || id <= 0) {
			return errorResponse("サーバーIDが不正です。", 400);
		}

		const body = await request.json().catch(() => null);
		if (!body || typeof body !== "object" || Array.isArray(body)) {
			return errorResponse("JSONオブジェクトのリクエストが必要です。", 400);
		}
		const values = body as Record<string, unknown>;
		if (typeof values.name !== "string") {
			return errorResponse("nameは必須です。", 400);
		}
		const name = values.name.trim();
		if (!name) {
			return errorResponse("nameは空にできません。", 400);
		}
		const description = typeof values.description === "string" ? values.description.trim() || null : null;
		if (values.enabled !== undefined && values.enabled !== true && values.enabled !== false && values.enabled !== 0 && values.enabled !== 1) {
			return errorResponse("enabledが不正です。", 400);
		}
		const enabled = values.enabled === false || values.enabled === 0 ? 0 : 1;

		const current = await env.DB.prepare(`
			SELECT id, slug, name, description, enabled, created_at, updated_at
			FROM servers WHERE id = ? LIMIT 1
		`).bind(id).first<Record<string, unknown>>();
		if (!current) {
			return errorResponse("サーバーが見つかりません。", 404);
		}

		const now = new Date().toISOString();
		await env.DB.batch([
			env.DB.prepare(`
				UPDATE servers SET name = ?, description = ?, enabled = ?, updated_at = ?
				WHERE id = ?
			`).bind(name, description, enabled, now, id),
			env.DB.prepare(`
				INSERT INTO audit_logs (id, user_id, action, target_type, target_id, metadata, created_at)
				VALUES (?, ?, 'admin.server.update', 'server', ?, ?, ?)
			`).bind(
				crypto.randomUUID(),
				user.id,
				String(id),
				JSON.stringify({ id, slug: current.slug, before: current, after: { name, description, enabled } }),
				now,
			),
		]);

		const server = await env.DB.prepare(`
			SELECT id, slug, name, description, enabled, created_at, updated_at
			FROM servers WHERE id = ? LIMIT 1
		`).bind(id).first();
		return successResponse({ server });
	},
);
