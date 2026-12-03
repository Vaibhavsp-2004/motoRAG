"""MotoRAG Python FastAPI Entrypoint — REST + SSE Streaming + Multi-Agent Scheduler."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, StreamingResponse

from .agents import AgentOrchestrator, calculate_on_road_cost
from .config import settings
from .db import sqlite_repo
from .embeddings import independent_vector_engine
from .images import motorcycle_image_resolver
from .rag import HybridMotoStore, format_youtube_embed
from .schemas import (
    AskRequest,
    AskResponse,
    BenchmarkRunResponse,
    CompareAnalyzeRequest,
    CompareAnalyzeResponse,
    DiscoveryRunResponse,
    EmbeddingSimilarityRequest,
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
    store.assert_pinecone_configured()
    store.ensure_pinecone_corpus_synced()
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
        "database": sqlite_repo.get_stats(),
        "chunks_loaded": len(store.chunks),
        "motorcycles_count": len(store.motorcycles),
        "pinecone_active": store.pinecone_active,
        "pinecone_compulsory": True,
        "vector_engine": independent_vector_engine.get_stats(),
        "cache_hit_rate": store.query_cache.hit_rate,
        "daily_discovery_last_run": daily_scheduler.last_run_at,
    }


@app.get("/api/embeddings/status")
@app.get("/embeddings/status")
async def embeddings_status() -> Dict[str, Any]:
    return {
        "independent_vector_engine": independent_vector_engine.get_stats(),
        "pinecone": {"compulsory": True, "configured": store.pinecone_active},
        "bm25_chunks": len(store.chunks),
    }


@app.post("/api/embeddings/similarity")
@app.post("/embeddings/similarity")
async def embeddings_similarity(req: EmbeddingSimilarityRequest) -> Dict[str, Any]:
    q_clean = req.query.strip()
    q_vec = independent_vector_engine.embed_text(q_clean, {"brand": req.brand, "body_type": req.body_type})
    pairwise = (
        independent_vector_engine.compare_texts(q_clean, [t for t in req.compare_to if t.strip()])
        if req.compare_to
        else None
    )

    def _flt(rec: Dict[str, Any]) -> bool:
        if req.brand and req.brand != "All" and (rec.get("brand") or "").lower() != req.brand.lower():
            return False
        if req.body_type and req.body_type != "All":
            sp = store.find_specs(rec.get("brand"), rec.get("model"))
            bt = ((sp.body_type if sp else None) or rec.get("body_type") or "").lower()
            if req.body_type.lower() not in bt:
                return False
        return True

    raw = independent_vector_engine.search_similar(
        q_clean,
        top_k=req.top_k * 3,
        query_specs={"brand": req.brand, "body_type": req.body_type},
        filter_fn=_flt,
    )
    seen = set()
    matches = []
    for m in raw:
        key = m.get("motorcycle_id") or f"{m.get('brand')}_{m.get('model')}".lower()
        if key in seen:
            continue
        seen.add(key)
        sp = store.find_specs(m.get("brand"), m.get("model"))
        rec = store.chunks_by_id.get(m.get("chunk_id") or "", {})
        yt = format_youtube_embed(rec.get("youtube_url"))
        matches.append({
            **m,
            "image_url": motorcycle_image_resolver.get_cached(m.get("brand"), m.get("model"), yt),
            "specs": sp.model_dump() if sp else None,
        })
        if len(matches) >= req.top_k:
            break

    return {
        "query": q_clean,
        "dimension": len(q_vec),
        "independent_of_agents": True,
        "pairwise_similarities": pairwise,
        "matches": matches,
    }


@app.get("/api/motorcycles/image")
@app.get("/motorcycles/image")
async def motorcycle_image(
    brand: str = Query(...),
    model: str = Query(...),
    youtube_url: Optional[str] = Query(default=None),
    redirect: bool = Query(default=False),
):
    resolved = await motorcycle_image_resolver.resolve(brand, model, youtube_url)
    if not resolved or not resolved.get("image_url"):
        raise HTTPException(status_code=404, detail="No verified model image found")
    if redirect:
        return RedirectResponse(url=resolved["image_url"], status_code=302)
    return resolved


@app.get("/api/motorcycles", response_model=List[MotorcycleBrief])
@app.get("/motorcycles", response_model=List[MotorcycleBrief])
async def list_motorcycles(
    category: Optional[str] = Query(default=None),
    brand: Optional[str] = Query(default=None),
    maxPrice: Optional[float] = Query(default=None),
    search: Optional[str] = Query(default=None),
) -> List[MotorcycleBrief]:
    items = sqlite_repo.query_motorcycles(
        category=category,
        brand=brand,
        max_price=maxPrice,
        search=search,
        specs_lookup=store.find_specs,
    )
    if not items and store.motorcycles:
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
