# External application observability demo

This Cloudflare Worker is deliberately independent of Knotplane deployment.
Set the three `KNOTPLANE_OBSERVABILITY_*` values as Worker secrets or test
environment variables, deploy it to a test route, then request
`/synthetic-error`. The error appears in the configured Observability project.

The ingest secret only submits events. Register releases and upload Source Maps
from trusted CI with `ControlClient`, as described in
[`docs/observability.md`](../../docs/observability.md).
