# ゆるぽーと (yuruport)

公開サイト: https://yuruport.com/

Minecraftマルチサーバーの攻略・仕様・最新情報をまとめた非公式ガイドです。ガイド、ニュース、ツール、Wikiを提供します。

## 技術スタック

- Astro 7 と Astro Content Collections
- Starlight によるWiki
- Pagefind によるサイト内検索
- Cloudflare Pages Functions と D1
- TypeScript、Markdown、MDX

## 開発環境

- Node.js 22.12 以上
- npm

```sh
npm install
npm run dev
```

`npm run dev` は起動前に `prepare:pagefind` を実行し、AstroのビルドとPagefind生成を行います。`public/pagefind/` は追跡されている生成ファイルのため、検索インデックスが更新される場合があります。

## コマンド

- `npm run dev`: Pagefindを準備して開発サーバーを起動
- `npm run build:astro`: Astroサイトを `dist/` にビルド
- `npm run build`: Astroをビルドし、`dist/` にPagefindインデックスを生成
- `npm run prepare:pagefind`: ビルドと検索インデックス生成後、インデックスを `public/pagefind/` にコピー
- `npm run preview`: 直近のAstroビルドをローカルでプレビュー
- `npm run astro -- check`: Astro、TypeScript、コンテンツの診断

## 主要ディレクトリ

- `src/pages/`: URLに対応するAstroページ。公開URLを維持してください。
- `src/components/layout/`: 共通ナビゲーション、サイト枠、Wiki編集用ヘッダー
- `src/components/cards/`: 記事・カテゴリーカード
- `src/components/search/`: 検索UI
- `src/components/admin/`: 管理画面で再利用するUI
- `src/content/docs/`: Starlight Wiki。既存の階層とfrontmatterを維持
- `src/content/guide/`, `src/content/news/`, `src/content/tool/`: 各コンテンツコレクション
- `src/layouts/`, `src/lib/`, `src/plugins/`, `src/styles/`: 共通レイアウト、ロジック、Markdownプラグイン、スタイル
- `functions/`: Cloudflare Pages Functions API
- `database/`, `migrations/`: D1スキーマとマイグレーション履歴
- `scripts/`: Pagefind準備とWikiデータの同期・初期化処理
- `public/`: 公開静的ファイル。画像などの既存パスを維持

## コンテンツの追加

ガイドは `src/content/guide/`、ニュースは `src/content/news/`、ツール情報は `src/content/tool/` に追加します。Wikiの記事は `src/content/docs/` 配下の既存分類に追加します。コレクションのスキーマは `src/content.config.ts` に定義されています。ツール画面はコンテンツデータとは別に `src/pages/tool/` で管理します。

ガイド・ニュース本文の画像は `public/images/` に配置し、Markdownでは `![代替テキスト](/images/example.webp)` のようにルート相対URLとスラッシュを使用します。画像を追加・変更した後は、Cloudflare Pagesでサイトを再ビルド・デプロイしてください。

Wikiのサイドバーは `astro.config.mjs` のStarlight `autogenerate` を使い、`src/content/docs/docs/` 配下のフォルダ構成とMarkdown/MDXファイルから生成します。ページfrontmatterの `sidebar.order` を指定すると、その階層内で自動順より優先されます。未指定のページはパス順になります。`index.md` はそのフォルダのページとして扱われます。

ログイン中のWiki管理は `/wiki/manage/` から利用できます。下書きはD1の `wiki_drafts` に共有保存され、GitHub PR申請後もPRがマージされるまでは公開されません。新しいD1はローカルで `npx wrangler d1 migrations apply nugbase-db --local` を実行してから利用してください。マイグレーション `0003_create_wiki_drafts.sql` を本番へ適用する場合は、本番データベースを確認したうえで別途実施してください。

攻略一覧は `date` の降順を初期表示にし、frontmatter の任意項目 `updatedAt` があれば更新日順にも切り替えられます。カテゴリとタグは記事データから一覧の絞り込み候補に反映されます。

## Cloudflare Pages

Astroのビルド出力は `dist/` です。Pages Functions はルートの `functions/` から検出され、D1のバインディングは `wrangler.jsonc` で設定されています。D1の再作成、マイグレーション実行、本番データへの書き込み、バインディングや `remote` 設定の変更は、別途承認なしに行わないでください。Wiki同期・初期化スクリプトも実行前に接続先と生成内容を確認してください。

