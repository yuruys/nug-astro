import assert from "node:assert/strict";
import test from "node:test";
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { generateCmsPublicJson, CmsPublicJsonError } from "./_public-json.ts";

const common = {
	id: "4d18521a-ecb7-4a14-9df5-8d256f4c8649",
	slug: "release-notes",
	title: "Release notes",
	description: "A short update",
	body: [{ type: "paragraph", content: [] }],
	category: null,
	tags: [],
	thumbnailUrl: null,
	revision: 3,
	publishedAt: "2026-12-01T10:20:30.000Z",
	updatedAt: "2026-12-02T11:22:33.000Z",
};

function generate(overrides) {
	return generateCmsPublicJson({ ...common, ...overrides });
}

test("generates Guide URL and GitHub path using the server slug", () => {
	const result = generate({
		type: "guide",
		server: { slug: "game-server", name: "Game Server" },
	});
	assert.equal(result.publicJson.url, "/guide/cms/game-server/release-notes/");
	assert.equal(result.githubPath, "src/content/cms/guide/game-server/release-notes.json");
	assert.deepEqual(result.publicJson.server, { slug: "game-server", name: "Game Server" });
});

test("generates News fields, applies SEO defaults, and only accepts HTTPS sources", () => {
	const result = generate({
		type: "news",
		articleDate: "2026-12-01",
		source: { name: "Example", url: "https://example.com/news" },
		siteOrigin: "https://yuruport.com",
	});
	assert.equal(result.publicJson.url, "/news/cms/release-notes/");
	assert.equal(result.githubPath, "src/content/cms/news/release-notes.json");
	assert.deepEqual(result.publicJson.seo, {
		title: "Release notes",
		description: "A short update",
		canonicalUrl: "https://yuruport.com/news/cms/release-notes/",
		ogImage: null,
	});
	assert.throws(
		() => generate({ type: "news", articleDate: "2026-12-01", source: { name: "Example", url: "http://example.com" } }),
		CmsPublicJsonError,
	);
});

test("generates Wiki URL and GitHub path from a validated path", () => {
	const result = generate({
		type: "wiki",
		wikiPath: "getting-started/setup",
		parentPath: "getting-started",
		order: 2,
	});
	assert.equal(result.publicJson.url, "/wiki/cms/getting-started/setup/");
	assert.equal(result.githubPath, "src/content/cms/wiki/getting-started/setup.json");
	assert.equal(result.publicJson.path, "getting-started/setup");
});

test("validates Wiki parent_path against wiki_path", () => {
	assert.equal(generate({
		type: "wiki",
		wikiPath: "getting-started/setup",
		parentPath: "getting-started",
		order: 0,
	}).publicJson.parentPath, "getting-started");
	assert.equal(generate({
		type: "wiki",
		wikiPath: "getting-started",
		parentPath: null,
		order: 0,
	}).publicJson.parentPath, null);
	assert.throws(
		() => generate({
			type: "wiki",
			wikiPath: "getting-started/setup",
			parentPath: "other",
			order: 0,
		}),
		CmsPublicJsonError,
	);
	assert.throws(
		() => generate({
			type: "wiki",
			wikiPath: "getting-started",
			parentPath: "getting-started",
			order: 0,
		}),
		CmsPublicJsonError,
	);
});

test("accepts Wiki paths at the segment-count and length boundaries", () => {
	const eightSegments = Array.from({ length: 8 }, () => "a").join("/");
	assert.equal(generate({
		type: "wiki",
		wikiPath: eightSegments,
		parentPath: "a/a/a/a/a/a/a",
		order: 0,
	}).publicJson.path, eightSegments);

	const eightyCharacterSegment = "a".repeat(80);
	assert.equal(generate({ type: "wiki", wikiPath: eightyCharacterSegment, order: 0 }).publicJson.path, eightyCharacterSegment);

	const wikiPath240 = `${"a".repeat(80)}/${"b".repeat(79)}/${"c".repeat(79)}`;
	assert.equal(wikiPath240.length, 240);
	assert.equal(generate({
		type: "wiki",
		wikiPath: wikiPath240,
		parentPath: `${"a".repeat(80)}/${"b".repeat(79)}`,
		order: 0,
	}).publicJson.path, wikiPath240);
});

