import { useEffect, useState, type ReactNode } from "react";

export type CmsRole = "admin" | "editor" | "user";
export type CmsActivePage = "dashboard" | "guide" | "news" | "wiki" | "taxonomy" | "servers" | "users" | "audit" | "me";

interface CmsLayoutProps {
	role: CmsRole | null;
	active: CmsActivePage;
	breadcrumb: ReactNode;
	children: ReactNode;
	actions?: ReactNode;
	sidebarOpen: boolean;
	onSidebarOpenChange: (open: boolean) => void;
}

function roleLabel(role: CmsRole | null) {
	if (role === "admin") return "管理者";
	if (role === "editor") return "Wiki編集者";
	if (role === "user") return "一般ユーザー";
	return "権限確認中";
}

export default function CmsLayout({
	role,
	active,
	breadcrumb,
	children,
	actions,
	sidebarOpen,
	onSidebarOpenChange,
}: CmsLayoutProps) {
	const [displayName, setDisplayName] = useState("");

	useEffect(() => {
		const controller = new AbortController();
		fetch("/me", { credentials: "same-origin", signal: controller.signal })
			.then((response) => response.ok ? response.json() : null)
			.then((payload: unknown) => {
				if (!payload || typeof payload !== "object") return;
				const me = payload as {
					loggedIn?: boolean;
					user?: { display_name?: string; username?: string };
				};
				if (!me.loggedIn || !me.user) return;
				setDisplayName(me.user.display_name?.trim() || me.user.username?.trim() || "");
			})
			.catch(() => {});
		return () => controller.abort();
	}, []);

	const contentItems: { key: CmsActivePage; href: string; label: string; icon: string }[] =
		role === "admin"
			? [
				{ key: "guide", href: "/cms/?type=guide", label: "Guide", icon: "guide" },
				{ key: "news", href: "/cms/?type=news", label: "News", icon: "news" },
				{ key: "wiki", href: "/cms/?type=wiki", label: "Wiki", icon: "wiki" },
			]
			: role === "editor"
				? [{ key: "wiki", href: "/cms/?type=wiki", label: "Wiki", icon: "wiki" }]
				: [];

	return (
		<div className="cms-root">
			<aside className={`cms-sidebar${sidebarOpen ? " is-open" : ""}`}>
				<a className="cms-brand" href="/cms/" aria-label="yuruport CMSホーム">
					<span className="cms-brand-mark">y</span>
					<span><strong>yuruport</strong><small>CONTENT STUDIO</small></span>
				</a>

				<nav className="cms-nav" aria-label="CMSメインナビゲーション">
					<a
						className={`cms-nav-link cms-dashboard-link${active === "dashboard" ? " is-active" : ""}`}
						href="/cms/"
						aria-current={active === "dashboard" ? "page" : undefined}
					>
						<span className="cms-dashboard-icon" aria-hidden="true">⌂</span>
						<span>ダッシュボード</span>
					</a>

					{contentItems.length > 0 && (
						<>
							<p className="cms-nav-label">コンテンツ</p>
							{contentItems.map((item) => (
								<a
									key={item.key}
									className={`cms-nav-link${active === item.key ? " is-active" : ""}`}
									href={item.href}
									aria-current={active === item.key ? "page" : undefined}
								>
									<span className={`cms-nav-icon cms-nav-icon-${item.icon}`} aria-hidden="true" />
									<span>{item.label}</span>
								</a>
							))}
						</>
					)}

					{role === "admin" && (
						<>
							<p className="cms-nav-label">管理</p>
							<a className={`cms-nav-link${active === "taxonomy" ? " is-active" : ""}`} href="/cms/taxonomy/" aria-current={active === "taxonomy" ? "page" : undefined}>
								<span className="cms-taxonomy-nav-icon" aria-hidden="true">◇</span><span>カテゴリー・タグ</span>
							</a>
							<a className={`cms-nav-link${active === "servers" ? " is-active" : ""}`} href="/cms/servers/" aria-current={active === "servers" ? "page" : undefined}>
								<span aria-hidden="true">▦</span><span>サーバー管理</span>
							</a>
							<a className={`cms-nav-link${active === "users" ? " is-active" : ""}`} href="/cms/users/" aria-current={active === "users" ? "page" : undefined}>
								<span aria-hidden="true">♙</span><span>ユーザー管理</span>
							</a>
							<a className={`cms-nav-link${active === "audit" ? " is-active" : ""}`} href="/cms/audit/" aria-current={active === "audit" ? "page" : undefined}>
								<span aria-hidden="true">◷</span><span>統合監査ログ</span>
							</a>
						</>
					)}
					<a className={`cms-nav-link${active === "me" ? " is-active" : ""}`} href="/cms/me/" aria-current={active === "me" ? "page" : undefined}>
						<span aria-hidden="true">◉</span><span>マイページ</span>
					</a>
				</nav>

				<div className="cms-sidebar-footer">
					<span className="cms-sidebar-footer-mark" aria-hidden="true">●</span>
					<a className="cms-account-link" href="/cms/me/">
						<span>
							<strong>{displayName || "アカウント"}</strong>
							<small>{roleLabel(role)}</small>
						</span>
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
						onClick={() => onSidebarOpenChange(!sidebarOpen)}
					>☰</button>
					<div className="cms-breadcrumb">{breadcrumb}</div>
					<div className="cms-topbar-actions">
						{actions}
						<a className="cms-topbar-link" href="/cms/me/">アカウント</a>
					</div>
				</header>
				{children}
			</div>
		</div>
	);
}
