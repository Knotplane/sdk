# Knotplane SDK

`sdk/` は Knotplane の利用側パッケージをまとめる npm workspace です。Control Plane の実装は sibling の `../core/` に置きます。

アプリケーション例外の送信には依存のない
[`@knotplane/observability`](./docs/observability.md) を使います。受信キーは
プロジェクトのイベント送信だけに使え、運用APIやSource Mapには使えません。

## パッケージ

- `@knotplane/core` は設定、Binding、Control Plane API で共有する型
- `@knotplane/config` は `defineProject()` と設定の実行時検証
- `@knotplane/sdk` は Binding の検証、PostgreSQL と Valkey の接続、Control Plane API Client
- `@knotplane/rpc` は宣言済みService RPCのProvider、型付きClient、routing helper
- `@knotplane/drizzle/postgres` は Knotplane の PostgreSQL URL から Drizzle を生成する薄い Adapter
- `@knotplane/drizzle/mysql` と `@knotplane/drizzle/sqlite` は、アプリが所有する `mysql2` / `better-sqlite3` をオンデマンドで使う Adapter
- `@knotplane/cli` は設定の適用、ログ、ロールバック、型付き Binding ファイルの生成

## 開発

```bash
cd sdk
npm ci
npm run build
npm test
```

CLIを実行する前にも `npm run build` を実行します。`knotplane` のbin wrapperはインストール時から存在し、ビルド済みのCLIを起動します。

## 設定

`knotplane init` で `knotplane.config.json` を作成します。リポジトリに保存する設定には秘密値を入れず、環境変数参照を使います。

```json
{
  "name": "sample",
  "environment": "production",
  "resources": {
    "DB": { "type": "postgresql", "name": "db" },
    "CACHE": { "type": "valkey", "name": "cache" }
  },
  "services": {
    "api": {
      "kind": "web",
      "image": "my-api:local",
      "port": 3000,
      "bindings": { "DB": "DB", "CACHE": "CACHE" },
      "variables": { "API_TOKEN": "${env.API_TOKEN}" }
    }
  }
}
```

`image` と `git` はサービスごとに一方を指定します。`web` は `port` を必須とし、`bot` は公開ポートを持ちません。`job` は `command` のargvを必須とし、port、domain、RPC、service link、`preDeploy`は指定できません。Binding の左側はアプリ内の環境変数名、右側はこの設定の Resource 名です。

PostgreSQL、Valkeyに加え、managed `mysql` と `mariadb` をResourceとして指定できます。PostgreSQLだけは作成時にPgBouncerを明示opt-inできます。poolの有無は既存Resourceで変更できません。

```json
"resources": {
  "DB": { "type": "postgresql", "pool": "pgbouncer" },
  "MYSQL": { "type": "mysql" }
},
"services": {
  "nightly": { "kind": "job", "image": "jobs:local", "command": ["node", "nightly.mjs"] }
}
```

デプロイ前に1つだけargv形式のコマンドを実行する場合は、`preDeploy` を使えます。シェル文字列ではないため、`&&` や展開は行われません。

```json
"preDeploy": ["node", "scripts/migrate.mjs"]
```

実行ファイルを含む1〜64個の引数だけを指定できます。各引数は空でなく1024文字までで、改行とNULは使えません。サービスを更新するとき、`preDeploy` を省略すると既存の設定は維持されます。明示的な空配列で解除できます。

```json
"preDeploy": []
```

`DATABASE_URL` や `REDIS_URL` のような名前を使う場合も同じです。設定は接続の形だけを宣言し、実際の接続URLやパスワードはKnotplaneが実行時に注入します。

```json
"resources": { "db": { "type": "postgresql" }, "cache": { "type": "valkey" } },
"services": {
  "api": { "kind": "web", "image": "my-api:local", "port": 3000,
    "bindings": { "DATABASE_URL": "db", "REDIS_URL": "cache" } }
}
```

## CLI

