FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY src ./src
RUN mkdir -p /data/uploads
ENV NODE_ENV=production PORT=10000 DB_FILE=/data/viewrec.db UPLOADS_DIR=/data/uploads
EXPOSE 10000
CMD ["node", "server.js"]
