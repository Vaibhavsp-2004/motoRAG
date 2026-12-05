"""Independent 1024-Dimensional Vector Embedding & Cosine Similarity Module.

Works completely independently of LLM agents and external Gemini API rate limits.
Produces deterministic, L2-normalized 1024-dim vectors matching the live Pinecone
index (`moto-rag`, metric: cosine, dimension: 1024).
"""

from __future__ import annotations

import hashlib
import math
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

VECTOR_DIMENSION = 1024
LEXICAL_DIM = 512
SUBWORD_DIM = 384
STRUCT_OFFSET = LEXICAL_DIM + SUBWORD_DIM  # 896
STRUCT_DIM = VECTOR_DIMENSION - STRUCT_OFFSET  # 128

SEMANTIC_MODEL = "gemini-embedding-2"
SEMANTIC_FALLBACK_MODEL = "gemini-embedding-001"

STOP_WORDS = {
    "a", "an", "the", "and", "or", "for", "with", "that", "this", "from", "into",
    "are", "was", "were", "been", "have", "has", "had", "will", "would", "could",
    "should", "what", "which", "who", "whom", "when", "where", "why", "how", "can",
    "i", "you", "my", "your", "me", "want", "need", "looking", "best", "good",
    "suggest", "recommend", "bike", "bikes", "motorcycle", "motorcycles", "ride",
    "riding", "very", "more", "most", "some", "under", "above", "over", "below",
}

DOMAIN_SYNONYMS: Dict[str, List[str]] = {
    "faired": ["fairing", "aerodynamic", "supersport", "sportbike", "clipon", "windscreen"],
    "fairing": ["faired", "supersport", "aerodynamic", "sportbike"],
    "naked": ["unfaired", "streetfighter", "upright", "street"],
    "unfaired": ["naked", "streetfighter", "street"],
    "streetfighter": ["naked", "unfaired", "agile", "street"],
    "track": ["circuit", "cornering", "leaning", "apex", "lap", "supersport", "race", "quickshifter"],
    "leaning": ["cornering", "track", "lean", "apex", "chassis"],
    "cornering": ["track", "leaning", "apex", "handling"],
    "superbike": ["liter", "track", "faired", "highpower", "flagship"],
    "supersport": ["faired", "track", "sport", "clipon"],
    "sport": ["faired", "track", "sporty", "agile"],
    "cruiser": ["retro", "classic", "relaxed", "lowseat", "torque", "highway"],
    "retro": ["classic", "heritage", "cruiser", "roadster", "thump"],
    "classic": ["retro", "cruiser", "heritage", "roadster"],
    "adventure": ["offroad", "trail", "tourer", "suspension", "groundclearance", "adv"],
    "touring": ["highway", "cruising", "luggage", "pillion", "comfort", "tourer"],
    "commuter": ["mileage", "daily", "office", "city", "traffic", "fueleconomy"],
    "mileage": ["kmpl", "fueleconomy", "commuter", "efficient"],
    "scooter": ["cvt", "gearless", "underseat", "floorboard", "storage"],
    "pillion": ["passenger", "rear", "comfort", "seat", "cushion"],
    "twin": ["paralleltwin", "vtwin", "twincylinder"],
    "inline4": ["inlinefour", "fourcylinder", "screamer"],
    "triple": ["threecylinder", "inline3"],
    "lightweight": ["nimble", "flickable", "light", "agile"],
    "abs": ["braking", "dualchannel", "safety"],
    "quickshifter": ["clutchless", "bidirectional", "shifter"],
    "tft": ["display", "cluster", "bluetooth", "navigation", "connectivity"],
}


def compute_text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()[:24]


