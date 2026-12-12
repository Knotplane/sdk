FROM node:24.15.0-bookworm-slim AS build

WORKDIR /workspace

# The build context is sdk/. These explicit copies deliberately exclude local
# node_modules, generated dist files, .git, and any secret-bearing dotfiles.
COPY package.json package-lock.json tsconfig.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/drizzle/package.json packages/drizzle/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/core/tsconfig.json packages/core/tsconfig.json
COPY packages/config/tsconfig.json packages/config/tsconfig.json
COPY packages/sdk/tsconfig.json packages/sdk/tsconfig.json
COPY packages/drizzle/tsconfig.json packages/drizzle/tsconfig.json
COPY packages/cli/tsconfig.json packages/cli/tsconfig.json
RUN npm ci --ignore-scripts

COPY packages/core/src packages/core/src
COPY packages/config/src packages/config/src
COPY packages/sdk/src packages/sdk/src
COPY packages/drizzle/src packages/drizzle/src
COPY packages/cli/src packages/cli/src
COPY packages/cli/bin packages/cli/bin
COPY examples/counter/tsconfig.json examples/counter/tsconfig.json
COPY examples/counter/knotplane.generated.ts examples/counter/knotplane.generated.ts
COPY examples/counter/src examples/counter/src
RUN npm run build && ./node_modules/.bin/tsc --project examples/counter/tsconfig.json

FROM node:24.15.0-bookworm-slim

WORKDIR /workspace
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/drizzle/package.json packages/drizzle/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/core/tsconfig.json packages/core/tsconfig.json
COPY packages/config/tsconfig.json packages/config/tsconfig.json
COPY packages/sdk/tsconfig.json packages/sdk/tsconfig.json
COPY packages/drizzle/tsconfig.json packages/drizzle/tsconfig.json
COPY packages/cli/tsconfig.json packages/cli/tsconfig.json
RUN npm ci --omit=dev --ignore-scripts

COPY --from=build /workspace/packages/core/dist packages/core/dist
COPY --from=build /workspace/packages/config/dist packages/config/dist
COPY --from=build /workspace/packages/sdk/dist packages/sdk/dist
COPY --from=build /workspace/packages/drizzle/dist packages/drizzle/dist
COPY --from=build /workspace/packages/cli/dist packages/cli/dist
COPY --from=build /workspace/examples/counter/dist examples/counter/dist

EXPOSE 3000
CMD ["node", "examples/counter/dist/src/server.js"]
