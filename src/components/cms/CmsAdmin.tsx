import { BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import type { PartialBlock } from "@blocknote/core";
import { ja } from "@blocknote/core/locales";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useEffect, useRef, useState } from "react";

import "@mantine/core/styles.css";
import "@blocknote/mantine/style.css";
import "../../styles/cms-admin.css";
import CmsLayout from "./CmsLayout";
import {
	canPublishCmsDraft,
	canSaveCmsDraft,
	getCmsSaveErrorState,
	getStableDraftSaveState,
} from "../../lib/cms/editor-state";
import type { CmsSaveState } from "../../lib/cms/editor-state";

const cmsSchema = BlockNoteSchema.create();
type CmsBlock = PartialBlock;
type ArticleType = "guide" | "news" | "wiki";
type ArticleStatus = "draft" | "published" | "trash";
type ViewMode = "dashboard" | "list" | "new" | "edit";
type SaveState = CmsSaveState;
type CmsRole = "user" | "editor" | "admin";

interface CmsCategoryOption {
	id: string;
	type: ArticleType;
	slug: string;
	name: string;
	description: string;
	color: string;
	parentId: string | null;
	sortOrder: number;
	deletedAt?: string;
}

interface CmsTagOption {
	id: string;
	slug: string;
	name: string;
	description: string;
	deletedAt?: string;
}

interface CmsTaxonomyOptions {
	categories: CmsCategoryOption[];
	tags: CmsTagOption[];
}

interface Article {
	id: string;
	type: ArticleType;
	slug: string;
	status: ArticleStatus;
	author_id: string;
	created_at: string;
	updated_at?: string;
	published_at: string | null;
	server_id?: string | null;
	wiki_path?: string | null;
	parent_path?: string | null;
	sort_order?: number;
	title?: string;
	description?: string;
}

interface Draft {
	content_json: CmsBlock[];
	version: number;
	title: string;
	description: string;
	category_id: string | null;
	tags: string[];
	thumbnail_url: string | null;
	thumbnail_alt?: string | null;
	seo_title: string | null;
	seo_description: string | null;
	seo_og_image?: string | null;
	article_date?: string | null;
}

interface ArticleDetail {
	article: Article;
	draft: Draft;
}

type PublicationOperationStatus =
	| "queued"
	| "validating"
	| "preparing"
	| "github_processing"
	| "awaiting_review"
	| "merging"
	| "deploying"
	| "finalizing"
	| "succeeded"
	| "failed"
	| "canceled"
	| "needs_attention";

interface PublicationOperation {
	id: string;
	status: PublicationOperationStatus;
	expected_version: number | null;
	expected_revision_number: number | null;
	pull_request_number?: number | null;
	pull_request_url?: string | null;
	last_error?: string | null;
	created_at: string;
	updated_at?: string;
	completed_at?: string | null;
}

interface FormValues {
	type: ArticleType;
	slug: string;
	title: string;
	description: string;
	categoryId: string;
	tags: string[];
	thumbnailUrl: string;
	thumbnailAlt: string;
	seoTitle: string;
	seoDescription: string;
	seoOgImage: string;
	serverId: string;
	articleDate: string;
	wikiPath: string;
	sortOrder: string;
}

interface ApiArticleList {
	articles: Article[];
	pagination: {
		page: number;
		page_size: number;
		total: number;
		total_pages: number;
	};
}

interface ArticleLockResponse {
	locked: boolean;
	lock_token?: string;
	expires_in_seconds?: number;
	owner?: {
		id: string;
		display_name: string;
	} | null;
	isMine?: boolean;
}

interface CmsAdminProps {
	mode: ViewMode;
	articleId?: string;
	initialType?: ArticleType;
}

const articleTypes: { value: ArticleType; label: string; short: string; description: string }[] = [
	{ value: "guide", label: "Guide", short: "攻略", description: "ゲーム攻略・ガイド記事" },
	{ value: "news", label: "News", short: "ニュース", description: "お知らせ・ニュース記事" },
	{ value: "wiki", label: "Wiki", short: "Wiki", description: "Wiki記事の下書き" },
];

const emptyDocument: CmsBlock[] = [{ type: "paragraph" }];
const supportedBlockTypes = new Set(Object.keys(defaultBlockSpecs));

const freshForm = (type: ArticleType): FormValues => ({
	type,
	slug: "",
	title: "",
	description: "",
	categoryId: "",
	tags: [],
	thumbnailUrl: "",
	thumbnailAlt: "",
	seoTitle: "",
	seoDescription: "",
	seoOgImage: "",
	serverId: "",
	articleDate: new Date().toISOString().slice(0, 10),
	wikiPath: "",
	sortOrder: "0",
});

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code?: string,
	) {
		super(message);
	}
}

interface ApiResponseSummary {
	status: number;
	success: boolean;
	error?: string;
}

async function requestApi<T>(
	url: string,
	init?: RequestInit,
	onResponse?: (summary: ApiResponseSummary) => void,
): Promise<T> {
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
		const message = "サーバーから正しいJSON応答を受け取れませんでした。";
		onResponse?.({ status: response.status, success: false, error: message });
		throw new ApiError(response.status, message);
	}

	if (!isRecord(payload)) {
		const message = "サーバー応答の形式が不正です。";
		onResponse?.({ status: response.status, success: false, error: message });
		throw new ApiError(response.status, message);
	}

	if (!response.ok || payload.success !== true) {
		const error = isRecord(payload.error) ? payload.error : null;
		const message = error && typeof error.message === "string"
			? error.message
			: response.statusText || "リクエストに失敗しました。";
		const code = error && typeof error.code === "string"
			? error.code
			: undefined;
		onResponse?.({ status: response.status, success: false, error: message });
		throw new ApiError(response.status, message, code);
	}

	if (!isRecord(payload.data)) {
		const message = "サーバー応答にデータがありません。";
		onResponse?.({ status: response.status, success: false, error: message });
		throw new ApiError(response.status, message);
	}

	onResponse?.({ status: response.status, success: true });
	return payload.data as T;
}

async function requestLockApi<T>(
	articleId: string,
	action: "acquire" | "extend",
	init: RequestInit,
): Promise<T> {
	const url = `/api/cms/articles/${encodeURIComponent(articleId)}/lock`;
	const sentAt = new Date().toISOString();
	const startedAt = performance.now();
	let responseLogged = false;

	console.info("[CMS lock] request sent", { action, articleId, sentAt });

	try {
		return await requestApi<T>(url, init, (summary) => {
			responseLogged = true;
			const details = {
				action,
				articleId,
				sentAt,
				receivedAt: new Date().toISOString(),
				durationMs: Math.round(performance.now() - startedAt),
				...summary,
			};

			if (summary.success) {
				console.info("[CMS lock] request succeeded", details);
			} else {
				console.warn("[CMS lock] request failed", details);
			}
		});
	} catch (error) {
		if (!responseLogged) {
			console.warn("[CMS lock] request failed", {
				action,
				articleId,
				sentAt,
				failedAt: new Date().toISOString(),
				durationMs: Math.round(performance.now() - startedAt),
				status: error instanceof ApiError ? error.status : null,
				error: getErrorMessage(error),
			});
		}
		throw error;
	}
}

function getErrorMessage(error: unknown): string {
	if (error instanceof ApiError) {
		if (error.status === 401) return `認証エラー：${error.message}`;
		if (error.status === 403) return `権限がありません：${error.message}`;
		if (error.status === 404) return `記事が見つかりません：${error.message}`;
		if (error.status === 400) return `入力内容を確認してください：${error.message}`;
		if (error.status >= 500) return `サーバーエラー：${error.message}`;
		return error.message;
	}
	if (error instanceof TypeError) {
		return "ネットワークに接続できませんでした。通信状態を確認してください。";
	}
	return error instanceof Error ? error.message : "予期しないエラーが発生しました。";
}

function getInitialDocument(value: unknown): CmsBlock[] {
	if (!Array.isArray(value)) {
		throw new Error("記事本文のBlockNote JSONが配列ではありません。");
	}
	if (value.length === 0) return emptyDocument;
	for (const block of value) {
		if (!isRecord(block) || typeof block.type !== "string" || !supportedBlockTypes.has(block.type)) {
			throw new Error("記事本文に未対応または不正なBlockNoteブロックがあります。");
		}
	}
	return value as CmsBlock[];
}

function snapshot(form: FormValues, content: CmsBlock[]): string {
	return JSON.stringify({
		type: form.type,
		slug: form.slug,
		title: form.title,
		description: form.description,
		categoryId: form.categoryId,
		tags: form.tags,
		thumbnailUrl: form.thumbnailUrl,
		seoTitle: form.seoTitle,
		seoDescription: form.seoDescription,
		content,
	});
}

function formatUpdatedAt(value?: string): string {
	if (!value) return "更新日時なし";
	const normalized = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
		? value
		: `${value.replace(" ", "T")}Z`;
	const date = new Date(normalized);
	if (Number.isNaN(date.getTime())) return value;
	return new Intl.DateTimeFormat("ja-JP", {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	}).format(date);
}

function formatListDate(value: string | null): string {
	if (!value) return "—";
	return formatUpdatedAt(value);
}

function isTerminalPublicationStatus(status: PublicationOperationStatus): boolean {
	return status === "succeeded" || status === "failed" || status === "canceled";
}

function isPublicationOperation(value: unknown): value is PublicationOperation {
	if (!isRecord(value)) return false;
	const status = value.status;
	return typeof value.id === "string" &&
		(
			status === "queued" ||
			status === "validating" ||
			status === "preparing" ||
			status === "github_processing" ||
			status === "awaiting_review" ||
			status === "merging" ||
			status === "deploying" ||
			status === "finalizing" ||
			status === "succeeded" ||
			status === "failed" ||
			status === "canceled" ||
			status === "needs_attention"
		) &&
		(value.expected_version === null || Number.isSafeInteger(value.expected_version)) &&
		(value.expected_revision_number === null || Number.isSafeInteger(value.expected_revision_number)) &&
		(value.pull_request_number === undefined || value.pull_request_number === null || Number.isSafeInteger(value.pull_request_number)) &&
		(value.pull_request_url === undefined || value.pull_request_url === null || typeof value.pull_request_url === "string") &&
		(value.last_error === undefined || value.last_error === null || typeof value.last_error === "string") &&
		typeof value.created_at === "string" &&
		(value.updated_at === undefined || typeof value.updated_at === "string") &&
		(value.completed_at === undefined || value.completed_at === null || typeof value.completed_at === "string");
}

