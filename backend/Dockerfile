FROM node:20-slim AS frontend-builder

WORKDIR /frontend
COPY package.json ./
RUN npm install --include=dev
COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json postcss.config.cjs tailwind.config.cjs vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM python:3.11-slim

WORKDIR /workspace

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY --from=frontend-builder /frontend/dist ./dist
COPY backend/app ./backend/app
COPY chunks.jsonl ./chunks.jsonl
COPY data ./data
COPY firebase-applet-config.json ./firebase-applet-config.json

ENV PYTHONPATH=/workspace/backend
ENV PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
