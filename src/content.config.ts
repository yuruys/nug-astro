import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import {
	cmsGuideSchema,
	cmsNewsSchema,
	cmsWikiSchema,
	getCmsContentEntryId,
} from "./lib/cms-content";


/* ========================================
   Starlight Wiki
======================================== */

const docs = defineCollection({

	loader: docsLoader(),

	schema: docsSchema(),

});


/* ========================================
   Guide
======================================== */

const guide = defineCollection({

	loader: glob({

		pattern: "**/*.md",

		base: "./src/content/guide",

	}),

	schema: z.object({

		title: z.string(),

		description: z.string().optional(),

		category: z.string().optional(),

		icon: z.string().optional(),

		image: z.string().optional(),

		date: z.coerce.date().optional(),
		updatedAt: z.coerce.date().optional(),

		order: z.number().optional(),

		featured: z.boolean().optional(),
		tags: z.array(z.string()).optional(),
		scbnewsSourceUrl: z.url({ protocol: /^https$/ }).optional(),
	}),

});


/* ========================================
   News
======================================== */

const news = defineCollection({

	loader: glob({

		pattern: "**/*.md",

		base: "./src/content/news",

	}),

	schema: z.object({

		title: z.string(),

		description: z.string().optional(),

		category: z.string().optional(),

		icon: z.string().optional(),

		image: z.string().optional(),

		date: z.coerce.date().optional(),

		order: z.number().optional(),

		featured: z.boolean().optional(),
		tags: z.array(z.string()).optional(),
		scbnewsSourceUrl: z.url({ protocol: /^https$/ }).optional(),
	}),

});

/* ========================================
   CMS Publisher JSON
======================================== */

const cmsGuide = defineCollection({
	loader: glob({
		pattern: "**/*.json",
		base: "./src/content/cms/guide",
		generateId: ({ entry }) => getCmsContentEntryId(entry),
	}),
	schema: cmsGuideSchema,
});

const cmsNews = defineCollection({
	loader: glob({
		pattern: "**/*.json",
		base: "./src/content/cms/news",
		generateId: ({ entry }) => getCmsContentEntryId(entry),
	}),
	schema: cmsNewsSchema,
});

const cmsWiki = defineCollection({
	loader: glob({
		pattern: "**/*.json",
		base: "./src/content/cms/wiki",
		generateId: ({ entry }) => getCmsContentEntryId(entry),
	}),
	schema: cmsWikiSchema,
});

/* ========================================
   Tool
======================================== */

const tool = defineCollection({

	loader: glob({

		pattern: "**/*.md",

		base: "./src/content/tool",

	}),

	schema: z.object({

		title: z.string(),

		description: z.string().optional(),

		category: z.string().optional(),

		icon: z.string().optional(),

		order: z.number().optional(),

	}),

});


/* ========================================
   Collections
======================================== */

export const collections = {

	/* Starlight Wiki */

	docs,


	/* Astro 攻略 */

	guide,


	/* Astro ニュース */

	news,

	/* yuruport CMS公開記事 */

	cmsGuide,
	cmsNews,
	cmsWiki,


	/* Astro ツール */

	tool,

};