import { withCmsApi } from "./_handler";
import { errorResponse, successResponse } from "./_response";

type ServerRow = {
	id: number;
	slug: string;
	name: string;
	description: string | null;
	enabled: number;
	article_count: number;
	created_at: string;
	updated_at: string;
};

export const onRequestGet = withCmsApi(
	{ roles: ["admin"], csrf: false },
	async ({ env }) => {
		const result = await env.DB.prepare(`
			SELECT
				s.id,
				s.slug,
				s.name,
				s.description,
				s.enabled,
				s.created_at,
				s.updated_at
			FROM servers AS s
			ORDER BY s.name ASC, s.id ASC
		`).all<Omit<ServerRow, "article_count">>();

		let counts = new Map<string, number>();
		try {
			const countRows = await env.CMS_DB.prepare(`
				SELECT server_id, COUNT(*) AS article_count
				FROM cms_articles
				WHERE server_id IS NOT NULL AND status != 'trash'
				GROUP BY server_id
			`).all<{ server_id: string; article_count: number }>();
			counts = new Map(countRows.results.map((row) => [row.server_id, row.article_count]));
		} catch {
			counts = new Map();
		}

		const servers = result.results.map((server) => ({
			...server,
			article_count: counts.get(String(server.id)) ?? 0,
		}));
		return successResponse({ servers });
	},
);

export const onRequestPost = withCmsApi(
	{ roles: ["admin"] },
	async ({ request, env }, user) => {
		const body = await request.json().catch(() => null);
		if (!body || typeof body !== "object" || Array.isArray(body)) {
			return errorResponse("JSONオブジェクトのリクエストが必要です。", 400);
		}

		const values = body as Record<string, unknown>;
		if (typeof values.slug !== "string" || typeof values.name !== "string") {
			return errorResponse("slugとnameは必須です。", 400);
		}

		const slug = values.slug.trim();
		const name = values.name.trim();
		const description = typeof values.description === "string" ? values.description.trim() || null : null;
		if (!slug || !name) {
			return errorResponse("slugとnameは空にできません。", 400);
		}

		const now = new Date().toISOString();
		const auditId = crypto.randomUUID();
		try {
			await env.DB.batch([
				env.DB.prepare(`
					INSERT INTO servers (slug, name, description, enabled, created_at, updated_at)
					VALUES (?, ?, ?, 1, ?, ?)
				`).bind(slug, name, description, now, now),
				env.DB.prepare(`
					INSERT INTO audit_logs (id, user_id, action, target_type, target_id, metadata, created_at)
					VALUES (?, ?, 'admin.server.create', 'server', ?, ?, ?)
				`).bind(auditId, user.id, slug, JSON.stringify({ slug, name }), now),
			]);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.includes("UNIQUE constraint failed")) {
				return errorResponse("同じslugのサーバーが既にあります。", 409);
			}
			throw error;
		}

		const server = await env.DB.prepare(`
			SELECT id, slug, name, description, enabled, created_at, updated_at
			FROM servers WHERE slug = ? LIMIT 1
		`).bind(slug).first<ServerRow>();
		return successResponse({ server }, 201);
	},
);
