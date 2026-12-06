FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libimage-exiftool-perl fonts-dejavu-core tesseract-ocr rclone unzip ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
# --omit=optional descartava o binario Linux do sharp (@img/sharp-linux-x64) e o app
# nao subia. --ignore-scripts pula o download do ffmpeg-static: a imagem usa o ffmpeg do apt.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY test ./test
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 FFMPEG_PATH=ffmpeg
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
