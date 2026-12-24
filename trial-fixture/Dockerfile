FROM node:22-alpine
WORKDIR /fixture
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY *.mjs frozen-0076.sql ./
USER node
CMD ["node","run.mjs"]
