FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY apps/desktop/package.json apps/desktop/package.json
COPY services/collab-server/package.json services/collab-server/package.json
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY apps/desktop/package.json apps/desktop/package.json
COPY services/collab-server/package.json services/collab-server/package.json
RUN npm ci --omit=dev
COPY --from=build /app/apps/desktop/dist apps/desktop/dist
COPY --from=build /app/services/collab-server/dist services/collab-server/dist
EXPOSE 8787
CMD ["node", "services/collab-server/dist/index.js"]
