export type CmsPublicArticleType = "guide" | "news" | "wiki";

export interface CmsPublicCategory {
	id: string;
	slug: string;
	name: string;
	color: string;
}

export interface CmsPublicTag {
	id: string;
	slug: string;
	name: string;
}

export interface CmsPublicThumbnail {
	src: string;
	alt: string;
}

export interface CmsPublicSeo {
	title: string;
	description: string;
	canonicalUrl: string | null;
	ogImage: string | null;
}

interface CmsPublicJsonBase {
	schemaVersion: 1;
	id: string;
	type: CmsPublicArticleType;
	slug: string;
	url: string;
	title: string;
	description: string;
	body: unknown[];
	category: CmsPublicCategory | null;
	tags: CmsPublicTag[];
	thumbnail: CmsPublicThumbnail | null;
	seo: CmsPublicSeo;
	revision: number;
	publishedAt: string;
	updatedAt: string;
}

export interface CmsPublicJsonInput {
	id: string;
	type: CmsPublicArticleType;
	slug: string;
	title: string;
	description: string;
	body: unknown;
	category: CmsPublicCategory | null;
	tags: CmsPublicTag[] | null;
	thumbnailUrl: string | null;
	thumbnailAlt?: string | null;
	seoTitle?: string | null;
	seoDescription?: string | null;
	seoOgImage?: string | null;
	revision: number;
	publishedAt: string;
	updatedAt: string;
	siteOrigin?: string | null;
	server?: { slug: string; name: string };
	articleDate?: string;
	source?: { name: string; url: string } | null;
	wikiPath?: string;
	parentPath?: string | null;
	order?: number;
}

export type CmsPublicJson =
	| (CmsPublicJsonBase & {
		type: "guide";
		server: { slug: string; name: string };
	})
	| (CmsPublicJsonBase & {
		type: "news";
		articleDate: string;
		source?: { name: string; url: string };
	})
	| (CmsPublicJsonBase & {
		type: "wiki";
		path: string;
		parentPath: string | null;
		order: number;
	});

export interface CmsPublicJsonResult {
	publicJson: CmsPublicJson;
	githubPath: string;
}

export class CmsPublicJsonError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CmsPublicJsonError";
	}
}

const ARTICLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAXONOMY_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(field: string, reason: string): never {
	throw new CmsPublicJsonError(`${field}: ${reason}`);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return fail(field, "object is required");
	}
	return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown, field: string, maxLength: number): string {
	if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
		return fail(field, `must be a non-empty string of at most ${maxLength} characters`);
	}
	return value;
}

function optionalText(value: unknown, field: string, maxLength: number): string | null {
	if (value === undefined || value === null) {
		return null;
	}
	if (typeof value !== "string" || value.length > maxLength) {
		return fail(field, `must be a string of at most ${maxLength} characters or null`);
	}
	return value.trim().length === 0 ? null : value;
}

function validateId(value: unknown, field: string, taxonomy = false): string {
	const pattern = taxonomy ? TAXONOMY_ID_PATTERN : UUID_PATTERN;
	if (typeof value !== "string" || !pattern.test(value)) {
		return fail(field, "must be a UUID");
	}
	return value;
}

function validateSlug(value: unknown, field: string): string {
	if (
		typeof value !== "string" ||
		value.length > 120 ||
		!ARTICLE_SLUG_PATTERN.test(value)
	) {
		return fail(field, "must contain lowercase letters, numbers, and single hyphens only");
	}
	return value;
}

function validateWikiPath(value: unknown, field: string): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > 240 ||
		value.startsWith("/") ||
		value.endsWith("/")
	) {
		return fail(field, "must be a relative path of at most 240 characters");
	}

	const segments = value.split("/");
	if (
		segments.length > 8 ||
		segments.some((segment) =>
			segment.length === 0 ||
			segment.length > 80 ||
			segment === "cms" ||
			!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(segment)
		) ||
		["admin", "api", "assets"].includes(segments[0])
	) {
		return fail(field, "must contain valid lowercase Wiki path segments");
	}
	return value;
}

function validateTaxonomyCategory(value: unknown): CmsPublicCategory | null {
	if (value === null) {
		return null;
	}
	const category = asRecord(value, "category");
	const color = category.color;
	if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
		return fail("category.color", "must be a six-digit HEX color");
	}
	return {
		id: validateId(category.id, "category.id", true),
		slug: validateSlug(category.slug, "category.slug"),
		name: nonEmptyString(category.name, "category.name", 200),
		color,
	};
}

