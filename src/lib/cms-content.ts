import { z } from "astro/zod";

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const articleIdSchema = z.string().regex(
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);
const taxonomyIdSchema = z.string().regex(
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
);

const categorySchema = z.object({
	id: taxonomyIdSchema,
	slug: slugSchema,
	name: z.string().min(1),
	color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
}).strict();

const tagSchema = z.object({
	id: taxonomyIdSchema,
	slug: slugSchema,
	name: z.string().min(1),
}).strict();

const baseSchema = {
	schemaVersion: z.literal(1),
	id: articleIdSchema,
	slug: slugSchema,
	url: z.string().startsWith("/"),
	title: z.string().min(1),
	description: z.string(),
	body: z.array(z.unknown()),
	category: categorySchema.nullable(),
	tags: z.array(tagSchema),
	thumbnail: z.object({
		src: z.string(),
		alt: z.string(),
	}).strict().nullable(),
	seo: z.object({
		title: z.string(),
		description: z.string(),
		canonicalUrl: z.string().nullable(),
		ogImage: z.string().nullable(),
	}).strict(),
	revision: z.number().int().positive(),
	publishedAt: z.string().min(1),
	updatedAt: z.string().min(1),
};

export const cmsGuideSchema = z.object({
	...baseSchema,
	type: z.literal("guide"),
	server: z.object({
		slug: slugSchema,
		name: z.string().min(1),
	}).strict(),
}).strict();

export const cmsNewsSchema = z.object({
	...baseSchema,
	type: z.literal("news"),
	articleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	source: z.object({
		name: z.string().min(1),
		url: z.url({ protocol: /^https$/i }),
	}).strict().optional(),
}).strict();

const wikiPathSchema = z.string().max(240).refine((value) => {
	const segments = value.split("/");
	return value.length > 0 &&
		segments.length <= 8 &&
		segments.every((segment) =>
			segment.length > 0 &&
			segment.length <= 80 &&
			segment !== "cms" &&
			/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(segment)
		) &&
		!["admin", "api", "assets"].includes(segments[0]);
}, "must be a valid CMS Wiki path");

export function getCmsContentEntryId(entry: string): string {
	return entry.replace(/\\/g, "/").replace(/\.json$/i, "");
}

export const cmsWikiSchema = z.object({
	...baseSchema,
	type: z.literal("wiki"),
	path: wikiPathSchema,
	parentPath: wikiPathSchema.nullable(),
	order: z.number().int().min(0).max(1_000_000),
}).strict().refine(({ path, parentPath }) => {
	const separator = path.lastIndexOf("/");
	const expectedParent = separator === -1 ? null : path.slice(0, separator);
	return parentPath === expectedParent;
}, "parentPath must match the directory of path");

export type CmsGuide = z.infer<typeof cmsGuideSchema>;
export type CmsNews = z.infer<typeof cmsNewsSchema>;
export type CmsWiki = z.infer<typeof cmsWikiSchema>;
