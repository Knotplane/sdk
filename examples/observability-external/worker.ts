import { createObservability } from "@knotplane/observability";

export interface Env {
  KNOTPLANE_OBSERVABILITY_URL: string;
  KNOTPLANE_OBSERVABILITY_PUBLIC_KEY: string;
  KNOTPLANE_OBSERVABILITY_INGEST_SECRET: string;
  KNOTPLANE_RELEASE?: string;
}

/**
 * A deployment-independent Worker. Its environment contains only the
 * ingest-scoped key, never an owner recovery key or Control Plane session.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const errors = createObservability({
      ingestUrl: env.KNOTPLANE_OBSERVABILITY_URL,
      publicKey: env.KNOTPLANE_OBSERVABILITY_PUBLIC_KEY,
      secret: env.KNOTPLANE_OBSERVABILITY_INGEST_SECRET,
      environment: "test",
      release: env.KNOTPLANE_RELEASE,
      tags: { runtime: "cloudflare-worker" },
    });
    try {
      if (new URL(request.url).pathname === "/synthetic-error") throw new Error("Knotplane external synthetic error");
      return Response.json({ ok: true });
    } catch (error) {
      void errors.captureException(error, { tags: { route: new URL(request.url).pathname } });
      return Response.json({ ok: false, event: "captured" }, { status: 500 });
    }
  },
};
