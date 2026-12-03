"""Model-specific Motorcycle Image Resolver, Proxy Streamer & SQLite Cache for FastAPI."""

from __future__ import annotations

import asyncio
import re
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

import httpx

from .db import sqlite_repo

BRAND_BIKEWALE_SLUG = {
    "aprilia": "aprilia-bikes",
    "ather": "ather-bikes",
    "bajaj": "bajaj-bikes",
    "benelli": "benelli-bikes",
    "bmw": "bmw-bikes",
    "bmw motorrad": "bmw-bikes",
    "brixton": "brixton-bikes",
    "brixton motorcycles": "brixton-bikes",
    "bsa": "bsa-bikes",
    "cfmoto": "cfmoto-bikes",
    "ducati": "ducati-bikes",
    "harley-davidson": "harleydavidson-bikes",
    "harley davidson": "harleydavidson-bikes",
    "hero": "hero-bikes",
    "hero motocorp": "hero-bikes",
    "honda": "honda-bikes",
    "husqvarna": "husqvarna-bikes",
    "indian": "indian-bikes",
    "jawa": "jawa-bikes",
    "kawasaki": "kawasaki-bikes",
    "keeway": "keeway-bikes",
    "ktm": "ktm-bikes",
    "moto morini": "motomorini-bikes",
    "ola": "ola-bikes",
    "qj motor": "qjmotor-bikes",
    "revolt": "revolt-bikes",
    "royal enfield": "royalenfield-bikes",
    "suzuki": "suzuki-bikes",
    "triumph": "triumph-bikes",
    "tvs": "tvs-bikes",
    "ultraviolette": "ultraviolette-bikes",
    "vespa": "vespa-bikes",
    "yamaha": "yamaha-bikes",
    "yezdi": "yezdi-bikes",
    "zontes": "zontes-bikes",
}

VARIANT_MODIFIERS = (
    "goan",
    "super",
    "scrambler",
    "hunter",
    "adventure",
    "enduro",
    "rally",
    "pro",
    "gt",
    "street",
    "speed",
    "x",
    "r",
)

BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/json,image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8",
}


def get_youtube_thumbnail_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    for pat in (
        r"/embed/([a-zA-Z0-9_-]{6,})",
        r"youtu\.be/([a-zA-Z0-9_-]{6,})",
        r"[?&]v=([a-zA-Z0-9_-]{6,})",
    ):
        m = re.search(pat, url)
        if m:
            return f"https://i.ytimg.com/vi/{m.group(1)}/hqdefault.jpg"
    return None


def _cache_key(brand: str, model: str) -> str:
    return f"{brand.strip().lower()}|{model.strip().lower()}"


def _normalize_model_slug(model: str) -> str:
    s = re.sub(r"\byzf[-\s]?", "", model.lower())
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


def _upgrade_bw_res(raw_url: str) -> str:
    clean = raw_url.replace("&amp;", "&").strip()
    return re.sub(r"/\d+x\d+/", "/664x374/", clean)


def _score_image_match(img_url: str, model: str, model_tokens: List[str]) -> int:
    lower = img_url.lower()
    filename = lower.split("/")[-1] or lower
    slug = _normalize_model_slug(model)

    hits = sum(1 for tok in model_tokens if tok in filename)
    if hits == 0:
        return 0

    score = hits * 10
    if slug and filename.startswith(f"{slug}-"):
        score += 25
    elif slug and f"{slug}-right-side-view" in filename:
        score += 20
    if "right-side-view" in filename:
        score += 6
    if hits == len(model_tokens):
        score += 14

    for mod in VARIANT_MODIFIERS:
        if len(mod) <= 1:
            continue
        mod_in_file = bool(re.search(rf"(^|[-_]){re.escape(mod)}([-_]|\.|$)", filename))
        if mod_in_file and mod not in model_tokens:
            score -= 18

    return score


