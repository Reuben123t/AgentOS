FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY services/collab-server/package.json services/collab-server/package.json
RUN npm ci
COPY services/collab-server services/collab-server
RUN npm run build -w @agentos/collab-server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/var/lib/agentos
COPY package*.json ./
COPY services/collab-server/package.json services/collab-server/package.json
RUN npm ci --omit=dev
COPY --from=build /app/services/collab-server/dist services/collab-server/dist
VOLUME ["/var/lib/agentos"]
EXPOSE 8787
CMD ["node", "services/collab-server/dist/index.js"]