test("rejects Wiki paths beyond limits, reserved segments, or invalid separators", () => {
	const nineSegments = Array.from({ length: 9 }, () => "a").join("/");
	const wikiPath241 = `${"a".repeat(80)}/${"b".repeat(80)}/${"c".repeat(79)}`;
	const invalidPaths = [
		nineSegments,
		"a".repeat(81),
		wikiPath241,
		"admin/page",
		"api/page",
		"assets/page",
		"guide/cms/page",
		"cms/page",
		"-leading",
		"trailing-",
		"double--hyphen",
		"under_score",
		"Uppercase",
		"/leading",
		"trailing/",
		"double//slash",
		"",
	];
	for (const wikiPath of invalidPaths) {
		assert.throws(
			() => generate({ type: "wiki", wikiPath, order: 0 }),
			CmsPublicJsonError,
			`expected Wiki path to be rejected: ${wikiPath}`,
		);
	}
});

test("rejects invalid slugs, Wiki paths, News dates, and BlockNote bodies", () => {
	assert.throws(() => generate({ type: "news", slug: "UPPER", articleDate: "2026-12-01" }), CmsPublicJsonError);
	assert.throws(() => generate({ type: "wiki", wikiPath: "../private", order: 0 }), CmsPublicJsonError);
	assert.throws(() => generate({ type: "news", articleDate: "2026-02-30" }), CmsPublicJsonError);
	assert.throws(() => generate({ type: "news", articleDate: "2026-12-01", body: "{invalid" }), CmsPublicJsonError);
});

test("preserves the current CMS default BlockNote schema and inline content", () => {
	const expectedBlockTypes = [
		"audio",
		"bulletListItem",
		"checkListItem",
		"codeBlock",
		"divider",
		"file",
		"heading",
		"image",
		"numberedListItem",
		"paragraph",
		"quote",
		"table",
		"toggleListItem",
		"video",
	];
	assert.deepEqual(Object.keys(defaultBlockSpecs).sort(), expectedBlockTypes.sort());

	const schema = BlockNoteSchema.create();
	assert.deepEqual(Object.keys(schema.inlineContentSchema).sort(), ["link", "text"]);
	assert.deepEqual(Object.keys(schema.styleSchema).sort(), [
		"backgroundColor",
		"bold",
		"code",
		"italic",
		"strike",
		"textColor",
		"underline",
	]);
	const editor = BlockNoteEditor.create({
		schema,
		initialContent: [
			{ type: "audio", props: { url: "https://example.com/audio.mp3" } },
			{ type: "bulletListItem", content: "Bullet" },
			{ type: "checkListItem", props: { checked: true }, content: "Checked" },
			{ type: "codeBlock", props: { language: "typescript" }, content: "const count = 1;" },
			{ type: "divider" },
			{ type: "file", props: { url: "https://example.com/file.pdf", name: "file.pdf" } },
			{ type: "heading", props: { level: 2, isToggleable: true }, content: "Heading" },
			{ type: "image", props: { url: "https://example.com/image.png", caption: "Image" } },
			{ type: "numberedListItem", props: { start: 3 }, content: "Numbered" },
			{
				type: "paragraph",
				content: [
					{ type: "text", text: "Bold", styles: { bold: true } },
					{ type: "text", text: "Italic", styles: { italic: true } },
					{ type: "text", text: "Underline", styles: { underline: true } },
					{ type: "text", text: "Strike", styles: { strike: true } },
					{ type: "text", text: "Code", styles: { code: true } },
					{ type: "text", text: "Text color", styles: { textColor: "#0b6e99" } },
					{ type: "text", text: "Imported RGB color", styles: { textColor: "rgb(1, 2, 3)" } },
					{ type: "text", text: "Background", styles: { backgroundColor: "#ddebf1" } },
					{ type: "link", href: "https://example.com", content: "Link" },
				],
			},
			{ type: "quote", content: "Quote" },
			{
				type: "table",
				content: {
					type: "tableContent",
					rows: [{ cells: [["Cell one"], ["Cell two"]] }],
				},
			},
			{
				type: "toggleListItem",
				content: "Toggle",
				children: [{ type: "paragraph", content: "Nested" }],
			},
			{ type: "video", props: { url: "https://example.com/video.mp4" } },
		],
	});
	const editorDocument = JSON.parse(JSON.stringify(editor.document));
	const result = generate({
		type: "news",
		articleDate: "2026-12-01",
		body: editorDocument,
	});
	assert.deepEqual(result.publicJson.body, editorDocument);
});