class MotorcycleImageResolver:
    def __init__(self) -> None:
        self._cache: Dict[str, Dict[str, str]] = {}
        self._brand_catalog_images: Dict[str, List[str]] = {}
        self._inflight: Dict[str, asyncio.Task[Optional[Dict[str, str]]]] = {}
        self._bytes_cache: OrderedDict[str, Tuple[bytes, str]] = OrderedDict()
        self._max_bytes_entries = 160

    def reload_from_db(self) -> None:
        try:
            self._cache = sqlite_repo.load_image_cache()
        except Exception:
            self._cache = {}

    def get_cached(
        self,
        brand: Optional[str],
        model: Optional[str],
        youtube_url: Optional[str] = None,
    ) -> Optional[str]:
        if not self._cache:
            self.reload_from_db()
        if brand and model:
            entry = self._cache.get(_cache_key(brand, model))
            if entry and entry.get("image_url"):
                return entry["image_url"]
        return get_youtube_thumbnail_url(youtube_url)

    async def _fetch_text(self, client: httpx.AsyncClient, url: str) -> Optional[str]:
        try:
            resp = await client.get(url, follow_redirects=True)
            if resp.status_code == 200:
                return resp.text
        except Exception:
            return None
        return None

    async def _get_brand_catalog_images(self, client: httpx.AsyncClient, brand_slug: str) -> List[str]:
        if brand_slug in self._brand_catalog_images:
            return self._brand_catalog_images[brand_slug]
        html = await self._fetch_text(client, f"https://www.bikewale.com/{brand_slug}/")
        if not html:
            self._brand_catalog_images[brand_slug] = []
            return []
        matches = re.findall(
            r"https://imgd\.aeplcdn\.com/[^\"'\s>]+/cw/ec/[^\"'\s>]+\.(?:png|jpg|jpeg|webp)[^\"'\s>]*",
            html,
            re.I,
        )
        seen = set()
        unique: List[str] = []
        for raw in matches:
            upgraded = _upgrade_bw_res(raw)
            if upgraded not in seen:
                seen.add(upgraded)
                unique.append(upgraded)
        self._brand_catalog_images[brand_slug] = unique
        return unique

    async def _try_bikewale(self, client: httpx.AsyncClient, brand: str, model: str) -> Optional[str]:
        b_low = brand.strip().lower()
        brand_slug = BRAND_BIKEWALE_SLUG.get(b_low, f"{re.sub(r'[^a-z0-9]+', '', b_low)}-bikes")
        norm_slug = _normalize_model_slug(model)
        raw_slug = re.sub(r"[^a-z0-9]+", "-", model.lower()).strip("-")
        trimmed_slug = re.sub(r"-(std|standard|bs6|obd2b?)$", "", norm_slug, flags=re.I)

        slug_candidates: List[str] = []
        for cand in (norm_slug, raw_slug, trimmed_slug):
            if cand and cand not in slug_candidates:
                slug_candidates.append(cand)

        for m_slug in slug_candidates[:2]:
            html = await self._fetch_text(client, f"https://www.bikewale.com/{brand_slug}/{m_slug}/")
            if html:
                og_m = re.search(
                    r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
                    html,
                    re.I,
                )
                if og_m and "aeplcdn.com" in og_m.group(1):
                    return _upgrade_bw_res(og_m.group(1))

        model_tokens = [t for t in norm_slug.split("-") if len(t) >= 2 or t.isdigit()]
        if model_tokens:
            pool = await self._get_brand_catalog_images(client, brand_slug)
            best_url: Optional[str] = None
            best_score = 0
            for img in pool:
                s = _score_image_match(img, model, model_tokens)
                if s > best_score:
                    best_score = s
                    best_url = img
            if best_url and best_score >= 12:
                return best_url

        return None

    async def _try_wikipedia(self, client: httpx.AsyncClient, brand: str, model: str) -> Optional[str]:
        from urllib.parse import quote_plus

        q = quote_plus(f"{brand} {model} motorcycle")
        url = (
            f"https://en.wikipedia.org/w/api.php?action=query&generator=search"
            f"&gsrsearch={q}&gsrlimit=3&prop=pageimages&pithumbsize=900&format=json"
        )
        txt = await self._fetch_text(client, url)
        if not txt:
            return None
        try:
            import json

            data = json.loads(txt)
            pages = list((data.get("query", {}).get("pages") or {}).values())
            model_tokens = [
                t for t in re.split(r"[^a-z0-9]+", model.lower()) if len(t) >= 2 or t.isdigit()
            ]
            for p in pages:
                title = str(p.get("title") or "").lower()
                thumb = (p.get("thumbnail") or {}).get("source")
                if not thumb:
                    continue
                matched = [t for t in model_tokens if t in title]
                ratio = (len(matched) / len(model_tokens)) if model_tokens else 0.0
                if ratio >= 0.7 or (len(model_tokens) >= 2 and len(matched) >= 2):
                    return str(thumb)
        except Exception:
            return None
        return None

    async def _resolve_uncached(
        self,
        brand: str,
        model: str,
        youtube_url: Optional[str] = None,
    ) -> Optional[Dict[str, str]]:
        key = _cache_key(brand, model)
        now_iso = datetime.now(timezone.utc).isoformat()

        async with httpx.AsyncClient(timeout=5.5, headers=BROWSER_HEADERS) as client:
            bw_url = await self._try_bikewale(client, brand, model)
            if bw_url:
                entry = {"image_url": bw_url, "source": "bikewale", "updated_at": now_iso}
                self._cache[key] = entry
                sqlite_repo.upsert_image_cache(brand, model, entry)
                return entry

            wiki_url = await self._try_wikipedia(client, brand, model)
            if wiki_url:
                entry = {"image_url": wiki_url, "source": "wikipedia", "updated_at": now_iso}
                self._cache[key] = entry
                sqlite_repo.upsert_image_cache(brand, model, entry)
                return entry

        yt_thumb = get_youtube_thumbnail_url(youtube_url)
        if yt_thumb:
            entry = {"image_url": yt_thumb, "source": "youtube_frame", "updated_at": now_iso}
            self._cache[key] = entry
            sqlite_repo.upsert_image_cache(brand, model, entry)
            return entry

        return None

    async def resolve(
        self,
        brand: str,
        model: str,
        youtube_url: Optional[str] = None,
    ) -> Optional[Dict[str, str]]:
        if not self._cache:
            self.reload_from_db()
        key = _cache_key(brand, model)
        existing = self._cache.get(key)
        if existing and existing.get("image_url"):
            return existing

        task = self._inflight.get(key)
        if task is None:
            task = asyncio.create_task(self._resolve_uncached(brand, model, youtube_url))
            self._inflight[key] = task
        try:
            return await task
        finally:
            self._inflight.pop(key, None)

    async def fetch_image_bytes(self, image_url: str) -> Optional[Tuple[bytes, str]]:
        cached = self._bytes_cache.get(image_url)
        if cached is not None:
            self._bytes_cache.move_to_end(image_url)
            return cached

        req_headers = dict(BROWSER_HEADERS)
        if "aeplcdn.com" in image_url:
            req_headers["Referer"] = "https://www.bikewale.com/"
        elif "ytimg.com" in image_url:
            req_headers["Referer"] = "https://www.youtube.com/"

        try:
            async with httpx.AsyncClient(timeout=8.0, headers=req_headers, follow_redirects=True) as client:
                resp = await client.get(image_url)
                ctype = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                if resp.status_code == 200 and ctype.startswith("image/") and len(resp.content) > 256:
                    payload = (resp.content, ctype)
                    self._bytes_cache[image_url] = payload
                    self._bytes_cache.move_to_end(image_url)
                    while len(self._bytes_cache) > self._max_bytes_entries:
                        self._bytes_cache.popitem(last=False)
                    return payload
        except Exception:
            return None
        return None


motorcycle_image_resolver = MotorcycleImageResolver()
