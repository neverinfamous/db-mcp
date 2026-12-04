# db-mcp (SQLite MCP Server)
# Multi-stage build for optimized production image
FROM node:24-alpine AS builder

WORKDIR /app

# Install build dependencies for better-sqlite3 native compilation
# Use Alpine edge for latest security patches
RUN apk add --no-cache python3 make g++ && \
    apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main curl openssl musl musl-utils nghttp2 brotli-libs

# Pin pnpm version for reproducible builds
RUN npm install -g pnpm@12.26.0 && pnpm config set store-dir /app/.pnpm-store

# Copy package files first for better layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Install all dependencies (including devDependencies for build)
# This will compile better-sqlite3 native bindings
RUN pnpm install --frozen-lockfile

# Ensure better-sqlite3 native addon is compiled for the current target architecture
# (prevents stale/cross-arch cached binaries from pnpm install)
RUN pnpm rebuild better-sqlite3

# Defensively remove protobufjs CLI if present (historical mitigation for
# CVE-2019-10790 taffydb, CVE-2025-54798 tmp, CVE-2025-5889 brace-expansion)
RUN rm -rf node_modules/protobufjs/cli || true

# Copy source code
COPY tsconfig*.json tsup.config.ts binding.gyp ./
COPY scripts/build-native.ts ./scripts/build-native.ts
COPY src/ ./src/

# Build TypeScript
RUN pnpm run build

# Prune devDependencies after build
RUN pnpm prune --prod

# Production stage
FROM node:24-alpine

WORKDIR /app

# Install runtime dependencies with security fixes
RUN apk add --no-cache ca-certificates && \
    apk add --no-cache --upgrade --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main busybox curl libcurl openssl libssl3 libcrypto3 zlib musl musl-utils nghttp2 brotli-libs && \
    apk upgrade --no-cache



# Security Notes:
# - npm and pnpm are removed at runtime to reduce attack surface (L-4)
# - protobufjs/cli is removed defensively if present (historical CVE mitigation)
# - Active runtime transitive packages are patched via pnpm overrides (qs, js-yaml, hono, proxy-addr, ip-address)
# - Build/dev-only packages are patched via pnpm overrides and pruned before the runtime stage (esbuild, vite, @vitest/mocker, minimatch, brace-expansion; legacy override pins: diff, @isaacs/brace-expansion, tar, fast-uri)
# - Alpine base packages (busybox, openssl, curl, zlib, musl, brotli-libs) are upgraded to edge for latest CVE fixes
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/pnpm /usr/local/bin/pnpx && \
    rm -rf /root/.npm /app/.pnpm-store
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml ./
COPY LICENSE ./
COPY skills ./skills

# Create data directory for SQLite database with proper permissions
RUN mkdir -p /app/data && chmod 700 /app/data

# Create non-root user for security (only /app and /app/data need non-root write ownership;
# keeping dist/ and node_modules/ root-owned read-only avoids overlayfs copy-up and hardens runtime)
RUN addgroup -g 1001 -S appgroup && \
    adduser -u 1001 -S appuser -G appgroup && \
    chown appuser:appgroup /app /app/data

# Set environment variables
ENV NODE_ENV=production
ENV MCP_HOST=0.0.0.0

# Switch to non-root user
USER appuser

# Health check — uses HTTP /health when container PID 1 runs with --transport http, else falls back to Node.js check for stdio
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD /bin/sh -c 'PORT_CFG=$(node -e "const a=require(\"node:fs\").readFileSync(\"/proc/1/cmdline\",\"utf8\").split(String.fromCharCode(0));const h=a.some((v,i)=>v===\"--transport=http\"||(v===\"--transport\"&&a[i+1]===\"http\")||v===\"-t=http\"||(v===\"-t\"&&a[i+1]===\"http\"));if(h){const i=a.findIndex((v)=>v===\"--port\"||v===\"-p\"),e=a.find((v)=>v.startsWith(\"--port=\")||v.startsWith(\"-p=\"));console.log((e?e.split(\"=\")[1]:i>=0?a[i+1]:\"3000\")||\"3000\")}") && if [ -n "$PORT_CFG" ]; then curl -sf "http://127.0.0.1:${PORT_CFG}/health"; else node -e "console.log(\"ok\")"; fi'

# Run the MCP server (default: stdio transport with native backend)
ENTRYPOINT ["node", "dist/cli.js"]
CMD ["--transport", "stdio", "--sqlite-native", "/app/data/database.db"]

# OCI and MCP Registry metadata labels
ARG VERSION=6.0.0
LABEL org.opencontainers.image.authors="Adamic.tech"
LABEL org.opencontainers.image.description="SQLite MCP Server with OAuth 2.1, Streamable HTTP transport, 188 MCP tools, and smart tool filtering"
LABEL org.opencontainers.image.source="https://github.com/neverinfamous/db-mcp"
LABEL org.opencontainers.image.licenses="MIT"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL io.modelcontextprotocol.server.name="io.github.neverinfamous/db-mcp"
