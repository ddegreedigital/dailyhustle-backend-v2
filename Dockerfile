# DailyHustle API
FROM node:22.17.0-slim AS builder

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --fund=false || npm install --no-audit --fund=false

COPY . .
RUN npm run build

FROM node:22.17.0-slim

ENV NODE_ENV=production
WORKDIR /app

# ffmpeg makes the watermarked previews of voice-over and video entries.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --fund=false || npm install --omit=dev --no-audit --fund=false

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/newrelic.js ./newrelic.js
COPY --from=builder /app/banks.json ./banks.json

# Run as the unprivileged "node" user, not root.
RUN chown -R node:node /app
USER node

EXPOSE 5001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5001)+'/api/v1/health/ping').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