def build_enriched_text(
    rec: Dict[str, Any],
    specs: Optional[Dict[str, Any]] = None,
    features: Optional[Dict[str, Any]] = None,
    variant_names: Optional[List[str]] = None,
) -> str:
    """Build structured-metadata + feature-enriched text for BM25, semantic embedding & reranking."""
    sp = specs or {}
    ft = features or {}
    brand = str(rec.get("brand") or sp.get("brand") or "").strip()
    model = str(rec.get("model") or sp.get("model") or "").strip()
    variant = str(rec.get("variant") or sp.get("variant") or "").strip()
    body_type = str(sp.get("body_type") or rec.get("body_type") or "").strip()

    header_parts: List[str] = []
    if brand or model:
        header_parts.append(f"{brand} {model}".strip())
    if variant and variant.lower() not in ("standard", "all variants comparison"):
        header_parts.append(f"Variant: {variant}")
    if body_type:
        header_parts.append(f"Body: {body_type}")
    if sp.get("engine_cc"):
        header_parts.append(f"{int(round(float(sp['engine_cc'])))}cc")
    if sp.get("power_bhp"):
        header_parts.append(f"{sp['power_bhp']} BHP")
    if sp.get("ex_showroom_price_inr"):
        header_parts.append(f"Ex-Showroom Rs {int(round(float(sp['ex_showroom_price_inr'])))}")
    if sp.get("mileage_kmpl"):
        header_parts.append(f"{sp['mileage_kmpl']} kmpl")
    if sp.get("seat_height_mm"):
        header_parts.append(f"Seat {int(round(float(sp['seat_height_mm'])))}mm")
    if sp.get("kerb_weight_kg"):
        header_parts.append(f"Weight {int(round(float(sp['kerb_weight_kg'])))}kg")
    if sp.get("abs_channels"):
        header_parts.append(f"ABS: {sp['abs_channels']}")

    tags = ft.get("feature_tags") or []
    if tags:
        header_parts.append("Features: " + ", ".join(str(t) for t in tags[:10]))

    vlist = variant_names or ft.get("variant_names") or []
    if vlist:
        header_parts.append("Trims: " + ", ".join(str(v) for v in vlist[:8]))

    header = " | ".join(p for p in header_parts if p)
    raw_text = str(rec.get("text") or "").strip()
    return f"[{header}] {raw_text}" if header else raw_text


def _fnv1a(s: str, seed: int = 2166136261) -> int:
    h = seed & 0xFFFFFFFF
    for ch in s:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def _add_feature(vec: List[float], offset: int, span: int, key: str, weight: float) -> None:
    h1 = _fnv1a(key, 2166136261)
    h2 = _fnv1a(key, 374761393)
    idx = offset + (h1 % span)
    sign = 1.0 if (h2 & 1) == 0 else -1.0
    vec[idx] += sign * weight


def _tokenize_normalized(text: str) -> List[str]:
    cleaned = text.lower()
    cleaned = re.sub(r"inline[-\s]?4", "inline4", cleaned)
    cleaned = re.sub(r"inline\s*four", "inline4", cleaned)
    cleaned = re.sub(r"dual[-\s]?channel", "dualchannel", cleaned)
    cleaned = re.sub(r"low[-\s]?seat", "lowseat", cleaned)
    cleaned = re.sub(r"off[-\s]?road", "offroad", cleaned)
    return re.findall(r"[a-z0-9]+", cleaned)


def _l2_normalize(vec: List[float]) -> List[float]:
    if not vec:
        fallback = [0.0] * VECTOR_DIMENSION
        fallback[0] = 1.0
        return fallback
    norm_sq = sum(v * v for v in vec)
    norm = math.sqrt(norm_sq)
    if norm > 1e-12:
        inv = 1.0 / norm
        return [round(v * inv, 6) for v in vec]
    out = list(vec)
    out[0] = 1.0
    return out