```bash
cd sdk
printf '%s' "$KNOTPLANE_PASSWORD" | npm run knotplane -- login --password-stdin
npm run knotplane -- deploy knotplane.config.json
npm run knotplane -- generate knotplane.config.json --out knotplane.generated.ts
npm run knotplane -- logs api --project sample --environment production --tail 200
npm run knotplane -- rollback api --project sample --environment production
npm run knotplane -- restart api --project sample --environment production
npm run knotplane -- backup db --project sample --environment production
npm run knotplane -- backups --project sample --environment production
npm run knotplane -- restore <backup-id> --environment recovery-2026-12
```

## Local development, links, and portable configuration

`dev` validates a local configuration and writes a local-only manifest. Its
default Control URL is loopback. Passing any remote Control URL requires the
explicit `--remote` acknowledgement and still creates no deployment.

```sh
npm run knotplane -- dev --file knotplane.config.json
npm run knotplane -- dev --run --service api --command-json '["npm","run","dev"]'
npm run knotplane -- link --project sample --environment development
npm run knotplane -- env pull --project sample --environment development
npm run knotplane -- export --project sample --environment development --out knotplane.export.json
npm run knotplane -- drift knotplane.config.json
```

`env pull` exports variable names and opaque scope information only. It never
reads or writes values. `env push` accepts a saved name-only snapshot only to
prove its target, then requires a single value from standard input for an
explicit `--set NAME`, or an explicit `--unset NAME`.

```sh
printf '%s' "$API_TOKEN" | npm run knotplane -- env push .knotplane/environment.json \
  --project sample --environment development --set API_TOKEN --value-stdin
```

The exported IaC JSON contains deployment metadata, resource names, bindings,
and limits. It omits variables, secrets, session cookies, capabilities, and
runtime credentials. `import` validates that such JSON has no service-variable
values, creates an ordinary Change plan, and applies it only with explicit
`--apply`; a protected Environment remains staged. `drift` compares this
desired configuration with the selected Control Environment without applying a
Change.

`dev --run` starts only the explicit JSON argv locally. It passes synthetic
loopback URLs for declared PostgreSQL, Valkey, MySQL, and MariaDB bindings in
`KNOTPLANE_BINDINGS`; it does not read a Control session or deploy anything.

### 共有環境変数

共有変数はプロジェクトの既定値、環境の上書き、サービス個別の値の順に解決されます。値は取得できず、一覧には名前だけが出ます。変更は次回デプロイから使われ、現在稼働中のrevisionやPreviewへは自動で入りません。

```bash
# 名前だけ確認
npm run knotplane -- variables list --project sample
npm run knotplane -- variables list --environment staging

# 値はargvに渡さず標準入力だけで設定
printf '%s' "$API_TOKEN" | npm run knotplane -- variables set API_TOKEN --value-stdin --environment staging
npm run knotplane -- variables unset API_TOKEN --environment staging
```

Previewはプロジェクトや元環境の共有値を継承しません。Preview自身へ明示した値だけが次回デプロイで使われます。

## Team, observability, and scoped operations

Team sessions are server-scoped (`viewer`, `developer`, `admin`, or `owner`).
Team passwords use stdin; invitation tokens are intentionally emitted once by
an owner invite and must be delivered out of band.

```bash
printf '%s' "$PASSWORD" | npm run knotplane -- team login --email dev@example.com --password-stdin
printf '%s' '{"token":"INVITATION_TOKEN","password":"new-password-at-least-12"}' | npm run knotplane -- team redeem --token-stdin
npm run knotplane -- team invite --email dev@example.com --role developer
npm run knotplane -- metrics
npm run knotplane -- audit
```

Invitation tokens and redemption passwords are never accepted as argv values.
`team redeem --token-stdin` receives a single JSON object on stdin containing
`token`, `password`, and optional `displayName`. Removing a member always
requires `--project-id`; add `--environment-id` to remove only that environment
membership.

Owner-only service diagnosis is intentionally explicit: `console` accepts JSON
argv (never a shell string). `tunnel` first obtains a short-lived loopback
grant, sends its token directly to the local Agent, and never prints or saves
it.

```bash
npm run knotplane -- console api --command-json '["node","--version"]'
npm run knotplane -- tunnel api --port 3000
```

## Railway風の運用フロー