function validateTaxonomyTags(value: unknown): CmsPublicTag[] {
	if (value === null) {
		return [];
	}
	if (!Array.isArray(value)) {
		return fail("tags", "must be an array or null");
	}
	if (value.length > 10) {
		return fail("tags", "must contain at most 10 tags");
	}
	const tags = value.map((item, index) => {
		const tag = asRecord(item, `tags[${index}]`);
		return {
			id: validateId(tag.id, `tags[${index}].id`, true),
			slug: validateSlug(tag.slug, `tags[${index}].slug`),
			name: nonEmptyString(tag.name, `tags[${index}].name`, 200),
		};
	});
	if (new Set(tags.map((tag) => tag.id)).size !== tags.length) {
		return fail("tags", "must not contain duplicate tag IDs");
	}
	return tags;
}

function validateHttpsUrl(value: unknown, field: string): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > 2048 ||
		value.trim() !== value ||
		/[\\\u0000-\u001f\u007f]/.test(value)
	) {
		return fail(field, "must be a valid HTTPS URL or null");
	}
	try {
		const url = new URL(value);
		if (
			url.protocol === "https:" &&
			url.hostname.length > 0 &&
			url.username === "" &&
			url.password === ""
		) {
			return value;
		}
	} catch {
		return fail(field, "must be a valid HTTPS URL without credentials");
	}
	return fail(field, "must be a valid HTTPS URL without credentials");
}

function validateThumbnailUrl(value: unknown): string | null {
	return validateHttpsUrl(value, "thumbnailUrl");
}

function validateOgImageUrl(value: unknown): string | null {
	return validateHttpsUrl(value, "seoOgImage");
}

function validateSourceUrl(value: unknown): string {
	const url = validateHttpsUrl(value, "source.url");
	if (url === null) {
		return fail("source.url", "must be an HTTPS URL");
	}
	return url;
}

function validateLinkHref(value: unknown, field: string): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > 2048 ||
		value.trim() !== value ||
		/[\\\u0000-\u001f\u007f]/.test(value)
	) {
		return fail(field, "must be a valid link URL");
	}
	if (value.startsWith("//")) {
		return fail(field, "must not be a protocol-relative URL");
	}
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
	if (!scheme) {
		return value;
	}
	if (scheme === "mailto" || scheme === "tel") {
		return value;
	}
	try {
		const url = new URL(value);
		if (
			(url.protocol === "https:" || url.protocol === "http:") &&
			url.hostname.length > 0 &&
			url.username === "" &&
			url.password === ""
		) {
			return value;
		}
	} catch {
		return fail(field, "must use HTTP(S), mailto, tel, or a relative URL");
	}
	return fail(field, "must use HTTP(S), mailto, tel, or a relative URL");
}

function validateBlockMediaUrl(value: unknown, field: string): string {
	if (
		typeof value !== "string" ||
		value.length > 2048 ||
		value.trim() !== value ||
		/[\\\u0000-\u001f\u007f]/.test(value)
	) {
		return fail(field, "must be a valid media URL");
	}
	if (value === "") {
		return value;
	}
	if (value.startsWith("/")) {
		if (value.startsWith("//")) {
			return fail(field, "must not be a protocol-relative URL");
		}
		return value;
	}
	try {
		const url = new URL(value);
		if (
			(url.protocol === "https:" || url.protocol === "http:") &&
			url.hostname.length > 0 &&
			url.username === "" &&
			url.password === ""
		) {
			return value;
		}
	} catch {
		return fail(field, "must use HTTP(S) or a root-relative URL");
	}
	return fail(field, "must use HTTP(S) or a root-relative URL");
}

type BlockNoteValueValidator = (value: unknown, field: string) => unknown;

