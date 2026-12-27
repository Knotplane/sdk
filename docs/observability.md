# Application error monitoring

`@knotplane/observability` sends compact, versioned error events to one
Knotplane Observability project. The ingest key can only submit events. It
cannot read issues, access Source Maps, manage releases, or operate services.

```ts
import { createObservability } from "@knotplane/observability";

const errors = createObservability({
  ingestUrl: process.env.KNOTPLANE_OBSERVABILITY_URL!,
  publicKey: process.env.KNOTPLANE_OBSERVABILITY_PUBLIC_KEY!,
  secret: process.env.KNOTPLANE_OBSERVABILITY_INGEST_SECRET!,
  environment: process.env.KNOTPLANE_ENVIRONMENT ?? "production",
  release: process.env.GITHUB_SHA,
  tags: { service: "api" },
});

try {
  await processOrder();
} catch (error) {
  void errors.captureException(error, { tags: { operation: "process-order" } });
  throw error;
}
```

Capture always resolves with an accepted result or `null`. It redacts common
secret-shaped values, bounds event size, and retries only `429` and `503` once.
An unavailable collector therefore does not change application behavior.

For browsers, configure an Origin-allowlisted public browser key in the Control
Plane and omit `secret`.

```ts
const errors = createObservability({
  ingestUrl: "https://observe.example.com",
  publicKey: "browser-project-key",
  browser: true,
});
const removeGlobalHandlers = errors.installGlobalHandlers();
```

Use the signed-in management SDK to attach release metadata and Source Maps from
trusted CI or the dashboard.

The first owner is registered with a passkey in the browser. A CI job cannot
reuse that browser credential or its session cookie. Invite a dedicated team
member with the `developer` role for the Project and Environment that owns the
Observability project. That role can create releases and upload Source Maps
without receiving an owner recovery key.

Set `KNOTPLANE_URL` to the Control API origin including `/api/v1`, for example
`http://127.0.0.1:4310/api/v1`. When Admin Bootstrap is enabled, requests that
do not carry its browser-origin marker are accepted only through a loopback
Control URL. Run this CI job on a runner that can reach that loopback endpoint.
Never pass the team password, its management session, or Source Map contents to
the capture package or a deployed application.

```ts
import { ControlClient } from "@knotplane/sdk";

const control = new ControlClient(process.env.KNOTPLANE_URL);
await control.loginTeam(
  process.env.KNOTPLANE_TEAM_EMAIL!,
  process.env.KNOTPLANE_TEAM_PASSWORD!,
);

const release = await control.createObservabilityRelease("project-id", {
  version: process.env.GITHUB_SHA!,
  environment: "production",
  commitSha: process.env.GITHUB_SHA!,
  repository: "owner/repository",
  pullNumber: 42,
});
await control.uploadObservabilitySourceMap("project-id", {
  releaseId: release.id,
  artifact: "assets/app.js",
  content: sourceMapJson,
});
```

The capture package never receives the Control Plane session, release ID, or
Source Map content.
