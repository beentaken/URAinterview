FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
ENV PORT=3001 DB_PATH=/data/app.db NODE_ENV=production
RUN mkdir -p /data
EXPOSE 3001
CMD ["npx", "tsx", "src/server.ts"]
