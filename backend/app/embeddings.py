"""Independent 1024-Dimensional Vector Embedding & Cosine Similarity Module.

Works completely independently of LLM agents and external Gemini API rate limits.
Produces deterministic, L2-normalized 1024-dim vectors matching the live Pinecone
index (`moto-rag`, metric: cosine, dimension: 1024).
"""

from __future__ import annotations

import math
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

VECTOR_DIMENSION = 1024
LEXICAL_DIM = 512
SUBWORD_DIM = 384
STRUCT_OFFSET = LEXICAL_DIM + SUBWORD_DIM  # 896
STRUCT_DIM = VECTOR_DIMENSION - STRUCT_OFFSET  # 128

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
}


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
    norm_sq = sum(v * v for v in vec)
    norm = math.sqrt(norm_sq)
    if norm > 1e-12:
        inv = 1.0 / norm
        return [round(v * inv, 6) for v in vec]
    vec[0] = 1.0
    return vec


class IndependentVectorEngine:
    """Standalone 1024-dim vector embedding & cosine similarity engine."""

    def __init__(self) -> None:
        self._records: List[Dict[str, Any]] = []
        self._vectors: List[List[float]] = []
        self._id_to_pos: Dict[str, int] = {}

    def _embed_chunk_record(
        self,
        rec: Dict[str, Any],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
    ) -> List[float]:
        specs = find_specs_dict(rec.get("brand"), rec.get("model"))
        doc_txt = (
            f"{rec.get('brand', '')} {rec.get('model', '')} {rec.get('variant', '')} "
            f"{specs.get('body_type') or rec.get('body_type', '')} {rec.get('text', '')}"
        )
        merged_specs = {
            **specs,
            "brand": rec.get("brand") or specs.get("brand"),
            "model": rec.get("model") or specs.get("model"),
            "body_type": specs.get("body_type") or rec.get("body_type"),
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
        if "dual" in abs_ch:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:dual_abs", 0.8)
        seat = sp.get("seat_height_mm")
        if seat and seat <= 800:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:low_seat", 0.8)
        wt = sp.get("kerb_weight_kg")
        if wt and wt <= 175:
            _add_feature(vec, STRUCT_OFFSET, STRUCT_DIM, "feat:lightweight", 0.8)

        return _l2_normalize(vec)

    def cosine_similarity(self, a: List[float], b: List[float]) -> float:
        dot = sum(x * y for x, y in zip(a, b))
        na = math.sqrt(sum(x * x for x in a))
        nb = math.sqrt(sum(y * y for y in b))
        denom = na * nb
        return round(dot / denom, 5) if denom > 1e-12 else 0.0

    def build(
        self,
        chunks: List[Dict[str, Any]],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
    ) -> None:
        self._records = list(chunks)
        self._vectors = []
        self._id_to_pos = {}
        for idx, rec in enumerate(self._records):
            cid = str(rec.get("chunk_id") or "")
            if cid:
                self._id_to_pos[cid] = idx
            self._vectors.append(self._embed_chunk_record(rec, find_specs_dict))

    def upsert_records(
        self,
        records: List[Dict[str, Any]],
        find_specs_dict: Callable[[Optional[str], Optional[str]], Dict[str, Any]],
    ) -> None:
        for rec in records:
            vec = self._embed_chunk_record(rec, find_specs_dict)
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
        return {
            "ready": len(self._records) > 0,
            "dimension": VECTOR_DIMENSION,
            "indexed_chunks": len(self._records),
            "mode": "independent-local-dense-1024d",
            "independent_of_agents": True,
        }


independent_vector_engine = IndependentVectorEngine()
