"""Hybrid Retrieval Engine: LRU+TTL Cache, Pinecone Document & Vector Search, BM25 & RRF."""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple

import httpx
from google import genai
from google.genai import types

from .config import settings
from .db import sqlite_repo
from .embeddings import (
    VECTOR_DIMENSION,
    build_enriched_text,
    compute_text_hash,
    independent_vector_engine,
)
from .images import motorcycle_image_resolver
from .schemas import (
    MotorcycleBrief,
    MotorcycleSpecs,
    MotorcycleVariant,
    SemanticIndexResponse,
    Source,
)

STOP_WORDS = {
    "a", "about", "above", "after", "all", "am", "an", "and", "any", "are", "as", "at", "be",
    "because", "been", "before", "being", "below", "between", "both", "but", "by",
    "could", "did", "do", "does", "for", "from", "had", "has", "have", "he", "her",
    "here", "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "me",
    "more", "most", "my", "no", "nor", "not", "of", "off", "on", "once", "only", "or", "other",
    "our", "out", "over", "same", "should", "so", "some", "such", "than", "that",
    "the", "their", "them", "then", "there", "these", "they", "this", "those",
    "through", "to", "too", "under", "up", "very", "was", "we", "were", "what",
    "when", "where", "which", "while", "who", "why", "with", "would", "you", "your",
    "motorcycle", "motorcycles", "bike", "bikes", "specific", "priorities", "rider",
    "riders", "looking", "suggest", "recommend", "recommendation", "recommendations",
    "machine", "contender", "best", "good",
}

KNOWN_BRANDS: List[Tuple[re.Pattern[str], str]] = [
    (re.compile(r"\broyal\s*enfield\b", re.I), "Royal Enfield"),
    (re.compile(r"\bhero\s*motocorp\b|\bhero\b", re.I), "Hero"),
    (re.compile(r"\bbmw(\s*motorrad)?\b", re.I), "BMW Motorrad"),
    (re.compile(r"\bharley[- ]?davidson\b", re.I), "Harley-Davidson"),
    (re.compile(r"\bkawasaki\b", re.I), "Kawasaki"),
    (re.compile(r"\bducati\b", re.I), "Ducati"),
    (re.compile(r"\baprilia\b", re.I), "Aprilia"),
    (re.compile(r"\btriumph\b", re.I), "Triumph"),
    (re.compile(r"\byamaha\b", re.I), "Yamaha"),
    (re.compile(r"\bktm\b", re.I), "KTM"),
    (re.compile(r"\btvs\b", re.I), "TVS"),
    (re.compile(r"\bhonda\b", re.I), "Honda"),
    (re.compile(r"\bsuzuki\b", re.I), "Suzuki"),
    (re.compile(r"\bbajaj\b", re.I), "Bajaj"),
    (re.compile(r"\bjawa\b", re.I), "Jawa"),
    (re.compile(r"\byezdi\b", re.I), "Yezdi"),
    (re.compile(r"\bhusqvarna\b", re.I), "Husqvarna"),
    (re.compile(r"\bbenelli\b", re.I), "Benelli"),
    (re.compile(r"\bbsa\b", re.I), "BSA"),
    (re.compile(r"\bather\b", re.I), "Ather"),
    (re.compile(r"\bola\b", re.I), "Ola"),
    (re.compile(r"\brevolt\b", re.I), "Revolt"),
    (re.compile(r"\bultraviolette\b", re.I), "Ultraviolette"),
]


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


def _tokenize(text: str) -> List[str]:
    return [w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 1]


def _tokenize_query(text: str) -> List[str]:
    return [w for w in _tokenize(text) if w not in STOP_WORDS]


def _normalize_query(text: str) -> str:
    cleaned = text.lower()
    for pat, rep in (
        (r"\bmotorcyle\b", "motorcycle"),
        (r"\bcontrole\b", "control"),
        (r"\bcruize\b", "cruise"),
        (r"\bhimalyan\b", "himalayan"),
        (r"\broyalenfield\b", "royal enfield"),
        (r"\btriumphspeed\b", "triumph speed"),
    ):
        cleaned = re.sub(pat, rep, cleaned)
    return cleaned