function publicationStatusLabel(
	status: PublicationOperationStatus,
	type: ArticleType,
): string {
	switch (status) {
		case "queued":
			return "公開処理待ち";
		case "validating":
			return "公開データを検証中";
		case "preparing":
			return "公開準備中";
		case "github_processing":
			return type === "wiki" ? "Pull Requestを作成中" : "GitHub mainへ反映中";
		case "awaiting_review":
			return "Pull Request作成済み・マージ待ち";
		case "merging":
			return "Pull Requestのマージを確認中";
		case "deploying":
			return "サイトへの反映を確認中";
		case "finalizing":
			return "公開状態を確定中";
		case "succeeded":
			return type === "wiki" ? "サイト公開完了（PRマージ済み）" : "GitHub mainへの反映完了";
		case "failed":
			return "公開処理に失敗しました";
		case "canceled":
			return "公開処理はキャンセルされました";
		case "needs_attention":
			return "公開状態の確認・再試行待ち";
	}
}

async function fetchCmsRole(signal: AbortSignal): Promise<CmsRole | null> {
	const response = await fetch("/me", { credentials: "same-origin", signal });
	if (!response.ok) {
		throw new Error("ログイン状態を確認できませんでした。ページを再読み込みしてください。");
	}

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

function BlockNoteSurface({
	initialContent,
	onChange,
	onReady,
}: {
	initialContent: CmsBlock[];
	onChange: (content: CmsBlock[]) => void;
	onReady: (content: CmsBlock[]) => void;
}) {
	const editor = useCreateBlockNote({
		schema: cmsSchema,
		dictionary: ja,
		initialContent,
	});
	const onReadyRef = useRef(onReady);
	const onChangeRef = useRef(onChange);
	onReadyRef.current = onReady;
	onChangeRef.current = onChange;

	useEffect(() => {
		onReadyRef.current(editor.document);
	}, [editor]);

	return (
		<div className="cms-editor-surface">
			<BlockNoteView
				editor={editor}
				theme="light"
				onChange={() => onChangeRef.current(editor.document)}
			/>
		</div>
	);
}

function StatusIndicator({ state }: { state: SaveState }) {
	const labels: Record<SaveState, string> = {
		new: "未作成",
		loading: "読み込み中",
		saved: "保存済み",
		dirty: "未保存の変更",
		saving: "保存中",
		failed: "保存失敗",
		conflict: "保存競合",
		locked: "編集ロック中",
	};
	return (
		<span className={`cms-status cms-status-${state}`} role="status" aria-live="polite">
			<span className="cms-status-dot" aria-hidden="true" />
			{labels[state]}
		</span>
	);
}

export default function CmsAdmin({
	mode: requestedMode,
	articleId,
	initialType = "guide",
}: CmsAdminProps) {
	const routeArticleId = articleId ||
		(typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("id") ?? "" : "");
	const queryType = typeof window !== "undefined"
		? new URLSearchParams(window.location.search).get("type")
		: null;

	const mode = requestedMode === "dashboard" &&
		(queryType === "guide" || queryType === "news" || queryType === "wiki")
		? "list"
		: requestedMode;

	const routeType = queryType === "news" || queryType === "wiki"
		? queryType
		: initialType;

	const [typeFilter, setTypeFilter] = useState<ArticleType>(routeType);
	const [articles, setArticles] = useState<Article[]>([]);
	const [listLoading, setListLoading] = useState(mode === "list");
	const [listError, setListError] = useState("");
	const [role, setRole] = useState<CmsRole | null>(null);
	const [roleLoading, setRoleLoading] = useState(true);
	const [roleError, setRoleError] = useState("");
	const [taxonomy, setTaxonomy] = useState<CmsTaxonomyOptions>({
		categories: [],
		tags: [],
	});
	const [taxonomyLoading, setTaxonomyLoading] = useState(true);
	const [taxonomyError, setTaxonomyError] = useState("");
	const [tagSearch, setTagSearch] = useState("");
	const [searchInput, setSearchInput] = useState("");
	const [searchQuery, setSearchQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<ArticleStatus | "">("");
	const [sort, setSort] = useState("updated_at:desc");
	const [listPage, setListPage] = useState(1);
	const [pagination, setPagination] = useState<ApiArticleList["pagination"]>({
		page: 1,
		page_size: 20,
		total: 0,
		total_pages: 0,
	});
	const [reloadCount, setReloadCount] = useState(0);
	const [dashboardArticles, setDashboardArticles] = useState<Article[]>([]);
	const [dashboardLoading, setDashboardLoading] = useState(mode === "dashboard");
	const [dashboardError, setDashboardError] = useState("");
	const [githubStates, setGithubStates] = useState<Record<string, PublicationOperationStatus | "none" | "error">>({});

	const [activeArticleId, setActiveArticleId] = useState(routeArticleId);
	const [article, setArticle] = useState<Article | null>(null);
	const [form, setForm] = useState<FormValues>(() => freshForm(routeType));
	const [content, setContent] = useState<CmsBlock[]>(emptyDocument);
	const [version, setVersion] = useState(0);
	const [loaded, setLoaded] = useState(mode === "new");
	const [editorReady, setEditorReady] = useState(false);
	const [editorKey, setEditorKey] = useState(0);
	const [loadingError, setLoadingError] = useState("");
	const [saveError, setSaveError] = useState("");
	const [saveState, setSaveState] = useState<SaveState>(
		mode === "edit" ? "loading" : mode === "new" ? "new" : "saved",
	);
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [publishing, setPublishing] = useState(false);
	const [publication, setPublication] = useState<PublicationOperation | null>(null);
	const [publicationLoading, setPublicationLoading] = useState(false);
	const [publicationLoadError, setPublicationLoadError] = useState("");
	const [publishError, setPublishError] = useState("");
	const [settingsOpen, setSettingsOpen] = useState(true);
	const [sidebarOpen, setSidebarOpen] = useState(false);

	// 編集ロック状態
	const [lockReady, setLockReady] = useState(false);
	const [lockRetryCount, setLockRetryCount] = useState(0);
	const lockTokenRef = useRef<string | null>(null);
	const lockAcquisitionsRef = useRef(new Map<string, {
		promise: Promise<string>;
		claimed: boolean;
		orphanReleaseStarted: boolean;
	}>());
	const lockEffectRef = useRef<{ id: string; token: string | null } | null>(null);

	const formRef = useRef(form);
	const contentRef = useRef(content);
	const baselineRef = useRef("");
	const saveStateRef = useRef(saveState);
	const savingRef = useRef(false);
	const publishingRef = useRef(false);
	const publishKeyRef = useRef<{
		articleId: string;
		version: number;
		key: string;
	} | null>(null);
	const readyRef = useRef(false);
	const activeIdRef = useRef(activeArticleId);

	const createMode = mode === "new" && !activeArticleId;
	const availableTypes = role === "admin"
		? articleTypes
		: role === "editor"
			? articleTypes.filter((item) => item.value === "wiki")
			: [];

	const isSearching = searchInput.trim() !== searchQuery;

	const changeSaveState = (next: SaveState) => {
		saveStateRef.current = next;
		setSaveState(next);
	};

	const refreshDirtyState = () => {
		const hasChanges = getStableDraftSaveState(
			baselineRef.current,
			snapshot(formRef.current, contentRef.current),
		) === "dirty";

		setDirty(hasChanges);

		if (
			saveStateRef.current !== "conflict" &&
			saveStateRef.current !== "locked" &&
			saveStateRef.current !== "saving" &&
			saveStateRef.current !== "loading" &&
			!(saveStateRef.current === "new" && !hasChanges)
		) {
			changeSaveState(hasChanges ? "dirty" : "saved");
		}

		return hasChanges;
	};

	const fetchArticle = async (id: string): Promise<ArticleDetail> => {
		const data = await requestApi<ArticleDetail>(
			`/api/cms/articles/${encodeURIComponent(id)}`,
		);

		if (
			!isRecord(data.article) ||
			!isRecord(data.draft) ||
			!Array.isArray(data.draft.content_json)
		) {
			throw new Error("記事詳細の応答形式が不正です。");
		}

		const loadedDocument = getInitialDocument(data.draft.content_json);

		return {
			article: data.article as Article,
			draft: {
				...data.draft,
				content_json: loadedDocument,
			} as Draft,
		};
	};

	const loadTaxonomy = async (signal: AbortSignal) => {
		setTaxonomyLoading(true);
		setTaxonomyError("");

		try {
			const result = await requestApi<CmsTaxonomyOptions>(
				"/api/cms/taxonomy",
				{ signal },
			);

			if (
				!Array.isArray(result.categories) ||
				!Array.isArray(result.tags)
			) {
				throw new Error("カテゴリー・タグ一覧の応答形式が不正です。");
			}

			setTaxonomy(result);
		} catch (error) {
			if (signal.aborted) return;
			setTaxonomyError(getErrorMessage(error));
		} finally {
			if (!signal.aborted) setTaxonomyLoading(false);
		}
	};

	// 編集ロック解除
	const releaseArticleLock = async (
		id: string,
		token: string,
	) => {
		try {
			await requestApi<{ locked: boolean }>(
				`/api/cms/articles/${encodeURIComponent(id)}/lock`,
				{
					method: "DELETE",
					body: JSON.stringify({ lock_token: token }),
				},
			);
		} catch (error) {
			console.warn("編集ロックの解除に失敗しました。", error);
		}
	};

	// 編集ロックの取得・延長・解除
	useEffect(() => {
		if (
			(mode !== "edit" && mode !== "new") ||
			!activeArticleId ||
			!loaded ||
			roleLoading ||
			(role !== "admin" && role !== "editor")
		) {
			return;
		}

		const id = activeArticleId;
		const effectState = { id, token: null as string | null };
		let cancelled = false;
		let heartbeatTimer: number | null = null;
		let heartbeatInFlight = false;
		lockEffectRef.current = effectState;

		setLockReady(false);
		lockTokenRef.current = null;

		let acquisition = lockAcquisitionsRef.current.get(id);
		if (!acquisition) {
			const promise = requestLockApi<ArticleLockResponse>(
				id,
				"acquire",
				{ method: "POST" },
			).then((result) => {
				if (
					typeof result.lock_token !== "string" ||
					!/^[a-f0-9]{64}$/i.test(result.lock_token)
				) {
					throw new Error("編集ロックの取得応答が不正です。");
				}

				return result.lock_token;
			});
			acquisition = {
				promise,
				claimed: false,
				orphanReleaseStarted: false,
			};
			lockAcquisitionsRef.current.set(id, acquisition);

			const pendingAcquisition = acquisition;
			const clearAcquisition = () => {
				if (lockAcquisitionsRef.current.get(id) === pendingAcquisition) {
					lockAcquisitionsRef.current.delete(id);
				}
			};
			void promise.then(clearAcquisition, clearAcquisition);
		}

		const isCurrentEffect = () =>
			!cancelled && lockEffectRef.current === effectState;

		const acquireLock = async () => {
			try {
				const token = await acquisition.promise;

				if (!isCurrentEffect()) {
					if (
						!acquisition.claimed &&
						lockEffectRef.current?.id !== id &&
						!acquisition.orphanReleaseStarted
					) {
						acquisition.orphanReleaseStarted = true;
						await releaseArticleLock(id, token);
					}
					return;
				}

				acquisition.claimed = true;
				effectState.token = token;
				lockTokenRef.current = token;
				setLockReady(true);
				const hasChanges = getStableDraftSaveState(
					baselineRef.current,
					snapshot(formRef.current, contentRef.current),
				) === "dirty";
				setDirty(hasChanges);
				changeSaveState(hasChanges ? "dirty" : "saved");

				const heartbeat = async () => {
					if (
						!isCurrentEffect() ||
						heartbeatInFlight ||
						lockTokenRef.current !== token
					) {
						return;
					}

					heartbeatInFlight = true;

					try {
						await requestLockApi<ArticleLockResponse>(
							id,
							"extend",
							{
								method: "PUT",
								body: JSON.stringify({
									lock_token: token,
								}),
							},
						);
					} catch (error) {
						if (
							!isCurrentEffect() ||
							lockTokenRef.current !== token
						) {
							return;
						}

						lockTokenRef.current = null;
						setLockReady(false);
						setSaveError(
							`編集ロックを維持できなくなりました。ロックを再取得してください。${getErrorMessage(error)}`,
						);
						changeSaveState("locked");
					} finally {
						heartbeatInFlight = false;
					}
				};

				heartbeatTimer = window.setInterval(() => {
					void heartbeat();
				}, 60 * 1000);
			} catch (error) {
				if (!isCurrentEffect()) return;

				lockTokenRef.current = null;
				setLockReady(false);
				setSaveError(getErrorMessage(error));
				changeSaveState("locked");
			}
		};

		void acquireLock();

		return () => {
			cancelled = true;

			if (heartbeatTimer !== null) {
				window.clearInterval(heartbeatTimer);
			}

			if (lockEffectRef.current === effectState) {
				lockEffectRef.current = null;
			}

			if (effectState.token) {
				if (lockTokenRef.current === effectState.token) {
					lockTokenRef.current = null;
				}
				void releaseArticleLock(id, effectState.token);
			}
		};
	}, [
		mode,
		activeArticleId,
		loaded,
		role,
		roleLoading,
		lockRetryCount,
	]);
		useEffect(() => {
		const controller = new AbortController();

		fetchCmsRole(controller.signal).then((currentRole) => {
			setRole(currentRole);

			if (currentRole === "editor") {
				setTypeFilter("wiki");

				if (mode === "new") {
					const wikiForm = freshForm("wiki");
					formRef.current = wikiForm;
					setForm(wikiForm);
				}
			}
		}).catch((error: unknown) => {
			if (controller.signal.aborted) return;
			setRoleError(getErrorMessage(error));
		}).finally(() => {
			if (!controller.signal.aborted) setRoleLoading(false);
		});

		return () => controller.abort();
	}, [mode]);

	useEffect(() => {
		if (mode !== "dashboard" || roleLoading || (role !== "admin" && role !== "editor")) return;
		const controller = new AbortController();
		setDashboardLoading(true);
		setDashboardError("");
		const types: ArticleType[] = role === "admin" ? ["guide", "news", "wiki"] : ["wiki"];
		void Promise.all(types.map(async (type) => {
			const params = new URLSearchParams({
				type,
				page: "1",
				page_size: "5",
				sort: "updated_at:desc",
			});
			return requestApi<ApiArticleList>(`/api/cms/articles?${params}`, { signal: controller.signal });
		})).then(async (results) => {
			if (controller.signal.aborted) return;
			const recent = results
				.flatMap((result) => result.articles)
				.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
			setDashboardArticles(recent.slice(0, 8));

			const states: Record<string, PublicationOperationStatus | "none" | "error"> = {};
			await Promise.all(recent.slice(0, 8).map(async (article) => {
				try {
					const result = await requestApi<{ operation: PublicationOperation | null }>(
						`/api/cms/articles/${encodeURIComponent(article.id)}/snapshot`,
						{ signal: controller.signal },
					);
					states[article.id] = result.operation ? result.operation.status : "none";
				} catch {
					if (!controller.signal.aborted) states[article.id] = "error";
				}
			}));
			if (!controller.signal.aborted) setGithubStates(states);
		}).catch((error: unknown) => {
			if (!controller.signal.aborted) setDashboardError(getErrorMessage(error));
		}).finally(() => {
			if (!controller.signal.aborted) setDashboardLoading(false);
		});

		return () => controller.abort();
	}, [mode, role, roleLoading]);

	useEffect(() => {
		if (
			(mode !== "new" && mode !== "edit") ||
			roleLoading ||
			(role !== "admin" && role !== "editor")
		) {
			return;
		}

		const controller = new AbortController();
		void loadTaxonomy(controller.signal);

		return () => controller.abort();
	}, [mode, role, roleLoading]);

	useEffect(() => {
		if (mode === "dashboard") {
			document.title = "CMSホーム | yuruport CMS";
		} else if (mode === "list") {
			const listType = role === "editor" ? "wiki" : typeFilter;
			const typeLabel = articleTypes.find((item) => item.value === listType)?.label ?? "記事";
			document.title = `${typeLabel}記事一覧 | yuruport CMS`;
		}
	}, [mode, role, typeFilter]);

	useEffect(() => {
		const timeout = window.setTimeout(() => {
			setSearchQuery(searchInput.trim());
			setListPage(1);
		}, 300);

		return () => window.clearTimeout(timeout);
	}, [searchInput]);

	useEffect(() => {
		if (
			mode !== "list" ||
			roleLoading ||
			(role !== "admin" && role !== "editor")
		) {
			return;
		}

		const controller = new AbortController();

		setListLoading(true);
		setListError("");

		const [sortField, sortOrder] = sort.split(":");

		const params = new URLSearchParams({
			type: role === "editor" ? "wiki" : typeFilter,
			page: String(listPage),
			page_size: "20",
			sort: sortField,
			order: sortOrder,
		});

		if (statusFilter) params.set("status", statusFilter);
		if (searchQuery) params.set("q", searchQuery);

		requestApi<ApiArticleList>(
			`/api/cms/articles?${params.toString()}`,
			{ signal: controller.signal },
		).then((data) => {
			setArticles(data.articles);
			setPagination(data.pagination);
			setListLoading(false);
		}).catch((error: unknown) => {
			if (controller.signal.aborted) return;

			setListError(getErrorMessage(error));
			setListLoading(false);
		});

		return () => controller.abort();
	}, [
		mode,
		role,
		roleLoading,
		typeFilter,
		statusFilter,
		searchQuery,
		sort,
		listPage,
		reloadCount,
	]);

	useEffect(() => {
		if (
			mode !== "edit" ||
			!routeArticleId ||
			roleLoading ||
			role === "user" ||
			roleError
		) {
			return;
		}

		let cancelled = false;

		setLoaded(false);
		setEditorReady(false);
		readyRef.current = false;
		setLoadingError("");
		changeSaveState("loading");

		fetchArticle(routeArticleId).then((data) => {
			if (cancelled) return;

			const loadedForm: FormValues = {
				type: data.article.type,
				slug: data.article.slug,
				title: data.draft.title,
				description: data.draft.description,
				categoryId: data.draft.category_id ?? "",
				tags: data.draft.tags,
				thumbnailUrl: data.draft.thumbnail_url ?? "",
				thumbnailAlt: data.draft.thumbnail_alt ?? "",
				seoTitle: data.draft.seo_title ?? "",
				seoDescription: data.draft.seo_description ?? "",
				seoOgImage: data.draft.seo_og_image ?? "",
				serverId: data.article.server_id ?? "",
				articleDate: data.draft.article_date ?? "",
				wikiPath: data.article.wiki_path ?? data.article.slug,
				sortOrder: String(data.article.sort_order ?? 0),
			};

			setArticle(data.article);
			setTypeFilter(data.article.type);

			formRef.current = loadedForm;
			contentRef.current = data.draft.content_json;

			setForm(loadedForm);
			setContent(data.draft.content_json);
			setVersion(data.draft.version);
			setLoaded(true);
			setDirty(false);
			setSaveError("");

			changeSaveState("saved");
		}).catch((error: unknown) => {
			if (cancelled) return;

			setLoadingError(getErrorMessage(error));
			setLoaded(false);
			changeSaveState("failed");
		});

		return () => {
			cancelled = true;
		};
	}, [mode, routeArticleId, roleLoading, role, roleError]);

	useEffect(() => {
		if (
			mode !== "edit" ||
			!activeArticleId ||
			!loaded ||
			roleLoading ||
			(role !== "admin" && role !== "editor")
		) {
			return;
		}

		const controller = new AbortController();
		setPublicationLoading(true);
		setPublicationLoadError("");
		requestApi<{ operation: PublicationOperation | null }>(
			`/api/cms/articles/${encodeURIComponent(activeArticleId)}/snapshot`,
			{ signal: controller.signal },
		).then(({ operation }) => {
			if (operation !== null && !isPublicationOperation(operation)) {
				throw new Error("公開状態の応答形式が不正です。");
			}
			setPublication(operation);
		}).catch((error: unknown) => {
			if (controller.signal.aborted) return;
			setPublicationLoadError(getErrorMessage(error));
		}).finally(() => {
			if (!controller.signal.aborted) setPublicationLoading(false);
		});

		return () => controller.abort();
	}, [mode, activeArticleId, loaded, role, roleLoading]);

	useEffect(() => {
		if (
			!activeArticleId ||
			!publication ||
			isTerminalPublicationStatus(publication.status)
		) {
			return;
		}

		const operationId = publication.id;
		const controller = new AbortController();
		let cancelled = false;
		let timer: number | null = null;
		const poll = async () => {
			let nextDelay = 5000;
			let keepPolling = true;
			try {
				const result = await requestApi<{ operation: PublicationOperation | null }>(
					`/api/cms/articles/${encodeURIComponent(activeArticleId)}/snapshot?operation_id=${encodeURIComponent(operationId)}`,
					{ signal: controller.signal },
				);
				if (!result.operation || !isPublicationOperation(result.operation)) {
					throw new Error("公開状態を取得できませんでした。");
				}
				if (cancelled) return;

				const currentPublishKey = publishKeyRef.current;
				if (
					(result.operation.status === "failed" || result.operation.status === "canceled") &&
					currentPublishKey?.articleId === activeArticleId &&
					currentPublishKey.version === result.operation.expected_version
				) {
					publishKeyRef.current = null;
				}
				setPublication(result.operation);
				setPublicationLoadError("");
				keepPolling = !isTerminalPublicationStatus(result.operation.status);
				if (
					result.operation.status === "awaiting_review" ||
					result.operation.status === "needs_attention" ||
					result.operation.status === "deploying"
				) {
					nextDelay = 15000;
				} else {
					nextDelay = 2000;
				}
			} catch (error) {
				if (cancelled || controller.signal.aborted) return;
				setPublicationLoadError(getErrorMessage(error));
			}

			if (!cancelled && keepPolling) {
				timer = window.setTimeout(() => void poll(), nextDelay);
			}
		};

		timer = window.setTimeout(() => void poll(), 2000);
		return () => {
			cancelled = true;
			controller.abort();
			if (timer !== null) window.clearTimeout(timer);
		};
	}, [activeArticleId, publication?.id, publication?.status]);

	useEffect(() => {
		if (!dirty) return;

		const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};

		window.addEventListener("beforeunload", warnBeforeLeaving);

		return () => {
			window.removeEventListener("beforeunload", warnBeforeLeaving);
		};
	}, [dirty]);

	const updateForm = (
		key: Exclude<keyof FormValues, "tags">,
		value: string,
	) => {
		const next = {
			...formRef.current,
			[key]: value,
		};

		if (key === "type" && value !== formRef.current.type) {
			next.categoryId = "";
		}

		formRef.current = next;
		setForm(next);

		if (key === "type") {
			setTypeFilter(value as ArticleType);
		}

		if (readyRef.current) {
			refreshDirtyState();
		}
	};

	const updateTags = (tags: string[]) => {
		const next = {
			...formRef.current,
			tags,
		};

		formRef.current = next;
		setForm(next);

		if (readyRef.current) {
			refreshDirtyState();
		}
	};

	const handleEditorChange = (nextContent: CmsBlock[]) => {
		contentRef.current = nextContent;
		setContent(nextContent);

		if (readyRef.current) {
			refreshDirtyState();
		}
	};

	const handleEditorReady = (document: CmsBlock[]) => {
		contentRef.current = document;
		setContent(document);

		baselineRef.current = snapshot(formRef.current, document);

		readyRef.current = true;
		setEditorReady(true);
		setDirty(false);

		if (saveStateRef.current === "loading") {
			changeSaveState("saved");
		}
	};

	const saveArticle = async (): Promise<{ articleId: string; version: number } | null> => {
		if (
			savingRef.current ||
			!editorReady ||
			saveStateRef.current === "conflict"
		) {
			return null;
		}

		const currentId = activeIdRef.current;
		const currentForm = formRef.current;
		const currentContent = contentRef.current;

		// 既存記事の保存には有効な編集ロックが必要
		if (currentId && (!lockReady || !lockTokenRef.current)) {
			setSaveError("編集ロックを取得できていません。ロックを取得してから保存してください。");
			changeSaveState("locked");
			return null;
		}

		if (
			!currentId &&
			!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(currentForm.slug)
		) {
			setSaveError("スラッグは半角英小文字・数字・ハイフンで入力してください。");
			changeSaveState("failed");
			return null;
		}

		if (currentForm.slug.length > 120) {
			setSaveError("スラッグは120文字以内で入力してください。");
			changeSaveState("failed");
			return null;
		}

		const tags = currentForm.tags;

		if (tags.length > 10) {
			setSaveError("タグは1記事につき10個まで選択できます。");
			changeSaveState("failed");
			return null;
		}

		if (tags.some((tag) => tag.length > 100)) {
			setSaveError("タグIDまたは既存タグ値が不正です。");
			changeSaveState("failed");
			return null;
		}

		const tagValue = tags;

		const body = currentId
			? {
				version,
				lock_token: lockTokenRef.current,
				content_json: currentContent,
				title: currentForm.title,
				description: currentForm.description,
				category_id: currentForm.categoryId || null,
				tags: tagValue,
				thumbnail_url: currentForm.thumbnailUrl.trim() || null,
				thumbnail_alt: currentForm.thumbnailAlt,
				seo_title: currentForm.seoTitle.trim() || null,
				seo_description: currentForm.seoDescription.trim() || null,
				seo_og_image: currentForm.seoOgImage.trim() || null,
				article_date: currentForm.articleDate || null,
			}
			: {
				type: currentForm.type,
				slug: currentForm.slug.trim(),
				content_json: currentContent,
				title: currentForm.title,
				description: currentForm.description,
				category_id: currentForm.categoryId || null,
				tags: tagValue,
				thumbnail_url: currentForm.thumbnailUrl.trim() || null,
				thumbnail_alt: currentForm.thumbnailAlt,
				seo_title: currentForm.seoTitle.trim() || null,
				seo_description: currentForm.seoDescription.trim() || null,
				seo_og_image: currentForm.seoOgImage.trim() || null,
				server_id: currentForm.serverId || null,
				article_date: currentForm.articleDate || null,
				wiki_path: currentForm.wikiPath || null,
				parent_path: currentForm.wikiPath.includes("/") ? currentForm.wikiPath.slice(0, currentForm.wikiPath.lastIndexOf("/")) : null,
				sort_order: Number(currentForm.sortOrder || 0),
			};

		const requestSnapshot = snapshot({
			...currentForm,
			slug: currentForm.slug.trim(),
			tags,
			thumbnailUrl: currentForm.thumbnailUrl.trim(),
			seoTitle: currentForm.seoTitle.trim(),
			seoDescription: currentForm.seoDescription.trim(),
		}, currentContent);

		savingRef.current = true;
		setSaving(true);
		setSaveError("");
		changeSaveState("saving");

		try {
			let savedArticleId = currentId;
			let savedVersion = version;
			if (currentId) {
				const result = await requestApi<{ version: number }>(
					`/api/cms/articles/${encodeURIComponent(currentId)}`,
					{
						method: "PUT",
						body: JSON.stringify(body),
					},
				);

				if (!Number.isSafeInteger(result.version)) {
					throw new Error("保存応答のversionが不正です。");
				}

				savedVersion = result.version;
				setVersion(result.version);
				baselineRef.current = requestSnapshot;

				changeSaveState(
					refreshDirtyState() ? "dirty" : "saved",
				);

				setSaveError("");
			} else {
				const result = await requestApi<{
					article: Article;
					draft: { version: number };
				}>(
					"/api/cms/articles",
					{
						method: "POST",
						body: JSON.stringify(body),
					},
				);

				if (
					!result.article?.id ||
					!Number.isSafeInteger(result.draft?.version)
				) {
					throw new Error("作成応答に記事IDまたはversionがありません。");
				}

				const createdId = result.article.id;
				savedArticleId = createdId;
				savedVersion = result.draft.version;

				activeIdRef.current = createdId;
				setActiveArticleId(createdId);
				setArticle(result.article);
				setVersion(result.draft.version);

				formRef.current = {
					...formRef.current,
					slug: currentForm.slug.trim(),
				};

				setForm(formRef.current);
				baselineRef.current = requestSnapshot;

				window.history.replaceState(
					{},
					"",
					`/cms/edit/?id=${encodeURIComponent(createdId)}`,
				);

				changeSaveState(
					refreshDirtyState() ? "dirty" : "saved",
				);

				setSaveError("");
			}
			return { articleId: savedArticleId, version: savedVersion };
		} catch (error) {
			const message = getErrorMessage(error);

			setSaveError(message);

			if (error instanceof ApiError && currentId) {
				const nextState = getCmsSaveErrorState(error.status, error.code);
				if (nextState === "locked") {
					lockTokenRef.current = null;
					setLockReady(false);
				}
				changeSaveState(nextState);
			} else {
				changeSaveState("failed");
			}
			return null;
		} finally {
			savingRef.current = false;
			setSaving(false);
		}
	};

	const publishArticle = async () => {
		if (publishingRef.current || savingRef.current || !editorReady) return;

		publishingRef.current = true;
		setPublishing(true);
		setPublishError("");

		try {
			let articleId = activeIdRef.current;
			let expectedVersion = version;
			const needsSave =
				!articleId ||
				baselineRef.current === "" ||
				snapshot(formRef.current, contentRef.current) !== baselineRef.current;

			if (needsSave) {
				const saved = await saveArticle();
				if (!saved) {
					throw new Error("公開前の保存に失敗しました。上の保存エラーを確認してください。");
				}
				articleId = saved.articleId;
				expectedVersion = saved.version;
			}

			if (!articleId) {
				throw new Error("記事IDがありません。記事を保存してから再試行してください。");
			}

			const lockDeadline = Date.now() + 10000;
			let lockToken = lockTokenRef.current;
			while (!lockToken && Date.now() < lockDeadline) {
				if (activeIdRef.current !== articleId) {
					throw new Error("編集中の記事が切り替わりました。ページを再読み込みしてください。");
				}
				await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
				lockToken = lockTokenRef.current;
			}
			if (!lockToken) {
				throw new Error("有効な編集ロックを取得できません。ロックを再取得してから再試行してください。");
			}

			let idempotency = publishKeyRef.current;
			if (
				!idempotency ||
				idempotency.articleId !== articleId ||
				idempotency.version !== expectedVersion
			) {
				idempotency = {
					articleId,
					version: expectedVersion,
					key: crypto.randomUUID(),
				};
				publishKeyRef.current = idempotency;
			}

			const result = await requestApi<{ operation: PublicationOperation }>(
				`/api/cms/articles/${encodeURIComponent(articleId)}/snapshot`,
				{
					method: "POST",
					headers: { "Idempotency-Key": idempotency.key },
					body: JSON.stringify({
						expected_version: expectedVersion,
						lock_token: lockToken,
					}),
				},
			);
			if (!isPublicationOperation(result.operation)) {
				throw new Error("公開要求の応答形式が不正です。");
			}
			if (
				(result.operation.status === "failed" || result.operation.status === "canceled") &&
				publishKeyRef.current?.key === idempotency.key
			) {
				publishKeyRef.current = null;
			}
			setPublication(result.operation);
			setPublicationLoadError("");
		} catch (error) {
			const message = getErrorMessage(error);
			setPublishError(
				error instanceof TypeError
					? `${message} 公開要求が登録済みの可能性があるため、再試行時は同じ記事・versionで送信します。`
					: message,
			);
		} finally {
			publishingRef.current = false;
			setPublishing(false);
		}
	};

	const refreshPublicationStatus = async () => {
		const articleId = activeIdRef.current;
		if (!articleId || publicationLoading) return;

		setPublicationLoading(true);
		setPublicationLoadError("");
		try {
			const operationId = publication?.id;
			const query = operationId
				? `?operation_id=${encodeURIComponent(operationId)}`
				: "";
			const result = await requestApi<{ operation: PublicationOperation | null }>(
				`/api/cms/articles/${encodeURIComponent(articleId)}/snapshot${query}`,
			);
			if (result.operation !== null && !isPublicationOperation(result.operation)) {
				throw new Error("公開状態の応答形式が不正です。");
			}
			setPublication(result.operation);
		} catch (error) {
			setPublicationLoadError(getErrorMessage(error));
		} finally {
			setPublicationLoading(false);
		}
	};

	const downloadCurrentDraft = () => {
		const payload = {
			article_id: activeIdRef.current || null,
			version,
			metadata: formRef.current,
			content_json: contentRef.current,
		};

		const url = URL.createObjectURL(
			new Blob(
				[JSON.stringify(payload, null, 2)],
				{ type: "application/json" },
			),
		);

		const link = document.createElement("a");
		link.href = url;
		link.download = `yuruport-cms-draft-${formRef.current.slug || "unsaved"}.json`;
		link.click();

		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	};

	const reloadLatest = async () => {
		if (
			!activeIdRef.current ||
			!window.confirm(
				"現在の編集内容を置き換えて、サーバーの最新記事を読み込みます。先に編集内容をダウンロードしましたか？",
			)
		) {
			return;
		}

		try {
			const latest = await fetchArticle(activeIdRef.current);

			const latestForm: FormValues = {
				type: latest.article.type,
				slug: latest.article.slug,
				title: latest.draft.title,
				description: latest.draft.description,
				categoryId: latest.draft.category_id ?? "",
				tags: latest.draft.tags,
				thumbnailUrl: latest.draft.thumbnail_url ?? "",
				thumbnailAlt: latest.draft.thumbnail_alt ?? "",
				seoTitle: latest.draft.seo_title ?? "",
				seoDescription: latest.draft.seo_description ?? "",
				seoOgImage: latest.draft.seo_og_image ?? "",
				serverId: latest.article.server_id ?? "",
				articleDate: latest.draft.article_date ?? "",
				wikiPath: latest.article.wiki_path ?? latest.article.slug,
				sortOrder: String(latest.article.sort_order ?? 0),
			};

			readyRef.current = false;
			setEditorReady(false);

			formRef.current = latestForm;
			contentRef.current = latest.draft.content_json;

			setForm(latestForm);
			setContent(latest.draft.content_json);
			setArticle(latest.article);
			setVersion(latest.draft.version);
			setEditorKey((key) => key + 1);

			setSaveError("");
			setDirty(false);
			changeSaveState("loading");
		} catch (error) {
			setSaveError(
				`最新記事を読み込めませんでした。現在の入力は保持されています。${getErrorMessage(error)}`,
			);
		}
	};

	// ロックを再取得する
	const retryArticleLock = () => {
		if (!activeIdRef.current) return;

		setSaveError("");
		lockTokenRef.current = null;
		setLockReady(false);
		changeSaveState("loading");
		setLockRetryCount((count) => count + 1);
	};

	const currentType = article?.type ?? form.type;

	const editorTypeInfo =
		articleTypes.find((item) => item.value === currentType) ??
		articleTypes[0];

	const currentCategories = taxonomy.categories
		.filter((category) =>
			category.type === currentType && !category.deletedAt,
		)
		.sort((left, right) =>
			left.sortOrder - right.sortOrder ||
			left.name.localeCompare(right.name, "ja"),
		);

	const rootCategories = currentCategories.filter(
		(category) => category.parentId === null,
	);

	const categoryOptions = rootCategories.flatMap((parent) => [
		{ id: parent.id, label: parent.name },
		...currentCategories
			.filter((category) => category.parentId === parent.id)
			.map((category) => ({
				id: category.id,
				label: `　└ ${category.name}`,
			})),
	]);

	const selectedCategory = taxonomy.categories.find(
		(category) => category.id === form.categoryId,
	);

	const selectedTagNames = form.tags.map((id) => ({
		id,
		name: taxonomy.tags.find((tag) => tag.id === id)?.name ?? id,
		deleted: taxonomy.tags.find((tag) => tag.id === id)?.deletedAt !== undefined,
		registered: taxonomy.tags.some((tag) => tag.id === id),
	}));

	const visibleTags = taxonomy.tags
		.filter((tag) =>
			!tag.deletedAt &&
			(
				!tagSearch.trim() ||
				`${tag.name} ${tag.slug}`
					.toLocaleLowerCase("ja-JP")
					.includes(tagSearch.trim().toLocaleLowerCase("ja-JP"))
			),
		)
		.sort((left, right) => left.name.localeCompare(right.name, "ja"));

	const hasUnsavedChanges =
		!activeIdRef.current ||
		baselineRef.current === "" ||
		snapshot(formRef.current, contentRef.current) !== baselineRef.current;
	const publicationInProgress = publication !== null &&
		!isTerminalPublicationStatus(publication.status);
	const publicationAlreadySucceeded = publication?.status === "succeeded" &&
		publication.expected_version === version &&
		!hasUnsavedChanges;
	const canSave = canSaveCmsDraft({
		editorReady,
		saving,
		publishing,
		publicationInProgress,
		taxonomyLoading,
		taxonomyError: Boolean(taxonomyError),
		saveState,
		hasArticle: Boolean(activeArticleId),
		lockReady,
	});
	const canPublish = canPublishCmsDraft(
		canSave,
		publicationLoading,
		publicationAlreadySucceeded,
	);
	const publishButtonLabel = publishing
		? "公開要求中…"
		: currentType === "wiki"
			? hasUnsavedChanges ? "保存してPR作成" : "Pull Requestを作成"
			: hasUnsavedChanges ? "保存して公開" : "公開";
	const githubStateLabel = (articleId: string) => {
		const state = githubStates[articleId];
		if (!state) return "確認中";
		if (state === "none") return "反映履歴なし";
		if (state === "error") return "取得失敗";
		const type = dashboardArticles.find((article) => article.id === articleId)?.type ?? "wiki";
		return publicationStatusLabel(state as PublicationOperationStatus, type);
	};

	if (mode === "dashboard") {
		return (
			<div className="cms-root">
				<aside className={`cms-sidebar${sidebarOpen ? " is-open" : ""}`}>
					<a className="cms-brand" href="/cms/" aria-label="yuruport CMS">
						<span className="cms-brand-mark">y</span>
						<span><strong>yuruport</strong><small>CONTENT STUDIO</small></span>
					</a>
					<a className="cms-nav-link cms-dashboard-link is-active" href="/cms/" aria-current="page">
						<span className="cms-dashboard-icon" aria-hidden="true">⌂</span>
						<span>CMSホーム</span>
					</a>
					<p className="cms-nav-label">コンテンツ</p>
					<nav className="cms-nav" aria-label="記事種別">
						{availableTypes.map((item) => (
							<a className="cms-nav-link" href={`/cms/?type=${item.value}`} key={item.value}>
								<span className={`cms-nav-icon cms-nav-icon-${item.value}`} aria-hidden="true" />
								<span>{item.label}</span>
							</a>
						))}
					</nav>
					{role === "admin" && (
						<>
							<p className="cms-nav-label">管理</p>
							<a className="cms-nav-link" href="/cms/taxonomy/"><span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span>カテゴリー・タグ</span></a>
							<a className="cms-nav-link" href="/cms/servers/"><span aria-hidden="true">▦</span><span>サーバー管理</span></a>
							<a className="cms-nav-link" href="/cms/users/"><span aria-hidden="true">♙</span><span>ユーザー管理</span></a>
							<a className="cms-nav-link" href="/cms/audit/"><span aria-hidden="true">◷</span><span>統合監査ログ</span></a>
						</>
					)}
					<a className="cms-nav-link" href="/cms/me/"><span aria-hidden="true">◉</span><span>マイページ</span></a>
					<div className="cms-sidebar-footer">
						<span className="cms-sidebar-footer-mark" aria-hidden="true">●</span>
						<a className="cms-account-link" href="/cms/me/">
							<span><strong>アカウント</strong><small>ユーザー情報を確認</small></span>
							<span aria-hidden="true">↗</span>
						</a>
					</div>
				</aside>
				<div className="cms-main">
					<header className="cms-topbar">
						<button className="cms-mobile-menu" type="button" aria-label="ナビゲーションを開閉" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((open) => !open)}>☰</button>
						<div className="cms-breadcrumb"><span>CMS</span><span aria-hidden="true">/</span><strong>ホーム</strong></div>
						<a className="cms-topbar-link" href="/cms/me/">アカウント</a>
					</header>
					<main className="cms-list-page cms-dashboard-page">
						{roleLoading ? (
							<div className="cms-empty-state" role="status">CMSの利用権限を確認しています…</div>
						) : roleError ? (
							<div className="cms-alert cms-alert-error" role="alert">
								<strong>ログイン状態を確認できませんでした</strong><span>{roleError}</span>
								<button className="cms-secondary-button" type="button" onClick={() => window.location.reload()}>再読み込み</button>
							</div>
						) : !role || role === "user" ? (
							<div className="cms-access-state">
								<p className="cms-eyebrow">YURUPORT CONTENT STUDIO</p>
								<h1>記事管理を利用できません</h1>
								<p>CMS記事管理には管理者またはWiki編集者の権限が必要です。</p>
								<a className="cms-secondary-button" href="/cms/me/">アカウントを確認</a>
							</div>
						) : (
							<>
								<div className="cms-page-heading">
									<div>
										<p className="cms-eyebrow">YURUPORT CONTENT STUDIO</p>
										<h1>記事を管理</h1>
										<p>{role === "editor" ? "Wiki記事を検索し、編集画面へ移動できます。" : "Guide・News・Wikiの記事を検索し、編集画面へ移動できます。"}</p>
									</div>
								</div>
								<div className="cms-dashboard-grid">
									{availableTypes.map((item) => (
										<section className="cms-dashboard-card" key={item.value}>
											<div className="cms-dashboard-card-heading">
												<span className={`cms-nav-icon cms-nav-icon-${item.value}`} aria-hidden="true" />
												<span className="cms-eyebrow">{item.label}</span>
											</div>
											<h2>{item.short}記事</h2>
											<p>{item.description}</p>
											<div className="cms-dashboard-card-actions">
												<a className="cms-secondary-button" href={`/cms/?type=${item.value}`}>記事一覧</a>
												<a className="cms-primary-button" href={`/cms/new/?type=${item.value}`}>新しい記事</a>
											</div>
										</section>
									))}
									{role === "admin" && <a className="cms-dashboard-card cms-taxonomy-dashboard-card" href="/cms/taxonomy/">
										<div className="cms-dashboard-card-heading"><span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span className="cms-eyebrow">TAXONOMY</span></div>
										<h2>カテゴリー・タグ</h2>
										<p>記事で再利用するカテゴリーとタグを管理します。</p>
										<span className="cms-secondary-button">設定を開く</span>
									</a>}
								</div>
								<section className="cms-dashboard-updates" aria-labelledby="cms-recent-updates">
									<div className="cms-dashboard-updates-heading">
										<div>
											<p className="cms-eyebrow">RECENT UPDATES</p>
											<h2 id="cms-recent-updates">最近の更新情報</h2>
										</div>
										{role === "editor" && <a className="cms-primary-button" href="/cms/new/?type=wiki">Wikiを新規作成</a>}
									</div>
									{dashboardLoading ? (
										<div className="cms-empty-state" role="status"><span className="cms-spinner" aria-hidden="true" />更新情報を読み込んでいます…</div>
									) : dashboardError ? (
										<div className="cms-alert cms-alert-error" role="alert">更新情報を取得できませんでした：{dashboardError}</div>
									) : dashboardArticles.length === 0 ? (
										<div className="cms-empty-state"><strong>更新情報はありません</strong></div>
									) : (
										<div className="cms-dashboard-update-list">
											{dashboardArticles.map((article) => (
												<a className="cms-dashboard-update" href={`/cms/edit/?id=${encodeURIComponent(article.id)}`} key={article.id}>
													<span className={`cms-kind-label cms-kind-label-${article.type}`}>
														{article.type === "guide" ? "Guide" : article.type === "news" ? "News" : "Wiki"}
													</span>
													<strong>{article.title?.trim() || "無題の記事"}</strong>
													<span className={`cms-article-status cms-article-status-${article.status}`}>
														公開：{article.status === "draft" ? "下書き" : article.status === "published" ? "公開済み" : "ゴミ箱"}
													</span>
													<span className="cms-dashboard-github">GitHub：{githubStateLabel(article.id)}</span>
													<small>{formatListDate(article.updated_at ?? null)}</small>
												</a>
											))}
										</div>
									)}
								</section>
							</>
						)}
					</main>
				</div>
			</div>
		);
	}

	if (mode === "list") {
		const activeType = role === "editor" ? "wiki" : typeFilter;
		const activeTypeInfo = articleTypes.find((item) => item.value === activeType) ?? articleTypes[0];
		const hasAccess = role === "admin" || role === "editor";
		const startIndex = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.page_size + 1;
		const endIndex = Math.min(pagination.page * pagination.page_size, pagination.total);
		const statusLabel = (status: ArticleStatus) => (
			status === "draft" ? "下書き" : status === "published" ? "公開済み" : "ゴミ箱"
		);
		return (
			<div className="cms-root">
				<aside className={`cms-sidebar${sidebarOpen ? " is-open" : ""}`}>
					<a className="cms-brand" href="/cms/" aria-label="yuruport CMS">
						<span className="cms-brand-mark">y</span>
						<span><strong>yuruport</strong><small>CONTENT STUDIO</small></span>
					</a>
					<a className="cms-nav-link cms-dashboard-link" href="/cms/">
						<span className="cms-dashboard-icon" aria-hidden="true">⌂</span>
						<span>管理ダッシュボード</span>
					</a>
					<a className="cms-nav-link" href="/cms/">
						<span className="cms-dashboard-icon" aria-hidden="true">⌂</span>
						<span>CMSホーム</span>
					</a>
					<p className="cms-nav-label">コンテンツ</p>
					<nav className="cms-nav" aria-label="記事種別">
						{availableTypes.map((item) => (
							<a
								key={item.value}
								className={`cms-nav-link${activeType === item.value ? " is-active" : ""}`}
								href={`/cms/?type=${item.value}`}
								aria-current={activeType === item.value ? "page" : undefined}
							>
								<span className={`cms-nav-icon cms-nav-icon-${item.value}`} aria-hidden="true" />
								<span>{item.label}</span>
							</a>
						))}
					</nav>
					{role === "admin" && (
						<>
							<p className="cms-nav-label">管理</p>
							<a className="cms-nav-link" href="/cms/taxonomy/"><span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span>カテゴリー・タグ</span></a>
							<a className="cms-nav-link" href="/cms/servers/"><span aria-hidden="true">▦</span><span>サーバー管理</span></a>
							<a className="cms-nav-link" href="/cms/users/"><span aria-hidden="true">♙</span><span>ユーザー管理</span></a>
							<a className="cms-nav-link" href="/cms/audit/"><span aria-hidden="true">◷</span><span>統合監査ログ</span></a>
						</>
					)}
					<a className="cms-nav-link" href="/cms/me/"><span aria-hidden="true">◉</span><span>マイページ</span></a>
					<div className="cms-sidebar-footer">
						<span className="cms-sidebar-footer-mark" aria-hidden="true">●</span>
						<a className="cms-account-link" href="/cms/me/">
							<span><strong>アカウント</strong><small>ユーザー情報を確認</small></span>
							<span aria-hidden="true">↗</span>
						</a>
					</div>
				</aside>

				<div className="cms-main">
					<header className="cms-topbar">
						<button
							className="cms-mobile-menu"
							type="button"
							aria-label="ナビゲーションを開閉"
							aria-expanded={sidebarOpen}
							onClick={() => setSidebarOpen((open) => !open)}
						>☰</button>
						<div className="cms-breadcrumb"><a href="/cms/">CMS</a><span aria-hidden="true">/</span><strong>{activeTypeInfo.label}記事</strong></div>
						<a className="cms-topbar-link" href="/cms/me/">アカウント</a>
					</header>
					<main className="cms-list-page">
						{roleLoading ? (
							<div className="cms-empty-state" role="status">CMSの利用権限を確認しています…</div>
						) : roleError ? (
							<div className="cms-alert cms-alert-error" role="alert">
								<strong>ログイン状態を確認できませんでした</strong><span>{roleError}</span>
								<button className="cms-secondary-button" type="button" onClick={() => window.location.reload()}>再読み込み</button>
							</div>
						) : !hasAccess ? (
							<div className="cms-access-state">
								<h1>記事管理を利用できません</h1>
								<p>CMS記事管理には管理者またはWiki編集者の権限が必要です。</p>
								<a className="cms-secondary-button" href="/cms/me/">アカウントを確認</a>
							</div>
						) : (
							<>
								<div className="cms-page-heading">
									<div>
										<p className="cms-eyebrow">CONTENT LIBRARY</p>
										<h1>{activeTypeInfo.label}記事</h1>
										<p>{activeTypeInfo.description}を管理します。</p>
									</div>
									<a className="cms-primary-button" href={`/cms/new/?type=${activeType}`}>
										<span aria-hidden="true">＋</span> 新しい記事
									</a>
								</div>
								<div className="cms-filter-row" aria-label="記事種別の切り替え">
									{availableTypes.map((item) => (
										<a key={item.value} className={`cms-filter-button${activeType === item.value ? " is-active" : ""}`} href={`/cms/?type=${item.value}`} aria-current={activeType === item.value ? "page" : undefined}>
											{item.label}
										</a>
									))}
								</div>
								<div className="cms-list-controls">
									<label className="cms-search-field">
										<span className="cms-visually-hidden">記事を検索</span>
										<span aria-hidden="true">⌕</span>
										<input type="search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="タイトル・slug・概要を検索" maxLength={200} />
										{isSearching && <span className="cms-searching" role="status">検索中…</span>}
									</label>
									<label className="cms-control-select">
										<span>ステータス</span>
										<select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as ArticleStatus | ""); setListPage(1); }}>
											<option value="">すべて</option>
											<option value="draft">下書き</option>
											<option value="published">公開済み</option>
											<option value="trash">ゴミ箱</option>
										</select>
									</label>
									<label className="cms-control-select cms-sort-control">
										<span>並び替え</span>
										<select value={sort} onChange={(event) => { setSort(event.target.value); setListPage(1); }}>
											<option value="updated_at:desc">更新日時（新しい順）</option>
											<option value="updated_at:asc">更新日時（古い順）</option>
											<option value="created_at:desc">作成日時（新しい順）</option>
											<option value="created_at:asc">作成日時（古い順）</option>
											<option value="title:asc">タイトル（昇順）</option>
											<option value="title:desc">タイトル（降順）</option>
										</select>
									</label>
									<button className="cms-secondary-button cms-reload-button" type="button" onClick={() => setReloadCount((count) => count + 1)} disabled={listLoading}>
										{listLoading ? "読み込み中…" : "再読み込み"}
									</button>
								</div>
								{listError && (
									<div className="cms-alert cms-alert-error" role="alert">
										<strong>記事一覧を読み込めませんでした</strong><span>{listError}</span>
										<button className="cms-secondary-button" type="button" onClick={() => setReloadCount((count) => count + 1)}>再試行</button>
									</div>
								)}
								<section className="cms-article-list" aria-label={`${activeTypeInfo.label}記事一覧`} aria-busy={listLoading}>
									{listLoading ? (
										<div className="cms-empty-state" role="status"><span className="cms-spinner" aria-hidden="true" />記事を読み込んでいます…</div>
									) : !listError && articles.length === 0 ? (
										<div className="cms-empty-state">
											<span className="cms-empty-icon" aria-hidden="true">▤</span>
											<strong>{searchQuery || statusFilter ? "条件に一致する記事はありません" : "記事はまだありません"}</strong>
											<span>{searchQuery || statusFilter ? "検索条件やステータスを変更して再度お試しください。" : "新しい記事を作成して、編集を始めましょう。"}</span>
											{(searchQuery || statusFilter) && <button className="cms-inline-button" type="button" onClick={() => { setSearchInput(""); setSearchQuery(""); setStatusFilter(""); setListPage(1); }}>検索条件をクリア</button>}
										</div>
									) : !listError && (
										<>
											<div className="cms-table-wrap">
												<table className="cms-article-table">
													<thead><tr><th scope="col">記事</th><th scope="col">状態</th><th scope="col">作成者</th><th scope="col">作成日時</th><th scope="col">更新日時</th><th scope="col">公開日時</th></tr></thead>
													<tbody>
														{articles.map((item) => (
															<tr key={item.id}>
																<td className="cms-table-article">
																	<span className={`cms-kind-label cms-kind-label-${item.type}`}>{articleTypes.find((type) => type.value === item.type)?.label}</span>
																	{item.status === "trash" ? <strong>{item.title?.trim() || "無題の記事"}</strong> : <a href={`/cms/edit/?id=${encodeURIComponent(item.id)}`}>{item.title?.trim() || "無題の記事"}</a>}
																	<small>{item.slug}</small>
																</td>
																<td><span className={`cms-article-status cms-article-status-${item.status}`}>{statusLabel(item.status)}</span></td>
																<td className="cms-author-id" title={item.author_id}>{item.author_id}</td>
																<td>{formatListDate(item.created_at)}</td>
																<td>{formatListDate(item.updated_at ?? null)}</td>
																<td>{formatListDate(item.published_at)}</td>
															</tr>
														))}
													</tbody>
												</table>
											</div>
											<div className="cms-article-cards">
												{articles.map((item) => (
													<article className="cms-article-card" key={item.id}>
														<div className="cms-card-heading">
															<span className={`cms-kind-label cms-kind-label-${item.type}`}>{articleTypes.find((type) => type.value === item.type)?.label}</span>
															<span className={`cms-article-status cms-article-status-${item.status}`}>{statusLabel(item.status)}</span>
														</div>
														{item.status === "trash" ? <strong className="cms-card-title">{item.title?.trim() || "無題の記事"}</strong> : <a className="cms-card-title" href={`/cms/edit/?id=${encodeURIComponent(item.id)}`}>{item.title?.trim() || "無題の記事"}</a>}
														<small className="cms-card-slug">{item.slug}</small>
														<dl>
															<div><dt>作成者</dt><dd title={item.author_id}>{item.author_id}</dd></div>
															<div><dt>作成</dt><dd>{formatListDate(item.created_at)}</dd></div>
															<div><dt>更新</dt><dd>{formatListDate(item.updated_at ?? null)}</dd></div>
															<div><dt>公開</dt><dd>{formatListDate(item.published_at)}</dd></div>
														</dl>
													</article>
												))}
											</div>
										</>
									)}
								</section>
								<div className="cms-pagination">
									<p>{startIndex}–{endIndex}件 / 全{pagination.total}件 <span>・ {pagination.page} / {pagination.total_pages || 0}ページ</span></p>
									<div>
										<button className="cms-secondary-button" type="button" onClick={() => setListPage((page) => Math.max(1, page - 1))} disabled={listLoading || pagination.page <= 1}>前へ</button>
										<button className="cms-secondary-button" type="button" onClick={() => setListPage((page) => Math.min(pagination.total_pages, page + 1))} disabled={listLoading || pagination.page >= pagination.total_pages}>次へ</button>
									</div>
								</div>
							</>
						)}
					</main>
				</div>
			</div>
		);
	}

	if (roleLoading) {
		return (
			<div className="cms-root cms-loading-root">
				<div className="cms-loading-card"><span className="cms-spinner" aria-hidden="true" /><p role="status">CMSの利用権限を確認しています…</p></div>
			</div>
		);
	}

	if (roleError || !role || role === "user") {
		return (
			<div className="cms-root cms-loading-root">
				<div className="cms-loading-card cms-access-state">
					{roleError ? <><h1>ログイン状態を確認できませんでした</h1><p role="alert">{roleError}</p><button className="cms-secondary-button" type="button" onClick={() => window.location.reload()}>再読み込み</button></> : <><h1>記事管理を利用できません</h1><p>CMS記事管理には管理者またはWiki編集者の権限が必要です。</p><a className="cms-secondary-button" href="/cms/me/">アカウントを確認</a></>}
				</div>
			</div>
		);
	}

	if (!loaded) {
		return (
			<div className="cms-root cms-loading-root">
				<div className="cms-loading-card">
					{loadingError ? (
						<>
							<div className="cms-error-symbol" aria-hidden="true">!</div>
							<h1>記事を読み込めませんでした</h1>
							<p role="alert">{loadingError}</p>
							<a className="cms-secondary-button" href="/cms/">記事一覧へ戻る</a>
						</>
					) : (
						<>
							<div className="cms-spinner" aria-hidden="true" />
							<p role="status">記事を読み込んでいます…</p>
						</>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="cms-root cms-editor-root">
			<aside className={`cms-sidebar${sidebarOpen ? " is-open" : ""}`}>
				<a className="cms-brand" href="/cms/" aria-label="yuruport CMS">
					<span className="cms-brand-mark">y</span>
					<span><strong>yuruport</strong><small>CONTENT STUDIO</small></span>
				</a>
				<a className="cms-nav-link cms-dashboard-link" href="/cms/">
					<span className="cms-dashboard-icon" aria-hidden="true">⌂</span>
					<span>管理ダッシュボード</span>
				</a>
				<p className="cms-nav-label">コンテンツ</p>
				<nav className="cms-nav" aria-label="記事種別">
					{availableTypes.map((item) => (
						<a
							key={item.value}
							className={`cms-nav-link${currentType === item.value ? " is-active" : ""}`}
							href={`/cms/?type=${item.value}`}
							aria-current={currentType === item.value ? "page" : undefined}
						>
							<span className={`cms-nav-icon cms-nav-icon-${item.value}`} aria-hidden="true" />
							<span>{item.label}</span>
						</a>
					))}
				</nav>
				{role === "admin" && (
					<>
						<a className="cms-nav-link" href="/cms/taxonomy/"><span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span>カテゴリー・タグ</span></a>
						<a className="cms-nav-link" href="/cms/servers/"><span aria-hidden="true">▦</span><span>サーバー管理</span></a>
						<a className="cms-nav-link" href="/cms/users/"><span aria-hidden="true">♙</span><span>ユーザー管理</span></a>
						<a className="cms-nav-link" href="/cms/audit/"><span aria-hidden="true">◷</span><span>統合監査ログ</span></a>
					</>
				)}
				<a className="cms-nav-link" href="/cms/me/"><span aria-hidden="true">◉</span><span>マイページ</span></a>
				<div className="cms-sidebar-footer">
					<span className="cms-sidebar-footer-mark" aria-hidden="true">●</span>
					<a className="cms-account-link" href="/cms/me/">
						<span><strong>アカウント</strong><small>ユーザー情報を確認</small></span>
						<span aria-hidden="true">↗</span>
					</a>
				</div>
			</aside>

			<div className="cms-main">
				<header className="cms-topbar">
					<button
						className="cms-mobile-menu"
						type="button"
						aria-label="ナビゲーションを開閉"
						aria-expanded={sidebarOpen}
						onClick={() => setSidebarOpen((open) => !open)}
					>☰</button>
					<div className="cms-breadcrumb">
						<a href={`/cms/?type=${currentType}`}>{editorTypeInfo.label}</a>
						<span aria-hidden="true">/</span>
						<strong>{createMode ? "新規記事" : "編集"}</strong>
					</div>
					<div className="cms-topbar-actions">
						<StatusIndicator state={saveState} />
						<button
							className="cms-primary-button cms-save-button"
							type="button"
							onClick={saveArticle}
							disabled={!canSave}
						>
							{saving ? <><span className="cms-button-spinner" aria-hidden="true" />保存中</> : createMode ? "記事を作成" : "保存"}
						</button>
						<button
							className="cms-secondary-button"
							type="button"
							onClick={publishArticle}
							disabled={!canPublish}
						>
							{publishButtonLabel}
						</button>
					</div>
				</header>

				<main className="cms-editor-page">
					{publishError && (
						<div className="cms-alert cms-alert-error" role="alert">
							<strong>公開要求に失敗しました</strong>
							<span>{publishError}</span>
						</div>
					)}
					{publicationLoadError && (
						<div className="cms-alert cms-alert-warning" role="alert">
							<strong>公開状態を更新できません</strong>
							<span>{publicationLoadError}</span>
							<button
								type="button"
								className="cms-inline-button"
								onClick={() => void refreshPublicationStatus()}
								disabled={publicationLoading}
							>
								{publicationLoading ? "確認中…" : "状態を再確認"}
							</button>
						</div>
					)}
					{publication && (
						<div
							className={`cms-alert ${publication.status === "failed" || publication.status === "needs_attention" ? "cms-alert-warning" : ""}`}
							role="status"
							aria-live="polite"
						>
							<strong>
								{publicationStatusLabel(publication.status, currentType)}
								{publication.expected_revision_number
									? `（revision ${publication.expected_revision_number}）`
									: ""}
							</strong>
							{currentType === "wiki" && publication.status === "awaiting_review" && (
								<span>Pull Requestは作成済みです。mainへのマージ後にサイト公開が完了します。</span>
							)}
							{currentType === "wiki" && publication.status === "succeeded" && (
								<span>Pull Requestのマージとmain上の公開データを確認しました。</span>
							)}
							{publication.status === "succeeded" && <span>GitHub反映は完了しました。サイトのビルド・デプロイ完了はCloudflare Pages側で確認してください。</span>}
							{publication.pull_request_url && (
								<a href={publication.pull_request_url} target="_blank" rel="noreferrer">
									Pull Request #{publication.pull_request_number ?? ""}
								</a>
							)}
							{publication.last_error && <span>{publication.last_error}</span>}
							<span>最終更新：{formatUpdatedAt(publication.updated_at)}</span>
						</div>
					)}
					{taxonomyError && (
						<div className="cms-alert cms-alert-error" role="alert">
							<strong>カテゴリー・タグを読み込めませんでした</strong><span>{taxonomyError}</span>
							<button type="button" className="cms-inline-button" onClick={() => {
								const controller = new AbortController();
								void loadTaxonomy(controller.signal);
							}}>再試行</button>
						</div>
					)}
					{!taxonomyError && taxonomyLoading && <div className="cms-empty-state" role="status">カテゴリー・タグを読み込んでいます…</div>}
					{saveError && (
						<div className={`cms-alert ${saveState === "conflict" || saveState === "locked" ? "cms-alert-warning" : "cms-alert-error"}`} role="alert">
							<strong>{saveState === "conflict"
								? saveError.includes("他のユーザーによって更新") ? "バージョン競合" : "保存競合"
								: saveState === "locked" ? "編集ロックによる保存拒否" : "保存できませんでした"}</strong>
							<span>{saveError}</span>
							{(saveState === "conflict" || saveState === "locked") && (
								<div className="cms-alert-actions">
									{saveState === "locked" && (
										<button type="button" className="cms-secondary-button" onClick={retryArticleLock}>編集ロックを再取得</button>
									)}
									<button type="button" className="cms-inline-button" onClick={downloadCurrentDraft}>現在の編集をJSONで保存</button>
									<button type="button" className="cms-inline-button" onClick={reloadLatest}>最新記事を読み込む</button>
								</div>
							)}
						</div>
					)}

					<div className="cms-editor-toolbar">
						<div>
							<p className="cms-eyebrow">{createMode ? "CREATE ARTICLE" : "EDIT ARTICLE"} <span className="cms-kind-pill">{editorTypeInfo.label}</span></p>
							<h1>{createMode ? "新しい記事を作成" : form.title.trim() || article?.title?.trim() || "無題の記事"}</h1>
						</div>
						{!createMode && <span className="cms-version-label">version <strong>{version}</strong></span>}
					</div>

					<div className={`cms-edit-grid${settingsOpen ? "" : " cms-settings-closed"}`}>
						<section className="cms-writing-column" aria-label="記事本文">
							{createMode && (
								<div className="cms-field cms-type-field">
									<label htmlFor="cms-type">記事種別</label>
									<select id="cms-type" value={form.type} onChange={(event) => updateForm("type", event.target.value)}>
										{availableTypes.map((item) => <option value={item.value} key={item.value}>{item.label} — {item.description}</option>)}
									</select>
								</div>
							)}
							<div className="cms-field cms-slug-field">
								<label htmlFor="cms-slug">スラッグ <span className="cms-required">必須</span></label>
								{createMode ? (
									<>
										<div className="cms-slug-input">
											<span>{form.type}/</span>
											<input
												id="cms-slug"
												value={form.slug}
												onChange={(event) => updateForm("slug", event.target.value)}
												maxLength={120}
												autoComplete="off"
												spellCheck={false}
												placeholder="getting-started"
												required
											/>
										</div>
										<p className="cms-field-help">半角英小文字・数字・ハイフンのみ。作成後は変更できません。</p>
									</>
								) : (
									<div className="cms-slug-readonly">{article?.slug}</div>
								)}
							</div>
							<div className="cms-field cms-title-field">
								<label htmlFor="cms-title">記事タイトル</label>
								<input
									id="cms-title"
									className="cms-title-input"
									value={form.title}
									onChange={(event) => updateForm("title", event.target.value)}
									maxLength={300}
									placeholder="記事のタイトルを入力"
								/>
							</div>
							<div className="cms-field cms-description-field">
								<label htmlFor="cms-description">概要</label>
								<textarea
									id="cms-description"
									value={form.description}
									onChange={(event) => updateForm("description", event.target.value)}
									maxLength={5000}
									rows={2}
									placeholder="記事の内容を短く紹介します"
								/>
							</div>
							{form.type === "guide" && <div className="cms-field"><label htmlFor="cms-server-id">対象サーバーID <span className="cms-required">必須</span></label><input id="cms-server-id" inputMode="numeric" value={form.serverId} onChange={(event) => updateForm("serverId", event.target.value)} placeholder="サーバー管理に表示されるID" /></div>}
							{form.type === "guide" && <a className="cms-inline-button" href="/cms/servers/">サーバー管理でIDを確認</a>}
							{form.type === "news" && <div className="cms-field"><label htmlFor="cms-article-date">記事日付 <span className="cms-required">必須</span></label><input id="cms-article-date" type="date" value={form.articleDate} onChange={(event) => updateForm("articleDate", event.target.value)} /></div>}
							{form.type === "wiki" && <><div className="cms-field"><label htmlFor="cms-wiki-path">Wikiページパス <span className="cms-required">必須</span></label><input id="cms-wiki-path" value={form.wikiPath} onChange={(event) => updateForm("wikiPath", event.target.value)} placeholder="getting-started/setup" /><p className="cms-field-help">親ページを含む階層をスラッシュで区切ります。</p></div><div className="cms-field"><label htmlFor="cms-wiki-order">並び順</label><input id="cms-wiki-order" type="number" min="0" max="1000000" value={form.sortOrder} onChange={(event) => updateForm("sortOrder", event.target.value)} /></div></>}
							<div className="cms-editor-heading">
								<div><h2>本文</h2><p>ブロックを入力。行頭の「/」からブロックを追加できます。</p></div>
								<span>BlockNote</span>
							</div>
							<BlockNoteSurface
								key={editorKey}
								initialContent={content}
								onChange={handleEditorChange}
								onReady={handleEditorReady}
							/>
						</section>

						{settingsOpen && (
							<aside className="cms-settings-panel" aria-label="記事の設定">
								<div className="cms-settings-heading">
									<div><p className="cms-eyebrow">ARTICLE SETTINGS</p><h2>設定</h2></div>
									<button type="button" className="cms-icon-button cms-settings-collapse" onClick={() => setSettingsOpen(false)} aria-label="設定パネルを閉じる">×</button>
								</div>
								<div className="cms-field">
									<label htmlFor="cms-category">カテゴリー</label>
									<select
										id="cms-category"
										value={form.categoryId}
										disabled={taxonomyLoading || Boolean(taxonomyError)}
										onChange={(event) => updateForm("categoryId", event.target.value)}
									>
										<option value="">未設定</option>
										{categoryOptions.map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}
										{form.categoryId && !categoryOptions.some((option) => option.id === form.categoryId) && (
											<option value={form.categoryId}>
												{selectedCategory ? `削除済みカテゴリー: ${selectedCategory.name}` : `未登録カテゴリー: ${form.categoryId}`}
											</option>
										)}
									</select>
									<p className="cms-field-help">記事種別に対応するカテゴリーを1つ選択できます。</p>
								</div>
								<div className="cms-field">
									<div className="cms-tag-picker-heading"><label htmlFor="cms-tag-search">タグ <span>{form.tags.length}/10</span></label></div>
									{selectedTagNames.length > 0 && (
										<ul className="cms-selected-tags" aria-label="選択済みタグ">
											{selectedTagNames.map((tag) => (
												<li key={`${tag.id}-${tag.name}`}>
													<span>{tag.name}{tag.deleted && "（削除済み）"}{!tag.registered && "（既存の未登録タグ）"}</span>
													<button type="button" onClick={() => updateTags(formRef.current.tags.filter((entry) => entry !== tag.id))} aria-label={`${tag.name}を解除`}>×</button>
												</li>
											))}
										</ul>
									)}
									<input
										id="cms-tag-search"
										type="search"
										value={tagSearch}
										onChange={(event) => setTagSearch(event.target.value)}
										placeholder="既存タグを検索"
										disabled={taxonomyLoading || Boolean(taxonomyError)}
									/>
									<div className="cms-tag-options" aria-label="既存タグ一覧">
										{visibleTags.length === 0 ? <span className="cms-field-help">一致するタグはありません。</span> : visibleTags.slice(0, 30).map((tag) => {
											const selected = form.tags.includes(tag.id);
											return (
												<label className="cms-tag-option" key={tag.id}>
													<input
														type="checkbox"
														checked={selected}
														disabled={taxonomyLoading || Boolean(taxonomyError) || (!selected && form.tags.length >= 10)}
														onChange={(event) => updateTags(event.target.checked
															? [...formRef.current.tags, tag.id]
															: formRef.current.tags.filter((id) => id !== tag.id))}
													/>
													<span>{tag.name}</span>
												</label>
											);
										})}
									</div>
									<p className="cms-field-help">既存タグを再利用してください。最大10個まで選択できます。</p>
									<a className="cms-inline-button" href="/cms/taxonomy/">タグを管理</a>
								</div>
								<div className="cms-field">
									<label htmlFor="cms-thumbnail">サムネイルURL</label>
									<input id="cms-thumbnail" type="text" inputMode="url" value={form.thumbnailUrl} onChange={(event) => updateForm("thumbnailUrl", event.target.value)} placeholder="https://example.com/image.jpg" />
					<input aria-label="サムネイル代替テキスト" value={form.thumbnailAlt} onChange={(event) => updateForm("thumbnailAlt", event.target.value)} maxLength={1000} placeholder="画像の説明（alt）" />
									<p className="cms-field-help">https:// または / から始まるURL。画像アップロードには対応していません。</p>
								</div>
								<div className="cms-settings-divider" />
								<p className="cms-settings-section-label">検索エンジン表示</p>
								<div className="cms-field">
									<label htmlFor="cms-seo-title">SEO title</label>
									<input id="cms-seo-title" value={form.seoTitle} onChange={(event) => updateForm("seoTitle", event.target.value)} maxLength={300} placeholder="未入力時は記事タイトルを使用" />
								</div>
								<div className="cms-field">
									<label htmlFor="cms-seo-description">SEO description</label>
									<textarea id="cms-seo-description" rows={4} value={form.seoDescription} onChange={(event) => updateForm("seoDescription", event.target.value)} maxLength={5000} placeholder="検索結果に表示する説明文" />
								</div>
				<div className="cms-field"><label htmlFor="cms-seo-image">OG image URL</label><input id="cms-seo-image" value={form.seoOgImage} onChange={(event) => updateForm("seoOgImage", event.target.value)} maxLength={2048} placeholder="https://example.com/og.png" /></div>
								{article?.updated_at && (
									<div className="cms-settings-meta"><span>最終更新</span><strong>{formatUpdatedAt(article.updated_at)}</strong></div>
								)}
							</aside>
						)}
					</div>
					{!settingsOpen && (
						<button className="cms-settings-reopen" type="button" onClick={() => setSettingsOpen(true)}>設定パネルを開く</button>
					)}
				</main>
			</div>
		</div>
	);
}
