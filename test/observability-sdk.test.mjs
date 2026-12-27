import assert from "node:assert/strict";
import test from "node:test";
import { createObservability } from "../packages/observability/dist/index.js";

const options = {
  ingestUrl: "https://observe.example.test",
  publicKey: "public_project_key_1234",
  secret: "ingest_secret_key_1234",
  retryDelayMs: 0,
};

test("capture sends a versioned, redacted, bounded event with ingest-only authentication", async () => {
  let received;
  const client = createObservability({ ...options, environment: "preview", release: "abc", tags: { service: "web", unsafe: "authorization=private" }, fetch: async (url, init) => {
    received = { url, init, payload: JSON.parse(init.body) };
    return Response.json({ eventId: JSON.parse(init.body).eventId, accepted: true, issueId: "issue_1", deduplicated: false }, { status: 202 });
  } });
  const result = await client.captureException(new Error("token=super-secret"), { traceId: "trace_1" });
  assert.deepEqual(result && { ...result, eventId: "ignored" }, { eventId: "ignored", accepted: true, issueId: "issue_1", deduplicated: false });
  assert.equal(received.url, "https://observe.example.test/api/v1/ingest/v1/projects/public_project_key_1234/events");
  assert.equal(received.init.headers.authorization, "Ingest ingest_secret_key_1234");
  assert.equal(received.payload.environment, "preview");
  assert.equal(received.payload.release, "abc");
  assert.equal(received.payload.message.includes("super-secret"), false);
  assert.equal(received.payload.tags.unsafe.includes("private"), false);
  assert.equal(received.payload.traceId, "trace_1");
});

test("capture retries only a retryable rejection and stays fail-open", async () => {
  let requests = 0;
  const client = createObservability({ ...options, fetch: async (_url, init) => {
    requests += 1;
    if (requests === 1) return new Response("", { status: 429 });
    return Response.json({ eventId: JSON.parse(init.body).eventId, accepted: true, issueId: "issue_1", deduplicated: true });
  } });
  assert.equal((await client.captureMessage("temporary pressure"))?.deduplicated, true);
  assert.equal(requests, 2);
  const permanent = createObservability({ ...options, fetch: async () => new Response("", { status: 401 }) });
  assert.equal(await permanent.captureMessage("unusable key"), null);
  const unavailable = createObservability({ ...options, fetch: async () => { throw new Error("offline"); } });
  assert.equal(await unavailable.captureMessage("network failure"), null);
});

test("ingest configuration rejects unsafe endpoints and payloads before a request", async () => {
  assert.throws(() => createObservability({ ...options, ingestUrl: "http://observe.example.test" }), /HTTPS/);
  assert.throws(() => createObservability({ ...options, publicKey: "short" }), /key/);
  let requests = 0;
  const client = createObservability({ ...options, maxPayloadBytes: 1024, fetch: async () => { requests += 1; return Response.json({}); } });
  assert.equal(await client.captureMessage("x".repeat(8_193)), null);
  assert.equal(requests, 0);
});

test("browser ingestion sends a public key without an ingest secret", async () => {
  let received;
  const client = createObservability({ ingestUrl: "https://observe.example.test", publicKey: "browser_project_key_1234", browser: true, retryDelayMs: 0, fetch: async (_url, init) => {
    received = init;
    return Response.json({ eventId: JSON.parse(init.body).eventId, accepted: true, issueId: "issue_browser", deduplicated: false }, { status: 202 });
  } });
  assert.equal((await client.captureMessage("browser failure"))?.issueId, "issue_browser");
  assert.equal(received.headers.authorization, undefined);
});
