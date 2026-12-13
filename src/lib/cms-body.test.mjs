import assert from "node:assert/strict";
import test from "node:test";
import { renderCmsBody } from "./cms-body.ts";

test("renders BlockNote text with escaped markup and inline styles", () => {
	const html = renderCmsBody([
		{ type: "heading", props: { level: 1 }, content: "Title" },
		{
			type: "paragraph",
			content: [
				{ type: "text", text: "<safe>", styles: { bold: true } },
				{ type: "link", href: "/guide/cms/server/setup/", content: "Guide" },
			],
		},
	]);

	assert.match(html, /<h2>Title<\/h2>/);
	assert.match(html, /<strong>&lt;safe&gt;<\/strong>/);
	assert.match(html, /<a href="\/guide\/cms\/server\/setup\/">Guide<\/a>/);
});

test("rejects unsafe inline links in published BlockNote JSON", () => {
	assert.throws(
		() => renderCmsBody([{
			type: "paragraph",
			content: [{ type: "link", href: "javascript:alert(1)", content: "unsafe" }],
		}]),
		/relative URL/,
	);
});
