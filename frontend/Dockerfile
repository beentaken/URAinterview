# --- build stage ---
FROM node:22-alpine AS build
WORKDIR /app
# Pin pnpm to the version the lockfile was made with; newer majors block build scripts by default.
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The ArcGIS SDK needs extra memory to bundle.
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN pnpm run build

# --- serve stage: static files + reverse proxy to the API ---
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