class IndependentVectorEngine:
    """1024-dim Dual Vector Engine: True Semantic (gemini-embedding-2) + Local Dense Fallback."""

    def __init__(self) -> None:
        self._records: List[Dict[str, Any]] = []
        self._vectors: List[List[float]] = []
        self._id_to_pos: Dict[str, int] = {}
        self._semantic_vectors: Dict[str, List[float]] = {}
        self._semantic_hashes: Dict[str, str] = {}
        self._semantic_model: str = SEMANTIC_MODEL

    def _embed_chunk_record(
        self,
        rec: Dict[str, Any],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
        find_features_dict: Optional[Callable[[Optional[str], Optional[str]], Dict[str, Any]]] = None,
    ) -> List[float]:
        specs = find_specs_dict(rec.get("brand"), rec.get("model"))
        feats = find_features_dict(rec.get("brand"), rec.get("model")) if find_features_dict else {}
        doc_txt = build_enriched_text(rec, specs, feats)
        merged_specs = {
            **specs,
            "brand": rec.get("brand") or specs.get("brand"),
            "model": rec.get("model") or specs.get("model"),
            "body_type": specs.get("body_type") or rec.get("body_type"),
            "_features": feats,
        }
        return self.embed_text(doc_txt, merged_specs)

    def embed_text(self, text: str, specs: Optional[Dict[str, Any]] = None) -> List[float]:
        vec = [0.0] * VECTOR_DIMENSION
        raw_tokens = _tokenize_normalized(text)
        tokens = [t for t in raw_tokens if len(t) > 1 and t not in STOP_WORDS]
        active = tokens if tokens else raw_tokens

        tf: Dict[str, int] = {}
        for tok in active:
            tf[tok] = tf.get(tok, 0) + 1

        for tok, count in tf.items():
            w = 1.0 + math.log(count)
            _add_feature(vec, 0, LEXICAL_DIM, f"u:{tok}", w * 1.15)
            for syn in DOMAIN_SYNONYMS.get(tok, []):
                _add_feature(vec, 0, LEXICAL_DIM, f"u:{syn}", w * 0.45)

        for i in range(len(active) - 1):
            _add_feature(vec, 0, LEXICAL_DIM, f"b:{active[i]}_{active[i + 1]}", 0.9)

        for tok in active[:64]:
            padded = f"^{tok}$"
            if len(padded) >= 3:
                for i in range(len(padded) - 2):
                    _add_feature(vec, LEXICAL_DIM, SUBWORD_DIM, f"c3:{padded[i:i+3]}", 0.32)
            if len(padded) >= 4:
                for i in range(len(padded) - 3):
                    _add_feature(vec, LEXICAL_DIM, SUBWORD_DIM, f"c4:{padded[i:i+4]}", 0.28)

        q_low = text.lower()
        sp = specs or {}
        ft = sp.get("_features") if isinstance(sp.get("_features"), dict) else {}
        b_type = str(sp.get("body_type") or "").lower()
        brand_low = str(sp.get("brand") or "").lower()
        model_low = str(sp.get("model") or "").lower()

        if brand_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, f"brand:{brand_low}", 1.2)
        if model_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, f"model:{model_low}", 1.4)

        if ("sport" in b_type or "superbike" in b_type) or re.search(
            r"\b(faired|fairing|supersport|superbike|r15|rc 390|rs 457|panigale|ninja|rr 310|rsv4|daytona)\b", q_low
        ):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:sport_faired", 1.6)
        if ("naked" in b_type or "street" in b_type) or re.search(
            r"\b(naked|unfaired|streetfighter|duke|z900|street triple|mt-15)\b", q_low
        ):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:naked_street", 1.6)
        if any(k in b_type for k in ("cruiser", "retro", "cafe")) or re.search(
            r"\b(cruiser|retro|classic|meteor|bullet|cb350)\b", q_low
        ):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:cruiser_retro", 1.6)
        if ("adventure" in b_type or "tourer" in b_type) or re.search(
            r"\b(adventure|off-road|trail|himalayan|v-strom)\b", q_low
        ):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:adventure", 1.6)
        if "commuter" in b_type or re.search(r"\b(commuter|splendor|shine|platina|raider)\b", q_low):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:commuter", 1.6)
        if "scooter" in b_type or re.search(r"\b(scooter|scooty|activa|jupiter|aerox|ntorq|access)\b", q_low):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "cat:scooter", 1.6)

        cc = sp.get("engine_cc")
        if cc and cc > 0:
            cc_b = "small" if cc <= 160 else ("mid" if cc <= 450 else ("upper_mid" if cc <= 800 else "liter"))
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, f"cc:{cc_b}", 0.9)
        bhp = sp.get("power_bhp")
        if bhp and bhp > 0:
            bhp_b = "entry" if bhp < 20 else ("perf" if bhp < 50 else ("high" if bhp < 120 else "superbike"))
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, f"bhp:{bhp_b}", 0.9)
        price = sp.get("ex_showroom_price_inr")
        if price and price > 0:
            pl = price / 100000.0
            pb = "budget" if pl <= 1.5 else ("mid" if pl <= 3.5 else ("premium" if pl <= 10 else "exotic"))
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, f"price:{pb}", 0.8)
        abs_ch = str(sp.get("abs_channels") or "").lower()
        if "dual" in abs_ch or ft.get("abs_dual"):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:dual_abs", 0.9)
        seat = sp.get("seat_height_mm")
        if seat and seat <= 800:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:low_seat", 0.8)
        wt = sp.get("kerb_weight_kg")
        if wt and wt <= 175:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:lightweight", 0.8)

        # Structured hardware feature flags
        if ft.get("has_tft") or re.search(r"\btft\b", q_low):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:tft", 0.95)
        if ft.get("has_bluetooth") or str(sp.get("bluetooth_yn") or "").lower() == "yes" or "bluetooth" in q_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:bluetooth", 0.85)
        if ft.get("has_quickshifter") or "quickshifter" in q_low or "quick-shifter" in q_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:quickshifter", 1.05)
        if ft.get("has_cruise_control") or "cruise control" in q_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:cruise_control", 1.05)
        if ft.get("has_traction_control") or re.search(r"\b(traction control|tcs)\b", q_low):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:traction_control", 0.95)
        if ft.get("has_usd_forks") or re.search(r"\b(usd|upside down|inverted fork)\b", q_low):
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:usd_forks", 0.85)
        if ft.get("has_slipper_clutch") or "slipper clutch" in q_low:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:slipper_clutch", 0.85)

        return _l2_normalize(vec)

    def cosine_similarity(self, a: List[float], b: List[float]) -> float:
        dot = sum(x * y for x, y in zip(a, b))
        na = math.sqrt(sum(x * x for x in a))
        nb = math.sqrt(sum(y * y for y in b))
        denom = na * nb
        return round(dot / denom, 5) if denom > 1e-12 else 0.0

    def load_semantic_vectors(self, cached_embeddings: Dict[str, Tuple[str, List[float]]]) -> int:
        loaded = 0
        for cid, (text_hash, vec) in cached_embeddings.items():
            if len(vec) == VECTOR_DIMENSION:
                self._semantic_vectors[cid] = vec
                self._semantic_hashes[cid] = text_hash
                loaded += 1
        return loaded

    def upsert_semantic_vectors(self, items: Dict[str, Tuple[str, List[float]]]) -> None:
        for cid, (text_hash, vec) in items.items():
            if len(vec) == VECTOR_DIMENSION:
                self._semantic_vectors[cid] = vec
                self._semantic_hashes[cid] = text_hash

    def has_semantic_vectors(self) -> bool:
        return len(self._semantic_vectors) > 0

    def get_semantic_vector(self, chunk_id: str) -> Optional[List[float]]:
        return self._semantic_vectors.get(chunk_id)

    def get_semantic_hash(self, chunk_id: str) -> Optional[str]:
        return self._semantic_hashes.get(chunk_id)

    def embed_semantic_batch(
        self,
        texts: List[str],
        task_type: str = "RETRIEVAL_DOCUMENT",
        api_key: Optional[str] = None,
    ) -> Optional[List[List[float]]]:
        if not texts or not api_key:
            return None
        try:
            from google import genai
            from google.genai import types

            client = genai.Client(
                api_key=api_key.strip(),
                http_options={"headers": {"User-Agent": "aistudio-build"}},
            )
            models_to_try = [self._semantic_model]
            if SEMANTIC_FALLBACK_MODEL not in models_to_try:
                models_to_try.append(SEMANTIC_FALLBACK_MODEL)

            for model_name in models_to_try:
                try:
                    res = client.models.embed_content(
                        model=model_name,
                        contents=texts,
                        config=types.EmbedContentConfig(
                            task_type=task_type,
                            output_dimensionality=VECTOR_DIMENSION,
                        ),
                    )
                    embs = getattr(res, "embeddings", None) or []
                    if len(embs) == len(texts):
                        self._semantic_model = model_name
                        out: List[List[float]] = []
                        for item in embs:
                            vals = list(getattr(item, "values", None) or [])
                            if len(vals) != VECTOR_DIMENSION:
                                return None
                            out.append(_l2_normalize(vals))
                        return out
                except Exception as exc:
                    msg = str(exc).lower()
                    if ("404" in msg or "not found" in msg) and model_name != SEMANTIC_FALLBACK_MODEL:
                        continue
                    return None
        except Exception:
            return None
        return None

    def embed_semantic_query(self, query: str, api_key: Optional[str] = None) -> Optional[List[float]]:
        res = self.embed_semantic_batch([query], task_type="RETRIEVAL_QUERY", api_key=api_key)
        return res[0] if res else None

    def search_semantic(
        self,
        query_vector: List[float],
        top_k: int = 30,
        filter_fn: Optional[Callable[[Dict[str, Any]], bool]] = None,
    ) -> List[Dict[str, Any]]:
        if not self._records or not self._semantic_vectors or len(query_vector) != VECTOR_DIMENSION:
            return []
        scored: List[Tuple[int, float]] = []
        for idx, rec in enumerate(self._records):
            cid = str(rec.get("chunk_id") or "")
            s_vec = self._semantic_vectors.get(cid)
            if not s_vec:
                continue
            if filter_fn and not filter_fn(rec):
                continue
            dot = sum(q * d for q, d in zip(query_vector, s_vec))
            scored.append((idx, dot))
        scored.sort(key=lambda x: x[1], reverse=True)
        out: List[Dict[str, Any]] = []
        for idx, score in scored[:top_k]:
            r = self._records[idx]
            out.append({
                "chunk_id": r.get("chunk_id"),
                "motorcycle_id": r.get("motorcycle_id"),
                "brand": r.get("brand"),
                "model": r.get("model"),
                "body_type": r.get("body_type"),
                "score": round(score, 5),
                "snippet": r.get("text", ""),
            })
        return out

    def build(
        self,
        chunks: List[Dict[str, Any]],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
        find_features_dict: Optional[Callable[[Optional[str], Optional[str]], Dict[str, Any]]] = None,
    ) -> None:
        self._records = list(chunks)
        self._vectors = []
        self._id_to_pos = {}
        for idx, rec in enumerate(self._records):
            cid = str(rec.get("chunk_id") or "")
            if cid:
                self._id_to_pos[cid] = idx
            self._vectors.append(self._embed_chunk_record(rec, find_specs_dict, find_features_dict))

    def upsert_records(
        self,
        records: List[Dict[str, Any]],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
        find_features_dict: Optional[Callable[[Optional[str], Optional[str]], Dict[str, Any]]] = None,
    ) -> None:
        for rec in records:
            vec = self._embed_chunk_record(rec, find_specs_dict, find_features_dict)
            cid = str(rec.get("chunk_id") or "")
            if cid and cid in self._id_to_pos:
                pos = self._id_to_pos[cid]
                self._records[pos] = rec
                self._vectors[pos] = vec
            else:
                pos = len(self._records)
                self._records.append(rec)
                self._vectors.append(vec)
                if cid:
                    self._id_to_pos[cid] = pos

    def search_similar(
        self,
        query: str,
        top_k: int = 24,
        query_specs: Optional[Dict[str, Any]] = None,
        filter_fn: Optional[Callable[[Dict[str, Any]], bool]] = None,
    ) -> List[Dict[str, Any]]:
        if not self._records:
            return []
        q_vec = self.embed_text(query, query_specs)
        scored: List[Tuple[int, float]] = []
        for idx, rec in enumerate(self._records):
            if filter_fn and not filter_fn(rec):
                continue
            d_vec = self._vectors[idx]
            dot = sum(q * d for q, d in zip(q_vec, d_vec))
            scored.append((idx, dot))
        scored.sort(key=lambda x: x[1], reverse=True)
        out: List[Dict[str, Any]] = []
        for idx, score in scored[:top_k]:
            r = self._records[idx]
            out.append({
                "chunk_id": r.get("chunk_id"),
                "motorcycle_id": r.get("motorcycle_id"),
                "brand": r.get("brand"),
                "model": r.get("model"),
                "body_type": r.get("body_type"),
                "score": round(score, 5),
                "snippet": r.get("text", ""),
            })
        return out

    def compare_texts(self, query: str, texts: List[str]) -> List[Dict[str, Any]]:
        q_vec = self.embed_text(query)
        return [
            {"text": t, "similarity": self.cosine_similarity(q_vec, self.embed_text(t))}
            for t in texts
        ]

    def get_stats(self) -> Dict[str, Any]:
        total = len(self._records)
        sem_count = len(self._semantic_vectors)
        sem_pct = round((sem_count / total) * 100.0, 1) if total > 0 else 0.0
        return {
            "ready": total > 0,
            "dimension": VECTOR_DIMENSION,
            "indexed_chunks": total,
            "mode": (
                f"{self._semantic_model}+independent-1024d"
                if sem_count > 0
                else "independent-local-dense-1024d"
            ),
            "independent_of_agents": True,
            "semantic_embeddings_count": sem_count,
            "semantic_coverage_pct": sem_pct,
            "semantic_model": self._semantic_model,
            "semantic_ready": sem_count > 0,
        }


independent_vector_engine = IndependentVectorEngine()
