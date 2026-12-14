FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js db.js ./
COPY public ./public

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3100
ENV DB_PATH=/app/data/daylog.sqlite

EXPOSE 3100

CMD ["node", "server.js"]
