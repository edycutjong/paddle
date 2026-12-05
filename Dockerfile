FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY data ./data
COPY public ./public
COPY evidence ./evidence
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
