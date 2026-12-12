# Knotplane SDK

`sdk/` は Knotplane の利用側パッケージをまとめる npm workspace です。Control Plane の実装は sibling の `../core/` に置きます。

## パッケージ

- `@knotplane/core` は設定、Binding、Control Plane API で共有する型
- `@knotplane/config` は `defineProject()` と設定の実行時検証
- `@knotplane/sdk` は Binding の検証、PostgreSQL と Valkey の接続、Control Plane API Client
- `@knotplane/drizzle/postgres` は Knotplane の PostgreSQL URL から Drizzle を生成する薄い Adapter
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

`image` と `git` はサービスごとに一方を指定します。`web` は `port` を必須とし、`bot` は公開ポートを持ちません。Binding の左側はアプリ内の環境変数名、右側はこの設定の Resource 名です。

## CLI

```bash
cd sdk
printf '%s' "$KNOTPLANE_PASSWORD" | npm run knotplane -- login --password-stdin
npm run knotplane -- deploy knotplane.config.json
npm run knotplane -- generate knotplane.config.json --out knotplane.generated.ts
npm run knotplane -- logs api --project sample --environment production --tail 200
npm run knotplane -- rollback api --project sample --environment production
```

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

`logs` と `rollback` は、同名サービスが複数Projectまたは複数Environmentにある場合に対象を推測しません。`--project` と `--environment` を併用するか、固有のEnvironment IDを指定します。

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

`postgres()` と `valkey()` は URL ごとに接続を再利用します。プロセス終了時やテスト終了時には `dispose()` を呼びます。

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
