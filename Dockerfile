# The Node runtime of the backend, kept beside the Cloudflare Worker so moving
# to a VPS later is only a deploy change (2026-12-07). See docs/infra.md.
#
# Build: docker build -t og-lab-be .
# Run:   docker run --rm -p 3000:3000 --env-file <production env file> og-lab-be
# The image holds no .env, no supabase/, no tests and no coverage: every
# variable comes from the container's environment at run time.

# The base image is pinned by digest; Dependabot proposes its updates.
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /app
# No install scripts, as in CI: a compromised dependency cannot run code here.
ENV npm_config_ignore_scripts=true
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY types ./types
COPY src ./src
RUN npm run build

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS runtime
ENV NODE_ENV=production \
    npm_config_ignore_scripts=true
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
# The password blocklist the Node entry reads at start (DD-004).
COPY data/password-blocklist.txt ./data/password-blocklist.txt
# Files stay owned by root and read-only to the process.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
