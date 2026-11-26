import type { CmsUser } from "./_auth";

export type CmsArticleType = "guide" | "news" | "wiki";
export type CmsArticleStatus = "draft" | "published" | "trash";

export function isCmsArticleType(value: unknown): value is CmsArticleType {
	return value === "guide" || value === "news" || value === "wiki";
}

export function isCmsArticleStatus(value: unknown): value is CmsArticleStatus {
	return value === "draft" || value === "published" || value === "trash";
}

export function canManageArticleType(user: CmsUser, type: CmsArticleType): boolean {
	return user.role === "admin" || (user.role === "editor" && type === "wiki");
}

export function canListArticleType(user: CmsUser, type: CmsArticleType): boolean {
	return canManageArticleType(user, type);
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
	let value: unknown;

	try {
		value = await request.json();
	} catch {
		return null;
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}

	return value as Record<string, unknown>;
}

export function parseBlockNoteContent(
	value: unknown,
): { content: unknown[]; serialized: string } | null {
	let content = value;

	if (typeof value === "string") {
		try {
			content = JSON.parse(value) as unknown;
		} catch {
			return null;
		}
	}

	if (!Array.isArray(content)) {
		return null;
	}
	if (content.some((block) =>
		typeof block !== "object" ||
		block === null ||
		Array.isArray(block) ||
		!("type" in block) ||
		typeof block.type !== "string"
	)) {
		return null;
	}

	return {
		content,
		serialized: JSON.stringify(content),
	};
}

export function parseTags(value: unknown): string[] | null {
	if (!Array.isArray(value) || value.some((tag) => typeof tag !== "string" || tag.length === 0 || tag.length > 100)) {
		return null;
	}

	return value;
}

export function parseStoredTags(value: string): string[] {
	const parsed: unknown = JSON.parse(value);
	const tags = parseTags(parsed);

	if (!tags) {
		throw new Error("Stored CMS tags are invalid");
	}

	return tags;
}

export function isValidArticleSlug(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= 120 &&
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
	);
}

export function isValidArticleId(value: unknown): value is string {
	return typeof value === "string" &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isValidThumbnailUrl(value: unknown): value is string | null {
	if (value === null) {
		return true;
	}
	if (
		typeof value !== "string" ||
		value.length > 2048 ||
		/[\\\u0000-\u001f\u007f]/.test(value)
	) {
		return false;
	}
	if (value.startsWith("/")) {
		return !value.startsWith("//");
	}

	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

export function escapeLikeQuery(value: string): string {
	return value.replace(/[\\%_]/g, "\\$&");
}
