import { useEffect, useState, type ReactNode } from "react";
import "../../styles/cms-admin.css";
import CmsLayout, { type CmsActivePage, type CmsRole } from "./CmsLayout";

type Server = {
	id: number;
	slug: string;
	name: string;
	description: string | null;
	enabled: number;
	article_count: number;
	created_at: string;
	updated_at: string;
};

type User = {
	id: string;
	display_name: string;
	email: string | null;
	avatar_url: string | null;
	role: CmsRole;
	created_at: string;
	updated_at: string;
	active_sessions?: number;
};

type AuditEntry = {
	id: string;
	source: "legacy" | "cms";
	created_at: string;
	action: string;
	target_type: string;
	target_id: string | null;
	actor_id: string | null;
	actor_name: string;
	details: string | null;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		credentials: "same-origin",
		headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
	});
	const payload = await response.json().catch(() => null) as
		| { success: true; data: T }
		| { success: false; error: { message: string } }
		| null;
	if (!response.ok || !payload || payload.success !== true) {
		const message = payload && payload.success === false ? payload.error.message : "リクエストに失敗しました。";
		throw new Error(message);
	}
	return payload.data;
}

function Access({ role, title, message }: { role: CmsRole | null; title: string; message: string }) {
	return (
		<CmsLayout role={role} active="dashboard" breadcrumb={<><a href="/cms/">CMS</a><span aria-hidden="true">/</span><strong>{title}</strong></>} sidebarOpen={false} onSidebarOpenChange={() => {}}>
			<main className="cms-list-page"><div className="cms-loading-card cms-access-state"><h1>{title}</h1><p>{message}</p><a className="cms-secondary-button" href="/cms/">CMSホームへ戻る</a></div></main>
		</CmsLayout>
	);
}

