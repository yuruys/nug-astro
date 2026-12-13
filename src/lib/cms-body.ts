type RecordValue = Record<string, unknown>;

function asRecord(value: unknown, field: string): RecordValue {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new TypeError(`${field} must be an object`);
	}
	return value as RecordValue;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function safeUrl(value: unknown, field: string, allowMailto = false): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.trim() !== value ||
		/[\\\u0000-\u001f\u007f]/.test(value) ||
		value.startsWith("//")
	) {
		throw new TypeError(`${field} must be a safe URL`);
	}
	if (value.startsWith("/")) return value;

	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
	if (!scheme) return value;
	if (allowMailto && (scheme === "mailto" || scheme === "tel")) return value;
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
		throw new TypeError(`${field} must use HTTP(S) or a relative URL`);
	}
	throw new TypeError(`${field} must use HTTP(S) or a relative URL`);
}

function renderText(value: unknown, field: string): string {
	if (typeof value === "string") return escapeHtml(value);
	const item = asRecord(value, field);
	if (item.type !== "text" || typeof item.text !== "string") {
		throw new TypeError(`${field} must be BlockNote text`);
	}
	let result = escapeHtml(item.text);
	const styles = item.styles === undefined ? {} : asRecord(item.styles, `${field}.styles`);
	if (styles.code === true) result = `<code>${result}</code>`;
	if (styles.strike === true) result = `<s>${result}</s>`;
	if (styles.underline === true) result = `<u>${result}</u>`;
	if (styles.italic === true) result = `<em>${result}</em>`;
	if (styles.bold === true) result = `<strong>${result}</strong>`;
	return result;
}

function renderInline(value: unknown, field: string): string {
	if (typeof value === "string") return escapeHtml(value);
	if (!Array.isArray(value)) throw new TypeError(`${field} must be inline content`);
	return value.map((part, index) => {
		const item = asRecord(part, `${field}[${index}]`);
		if (item.type === "text") return renderText(item, `${field}[${index}]`);
		if (item.type === "link") {
			const href = safeUrl(item.href, `${field}[${index}].href`, true);
			return `<a href="${escapeHtml(href)}">${renderInline(item.content, `${field}[${index}].content`)}</a>`;
		}
		throw new TypeError(`${field}[${index}] has an unsupported inline type`);
	}).join("");
}

function renderPlainText(value: unknown, field: string): string {
	if (typeof value === "string") return escapeHtml(value);
	if (!Array.isArray(value)) throw new TypeError(`${field} must be plain text`);
	return value.map((item, index) => renderText(item, `${field}[${index}]`)).join("");
}

function renderTable(value: unknown, field: string): string {
	const content = asRecord(value, field);
	if (!Array.isArray(content.rows)) throw new TypeError(`${field}.rows must be an array`);
	const headerRows = typeof content.headerRows === "number" ? content.headerRows : 0;
	return `<table><tbody>${content.rows.map((rowValue, rowIndex) => {
		const row = asRecord(rowValue, `${field}.rows[${rowIndex}]`);
		if (!Array.isArray(row.cells)) throw new TypeError(`${field}.rows[${rowIndex}].cells must be an array`);
		return `<tr>${row.cells.map((cellValue, cellIndex) => {
			const cell = Array.isArray(cellValue)
				? { content: cellValue, props: {} }
				: asRecord(cellValue, `${field}.rows[${rowIndex}].cells[${cellIndex}]`);
			const tag = rowIndex < headerRows ? "th" : "td";
			const props = cell.props === undefined ? {} : asRecord(cell.props, `${field}.cell.props`);
			const colspan = typeof props.colspan === "number" ? ` colspan="${props.colspan}"` : "";
			const rowspan = typeof props.rowspan === "number" ? ` rowspan="${props.rowspan}"` : "";
			return `<${tag}${colspan}${rowspan}>${renderInline(cell.content, `${field}.cell.content`)}</${tag}>`;
		}).join("")}</tr>`;
	}).join("")}</tbody></table>`;
}

function renderBlocks(value: unknown, field: string): string {
	if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
	return value.map((blockValue, index) => {
		const blockField = `${field}[${index}]`;
		const block = asRecord(blockValue, blockField);
		if (typeof block.type !== "string") throw new TypeError(`${blockField}.type is required`);
		const props = block.props === undefined ? {} : asRecord(block.props, `${blockField}.props`);
		const content = block.content;
		const children = renderBlocks(block.children ?? [], `${blockField}.children`);

		switch (block.type) {
			case "paragraph":
				return `<p>${renderInline(content ?? [], `${blockField}.content`)}${children}</p>`;
			case "heading": {
				const level = typeof props.level === "number" ? props.level : 1;
				if (![1, 2, 3].includes(level)) throw new TypeError(`${blockField}.props.level is invalid`);
				const tag = `h${level + 1}`;
				return `<${tag}>${renderInline(content ?? [], `${blockField}.content`)}</${tag}>${children}`;
			}
			case "bulletListItem":
				return `<ul><li>${renderInline(content ?? [], `${blockField}.content`)}${children}</li></ul>`;
			case "numberedListItem": {
				const start = typeof props.start === "number" ? ` start="${props.start}"` : "";
				return `<ol${start}><li>${renderInline(content ?? [], `${blockField}.content`)}${children}</li></ol>`;
			}
			case "checkListItem":
				return `<p><input type="checkbox" disabled${props.checked === true ? " checked" : ""} /> ${renderInline(content ?? [], `${blockField}.content`)}${children}</p>`;
			case "codeBlock":
				return `<pre><code>${renderPlainText(content ?? [], `${blockField}.content`)}</code></pre>${children}`;
			case "quote":
				return `<blockquote>${renderInline(content ?? [], `${blockField}.content`)}${children}</blockquote>`;
			case "divider":
				return `<hr />${children}`;
			case "table":
				return `${renderTable(content, `${blockField}.content`)}${children}`;
			case "image": {
				const caption = typeof props.caption === "string" ? props.caption : "";
				const url = typeof props.url === "string" && props.url !== ""
					? safeUrl(props.url, `${blockField}.props.url`)
					: "";
				const image = url
					? `<img src="${escapeHtml(url)}" alt="${escapeHtml(caption)}" />`
					: "";
				return `<figure>${image}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}${children}</figure>`;
			}
			case "file":
			case "audio":
			case "video": {
				const name = typeof props.name === "string" && props.name
					? props.name
					: typeof props.caption === "string" ? props.caption : "メディアを開く";
				const url = typeof props.url === "string" && props.url !== ""
					? safeUrl(props.url, `${blockField}.props.url`)
					: "";
				if (!url) return `<p>${escapeHtml(name)}${children}</p>`;
				if (block.type === "audio") return `<audio controls src="${escapeHtml(url)}">${escapeHtml(name)}</audio>${children}`;
				if (block.type === "video") return `<video controls src="${escapeHtml(url)}">${escapeHtml(name)}</video>${children}`;
				return `<p><a href="${escapeHtml(url)}">${escapeHtml(name)}</a>${children}</p>`;
			}
			case "toggleListItem":
				return `<details><summary>${renderInline(content ?? [], `${blockField}.content`)}</summary>${children}</details>`;
			default:
				throw new TypeError(`${blockField}.type "${block.type}" is unsupported`);
		}
	}).join("");
}

export function renderCmsBody(body: unknown[]): string {
	return renderBlocks(body, "body");
}