従来の管理画面 `/admin/taxonomy/` では、攻略・ニュースの記事本文とカテゴリ・タグ割当をGitHub上のMarkdown frontmatterに保存し、定義カタログをD1の `taxonomy_categories` / `taxonomy_tags` で管理します。`migrations/0002_create_taxonomy_catalog.sql` が必要です。カテゴリ削除時は利用中の記事を「未分類」へ移し、タグ削除時はfrontmatterのタグ関連付けだけを外します。名称変更・削除の管理APIは、影響するfrontmatterを1つのGit tree commitで更新します。

yuruport CMSのカテゴリー・タグ管理は `/admin/cms/taxonomy/` から利用し、CMS用定義の正本を `src/data/cms-taxonomy.json` とします。保存時は既存の `GITHUB_TOKEN` を使い、GitHub Contents APIのファイルSHAとブランチrevisionを検証します。CMS記事のカテゴリーID・タグIDはCMS専用D1の下書きメタデータに保存しますが、カテゴリー・タグ定義をD1へ複製しません。初期JSONは空で、従来の `/admin/taxonomy/` のカタログや公開記事frontmatterからの移行・同期は行いません。使用中や親子関係のある項目は削除できず、削除済み定義は既存記事参照を壊さないようJSON内に保持します。CMS向けの追加D1マイグレーションはありません。

Cloudflare Pages Functionsをローカルで確認する場合は、初回にローカルD1へマイグレーションを適用してからビルド・起動します。

```powershell
npx wrangler d1 migrations apply nugbase-db --local
npm run build
npx wrangler pages dev dist
```

ローカルD1は本番D1と別の空データベースです。マイグレーションはテーブルとカテゴリ定義を作成しますが、本番のサーバー・記事・ユーザーはコピーしません。公開記事のfrontmatterを一覧表示するには、ローカルの`.dev.vars`にGitHub連携を設定する必要があります。秘密情報をリポジトリへ登録しないでください。

## Discord記事通知

`main` へのpushで、記事本文の追加・更新を専用Discord BOTから通知します。対象は次のコンテンツコレクションです。

| 領域 | 保存場所 | 公開URL |
| --- | --- | --- |
| 攻略ガイド | `src/content/guide/<id>.md` | `https://yuruport.com/guide/<id>/` |
| Wiki | `src/content/docs/docs/<path>.md` または `.mdx` | `https://yuruport.com/<path>/` |
| ニュース | `src/content/news/<id>.md` | `https://yuruport.com/news/<id>/` |
| ツール | `src/content/tool/<id>.md` | `https://yuruport.com/tool/<id>/` |

記事の削除、各コレクション直下の `index.md`、画像・CSS・設定ファイルなどは通知しません。複数コミットを1回のpushで送った場合、同じ記事は最終状態で1回だけ判定されます。一方、別々のpushやActionsの再実行では重複通知されることがあります。通知済み記事を記録する外部ストレージは使用していません。

通知はpushを契機に実行され、Cloudflare Pagesのデプロイ完了を待ちません。そのため、通知直後は公開URLへの反映前の可能性があります。Pagesのデプロイ方式はリポジトリ内の設定では確認できず、このワークフローは既存のデプロイ設定を変更しません。

### GitHub側の設定

リポジトリの **Settings → Secrets and variables → Actions** に、次のRepository secretsを登録してください。

- `DISCORD_BOT_TOKEN`: 専用BOTアカウントのBot token
- `DISCORD_CHANNEL_ID`: 通知先チャンネルのID（Discordの開発者モードでチャンネルIDをコピー）

BOTを対象サーバーに追加し、通知先チャンネルでメッセージを送信できる権限を付与してください。トークンはソースやActionsログに出力しません。設定漏れがある場合は不足しているSecret名をエラーに表示します。

通知処理のローカルテストは `node --test scripts/notify-discord.test.mjs` で実行できます。Discord secretsやAPIアクセスは不要です。

## Githubへのプッシュコマンド

git add .
git commit -m "軽微な修正"
git push origin main

## Githubの変更をオフラインに取り込む

git pull