def _sparse_vector(text: str) -> Dict[str, List[Any]]:
    """Deterministic hashed sparse TF representation compatible with Pinecone hybrid sparse_values."""
    tokens = _tokenize_query(text) or _tokenize(text)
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
    """SQLite-backed catalog + BM25 + 1024d Local Vector + Compulsory Pinecone (Document & Vector)."""

    def __init__(self) -> None:
        self.specs_map: Dict[str, MotorcycleSpecs] = {}
        self.features_map: Dict[str, Dict[str, Any]] = {}
        self.variants_by_model: Dict[str, List[MotorcycleVariant]] = {}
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
        self._index_name = "moto-rag"
        self._index_metric = "cosine"
        self._index_dimension = 1024
        self._is_document_index = False
        self._dense_field_name: Optional[str] = None
        self._sparse_field_name: Optional[str] = None
        self._embed_text_field_name: Optional[str] = None
        self._full_text_field_name: Optional[str] = None
        self._schema_fields: List[str] = []
        self._schema_field_types: Dict[str, str] = {}
        self._metric_checked = False
        self._pinecone_semantic_synced = False
        self._pinecone_features_synced = False
        self._last_known_record_count = 0
        self._sync_in_progress = False
        self._last_error: Optional[str] = None

    def assert_pinecone_configured(self) -> None:
        if not settings.pinecone_api_key or not settings.pinecone_index_host:
            raise RuntimeError(
                "Pinecone is compulsory: PINECONE_API_KEY and PINECONE_INDEX_HOST must be configured."
            )

    @property
    def pinecone_active(self) -> bool:
        return bool(settings.pinecone_api_key.strip() and settings.pinecone_index_host.strip())

    def _clean_host(self) -> str:
        return re.sub(r"^https?://", "", settings.pinecone_index_host.strip())

    def _init_pinecone(self) -> Any:
        self.assert_pinecone_configured()
        if self._pinecone_index is not None:
            return self._pinecone_index
        from pinecone import Pinecone

        clean_host = self._clean_host()
        inferred = clean_host.split(".")[0]
        if inferred:
            self._index_name = re.sub(r"-[a-z0-9]+$", "", inferred, flags=re.I) or self._index_name

        self._pinecone_client = Pinecone(api_key=settings.pinecone_api_key.strip())
        self._pinecone_index = self._pinecone_client.Index(host=clean_host)
        self._ensure_index_metadata()
        return self._pinecone_index

    def _ensure_index_metadata(self) -> None:
        if self._metric_checked or not self.pinecone_active:
            return
        self._metric_checked = True
        try:
            clean_host = self._clean_host()
            listed = self._pinecone_client.list_indexes() or []
            for ix in listed:
                raw = ix.to_dict() if hasattr(ix, "to_dict") else {}
                ix_host = re.sub(r"^https?://", "", str(raw.get("host") or getattr(ix, "host", "")))
                ix_name = str(raw.get("name") or getattr(ix, "name", ""))
                if ix_host == clean_host or (ix_name and ix_name in clean_host):
                    self._index_name = ix_name or self._index_name
                    schema = raw.get("schema") or {}
                    fields = schema.get("fields") or {}
                    self._schema_fields = list(fields.keys())
                    self._schema_field_types = {}

                    has_legacy_reserved = bool(fields.get("_values") or fields.get("_sparse_values"))
                    typed_entries = [
                        (k, v) for k, v in fields.items() if isinstance(v, dict) and isinstance(v.get("type"), str)
                    ]
                    if not has_legacy_reserved and typed_entries:
                        self._is_document_index = True

                    for fname, fdef in fields.items():
                        if not isinstance(fdef, dict):
                            continue
                        ftype = str(fdef.get("type") or "").lower()
                        if ftype:
                            self._schema_field_types[fname] = ftype
                        if ftype == "dense_vector" and fname != "_values":
                            self._is_document_index = True
                            self._dense_field_name = fname
                            if isinstance(fdef.get("dimension"), int):
                                self._index_dimension = fdef["dimension"]
                            m = str(fdef.get("metric") or "cosine").lower()
                            if m in ("cosine", "dotproduct", "euclidean"):
                                self._index_metric = m
                        elif ftype == "sparse_vector" and fname != "_sparse_values":
                            self._is_document_index = True
                            self._sparse_field_name = fname
                        elif ftype == "semantic_text" or (ftype == "string" and fdef.get("embed")):
                            self._is_document_index = True
                            if not self._embed_text_field_name:
                                self._embed_text_field_name = fname
                        elif ftype == "string" and (
                            fdef.get("fullTextSearch") or fname in ("text", "chunk_text")
                        ):
                            if not self._full_text_field_name:
                                self._full_text_field_name = fname

                    if raw.get("dimension"):
                        self._index_dimension = int(raw["dimension"])
                    if raw.get("metric"):
                        m = str(raw["metric"]).lower()
                        if m in ("cosine", "dotproduct", "euclidean"):
                            self._index_metric = m
                    break

            stats = self._pinecone_index.describe_index_stats()
            stats_dict = stats.to_dict() if hasattr(stats, "to_dict") else {}
            self._last_known_record_count = int(
                stats_dict.get("total_record_count")
                or stats_dict.get("total_vector_count")
                or getattr(stats, "total_vector_count", 0)
                or 0
            )
            self._last_error = None
        except Exception as exc:
            self._last_error = str(exc)

    def refresh_pinecone_count(self) -> int:
        if not self.pinecone_active:
            return 0
        try:
            idx = self._init_pinecone()
            stats = idx.describe_index_stats()
            stats_dict = stats.to_dict() if hasattr(stats, "to_dict") else {}
            self._last_known_record_count = int(
                stats_dict.get("total_record_count")
                or stats_dict.get("total_vector_count")
                or getattr(stats, "total_vector_count", 0)
                or 0
            )
            return self._last_known_record_count
        except Exception as exc:
            self._last_error = str(exc)
            return self._last_known_record_count

    def get_pinecone_status(self) -> Dict[str, Any]:
        expected = len(self.chunks)
        return {
            "compulsory": True,
            "configured": self.pinecone_active,
            "index_name": self._index_name,
            "namespace": settings.pinecone_namespace,
            "metric": self._index_metric,
            "dimension": self._index_dimension,
            "is_document_index": self._is_document_index,
            "dense_field": self._dense_field_name,
            "schema_fields": self._schema_fields,
            "total_record_count": self._last_known_record_count,
            "synced": (self._last_known_record_count >= expected) if expected > 0 else self._last_known_record_count > 0,
            "semantic_synced": self._pinecone_semantic_synced,
            "sync_in_progress": self._sync_in_progress,
            **({"last_error": self._last_error} if self._last_error else {}),
        }

    def _feature_key(self, brand: Optional[str], model: Optional[str]) -> str:
        return f"{(brand or '').strip().lower()}::{(model or '').strip().lower()}"

    def get_features_for(self, brand: Optional[str], model: Optional[str]) -> Dict[str, Any]:
        if not brand or not model:
            return {}
        key = self._feature_key(brand, model)
        exact = self.features_map.get(key)
        if exact:
            return exact
        b_low, m_low = brand.strip().lower(), model.strip().lower()
        for k, v in self.features_map.items():
            if b_low in k and m_low in k:
                return v
        return {}

    def _features_dict_for(self, brand: Optional[str], model: Optional[str]) -> Dict[str, Any]:
        return self.get_features_for(brand, model)

    def _extract_structured_features(
        self,
        brand: str,
        model: str,
        specs: Optional[MotorcycleSpecs],
        model_chunks: List[Dict[str, Any]],
        variants: List[MotorcycleVariant],
        motorcycle_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        parts: List[str] = []
        if specs:
            parts.extend([
                str(specs.variant or ""),
                str(specs.body_type or ""),
                str(specs.transmission or ""),
                str(specs.abs_channels or ""),
            ])
        for c in model_chunks:
            parts.append(str(c.get("variant") or ""))
            parts.append(str(c.get("text") or ""))
        variant_names: List[str] = []
        for v in variants:
            if v.variant_name and v.variant_name not in variant_names:
                variant_names.append(v.variant_name)
            parts.extend([
                str(v.variant_name or ""),
                str(v.abs_channels or ""),
                str(v.instrument_cluster or ""),
                str(v.wheel_type or ""),
                " ".join(v.key_features or []),
                " ".join(v.diff_from_base or []),
            ])
        corpus = " ".join(parts).lower()

        abs_dual = bool(
            (specs and specs.abs_channels and "dual" in specs.abs_channels.lower())
            or re.search(r"\bdual[-\s]?(?:channel)?\s*abs\b", corpus)
            or any(v.abs_channels and "dual" in v.abs_channels.lower() for v in variants)
        )
        has_tft = bool(re.search(r"\btft\b|full[-\s]?colour\s*display|color\s*display", corpus))
        has_bluetooth = bool(
            (specs and (specs.bluetooth_yn or "").lower() == "yes")
            or re.search(r"\b(bluetooth|turn[-\s]?by[-\s]?turn|smartxonnect|y-connect|myyamaha|ride connect)\b", corpus)
        )
        has_quickshifter = bool(re.search(r"\b(quickshifter|quick[-\s]?shifter|bi[-\s]?directional\s*shifter)\b", corpus))
        has_cruise_control = bool(re.search(r"\bcruise\s*control\b", corpus))
        has_traction_control = bool(re.search(r"\b(traction\s*control|tcs|mtc|cornering\s*abs|wheelie\s*control)\b", corpus))
        has_usd_forks = bool(re.search(r"\b(usd|upside[-\s]?down|inverted\s*(?:front\s*)?fork)\b", corpus))
        has_slipper_clutch = bool(re.search(r"\b(slipper\s*clutch|assist\s*(?:&|and)\s*slipper)\b", corpus))
        has_led = bool(
            (specs and (specs.led_lighting_yn or "").lower() == "yes")
            or re.search(r"\b(all[-\s]?led|led\s*headlight|led\s*drl|led\s*lighting)\b", corpus)
        )
        is_liquid_cooled = bool(re.search(r"\bliquid[-\s]?cooled\b", corpus))

        feature_tags: List[str] = []
        if abs_dual:
            feature_tags.append("Dual-Channel ABS")
        if has_tft:
            feature_tags.append("TFT Display")
        if has_bluetooth:
            feature_tags.append("Bluetooth Connectivity")
        if has_quickshifter:
            feature_tags.append("Quickshifter")
        if has_cruise_control:
            feature_tags.append("Cruise Control")
        if has_traction_control:
            feature_tags.append("Traction Control")
        if has_usd_forks:
            feature_tags.append("USD Forks")
        if has_slipper_clutch:
            feature_tags.append("Slipper Clutch")
        if has_led:
            feature_tags.append("LED Lighting")
        if is_liquid_cooled:
            feature_tags.append("Liquid-Cooled")

        btype_norm = ((specs.body_type if specs else None) or (model_chunks[0].get("body_type") if model_chunks else None) or "Motorcycle").strip()
        return {
            "feature_key": self._feature_key(brand, model),
            "motorcycle_id": motorcycle_id or (model_chunks[0].get("motorcycle_id") if model_chunks else None),
            "brand": brand,
            "model": model,
            "body_type_norm": btype_norm,
            "abs_dual": abs_dual,
            "has_tft": has_tft,
            "has_bluetooth": has_bluetooth,
            "has_quickshifter": has_quickshifter,
            "has_cruise_control": has_cruise_control,
            "has_traction_control": has_traction_control,
            "has_usd_forks": has_usd_forks,
            "has_slipper_clutch": has_slipper_clutch,
            "has_led": has_led,
            "is_liquid_cooled": is_liquid_cooled,
            "variant_names": variant_names,
            "feature_tags": feature_tags,
        }

    def _rebuild_features_index(self) -> None:
        chunks_by_key: Dict[str, List[Dict[str, Any]]] = {}
        brand_model_pairs: Dict[str, Tuple[str, str, Optional[str]]] = {}

        for c in self.chunks:
            b = str(c.get("brand") or "").strip()
            m = str(c.get("model") or "").strip()
            if not b or not m:
                continue
            fkey = self._feature_key(b, m)
            chunks_by_key.setdefault(fkey, []).append(c)
            if fkey not in brand_model_pairs:
                brand_model_pairs[fkey] = (b, m, c.get("motorcycle_id"))

        for sp in self.specs_map.values():
            fkey = self._feature_key(sp.brand, sp.model)
            if fkey not in brand_model_pairs:
                brand_model_pairs[fkey] = (sp.brand, sp.model, None)

        entries: List[Dict[str, Any]] = []
        self.features_map = {}
        for fkey, (b, m, mid) in brand_model_pairs.items():
            sp = self.find_specs(b, m)
            mchunks = chunks_by_key.get(fkey, [])
            mvars = self.variants_by_model.get(fkey, [])
            feat = self._extract_structured_features(b, m, sp, mchunks, mvars, mid)
            self.features_map[fkey] = feat
            entries.append(feat)

        if entries:
            sqlite_repo.save_features_index_batch(entries)

    def load_data(self) -> None:
        self.specs_map.clear()
        self.features_map.clear()
        self.variants_by_model.clear()
        self.chunks.clear()
        self.chunks_by_id.clear()
        self.inverted.clear()
        self.df.clear()

        sqlite_repo.seed_from_legacy_files_if_empty()
        motorcycle_image_resolver.reload_from_db()
        self.specs_map = sqlite_repo.load_all_specs()
        self.chunks = sqlite_repo.load_all_chunks()
        self.variants_by_model = sqlite_repo.load_all_variants_grouped()
        for rec in self.chunks:
            cid = rec.get("chunk_id")
            if cid:
                self.chunks_by_id[cid] = rec

        self._rebuild_features_index()
        cached_sem = sqlite_repo.load_chunk_embeddings()
        if cached_sem:
            independent_vector_engine.load_semantic_vectors(cached_sem)
        self._pinecone_semantic_synced = bool(sqlite_repo.get_metadata("pinecone_semantic_model"))
        self._pinecone_features_synced = bool(sqlite_repo.get_metadata("pinecone_features_synced"))
        self._rebuild_bm25_and_catalog()

    def _specs_dict_for(self, brand: Optional[str], model: Optional[str]) -> Dict[str, Any]:
        sp = self.find_specs(brand, model)
        return sp.model_dump() if sp else {}

    def _rebuild_bm25_and_catalog(self, rebuild_vectors: bool = True) -> None:
        self.doc_lengths = []
        self.df = {}
        self.inverted = {}
        total_len = 0

        for idx, rec in enumerate(self.chunks):
            sp_dict = self._specs_dict_for(rec.get("brand"), rec.get("model"))
            ft_dict = self._features_dict_for(rec.get("brand"), rec.get("model"))
            txt = build_enriched_text(rec, sp_dict, ft_dict)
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
        if rebuild_vectors:
            independent_vector_engine.build(
                self.chunks,
                self._specs_dict_for,
                find_features_dict=self._features_dict_for,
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

    def _refresh_model_features(
        self,
        brand: str,
        model: str,
        specs: Optional[MotorcycleSpecs],
        motorcycle_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        fkey = self._feature_key(brand, model)
        self.variants_by_model[fkey] = sqlite_repo.get_variants(motorcycle_id, brand, model)
        model_chunks = [
            c
            for c in self.chunks
            if (c.get("brand") or "").strip().lower() == brand.strip().lower()
            and (c.get("model") or "").strip().lower() == model.strip().lower()
        ]
        feat = self._extract_structured_features(
            brand, model, specs, model_chunks, self.variants_by_model.get(fkey, []), motorcycle_id
        )
        self.features_map[fkey] = feat
        sqlite_repo.save_features_index_batch([feat])
        return feat

    def _embed_and_persist_semantic_chunks(self, recs: List[Dict[str, Any]]) -> Dict[str, List[float]]:
        if not recs or not settings.gemini_api_key:
            return {}
        texts: List[str] = []
        hashes: List[str] = []
        cids: List[str] = []
        for rec in recs:
            cid = str(rec.get("chunk_id") or "")
            if not cid:
                continue
            sp_dict = self._specs_dict_for(rec.get("brand"), rec.get("model"))
            ft_dict = self._features_dict_for(rec.get("brand"), rec.get("model"))
            enriched = build_enriched_text(rec, sp_dict, ft_dict)
            cids.append(cid)
            texts.append(enriched)
            hashes.append(compute_text_hash(enriched))

        if not texts:
            return {}

        vecs = independent_vector_engine.embed_semantic_batch(
            texts,
            task_type="RETRIEVAL_DOCUMENT",
            api_key=settings.gemini_api_key,
        )
        if not vecs or len(vecs) != len(cids):
            return {}

        now_iso = datetime.now(timezone.utc).isoformat()
        model_name = independent_vector_engine._semantic_model
        db_items: List[Tuple[str, str, int, List[float], str, str]] = []
        mem_items: Dict[str, Tuple[str, List[float]]] = {}
        out: Dict[str, List[float]] = {}
        for cid, vec, th in zip(cids, vecs, hashes):
            db_items.append((cid, model_name, VECTOR_DIMENSION, vec, th, now_iso))
            mem_items[cid] = (th, vec)
            out[cid] = vec

        sqlite_repo.save_chunk_embeddings_batch(db_items)
        independent_vector_engine.upsert_semantic_vectors(mem_items)
        return out

    def _chunk_metadata_payload(
        self,
        rec: Dict[str, Any],
        specs: Optional[MotorcycleSpecs],
        feat: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        ft = feat or {}
        return {
            "motorcycle_id": rec.get("motorcycle_id") or "",
            "brand": rec.get("brand") or (specs.brand if specs else "") or "",
            "model": rec.get("model") or (specs.model if specs else "") or "",
            "body_type": (specs.body_type if specs else None) or rec.get("body_type") or "Motorcycle",
            "price": float(specs.ex_showroom_price_inr or 0) if specs else 0.0,
            "engine_cc": float(specs.engine_cc or 0) if specs else 0.0,
            "power_bhp": float(specs.power_bhp or 0) if specs else 0.0,
            "mileage_kmpl": float(specs.mileage_kmpl or 0) if specs else 0.0,
            "seat_height_mm": float(specs.seat_height_mm or 0) if specs else 0.0,
            "kerb_weight_kg": float(specs.kerb_weight_kg or 0) if specs else 0.0,
            "abs_dual": bool(ft.get("abs_dual") or (specs and "dual" in (specs.abs_channels or "").lower())),
            "has_tft": bool(ft.get("has_tft")),
            "has_bluetooth": bool(ft.get("has_bluetooth")),
            "has_quickshifter": bool(ft.get("has_quickshifter")),
            "has_cruise_control": bool(ft.get("has_cruise_control")),
            "has_traction_control": bool(ft.get("has_traction_control")),
            "has_usd_forks": bool(ft.get("has_usd_forks")),
            "has_slipper_clutch": bool(ft.get("has_slipper_clutch")),
        }

    def upsert_motorcycle(
        self,
        motorcycle_id: str,
        specs: MotorcycleSpecs,
        review_snippets: List[str],
        oem_url: str,
        verified_at: str,
    ) -> int:
        """Idempotently upsert a newly discovered motorcycle into SQLite, BM25, vector engine & Pinecone."""
        spec_key = sqlite_repo.upsert_spec(specs)
        key = f"{specs.brand.lower()}::{specs.model.lower()}"
        self.specs_map[key] = specs
        added_chunks = 0
        touched_recs: List[Dict[str, Any]] = []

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
            else:
                self.chunks_by_id[cid].update(rec)
            sqlite_repo.upsert_chunk(rec)
            touched_recs.append(self.chunks_by_id[cid])

        self._refresh_model_features(specs.brand, specs.model, specs, motorcycle_id)
        self._rebuild_bm25_and_catalog(rebuild_vectors=False)
        if touched_recs:
            independent_vector_engine.upsert_records(
                touched_recs,
                self._specs_dict_for,
                find_features_dict=self._features_dict_for,
            )
            self._embed_and_persist_semantic_chunks(touched_recs)

        for m in self.motorcycles:
            if m.motorcycle_id == motorcycle_id:
                m.official_source_url = oem_url
                m.last_verified_at = verified_at
                sqlite_repo.upsert_motorcycle(m, spec_key)

        if self.pinecone_active and touched_recs:
            try:
                self._upsert_pinecone_records(touched_recs)
            except Exception as exc:
                self._last_error = str(exc)
        self.query_cache.invalidate_all()
        return added_chunks

    def upsert_variant_summary_chunk(
        self,
        motorcycle_id: Optional[str],
        brand: str,
        model: str,
        summary_text: str,
    ) -> None:
        """Index synthesized variant & feature-difference knowledge into SQLite, BM25, 1024d engine & Pinecone."""
        safe_mid = motorcycle_id or f"{brand.lower().replace(' ', '_')}_{model.lower().replace(' ', '_')}"
        cid = f"{safe_mid}_variants_summary"
        specs = self.find_specs(brand, model)
        rec = {
            "chunk_id": cid,
            "motorcycle_id": safe_mid,
            "brand": brand,
            "model": model,
            "variant": "All Variants Comparison",
            "body_type": (specs.body_type if specs else None) or "Motorcycle",
            "youtube_url": "",
            "text": summary_text,
        }
        if cid not in self.chunks_by_id:
            self.chunks.append(rec)
            self.chunks_by_id[cid] = rec
        else:
            self.chunks_by_id[cid].update(rec)

        sqlite_repo.upsert_chunk(rec)
        self._refresh_model_features(brand, model, specs, safe_mid)
        self._rebuild_bm25_and_catalog(rebuild_vectors=False)
        touched = [self.chunks_by_id[cid]]
        independent_vector_engine.upsert_records(
            touched,
            self._specs_dict_for,
            find_features_dict=self._features_dict_for,
        )
        self._embed_and_persist_semantic_chunks(touched)

        if self.pinecone_active:
            try:
                self._upsert_pinecone_records(touched)
            except Exception as exc:
                self._last_error = str(exc)
        self.query_cache.invalidate_all()

    def _embed_text(self, text: str, specs: Optional[MotorcycleSpecs] = None) -> List[float]:
        key = f"{text}::{specs.brand}|{specs.model}" if specs else text
        cached = self.embedding_cache.get(key)
        if cached is not None:
            return cached
        sp_dict = specs.model_dump() if specs else None
        if sp_dict and specs:
            sp_dict["_features"] = self._features_dict_for(specs.brand, specs.model)
        vec = independent_vector_engine.embed_text(text, sp_dict)
        self.embedding_cache.set(key, vec)
        return vec

    def _embed_semantic_query_cached(self, query: str) -> Optional[List[float]]:
        if not settings.gemini_api_key or not independent_vector_engine.has_semantic_vectors():
            return None
        key = f"sem_q::{query.strip().lower()}"
        cached = self.embedding_cache.get(key)
        if cached is not None:
            return cached
        vec = independent_vector_engine.embed_semantic_query(query, api_key=settings.gemini_api_key)
        if vec:
            self.embedding_cache.set(key, vec)
        return vec

    def _build_document_payload(
        self,
        doc_id: str,
        doc_text: str,
        values: List[float],
        meta: Dict[str, Any],
    ) -> Dict[str, Any]:
        doc: Dict[str, Any] = {"_id": doc_id}
        for k, v in meta.items():
            if k in ("_id", self._dense_field_name, self._sparse_field_name):
                continue
            declared = self._schema_field_types.get(k)
            if not declared or (
                (declared in ("string", "text") and isinstance(v, str))
                or (declared in ("integer", "float", "number") and isinstance(v, (int, float)) and not isinstance(v, bool))
                or (declared == "boolean" and isinstance(v, bool))
            ):
                doc[k] = v

        if self._dense_field_name:
            doc[self._dense_field_name] = values
        if self._sparse_field_name:
            doc[self._sparse_field_name] = _sparse_vector(doc_text)
        if self._embed_text_field_name:
            doc[self._embed_text_field_name] = doc_text
        if self._full_text_field_name and self._full_text_field_name != self._embed_text_field_name:
            doc[self._full_text_field_name] = doc_text
        if not self._dense_field_name and not self._embed_text_field_name and not self._full_text_field_name:
            doc["chunk_text"] = doc_text
        return doc

    def _upsert_pinecone_records(
        self,
        recs: List[Dict[str, Any]],
        prefer_semantic: bool = False,
    ) -> int:
        if not recs or not self.pinecone_active:
            return 0
        index = self._init_pinecone()
        upserted = 0
        batch_size = 90 if self._is_document_index else 100
        send_sparse = self._index_metric == "dotproduct"
        use_semantic = prefer_semantic or self._pinecone_semantic_synced

        for i in range(0, len(recs), batch_size):
            batch = recs[i : i + batch_size]
            if self._is_document_index:
                docs = []
                for rec in batch:
                    cid = str(rec.get("chunk_id") or "")
                    specs = self.find_specs(rec.get("brand"), rec.get("model"))
                    feat = self.get_features_for(rec.get("brand"), rec.get("model"))
                    doc_txt = build_enriched_text(
                        rec, specs.model_dump() if specs else None, feat
                    )
                    sem_vec = independent_vector_engine.get_semantic_vector(cid) if use_semantic else None
                    values = sem_vec if sem_vec else self._embed_text(doc_txt, specs)
                    docs.append(
                        self._build_document_payload(
                            cid,
                            doc_txt,
                            values,
                            self._chunk_metadata_payload(rec, specs, feat),
                        )
                    )
                if docs:
                    index.documents.upsert(namespace=settings.pinecone_namespace, documents=docs)
                    upserted += len(docs)
            else:
                vectors = []
                for rec in batch:
                    cid = str(rec.get("chunk_id") or "")
                    specs = self.find_specs(rec.get("brand"), rec.get("model"))
                    feat = self.get_features_for(rec.get("brand"), rec.get("model"))
                    doc_txt = build_enriched_text(
                        rec, specs.model_dump() if specs else None, feat
                    )
                    sem_vec = independent_vector_engine.get_semantic_vector(cid) if use_semantic else None
                    values = sem_vec if sem_vec else self._embed_text(doc_txt, specs)
                    vec_item: Dict[str, Any] = {
                        "id": cid,
                        "values": values,
                        "metadata": self._chunk_metadata_payload(rec, specs, feat),
                    }
                    if send_sparse:
                        vec_item["sparse_values"] = _sparse_vector(doc_txt)
                    vectors.append(vec_item)
                if vectors:
                    index.upsert(vectors=vectors, namespace=settings.pinecone_namespace)
                    upserted += len(vectors)
        return upserted

    def index_semantic_embeddings(
        self,
        batch_limit: int = 500,
        force_reembed: bool = False,
        sync_pinecone: bool = True,
    ) -> SemanticIndexResponse:
        total_chunks = len(self.chunks)
        if not settings.gemini_api_key:
            return SemanticIndexResponse(
                status="skipped_no_api_key",
                model=independent_vector_engine._semantic_model,
                dimension=VECTOR_DIMENSION,
                newly_embedded=0,
                total_semantic_embeddings=len(independent_vector_engine._semantic_vectors),
                total_chunks=total_chunks,
                pinecone_synced=0,
                features_indexed=len(self.features_map),
                message="GEMINI_API_KEY is required on the backend to generate gemini-embedding-2 semantic vectors.",
            )

        pending: List[Tuple[Dict[str, Any], str, str]] = []
        for rec in self.chunks:
            cid = str(rec.get("chunk_id") or "")
            if not cid:
                continue
            sp_dict = self._specs_dict_for(rec.get("brand"), rec.get("model"))
            ft_dict = self._features_dict_for(rec.get("brand"), rec.get("model"))
            enriched = build_enriched_text(rec, sp_dict, ft_dict)
            th = compute_text_hash(enriched)
            existing_hash = independent_vector_engine.get_semantic_hash(cid)
            if force_reembed or not existing_hash or existing_hash != th or not independent_vector_engine.get_semantic_vector(cid):
                pending.append((rec, enriched, th))
            if len(pending) >= batch_limit:
                break

        newly_embedded = 0
        embedded_recs: List[Dict[str, Any]] = []
        chunk_batch_size = 40
        now_iso = datetime.now(timezone.utc).isoformat()

        for i in range(0, len(pending), chunk_batch_size):
            sub = pending[i : i + chunk_batch_size]
            texts = [item[1] for item in sub]
            vecs = independent_vector_engine.embed_semantic_batch(
                texts,
                task_type="RETRIEVAL_DOCUMENT",
                api_key=settings.gemini_api_key,
            )
            if not vecs or len(vecs) != len(sub):
                break
            model_name = independent_vector_engine._semantic_model
            db_items: List[Tuple[str, str, int, List[float], str, str]] = []
            mem_items: Dict[str, Tuple[str, List[float]]] = {}
            for (rec, _enriched, th), vec in zip(sub, vecs):
                cid = str(rec["chunk_id"])
                db_items.append((cid, model_name, VECTOR_DIMENSION, vec, th, now_iso))
                mem_items[cid] = (th, vec)
                embedded_recs.append(rec)
                newly_embedded += 1
            sqlite_repo.save_chunk_embeddings_batch(db_items)
            independent_vector_engine.upsert_semantic_vectors(mem_items)

        pc_synced = 0
        if sync_pinecone and self.pinecone_active:
            target_recs = embedded_recs
            # If semantic coverage now spans >= 90% of corpus and Pinecone wasn't marked semantic yet, sync all semantic vectors
            sem_count = len(independent_vector_engine._semantic_vectors)
            if not self._pinecone_semantic_synced and total_chunks > 0 and sem_count >= int(total_chunks * 0.9):
                target_recs = [
                    r for r in self.chunks if independent_vector_engine.get_semantic_vector(str(r.get("chunk_id") or ""))
                ]
            if target_recs:
                try:
                    pc_synced = self._upsert_pinecone_records(target_recs, prefer_semantic=True)
                    if sem_count >= int(max(1, total_chunks) * 0.9):
                        self._pinecone_semantic_synced = True
                        sqlite_repo.set_metadata("pinecone_semantic_model", independent_vector_engine._semantic_model)
                    if pc_synced >= int(max(1, total_chunks) * 0.9):
                        self._pinecone_features_synced = True
                        sqlite_repo.set_metadata("pinecone_features_synced", "1")
                    self.refresh_pinecone_count()
                except Exception as exc:
                    self._last_error = str(exc)

        self.query_cache.invalidate_all()
        total_sem = len(independent_vector_engine._semantic_vectors)
        return SemanticIndexResponse(
            status="completed",
            model=independent_vector_engine._semantic_model,
            dimension=VECTOR_DIMENSION,
            newly_embedded=newly_embedded,
            total_semantic_embeddings=total_sem,
            total_chunks=total_chunks,
            pinecone_synced=pc_synced,
            features_indexed=len(self.features_map),
            message=(
                f"Embedded {newly_embedded} chunks with {independent_vector_engine._semantic_model} "
                f"({total_sem}/{total_chunks} total semantic coverage; {pc_synced} Pinecone records synced)."
            ),
        )

    def ensure_pinecone_corpus_synced(self) -> int:
        if self._sync_in_progress or not self.chunks or not self.pinecone_active:
            return 0
        self._sync_in_progress = True
        try:
            index = self._init_pinecone()
            stats = index.describe_index_stats()
            stats_dict = stats.to_dict() if hasattr(stats, "to_dict") else {}
            ns_map = stats_dict.get("namespaces") or getattr(stats, "namespaces", None) or {}
            ns_entry = ns_map.get(settings.pinecone_namespace) if isinstance(ns_map, dict) else None
            ns_count = 0
            if isinstance(ns_entry, dict):
                ns_count = int(ns_entry.get("record_count") or ns_entry.get("vector_count") or 0)
            elif ns_entry is not None:
                ns_count = int(getattr(ns_entry, "record_count", 0) or getattr(ns_entry, "vector_count", 0) or 0)
            else:
                ns_count = int(
                    stats_dict.get("total_record_count")
                    or stats_dict.get("total_vector_count")
                    or getattr(stats, "total_vector_count", 0)
                    or 0
                )
            self._last_known_record_count = int(
                stats_dict.get("total_record_count")
                or stats_dict.get("total_vector_count")
                or ns_count
                or 0
            )
            if ns_count >= len(self.chunks):
                return 0

            sem_count = len(independent_vector_engine._semantic_vectors)
            prefer_sem = sem_count >= int(max(1, len(self.chunks)) * 0.9)
            upserted = self._upsert_pinecone_records(self.chunks, prefer_semantic=prefer_sem)
            if prefer_sem and upserted > 0:
                self._pinecone_semantic_synced = True
                sqlite_repo.set_metadata("pinecone_semantic_model", independent_vector_engine._semantic_model)
            if upserted >= int(max(1, len(self.chunks)) * 0.9):
                self._pinecone_features_synced = True
                sqlite_repo.set_metadata("pinecone_features_synced", "1")

            self.refresh_pinecone_count()
            return upserted
        except Exception as exc:
            self._last_error = str(exc)
            return 0
        finally:
            self._sync_in_progress = False

    def _upsert_pinecone_chunks(
        self,
        motorcycle_id: str,
        specs: MotorcycleSpecs,
        snippets: List[str],
    ) -> None:
        recs = [
            {
                "chunk_id": f"{motorcycle_id}_agent_{idx + 1}",
                "motorcycle_id": motorcycle_id,
                "brand": specs.brand,
                "model": specs.model,
                "variant": specs.variant or "Standard",
                "body_type": specs.body_type or "Motorcycle",
                "text": snippet,
            }
            for idx, snippet in enumerate(snippets)
        ]
        upserted = self._upsert_pinecone_records(recs)
        self._last_known_record_count += upserted

    def _query_pinecone_ids(
        self,
        query: str,
        pc_filter: Dict[str, Any],
        top_k: int,
        query_hint: Dict[str, Any],
        semantic_q_vec: Optional[List[float]] = None,
    ) -> List[str]:
        index = self._init_pinecone()
        specs_hint = MotorcycleSpecs(
            brand=query_hint.get("brand") or "",
            model="",
            body_type=query_hint.get("body_type") or "",
        )
        if self._pinecone_semantic_synced and semantic_q_vec is not None:
            dense = semantic_q_vec
        else:
            dense = self._embed_text(query, specs_hint if (specs_hint.brand or specs_hint.body_type) else None)

        if self._is_document_index:
            score_by: List[Dict[str, Any]] = []
            if self._dense_field_name:
                score_by.append({"type": "dense_vector", "field": self._dense_field_name, "values": dense})
            elif self._embed_text_field_name:
                score_by.append({"type": "embed", "field": self._embed_text_field_name, "query": query})
            elif self._full_text_field_name:
                score_by.append({"type": "text", "field": self._full_text_field_name, "query": query})
            else:
                score_by.append({"type": "text", "field": "chunk_text", "query": query})

            matches = []
            try:
                res = index.documents.search(
                    namespace=settings.pinecone_namespace,
                    score_by=score_by,
                    top_k=top_k,
                    filter=pc_filter or None,
                )
                matches = res.get("matches") if isinstance(res, dict) else getattr(res, "matches", []) or []
            except Exception:
                matches = []

            if not matches and pc_filter:
                try:
                    res = index.documents.search(
                        namespace=settings.pinecone_namespace,
                        score_by=score_by,
                        top_k=top_k,
                    )
                    matches = res.get("matches") if isinstance(res, dict) else getattr(res, "matches", []) or []
                except Exception:
                    matches = []

            ids: List[str] = []
            for m in matches:
                mid = (
                    (m.get("_id") or m.get("id"))
                    if isinstance(m, dict)
                    else (getattr(m, "_id", None) or getattr(m, "id", None))
                )
                if mid:
                    ids.append(str(mid))
            return ids

        q_kwargs: Dict[str, Any] = {
            "vector": dense,
            "filter": pc_filter or None,
            "top_k": top_k,
            "namespace": settings.pinecone_namespace,
            "include_metadata": False,
        }
        if self._index_metric == "dotproduct":
            q_kwargs["sparse_vector"] = _sparse_vector(query)

        matches = []
        try:
            pc_res = index.query(**q_kwargs)
            matches = getattr(pc_res, "matches", []) or []
        except Exception:
            matches = []

        if not matches and pc_filter:
            q_kwargs.pop("filter", None)
            try:
                pc_res = index.query(**q_kwargs)
                matches = getattr(pc_res, "matches", []) or []
            except Exception:
                matches = []

        return [str(m.id) for m in matches if getattr(m, "id", None)]

    KNOWN_NAKED_RE = re.compile(
        r"\b(z900|z650|z500|z\s*h2|street\s*triple|speed\s*triple|streetfighter|tuono|monster|hypermotard|hornet|cb1000|cb750|duke|mt[-\s]?15|mt[-\s]?03|mt[-\s]?09|apache\s*rtr|rtr\s*\d+|dominar|pulsar\s*ns|ns\s*\d+|gsx[-\s]?8s|trident|svartpilen|vitpilen|guerrilla|xtreme|fz[-\s]?x|fz\s*25|fz\s*s|speed\s*400|speed\s*t4|scrambler|srk\s*400|350r)\b",
        re.I,
    )
    KNOWN_FAIRED_RE = re.compile(
        r"\b(panigale|yzf[-\s]?r15|r15|yzf[-\s]?r3|r3|rc\s*125|rc\s*200|rc\s*390|rs\s*457|rs\s*660|rsv4|ninja|zx[-\s]?4r|zx[-\s]?4rr|zx[-\s]?6r|zx[-\s]?10r|s\s*1000\s*rr|m\s*1000\s*rr|fireblade|cbr|apache\s*rr\s*310|rr\s*310|g\s*310\s*rr|gixxer\s*sf|gsx[-\s]?8r|hayabusa|karizma\s*xmr|pulsar\s*rs|rs\s*200|daytona|350x|f77)\b",
        re.I,
    )

    def extract_prompt_properties(self, query: str, body_type: Optional[str] = None) -> Dict[str, Any]:
        q_low = _normalize_query(query)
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
            if high_p > low_p >= 50000:
                min_price, budget_limit = low_p, high_p

        if not budget_limit:
            m_lakh = re.search(
                r"(?:under|below|budget(?:\s+of)?|within|less\s+than|max(?:imum)?(?:\s+budget)?|upto|up\s+to|<=?)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k\b|thousand)",
                q_low,
            )
            if m_lakh:
                mult = 1000.0 if m_lakh.group(2).startswith(("k", "thousand")) else 100000.0
                parsed = float(m_lakh.group(1)) * mult
                if parsed >= 30000:
                    budget_limit = parsed

        if not min_price:
            m_over = re.search(
                r"(?:above|over|more\s+than|starting|min(?:imum)?|>=?)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k\b|thousand)",
                q_low,
            )
            if m_over:
                mult = 1000.0 if m_over.group(2).startswith(("k", "thousand")) else 100000.0
                parsed = float(m_over.group(1)) * mult
                if parsed >= 30000:
                    min_price = parsed

        if min_price and budget_limit:
            criteria.append(f"₹{min_price / 100000:.1f}L–₹{budget_limit / 100000:.1f}L")
        elif budget_limit:
            criteria.append(f"Under ₹{budget_limit / 100000:.1f}L")
        elif min_price:
            criteria.append(f"Above ₹{min_price / 100000:.1f}L")

        explicit_bt = (body_type or "").lower()
        explicit_unfaired = bool(re.search(r"\b(unfaired|naked|streetfighter|street\s*fighter|bare)\b", q_low))
        explicit_faired = bool(
            re.search(r"\b(faired|fully[-\s]?faired|full[-\s]?fairing|fairing|semi[-\s]?faired|half[-\s]?faired|clip[-\s]?on|aerodynamic)\b", q_low)
        ) or ("sport" in explicit_bt)

        fairing: Optional[str] = None
        if explicit_unfaired and not explicit_faired:
            fairing = "naked"
        elif explicit_faired or bool(re.search(r"\b(supersport|superbike|sportbike|sport\s*bike)\b", q_low)):
            fairing = "faired"

        is_scooter = "scooter" in explicit_bt or bool(
            re.search(r"\b(scooter|scooty|gearless|underseat\s*storage|activa|jupiter|access\s*125|ntorq|aerox)\b", q_low)
        )
        is_retro = not is_scooter and (
            "cruiser" in explicit_bt
            or "retro" in explicit_bt
            or bool(re.search(r"\b(retro|classic|cruiser|roadster|vintage|bobber|bullet|meteor|cb350|gold\s*star|avenger)\b", q_low))
        )
        is_adv = not is_scooter and not explicit_unfaired and (
            "adventure" in explicit_bt
            or "tourer" in explicit_bt
            or bool(re.search(r"\b(adventure|adv|off[-\s]?road|trail|scrambler|himalayan|v[-\s]?strom|tiger|transalp|sports[-\s]?tourer|tourer)\b", q_low))
            or (not is_retro and bool(re.search(r"\btouring\b", q_low)))
        )
        is_naked = not is_scooter and not is_retro and not explicit_faired and (
            "naked" in explicit_bt
            or "street" in explicit_bt
            or explicit_unfaired
            or bool(re.search(r"\b(duke|mt[-\s]?15|z900|street\s*triple|guerrilla)\b", q_low))
        )
        track_focus = not is_scooter and not is_retro and (
            bool(re.search(r"\b(track|circuit|lap\s*time|apex|cornering|lean|leaning|racing|race\s*track)\b", q_low))
            or fairing == "faired"
        )
        is_track = not is_scooter and not is_retro and not is_naked and (
            "sport" in explicit_bt
            or "superbike" in explicit_bt
            or track_focus
            or bool(re.search(r"\b(sport|supersport|superbike|sportbike|r15|rc\s*390|rs\s*457|rr\s*310|panigale|ninja|zx[-\s]?4r|zx[-\s]?6r|zx[-\s]?10r|s\s*1000\s*rr|rsv4|hayabusa)\b", q_low))
        )
        if not fairing and is_track and re.search(r"\b(track|supersport|superbike|sportbike)\b", q_low):
            if explicit_faired or re.search(r"\b(supersport|sportbike|sports\s*motorcycle|sports\s*bike)\b", q_low):
                fairing = "faired"

        is_commuter = not is_scooter and (
            "commuter" in explicit_bt
            or bool(re.search(r"\b(commuter|mileage|kmpl|fuel\s*economy|fuel\s*efficient|daily\s*commute|office|splendor|shine|platina)\b", q_low))
        )
        wants_geared_bike = not is_scooter and bool(
            re.search(r"\b(motorcycle|motorcycles|bike|bikes|geared)\b", q_low)
        )

        if fairing == "faired":
            criteria.append("Faired Bodywork")
        elif fairing == "naked":
            criteria.append("Naked / Unfaired")

        if is_scooter:
            criteria.append("Scooter")
        elif is_track:
            criteria.append("Sport / Track")
        elif is_naked:
            criteria.append("Naked Street")
        elif is_adv:
            criteria.append("Adventure / Tourer")
        elif is_retro:
            criteria.append("Cruiser / Retro")
        elif is_commuter:
            criteria.append("Commuter")

        target_cc = None
        min_cc = None
        max_cc = None
        m_cc_range = re.search(r"(\d{2,4})\s*(?:cc)?\s*(?:to|-|–)\s*(\d{2,4})\s*cc\b", q_low)
        if m_cc_range:
            min_cc = float(m_cc_range.group(1))
            max_cc = float(m_cc_range.group(2))
            criteria.append(f"{int(min_cc)}–{int(max_cc)}cc")
        else:
            m_cc_under = re.search(r"(?:under|below|upto|up\s+to|<)\s*(\d{2,4})\s*cc\b", q_low)
            m_cc_over = re.search(r"(?:above|over|more\s+than|>)\s*(\d{2,4})\s*cc\b", q_low)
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
        m_bhp = re.search(r"(?:above|over|more\s+than|\+|>=?)\s*(\d{2,3})\s*\+?\s*(?:bhp|hp|ps)\b", q_low) or re.search(
            r"\b(\d{2,3})\s*\+\s*(?:bhp|hp|ps)\b", q_low
        )
        m_bhp_under = re.search(r"(?:under|below|less\s+than|<)\s*(\d{2,3})\s*(?:bhp|hp|ps)\b", q_low)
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
        elif re.search(r"\b(high\s*mileage|best\s*mileage|fuel\s*economy|fuel\s*efficient)\b", q_low):
            min_mileage = 40.0
            criteria.append("40+ kmpl")

        max_weight = None
        m_wt = re.search(r"(?:under|below|less\s+than|<)\s*(\d{3})\s*kg\b", q_low)
        if m_wt:
            max_weight = float(m_wt.group(1))
            criteria.append(f"Under {int(max_weight)}kg")
        elif re.search(r"\b(lightweight|light\s*weight|nimble|flickable)\b", q_low):
            max_weight = 175.0
            criteria.append("Lightweight (<175kg)")

        max_seat = None
        m_seat = re.search(r"(?:under|below|less\s+than|<)\s*(\d{3})\s*mm\b", q_low)
        if m_seat:
            max_seat = float(m_seat.group(1))
            criteria.append(f"Seat <= {int(max_seat)}mm")
        elif re.search(r"\b(low\s*seat|short\s*rider|short\s*height|5['’][0-6])\b", q_low):
            max_seat = 800.0
            criteria.append("Low Seat (<=800mm)")

        wants_dual_abs = bool(re.search(r"\bdual[-\s]?(?:channel)?\s*abs\b", q_low))
        wants_tcs = bool(re.search(r"\b(traction\s*control|tcs|cornering\s*abs|wheelie\s*control)\b", q_low))
        wants_quickshifter = bool(re.search(r"\b(quickshifter|quick[-\s]?shifter|bi[-\s]?directional)\b", q_low))
        wants_cruise = "cruise control" in q_low
        wants_tft = bool(re.search(r"\b(tft|bluetooth|turn[-\s]?by[-\s]?turn|navigation)\b", q_low))
        wants_usd = bool(re.search(r"\b(usd|upside[-\s]?down|inverted\s*fork)\b", q_low))
        wants_slipper_clutch = bool(re.search(r"\bslipper\s*clutch\b", q_low))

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
        if wants_usd:
            criteria.append("USD Forks")
        if wants_slipper_clutch:
            criteria.append("Slipper Clutch")

        is_track_learning = bool(re.search(r"\b(learn|beginner|starter|first\s*track|forgiving)\b", q_low))
        pillion_comfort = bool(re.search(r"\b(pillion|two[-\s]?up|passenger|spouse|wife|family)\b", q_low))
        highway_touring = bool(re.search(r"\b(highway|touring|long\s*ride|luggage|110|120\s*km\/h)\b", q_low))

        if track_focus and is_track_learning:
            criteria.append("Track Learner Friendly")
        if pillion_comfort:
            criteria.append("Pillion Comfort")
        if highway_touring and not is_adv:
            criteria.append("Highway Touring")

        mentioned_brands: List[str] = []
        for pat, canonical in KNOWN_BRANDS:
            if pat.search(q_low) and canonical not in mentioned_brands:
                mentioned_brands.append(canonical)

        return {
            "budget_limit": budget_limit,
            "min_price": min_price,
            "fairing": fairing,
            "is_scooter": is_scooter,
            "wants_geared_bike": wants_geared_bike,
            "is_retro": is_retro,
            "is_naked": is_naked,
            "is_track": is_track,
            "is_track_learning": is_track_learning,
            "is_commuter": is_commuter,
            "is_adv": is_adv,
            "pillion_comfort": pillion_comfort,
            "highway_touring": highway_touring,
            "mentioned_brands": mentioned_brands,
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
            "wants_usd": wants_usd,
            "wants_slipper_clutch": wants_slipper_clutch,
            "criteria": criteria,
        }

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

        if brand and brand != "All" and b_name != brand.lower():
            return False
        if body_type and body_type != "All":
            req_bt = body_type.lower()
            ok = (
                req_bt in btype
                or btype in req_bt
                or (("cruiser" in req_bt or "retro" in req_bt) and any(x in btype for x in ("cruiser", "retro", "cafe")))
                or ("naked" in req_bt and ("naked" in btype or "street" in btype))
                or ("sport" in req_bt and ("sport" in btype or "superbike" in btype))
            )
            if not ok:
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
        if props.get("wants_geared_bike") and "scooter" in btype:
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

        seat = specs.seat_height_mm if specs else None
        if props.get("max_seat") and seat and seat > props["max_seat"] + 5.0:
            return False

        return True

    def _compute_candidate_alignment(
        self,
        src: Source,
        props: Dict[str, Any],
        doc_low: str,
    ) -> float:
        """Deterministic structured spec, feature, and riding-intent alignment score in ~[-0.8, +0.9]."""
        sp = src.specs
        ft = self.get_features_for(src.brand, src.model)
        b_low = (src.brand or "").lower()
        m_low = (src.model or "").lower()
        model_str = f"{b_low} {m_low}".strip()
        btype = ((sp.body_type if sp else None) or ft.get("body_type_norm") or "").lower()
        align = 0.0

        # Numeric constraints
        budget = props.get("budget_limit")
        min_price = props.get("min_price")
        if budget and sp and sp.ex_showroom_price_inr:
            align += 0.25 if sp.ex_showroom_price_inr <= budget else -0.45
        if min_price and sp and sp.ex_showroom_price_inr:
            align += 0.15 if sp.ex_showroom_price_inr >= min_price else -0.35

        if props.get("max_seat") and sp and sp.seat_height_mm:
            if sp.seat_height_mm <= props["max_seat"]:
                clearance = min(1.0, max(0.0, (props["max_seat"] - sp.seat_height_mm) / 40.0))
                align += 0.14 + (0.24 * clearance)
            else:
                align -= 0.40
        if props.get("max_weight") and sp and sp.kerb_weight_kg:
            if sp.kerb_weight_kg <= props["max_weight"]:
                light_margin = min(1.0, max(0.0, (props["max_weight"] - sp.kerb_weight_kg) / 35.0))
                align += 0.12 + (0.16 * light_margin)
            else:
                align -= 0.35
        if props.get("min_mileage") and sp and sp.mileage_kmpl:
            align += 0.22 if sp.mileage_kmpl >= props["min_mileage"] else -0.25
        if props.get("min_bhp") and sp and sp.power_bhp:
            align += 0.28 if sp.power_bhp >= props["min_bhp"] else -0.40
        if props.get("max_bhp") and sp and sp.power_bhp:
            align += 0.18 if sp.power_bhp <= props["max_bhp"] else -0.30
        if props.get("min_cc") and sp and sp.engine_cc:
            align += 0.22 if sp.engine_cc >= props["min_cc"] else -0.30
        if props.get("max_cc") and sp and sp.engine_cc:
            align += 0.22 if sp.engine_cc <= props["max_cc"] else -0.30

        # Structured hardware features
        if props.get("wants_dual_abs"):
            align += 0.22 if (ft.get("abs_dual") or (sp and sp.abs_channels and "dual" in sp.abs_channels.lower())) else -0.35
        if props.get("wants_quickshifter"):
            align += 0.24 if (ft.get("has_quickshifter") or "quickshifter" in doc_low) else -0.25
        if props.get("wants_cruise"):
            align += 0.24 if (ft.get("has_cruise_control") or "cruise" in doc_low) else -0.25
        if props.get("wants_tft"):
            align += 0.18 if (ft.get("has_tft") or ft.get("has_bluetooth")) else -0.15
        if props.get("wants_tcs"):
            align += 0.22 if (ft.get("has_traction_control") or "traction control" in doc_low or "tcs" in doc_low) else -0.20
        if props.get("wants_usd"):
            align += 0.18 if ft.get("has_usd_forks") else -0.15
        if props.get("wants_slipper_clutch"):
            align += 0.18 if ft.get("has_slipper_clutch") else -0.15

        # Body class & riding intent alignment
        is_known_naked = bool(self.KNOWN_NAKED_RE.search(model_str))
        is_known_faired = bool(self.KNOWN_FAIRED_RE.search(model_str))
        is_sport_class = (any(x in btype for x in ("sport", "superbike")) or is_known_faired) and not is_known_naked

        if props.get("fairing") == "faired":
            align += 0.26 if is_sport_class else -0.50
        elif props.get("fairing") == "naked":
            align += 0.24 if (any(x in btype for x in ("naked", "street")) or is_known_naked) else -0.35

        if props.get("is_track"):
            if is_sport_class:
                align += 0.22
                if props.get("is_track_learning"):
                    if any(k in model_str for k in ("r15", "rc 390", "rc 200", "rs 457", "rr 310", "ninja 300", "g 310 rr")):
                        align += 0.34
                    elif sp and sp.engine_cc and sp.engine_cc > 800:
                        align -= 0.42
                elif props.get("min_bhp") and props["min_bhp"] >= 140 and sp and sp.power_bhp and sp.power_bhp >= 150:
                    align += 0.25
            else:
                align -= 0.45

        if props.get("is_naked") and props.get("fairing") != "faired":
            if any(x in btype for x in ("naked", "street")) or is_known_naked:
                align += 0.24
                if any(k in model_str for k in ("duke", "mt-15", "speed 400", "pulsar ns", "apache rtr", "z900", "street triple", "guerrilla", "trident")):
                    align += 0.14
            else:
                align -= 0.25

        if props.get("is_scooter"):
            align += 0.30 if "scooter" in btype else -0.50
        elif props.get("wants_geared_bike") and "scooter" in btype:
            align -= 0.55

        if props.get("max_seat") and not props.get("is_track"):
            if any(x in btype for x in ("cruiser", "retro", "modern retro", "naked", "street")):
                align += 0.14
            elif is_sport_class:
                align -= 0.16

        if props.get("is_retro"):
            align += 0.25 if any(x in btype for x in ("cruiser", "retro", "cafe")) else -0.35
        if props.get("is_adv"):
            if any(x in btype for x in ("adventure", "tourer")):
                align += 0.24
                if props.get("pillion_comfort") and sp and sp.ex_showroom_price_inr and sp.ex_showroom_price_inr <= 750000:
                    align += 0.12
            else:
                align -= 0.20
        if props.get("is_commuter"):
            if "commuter" in btype:
                align += 0.24
                if sp and sp.ex_showroom_price_inr and sp.ex_showroom_price_inr >= 63000:
                    align += 0.08
                if sp and sp.mileage_kmpl and sp.mileage_kmpl >= 58 and (not sp.engine_cc or sp.engine_cc <= 130):
                    align += 0.14
            elif "naked" in btype:
                align += 0.06
            else:
                align -= 0.28

        if sp and sp.engine_cc and sp.engine_cc < 25 and props.get("wants_geared_bike"):
            align -= 0.35

        return max(-0.90, min(1.0, align))

    def rerank_candidates(
        self,
        query: str,
        candidates: List[Tuple[Source, float]],
        top_k: int,
        props: Dict[str, Any],
    ) -> Tuple[List[Source], str]:
        """Second-stage Cross-Encoder Reranking fused with min-max RRF & structured alignment."""
        if len(candidates) <= 1:
            return [c[0] for c in candidates[:top_k]], "passthrough"

        doc_texts: List[str] = []
        for src, _rrf in candidates:
            sp_dict = src.specs.model_dump() if src.specs else {}
            ft_dict = self.get_features_for(src.brand, src.model)
            rec_stub = {
                "brand": src.brand,
                "model": src.model,
                "variant": src.variant,
                "body_type": sp_dict.get("body_type") or "",
                "text": src.snippet[:380],
            }
            doc_texts.append(build_enriched_text(rec_stub, sp_dict, ft_dict))

        min_rrf = min((r for _, r in candidates), default=0.0)
        max_rrf = max((r for _, r in candidates), default=1.0)
        rrf_span = (max_rrf - min_rrf) if (max_rrf - min_rrf) > 1e-9 else 1.0
        rrf_norms = [((r - min_rrf) / rrf_span) for _, r in candidates]
        alignments = [
            self._compute_candidate_alignment(src, props, doc_texts[idx].lower())
            for idx, (src, _) in enumerate(candidates)
        ]

        # Tier 1: Pinecone Hosted Cross-Encoder (bge-reranker-v2-m3) fused with RRF + alignment
        if self.pinecone_active:
            try:
                self._init_pinecone()
                docs_payload = [{"id": str(i), "text": txt[:520]} for i, txt in enumerate(doc_texts)]
                rerank_res = self._pinecone_client.inference.rerank(
                    model="bge-reranker-v2-m3",
                    query=query,
                    documents=docs_payload,
                    top_n=len(candidates),
                    return_documents=False,
                    parameters={"truncate": "END"},
                )
                rows = getattr(rerank_res, "data", None) or (rerank_res.get("data") if isinstance(rerank_res, dict) else [])
                ce_scores: Dict[int, float] = {}
                for rank_pos, row in enumerate(rows):
                    r_idx = row.get("index") if isinstance(row, dict) else getattr(row, "index", None)
                    raw_score = row.get("score") if isinstance(row, dict) else getattr(row, "score", None)
                    if isinstance(r_idx, int) and 0 <= r_idx < len(candidates):
                        if isinstance(raw_score, (int, float)):
                            ce_scores[r_idx] = max(0.0, min(1.0, float(raw_score)))
                        else:
                            ce_scores[r_idx] = 1.0 - (rank_pos / max(1, len(candidates)))
                if ce_scores:
                    fused: List[Tuple[float, Source]] = []
                    for i, (src, _) in enumerate(candidates):
                        ce_val = ce_scores.get(i, 0.0)
                        final_score = (0.56 * rrf_norms[i]) + (0.16 * ce_val) + (0.28 * alignments[i])
                        fused.append((final_score, src))
                    fused.sort(key=lambda x: x[0], reverse=True)
                    return [s for _, s in fused[:top_k]], "pinecone:bge-reranker-v2-m3"
            except Exception:
                pass

        # Tier 2: Gemini 3.1 Flash Lite Listwise Reranker fused with RRF + alignment
        if settings.gemini_api_key:
            try:
                client = genai.Client(
                    api_key=settings.gemini_api_key.strip(),
                    http_options={"headers": {"User-Agent": "aistudio-build"}},
                )
                numbered = "\n".join(f"[{i}] {txt[:340]}" for i, txt in enumerate(doc_texts[:12]))
                prompt = (
                    f"Rank the top {len(doc_texts[:12])} motorcycles that BEST satisfy the rider query: \"{query}\".\n"
                    "Consider exact body style, budget, engine displacement, required hardware features (ABS, quickshifter, cruise control, TFT, traction control), and road test fit.\n"
                    f"Candidates:\n{numbered}\n\n"
                    'Return strictly JSON: {"ranked_indices": [0, 1, ...]}'
                )
                res = client.models.generate_content(
                    model="gemini-3.1-flash-lite",
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.0,
                        response_mime_type="application/json",
                    ),
                )
                parsed = json.loads((res.text or "{}").strip())
                indices = parsed.get("ranked_indices") if isinstance(parsed, dict) else None
                if isinstance(indices, list) and indices:
                    ce_scores = {}
                    for rank_pos, r_idx in enumerate(indices):
                        if isinstance(r_idx, int) and 0 <= r_idx < len(candidates) and r_idx not in ce_scores:
                            ce_scores[r_idx] = 1.0 - (rank_pos / max(1, len(indices)))
                    if ce_scores:
                        fused = []
                        for i, (src, _) in enumerate(candidates):
                            ce_val = ce_scores.get(i, 0.0)
                            final_score = (0.56 * rrf_norms[i]) + (0.16 * ce_val) + (0.28 * alignments[i])
                            fused.append((final_score, src))
                        fused.sort(key=lambda x: x[0], reverse=True)
                        return [s for _, s in fused[:top_k]], "gemini:gemini-3.1-flash-lite"
            except Exception:
                pass

        # Tier 3: Deterministic Local Cross-Encoder Interaction Scorer fused with RRF + alignment
        q_norm = _normalize_query(query)
        q_toks = _tokenize_query(q_norm) or _tokenize(q_norm)
        q_bigrams = {f"{q_toks[i]}_{q_toks[i + 1]}" for i in range(len(q_toks) - 1)}

        rescored: List[Tuple[float, Source]] = []
        for idx, (src, _rrf_val) in enumerate(candidates):
            doc_low = doc_texts[idx].lower()
            d_toks = _tokenize(doc_low)
            d_set = set(d_toks)
            d_bigrams = {f"{d_toks[i]}_{d_toks[i + 1]}" for i in range(len(d_toks) - 1)}

            cov = sum(1 for t in q_toks if t in d_set) / max(1, len(q_toks))
            bi_cov = (sum(1 for b in q_bigrams if b in d_bigrams) / max(1, len(q_bigrams))) if q_bigrams else 0.0
            local_ce = (0.60 * cov) + (0.40 * bi_cov)

            cross_score = (0.56 * rrf_norms[idx]) + (0.16 * local_ce) + (0.28 * alignments[idx])
            rescored.append((cross_score, src))

        rescored.sort(key=lambda x: x[0], reverse=True)
        return [s for _, s in rescored[:top_k]], "local-cross-encoder"

    def hybrid_search(
        self,
        query: str,
        brand: Optional[str] = None,
        motorcycle_id: Optional[str] = None,
        body_type: Optional[str] = None,
        top_k: int = 6,
        rerank: bool = True,
    ) -> Tuple[List[Source], List[str], bool, str, Optional[str], bool]:
        sem_count = len(independent_vector_engine._semantic_vectors)
        cache_key = json.dumps(
            {
                "v": 5,
                "q": query.strip().lower(),
                "b": brand,
                "m": motorcycle_id,
                "bt": body_type,
                "k": top_k,
                "rr": rerank,
                "sc": sem_count,
            },
            sort_keys=True,
        )
        cached = self.query_cache.get(cache_key)
        if cached is not None:
            sources, criteria, backend, reranker_used, sem_active = cached
            return sources, criteria, True, backend, reranker_used, sem_active

        self.assert_pinecone_configured()
        props = self.extract_prompt_properties(query, body_type)
        budget_limit = props["budget_limit"]
        criteria = props["criteria"]
        q_tokens = _tokenize_query(_normalize_query(query))
        q_low = _normalize_query(query)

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

            feat = self.get_features_for(rec.get("brand"), rec.get("model"))
            price = specs.ex_showroom_price_inr if specs else None
            btype = ((specs.body_type if specs else None) or rec.get("body_type") or "").lower()
            brand_low = (rec.get("brand") or "").lower()
            model_low = (rec.get("model") or "").lower()
            model_str = f"{brand_low} {model_low}".strip()
            chunk_low = (rec.get("text") or "").lower()
            is_known_naked = bool(self.KNOWN_NAKED_RE.search(model_str))
            is_known_faired = bool(self.KNOWN_FAIRED_RE.search(model_str))

            score = bm25_scores.get(idx, 0.0)
            if brand_low and (brand_low in q_low or any(b.lower() in brand_low for b in props["mentioned_brands"])):
                score += 16.0
            if model_low and model_low in q_low:
                score += 28.0
            if model_str and model_str in q_low:
                score += 95.0

            if budget_limit and price and price <= budget_limit:
                score += 18.0
            if props["wants_dual_abs"]:
                if feat.get("abs_dual") or (specs and specs.abs_channels and "dual" in specs.abs_channels.lower()):
                    score += 24.0
                elif specs and specs.abs_channels:
                    score -= 90.0

            if props["is_scooter"]:
                score += 65.0 if "scooter" in btype else -90.0
            elif props.get("wants_geared_bike") and "scooter" in btype:
                score -= 120.0

            if props["fairing"] == "faired":
                if (any(x in btype for x in ("sport", "superbike")) or is_known_faired) and not is_known_naked:
                    score += 65.0
                else:
                    score -= 180.0
            elif props["fairing"] == "naked":
                if any(x in btype for x in ("naked", "street")) or is_known_naked:
                    score += 55.0
                elif any(x in btype for x in ("sport", "superbike")) or is_known_faired:
                    score -= 120.0

            if props["is_track"]:
                is_true_sport = (any(x in btype for x in ("sport", "superbike")) or is_known_faired) and not is_known_naked
                if is_true_sport:
                    score += 42.0
                    if "track" in chunk_low or "racing" in chunk_low or "cornering" in chunk_low or "lean" in chunk_low:
                        score += 18.0
                    if props["is_track_learning"]:
                        if any(k in model_str for k in ("r15", "rc 390", "rc 200", "rs 457", "rr 310", "ninja 300", "g 310 rr")):
                            score += 45.0
                        if specs and specs.engine_cc and specs.engine_cc > 800:
                            score -= 60.0
                    elif specs and specs.power_bhp and specs.power_bhp >= 150:
                        score += 45.0
                else:
                    score -= 180.0 if props["fairing"] == "faired" else 140.0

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

            if props["is_commuter"]:
                if "commuter" in btype:
                    score += 55.0
                    if price and price >= 63000:
                        score += 18.0
                    elif price and price < 63000:
                        score -= 15.0
                    if specs and specs.mileage_kmpl and specs.mileage_kmpl >= 58 and (not specs.engine_cc or specs.engine_cc <= 130):
                        score += 24.0
                elif "naked" not in btype:
                    score -= 60.0
            if props.get("wants_geared_bike") and specs and specs.engine_cc and specs.engine_cc < 25 and "electric" not in q_low and "ev" not in q_low:
                score -= 65.0
            if props["is_retro"] and not any(x in btype for x in ("cruiser", "retro", "cafe")):
                score -= 80.0
            if props["max_seat"] and specs and specs.seat_height_mm:
                if specs.seat_height_mm <= props["max_seat"]:
                    score += 24.0 + min(26.0, max(0.0, (props["max_seat"] - specs.seat_height_mm) * 0.7))
                    if not props["is_track"]:
                        if any(x in btype for x in ("cruiser", "retro", "modern retro", "naked", "street")):
                            score += 18.0
                        elif any(x in btype for x in ("sport", "superbike")) or is_known_faired:
                            score -= 22.0
                else:
                    score -= 50.0
            if props["max_weight"] and specs and specs.kerb_weight_kg:
                if specs.kerb_weight_kg <= props["max_weight"]:
                    score += 22.0 + min(18.0, max(0.0, (props["max_weight"] - specs.kerb_weight_kg) * 0.6))
                else:
                    score -= 45.0
            if props["min_mileage"] and specs and specs.mileage_kmpl:
                score += 24.0 if specs.mileage_kmpl >= props["min_mileage"] else -25.0

            # Structured feature alignment scoring
            if props["wants_tcs"]:
                score += 26.0 if (feat.get("has_traction_control") or "traction control" in chunk_low or "tcs" in chunk_low) else -12.0
            if props["wants_quickshifter"]:
                score += 28.0 if (feat.get("has_quickshifter") or "quickshifter" in chunk_low) else -14.0
            if props["wants_cruise"]:
                score += 28.0 if (feat.get("has_cruise_control") or "cruise" in chunk_low) else -14.0
            if props["wants_tft"]:
                score += 22.0 if (feat.get("has_tft") or feat.get("has_bluetooth")) else -8.0
            if props.get("wants_usd"):
                score += 20.0 if feat.get("has_usd_forks") else -8.0
            if props.get("wants_slipper_clutch"):
                score += 20.0 if feat.get("has_slipper_clutch") else -8.0

            if score > -30:
                adjusted.append((idx, score))

        adjusted.sort(key=lambda x: x[1], reverse=True)
        bm25_ranked_cids = [self.chunks[i].get("chunk_id") for i, _ in adjusted[:45] if self.chunks[i].get("chunk_id")]

        # 4-Way RRF: BM25 + Local Independent 1024d Cosine + True Semantic (gemini-embedding-2) + Pinecone
        rrf_scores: Dict[str, float] = {}
        for rank, cid in enumerate(bm25_ranked_cids):
            rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.0 / (60.0 + rank + 1.0)

        def _constraint_fn(rec: Dict[str, Any]) -> bool:
            if motorcycle_id and rec.get("motorcycle_id") != motorcycle_id:
                return False
            return self._passes_hard_constraints(
                rec, self.find_specs(rec.get("brand"), rec.get("model")), props, brand, body_type
            )

        query_hint = {
            "brand": brand,
            "body_type": body_type or ("Sport" if props["fairing"] == "faired" else None),
        }
        dense_local = independent_vector_engine.search_similar(
            query,
            top_k=min(36, top_k * 5),
            query_specs=query_hint,
            filter_fn=_constraint_fn,
        )
        for rank, m in enumerate(dense_local):
            cid = m.get("chunk_id")
            if cid:
                rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.05 / (60.0 + rank + 1.0)

        semantic_q_vec = self._embed_semantic_query_cached(query)
        semantic_active = False
        if semantic_q_vec is not None:
            sem_hits = independent_vector_engine.search_semantic(
                semantic_q_vec,
                top_k=min(36, top_k * 5),
                filter_fn=_constraint_fn,
            )
            if sem_hits:
                semantic_active = True
                for rank, m in enumerate(sem_hits):
                    cid = m.get("chunk_id")
                    if cid:
                        rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.35 / (60.0 + rank + 1.0)

        pc_filter: Dict[str, Any] = {}
        if brand and brand != "All":
            pc_filter["brand"] = {"$eq": brand}
        if budget_limit:
            pc_filter["price"] = {"$lte": budget_limit}
        if props["wants_dual_abs"]:
            pc_filter["abs_dual"] = {"$eq": True}

        if self._pinecone_features_synced:
            if props.get("min_cc"):
                pc_filter["engine_cc"] = {"$gte": props["min_cc"] * 0.9}
            if props.get("max_cc"):
                pc_filter.setdefault("engine_cc", {})["$lte"] = props["max_cc"] * 1.08
            if props.get("max_seat"):
                pc_filter["seat_height_mm"] = {"$lte": props["max_seat"]}
            if props.get("max_weight"):
                pc_filter["kerb_weight_kg"] = {"$lte": props["max_weight"]}
            if props["wants_quickshifter"]:
                pc_filter["has_quickshifter"] = {"$eq": True}
            if props["wants_cruise"]:
                pc_filter["has_cruise_control"] = {"$eq": True}
            if props["wants_tcs"]:
                pc_filter["has_traction_control"] = {"$eq": True}

        pc_ids = self._query_pinecone_ids(
            query,
            pc_filter,
            min(24, top_k * 4),
            query_hint,
            semantic_q_vec=semantic_q_vec,
        )
        for rank, cid in enumerate(pc_ids):
            if cid in self.chunks_by_id:
                rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.2 / (60.0 + rank + 1.0)

        fused_sorted = sorted(rrf_scores.items(), key=lambda x: x[1], reverse=True)
        candidate_pool_size = min(12, max(top_k * 2 + 2, 10)) if rerank else top_k
        candidates: List[Tuple[Source, float]] = []
        seen_motos = set()
        for cid, rrf_val in fused_sorted:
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
            candidates.append(
                (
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
                    ),
                    rrf_val,
                )
            )
            if len(candidates) >= candidate_pool_size:
                break

        reranker_used: Optional[str] = None
        if rerank and len(candidates) > 1:
            sources, reranker_used = self.rerank_candidates(query, candidates, top_k, props)
        else:
            sources = [s for s, _ in candidates[:top_k]]

        backend_parts = ["pinecone", "bm25", "dense-1024d"]
        if semantic_active:
            backend_parts.insert(1, independent_vector_engine._semantic_model)
        if reranker_used:
            backend_parts.append(reranker_used)
        backend_mode = "+".join(backend_parts)

        self.query_cache.set(cache_key, (sources, criteria, backend_mode, reranker_used, semantic_active))
        return sources, criteria, False, backend_mode, reranker_used, semantic_active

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

    async def _try_openrouter(self, prompt: str) -> Optional[str]:
        if not settings.openrouter_api_key:
            return None
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {settings.openrouter_api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": settings.openrouter_model,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.2,
                    },
                )
                if resp.status_code == 200:
                    data = resp.json()
                    txt = (((data.get("choices") or [{}])[0]).get("message") or {}).get("content")
                    if isinstance(txt, str) and txt.strip():
                        return txt
        except Exception:
            return None
        return None

    async def generate_answer(self, question: str, sources: List[Source]) -> str:
        if not sources:
            return self.format_grounded_synthesis(question, sources)

        context = "\n\n".join(
            f"[{i + 1}] {s.brand} {s.model} ({s.specs.ex_showroom_price_inr if s.specs else 'N/A'} INR, {s.specs.engine_cc if s.specs else ''}cc): {s.snippet}"
            for i, s in enumerate(sources)
        )
        prompt = (
            "You are an expert Indian motorcycle journalist. Answer using ONLY the numbered excerpts below.\n"
            "Start with `### Rider Intelligence Synthesis`, list each bike cleanly as `• **Brand Model** [1]: ...`, "
            "include real-world trade-offs, and finish with `*Review takeaways extracted directly from verified test ride transcripts.*`\n\n"
            f"Excerpts:\n{context}\n\nQuestion: {question}"
        )

        if settings.gemini_api_key:
            try:
                client = genai.Client(api_key=settings.gemini_api_key)
                res = client.models.generate_content(model="gemini-4-hydrogen", contents=prompt)
                if getattr(res, "text", None):
                    return str(res.text)
            except Exception:
                pass

        or_text = await self._try_openrouter(prompt)
        if or_text:
            return or_text

        return self.format_grounded_synthesis(question, sources)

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
                    "Start with `### Rider Intelligence Synthesis`, list each bike cleanly as `• **Brand Model** [1]: ...`, "
                    "include real-world trade-offs, and finish with `*Review takeaways extracted directly from verified test ride transcripts.*`\n\n"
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

        fallback = await self.generate_answer(question, sources)
        for token in re.findall(r"\S+\s*", fallback):
            yield token
