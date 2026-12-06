import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import "../../styles/cms-admin.css";

type ArticleType = "guide" | "news" | "wiki";
type CmsRole = "user" | "editor" | "admin";
type TaxonomyKind = "category" | "tag";

interface Category {
	id: string;
	version: number;
	type: ArticleType;
	slug: string;
	name: string;
	description: string;
	color: string;
	parentId: string | null;
	sortOrder: number;
	deletedAt?: string;
	articleCount: number;
	childCount: number;
}

interface Tag {
	id: string;
	version: number;
	slug: string;
	name: string;
	description: string;
	deletedAt?: string;
	articleCount: number;
	guideNewsArticleCount: number;
}

interface TaxonomyData {
	categories: Category[];
	tags: Tag[];
}

interface CategoryForm {
	id?: string;
	version?: number;
	type: ArticleType;
	slug: string;
	name: string;
	description: string;
	color: string;
	parentId: string;
	sortOrder: string;
}

interface TagForm {
	id?: string;
	version?: number;
	slug: string;
	name: string;
	description: string;
}

class CmsTaxonomyApiError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		credentials: "same-origin",
		headers: {
			...(init?.body ? { "Content-Type": "application/json" } : {}),
			...init?.headers,
		},
	});
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new CmsTaxonomyApiError(response.status, "サーバーから正しいJSON応答を受け取れませんでした。");
	}
	if (!isRecord(payload)) throw new CmsTaxonomyApiError(response.status, "サーバー応答の形式が不正です。");
	if (!response.ok || payload.success !== true) {
		const error = isRecord(payload.error) ? payload.error : null;
		throw new CmsTaxonomyApiError(
			response.status,
			error && typeof error.message === "string" ? error.message : "リクエストに失敗しました。",
		);
	}
	if (!isRecord(payload.data)) throw new CmsTaxonomyApiError(response.status, "サーバー応答にデータがありません。");
	return payload.data as T;
}

function errorText(error: unknown): string {
	if (error instanceof CmsTaxonomyApiError) {
		if (error.status === 401) return `認証エラー：${error.message}`;
		if (error.status === 403) return `権限がありません：${error.message}`;
		if (error.status === 409) return `更新競合：${error.message}`;
		if (error.status >= 500) return `保存先エラー：${error.message}`;
		return error.message;
	}
	if (error instanceof TypeError) return "ネットワークに接続できませんでした。";
	return error instanceof Error ? error.message : "予期しないエラーが発生しました。";
}

async function getRole(signal: AbortSignal): Promise<CmsRole | null> {
	const response = await fetch("/me", { credentials: "same-origin", signal });
	if (!response.ok) throw new Error("ログイン状態を確認できませんでした。");
	const payload: unknown = await response.json();
	if (!isRecord(payload) || typeof payload.loggedIn !== "boolean") {
		throw new Error("ログイン状態の応答形式が不正です。");
	}
	if (!payload.loggedIn) return null;
	if (!isRecord(payload.user) ||
		(payload.user.role !== "admin" && payload.user.role !== "editor" && payload.user.role !== "user")) {
		throw new Error("ユーザー権限を確認できませんでした。");
	}
	return payload.user.role;
}

const typeNames: Record<ArticleType, string> = {
	guide: "Guide",
	news: "News",
	wiki: "Wiki",
};

const emptyCategoryForm = (type: ArticleType): CategoryForm => ({
	type,
	slug: "",
	name: "",
	description: "",
	color: "#3569C8",
	parentId: "",
	sortOrder: "0",
});

const emptyTagForm: TagForm = { slug: "", name: "", description: "" };