test("rejects BlockNote block types and properties outside the current schema", () => {
	const invalidBodies = [
		[{ type: "customBlock", props: {}, children: [] }],
		[{ type: "paragraph", props: { internalUserId: "private" }, content: [], children: [] }],
		[{ type: "paragraph", internal: { operationId: "private" }, content: [], children: [] }],
		[{ type: "paragraph", content: [{ type: "mention", props: { id: "private" } }], children: [] }],
		[{ type: "paragraph", content: [{ type: "text", text: "x", styles: { internal: true } }], children: [] }],
		[{ type: "paragraph", content: [{ type: "text", text: "x", styles: { textColor: "red; background-image:url(x)" } }], children: [] }],
	];
	for (const body of invalidBodies) {
		assert.throws(
			() => generate({ type: "news", articleDate: "2026-12-01", body }),
			CmsPublicJsonError,
		);
	}
});

test("normalizes empty optional public fields and excludes unknown input fields", () => {
	const result = generate({
		type: "news",
		articleDate: "2026-12-01",
		category: null,
		tags: null,
		thumbnailUrl: null,
		extra: "must not leak",
	});
	assert.equal(result.publicJson.category, null);
	assert.deepEqual(result.publicJson.tags, []);
	assert.equal(result.publicJson.thumbnail, null);
	assert.equal("extra" in result.publicJson, false);
});

test("validates and whitelists public category and tag data", () => {
	const categoryId = "4d18521a-ecb7-4a14-9df5-8d256f4c8649";
	const tagId = "5d18521a-ecb7-4a14-9df5-8d256f4c8649";
	const result = generate({
		type: "news",
		articleDate: "2026-12-01",
		category: { id: categoryId, slug: "updates", name: "Updates", color: "#3569C8", description: "not public" },
		tags: [{ id: tagId, slug: "release", name: "Release", description: "not public" }],
	});
	assert.deepEqual(result.publicJson.category, {
		id: categoryId,
		slug: "updates",
		name: "Updates",
		color: "#3569C8",
	});
	assert.deepEqual(result.publicJson.tags, [{ id: tagId, slug: "release", name: "Release" }]);
	assert.throws(
		() => generate({
			type: "news",
			articleDate: "2026-12-01",
			category: { id: categoryId, slug: "invalid slug", name: "Updates", color: "#3569C8" },
		}),
		CmsPublicJsonError,
	);
});

test("uses a configured OG image before the thumbnail and never guesses the site origin", () => {
	const result = generate({
		type: "wiki",
		wikiPath: "overview",
		order: 0,
		thumbnailUrl: "https://images.example.com/thumb.png",
		seoOgImage: "https://images.example.com/og.png",
	});
	assert.equal(result.publicJson.seo.canonicalUrl, null);
	assert.equal(result.publicJson.seo.ogImage, "https://images.example.com/og.png");

	const fallback = generate({
		type: "wiki",
		wikiPath: "overview",
		order: 0,
		thumbnailUrl: "https://images.example.com/thumb.png",
	});
	assert.equal(fallback.publicJson.seo.ogImage, "https://images.example.com/thumb.png");
});

test("requires HTTPS URLs without credentials for thumbnails, OG images, and sources", () => {
	for (const invalidUrl of [
		"http://images.example.com/image.png",
		"/images/image.png",
		"//images.example.com/image.png",
		"not-a-url",
		"https://user:password@images.example.com/image.png",
		"https://images.example.com/image.png\n",
	]) {
		assert.throws(
			() => generate({ type: "news", articleDate: "2026-12-01", thumbnailUrl: invalidUrl }),
			CmsPublicJsonError,
		);
		assert.throws(
			() => generate({ type: "news", articleDate: "2026-12-01", seoOgImage: invalidUrl }),
			CmsPublicJsonError,
		);
		assert.throws(
			() => generate({
				type: "news",
				articleDate: "2026-12-01",
				source: { name: "Example", url: invalidUrl },
			}),
			CmsPublicJsonError,
		);
	}
});