管理画面のノード接続と同じ内容を設定ファイルでも宣言できます。`plan` は作成・更新・接続の差分を作り、productionでは `deploy`、`rollback`、`restart` もまずChangeとして保存します。内容を確認してから承認・反映します。developmentの `restart` はChangeを反映し、完了または失敗を確認してから結果を返します。

## Platform API とCLI

P1CからP2DのQueue、Cron、Micro DB、Document DB、Bucket、Static Site、Group、信頼済みWorker、Session、Workflow、Scale、バックアップ方針は、すべてEnvironmentとGroupの組で操作します。CLIでは読みやすい別名と共通コマンドを使えます。

```bash
# Groupを作り、同じGroup内にQueueを作る
npm run knotplane -- group create --environment development --data '{"name":"orders","expiresAt":1893456000000}'
npm run knotplane -- queue create --environment development --group GROUP_ID --data '{"name":"jobs"}'
npm run knotplane -- queue send --environment development --group GROUP_ID --data '{"queueId":"QUEUE_ID","body":{"kind":"sync"}}'

# 共通コマンド。JSONは --file または --stdin でも渡せる
npm run knotplane -- platform databases create --environment development --group GROUP_ID --data '{"name":"tenant-data"}'
npm run knotplane -- platform scale configure --environment production --group GROUP_ID --data '{"serviceId":"SERVICE_ID","replicas":2}'
```

productionなどの保護Environmentで書き込みを行うと、CLIは実行せずapproval IDとhashを表示します。内容を確認してから、表示された同じdomain/actionとEnvironment、Groupにapproval値だけを指定して再実行してください。再実行には`--data`、`--file`、`--stdin`を渡せません。レビュー済みの本文はControl Planeが保持し、CLIの再送値で差し替えられません。

```bash
npm run knotplane -- queue create --environment production --group GROUP_ID \
  --approval-id APPROVAL_ID --approval-hash SPEC_HASH
```

Capabilityはアプリ用の期限付きtokenです。ownerのセッションをアプリへ渡さず、許可済みの`domain.action`だけを呼び出します。SDKでは`ControlClient.capabilityClient(...)`を使います。tokenは発行時の一度だけ返るため、ログ、設定ファイル、ブラウザへ保存しないでください。

## P2J〜P2N: typed Platform resources

`platformResources()` はRoute policy、Event Stream、configuration、AI/Vector、S3、mediaを名前付きで公開します。すべてEnvironmentとGroupに固定され、protected Environmentでは既存どおりapprovalを返します。

```ts
const resources = client.platformResources({ environmentId, groupId });

// consume はoffsetを動かさない。ack/replayだけがsubscriberのoffsetを変更する。
await resources.streams.ack({ streamId, subscriberId, sequence: 42 });
await resources.streams.replay({ streamId, subscriberId, fromSequence: 10 });

// 同じ名前付きAI bindingのmodelを差し替え、同じGroup内のnamespaceを検索する。
await resources.ai.setModel({ bindingId, model: "gpt-4.1-mini" });
const matches = await resources.ai.vectors.query({
  indexId, namespace: "tenant-a", values: [0.2, 0.8], topK: 8,
});
```

Service内ではowner cookieを渡さず、`service:<uuid>` audienceと
`secrets.read` / `flags.evaluate` だけを許可したCapabilityを使います。

```ts
const binding = client.capabilityClient(capability).serviceBindings();
const enabled = await binding.flags.evaluate({ name: "new-checkout", subject: userId });
const apiKey = await binding.secrets.read({ name: "UPSTREAM_API_KEY" });
```

`serviceBindings()` は `service:<uuid>` 以外のaudienceをネットワーク前に拒否します。Control Planeも同じbound service、active state、Groupを再検証します。

CLIでは汎用の `platform` と短縮名のどちらでも操作できます。Secret値だけはargv・JSON file・ログに入れず、標準入力に限定します。AI provider/S3 provider credentialを含みうるconfigure/create/updateも、JSONは`--stdin`でのみ受け付けます。