export default function CmsManagement({ mode }: { mode: "servers" | "users" | "audit" | "me" }) {
	const [role, setRole] = useState<CmsRole | null>(null);
	const [roleLoading, setRoleLoading] = useState(true);
	const [roleError, setRoleError] = useState("");
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [servers, setServers] = useState<Server[]>([]);
	const [users, setUsers] = useState<User[]>([]);
	const [entries, setEntries] = useState<AuditEntry[]>([]);
	const [me, setMe] = useState<{ id: string; display_name: string; email: string; avatar_url: string | null; role: CmsRole } | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [form, setForm] = useState<{ id?: number; slug: string; name: string; description: string; enabled: boolean } | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		fetch("/me", { credentials: "same-origin", signal: controller.signal })
			.then((response) => response.ok ? response.json() : null)
			.then((payload: any) => {
				if (!payload?.loggedIn) throw new Error("ログインが必要です。");
				const value = payload.user.role as CmsRole;
				setRole(value);
				setMe(payload.user);
			})
			.catch((caught) => { if (!controller.signal.aborted) setRoleError(caught instanceof Error ? caught.message : "権限を確認できません。"); })
			.finally(() => { if (!controller.signal.aborted) setRoleLoading(false); });
		return () => controller.abort();
	}, []);

	useEffect(() => {
		if (roleLoading || !role) return;
		if (mode !== "me" && role !== "admin") return;
		const load = async () => {
			setLoading(true);
			setError("");
			try {
				if (mode === "servers") setServers((await api<{ servers: Server[] }>("/api/cms/servers")).servers);
				if (mode === "users") setUsers((await api<{ users: User[] }>("/api/cms/users")).users);
				if (mode === "audit") setEntries((await api<{ entries: AuditEntry[] }>("/api/cms/audit")).entries);
			} catch (caught) {
				setError(caught instanceof Error ? caught.message : "読み込みに失敗しました。");
		} finally {
				setLoading(false);
			}
		};
		void load();
	}, [mode, role, roleLoading]);

	const active = mode as CmsActivePage;
	const title = mode === "servers" ? "サーバー管理" : mode === "users" ? "ユーザー管理" : mode === "audit" ? "統合監査ログ" : "マイページ";
	const breadcrumb = <><a href="/cms/">CMS</a><span aria-hidden="true">/</span><strong>{title}</strong></>;

	if (roleLoading) {
		return <CmsLayout role={role} active={active} breadcrumb={breadcrumb} sidebarOpen={sidebarOpen} onSidebarOpenChange={setSidebarOpen}><main className="cms-list-page"><div className="cms-loading-card"><span className="cms-spinner" aria-hidden="true" /><p>利用権限を確認しています…</p></div></main></CmsLayout>;
	}
	if (roleError) return <Access role={role} title={title} message={roleError} />;
	if (mode !== "me" && role !== "admin") return <Access role={role} title={title} message="この画面は管理者のみ利用できます。" />;

	const saveServer = async () => {
		if (!form) return;
		setBusy(true);
		setNotice("");
		try {
			if (form.id) {
				await api<{ server: Server }>(`/api/cms/servers/${form.id}`, {
					method: "PUT",
					body: JSON.stringify({ name: form.name, description: form.description, enabled: form.enabled }),
				});
			} else {
				await api<{ server: Server }>("/api/cms/servers", {
					method: "POST",
					body: JSON.stringify({ slug: form.slug, name: form.name, description: form.description }),
				});
			}
			setForm(null);
			setNotice("サーバーを保存しました。");
			setServers((await api<{ servers: Server[] }>("/api/cms/servers")).servers);
		} catch (caught) {
			setNotice(caught instanceof Error ? caught.message : "保存に失敗しました。");
		} finally {
			setBusy(false);
		}
	};

	const updateUserRole = async (id: string, nextRole: CmsRole) => {
		setBusy(true);
		setNotice("");
		try {
			await api<{ user: User }>("/api/cms/users", { method: "PUT", body: JSON.stringify({ id, role: nextRole }) });
			setNotice("ロールを更新しました。");
			setUsers((await api<{ users: User[] }>("/api/cms/users")).users);
		} catch (caught) {
			setNotice(caught instanceof Error ? caught.message : "更新に失敗しました。");
		} finally {
			setBusy(false);
		}
	};

	const logout = async () => {
		await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
		window.location.assign("/");
	};

	let body: ReactNode;
	if (loading && mode !== "me") {
		body = <div className="cms-empty-state"><span className="cms-spinner" aria-hidden="true" />読み込み中…</div>;
	} else if (error) {
		body = <div className="cms-alert cms-alert-error" role="alert">{error}</div>;
	} else if (mode === "servers") {
		body = (
			<>
				{notice && <div className="cms-alert" role="status">{notice}</div>}
				<div className="cms-dashboard-card-actions" style={{ marginBottom: 16 }}>
					<button className="cms-primary-button" type="button" onClick={() => setForm({ slug: "", name: "", description: "", enabled: true })}>サーバーを追加</button>
				</div>
				{form && <section className="cms-editor-panel"><div className="cms-editor-grid">
					<label>Slug<input value={form.slug} disabled={Boolean(form.id)} onChange={(event) => setForm({ ...form, slug: event.target.value })} /></label>
					<label>名前<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
					<label>説明<textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
					{form.id && <label><input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} /> 有効</label>}
				</div><div className="cms-editor-actions"><button className="cms-secondary-button" type="button" onClick={() => setForm(null)}>キャンセル</button><button className="cms-primary-button" type="button" onClick={() => void saveServer()} disabled={busy}>保存</button></div></section>}
				<div className="cms-table-wrap"><table className="cms-article-table"><thead><tr><th>名前</th><th>SLUG</th><th>状態</th><th>記事数</th><th>操作</th></tr></thead><tbody>{servers.map((server) => (
					<tr key={server.id}><td>{server.name}</td><td>{server.slug}</td><td>{server.enabled ? "有効" : "無効"}</td><td>{server.article_count}</td><td><button className="cms-secondary-button" type="button" onClick={() => setForm({ id: server.id, slug: server.slug, name: server.name, description: server.description ?? "", enabled: Boolean(server.enabled) })}>編集</button></td></tr>
				))}</tbody></table></div>
			</>
		);
	} else if (mode === "users") {
		body = (
			<>
				{notice && <div className="cms-alert" role="status">{notice}</div>}
				<div className="cms-table-wrap"><table className="cms-article-table"><thead><tr><th>ユーザー</th><th>メール</th><th>ロール</th><th>有効セッション</th><th>更新日時</th></tr></thead><tbody>{users.map((item) => (
					<tr key={item.id}><td>{item.display_name}</td><td>{item.email || "—"}</td><td><select value={item.role} disabled={busy || item.id === me?.id} onChange={(event) => void updateUserRole(item.id, event.target.value as CmsRole)}><option value="user">user</option><option value="editor">editor</option><option value="admin">admin</option></select></td><td>{item.active_sessions ?? 0}</td><td>{item.updated_at}</td></tr>
				))}</tbody></table></div>
			</>
		);
	} else if (mode === "audit") {
		body = (
			<div className="cms-table-wrap"><table className="cms-article-table"><thead><tr><th>日時</th><th>種別</th><th>操作者</th><th>操作</th><th>対象</th></tr></thead><tbody>{entries.map((entry) => (
				<tr key={`${entry.source}-${entry.id}`}><td>{entry.created_at}</td><td><span className="cms-badge">{entry.source === "cms" ? "CMS" : "既存"}</span></td><td>{entry.actor_name}</td><td>{entry.action}</td><td>{entry.target_type}{entry.target_id ? ` / ${entry.target_id}` : ""}</td></tr>
			))}</tbody></table></div>
		);
	} else {
		body = (
			me ? (
				<section className="cms-editor-panel">
					<h2>アカウント情報</h2>
					<dl className="cms-detail-grid"><dt>表示名</dt><dd>{me.display_name}</dd><dt>メール</dt><dd>{me.email || "—"}</dd><dt>ロール</dt><dd>{me.role}</dd></dl>
					<div className="cms-editor-actions"><button className="cms-secondary-button" type="button" onClick={() => void logout()}>ログアウト</button></div>
				</section>
			) : <div className="cms-empty-state">ログイン情報を取得できません。</div>
		);
	}

	return (
		<CmsLayout role={role} active={active} breadcrumb={breadcrumb} sidebarOpen={sidebarOpen} onSidebarOpenChange={setSidebarOpen}>
			<main className="cms-list-page">
				<div className="cms-page-heading"><div><p className="cms-eyebrow">YURUPORT CONTENT STUDIO</p><h1>{title}</h1></div></div>
				{body}
			</main>
		</CmsLayout>
	);
}
