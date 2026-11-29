"""MotoRAG Python FastAPI Entrypoint — REST + SSE Streaming + Multi-Agent Scheduler."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from .agents import AgentOrchestrator, calculate_on_road_cost
from .config import settings
from .rag import HybridMotoStore, format_youtube_embed
from .schemas import (
    AskRequest,
    AskResponse,
    BenchmarkRunResponse,
    CompareAnalyzeRequest,
    CompareAnalyzeResponse,
    DiscoveryRunResponse,
    MotorcycleBrief,
    OnRoadEstimateRequest,
    OnRoadEstimateResponse,
    RecommendRequest,
    RecommendResponse,
)
from .scheduler import DailyDiscoveryScheduler
from .security import require_admin_user

store = HybridMotoStore()
orchestrator = AgentOrchestrator(store)
daily_scheduler = DailyDiscoveryScheduler(orchestrator)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    store.load_data()
    daily_scheduler.start()
    yield
    daily_scheduler.stop()


app = FastAPI(
    title="MotoRAG Multi-Agent Intelligence API",
    version="2.0.0",
    description="Hybrid Pinecone + SQL motorcycle RAG and 5-Agent daily launch discovery backend.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
@app.get("/health")
async def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "backend_engine": "python-fastapi",
        "chunks_loaded": len(store.chunks),
        "motorcycles_count": len(store.motorcycles),
        "pinecone_active": store.pinecone_active,
        "cache_hit_rate": store.query_cache.hit_rate,
        "daily_discovery_last_run": daily_scheduler.last_run_at,
    }


@app.get("/api/motorcycles", response_model=List[MotorcycleBrief])
@app.get("/motorcycles", response_model=List[MotorcycleBrief])
async def list_motorcycles(
    category: Optional[str] = Query(default=None),
    brand: Optional[str] = Query(default=None),
    maxPrice: Optional[float] = Query(default=None),
    search: Optional[str] = Query(default=None),
) -> List[MotorcycleBrief]:
    items = list(store.motorcycles)
    if category and category != "All":
        items = [m for m in items if m.body_type and category.lower() in m.body_type.lower()]
    if brand and brand != "All":
        items = [m for m in items if m.brand and brand.lower() == m.brand.lower()]
    if maxPrice is not None:
        items = [m for m in items if not m.ex_showroom_price_inr or m.ex_showroom_price_inr <= maxPrice]
    if search:
        q = search.lower()
        items = [
            m
            for m in items
            if q in (m.brand or "").lower() or q in (m.model or "").lower() or q in (m.body_type or "").lower()
        ]
    return items


@app.get("/api/motorcycles/{motorcycle_id}")
@app.get("/motorcycles/{motorcycle_id}")
async def motorcycle_detail(motorcycle_id: str) -> Dict[str, Any]:
    bike = next((m for m in store.motorcycles if m.motorcycle_id == motorcycle_id), None)
    if not bike:
        raise HTTPException(status_code=404, detail="Motorcycle not found")
    chunks = [
        {
            "chunk_id": c.get("chunk_id"),
            "text": c.get("text"),
            "youtube_url": format_youtube_embed(c.get("youtube_url")),
        }
        for c in store.chunks
        if c.get("motorcycle_id") == motorcycle_id
    ][:10]
    return {**bike.model_dump(), "chunks": chunks}


@app.get("/api/chunks/{chunk_id}")
@app.get("/chunks/{chunk_id}")
async def chunk_detail(chunk_id: str) -> Dict[str, Any]:
    c = store.chunks_by_id.get(chunk_id)
    if not c:
        raise HTTPException(status_code=404, detail="Chunk not found")
    specs = store.find_specs(c.get("brand"), c.get("model"))
    return {
        "chunk_id": c.get("chunk_id"),
        "motorcycle_id": c.get("motorcycle_id"),
        "brand": c.get("brand"),
        "model": c.get("model"),
        "variant": c.get("variant"),
        "youtube_url": format_youtube_embed(c.get("youtube_url")),
        "snippet": c.get("text", ""),
        "specs": specs.model_dump() if specs else None,
    }


@app.post("/api/ask", response_model=AskResponse)
@app.post("/ask", response_model=AskResponse)
async def ask(req: AskRequest) -> AskResponse:
    sources, criteria, cache_hit, backend = store.hybrid_search(
        query=req.question,
        brand=req.brand,
        motorcycle_id=req.motorcycle_id,
        body_type=req.body_type,
        top_k=req.top_k,
    )
    answer = store.format_grounded_synthesis(req.question, sources)
    return AskResponse(
        answer=answer,
        sources=sources,
        applied_criteria=criteria,
        cache_hit=cache_hit,
        retrieval_backend=backend,
    )


@app.post("/api/ask/stream")
async def ask_stream(req: AskRequest) -> StreamingResponse:
    sources, criteria, cache_hit, backend = store.hybrid_search(
        query=req.question,
        brand=req.brand,
        motorcycle_id=req.motorcycle_id,
        body_type=req.body_type,
        top_k=req.top_k,
    )

    async def event_generator():
        meta_payload = json.dumps({
            "sources": [s.model_dump() for s in sources],
            "applied_criteria": criteria,
            "cache_hit": cache_hit,
            "retrieval_backend": backend,
        })
        yield f"event: sources\ndata: {meta_payload}\n\n"
        async for chunk in store.stream_synthesis(req.question, sources):
            yield f"event: delta\ndata: {json.dumps({'text': chunk})}\n\n"
        yield f"event: done\ndata: {json.dumps({'ok': True})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.post("/api/agent/recommend", response_model=RecommendResponse)
async def agent_recommend(req: RecommendRequest) -> RecommendResponse:
    return await orchestrator.recommend(req)


@app.get("/api/agent/launches")
async def get_launches() -> Dict[str, Any]:
    return {
        "schedule_hour_utc": settings.daily_discovery_hour_utc,
        "last_run_at": daily_scheduler.last_run_at,
        "items": [d.model_dump() for d in orchestrator.discoveries],
    }


@app.post("/api/agent/discover", response_model=DiscoveryRunResponse)
async def trigger_discovery(
    apply_immediately: bool = Query(default=False),
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> DiscoveryRunResponse:
    res = await orchestrator.run_launch_discovery(apply_immediately=apply_immediately)
    daily_scheduler._save_state(res.items[0].discovered_at if res.items else "")
    return res


@app.post("/api/agent/watchdog", response_model=DiscoveryRunResponse)
async def trigger_watchdog(
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> DiscoveryRunResponse:
    return await orchestrator.run_price_watchdog()


@app.post("/api/compare/analyze", response_model=CompareAnalyzeResponse)
async def compare_analyze(req: CompareAnalyzeRequest) -> CompareAnalyzeResponse:
    return await orchestrator.analyze_compare(req.motorcycle_ids)


@app.post("/api/on-road-estimate", response_model=OnRoadEstimateResponse)
async def on_road_estimate(req: OnRoadEstimateRequest) -> OnRoadEstimateResponse:
    return calculate_on_road_cost(req)


@app.post("/api/benchmarks/run", response_model=BenchmarkRunResponse)
async def run_benchmarks() -> BenchmarkRunResponse:
    return await orchestrator.run_benchmark_guard()