```bash
printf '%s' "$UPSTREAM_API_KEY" | npm run knotplane -- secrets create \
  --environment development --group GROUP_ID --name UPSTREAM_API_KEY \
  --service-id SERVICE_ID --value-stdin

npm run knotplane -- flags create --environment development --group GROUP_ID \
  --data '{"name":"new-checkout","serviceId":"SERVICE_ID","rolloutPercent":10}'
npm run knotplane -- streams ack --environment development --group GROUP_ID \
  --data '{"streamId":"STREAM_ID","subscriberId":"SUBSCRIBER_ID","sequence":42}'
npm run knotplane -- streams replay --environment development --group GROUP_ID \
  --data '{"streamId":"STREAM_ID","subscriberId":"SUBSCRIBER_ID","fromSequence":10}'
npm run knotplane -- ai setModel --environment development --group GROUP_ID \
  --data '{"bindingId":"BINDING_ID","model":"gpt-4.1-mini"}'
npm run knotplane -- vectors query --environment development --group GROUP_ID \
  --data '{"indexId":"INDEX_ID","namespace":"tenant-a","values":[0.2,0.8],"topK":8}'
```

S3の`presign`は短命のobject URLだけを返します。images/browserは同じGroupのlocal S3 sourceを入力にし、browserのURLはControlのallowlist済みHTTPS originに限られます。media結果は別objectとして書かれ、同じsource versionと条件ではcached resultが返ります。

```ts
const app = control.capabilityClient({ token, audience: "worker", environmentId, groupId });
await app.call("queues", "send", { queueId, body: { kind: "sync" } });
```

### MCP

`knotplane mcp --environment development --group GROUP_ID` はstdioのMCP serverです。既定では環境・サービス・Resourceを秘密情報なしで読む3種類だけを公開します。`--allow-propose` を明示すると、通常のChangeを作る`knotplane_changes_plan`も公開します。Changeの承認・適用はMCP経由ではできません。標準出力はJSON-RPCだけなので、診断出力を混ぜないでください。

```bash
npm run knotplane -- plan knotplane.config.json
npm run knotplane -- deploy knotplane.config.json
npm run knotplane -- changes list
npm run knotplane -- changes approve <change-id>
npm run knotplane -- changes apply <change-id>
```

環境の複製はデータ、ドメイン、Secret値を引き継がず、構成とBindingだけを差分として作ります。

```bash
npm run knotplane -- sync --from staging --to production
# 明示した構成だけを同期します。空の指定は全同期に戻らず失敗します。
npm run knotplane -- sync --from staging --to production --services api,worker --resources db
npm run knotplane -- preview --from staging --name pr-42 --ttl-hours 24
npm run knotplane -- close <preview-environment-id>
```

GitHubを結び付けると、指定ブランチへのpushを同じ確認手順で本番へ反映できます。Webhookのsecretは標準入力で渡します。`--auto-deploy` を付けると署名済みpushを承認済みChangeとして反映し、`--previews` は同一リポジトリのPRごとにPreview環境を作ります。

Controlの初回設定でGitHub Appを接続した場合、secretをCLIへ渡す必要はありません。許可済みリポジトリを確認して、サービスに結び付けます。`--branch` を省略するとGitHubの既定ブランチを使います。GitHub Appが未設定、リポジトリが未許可、または同名リポジトリが複数のインストールにある場合は、接続前に安全に失敗します。

```bash
npm run knotplane -- git repos
npm run knotplane -- git link api --project sample --environment production \
  --repo owner/private-repository --auto-deploy --previews
```

新しいサービスはリポジトリから直接作れます。Webサービスはport 3000、pushによる自動デプロイ、PR Previewが既定です。`--no-auto-deploy` と `--no-previews` で初期設定を無効にできます。Botはportと公開domainを持ちません。

```bash
npm run knotplane -- git import owner/private-repository \
  --project sample --environment production --name api --port 3000 \
  --domain api.example.com --subdirectory apps/api
```

このコマンドはControlの公開OriginをCSRF検証用に送ります。GitHub Appの秘密鍵、installation token、Webhook secretはCLIの入力・出力・設定ファイルに含みません。

手動Webhookは既存のコマンドで引き続き設定できます。

```bash
printf '%s' "$KNOTPLANE_GITHUB_WEBHOOK_SECRET" | \
  npm run knotplane -- git link api --project sample --environment production \
  --repository-id 123456 --branch main --secret-stdin --auto-deploy --previews
```

