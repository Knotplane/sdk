# Third-party notices

Knotplane SDK is maintained by the Knotplane contributors and published at
<https://github.com/Knotplane/sdk>. Third-party components remain the property
of their respective copyright holders.

The Knotplane SDK source is Apache-2.0. The `@knotplane/drizzle` package uses
Drizzle ORM 0.45.x and pg 8.16.x; `@knotplane/sdk` uses pg 8.16.x and Redis
5.8.x. The packages' other direct dependencies are Knotplane workspace
packages, published under Apache-2.0. `better-sqlite3` 11.x/12.x and mysql2
3.x are optional peer dependencies for `@knotplane/drizzle`.

The workspace root records TypeScript 5.x, Node type definitions 24.x, and
optional integration-test dependencies. Exact resolved versions, sources, and
SPDX identifiers are recorded in `package-lock.json` and the published npm
package manifests.

Each published package includes its own Apache-2.0 `LICENSE`. Consumers must
also retain notices and comply with the licenses of the exact dependency
versions installed by npm. `package-lock.json` is the versioned dependency
inventory for this workspace. Dependencies are fetched from the npm registry
and retain their respective copyright notices and licenses.