export default function CmsTaxonomy() {
	const [role, setRole] = useState<CmsRole | null>(null);
	const [roleLoading, setRoleLoading] = useState(true);
	const [roleError, setRoleError] = useState("");
	const [data, setData] = useState<TaxonomyData>({ categories: [], tags: [] });
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState("");
	const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
	const [activeType, setActiveType] = useState<ArticleType>("guide");
	const [tagSearch, setTagSearch] = useState("");
	const [categoryForm, setCategoryForm] = useState<CategoryForm | null>(null);
	const [tagForm, setTagForm] = useState<TagForm | null>(null);
	const [busy, setBusy] = useState(false);
	const [sidebarOpen, setSidebarOpen] = useState(false);

	const load = useCallback(async (signal?: AbortSignal) => {
		setLoading(true);
		setLoadError("");
		try {
			const result = await requestApi<TaxonomyData>("/api/cms/taxonomy", { signal });
			setData(result);
		} catch (error) {
			if (signal?.aborted) return;
			setLoadError(errorText(error));
		} finally {
			if (!signal?.aborted) setLoading(false);
		}
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		getRole(controller.signal).then((currentRole) => {
			setRole(currentRole);
			if (currentRole === "editor") setActiveType("wiki");
		}).catch((error: unknown) => {
			if (!controller.signal.aborted) setRoleError(errorText(error));
		}).finally(() => {
			if (!controller.signal.aborted) setRoleLoading(false);
		});
		return () => controller.abort();
	}, []);

	useEffect(() => {
		if (roleLoading || (role !== "admin" && role !== "editor")) return;
		const controller = new AbortController();
		void load(controller.signal);
		return () => controller.abort();
	}, [role, roleLoading, load]);

	useEffect(() => {
		document.title = "カテゴリー・タグ管理 | yuruport CMS";
	}, []);

	const visibleCategories = useMemo(() => data.categories
		.filter((category) => category.type === activeType)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "ja")), [data.categories, activeType]);
	const visibleTags = useMemo(() => {
		const query = tagSearch.trim().toLocaleLowerCase("ja-JP");
		return data.tags
			.filter((tag) => !query || `${tag.name} ${tag.slug} ${tag.description}`.toLocaleLowerCase("ja-JP").includes(query))
			.sort((a, b) => a.name.localeCompare(b.name, "ja"));
	}, [data.tags, tagSearch]);
	const rootCategories = visibleCategories.filter((category) => category.parentId === null);

	const saveCategory = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!categoryForm || busy) return;
		const sortOrder = Number(categoryForm.sortOrder);
		if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 1_000_000) {
			setNotice({ message: "並び順は0〜1,000,000の整数で入力してください。", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		try {
			const body = {
				kind: "category",
				...(categoryForm.id
					? {
						id: categoryForm.id,
						version: categoryForm.version,
					}
					: { type: categoryForm.type }),
				slug: categoryForm.slug.trim(),
				name: categoryForm.name,
				description: categoryForm.description.trim(),
				color: categoryForm.color,
				parentId: categoryForm.parentId || null,
				sortOrder,
			};
			await requestApi("/api/cms/taxonomy", {
				method: categoryForm.id ? "PATCH" : "POST",
				body: JSON.stringify(body),
			});
			setCategoryForm(null);
			setNotice({ message: categoryForm.id ? "カテゴリーを更新しました。" : "カテゴリーを追加しました。", error: false });
			await load();
		} catch (error) {
			if (categoryForm.id && error instanceof CmsTaxonomyApiError && error.status === 409) {
				setCategoryForm(null);
				setNotice({
					message: "他の操作で更新されています。最新の情報を確認してから編集し直してください。",
					error: true,
				});
				await load();
			} else {
				setNotice({ message: errorText(error), error: true });
			}
		} finally {
			setBusy(false);
		}
	};

	const saveTag = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!tagForm || busy) return;
		setBusy(true);
		setNotice(null);
		try {
			await requestApi("/api/cms/taxonomy", {
				method: tagForm.id ? "PATCH" : "POST",
				body: JSON.stringify({ kind: "tag", ...tagForm, name: tagForm.name, description: tagForm.description.trim() }),
			});
			setTagForm(null);
			setNotice({ message: tagForm.id ? "タグを更新しました。" : "タグを追加しました。", error: false });
			await load();
		} catch (error) {
			if (tagForm.id && error instanceof CmsTaxonomyApiError && error.status === 409) {
				setTagForm(null);
				setNotice({
					message: "他の操作で更新されています。最新の情報を確認してから編集し直してください。",
					error: true,
				});
				await load();
			} else {
				setNotice({ message: errorText(error), error: true });
			}
		} finally {
			setBusy(false);
		}
	};

	const remove = async (kind: TaxonomyKind, item: Category | Tag) => {
		if (role !== "admin" || busy) return;
		const usage = item.articleCount;
		const label = kind === "category" ? "カテゴリー" : "タグ";
		const detail = kind === "category" && "childCount" in item && item.childCount > 0
			? `子カテゴリーが${item.childCount}件あります。`
			: usage > 0 ? `${usage}件の記事で使用されています。` : "使用中の記事はありません。";
		if (!window.confirm(`${label}「${item.name}」を削除しますか？\n${detail}\n参照の整合性を保つため、削除済みデータは履歴として保持されます。`)) return;
		setBusy(true);
		setNotice(null);
		try {
			await requestApi("/api/cms/taxonomy", {
				method: "DELETE",
				body: JSON.stringify({ kind, id: item.id, version: item.version }),
			});
			setNotice({ message: `${label}を削除済みにしました。`, error: false });
			await load();
		} catch (error) {
			setNotice({ message: errorText(error), error: true });
			await load();
		} finally {
			setBusy(false);
		}
	};

	const startCategoryEdit = (category?: Category) => {
		setNotice(null);
		setTagForm(null);
		setCategoryForm(category ? {
			id: category.id,
			version: category.version,
			type: category.type,
			slug: category.slug,
			name: category.name,
			description: category.description,
			color: category.color,
			parentId: category.parentId ?? "",
			sortOrder: String(category.sortOrder),
		} : emptyCategoryForm(activeType));
	};

	const startTagEdit = (tag?: Tag) => {
		setNotice(null);
		setCategoryForm(null);
		setTagForm(tag ? {
			id: tag.id,
			version: tag.version,
			slug: tag.slug,
			name: tag.name,
			description: tag.description,
		} : { ...emptyTagForm });
	};

	if (roleLoading) {
		return <div className="cms-root cms-loading-root"><div className="cms-loading-card"><span className="cms-spinner" aria-hidden="true" /><p role="status">CMSの利用権限を確認しています…</p></div></div>;
	}
	if (roleError || !role || role === "user") {
		return (
			<div className="cms-root cms-loading-root">
				<div className="cms-loading-card cms-access-state">
					<h1>{roleError ? "ログイン状態を確認できませんでした" : "カテゴリー管理を利用できません"}</h1>
					<p role={roleError ? "alert" : undefined}>{roleError || "CMSのカテゴリー・タグ管理には管理者またはWiki編集者の権限が必要です。"}</p>
					<a className="cms-secondary-button" href="/admin/cms/">CMSホームへ戻る</a>
				</div>
			</div>
		);
	}

	const canManage = role === "admin";
	const categoryChildren = (parentId: string) => visibleCategories
		.filter((category) => category.parentId === parentId)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "ja"));

	return (
		<div className="cms-root">
			<aside className={`cms-sidebar${sidebarOpen ? " is-open" : ""}`}>
				<a className="cms-brand" href="/admin/cms/" aria-label="yuruport CMS">
					<span className="cms-brand-mark">y</span>
					<span><strong>yuruport</strong><small>CONTENT STUDIO</small></span>
				</a>
				<a className="cms-nav-link cms-dashboard-link" href="/admin/cms/"><span className="cms-dashboard-icon" aria-hidden="true">⌂</span><span>CMSホーム</span></a>
				<p className="cms-nav-label">コンテンツ</p>
				<nav className="cms-nav" aria-label="CMS管理">
					{(role === "admin" ? ["guide", "news", "wiki"] as ArticleType[] : ["wiki"] as ArticleType[]).map((type) => (
						<a className="cms-nav-link" href={`/admin/cms/?type=${type}`} key={type}>
							<span className={`cms-nav-icon cms-nav-icon-${type}`} aria-hidden="true" /><span>{typeNames[type]}</span>
						</a>
					))}
					<a className="cms-nav-link is-active" href="/admin/cms/taxonomy/" aria-current="page"><span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span>カテゴリー・タグ</span></a>
				</nav>
				<div className="cms-sidebar-footer"><span className="cms-sidebar-footer-mark" aria-hidden="true">●</span><a className="cms-account-link" href="/account/"><span><strong>アカウント</strong><small>ユーザー情報を確認</small></span><span aria-hidden="true">↗</span></a></div>
			</aside>

			<div className="cms-main">
				<header className="cms-topbar">
					<button className="cms-mobile-menu" type="button" aria-label="ナビゲーションを開閉" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((open) => !open)}>☰</button>
					<div className="cms-breadcrumb"><a href="/admin/cms/">CMS</a><span aria-hidden="true">/</span><strong>カテゴリー・タグ管理</strong></div>
					<a className="cms-topbar-link" href="/admin/">管理ダッシュボード</a>
				</header>
				<main className="cms-list-page cms-taxonomy-page">
					<div className="cms-page-heading">
						<div><p className="cms-eyebrow">TAXONOMY</p><h1>カテゴリー・タグ管理</h1><p>GitHub上のCMS用定義を管理します。使用数はCMS保存済み記事の下書きメタデータを集計し、使用中や子カテゴリーがある項目は削除できません。</p></div>
						<button className="cms-secondary-button" type="button" onClick={() => void load()} disabled={loading || busy}>{loading ? "読み込み中…" : "再読み込み"}</button>
					</div>
					{notice && <div className={`cms-alert ${notice.error ? "cms-alert-error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.message}</div>}
					{loadError && <div className="cms-alert cms-alert-error" role="alert"><strong>カテゴリー・タグを読み込めませんでした</strong><span>{loadError}</span><button className="cms-secondary-button" type="button" onClick={() => void load()}>再試行</button></div>}

					<section className="cms-taxonomy-panel" aria-labelledby="cms-category-heading" aria-busy={loading}>
						<div className="cms-taxonomy-panel-heading">
							<div><p className="cms-eyebrow">CATEGORIES</p><h2 id="cms-category-heading">カテゴリー</h2></div>
							{canManage || role === "editor" ? <button className="cms-primary-button" type="button" onClick={() => startCategoryEdit()} disabled={loading || busy}>＋ 新規カテゴリー</button> : null}
						</div>
						<div className="cms-filter-row cms-taxonomy-type-tabs" aria-label="カテゴリー種別">
							{(role === "admin" ? ["guide", "news", "wiki"] as ArticleType[] : ["wiki"] as ArticleType[]).map((type) => (
								<button type="button" key={type} className={`cms-filter-button${activeType === type ? " is-active" : ""}`} onClick={() => { setActiveType(type); setCategoryForm(null); }}>{typeNames[type]}</button>
							))}
						</div>
						{loading ? <div className="cms-empty-state" role="status"><span className="cms-spinner" aria-hidden="true" />カテゴリーを読み込んでいます…</div> : !loadError && rootCategories.length === 0 ? (
							<div className="cms-empty-state"><strong>カテゴリーはまだありません</strong><span>新規カテゴリーから追加できます。</span></div>
						) : !loadError && (
							<div className="cms-category-tree">
								{rootCategories.map((category) => (
									<div className={`cms-category-tree-group${category.deletedAt ? " is-deleted" : ""}`} key={category.id}>
										<CategoryRow category={category} canManage={canManage || role === "editor"} canDelete={canManage} busy={busy} onEdit={() => startCategoryEdit(category)} onDelete={() => void remove("category", category)} />
										{categoryChildren(category.id).map((child) => (
											<div className="cms-category-child" key={child.id}>
												<CategoryRow category={child} canManage={canManage || role === "editor"} canDelete={canManage} busy={busy} onEdit={() => startCategoryEdit(child)} onDelete={() => void remove("category", child)} />
											</div>
										))}
									</div>
								))}
							</div>
						)}
					</section>

					<section className="cms-taxonomy-panel" aria-labelledby="cms-tag-heading" aria-busy={loading}>
						<div className="cms-taxonomy-panel-heading">
							<div><p className="cms-eyebrow">TAGS</p><h2 id="cms-tag-heading">共通タグ <span>{data.tags.filter((tag) => !tag.deletedAt).length}件</span></h2></div>
							<button className="cms-primary-button" type="button" onClick={() => startTagEdit()} disabled={loading || busy}>＋ 新規タグ</button>
						</div>
						<label className="cms-search-field cms-taxonomy-search"><span aria-hidden="true">⌕</span><input type="search" value={tagSearch} onChange={(event) => setTagSearch(event.target.value)} placeholder="タグ名・slugで検索" aria-label="タグ名・slugで検索" /></label>
						{loading ? <div className="cms-empty-state" role="status"><span className="cms-spinner" aria-hidden="true" />タグを読み込んでいます…</div> : !loadError && visibleTags.length === 0 ? (
							<div className="cms-empty-state"><strong>{tagSearch ? "検索結果がありません" : "タグはまだありません"}</strong><span>{tagSearch ? "別のキーワードで検索してください。" : "既存タグの再利用を優先してください。"}</span></div>
						) : !loadError && (
							<ul className="cms-taxonomy-list">
								{visibleTags.map((tag) => {
									const canEditTag = canManage || (role === "editor" && tag.guideNewsArticleCount === 0 && !tag.deletedAt);
									return (
										<li className={`cms-taxonomy-row${tag.deletedAt ? " is-deleted" : ""}`} key={tag.id}>
											<div className="cms-taxonomy-item-main"><strong>{tag.name}</strong>{tag.deletedAt && <span className="cms-taxonomy-deleted">削除済み</span>}<small><code>{tag.slug}</code>{tag.description && ` ・ ${tag.description}`}</small><small>{tag.articleCount}件の記事で使用</small></div>
											{!tag.deletedAt && <div className="cms-taxonomy-actions">
												{canEditTag && <button className="cms-secondary-button" type="button" onClick={() => startTagEdit(tag)} disabled={busy}>編集</button>}
												{canManage && <button className="cms-danger-button" type="button" onClick={() => void remove("tag", tag)} disabled={busy || tag.articleCount > 0} title={tag.articleCount > 0 ? "CMS記事で使用中のタグは削除できません" : undefined}>削除</button>}
											</div>}
											{role === "editor" && !canEditTag && !tag.deletedAt && <small className="cms-taxonomy-restriction">Guide・Newsで使用中のため編集できません</small>}
											{canManage && !tag.deletedAt && tag.articleCount > 0 && <small className="cms-taxonomy-restriction">使用中のため削除不可</small>}
										</li>
									);
								})}
							</ul>
						)}
					</section>

					{categoryForm && (
						<section className="cms-taxonomy-form-panel" aria-labelledby="cms-category-form-title">
							<form onSubmit={saveCategory}>
								<div className="cms-taxonomy-panel-heading"><div><p className="cms-eyebrow">CATEGORY</p><h2 id="cms-category-form-title">{categoryForm.id ? "カテゴリーを編集" : "新規カテゴリー"}</h2></div><button className="cms-icon-button" type="button" onClick={() => setCategoryForm(null)} aria-label="フォームを閉じる">×</button></div>
								<div className="cms-taxonomy-form-grid">
									{!categoryForm.id && <label className="cms-field">対象コンテンツ<select value={categoryForm.type} onChange={(event) => setCategoryForm({ ...categoryForm, type: event.target.value as ArticleType, parentId: "" })} disabled={role === "editor"}><option value="guide">Guide</option><option value="news">News</option><option value="wiki">Wiki</option></select></label>}
									<label className="cms-field">カテゴリー名<input required maxLength={100} value={categoryForm.name} onChange={(event) => setCategoryForm({ ...categoryForm, name: event.target.value })} /></label>
									<label className="cms-field">slug<input required maxLength={100} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={categoryForm.slug} onChange={(event) => setCategoryForm({ ...categoryForm, slug: event.target.value })} placeholder="getting-started" /></label>
									<label className="cms-field">親カテゴリー<select value={categoryForm.parentId} onChange={(event) => setCategoryForm({ ...categoryForm, parentId: event.target.value })}><option value="">なし（親カテゴリー）</option>									{rootCategories.filter((entry) => entry.id !== categoryForm.id && !entry.deletedAt).map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</select><small>最大2階層です。</small></label>
									<label className="cms-field">並び順<input type="number" min="0" max="1000000" step="1" required value={categoryForm.sortOrder} onChange={(event) => setCategoryForm({ ...categoryForm, sortOrder: event.target.value })} /></label>
									<label className="cms-field">説明<textarea maxLength={1000} rows={3} value={categoryForm.description} onChange={(event) => setCategoryForm({ ...categoryForm, description: event.target.value })} /></label>
									<label className="cms-field">色（HEX）<div className="cms-color-inputs"><input aria-label="カテゴリー色ピッカー" type="color" value={/^#[0-9a-fA-F]{6}$/.test(categoryForm.color) ? categoryForm.color : "#3569C8"} onChange={(event) => setCategoryForm({ ...categoryForm, color: event.target.value.toUpperCase() })} /><input aria-label="カテゴリー色HEXコード" required pattern="#[0-9a-fA-F]{6}" maxLength={7} value={categoryForm.color} onChange={(event) => setCategoryForm({ ...categoryForm, color: event.target.value })} /></div></label>
								</div>
								<div className="cms-taxonomy-form-actions"><button className="cms-secondary-button" type="button" onClick={() => setCategoryForm(null)} disabled={busy}>キャンセル</button><button className="cms-primary-button" type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button></div>
							</form>
						</section>
					)}

					{tagForm && (
						<section className="cms-taxonomy-form-panel" aria-labelledby="cms-tag-form-title">
							<form onSubmit={saveTag}>
								<div className="cms-taxonomy-panel-heading"><div><p className="cms-eyebrow">TAG</p><h2 id="cms-tag-form-title">{tagForm.id ? "タグを編集" : "新規タグ"}</h2></div><button className="cms-icon-button" type="button" onClick={() => setTagForm(null)} aria-label="フォームを閉じる">×</button></div>
								<div className="cms-taxonomy-form-grid">
									<label className="cms-field">タグ名<input required maxLength={100} value={tagForm.name} onChange={(event) => setTagForm({ ...tagForm, name: event.target.value })} /></label>
									<label className="cms-field">slug<input required maxLength={100} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={tagForm.slug} onChange={(event) => setTagForm({ ...tagForm, slug: event.target.value })} placeholder="beginner" /></label>
									<label className="cms-field">説明<textarea maxLength={1000} rows={3} value={tagForm.description} onChange={(event) => setTagForm({ ...tagForm, description: event.target.value })} /></label>
								</div>
								<div className="cms-taxonomy-form-actions"><button className="cms-secondary-button" type="button" onClick={() => setTagForm(null)} disabled={busy}>キャンセル</button><button className="cms-primary-button" type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button></div>
							</form>
						</section>
					)}
				</main>
			</div>
		</div>
	);
}

function CategoryRow({
	category,
	canManage,
	canDelete,
	busy,
	onEdit,
	onDelete,
}: {
	category: Category;
	canManage: boolean;
	canDelete: boolean;
	busy: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	return (
		<div className={`cms-taxonomy-row${category.deletedAt ? " is-deleted" : ""}`}>
			<span className="cms-category-color" style={{ backgroundColor: category.color }} aria-label={`色 ${category.color}`} />
			<div className="cms-taxonomy-item-main">
				<strong>{category.name}</strong>{category.deletedAt && <span className="cms-taxonomy-deleted">削除済み</span>}
				<small><code>{category.slug}</code>{category.description && ` ・ ${category.description}`}</small>
				<small>順序 {category.sortOrder} ・ {category.articleCount}件の記事で使用{category.childCount > 0 ? ` ・ 子カテゴリー${category.childCount}件` : ""}</small>
				{canDelete && !category.deletedAt && (category.articleCount > 0 || category.childCount > 0) && <small>使用中または子カテゴリーがあるため削除不可</small>}
			</div>
			{!category.deletedAt && <div className="cms-taxonomy-actions">
				{canManage && <button className="cms-secondary-button" type="button" onClick={onEdit} disabled={busy}>編集</button>}
				{canDelete && <button className="cms-danger-button" type="button" onClick={onDelete} disabled={busy || category.articleCount > 0 || category.childCount > 0} title={category.articleCount > 0 || category.childCount > 0 ? "使用中または子カテゴリーがある項目は削除できません" : undefined}>削除</button>}
			</div>}
		</div>
	);
}
