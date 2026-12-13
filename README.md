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

Guide、News、Wiki、分類、サーバー、ユーザー、監査ログの管理画面は `/cms/` に集約しています。CMS分類の正本は `src/data/cms-taxonomy.json` で、CMS記事の分類メタデータはCMS専用D1に保存します。従来のDBにある `taxonomy_categories` / `taxonomy_tags` はCMS用分類へ自動移行していないため、データ移行が確認されるまで保持します。`/admin/review/` と `/wiki/manage/` は既存Wiki編集申請ワークフローとして維持しています。

旧Guide・News編集APIと画面は撤去しました。`migrations/0001_create_guide_news_management.sql` と `0002_create_taxonomy_catalog.sql` は履歴として変更せず、`migrations/0004_drop_legacy_article_ledger.sql` は既存DBの `articles` と `article_id_history` が空の場合だけ削除します。CMS_DBの `cms_articles` 等には適用されません。マイグレーションは自動実行されず、本番に適用する前に対象DBの件数・バックアップを確認してください。分類テーブルは旧カタログのデータが残るため、別途移行または不要性の確認が必要です。

### CMS公開スナップショット API

`POST /api/cms/articles/{id}/snapshot` は、公開JSON・GitHub保存先パス・入力versionをCMS_DBの `cms_operations.snapshot_json` に保存します。管理者は全記事種別を扱え、editorはWiki記事のみ扱えます。初回公開日時・revision番号・public pathはサーバー側で決定し、このAPIはGitHubへの書き込みや公開処理を行いません。

リクエストには同一Originの `Origin`、ログインCookie、`Idempotency-Key` ヘッダー（8〜128文字）と、JSON本文の `expected_version` が必要です。有効な編集ロックの `lock_token` は初回snapshot作成時の証明に限り、保存済みsnapshotの再試行では不要かつ比較対象外です。同じキー・記事・actor・versionでの再試行は保存済みスナップショットを返します。キーを異なる記事・actor・versionに再利用すると `409` を返します。初回作成は `201`、再試行は `200` です。

`GET /api/cms/articles/{id}/snapshot` は最新operationの状態を返し、`operation_id` query parameterを指定するとそのoperationを取得します。公開状態の確認に利用し、snapshot本文は返しません。Wikiは `awaiting_review` がPR作成済み・マージ待ち、`succeeded` がPRマージとmain反映の確認完了を示します。

公開パスは `cms_articles.public_path` と、別記事のsnapshot operationに保存された `snapshot_json.public_path` の両方を照合して予約します。同一記事自身の公開パスは再公開時に除外します。`failed` と `canceled` 以外のsnapshot operationは予約を保持します。operationと監査ログのbatchが失敗した場合、予約も残りません。

Guideのサーバー情報は既存 `DB` からsnapshot作成時に取得し、CMS_DBのsnapshotへ固定します。CMS_DBと既存DBをまたぐtransactionはできないため完全な原子的一貫性は保証できません。取得後、CMS_DB保存前に再取得して変更を検出しますが、その最終確認からCMS_DBへの保存までの短い競合窓は残ります。

### CMS公開処理Worker

CMSの公開処理は `workers/cms-publisher/` の専用Cloudflare Workerが1分ごとのCronでCMS_DBをポーリングします。Pages Functionsの`waitUntil`はHTTP応答後の継続実行を保証せず、失敗後の回収もできないため採用していません。キューに保存されたoperationを条件付きUPDATEと5分leaseでclaimし、重複実行を防ぎます。lease切れの`validating` / `github_processing`は再claimでき、Cronが一度実行されなくても未処理operationはDBに残ります。1回のCronで最大10件を処理します。

Workerは保存済み`snapshot_json`のSHA-256をGitHub API呼び出し前に検証し、その中の`public_json`だけを公開します。Guide・Newsはmain上のCMS JSONを更新します。Wikiは`cms/publish/{operation_id}`ブランチにJSONを反映してmain宛のPull Requestを作成し、レビュー中は`awaiting_review`を維持します。WikiのPR状態は5分間隔で確認し、マージ後にmainのJSONがsnapshotと一致した場合だけ公開を確定します。レビュー中にmain側の記事revisionが変化した場合は古いPRを閉じます。

Astroは`src/content/cms/guide/`、`src/content/cms/news/`、`src/content/cms/wiki/`のPublisher JSONを別々のcontent collectionとして読み込みます。公開URLはGuideが`/guide/cms/{server_slug}/{slug}/`、Newsが`/news/cms/{slug}/`、Wikiが`/wiki/cms/{path}/`です。これらのディレクトリにはPublisherが出力した公開JSONのみを置き、CMS_DB内の下書きや未公開snapshotはAstroの入力に含めません。

Workerは処理期限を設け、D1が返す実際のlease期限と応答遅延を考慮してheartbeatを延長します。GitHub書き込み直前にも、非同期処理を挟まず、処理期限・確認済みlease期限・guard状態を再確認します。これによりlease喪失や期限超過を検出したWorkerは送信を開始しません。ただしGitHub API自体はleaseを検証しないため、最終確認後からGitHubが書き込みを受理するまでの外部競合窓は残り、完全な外部排他は保証しません。

CMSの公開確定はD1 batch内でleaseを検証してoperationを一時的に`finalizing`へ進め、記事・revision・audit・operation成功を条件付きで更新します。batch末尾の条件付きconstraint guardは途中の条件不成立をSQLエラーにし、Cloudflare D1 batch全体をロールバックさせます。SQL例外の場合もbatch全体がロールバックされ、失敗時はoperationの予約を保持して`needs_attention`で再照合します。

Guide・Newsのmain更新やWikiのbranch・ファイル・PR操作を開始した後は、HTTP statusだけでは副作用がなかったと判断できないため、失敗・通信例外・タイムアウト時は`needs_attention`にして公開パス予約を維持します。5分後の再試行ではGitHubの現在のファイル・ブランチ・PRを照合し、GitHubの状態や保存済みbaselineを確認できない場合は書き込みへ進まず予約を維持します。`failed`にできるのはGitHub副作用が一度も開始されていないと確認できる場合だけです。失敗した記事は競合を解消してから新しいsnapshot operationを作成してください。

leaseを持たない既存`cms_operations`を停止後に安全に回収できないため、CMS専用DB migration `0006_cms_publisher_leases.sql` でlease列と検索indexを追加しています。既存`DB`や旧公開処理は使用・変更しません。Workerには既存Pages Functionsと同じGitHub認証情報名`GITHUB_TOKEN`をWorker固有のsecretとして設定し、`src/content/cms/`へのContents書き込みとPull Requestの読み書き権限を付与してください。Pages側のsecretは別Workerへ自動共有されません。Worker用設定は`workers/cms-publisher/wrangler.jsonc`です。利用開始時は運用承認のうえCMS migrationを適用し、Worker secretを設定してからCron Workerをデプロイしてください。この作業中にmigration適用・secret設定・デプロイは行っていません。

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