`git link` の出力にある `webhookPath` をGitHubのWebhook URLに加えます。KnotplaneはRepository ID、対象branch、署名、delivery IDを検証します。forkのPRと署名なしのイベントは反映しません。

モノレポでは、接続ごとにpushのデプロイ対象を限定できます。指定したファイルそのもの、または指定したディレクトリ配下の変更だけが本番デプロイを開始します。PR Previewの作成・更新・終了には影響しません。`--all`は限定を解除して、すべてのpushを対象へ戻します。

```bash
npm run knotplane -- git list
npm run knotplane -- git watch 11111111-1111-4111-8111-111111111111 \
  --paths apps/web,packages/common,package-lock.json
npm run knotplane -- git watch 11111111-1111-4111-8111-111111111111 --all
```

パスはリポジトリ相対で、glob、絶対パス、`..`、空のセグメントを使えません。

## PostgreSQL backup と復元

`backup` は指定したPostgreSQL Resourceの暗号化された論理スナップショットをControl Planeへ作成し、完了まで待ちます。バックアップ内容、DB資格情報、暗号鍵はCLIの出力やセッションファイルに入りません。

```bash
npm run knotplane -- backup db --project sample --environment production
npm run knotplane -- backups --project sample --environment production
npm run knotplane -- restore <backup-id> --environment recovery-2026-12
```

`restore` は既存のEnvironmentを上書きできません。指定した新しい非production Environmentに、新規のPostgreSQL Resourceとして復元します。元のResource、稼働中のアプリ、Bindingは変更しません。`--json` を付けると、ジョブの時刻、状態、サイズ、チェックサムなどのメタデータだけを取得できます。

この初期機能は特定時点の論理バックアップです。WAL archiveを使う時点復旧と、外部から持ち込んだアーカイブの復元は含みません。

CLI はセッション Cookie を `~/.config/knotplane/session.json` に 0600 で保存します。`KNOTPLANE_SESSION_FILE` または `XDG_CONFIG_HOME` を指定すると保存先を変更できます。Control Plane が別の URL のときは `KNOTPLANE_URL` または `--url` を指定します。

TypeScript 構成ファイルは実行可能なコードなので、読み込むには明示的な `--trust-ts` が必要です。

```ts
import { defineProject } from "@knotplane/config";

export default defineProject({
  name: "sample",
  resources: { DB: { type: "postgresql" } },
  services: {
    api: { kind: "web", image: "my-api:local", port: 3000, bindings: { DB: "DB" } }
  }
});
```

## アプリ側

`knotplane generate` は1つのサービスだけを対象にし、生成する `knotplane.generated.ts` でそのサービスのBinding manifestと環境変数 URL の型と形式を検証します。設定にサービスが1つなら `--service` は不要です。複数サービスでは必ず指定します。

```bash
npm run knotplane -- generate knotplane.config.json --service api --out api.generated.ts
npm run knotplane -- generate knotplane.config.json --service worker --out worker.generated.ts
```

`logs`、`rollback`、`restart` は、同名サービスが複数Projectまたは複数Environmentにある場合に対象を推測しません。`--project` と `--environment` を併用するか、固有のEnvironment IDを指定します。

```ts
import { env } from "./knotplane.generated.js";
import { postgres, valkey } from "@knotplane/sdk";
import { drizzle } from "@knotplane/drizzle/postgres";

const db = postgres(env.DB);
const cache = await valkey(env.CACHE);
const dbClient = drizzle(env.DB);

await db.query("select 1");
await cache.set("ready", "true");
await dbClient.execute("select 1");
```

### Drizzle adapter verification

`@knotplane/drizzle/postgres` uses the bundled `pg` client. MySQL/MariaDB and
SQLite adapters load the application's `mysql2` and `better-sqlite3` peer
dependencies only when they are used. The workspace verifies each adapter with
real Drizzle migrations, committed transactions, rolled-back transactions, and
reads. The check starts disposable loopback-only PostgreSQL, MySQL 8.4, and
MariaDB 11.4 containers and creates a temporary SQLite file. It does not use a
Knotplane Control Plane, a service binding, or an existing database.

