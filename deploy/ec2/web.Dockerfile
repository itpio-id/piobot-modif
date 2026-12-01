# Image web PioBot untuk server: Node 24, kode aplikasi + dependensi produksi.
# Tanpa runtime scraper berbasis browser (.tokopedia-runtime/.shopee-runtime tidak ikut; spec Q2/Q10).
# Dibangun dari root repo: docker compose -f deploy/ec2/docker-compose.yml build piobot-web
# Isi konteks dibatasi daftar putih di web.Dockerfile.dockerignore (tanpa .env, docker/, deploy/, test/).
FROM node:24-alpine

RUN apk add --no-cache tzdata
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8765 TZ=Asia/Jakarta
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts && npm cache clean --force

COPY . .

USER node
EXPOSE 8765
CMD ["node", "dev-server.cjs"]
