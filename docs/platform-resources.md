# Bounded Platform resource helpers

`ControlClient.platformResources({ environmentId, groupId })` provides named
helpers for Session Sandbox runs, usage, Micro Database tables, and Document
collections. It uses the same Platform API as `knotplane platform`.

```ts
import { isPlatformApprovalRequired } from "@knotplane/sdk";

const platform = client.platformResources({ environmentId, groupId });
const result = await platform.sessions.sandbox({
  sessionId,
  command: ["npm", "run", "build"],
  // New workspace-relative files only; no host paths or overwrites.
  artifacts: ["dist/index.html", "dist/app.js"],
});

if (!isPlatformApprovalRequired(result) && result.status === "succeeded") {
  console.log(result.output?.artifacts); // ["dist/index.html", "dist/app.js"]
  console.log(result.output?.artifactPath); // sandbox-results/<run-id>.log
  await platform.sessions.preview({
    sessionId,
    // Explicit selection is required after a sandbox run; include index.html.
    paths: ["dist/index.html", "dist/app.js"],
  });
}
```

Writes in a protected Environment return an approval record. Review it and use
the corresponding domain client from `client.platformApi(scope)` to submit the
same approved action. The helpers never approve a change by themselves.

Micro Database tables and Document collections accept declared shallow schemas.
Their query methods accept equality filters and limits. The Control Plane
enforces the schema, revision checks, per-table or collection quota, Group
scope, and transaction or batch boundaries.

The CLI accepts the same JSON input without shell interpolation.

```sh
knotplane sandbox --environment development --group GROUP_ID \
  --data '{"sessionId":"SESSION_ID","command":["npm","run","build"],"artifacts":["dist/index.html","dist/app.js"]}'
knotplane session preview --environment development --group GROUP_ID \
  --data '{"sessionId":"SESSION_ID","paths":["dist/index.html","dist/app.js"]}'
knotplane database createTable --environment development --group GROUP_ID \
  --data '{"resourceId":"DATABASE_ID","table":"orders","schema":{"total":"number"}}'
```

`artifacts` is optional and defaults to `[]` for existing sandbox callers.
`output.artifactPath` is always the bounded run log. `output.artifacts` contains
only output paths that a successful run actually produced. Previewing sandbox
output is an explicit owner operation: paths are workspace-relative and must
include `index.html` for a static site.

Application tools are registered under the `app-tools` Platform domain. The
typed object is `platform.tools`; it maps to a fixed, read-only target and does
not give a Worker arbitrary resource selection.

```ts
const tool = await platform.tools.create({
  name: "guild-read",
  workerId,
  targetDomain: "documents",
  targetAction: "get",
  targetResourceId: documentsId,
  expiresAt: Date.now() + 5 * 60_000,
});
```

```sh
knotplane app-tool create --environment development --group GROUP_ID \
  --data '{"name":"guild-read","workerId":"WORKER_ID","targetDomain":"documents","targetAction":"get","targetResourceId":"DOCUMENTS_ID","expiresAt":1893456000000}'
# `tool` is a short alias for `app-tool`.
knotplane tool list --environment development --group GROUP_ID
```

`knotplane mcp --allow-propose` exposes a bounded AI draft tool. It accepts one
plain-text `request`, rejects credential-shaped content, and calls
`mcp/ai_propose`. The resulting Change remains a draft and follows ordinary
approval and apply rules.

The Docker-backed SDK/CLI platform verification is deliberately opt-in. It
requires a disposable Compose project whose name begins `knotplane-e2e-`, a
loopback Control URL, and an external mode-0600 owner-password file. It never
prints that password.

```sh
KNOTPLANE_E2E=1 \
KNOTPLANE_E2E_COMPOSE_PROJECT=knotplane-e2e-sdk \
KNOTPLANE_E2E_URL=http://127.0.0.1:4310/api/v1/ \
KNOTPLANE_E2E_PASSWORD_FILE=/absolute/external/owner-password \
npm run test:e2e:platform-live
```
