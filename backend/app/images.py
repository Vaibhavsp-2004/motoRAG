"""Model-specific Motorcycle Image Resolver & Persistent Cache for FastAPI."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

import httpx

from .config import settings

CACHE_PATH = Path(settings.data_dir) / "image_cache.json"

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


def get_youtube_thumbnail_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    for pat in (r"/embed/([a-zA-Z0-9_-]{6,})", r"youtu\.be/([a-zA-Z0-9_-]{6,})", r"[?&]v=([a-zA-Z0-9_-]{6,})"):
        m = re.search(pat, url)
        if m:
            return f"https://i.ytimg.com/vi/{m.group(1)}/hqdefault.jpg"
    return None


def _cache_key(brand: str, model: str) -> str:
    return f"{brand.strip().lower()}|{model.strip().lower()}"


class MotorcycleImageResolver:
    def __init__(self) -> None:
        self._cache: Dict[str, Dict[str, str]] = {}
        self._load_disk()

    def _load_disk(self) -> None:
        if CACHE_PATH.exists():
            try:
                data = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self._cache = data
            except Exception:
                self._cache = {}

    def _save_disk(self) -> None:
        try:
            CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            CACHE_PATH.write_text(json.dumps(self._cache, indent=2), encoding="utf-8")
        except Exception:
            pass

    def get_cached(
        self,
        brand: Optional[str],
        model: Optional[str],
        youtube_url: Optional[str] = None,
    ) -> Optional[str]:
        if brand and model:
            entry = self._cache.get(_cache_key(brand, model))
            if entry and entry.get("image_url"):
                return entry["image_url"]
        return get_youtube_thumbnail_url(youtube_url)

    async def resolve(
        self,
        brand: str,
        model: str,
        youtube_url: Optional[str] = None,
    ) -> Optional[Dict[str, str]]:
        key = _cache_key(brand, model)
        if key in self._cache and self._cache[key].get("image_url"):
            return self._cache[key]

        b_low = brand.strip().lower()
        brand_slug = BRAND_BIKEWALE_SLUG.get(b_low, f"{re.sub(r'[^a-z0-9]+', '', b_low)}-bikes")
        m_slug = re.sub(r"\byzf[-\s]?", "", model.lower())
        m_slug = re.sub(r"[^a-z0-9]+", "-", m_slug).strip("-")

        now_iso = datetime.now(timezone.utc).isoformat()
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0 Safari/537.36"
        }

        async with httpx.AsyncClient(timeout=5.0, headers=headers) as client:
            if m_slug:
                try:
                    resp = await client.get(f"https://www.bikewale.com/{brand_slug}/{m_slug}/")
                    if resp.status_code == 200:
                        m = re.search(
                            r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
                            resp.text,
                            re.I,
                        )
                        if m and "aeplcdn.com" in m.group(1):
                            url = re.sub(r"/\d+x\d+/", "/664x374/", m.group(1).replace("&amp;", "&").strip())
                            entry = {"image_url": url, "source": "bikewale", "updated_at": now_iso}
                            self._cache[key] = entry
                            self._save_disk()
                            return entry
                except Exception:
                    pass

        yt_thumb = get_youtube_thumbnail_url(youtube_url)
        if yt_thumb:
            entry = {"image_url": yt_thumb, "source": "youtube_frame", "updated_at": now_iso}
            self._cache[key] = entry
            self._save_disk()
            return entry

        return None


motorcycle_image_resolver = MotorcycleImageResolver()