const blockString: BlockNoteValueValidator = (value, field) => {
	if (typeof value !== "string") {
		return fail(field, "must be a string");
	}
	return value;
};
const blockBoolean: BlockNoteValueValidator = (value, field) => {
	if (typeof value !== "boolean") {
		return fail(field, "must be a boolean");
	}
	return value;
};
const blockNumber: BlockNoteValueValidator = (value, field) => {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return fail(field, "must be a finite number");
	}
	return value;
};
const blockColor: BlockNoteValueValidator = (value, field) => {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > 128 ||
		value.trim() !== value ||
		/[;{}<>"'\\\u0000-\u001f\u007f]/.test(value) ||
		/(?:url|expression)\s*\(/i.test(value) ||
		!/^[a-z0-9#(),.%+\-/\s]+$/i.test(value)
	) {
		return fail(field, "must be a safe BlockNote color value");
	}
	return value;
};
const blockAlignment: BlockNoteValueValidator = (value, field) => {
	if (value !== "left" && value !== "center" && value !== "right" && value !== "justify") {
		return fail(field, "must be a supported text alignment");
	}
	return value;
};
const blockHeadingLevel: BlockNoteValueValidator = (value, field) => {
	if (value !== 1 && value !== 2 && value !== 3 && value !== 4 && value !== 5 && value !== 6) {
		return fail(field, "must be a heading level from 1 to 6");
	}
	return value;
};
const blockMediaUrl: BlockNoteValueValidator = (value, field) =>
	validateBlockMediaUrl(value, field);

const textBlockProps: Record<string, BlockNoteValueValidator> = {
	backgroundColor: blockColor,
	textColor: blockColor,
	textAlignment: blockAlignment,
};
const mediaBlockProps: Record<string, BlockNoteValueValidator> = {
	backgroundColor: blockColor,
	name: blockString,
	url: blockMediaUrl,
	caption: blockString,
};
const blockPropValidators: Record<string, Record<string, BlockNoteValueValidator>> = {
	audio: {
		backgroundColor: blockColor,
		name: blockString,
		url: blockMediaUrl,
		caption: blockString,
		showPreview: blockBoolean,
	},
	bulletListItem: textBlockProps,
	checkListItem: { ...textBlockProps, checked: blockBoolean },
	codeBlock: { language: blockString },
	divider: {},
	file: mediaBlockProps,
	heading: { ...textBlockProps, level: blockHeadingLevel, isToggleable: blockBoolean },
	image: {
		...mediaBlockProps,
		textAlignment: blockAlignment,
		showPreview: blockBoolean,
		previewWidth: blockNumber,
	},
	numberedListItem: { ...textBlockProps, start: blockNumber },
	paragraph: textBlockProps,
	quote: { backgroundColor: blockColor, textColor: blockColor },
	table: { textColor: blockColor },
	toggleListItem: textBlockProps,
	video: {
		...mediaBlockProps,
		textAlignment: blockAlignment,
		showPreview: blockBoolean,
		previewWidth: blockNumber,
	},
};

const blockContentKinds: Record<string, "inline" | "none" | "plain" | "table"> = {
	audio: "none",
	bulletListItem: "inline",
	checkListItem: "inline",
	codeBlock: "plain",
	divider: "none",
	file: "none",
	heading: "inline",
	image: "none",
	numberedListItem: "inline",
	paragraph: "inline",
	quote: "inline",
	table: "table",
	toggleListItem: "inline",
	video: "none",
};

function assertOnlyKeys(
	record: Record<string, unknown>,
	allowedKeys: readonly string[],
	field: string,
): void {
	const allowed = new Set(allowedKeys);
	const unknownKey = Object.keys(record).find((key) => !allowed.has(key));
	if (unknownKey) {
		fail(field, `contains unsupported property "${unknownKey}"`);
	}
}

function sanitizeBlockProps(
	type: string,
	value: unknown,
	field: string,
): Record<string, unknown> {
	const props = value === undefined ? {} : asRecord(value, field);
	const validators = blockPropValidators[type];
	assertOnlyKeys(props, Object.keys(validators), field);
	const sanitized: Record<string, unknown> = {};
	for (const [key, propValue] of Object.entries(props)) {
		sanitized[key] = validators[key](propValue, `${field}.${key}`);
	}
	return sanitized;
}

function sanitizeStyles(value: unknown, field: string): Record<string, boolean | string> {
	const styles = value === undefined ? {} : asRecord(value, field);
	const allowedStyles: Record<string, BlockNoteValueValidator> = {
		bold: blockBoolean,
		italic: blockBoolean,
		underline: blockBoolean,
		strike: blockBoolean,
		code: blockBoolean,
		textColor: blockColor,
		backgroundColor: blockColor,
	};
	assertOnlyKeys(styles, Object.keys(allowedStyles), field);
	const sanitized: Record<string, boolean | string> = {};
	for (const [key, styleValue] of Object.entries(styles)) {
		sanitized[key] = allowedStyles[key](styleValue, `${field}.${key}`) as boolean | string;
	}
	return sanitized;
}

function sanitizeTextItem(value: unknown, field: string): Record<string, unknown> {
	const item = asRecord(value, field);
	assertOnlyKeys(item, ["type", "text", "styles"], field);
	if (item.type !== "text" || typeof item.text !== "string") {
		return fail(field, "must be a BlockNote text item");
	}
	return {
		type: "text",
		text: item.text,
		styles: sanitizeStyles(item.styles, `${field}.styles`),
	};
}

function sanitizeInlineContent(value: unknown, field: string): unknown[] {
	if (typeof value === "string") {
		return value.length === 0 ? [] : [{ type: "text", text: value, styles: {} }];
	}
	if (!Array.isArray(value)) {
		return fail(field, "must be BlockNote inline content");
	}
	return value.map((item, index) => {
		const itemField = `${field}[${index}]`;
		const record = asRecord(item, itemField);
		if (record.type === "text") {
			return sanitizeTextItem(record, itemField);
		}
		if (record.type === "link") {
			assertOnlyKeys(record, ["type", "href", "content"], itemField);
			if (!Array.isArray(record.content) && typeof record.content !== "string") {
				return fail(`${itemField}.content`, "must contain BlockNote text content");
			}
			const linkContent = typeof record.content === "string"
				? record.content.length === 0 ? [] : [{ type: "text", text: record.content, styles: {} }]
				: record.content.map((text, textIndex) =>
					sanitizeTextItem(text, `${itemField}.content[${textIndex}]`));
			return {
				type: "link",
				href: validateLinkHref(record.href, `${itemField}.href`),
				content: linkContent,
			};
		}
		return fail(`${itemField}.type`, "is not supported by the CMS BlockNote schema");
	});
}

function sanitizePlainContent(value: unknown, field: string): unknown[] {
	if (typeof value === "string") {
		return value.length === 0 ? [] : [{ type: "text", text: value, styles: {} }];
	}
	if (!Array.isArray(value)) {
		return fail(field, "must be BlockNote plain text content");
	}
	return value.map((item, index) => {
		if (typeof item === "string") {
			return { type: "text", text: item, styles: {} };
		}
		const text = sanitizeTextItem(item, `${field}[${index}]`);
		if (Object.keys(text.styles as Record<string, unknown>).length > 0) {
			return fail(`${field}[${index}].styles`, "code block text cannot have inline styles");
		}
		return text;
	});
}

function sanitizeTableCell(value: unknown, field: string): unknown {
	if (Array.isArray(value)) {
		return sanitizeInlineContent(value, field);
	}
	const cell = asRecord(value, field);
	assertOnlyKeys(cell, ["type", "props", "content"], field);
	if (cell.type !== "tableCell") {
		return fail(`${field}.type`, "must be a BlockNote tableCell");
	}
	const cellPropValidators: Record<string, BlockNoteValueValidator> = {
		backgroundColor: blockColor,
		textColor: blockColor,
		textAlignment: blockAlignment,
		colspan: blockNumber,
		rowspan: blockNumber,
	};
	const props = cell.props === undefined ? {} : asRecord(cell.props, `${field}.props`);
	assertOnlyKeys(props, Object.keys(cellPropValidators), `${field}.props`);
	const sanitizedProps: Record<string, unknown> = {};
	for (const [key, propValue] of Object.entries(props)) {
		sanitizedProps[key] = cellPropValidators[key](propValue, `${field}.props.${key}`);
	}
	return {
		type: "tableCell",
		props: sanitizedProps,
		content: sanitizeInlineContent(cell.content ?? [], `${field}.content`),
	};
}

function sanitizeTableContent(value: unknown, field: string): Record<string, unknown> {
	const content = asRecord(value, field);
	assertOnlyKeys(content, ["type", "columnWidths", "headerRows", "headerCols", "rows"], field);
	if (content.type !== "tableContent" || !Array.isArray(content.rows)) {
		return fail(field, "must be BlockNote table content");
	}
	const sanitized: Record<string, unknown> = { type: "tableContent" };
	if (content.columnWidths !== undefined) {
		if (
			!Array.isArray(content.columnWidths) ||
			content.columnWidths.some((width) =>
				width !== null && (typeof width !== "number" || !Number.isFinite(width) || width < 0)
			)
		) {
			return fail(`${field}.columnWidths`, "must contain finite widths or null");
		}
		sanitized.columnWidths = content.columnWidths;
	}
	for (const key of ["headerRows", "headerCols"] as const) {
		const value = content[key];
		if (value !== undefined) {
			if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
				return fail(`${field}.${key}`, "must be a non-negative integer");
			}
			sanitized[key] = value;
		}
	}
	sanitized.rows = content.rows.map((rowValue, rowIndex) => {
		const rowField = `${field}.rows[${rowIndex}]`;
		const row = asRecord(rowValue, rowField);
		assertOnlyKeys(row, ["cells"], rowField);
		if (!Array.isArray(row.cells)) {
			return fail(`${rowField}.cells`, "must be an array");
		}
		return {
			cells: row.cells.map((cell, cellIndex) =>
				sanitizeTableCell(cell, `${rowField}.cells[${cellIndex}]`)),
		};
	});
	return sanitized;
}

function sanitizeBlock(value: unknown, field: string): Record<string, unknown> {
	const block = asRecord(value, field);
	assertOnlyKeys(block, ["id", "type", "props", "content", "children"], field);
	if (typeof block.type !== "string" || !Object.hasOwn(blockContentKinds, block.type)) {
		return fail(`${field}.type`, "is not supported by the CMS BlockNote schema");
	}
	const contentKind = blockContentKinds[block.type];
	const sanitized: Record<string, unknown> = {
		type: block.type,
		props: sanitizeBlockProps(block.type, block.props, `${field}.props`),
	};
	if (block.id !== undefined) {
		if (typeof block.id !== "string" || block.id.length === 0 || block.id.length > 128) {
			return fail(`${field}.id`, "must be a non-empty string of at most 128 characters");
		}
		sanitized.id = block.id;
	}
	if (contentKind === "inline") {
		sanitized.content = sanitizeInlineContent(block.content ?? [], `${field}.content`);
	} else if (contentKind === "plain") {
		sanitized.content = sanitizePlainContent(block.content ?? [], `${field}.content`);
	} else if (contentKind === "table") {
		sanitized.content = sanitizeTableContent(block.content, `${field}.content`);
	} else if (block.content !== undefined) {
		return fail(`${field}.content`, "is not allowed for this BlockNote block type");
	}
	const children = block.children === undefined ? [] : block.children;
	if (!Array.isArray(children)) {
		return fail(`${field}.children`, "must be an array");
	}
	sanitized.children = children.map((child, index) =>
		sanitizeBlock(child, `${field}.children[${index}]`));
	return sanitized;
}

function validateBody(value: unknown): unknown[] {
	let body = value;
	if (typeof body === "string") {
		try {
			body = JSON.parse(body) as unknown;
		} catch {
			return fail("body", "must contain valid JSON");
		}
	}
	if (!Array.isArray(body)) {
		return fail("body", "must be a BlockNote JSON array");
	}
	return body.map((block, index) => sanitizeBlock(block, `body[${index}]`));
}

function validateTimestamp(value: unknown, field: string): string {
	if (typeof value !== "string") {
		return fail(field, "must be a valid ISO-8601 timestamp with a timezone");
	}
	const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
	const databaseTimestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
	const datePart = value.slice(0, 10);
	if (
		(!isoTimestamp.test(value) && !databaseTimestamp.test(value)) ||
		!isValidDate(datePart) ||
		!Number.isFinite(Date.parse(value))
	) {
		return fail(field, "must be a valid ISO-8601 or CMS database timestamp");
	}
	return value;
}

function isValidDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false;
	}
	const parsed = new Date(`${value}T00:00:00.000Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateSiteOrigin(value: unknown): string | null {
	if (value === undefined || value === null || value === "") {
		return null;
	}
	if (typeof value !== "string") {
		return fail("siteOrigin", "must be an HTTP(S) origin or null");
	}
	try {
		const origin = new URL(value);
		if (
			(origin.protocol !== "https:" && origin.protocol !== "http:") ||
			origin.username !== "" ||
			origin.password !== "" ||
			origin.pathname !== "/" ||
			origin.search !== "" ||
			origin.hash !== ""
		) {
			return fail("siteOrigin", "must be an HTTP(S) origin without a path, query, or fragment");
		}
		return origin.origin;
	} catch {
		return fail("siteOrigin", "must be an HTTP(S) origin");
	}
}

function validateNewsSource(value: unknown): { name: string; url: string } | null {
	if (value === undefined || value === null) {
		return null;
	}
	const source = asRecord(value, "source");
	const name = nonEmptyString(source.name, "source.name", 200);
	return { name, url: validateSourceUrl(source.url) };
}

function validateNewsDate(value: unknown): string {
	if (typeof value !== "string" || !isValidDate(value)) {
		return fail("articleDate", "must be a valid YYYY-MM-DD date");
	}
	return value;
}

export function generateCmsPublicJson(input: CmsPublicJsonInput): CmsPublicJsonResult {
	const data = asRecord(input, "input");
	const id = validateId(data.id, "id");
	const type = data.type;
	if (type !== "guide" && type !== "news" && type !== "wiki") {
		return fail("type", "must be guide, news, or wiki");
	}
	const slug = validateSlug(data.slug, "slug");
	const title = nonEmptyString(data.title, "title", 200);
	const description = typeof data.description === "string" && data.description.length <= 5000
		? data.description
		: fail("description", "must be a string of at most 5000 characters");
	const body = validateBody(data.body);
	const category = validateTaxonomyCategory(data.category);
	const tags = validateTaxonomyTags(data.tags);
	const thumbnailUrl = validateThumbnailUrl(data.thumbnailUrl);
	const thumbnailAlt = optionalText(data.thumbnailAlt, "thumbnailAlt", 1000) ?? "";
	const seoTitle = optionalText(data.seoTitle, "seoTitle", 300) ?? title;
	const seoDescription = optionalText(data.seoDescription, "seoDescription", 5000) ?? description;
	const seoOgImage = validateOgImageUrl(data.seoOgImage);
	const revision = data.revision;
	if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
		return fail("revision", "must be a positive safe integer");
	}
	const publishedAt = validateTimestamp(data.publishedAt, "publishedAt");
	const updatedAt = validateTimestamp(data.updatedAt, "updatedAt");
	const origin = validateSiteOrigin(data.siteOrigin);
	const base = {
		schemaVersion: 1 as const,
		id,
		slug,
		title,
		description,
		body,
		category,
		tags,
		thumbnail: thumbnailUrl === null ? null : { src: thumbnailUrl, alt: thumbnailAlt },
		seo: {
			title: seoTitle,
			description: seoDescription,
			canonicalUrl: null,
			ogImage: seoOgImage ?? thumbnailUrl,
		},
		revision,
		publishedAt,
		updatedAt,
	};

	if (type === "guide") {
		const server = asRecord(data.server, "server");
		const serverSlug = validateSlug(server.slug, "server.slug");
		const serverName = nonEmptyString(server.name, "server.name", 200);
		const url = `/guide/cms/${serverSlug}/${slug}/`;
		return {
			publicJson: {
				...base,
				type,
				url,
				seo: { ...base.seo, canonicalUrl: origin === null ? null : `${origin}${url}` },
				server: { slug: serverSlug, name: serverName },
			},
			githubPath: `src/content/cms/guide/${serverSlug}/${slug}.json`,
		};
	}

	if (type === "news") {
		const articleDate = validateNewsDate(data.articleDate);
		const source = validateNewsSource(data.source);
		const url = `/news/cms/${slug}/`;
		return {
			publicJson: {
				...base,
				type,
				url,
				seo: { ...base.seo, canonicalUrl: origin === null ? null : `${origin}${url}` },
				articleDate,
				...(source === null ? {} : { source }),
			},
			githubPath: `src/content/cms/news/${slug}.json`,
		};
	}

	const path = validateWikiPath(data.wikiPath, "wikiPath");
	const parentPath = data.parentPath === undefined || data.parentPath === null
		? null
		: validateWikiPath(data.parentPath, "parentPath");
	const parentSeparator = path.lastIndexOf("/");
	const expectedParentPath = parentSeparator === -1 ? null : path.slice(0, parentSeparator);
	if (parentPath !== expectedParentPath) {
		return fail("parentPath", `must match the parent directory of wikiPath (${expectedParentPath ?? "null"})`);
	}
	const order = data.order;
	if (typeof order !== "number" || !Number.isSafeInteger(order) || order < 0 || order > 1_000_000) {
		return fail("order", "must be an integer from 0 to 1000000");
	}
	const url = `/wiki/cms/${path}/`;
	return {
		publicJson: {
			...base,
			type,
			url,
			seo: { ...base.seo, canonicalUrl: origin === null ? null : `${origin}${url}` },
			path,
			parentPath,
			order,
		},
		githubPath: `src/content/cms/wiki/${path}.json`,
	};
}
