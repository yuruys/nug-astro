import { ja } from "@blocknote/core/locales";
import type { PartialBlock } from "@blocknote/core";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useEffect, useState } from "react";

import "@mantine/core/styles.css";
import "@blocknote/mantine/style.css";

const initialContent: PartialBlock[] = [
	{
		type: "heading",
		props: { level: 1 },
		content: "BlockNote 操作テスト",
	},
	{
		type: "paragraph",
		content: [
			"日本語を入力できます。 ",
			{ type: "text", text: "太字", styles: { bold: true } },
			"、",
			{ type: "text", text: "斜体", styles: { italic: true } },
			"、",
			{ type: "text", text: "取り消し線", styles: { strike: true } },
			"を試してください。",
		],
	},
	{ type: "bulletListItem", content: "箇条書きの項目" },
	{ type: "numberedListItem", content: "番号付きリストの項目" },
	{ type: "quote", content: "引用ブロックです。" },
	{ type: "codeBlock", props: { language: "javascript" }, content: 'const message = "こんにちは";' },
	{ type: "divider" },
	{ type: "paragraph", content: "空の行で / を入力するとブロックメニューが開きます。画像やテーブルも追加できます。" },
];

const uploadLocally = (file: File) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") {
				resolve(reader.result);
			} else {
				reject(new Error("画像ファイルを読み込めませんでした。"));
			}
		};
		reader.onerror = () => reject(reader.error ?? new Error("画像ファイルを読み込めませんでした。"));
		reader.readAsDataURL(file);
	});

export default function BlockNoteTestEditor() {
	const editor = useCreateBlockNote({
		dictionary: ja,
		initialContent,
		uploadFile: uploadLocally,
	});
	const [json, setJson] = useState(() => JSON.stringify(editor.document, null, 2));
	const [status, setStatus] = useState("");
	const [theme, setTheme] = useState<"light" | "dark">(() =>
		typeof document !== "undefined" && document.documentElement.dataset.adminTheme === "light"
			? "light"
			: "dark",
	);

	useEffect(() => {
		const observer = new MutationObserver(() => {
			setTheme(document.documentElement.dataset.adminTheme === "light" ? "light" : "dark");
		});
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-admin-theme"],
		});
		return () => observer.disconnect();
	}, []);

	const updateJson = () => {
		setJson(JSON.stringify(editor.document, null, 2));
		setStatus("");
	};

	const copyJson = async () => {
		const currentJson = JSON.stringify(editor.document, null, 2);
		setJson(currentJson);
		try {
			await navigator.clipboard.writeText(currentJson);
			setStatus("JSONをクリップボードにコピーしました。");
		} catch {
			setStatus("コピーできませんでした。ブラウザーのクリップボード権限を確認してください。");
		}
	};

	return (
		<div className="blocknote-test-widget">
			<section className="editor-panel" aria-labelledby="blocknote-editor-heading">
				<div className="panel-heading">
					<div>
						<p className="eyebrow">EDITOR</p>
						<h2 id="blocknote-editor-heading">ブロックエディター</h2>
					</div>
					<p className="help-text">ブロックの左側のハンドルから追加・移動・削除できます。</p>
				</div>
				<div className="blocknote-editor-surface">
					<BlockNoteView editor={editor} theme={theme} onChange={updateJson} />
				</div>
			</section>

			<section className="json-panel" aria-labelledby="blocknote-json-heading">
				<div className="panel-heading">
					<div>
						<p className="eyebrow">BLOCKNOTE JSON</p>
						<h2 id="blocknote-json-heading">現在の編集内容</h2>
					</div>
					<button className="copy-button" type="button" onClick={copyJson}>
						JSONをコピー
					</button>
				</div>
				<textarea
					className="json-output"
					aria-label="現在のBlockNote JSON"
					readOnly
					spellCheck={false}
					value={json}
				/>
				<p className="status" role="status" aria-live="polite">{status}</p>
			</section>
		</div>
	);
}
