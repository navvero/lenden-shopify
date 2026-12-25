# Production image: builds the app, then serves it on port 3000.
# The SQLite database lives in /app/data; mount a volume there so it survives new containers.
FROM node:22-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
COPY extensions/lenden-thank-you/package.json extensions/lenden-thank-you/
COPY extensions/lenden-order-status/package.json extensions/lenden-order-status/
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build && npm prune --omit=dev

FROM node:22-alpine
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["npm", "run", "docker-start"]
