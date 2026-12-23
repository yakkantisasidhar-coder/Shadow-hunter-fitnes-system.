# ==========================================
# Shadow Hunter Fitness - Production Dockerfile
# Multi-stage build for client and server
# ==========================================

# Stage 1: Build Frontend and Backend
FROM node:20-alpine AS builder

WORKDIR /app

# Copy root and workspace package files
COPY package.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/

# Install dependencies for both workspaces
RUN npm install --prefix client
RUN npm install --prefix server

# Copy application source code
COPY client ./client
COPY server ./server

# Build production assets (Vite client dist + TypeScript server dist)
RUN npm run build --prefix client
RUN npm run build --prefix server

# Stage 2: Minimal Production Runtime
FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=5000

# Copy root package.json and server package.json
COPY package.json ./
COPY server/package.json ./server/

# Install production-only server dependencies
RUN npm install --prefix server --omit=dev

# Copy compiled backend and frontend distributions
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/server/src/db ./server/src/db
COPY --from=builder /app/server/data ./server/data

# Ensure data directory has write permissions and run as non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup \
  && mkdir -p /app/server/data/backups \
  && chown -R appuser:appgroup /app

USER appuser

EXPOSE 5000

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:5000/api/health || exit 1

CMD ["node", "server/dist/index.js"]
