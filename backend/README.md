# MotoRAG FastAPI Multi-Agent Backend

This service implements the complete MotoRAG intelligence backend in **Python 3.11 + FastAPI**, structured cleanly so you can learn async FastAPI patterns, Pydantic v2 validation, dependency injection, SSE streaming, Pinecone hybrid retrieval, and Gemini 4 multi-agent orchestration.

## Architecture Highlights
- **FastAPI Routers & OpenAPI Docs**: Visit `http://localhost:8000/docs` for interactive Swagger UI testing across all endpoints.
- **5 Coordinated Agents**:
  1. **Launch & Spec Discovery Agent**: Uses `gemini-4-hydrogen` with Google Search + URL Context + strict OEM SSRF checks to find newly launched Indian motorcycles daily.
  2. **Recommendation Agent**: Multi-turn tool-calling conversational rider advisor with SQL spec pre-filtering, Pinecone hybrid search, comparison, and on-road cost calculation.
  3. **Road-Test & Review Consensus Agent**: Automatically enriches newly discovered models with curated test-ride insights & embeds them into Pinecone.
  4. **Price & Variant Watchdog Agent**: Audits ex-showroom prices & ABS/OBD2B trims against OEM websites.
  5. **RAG Quality & Benchmark Guard Agent**: Executes the 15-query accuracy suite after catalog syncs to ensure `Precision@5 >= 95%`.
- **Daily Automated Scheduler**: APScheduler runs every 24 hours (persisting `last_run_at`) so new launches are checked automatically every day.

## Local Setup & Running With the React Frontend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Export keys (or copy ../.env.example to .env)
export GEMINI_API_KEY="your-key"
export PINECONE_API_KEY="your-pinecone-key"          # Compulsory (Starter Free Tier)
export PINECONE_INDEX_HOST="https://your-index.svc"  # Compulsory

# Build frontend & serve everything from FastAPI on Render/Production
npm run build
PYTHONPATH=backend uvicorn app.main:app --host 0.0.0.0 --port 8000
```

In development, `npm run dev` starts FastAPI on port 8000 and Vite on port 3000 with `/api` proxied directly to FastAPI.