```sh
KNOTPLANE_E2E_DRIZZLE=1 npm run test:e2e:drizzle
```

The test runs only with that explicit environment variable and removes only
containers it created with a unique `knotplane-drizzle-e2e-`
name. Application projects remain responsible for committing their own Drizzle
migration files and calling Drizzle's migrator during deployment. The isolated
MySQL 8 test enables `allowPublicKeyRetrieval` only on its loopback-only,
ephemeral connection; production MySQL bindings should use TLS.

`postgres()` と `valkey()` は URL ごとに接続を再利用します。プロセス終了時やテスト終了時には `dispose()` を呼びます。

## FrontendからBackendへつなぐ

`bindings` の値を `{ "service": "backend" }` にすると、同じEnvironmentのweb serviceを論理名で接続できます。IPアドレス、公開ドメイン、認証情報は設定しません。Knotplaneは実行時に内部URLを `BACKEND` へ注入します。

```json
"services": {
  "backend": {
    "kind": "web", "image": "my-backend:local", "port": 3000,
    "bindings": { "DB": "DB", "CACHE": "CACHE" }
  },
  "frontend": {
    "kind": "web", "image": "my-frontend:local", "port": 3000,
    "bindings": { "BACKEND": { "service": "backend" } }
  }
}
```

`backend` のような接続先名は小文字のDNSラベルで、同じEnvironmentの `web` serviceだけを指定できます。resource bindingは従来どおり文字列で書きます。相互にBindingを宣言してもよく、CLIは循環がある構成をひとつのChangeとして検証・反映します。

```ts
import { env, services } from "./knotplane.generated.js";

// http://backend.knotplane.internal:3000 のような内部URL
console.log(env.BACKEND);
const response = await services.BACKEND.fetch("/users");
```

`services.BACKEND.fetch()` は先頭が `/` の相対パスだけを送れます。CookieとAuthorizationヘッダーは引き継がず、宣言した内部service以外へ移動できません。HTTPリダイレクトもエラーとして扱います。

### 型付きService RPC

`@knotplane/rpc` と `rpcBindings` は、同じEnvironment内の `web` または `bot` serviceへ、明示したversion・methodだけを型付きで接続します。従来のHTTP Service Binding、`services.BACKEND.fetch()`、Private Networkは置き換えません。

```json
"bot": {
  "image": "guild-bot:local",
  "rpc": { "port": 3100, "versions": { "v1": {
    "getGuild": { "input": ["string"], "output": { "nullable": { "object": { "id": "string", "name": "string" } } }, "routing": ["route"] }
  } } }
},
"api": {
  "kind": "web", "image": "guild-api:local", "port": 3000,
  "rpcBindings": { "BOT": { "service": "bot", "version": "v1", "methods": ["getGuild"] } }
}
```

`knotplane generate ... --service api` は、鍵や内部URLを含めずに `env.BOT.getGuild(id)` を生成します。routingを契約に含めたmethodだけが `.shard()`、`.route()`、`.broadcast()` から利用できます。mutationは `idempotency: "required"` と `.withIdempotencyKey()` を必要とし、broadcastは使えません。

```ts
import { env } from "./knotplane.generated.js";
const guild = await env.BOT.getGuild(guildId);
```

契約やBindingだけを更新・削除する場合も通常のChangeです。`rpc plan` は直接適用しません。

```bash
npm run knotplane -- rpc plan api --environment production \
  --data '{"rpcBindings":{"BOT":{"service":"bot","version":"v1","methods":["getGuild"]}}}'
npm run knotplane -- rpc usage bot --environment production
```

receiverは入力・出力schema、Environment内のservice identity、method grant、timeout、同時実行数を検証し、本文や鍵を含まない監査メタデータだけを記録します。Guildなどの利用者権限はRPC認証とは別にreceiverが検証します。詳しい利用例と制限は[Service RPC](docs/service-rpc.md)を参照してください。

## Private network

同じEnvironmentのweb serviceは、接続線やBindingの有無にかかわらず、サービス名で相互に通信できます。`Binding` はURLを環境変数へ注入して設定の意図を残したい場合に使います。秘密値はこの仕組みでは注入されません。

