FROM node:24-alpine
RUN apk add --no-cache git openssh-client
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p /data && chown node:node /data
COPY --chown=node:node src ./src
COPY --chown=node:node knowledge.md ./
COPY --chown=node:node knowledge.config.json downloads.json ./
COPY --chown=node:node assets ./assets
USER node:node
EXPOSE 8080
CMD ["node", "src/index.js"]
