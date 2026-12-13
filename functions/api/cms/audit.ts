import { withCmsApi } from "./_handler";
import { successResponse } from "./_response";

export const onRequestGet = withCmsApi(
	{ roles: ["admin"], csrf: false },
	async ({ env, request }) => {
		const url = new URL(request.url);
		const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? "100") || 100));

		const [legacy, cms] = await Promise.all([
			env.DB.prepare(`
				SELECT a.id, a.user_id, a.action, a.target_type, a.target_id, a.metadata, a.created_at,
					u.display_name AS actor_name
				FROM audit_logs AS a
				LEFT JOIN users AS u ON u.id = a.user_id
				ORDER BY a.created_at DESC
				LIMIT ?
			`).bind(limit).all(),
			env.CMS_DB.prepare(`
				SELECT id, actor_id, action, target_type, target_id, details_json, created_at
				FROM cms_audit_logs
				ORDER BY created_at DESC
				LIMIT ?
			`).bind(limit).all(),
		]);

		const cmsActorIds = [...new Set(cms.results.map((row: any) => row.actor_id).filter(Boolean))];
		let actors = new Map<string, string>();
		if (cmsActorIds.length > 0) {
			const placeholders = cmsActorIds.map(() => "?").join(",");
			const users = await env.DB.prepare(`
				SELECT id, display_name FROM users WHERE id IN (${placeholders})
			`).bind(...cmsActorIds).all<{ id: string; display_name: string }>();
			actors = new Map(users.results.map((row) => [row.id, row.display_name]));
		}

		const entries = [
			...legacy.results.map((row: any) => ({
				id: row.id,
				source: "legacy",
				created_at: row.created_at,
				action: row.action,
				target_type: row.target_type,
				target_id: row.target_id,
				actor_id: row.user_id,
				actor_name: row.actor_name || "不明",
				details: row.metadata,
			})),
			...cms.results.map((row: any) => ({
				id: row.id,
				source: "cms",
				created_at: row.created_at,
				action: row.action,
				target_type: row.target_type,
				target_id: row.target_id,
				actor_id: row.actor_id,
				actor_name: actors.get(row.actor_id) || "不明",
				details: row.details_json,
			})),
		].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

		return successResponse({ entries: entries.slice(0, limit) });
	},
);
