FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates zip unzip fonts-dejavu-core tini && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.13.6 /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_NO_CACHE=1
WORKDIR /app
COPY engine/ocr-py/requirements.txt engine/ocr-py/requirements.txt
RUN uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r engine/ocr-py/requirements.txt && .venv/bin/python -c "from rapidocr import RapidOCR; RapidOCR()"
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY app app
COPY engine engine
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=5200 DATA_DIR=/data
EXPOSE 5200
ENTRYPOINT ["tini", "--"]
CMD ["node", "app/server.ts"]