アプリからサービス名が分かっているときは、`privateService()` を使えます。URLを組み立てるよりも、名前とポートを検証し、相対パスのみを送るClientを得られます。

```ts
import { privateService } from "@knotplane/sdk";

const backend = privateService("backend", 3000);
const response = await backend.fetch("/users");
```

`knotplane generate` は同じ設定内にある他のweb serviceを `privateServices.backend` のような形でも生成します。ここにもBindingや認証情報は含まれません。

`examples/service-graph/` は、PostgreSQLとValkeyを使う既存のcounter backendと、その`/health`を呼ぶfrontendを含む最小構成です。

```bash
npm run knotplane -- generate examples/service-graph/knotplane.config.json --service frontend \
  --out examples/service-graph/frontend/knotplane.generated.ts
docker build --file examples/service-graph/frontend/Dockerfile --tag knotplane-frontend:local .
npm run knotplane -- deploy examples/service-graph/knotplane.config.json
```

## Examples: PostgreSQL と Valkey のカウンター

`examples/` は、ローカルのControl Planeへそのまま載せられる最小のWebアプリです。`/health` はPostgreSQLとValkeyの接続を確認し、`/` はPostgreSQLのトランザクションでカウンターを1つ増やしてからValkeyにも同じ値を書きます。設定・生成済みBinding・Dockerfileに秘密値は含みません。

fresh checkoutから、`sdk/` をDocker build contextとして次を実行します。Control Planeの所有者パスワードは環境変数から標準入力へ渡すため、コマンド履歴に入りません。

```bash
cd sdk
npm ci
npm run build

export KNOTPLANE_URL=http://127.0.0.1:4310/api/v1
export KNOTPLANE_SESSION_FILE="$PWD/.knotplane/demo-session.json"
printf '%s' "$KNOTPLANE_PASSWORD" | npm run knotplane -- login --url "$KNOTPLANE_URL" --password-stdin

npm run knotplane -- generate examples/knotplane.config.json --service counter --out examples/counter/knotplane.generated.ts
docker build --file examples/counter/Dockerfile --tag knotplane-counter:local .
npm run knotplane -- deploy examples/knotplane.config.json --url "$KNOTPLANE_URL"
npm run knotplane -- deploy examples/knotplane.config.json --url "$KNOTPLANE_URL"
```

2回目の `deploy` は同じ設定を安全に再適用する確認です。resourceを作り直さず、続くHTTP確認では既存のPostgreSQL/Valkeyデータを利用します。

`counter.knotplane.localhost` は開発用TraefikのTLS entrypointに向けます。自己署名証明書を使うローカル環境では `-k` を付けます。

```bash
curl -k --resolve counter.knotplane.localhost:8443:127.0.0.1 \
  https://counter.knotplane.localhost:8443/health
curl -k --resolve counter.knotplane.localhost:8443:127.0.0.1 \
  https://counter.knotplane.localhost:8443/
curl -k --resolve counter.knotplane.localhost:8443:127.0.0.1 \
  https://counter.knotplane.localhost:8443/

npm run knotplane -- logs counter --project knotplane-demo --environment development --tail 100 --url "$KNOTPLANE_URL"
npm run knotplane -- rollback counter --project knotplane-demo --environment development --url "$KNOTPLANE_URL"
```

2回の `/` は `hits` と `cachedHits` が連続して増えることを示します。再デプロイしても同じDB/Valkey resourceを利用するため、もう一度 `/` を呼べば値が継続して増えることを確認できます。Dockerfileは明示的な `COPY` だけを使うので、build contextにある`.git`、ローカルの`dist`、node_modules、秘密ファイルをイメージへ取り込みません。

## 公開前の確認

各パッケージは `0.0.1` の一致するSemVer依存で参照されます。npm registry への公開、scope 所有、次のSemVer更新はリリース時に確定します。

公開前でも `npm pack --workspaces` で作られるtarballには、実行用の`dist/`（CLIには`bin/`も）が含まれます。クリーンなtarballの生成・インストール・exportとCLIの確認は、`npm ci` の後に `npm run test:pack` で再現できます。
