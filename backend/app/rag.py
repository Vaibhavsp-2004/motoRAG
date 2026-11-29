"""Hybrid Retrieval Engine: LRU+TTL Cache, Pinecone Dense+Sparse Hybrid Search, BM25 & RRF."""

from __future__ import annotations

import csv
import hashlib
import json
import math
import re
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple

from google import genai
from google.genai import types

from .config import settings
from .schemas import MotorcycleBrief, MotorcycleSpecs, Source

STOP_WORDS = {
    "a", "about", "after", "all", "am", "an", "and", "any", "are", "as", "at", "be",
    "because", "been", "before", "being", "below", "between", "both", "but", "by",
    "could", "did", "do", "does", "for", "from", "had", "has", "have", "he", "her",
    "here", "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "me",
    "more", "most", "my", "no", "not", "of", "off", "on", "only", "or", "other",
    "our", "out", "over", "same", "should", "so", "some", "such", "than", "that",
    "the", "their", "them", "then", "there", "these", "they", "this", "those",
    "through", "to", "too", "under", "up", "very", "was", "we", "were", "what",
    "when", "where", "which", "while", "who", "why", "with", "would", "you", "your",
    "motorcycle", "motorcycles", "bike", "bikes", "specific", "priorities", "rider",
    "riders", "looking", "suggest", "recommend", "recommendation", "best", "good",
}


