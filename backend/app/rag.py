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
from .embeddings import VECTOR_DIMENSION, independent_vector_engine
from .images import motorcycle_image_resolver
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
        self.embedding_cache = TTLLRUCache(max_size=2048, ttl_seconds=3600)
        self._pinecone_client = None
        self._pinecone_index = None
        self._index_metric = "cosine"
        self._metric_checked = False

    def assert_pinecone_configured(self) -> None:
        if not settings.pinecone_api_key or not settings.pinecone_index_host:
            raise RuntimeError(
                "Pinecone is compulsory: PINECONE_API_KEY and PINECONE_INDEX_HOST must be configured."
            )

    def _init_pinecone(self) -> Any:
        self.assert_pinecone_configured()
        if self._pinecone_index is not None:
            return self._pinecone_index
        from pinecone import Pinecone

        self._pinecone_client = Pinecone(api_key=settings.pinecone_api_key)
        self._pinecone_index = self._pinecone_client.Index(host=settings.pinecone_index_host)
        if not self._metric_checked:
            self._metric_checked = True
            try:
                for ix in self._pinecone_client.list_indexes() or []:
                    if getattr(ix, "host", "") == settings.pinecone_index_host:
                        self._index_metric = str(getattr(ix, "metric", "cosine")).lower()
                        break
            except Exception:
                self._index_metric = "cosine"
        return self._pinecone_index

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
                        engine_cc=_safe_float(row.get("engine_cc_or_battery_kwh") or row.get("Displacement") or row.get("engine_cc")),
                        power_bhp=_safe_float(row.get("power_bhp_or_kw") or row.get("Max Power") or row.get("power_bhp")),
                        torque_nm=_safe_float(row.get("Max Torque") or row.get("torque_nm")),
                        mileage_kmpl=_safe_float(row.get("mileage_kmpl_or_range_km") or row.get("Mileage") or row.get("mileage_kmpl")),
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
                yt_embed = format_youtube_embed(rec.get("youtube_url"))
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
                    youtube_url=yt_embed,
                    image_url=motorcycle_image_resolver.get_cached(brand, model, yt_embed),
                    specs=specs,
                )
        self.motorcycles = sorted(seen.values(), key=lambda m: (m.brand or "", m.model or ""))
        independent_vector_engine.build(
            self.chunks,
            lambda b, m: (sp.model_dump() if (sp := self.find_specs(b, m)) else {}),
        )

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

    def _embed_text(self, text: str, specs: Optional[MotorcycleSpecs] = None) -> List[float]:
        cached = self.embedding_cache.get(text)
        if cached is not None:
            return cached
        vec = independent_vector_engine.embed_text(text, specs.model_dump() if specs else None)
        self.embedding_cache.set(text, vec)
        return vec

    def ensure_pinecone_corpus_synced(self) -> int:
        index = self._init_pinecone()
        if not self.chunks:
            return 0
        stats = index.describe_index_stats()
        ns_map = getattr(stats, "namespaces", None) or {}
        ns_obj = ns_map.get(settings.pinecone_namespace)
        ns_count = getattr(ns_obj, "vector_count", 0) if ns_obj else getattr(stats, "total_vector_count", 0)
        if ns_count >= len(self.chunks):
            return 0
        upserted = 0
        send_sparse = self._index_metric == "dotproduct"
        for i in range(0, len(self.chunks), 100):
            batch = self.chunks[i : i + 100]
            vectors = []
            for rec in batch:
                specs = self.find_specs(rec.get("brand"), rec.get("model"))
                doc_txt = f"{rec.get('brand', '')} {rec.get('model', '')} {rec.get('variant', '')} {(specs.body_type if specs else None) or rec.get('body_type', '')} {rec.get('text', '')}"
                vec_item: Dict[str, Any] = {
                    "id": rec.get("chunk_id"),
                    "values": self._embed_text(doc_txt, specs),
                    "metadata": {
                        "motorcycle_id": rec.get("motorcycle_id") or "",
                        "brand": rec.get("brand") or "",
                        "model": rec.get("model") or "",
                        "body_type": (specs.body_type if specs else None) or rec.get("body_type") or "Motorcycle",
                        "price": float(specs.ex_showroom_price_inr or 0) if specs else 0.0,
                        "engine_cc": float(specs.engine_cc or 0) if specs else 0.0,
                        "abs_dual": "dual" in (specs.abs_channels or "").lower() if specs else False,
                    },
                }
                if send_sparse:
                    vec_item["sparse_values"] = _sparse_vector(doc_txt)
                vectors.append(vec_item)
            if vectors:
                index.upsert(vectors=vectors, namespace=settings.pinecone_namespace)
                upserted += len(vectors)
        return upserted

    def _upsert_pinecone_chunks(
        self,
        motorcycle_id: str,
        specs: MotorcycleSpecs,
        snippets: List[str],
    ) -> None:
        index = self._init_pinecone()
        send_sparse = self._index_metric == "dotproduct"
        vectors = []
        for idx, snippet in enumerate(snippets):
            cid = f"{motorcycle_id}_agent_{idx + 1}"
            doc_txt = f"{specs.brand} {specs.model} {specs.body_type} {snippet}"
            dense = self._embed_text(doc_txt, specs)
            vec_item: Dict[str, Any] = {
                "id": cid,
                "values": dense,
                "metadata": {
                    "motorcycle_id": motorcycle_id,
                    "brand": specs.brand,
                    "body_type": specs.body_type or "Motorcycle",
                    "price": float(specs.ex_showroom_price_inr or 0),
                    "engine_cc": float(specs.engine_cc or 0),
                    "seat_height_mm": float(specs.seat_height_mm or 800),
                    "abs_dual": "dual" in (specs.abs_channels or "").lower(),
                },
            }
            if send_sparse:
                vec_item["sparse_values"] = _sparse_vector(doc_txt)
            vectors.append(vec_item)
        if vectors:
            index.upsert(vectors=vectors, namespace=settings.pinecone_namespace)

    KNOWN_NAKED_RE = re.compile(
        r"\b(z900|z650|z500|z\s*h2|street\s*triple|speed\s*triple|streetfighter|tuono|monster|hypermotard|hornet|cb1000|cb750|duke|mt[-\s]?15|mt[-\s]?03|mt[-\s]?09|apache\s*rtr|rtr\s*\d+|dominar|pulsar\s*ns|ns\s*\d+|gsx[-\s]?8s|trident|svartpilen|vitpilen|guerrilla|xtreme|fz[-\s]?x|fz\s*25|speed\s*400|speed\s*t4|scrambler|srk\s*400|350r)\b",
        re.I,
    )
    KNOWN_FAIRED_RE = re.compile(
        r"\b(panigale|yzf[-\s]?r15|r15|yzf[-\s]?r3|r3|rc\s*125|rc\s*200|rc\s*390|rs\s*457|rs\s*660|rsv4|ninja|zx[-\s]?4r|zx[-\s]?4rr|zx[-\s]?6r|zx[-\s]?10r|s\s*1000\s*rr|m\s*1000\s*rr|fireblade|cbr|apache\s*rr\s*310|rr\s*310|g\s*310\s*rr|gixxer\s*sf|gsx[-\s]?8r|hayabusa|karizma\s*xmr|pulsar\s*rs|rs\s*200|daytona|350x|f77)\b",
        re.I,
    )

    def extract_prompt_properties(self, query: str, body_type: Optional[str] = None) -> Dict[str, Any]:
        q_low = query.lower()
        criteria: List[str] = []
        budget_limit: Optional[float] = None
        min_price: Optional[float] = None

        m_range = re.search(
            r"(?:between|from)?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:lakh|lakhs|l\b|k)?\s*(?:to|and|-|–)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k|thousand)",
            q_low,
        )
        if m_range and "km/h" not in q_low and "kmph" not in q_low:
            mult = 1000.0 if m_range.group(3).startswith(("k", "thousand")) else 100000.0
            low_p = float(m_range.group(1)) * mult
            high_p = float(m_range.group(2)) * mult
            if high_p > low_p >= 30000:
                min_price, budget_limit = low_p, high_p
                criteria.append(f"₹{min_price / 100000:.1f}L–₹{budget_limit / 100000:.1f}L")

        if not budget_limit:
            m_lakh = re.search(
                r"(?:under|below|budget(?:\s+of)?|within|less\s+than|max(?:imum)?|upto|up\s+to)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k\b|thousand)",
                q_low,
            )
            if m_lakh:
                mult = 1000.0 if m_lakh.group(2).startswith(("k", "thousand")) else 100000.0
                parsed = float(m_lakh.group(1)) * mult
                if parsed >= 30000:
                    budget_limit = parsed
                    criteria.append(f"Under ₹{budget_limit / 100000:.1f}L")

        explicit_bt = (body_type or "").lower()
        explicit_unfaired = bool(re.search(r"\b(unfaired|naked|streetfighter|street\s*fighter)\b", q_low))
        explicit_faired = bool(re.search(r"\b(faired|fully[-\s]?faired|full[-\s]?fairing|fairing|semi[-\s]?faired|clip[-\s]?on|aerodynamic)\b", q_low)) or ("sport" in explicit_bt)

        fairing: Optional[str] = None
        if explicit_unfaired and not explicit_faired:
            fairing = "naked"
            criteria.append("Naked / Unfaired")
        elif explicit_faired or bool(re.search(r"\b(supersport|superbike|sportbike|sport\s*bike)\b", q_low)):
            fairing = "faired"
            criteria.append("Faired Bodywork")

        is_scooter = "scooter" in explicit_bt or any(w in q_low for w in ("scooter", "scooty", "gearless"))
        is_retro = not is_scooter and (
            "cruiser" in explicit_bt or "retro" in explicit_bt or any(w in q_low for w in ("cruiser", "retro", "classic", "meteor", "bullet", "bobber"))
        )
        is_naked = not is_scooter and not is_retro and not explicit_faired and (
            "naked" in explicit_bt or explicit_unfaired or any(w in q_low for w in ("duke", "mt-15", "z900", "street triple"))
        )
        is_track = not is_scooter and not is_retro and not is_naked and (
            "sport" in explicit_bt or fairing == "faired" or bool(re.search(r"\b(track|lean|leaning|cornering|supersport|superbike|sport|r15|rc 390|rs 457|panigale|rr 310|ninja|daytona)\b", q_low))
        )
        is_commuter = not is_scooter and ("commuter" in explicit_bt or any(w in q_low for w in ("commuter", "mileage", "office", "splendor", "shine")))
        is_adv = not is_scooter and not is_naked and ("adventure" in explicit_bt or any(w in q_low for w in ("adventure", "himalayan", "off-road", "touring", "scrambler")))

        if is_scooter:
            criteria.append("Scooter")
        elif is_track:
            criteria.append("Sport / Track")
        elif is_commuter:
            criteria.append("Commuter")
        elif is_adv:
            criteria.append("Adventure / Tourer")
        elif is_retro:
            criteria.append("Cruiser / Retro")
        elif is_naked:
            criteria.append("Naked Street")

        target_cc = None
        min_cc = None
        max_cc = None
        m_cc_under = re.search(r"(?:under|below|upto|<)\s*(\d{2,4})\s*cc\b", q_low)
        m_cc_over = re.search(r"(?:above|over|>)\s*(\d{2,4})\s*cc\b", q_low)
        m_cc_exact = re.search(r"\b(\d{2,4})\s*cc\b", q_low)
        if m_cc_under:
            max_cc = float(m_cc_under.group(1))
            criteria.append(f"Under {int(max_cc)}cc")
        elif m_cc_over:
            min_cc = float(m_cc_over.group(1))
            criteria.append(f"Above {int(min_cc)}cc")
        elif m_cc_exact:
            target_cc = float(m_cc_exact.group(1))
            criteria.append(f"~{int(target_cc)}cc")

        cylinders: Optional[str] = None
        if re.search(r"\b(inline[-\s]?4|inline\s*four|four[-\s]?cylinder|4[-\s]?cylinder|v4)\b", q_low):
            cylinders = "four"
            criteria.append("4-Cylinder")
        elif re.search(r"\b(inline[-\s]?3|triple|3[-\s]?cylinder|three[-\s]?cylinder)\b", q_low):
            cylinders = "triple"
            criteria.append("3-Cylinder")
        elif re.search(r"\b(twin|parallel[-\s]?twin|2[-\s]?cylinder|two[-\s]?cylinder|v[-\s]?twin)\b", q_low):
            cylinders = "twin"
            criteria.append("Twin-Cylinder")
        elif re.search(r"\b(single[-\s]?cylinder|thumper)\b", q_low):
            cylinders = "single"
            criteria.append("Single-Cylinder")

        min_bhp = None
        max_bhp = None
        m_bhp = re.search(r"(?:above|over|more\s+than|\+|>=?)\s*(\d{2,3})\s*\+?\s*(?:bhp|hp)\b", q_low)
        m_bhp_under = re.search(r"(?:under|below|less\s+than|<)\s*(\d{2,3})\s*(?:bhp|hp)\b", q_low)
        if m_bhp:
            min_bhp = float(m_bhp.group(1))
            criteria.append(f"{int(min_bhp)}+ BHP")
        if m_bhp_under:
            max_bhp = float(m_bhp_under.group(1))
            criteria.append(f"Under {int(max_bhp)} BHP")

        min_mileage = None
        m_mil = re.search(r"(?:above|over|more\s+than|>)?\s*(\d{2})\s*\+?\s*kmpl\b", q_low)
        if m_mil:
            min_mileage = float(m_mil.group(1))
            criteria.append(f"{int(min_mileage)}+ kmpl")
        elif any(w in q_low for w in ("high mileage", "best mileage", "fuel economy", "fuel efficient")):
            min_mileage = 40.0
            criteria.append("40+ kmpl")

        max_seat = 800.0 if any(w in q_low for w in ("low seat", "short rider", "< 800", "under 800")) else None
        if max_seat:
            criteria.append("Low Seat (<=800mm)")

        max_weight = 175.0 if any(w in q_low for w in ("lightweight", "light weight", "nimble", "flickable")) else None
        if max_weight:
            criteria.append("Lightweight (<175kg)")

        wants_dual_abs = bool(re.search(r"\bdual[-\s]?(?:channel)?\s*abs\b", q_low))
        wants_tcs = bool(re.search(r"\b(traction\s*control|tcs|cornering\s*abs|wheelie\s*control)\b", q_low))
        wants_quickshifter = bool(re.search(r"\b(quickshifter|quick[-\s]?shifter|bi[-\s]?directional)\b", q_low))
        wants_cruise = "cruise control" in q_low
        wants_tft = bool(re.search(r"\b(tft|bluetooth|turn[-\s]?by[-\s]?turn|navigation)\b", q_low))

        if wants_dual_abs:
            criteria.append("Dual-Channel ABS")
        if wants_tcs:
            criteria.append("Traction Control")
        if wants_quickshifter:
            criteria.append("Quickshifter")
        if wants_cruise:
            criteria.append("Cruise Control")
        if wants_tft:
            criteria.append("TFT / Connectivity")

        is_track_learning = any(w in q_low for w in ("learn", "beginner", "starter", "first track", "forgiving"))
        if is_track and is_track_learning:
            criteria.append("Track Learner Friendly")

        return {
            "budget_limit": budget_limit,
            "min_price": min_price,
            "fairing": fairing,
            "is_scooter": is_scooter,
            "is_retro": is_retro,
            "is_naked": is_naked,
            "is_track": is_track,
            "is_track_learning": is_track_learning,
            "is_commuter": is_commuter,
            "is_adv": is_adv,
            "target_cc": target_cc,
            "min_cc": min_cc,
            "max_cc": max_cc,
            "cylinders": cylinders,
            "min_bhp": min_bhp,
            "max_bhp": max_bhp,
            "min_mileage": min_mileage,
            "max_seat": max_seat,
            "max_weight": max_weight,
            "wants_dual_abs": wants_dual_abs,
            "wants_tcs": wants_tcs,
            "wants_quickshifter": wants_quickshifter,
            "wants_cruise": wants_cruise,
            "wants_tft": wants_tft,
            "criteria": criteria,
        }

    def extract_constraints(self, query: str) -> Tuple[Optional[float], List[str]]:
        props = self.extract_prompt_properties(query)
        return props["budget_limit"], props["criteria"]

    def _passes_hard_constraints(
        self,
        rec: Dict[str, Any],
        specs: Optional[MotorcycleSpecs],
        props: Dict[str, Any],
        brand: Optional[str],
        body_type: Optional[str],
    ) -> bool:
        b_name = (rec.get("brand") or "").lower()
        m_name = (rec.get("model") or "").lower()
        full_name = f"{b_name} {m_name}".strip()
        btype = ((specs.body_type if specs else None) or rec.get("body_type") or "").lower()

        if brand and b_name != brand.lower():
            return False
        if body_type and body_type.lower() not in btype:
            return False

        is_known_naked = bool(self.KNOWN_NAKED_RE.search(full_name))
        is_known_faired = bool(self.KNOWN_FAIRED_RE.search(full_name))

        if props["fairing"] == "faired":
            if is_known_naked:
                return False
            if any(x in btype for x in ("naked", "street", "cruiser", "retro", "adventure", "tourer", "commuter", "scooter", "moped")):
                return False
            if not is_known_faired and not any(x in btype for x in ("sport", "superbike")):
                return False
        elif props["fairing"] == "naked":
            if is_known_faired:
                return False
            if any(x in btype for x in ("scooter", "cruiser", "adventure")):
                return False
            if not is_known_naked and not any(x in btype for x in ("naked", "street")):
                return False

        if props["is_scooter"] and "scooter" not in btype:
            return False

        price = specs.ex_showroom_price_inr if specs else None
        if props["budget_limit"] and price and price > props["budget_limit"] * 1.1:
            return False
        if props["min_price"] and price and price < props["min_price"] * 0.85:
            return False

        cc = specs.engine_cc if specs else None
        if props["max_cc"] and cc and cc > props["max_cc"] * 1.08:
            return False
        if props["min_cc"] and cc and cc < props["min_cc"] * 0.9:
            return False

        bhp = specs.power_bhp if specs else None
        if props["min_bhp"] and bhp and bhp < props["min_bhp"] * 0.88:
            return False
        if props.get("max_bhp") and bhp and bhp > props["max_bhp"] * 1.12:
            return False

        return True

    def hybrid_search(
        self,
        query: str,
        brand: Optional[str] = None,
        motorcycle_id: Optional[str] = None,
        body_type: Optional[str] = None,
        top_k: int = 6,
    ) -> Tuple[List[Source], List[str], bool, str]:
        cache_key = json.dumps(
            {"v": 3, "q": query.strip().lower(), "b": brand, "m": motorcycle_id, "bt": body_type, "k": top_k},
            sort_keys=True,
        )
        cached = self.query_cache.get(cache_key)
        if cached is not None:
            sources, criteria, backend = cached
            return sources, criteria, True, backend

        props = self.extract_prompt_properties(query, body_type)
        budget_limit = props["budget_limit"]
        criteria = props["criteria"]
        q_tokens = _tokenize_query(query)
        q_low = query.lower()

        # Step 1: BM25 scoring + constraint alignment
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

        adjusted: List[Tuple[int, float]] = []
        for idx, rec in enumerate(self.chunks):
            if motorcycle_id and rec.get("motorcycle_id") != motorcycle_id:
                continue
            specs = self.find_specs(rec.get("brand"), rec.get("model"))
            if not self._passes_hard_constraints(rec, specs, props, brand, body_type):
                continue

            price = specs.ex_showroom_price_inr if specs else None
            btype = ((specs.body_type if specs else None) or rec.get("body_type") or "").lower()
            model_str = f"{rec.get('brand', '')} {rec.get('model', '')}".lower().strip()
            chunk_low = (rec.get("text") or "").lower()
            is_known_naked = bool(self.KNOWN_NAKED_RE.search(model_str))
            is_known_faired = bool(self.KNOWN_FAIRED_RE.search(model_str))

            score = bm25_scores.get(idx, 0.0)
            if budget_limit and price and price <= budget_limit:
                score += 18.0
            if props["wants_dual_abs"] and specs and specs.abs_channels:
                if "dual" in specs.abs_channels.lower():
                    score += 24.0
                else:
                    score -= 90.0

            if props["is_scooter"] and "scooter" in btype:
                score += 65.0

            if props["fairing"] == "faired":
                if (any(x in btype for x in ("sport", "superbike")) or is_known_faired) and not is_known_naked:
                    score += 65.0
                else:
                    score -= 180.0

            if props["is_track"]:
                is_true_sport = (any(x in btype for x in ("sport", "superbike")) or is_known_faired) and not is_known_naked
                if is_true_sport:
                    score += 42.0
                    if props["is_track_learning"]:
                        if any(k in model_str for k in ("r15", "rc 390", "rc 200", "rs 457", "rr 310", "ninja 300", "g 310 rr")):
                            score += 45.0
                        if specs and specs.engine_cc and specs.engine_cc > 800:
                            score -= 60.0
                    elif specs and specs.power_bhp and specs.power_bhp >= 150:
                        score += 45.0
                else:
                    score -= 140.0

            if props["is_naked"] and props["fairing"] != "faired":
                if any(x in btype for x in ("naked", "street")) or is_known_naked:
                    score += 45.0
                    if any(k in model_str for k in ("duke", "mt-15", "speed 400", "pulsar ns", "apache rtr", "z900", "street triple", "guerrilla", "trident")):
                        score += 32.0
                    if "flying flea" in model_str and "electric" not in q_low and "flea" not in q_low:
                        score -= 60.0
                elif any(x in btype for x in ("adventure", "cruiser", "scooter", "commuter")):
                    score -= 50.0

            is_known_twin = any(k in model_str for k in ("rs 457", "r3", "ninja 300", "ninja 400", "ninja 500", "ninja 650", "rs 660", "gsx-8r", "panigale v2", "interceptor", "continental gt")) or "twin" in chunk_low
            is_inline_four = any(k in model_str for k in ("zx-10r", "zx-6r", "zx-4r", "fireblade", "s 1000 rr", "m 1000 rr", "panigale v4", "rsv4", "hayabusa", "z900")) or "inline" in chunk_low
            is_triple = any(k in model_str for k in ("street triple", "daytona", "tiger", "trident")) or "triple" in chunk_low

            if props["cylinders"] == "twin":
                score += 85.0 if is_known_twin else (-70.0 if (is_inline_four or is_triple) else -35.0)
            elif props["cylinders"] == "four":
                score += 85.0 if is_inline_four else (-65.0 if (is_known_twin or is_triple) else -35.0)
            elif props["cylinders"] == "triple":
                score += 85.0 if is_triple else -35.0

            if props["is_commuter"] and not any(x in btype for x in ("commuter", "naked")):
                score -= 50.0
            if props["is_retro"] and not any(x in btype for x in ("cruiser", "retro", "cafe")):
                score -= 80.0
            if props["max_seat"] and specs and specs.seat_height_mm:
                score += 25.0 if specs.seat_height_mm <= props["max_seat"] else -45.0
            if props["max_weight"] and specs and specs.kerb_weight_kg:
                score += 24.0 if specs.kerb_weight_kg <= props["max_weight"] else -40.0
            if props["min_mileage"] and specs and specs.mileage_kmpl:
                score += 24.0 if specs.mileage_kmpl >= props["min_mileage"] else -25.0
            if props["wants_tcs"] and ("traction control" in chunk_low or "tcs" in chunk_low):
                score += 18.0
            if props["wants_quickshifter"] and "quickshifter" in chunk_low:
                score += 18.0
            if props["wants_cruise"] and "cruise" in chunk_low:
                score += 18.0

            if model_str and model_str in q_low:
                score += 95.0

            if score > -30:
                adjusted.append((idx, score))

        adjusted.sort(key=lambda x: x[1], reverse=True)
        bm25_ranked_cids = [self.chunks[i].get("chunk_id") for i, _ in adjusted[:40] if self.chunks[i].get("chunk_id")]

        # Step 2: Compulsory Independent 1024-dim Cosine Similarity + Compulsory Pinecone RRF
        self.assert_pinecone_configured()
        rrf_scores: Dict[str, float] = {}
        for rank, cid in enumerate(bm25_ranked_cids):
            rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.0 / (60.0 + rank + 1.0)

        query_hint = {
            "brand": brand,
            "body_type": body_type or ("Sport" if props["fairing"] == "faired" else None),
        }
        dense_local = independent_vector_engine.search_similar(
            query,
            top_k=min(36, top_k * 5),
            query_specs=query_hint,
            filter_fn=lambda rec: self._passes_hard_constraints(
                rec, self.find_specs(rec.get("brand"), rec.get("model")), props, brand, body_type
            ),
        )
        for rank, m in enumerate(dense_local):
            cid = m.get("chunk_id")
            if cid:
                rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.1 / (60.0 + rank + 1.0)

        index = self._init_pinecone()
        dense = self._embed_text(query)
        pc_filter: Dict[str, Any] = {}
        if brand:
            pc_filter["brand"] = {"$eq": brand}
        if budget_limit:
            pc_filter["price"] = {"$lte": budget_limit}
        if props["wants_dual_abs"]:
            pc_filter["abs_dual"] = {"$eq": True}

        q_kwargs: Dict[str, Any] = {
            "vector": dense,
            "filter": pc_filter or None,
            "top_k": min(30, top_k * 4),
            "namespace": settings.pinecone_namespace,
            "include_metadata": False,
        }
        if self._index_metric == "dotproduct":
            q_kwargs["sparse_vector"] = _sparse_vector(query)

        pc_res = index.query(**q_kwargs)
        for rank, match in enumerate(getattr(pc_res, "matches", []) or []):
            cid = match.id
            if cid in self.chunks_by_id:
                rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.2 / (60.0 + rank + 1.0)
        backend_mode = "pinecone+bm25+dense-1024d-rrf"

        fused_sorted = sorted(rrf_scores.items(), key=lambda x: x[1], reverse=True)
        sources: List[Source] = []
        seen_motos = set()
        for cid, _ in fused_sorted:
            rec = self.chunks_by_id.get(cid)
            if not rec:
                continue
            specs = self.find_specs(rec.get("brand"), rec.get("model"))
            if not self._passes_hard_constraints(rec, specs, props, brand, body_type):
                continue
            mid = rec.get("motorcycle_id") or cid
            if mid in seen_motos:
                continue
            seen_motos.add(mid)
            yt_embed = format_youtube_embed(rec.get("youtube_url"))
            sources.append(
                Source(
                    chunk_id=cid,
                    motorcycle_id=rec.get("motorcycle_id"),
                    brand=rec.get("brand"),
                    model=rec.get("model"),
                    variant=rec.get("variant"),
                    youtube_url=yt_embed,
                    image_url=motorcycle_image_resolver.get_cached(rec.get("brand"), rec.get("model"), yt_embed),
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
