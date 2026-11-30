FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV DATA_DIR=/data
COPY package.json ./
COPY server ./server
COPY src/schema.js ./src/schema.js
COPY --from=builder /app/dist ./dist
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "server/index.js"]