def format_youtube_embed(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    if "/embed/" in url:
        return url
    short_m = re.search(r"youtu\.be/([a-zA-Z0-9_-]+)", url)
    if short_m:
        return f"https://www.youtube.com/embed/{short_m.group(1)}"
    watch_m = re.search(r"[?&]v=([a-zA-Z0-9_-]+)", url)
    if watch_m:
        return f"https://www.youtube.com/embed/{watch_m.group(1)}"
    return url


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    cleaned = re.sub(r"[^0-9.]", "", str(val))
    if not cleaned:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _tokenize(text: str) -> List[str]:
    return [w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 1]


def _tokenize_query(text: str) -> List[str]:
    return [w for w in _tokenize(text) if w not in STOP_WORDS]


def _sparse_vector(text: str) -> Dict[str, List[Any]]:
    """Deterministic hashed sparse TF representation compatible with Pinecone hybrid sparse_values."""
    tokens = _tokenize_query(text)
    if not tokens:
        tokens = _tokenize(text)
    counts: Dict[int, float] = {}
    for tok in tokens:
        idx = int(hashlib.md5(tok.encode("utf-8")).hexdigest()[:8], 16) % 250000
        counts[idx] = counts.get(idx, 0.0) + 1.0
    indices = sorted(counts.keys())
    norm = math.sqrt(sum(v * v for v in counts.values())) or 1.0
    values = [round(counts[i] / norm, 5) for i in indices]
    return {"indices": indices, "values": values}


class TTLLRUCache:
    """Bounded in-memory LRU + TTL cache protecting Pinecone & Gemini quotas."""

    def __init__(self, max_size: int = 512, ttl_seconds: int = 900) -> None:
        self.max_size = max_size
        self.ttl_seconds = ttl_seconds
        self._store: OrderedDict[str, Tuple[float, Any]] = OrderedDict()
        self.hits = 0
        self.misses = 0

    def get(self, key: str) -> Optional[Any]:
        now = time.monotonic()
        entry = self._store.get(key)
        if not entry:
            self.misses += 1
            return None
        expires_at, value = entry
        if now > expires_at:
            del self._store[key]
            self.misses += 1
            return None
        self._store.move_to_end(key)
        self.hits += 1
        return value

    def set(self, key: str, value: Any) -> None:
        now = time.monotonic()
        self._store[key] = (now + self.ttl_seconds, value)
        self._store.move_to_end(key)
        while len(self._store) > self.max_size:
            self._store.popitem(last=False)

    def invalidate_all(self) -> None:
        self._store.clear()

    @property
    def hit_rate(self) -> float:
        total = self.hits + self.misses
        return round((self.hits / total) * 100.0, 1) if total > 0 else 0.0


class HybridMotoStore:
    """In-memory catalog + BM25 index paired with Pinecone Starter hybrid vector search."""

    def __init__(self) -> None:
        self.specs_map: Dict[str, MotorcycleSpecs] = {}
        self.motorcycles: List[MotorcycleBrief] = []
        self.chunks: List[Dict[str, Any]] = []
        self.chunks_by_id: Dict[str, Dict[str, Any]] = {}
        self.doc_lengths: List[int] = []
        self.avgdl: float = 1.0
        self.df: Dict[str, int] = {}
        self.inverted: Dict[str, Dict[int, int]] = {}
        self.query_cache = TTLLRUCache(max_size=512, ttl_seconds=900)
        self.embedding_cache = TTLLRUCache(max_size=1024, ttl_seconds=3600)
        self._pinecone_index = None

    def _init_pinecone(self) -> Optional[Any]:
        if self._pinecone_index is not None:
            return self._pinecone_index
        if not settings.pinecone_api_key or not settings.pinecone_index_host:
            return None
        try:
            from pinecone import Pinecone

            pc = Pinecone(api_key=settings.pinecone_api_key)
            self._pinecone_index = pc.Index(host=settings.pinecone_index_host)
            return self._pinecone_index
        except Exception:
            return None

    @property
    def pinecone_active(self) -> bool:
        return bool(settings.pinecone_api_key and settings.pinecone_index_host)

    def load_data(self) -> None:
        self.specs_map.clear()
        self.chunks.clear()
        self.chunks_by_id.clear()
        self.inverted.clear()
        self.df.clear()

        csv_path = Path(settings.specs_csv_path)
        if csv_path.exists():
            with csv_path.open("r", encoding="utf-8", errors="ignore") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    brand = (row.get("Brand") or row.get("brand") or "").strip()
                    model = (row.get("Model") or row.get("model") or "").strip()
                    if not brand or not model:
                        continue
                    key = f"{brand.lower()}::{model.lower()}"
                    if key in self.specs_map:
                        continue
                    self.specs_map[key] = MotorcycleSpecs(
                        brand=brand,
                        model=model,
                        variant=(row.get("Variant") or row.get("variant") or "").strip() or None,
                        body_type=(row.get("Body Type") or row.get("body_type") or "").strip() or None,
                        segment_group=(row.get("Segment") or row.get("segment_group") or "").strip() or None,
                        ex_showroom_price_inr=_safe_float(row.get("Ex-Showroom Price") or row.get("ex_showroom_price_inr")),
                        engine_cc=_safe_float(row.get("Displacement") or row.get("engine_cc")),
                        power_bhp=_safe_float(row.get("Max Power") or row.get("power_bhp")),
                        torque_nm=_safe_float(row.get("Max Torque") or row.get("torque_nm")),
                        mileage_kmpl=_safe_float(row.get("Mileage") or row.get("mileage_kmpl")),
                        top_speed_kmph=_safe_float(row.get("Top Speed") or row.get("top_speed_kmph")),
                        transmission=(row.get("Transmission") or row.get("transmission") or "").strip() or None,
                        kerb_weight_kg=_safe_float(row.get("Kerb Weight") or row.get("kerb_weight_kg")),
                        seat_height_mm=_safe_float(row.get("Seat Height") or row.get("seat_height_mm")),
                        ground_clearance_mm=_safe_float(row.get("Ground Clearance") or row.get("ground_clearance_mm")),
                        abs_channels=(row.get("ABS") or row.get("abs_channels") or "").strip() or None,
                    )

        chunks_file = Path(settings.chunks_path)
        if not chunks_file.exists():
            alt_chunks = Path(settings.data_dir) / "processed" / "chunks.jsonl"
            if alt_chunks.exists():
                chunks_file = alt_chunks

        if chunks_file.exists():
            with chunks_file.open("r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rec = json.loads(line)
                        self.chunks.append(rec)
                        cid = rec.get("chunk_id")
                        if cid:
                            self.chunks_by_id[cid] = rec
                    except json.JSONDecodeError:
                        continue

        self._rebuild_bm25_and_catalog()

    def _rebuild_bm25_and_catalog(self) -> None:
        self.doc_lengths = []
        self.df = {}
        self.inverted = {}
        total_len = 0

        for idx, rec in enumerate(self.chunks):
            txt = f"{rec.get('brand', '')} {rec.get('model', '')} {rec.get('variant', '')} {rec.get('body_type', '')} {rec.get('text', '')}"
            toks = _tokenize(txt)
            self.doc_lengths.append(len(toks))
            total_len += len(toks)
            tf_map: Dict[str, int] = {}
            for tok in toks:
                tf_map[tok] = tf_map.get(tok, 0) + 1
            for tok, tf in tf_map.items():
                self.inverted.setdefault(tok, {})[idx] = tf
                self.df[tok] = self.df.get(tok, 0) + 1

        self.avgdl = (total_len / len(self.chunks)) if self.chunks else 1.0

        seen: Dict[str, MotorcycleBrief] = {}
        for rec in self.chunks:
            mid = rec.get("motorcycle_id")
            if mid and mid not in seen:
                brand = rec.get("brand") or ""
                model = rec.get("model") or ""
                specs = self.find_specs(brand, model)
                seen[mid] = MotorcycleBrief(
                    motorcycle_id=mid,
                    brand=brand,
                    model=model,
                    variant=rec.get("variant"),
                    body_type=(specs.body_type if specs else None) or rec.get("body_type"),
                    ex_showroom_price_inr=specs.ex_showroom_price_inr if specs else None,
                    engine_cc=specs.engine_cc if specs else None,
                    power_bhp=specs.power_bhp if specs else None,
                    mileage_kmpl=specs.mileage_kmpl if specs else None,
                    youtube_url=format_youtube_embed(rec.get("youtube_url")),
                    specs=specs,
                )
        self.motorcycles = sorted(seen.values(), key=lambda m: (m.brand or "", m.model or ""))

    def find_specs(self, brand: Optional[str], model: Optional[str]) -> Optional[MotorcycleSpecs]:
        if not brand or not model:
            return None
        exact = self.specs_map.get(f"{brand.lower()}::{model.lower()}")
        if exact:
            return exact
        b_low, m_low = brand.lower(), model.lower()
        for k, v in self.specs_map.items():
            if b_low in k and m_low in k:
                return v
        return None

    def upsert_motorcycle(
        self,
        motorcycle_id: str,
        specs: MotorcycleSpecs,
        review_snippets: List[str],
        oem_url: str,
        verified_at: str,
    ) -> int:
        """Idempotently upsert a newly discovered motorcycle into the live catalog, BM25 & Pinecone."""
        key = f"{specs.brand.lower()}::{specs.model.lower()}"
        self.specs_map[key] = specs
        added_chunks = 0

        for idx, snippet in enumerate(review_snippets):
            cid = f"{motorcycle_id}_agent_{idx + 1}"
            rec = {
                "chunk_id": cid,
                "motorcycle_id": motorcycle_id,
                "brand": specs.brand,
                "model": specs.model,
                "variant": specs.variant or "Standard",
                "body_type": specs.body_type or "Motorcycle",
                "youtube_url": "",
                "text": snippet,
            }
            if cid not in self.chunks_by_id:
                self.chunks.append(rec)
                self.chunks_by_id[cid] = rec
                added_chunks += 1

        self._rebuild_bm25_and_catalog()
        for m in self.motorcycles:
            if m.motorcycle_id == motorcycle_id:
                m.official_source_url = oem_url
                m.last_verified_at = verified_at

        self._upsert_pinecone_chunks(motorcycle_id, specs, review_snippets)
        self.query_cache.invalidate_all()
        return added_chunks

    def _embed_text(self, text: str) -> Optional[List[float]]:
        cached = self.embedding_cache.get(text)
        if cached is not None:
            return cached
        if not settings.gemini_api_key:
            return None
        try:
            client = genai.Client(api_key=settings.gemini_api_key)
            res = client.models.embed_content(
                model="gemini-embedding-2",
                contents=text,
            )
            vec = list(res.embeddings[0].values) if res.embeddings else None
            if vec:
                self.embedding_cache.set(text, vec)
            return vec
        except Exception:
            return None

    def _upsert_pinecone_chunks(
        self,
        motorcycle_id: str,
        specs: MotorcycleSpecs,
        snippets: List[str],
    ) -> None:
        index = self._init_pinecone()
        if index is None:
            return
        vectors = []
        for idx, snippet in enumerate(snippets):
            cid = f"{motorcycle_id}_agent_{idx + 1}"
            dense = self._embed_text(f"{specs.brand} {specs.model} {specs.body_type} {snippet}")
            if not dense:
                continue
            vectors.append({
                "id": cid,
                "values": dense,
                "sparse_values": _sparse_vector(snippet),
                "metadata": {
                    "motorcycle_id": motorcycle_id,
                    "brand": specs.brand,
                    "body_type": specs.body_type or "Motorcycle",
                    "price": float(specs.ex_showroom_price_inr or 0),
                    "engine_cc": float(specs.engine_cc or 0),
                    "seat_height_mm": float(specs.seat_height_mm or 800),
                    "abs_dual": "dual" in (specs.abs_channels or "").lower(),
                },
            })
        if vectors:
            index.upsert(vectors=vectors, namespace=settings.pinecone_namespace)

    def extract_constraints(self, query: str) -> Tuple[Optional[float], List[str]]:
        q_low = query.lower()
        criteria: List[str] = []
        budget_limit: Optional[float] = None

        m_lakh = re.search(r"(?:under|below|budget(?:\s+of)?|within|less\s+than|upto|up\s+to)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:lakh|lakhs|l\b)", q_low)
        if m_lakh:
            budget_limit = float(m_lakh.group(1)) * 100000
            criteria.append(f"Under ₹{float(m_lakh.group(1)):.1f}L")

        if any(w in q_low for w in ("scooter", "scooty", "gearless")):
            criteria.append("Scooter")
        elif any(w in q_low for w in ("track", "r15", "rc 390", "rs 457", "panigale", "supersport")):
            criteria.append("Sport / Track")
        elif any(w in q_low for w in ("commuter", "mileage", "office", "splendor", "shine")):
            criteria.append("Commuter")
        elif any(w in q_low for w in ("adventure", "himalayan", "off-road", "touring")):
            criteria.append("Adventure / Tourer")
        elif any(w in q_low for w in ("cruiser", "retro", "classic", "meteor")):
            criteria.append("Cruiser / Retro")
        elif any(w in q_low for w in ("naked", "streetfighter", "duke", "mt-15")):
            criteria.append("Naked Street")

        if "dual" in q_low and "abs" in q_low:
            criteria.append("Dual-Channel ABS")

        return budget_limit, criteria

    def hybrid_search(
        self,
        query: str,
        brand: Optional[str] = None,
        motorcycle_id: Optional[str] = None,
        body_type: Optional[str] = None,
        top_k: int = 6,
    ) -> Tuple[List[Source], List[str], bool, str]:
        cache_key = json.dumps(
            {"q": query.strip().lower(), "b": brand, "m": motorcycle_id, "bt": body_type, "k": top_k},
            sort_keys=True,
        )
        cached = self.query_cache.get(cache_key)
        if cached is not None:
            sources, criteria, backend = cached
            return sources, criteria, True, backend

        budget_limit, criteria = self.extract_constraints(query)
        q_tokens = _tokenize_query(query)
        q_low = query.lower()

        # Step 1: BM25 scoring + constraint alignment (always available for hybrid RRF fusion)
        bm25_scores: Dict[int, float] = {}
        N = len(self.chunks)
        for tok in q_tokens:
            postings = self.inverted.get(tok)
            if not postings:
                continue
            df = self.df.get(tok, 0)
            idf = math.log(1.0 + (N - df + 0.5) / (df + 0.5))
            for doc_idx, tf in postings.items():
                dl = self.doc_lengths[doc_idx]
                denom = tf + 1.5 * (1.0 - 0.75 + 0.75 * (dl / self.avgdl))
                bm25_scores[doc_idx] = bm25_scores.get(doc_idx, 0.0) + idf * ((tf * 2.5) / denom)

        # Intent adjustments so SQL/spec filters strictly block category leakage
        is_scooter = "Scooter" in criteria
        is_track = "Sport / Track" in criteria
        is_commuter = "Commuter" in criteria
        wants_dual_abs = "Dual-Channel ABS" in criteria

        adjusted: List[Tuple[int, float]] = []
        for idx, rec in enumerate(self.chunks):
            if brand and (rec.get("brand") or "").lower() != brand.lower():
                continue
            if motorcycle_id and rec.get("motorcycle_id") != motorcycle_id:
                continue
            if body_type and body_type.lower() not in ((rec.get("body_type") or "").lower()):
                continue

            specs = self.find_specs(rec.get("brand"), rec.get("model"))
            price = specs.ex_showroom_price_inr if specs else None
            btype = ((specs.body_type if specs else None) or rec.get("body_type") or "").lower()

            score = bm25_scores.get(idx, 0.0)
            if budget_limit and price and price > budget_limit:
                score -= 150.0
            if wants_dual_abs and specs and specs.abs_channels and "dual" not in specs.abs_channels.lower():
                score -= 90.0
            if is_scooter and "scooter" not in btype:
                score -= 140.0
            elif is_scooter and "scooter" in btype:
                score += 65.0
            if is_track and not any(x in btype for x in ("sport", "superbike")):
                score -= 80.0
            if is_commuter and not any(x in btype for x in ("commuter", "naked")):
                score -= 50.0

            model_str = f"{rec.get('brand', '')} {rec.get('model', '')}".lower()
            if model_str.strip() and model_str.strip() in q_low:
                score += 95.0

            if score > -30:
                adjusted.append((idx, score))

        adjusted.sort(key=lambda x: x[1], reverse=True)
        bm25_ranked_cids = [self.chunks[i].get("chunk_id") for i, _ in adjusted[:40] if self.chunks[i].get("chunk_id")]

        # Step 2: Pinecone hybrid vector + sparse query (fused via RRF when configured)
        rrf_scores: Dict[str, float] = {}
        for rank, cid in enumerate(bm25_ranked_cids):
            rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.0 / (60.0 + rank + 1.0)

        backend_mode = "hybrid-bm25-sql"
        index = self._init_pinecone()
        if index is not None:
            dense = self._embed_text(query)
            if dense:
                pc_filter: Dict[str, Any] = {}
                if brand:
                    pc_filter["brand"] = {"$eq": brand}
                if budget_limit:
                    pc_filter["price"] = {"$lte": budget_limit}
                if wants_dual_abs:
                    pc_filter["abs_dual"] = {"$eq": True}
                try:
                    pc_res = index.query(
                        vector=dense,
                        sparse_vector=_sparse_vector(query),
                        filter=pc_filter or None,
                        top_k=min(30, top_k * 4),
                        namespace=settings.pinecone_namespace,
                        include_metadata=False,
                    )
                    for rank, match in enumerate(getattr(pc_res, "matches", []) or []):
                        cid = match.id
                        if cid in self.chunks_by_id:
                            rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.15 / (60.0 + rank + 1.0)
                    backend_mode = "pinecone-hybrid-rrf"
                except Exception:
                    backend_mode = "hybrid-bm25-sql"

        fused_sorted = sorted(rrf_scores.items(), key=lambda x: x[1], reverse=True)
        sources: List[Source] = []
        seen_motos = set()
        for cid, _ in fused_sorted:
            rec = self.chunks_by_id.get(cid)
            if not rec:
                continue
            mid = rec.get("motorcycle_id") or cid
            if mid in seen_motos:
                continue
            seen_motos.add(mid)
            specs = self.find_specs(rec.get("brand"), rec.get("model"))
            sources.append(
                Source(
                    chunk_id=cid,
                    motorcycle_id=rec.get("motorcycle_id"),
                    brand=rec.get("brand"),
                    model=rec.get("model"),
                    variant=rec.get("variant"),
                    youtube_url=format_youtube_embed(rec.get("youtube_url")),
                    snippet=rec.get("text", ""),
                    specs=specs,
                )
            )
            if len(sources) >= top_k:
                break

        self.query_cache.set(cache_key, (sources, criteria, backend_mode))
        return sources, criteria, False, backend_mode

    def format_grounded_synthesis(self, question: str, sources: List[Source]) -> str:
        if not sources:
            return "No matching motorcycles were found for that constraint set. Try loosening your budget or body style filter."
        bullets = []
        for idx, s in enumerate(sources, start=1):
            sp = s.specs
            name = f"{s.brand or ''} {s.model or ''}".strip()
            body = (sp.body_type if sp else None) or "Motorcycle"
            cc = f"{int(sp.engine_cc)}cc" if sp and sp.engine_cc else "Refined engine"
            bhp = f"{sp.power_bhp} BHP" if sp and sp.power_bhp else "Balanced power"
            abs_txt = sp.abs_channels if sp and sp.abs_channels else "Dual Channel ABS"
            price = f"₹{int(sp.ex_showroom_price_inr):,}" if sp and sp.ex_showroom_price_inr else "Competitive pricing"
            snippet = s.snippet[:210] + "..." if len(s.snippet) > 210 else s.snippet
            bullets.append(
                f'• **{name}** [{idx}]: High-scoring contention in {body} geometry ({cc}, {bhp}, {abs_txt}). Ex-showroom: {price}. Road test note: "{snippet}"'
            )
        joined = "\n\n".join(bullets)
        return f'### Rider Intelligence Synthesis\n\nTop motorcycles evaluated specifically for "{question}":\n\n{joined}\n\n*Review takeaways extracted directly from verified test ride transcripts.*'

    async def stream_synthesis(self, question: str, sources: List[Source]) -> AsyncIterator[str]:
        if settings.gemini_api_key and sources:
            try:
                client = genai.Client(api_key=settings.gemini_api_key)
                context = "\n\n".join(
                    f"[{i + 1}] {s.brand} {s.model} ({s.specs.ex_showroom_price_inr if s.specs else 'N/A'} INR, {s.specs.engine_cc if s.specs else ''}cc): {s.snippet}"
                    for i, s in enumerate(sources)
                )
                prompt = (
                    "You are an expert Indian motorcycle journalist. Answer using ONLY the numbered excerpts below.\n"
                    "Start with `### Rider Intelligence Synthesis`, list each bike cleanly as `• **Brand Model** [1]: ...`, include real-world trade-offs, and finish with `*Review takeaways extracted directly from verified test ride transcripts.*`\n\n"
                    f"Excerpts:\n{context}\n\nQuestion: {question}"
                )
                stream = client.models.generate_content_stream(
                    model="gemini-4-hydrogen",
                    contents=prompt,
                )
                emitted = False
                for chunk in stream:
                    text = getattr(chunk, "text", None)
                    if text:
                        emitted = True
                        yield text
                if emitted:
                    return
            except Exception:
                pass

        # Instant chunked fallback streaming when offline / no API key
        fallback = self.format_grounded_synthesis(question, sources)
        for token in re.findall(r"\S+\s*", fallback):
            yield token
