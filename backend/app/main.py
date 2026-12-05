"""MotoRAG Python FastAPI Entrypoint — REST + SSE Streaming + Multi-Agent Scheduler + SPA Serving."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .agents import AgentOrchestrator, calculate_on_road_cost
from .config import settings
from .db import sqlite_repo
from .embeddings import independent_vector_engine
from .images import motorcycle_image_resolver
from .rag import HybridMotoStore, format_youtube_embed
from .schemas import (
    AskRequest,
    AskResponse,
    BatchVariantResearchRequest,
    BatchVariantResearchResponse,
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
    SemanticIndexRequest,
    SemanticIndexResponse,
    VariantResearchRequest,
    VariantResearchResponse,
)
from .scheduler import DailyDiscoveryScheduler
from .security import require_admin_user

store = HybridMotoStore()
orchestrator = AgentOrchestrator(store)
daily_scheduler = DailyDiscoveryScheduler(orchestrator)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    store.load_data()
    if store.pinecone_active:
        asyncio.create_task(asyncio.to_thread(store.ensure_pinecone_corpus_synced))

    async def _initial_discovery() -> None:
        if not orchestrator.discoveries:
            try:
                await orchestrator.run_launch_discovery(apply_immediately=False)
            except Exception:
                pass

    asyncio.create_task(_initial_discovery())
    daily_scheduler.start()
    yield
    daily_scheduler.stop()


app = FastAPI(
    title="MotoRAG Multi-Agent Intelligence API",
    version="2.0.0",
    description="Hybrid Pinecone + SQLite motorcycle RAG and 5-Agent daily launch discovery backend.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_coop_header(request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
    return response


@app.get("/api/health")
@app.get("/health")
async def health() -> Dict[str, Any]:
    if store.pinecone_active:
        store.refresh_pinecone_count()
    pc_status = store.get_pinecone_status()
    return {
        "status": "ok",
        "backend_engine": "python-fastapi",
        "database": sqlite_repo.get_stats(),
        "chunks_loaded": len(store.chunks),
        "motorcycles_count": len(store.motorcycles),
        "specs_loaded": len(store.specs_map),
        "pinecone_active": store.pinecone_active,
        "pinecone_compulsory": True,
        "pinecone_status": pc_status,
        "vector_engine": independent_vector_engine.get_stats(),
        "cache_hit_rate": store.query_cache.hit_rate,
        "daily_discovery_last_run": daily_scheduler.last_run_at,
    }


@app.get("/api/embeddings/status")
@app.get("/embeddings/status")
async def embeddings_status() -> Dict[str, Any]:
    if store.pinecone_active:
        store.refresh_pinecone_count()
    return {
        "independent_vector_engine": independent_vector_engine.get_stats(),
        "pinecone": store.get_pinecone_status(),
        "bm25_chunks": len(store.chunks),
        "features_indexed": len(store.features_map),
        "semantic_embeddings_db": sqlite_repo.count_chunk_embeddings(),
        "reranker": {
            "primary": "pinecone:bge-reranker-v2-m3" if store.pinecone_active else "local-cross-encoder",
            "fallback": "gemini:gemini-3.1-flash-lite" if settings.gemini_api_key else "local-cross-encoder",
        },
    }


@app.post("/api/embeddings/index-semantic", response_model=SemanticIndexResponse)
async def index_semantic_embeddings_endpoint(
    req: SemanticIndexRequest,
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> SemanticIndexResponse:
    return await asyncio.to_thread(
        store.index_semantic_embeddings,
        req.batch_limit,
        req.force_reembed,
        req.sync_pinecone,
    )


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

    search_mode = "independent-local-dense-1024d"
    sem_q = store._embed_semantic_query_cached(q_clean)
    raw = []
    if sem_q is not None:
        raw = independent_vector_engine.search_semantic(sem_q, top_k=req.top_k * 3, filter_fn=_flt)
        if raw:
            search_mode = f"semantic:{independent_vector_engine._semantic_model}"

    if not raw:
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
        "search_mode": search_mode,
        "semantic_embeddings_count": len(independent_vector_engine._semantic_vectors),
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
    proxy: bool = Query(default=False),
):
    resolved = await motorcycle_image_resolver.resolve(brand, model, youtube_url)
    if not resolved or not resolved.get("image_url"):
        raise HTTPException(status_code=404, detail="No verified model image found")

    target_url = resolved["image_url"]
    for m in store.motorcycles:
        if (m.brand or "").lower() == brand.strip().lower() and (m.model or "").lower() == model.strip().lower():
            m.image_url = target_url

    if proxy or redirect:
        fetched = await motorcycle_image_resolver.fetch_image_bytes(target_url)
        if fetched:
            content, media_type = fetched
            return Response(
                content=content,
                media_type=media_type,
                headers={"Cache-Control": "public, max-age=86400"},
            )
        if redirect:
            return RedirectResponse(url=target_url, status_code=302)
        raise HTTPException(status_code=502, detail="Unable to stream verified image upstream")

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
    for m in items:
        if not m.image_url:
            m.image_url = motorcycle_image_resolver.get_cached(m.brand, m.model, m.youtube_url)
    return items


@app.get("/api/motorcycles/{motorcycle_id}")
@app.get("/motorcycles/{motorcycle_id}")
async def motorcycle_detail(motorcycle_id: str) -> Dict[str, Any]:
    bike = sqlite_repo.get_motorcycle_by_id(motorcycle_id, store.find_specs) or next(
        (m for m in store.motorcycles if m.motorcycle_id == motorcycle_id),
        None,
    )
    if not bike:
        raise HTTPException(status_code=404, detail="Motorcycle not found")

    raw_chunks = sqlite_repo.get_chunks_by_motorcycle_id(motorcycle_id, 10)
    if not raw_chunks:
        raw_chunks = [c for c in store.chunks if c.get("motorcycle_id") == motorcycle_id][:10]

    chunks = [
        {
            "chunk_id": c.get("chunk_id"),
            "text": c.get("text"),
            "youtube_url": format_youtube_embed(c.get("youtube_url")),
        }
        for c in raw_chunks
    ]

    img_url = bike.image_url or motorcycle_image_resolver.get_cached(bike.brand, bike.model, bike.youtube_url)
    if (not img_url or "ytimg.com" in img_url) and bike.brand and bike.model:
        live_resolved = await motorcycle_image_resolver.resolve(bike.brand, bike.model, bike.youtube_url)
        if live_resolved and live_resolved.get("image_url"):
            img_url = live_resolved["image_url"]
            bike.image_url = img_url

    variants = sqlite_repo.get_variants(motorcycle_id, bike.brand, bike.model)
    payload = bike.model_dump()
    payload["image_url"] = img_url
    payload["chunks"] = chunks
    payload["variants"] = [v.model_dump() for v in variants]
    payload["variant_count"] = len(variants)
    return payload


@app.get("/api/chunks/{chunk_id}")
@app.get("/chunks/{chunk_id}")
async def chunk_detail(chunk_id: str) -> Dict[str, Any]:
    c = store.chunks_by_id.get(chunk_id)
    if not c:
        raise HTTPException(status_code=404, detail="Chunk not found")
    specs = store.find_specs(c.get("brand"), c.get("model"))
    yt_embed = format_youtube_embed(c.get("youtube_url"))
    return {
        "chunk_id": c.get("chunk_id"),
        "motorcycle_id": c.get("motorcycle_id"),
        "brand": c.get("brand"),
        "model": c.get("model"),
        "variant": c.get("variant"),
        "youtube_url": yt_embed,
        "image_url": motorcycle_image_resolver.get_cached(c.get("brand"), c.get("model"), yt_embed),
        "snippet": c.get("text", ""),
        "specs": specs.model_dump() if specs else None,
    }


@app.post("/api/ask", response_model=AskResponse)
@app.post("/ask", response_model=AskResponse)
async def ask(req: AskRequest) -> AskResponse:
    try:
        sources, criteria, cache_hit, backend, reranker_used, sem_active = store.hybrid_search(
            query=req.question,
            brand=req.brand,
            motorcycle_id=req.motorcycle_id,
            body_type=req.body_type,
            top_k=req.top_k,
            rerank=req.rerank,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    answer = await store.generate_answer(req.question, sources)
    return AskResponse(
        answer=answer,
        sources=sources,
        applied_criteria=criteria,
        cache_hit=cache_hit,
        retrieval_backend=backend,
        reranker_used=reranker_used,
        semantic_embeddings_active=sem_active,
    )


@app.post("/api/ask/stream")
async def ask_stream(req: AskRequest) -> StreamingResponse:
    try:
        sources, criteria, cache_hit, backend, reranker_used, sem_active = store.hybrid_search(
            query=req.question,
            brand=req.brand,
            motorcycle_id=req.motorcycle_id,
            body_type=req.body_type,
            top_k=req.top_k,
            rerank=req.rerank,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    async def event_generator():
        meta_payload = json.dumps({
            "sources": [s.model_dump() for s in sources],
            "applied_criteria": criteria,
            "cache_hit": cache_hit,
            "retrieval_backend": backend,
            "reranker_used": reranker_used,
            "semantic_embeddings_active": sem_active,
        })
        yield f"event: sources\ndata: {meta_payload}\n\n"
        async for chunk in store.stream_synthesis(req.question, sources):
            yield f"event: delta\ndata: {json.dumps({'text': chunk})}\n\n"
        yield f"event: done\ndata: {json.dumps({'ok': True})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.post("/api/agent/recommend", response_model=RecommendResponse)
async def agent_recommend(req: RecommendRequest) -> RecommendResponse:
    try:
        return await orchestrator.recommend(req)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/agent/launches")
async def get_launches() -> Dict[str, Any]:
    return {
        "schedule_hour_utc": settings.daily_discovery_hour_utc,
        "last_run_at": daily_scheduler.last_run_at,
        "items": [d.model_dump() for d in orchestrator.discoveries],
        "runs": sqlite_repo.load_agent_runs(),
    }


@app.post("/api/agent/discover", response_model=DiscoveryRunResponse)
async def trigger_discovery(
    apply_immediately: bool = Query(default=False),
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> DiscoveryRunResponse:
    res = await orchestrator.run_launch_discovery(apply_immediately=apply_immediately)
    daily_scheduler._save_state(res.items[0].discovered_at if res.items else "")
    return res


@app.post("/api/agent/launches/{discovery_id}/apply")
async def apply_launch(
    discovery_id: str,
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> Dict[str, Any]:
    result = orchestrator.apply_discovery(discovery_id)
    if not result:
        raise HTTPException(status_code=404, detail="Launch discovery not found")
    item = result.get("item")
    if item and getattr(item, "brand", None) and getattr(item, "model", None):
        async def _enrich_variants_bg(b: str, m: str) -> None:
            try:
                await orchestrator.research_variants(brand=b, model=m, force_refresh=False)
            except Exception:
                pass

        asyncio.create_task(_enrich_variants_bg(str(item.brand), str(item.model)))
    return result


@app.post("/api/agent/launches/{discovery_id}/reject")
async def reject_launch(
    discovery_id: str,
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> Dict[str, Any]:
    result = orchestrator.reject_discovery(discovery_id)
    if not result:
        raise HTTPException(status_code=404, detail="Launch discovery not found")
    return result


@app.post("/api/agent/watchdog", response_model=DiscoveryRunResponse)
async def trigger_watchdog(
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> DiscoveryRunResponse:
    return await orchestrator.run_price_watchdog()


@app.post("/api/agent/variants/research", response_model=VariantResearchResponse)
async def research_variants_endpoint(req: VariantResearchRequest) -> VariantResearchResponse:
    try:
        return await orchestrator.research_variants(
            motorcycle_id=req.motorcycle_id,
            brand=req.brand,
            model=req.model,
            force_refresh=req.force_refresh,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Variant research failed: {exc}") from exc


@app.post("/api/agent/variants/batch", response_model=BatchVariantResearchResponse)
async def batch_research_variants_endpoint(
    req: BatchVariantResearchRequest,
    _admin: Dict[str, Any] = Depends(require_admin_user),
) -> BatchVariantResearchResponse:
    return await orchestrator.research_variants_batch(
        limit=req.limit,
        force_refresh=req.force_refresh,
    )


@app.post("/api/compare/analyze", response_model=CompareAnalyzeResponse)
async def compare_analyze(req: CompareAnalyzeRequest) -> CompareAnalyzeResponse:
    return await orchestrator.analyze_compare(req.motorcycle_ids)


@app.post("/api/on-road-estimate", response_model=OnRoadEstimateResponse)
async def on_road_estimate(req: OnRoadEstimateRequest) -> OnRoadEstimateResponse:
    return calculate_on_road_cost(req)


@app.post("/api/benchmarks/run", response_model=BenchmarkRunResponse)
async def run_benchmarks() -> BenchmarkRunResponse:
    try:
        return await orchestrator.run_benchmark_guard()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# --- Production SPA Frontend Serving (Single-Server Render Deployment) ---
_dist_path = Path(settings.dist_dir)
_public_path = Path(__file__).resolve().parents[2] / "public"
_assets_path = _dist_path / "assets"
if _assets_path.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_assets_path)), name="spa-assets")


@app.get("/favicon.ico", include_in_schema=False)
async def favicon_ico():
    for candidate in (
        _dist_path / "favicon.ico",
        _public_path / "favicon.ico",
    ):
        if candidate.is_file():
            return FileResponse(
                str(candidate),
                media_type="image/x-icon",
                headers={"Cache-Control": "public, max-age=3600"},
            )
    for png_candidate in (
        _dist_path / "favicon-32x32.png",
        _public_path / "favicon-32x32.png",
        _dist_path / "assets" / "aistudio" / "motorag_final_logo_9ee9859d.png",
        _public_path / "assets" / "aistudio" / "motorag_final_logo_9ee9859d.png",
    ):
        if png_candidate.is_file():
            return FileResponse(
                str(png_candidate),
                media_type="image/png",
                headers={"Cache-Control": "public, max-age=3600"},
            )
    return JSONResponse({"error": "Not found"}, status_code=404)


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        return JSONResponse({"error": "Not found"}, status_code=404)

    if full_path:
        for root_dir in (_dist_path, _public_path):
            candidate = (root_dir / full_path).resolve()
            if candidate.is_file() and str(candidate).startswith(str(root_dir.resolve())):
                return FileResponse(str(candidate))

    index_html = _dist_path / "index.html"
    if index_html.is_file():
        return FileResponse(str(index_html))

    return JSONResponse(
        {
            "message": "MotoRAG FastAPI Backend active. Build frontend static assets into dist/ or run Vite dev server."
        }
    )
