"""Relational SQLite Repository Layer (0-cost, local SQL via Python stdlib sqlite3)."""

from __future__ import annotations

from array import array
import csv
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .config import settings
from .schemas import LaunchDiscoveryItem, MotorcycleBrief, MotorcycleSpecs, MotorcycleVariant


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


def _spec_key(brand: str, model: str) -> str:
    return f"{brand.strip().lower()}|{model.strip().lower()}"


def _format_yt_embed(url: Optional[str]) -> Optional[str]:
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


class SQLiteMotoRepository:
    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = db_path or (Path(settings.data_dir) / "motorag.db")
        self._ensure_schema()

    def _connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _ensure_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS motorcycle_specs (
                    spec_key TEXT PRIMARY KEY,
                    brand TEXT NOT NULL,
                    model TEXT NOT NULL,
                    variant TEXT,
                    body_type TEXT,
                    fuel_type TEXT,
                    segment_group TEXT,
                    ex_showroom_price_inr REAL,
                    engine_cc REAL,
                    power_bhp REAL,
                    torque_nm REAL,
                    mileage_kmpl REAL,
                    top_speed_kmph REAL,
                    transmission TEXT,
                    kerb_weight_kg REAL,
                    seat_height_mm REAL,
                    ground_clearance_mm REAL,
                    fuel_tank_l TEXT,
                    wheelbase_mm REAL,
                    braking_front TEXT,
                    braking_rear TEXT,
                    abs_channels TEXT,
                    suspension_front TEXT,
                    suspension_rear TEXT,
                    digital_cluster_yn TEXT,
                    bluetooth_yn TEXT,
                    keyless_start_yn TEXT,
                    usb_charging_yn TEXT,
                    led_lighting_yn TEXT,
                    warranty TEXT,
                    updated_at TEXT DEFAULT (datetime('now'))
                );
                CREATE INDEX IF NOT EXISTS idx_specs_brand ON motorcycle_specs(brand);
                CREATE INDEX IF NOT EXISTS idx_specs_body_type ON motorcycle_specs(body_type);
                CREATE INDEX IF NOT EXISTS idx_specs_price ON motorcycle_specs(ex_showroom_price_inr);
                CREATE INDEX IF NOT EXISTS idx_specs_cc ON motorcycle_specs(engine_cc);

                CREATE TABLE IF NOT EXISTS motorcycles (
                    motorcycle_id TEXT PRIMARY KEY,
                    brand TEXT NOT NULL,
                    model TEXT NOT NULL,
                    variant TEXT,
                    body_type TEXT,
                    ex_showroom_price_inr REAL,
                    engine_cc REAL,
                    power_bhp REAL,
                    mileage_kmpl REAL,
                    youtube_url TEXT,
                    image_url TEXT,
                    spec_key TEXT REFERENCES motorcycle_specs(spec_key) ON DELETE SET NULL,
                    official_source_url TEXT,
                    last_verified_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_motorcycles_brand ON motorcycles(brand);
                CREATE INDEX IF NOT EXISTS idx_motorcycles_body_type ON motorcycles(body_type);
                CREATE INDEX IF NOT EXISTS idx_motorcycles_price ON motorcycles(ex_showroom_price_inr);

                CREATE TABLE IF NOT EXISTS review_chunks (
                    chunk_id TEXT PRIMARY KEY,
                    motorcycle_id TEXT NOT NULL,
                    brand TEXT,
                    model TEXT,
                    variant TEXT,
                    body_type TEXT,
                    segment_group TEXT,
                    youtube_url TEXT,
                    chunk_index INTEGER,
                    word_count INTEGER,
                    text TEXT NOT NULL,
                    embedding_text TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_chunks_motorcycle_id ON review_chunks(motorcycle_id);
                CREATE INDEX IF NOT EXISTS idx_chunks_brand ON review_chunks(brand);

                CREATE TABLE IF NOT EXISTS image_cache (
                    cache_key TEXT PRIMARY KEY,
                    brand TEXT,
                    model TEXT,
                    image_url TEXT NOT NULL,
                    source TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS launch_discoveries (
                    discovery_id TEXT PRIMARY KEY,
                    brand TEXT NOT NULL,
                    model TEXT NOT NULL,
                    variant TEXT,
                    body_type TEXT NOT NULL,
                    ex_showroom_price_inr REAL NOT NULL,
                    engine_cc REAL NOT NULL,
                    power_bhp REAL NOT NULL,
                    abs_channels TEXT NOT NULL,
                    oem_url TEXT NOT NULL,
                    diff_summary TEXT NOT NULL,
                    verification_status TEXT NOT NULL,
                    agent_source TEXT NOT NULL,
                    discovered_at TEXT NOT NULL,
                    review_takeaways_json TEXT
                );

                CREATE TABLE IF NOT EXISTS agent_runs (
                    run_id TEXT PRIMARY KEY,
                    agent_type TEXT NOT NULL,
                    status TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    discovered_count INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS motorcycle_variants (
                    variant_id TEXT PRIMARY KEY,
                    motorcycle_id TEXT,
                    brand TEXT NOT NULL,
                    model TEXT NOT NULL,
                    variant_name TEXT NOT NULL,
                    ex_showroom_price_inr REAL,
                    price_delta_inr REAL,
                    is_base INTEGER NOT NULL DEFAULT 0,
                    is_reviewed_variant INTEGER NOT NULL DEFAULT 0,
                    abs_channels TEXT,
                    braking_front TEXT,
                    braking_rear TEXT,
                    wheel_type TEXT,
                    instrument_cluster TEXT,
                    key_features_json TEXT,
                    diff_from_base_json TEXT,
                    colors_json TEXT,
                    oem_url TEXT,
                    source_type TEXT NOT NULL DEFAULT 'gemini_search',
                    verified_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_variants_moto ON motorcycle_variants(motorcycle_id);
                CREATE INDEX IF NOT EXISTS idx_variants_brand_model ON motorcycle_variants(brand, model);

                CREATE TABLE IF NOT EXISTS chunk_embeddings (
                    chunk_id TEXT PRIMARY KEY,
                    model TEXT NOT NULL,
                    dimension INTEGER NOT NULL,
                    vector_blob BLOB NOT NULL,
                    text_hash TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model ON chunk_embeddings(model);

                CREATE TABLE IF NOT EXISTS motorcycle_features_index (
                    feature_key TEXT PRIMARY KEY,
                    motorcycle_id TEXT,
                    brand TEXT NOT NULL,
                    model TEXT NOT NULL,
                    body_type_norm TEXT,
                    abs_dual INTEGER NOT NULL DEFAULT 0,
                    has_tft INTEGER NOT NULL DEFAULT 0,
                    has_bluetooth INTEGER NOT NULL DEFAULT 0,
                    has_quickshifter INTEGER NOT NULL DEFAULT 0,
                    has_cruise_control INTEGER NOT NULL DEFAULT 0,
                    has_traction_control INTEGER NOT NULL DEFAULT 0,
                    has_usd_forks INTEGER NOT NULL DEFAULT 0,
                    has_slipper_clutch INTEGER NOT NULL DEFAULT 0,
                    has_led INTEGER NOT NULL DEFAULT 0,
                    is_liquid_cooled INTEGER NOT NULL DEFAULT 0,
                    variant_names_json TEXT,
                    feature_tags_json TEXT,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_features_brand_model ON motorcycle_features_index(brand, model);

                CREATE TABLE IF NOT EXISTS app_metadata (
                    key TEXT PRIMARY KEY,
                    value TEXT
                );
                """
            )

    def _count(self, conn: sqlite3.Connection, table: str) -> int:
        row = conn.execute(f"SELECT COUNT(*) AS cnt FROM {table}").fetchone()
        return int(row["cnt"] if row else 0)

    def seed_from_legacy_files_if_empty(self) -> None:
        with self._connect() as conn:
            if self._count(conn, "motorcycle_specs") == 0:
                csv_path = Path(settings.specs_csv_path)
                if csv_path.exists():
                    with csv_path.open("r", encoding="utf-8", errors="ignore") as f:
                        reader = csv.DictReader(f)
                        for row in reader:
                            brand = (row.get("Brand") or row.get("brand") or "").strip()
                            model = (row.get("Model") or row.get("model") or "").strip()
                            if not brand or not model:
                                continue
                            conn.execute(
                                """
                                INSERT OR REPLACE INTO motorcycle_specs (
                                    spec_key, brand, model, variant, body_type, fuel_type, segment_group,
                                    ex_showroom_price_inr, engine_cc, power_bhp, torque_nm, mileage_kmpl,
                                    top_speed_kmph, transmission, kerb_weight_kg, seat_height_mm,
                                    ground_clearance_mm, abs_channels
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    _spec_key(brand, model),
                                    brand,
                                    model,
                                    (row.get("Variant") or row.get("variant") or "").strip() or None,
                                    (row.get("Body Type") or row.get("body_type") or "").strip() or None,
                                    (row.get("fuel_type") or "").strip() or None,
                                    (row.get("Segment") or row.get("segment_group") or "").strip() or None,
                                    _safe_float(row.get("Ex-Showroom Price") or row.get("ex_showroom_price_inr")),
                                    _safe_float(row.get("engine_cc_or_battery_kwh") or row.get("Displacement") or row.get("engine_cc")),
                                    _safe_float(row.get("power_bhp_or_kw") or row.get("Max Power") or row.get("power_bhp")),
                                    _safe_float(row.get("Max Torque") or row.get("torque_nm")),
                                    _safe_float(row.get("mileage_kmpl_or_range_km") or row.get("Mileage") or row.get("mileage_kmpl")),
                                    _safe_float(row.get("Top Speed") or row.get("top_speed_kmph")),
                                    (row.get("Transmission") or row.get("transmission") or "").strip() or None,
                                    _safe_float(row.get("Kerb Weight") or row.get("kerb_weight_kg")),
                                    _safe_float(row.get("Seat Height") or row.get("seat_height_mm")),
                                    _safe_float(row.get("Ground Clearance") or row.get("ground_clearance_mm")),
                                    (row.get("ABS") or row.get("abs_channels") or "").strip() or None,
                                ),
                            )

            if self._count(conn, "image_cache") == 0:
                img_file = Path(settings.data_dir) / "image_cache.json"
                if img_file.exists():
                    try:
                        data = json.loads(img_file.read_text(encoding="utf-8"))
                        if isinstance(data, dict):
                            for k, v in data.items():
                                if not isinstance(v, dict) or not v.get("image_url"):
                                    continue
                                parts = k.split("|", 1)
                                conn.execute(
                                    """
                                    INSERT OR IGNORE INTO image_cache (cache_key, brand, model, image_url, source, updated_at)
                                    VALUES (?, ?, ?, ?, ?, ?)
                                    """,
                                    (
                                        k.lower(),
                                        parts[0] if len(parts) > 0 else None,
                                        parts[1] if len(parts) > 1 else None,
                                        v["image_url"],
                                        v.get("source", "bikewale"),
                                        v.get("updated_at", datetime.now(timezone.utc).isoformat()),
                                    ),
                                )
                    except Exception:
                        pass

            if self._count(conn, "review_chunks") == 0:
                chunks_file = Path(settings.chunks_path)
                if not chunks_file.exists():
                    alt = Path(settings.data_dir) / "processed" / "chunks.jsonl"
                    if alt.exists():
                        chunks_file = alt
                if chunks_file.exists():
                    with chunks_file.open("r", encoding="utf-8", errors="ignore") as f:
                        for line in f:
                            line = line.strip()
                            if not line:
                                continue
                            try:
                                rec = json.loads(line)
                            except json.JSONDecodeError:
                                continue
                            cid = rec.get("chunk_id")
                            txt = rec.get("text")
                            if not cid or not txt:
                                continue
                            conn.execute(
                                """
                                INSERT OR IGNORE INTO review_chunks (
                                    chunk_id, motorcycle_id, brand, model, variant, body_type,
                                    segment_group, youtube_url, chunk_index, word_count, text, embedding_text
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    cid,
                                    rec.get("motorcycle_id") or "",
                                    rec.get("brand"),
                                    rec.get("model"),
                                    rec.get("variant"),
                                    rec.get("body_type"),
                                    rec.get("segment_group"),
                                    rec.get("youtube_url"),
                                    rec.get("chunk_index"),
                                    rec.get("word_count"),
                                    txt,
                                    rec.get("embedding_text"),
                                ),
                            )

            if self._count(conn, "motorcycles") == 0 and self._count(conn, "review_chunks") > 0:
                spec_rows = conn.execute("SELECT * FROM motorcycle_specs").fetchall()
                spec_lookup = {r["spec_key"]: r for r in spec_rows}
                img_rows = conn.execute("SELECT cache_key, image_url FROM image_cache").fetchall()
                img_lookup = {r["cache_key"]: r["image_url"] for r in img_rows}
                distinct = conn.execute(
                    """
                    SELECT motorcycle_id, brand, model, variant, body_type, youtube_url
                    FROM review_chunks
                    WHERE motorcycle_id IS NOT NULL AND motorcycle_id != ''
                    GROUP BY motorcycle_id
                    ORDER BY brand ASC, model ASC
                    """
                ).fetchall()
                for r in distinct:
                    b = r["brand"] or "Unknown"
                    m = r["model"] or "Model"
                    skey = _spec_key(b, m)
                    sp = spec_lookup.get(skey)
                    if sp is None:
                        for k, sv in spec_lookup.items():
                            if k.startswith(f"{b.lower()}|") and (
                                m.lower() in sv["model"].lower() or sv["model"].lower() in m.lower()
                            ):
                                skey = k
                                sp = sv
                                break
                    yt_embed = _format_yt_embed(r["youtube_url"])
                    img_url = img_lookup.get(_spec_key(b, m))
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO motorcycles (
                            motorcycle_id, brand, model, variant, body_type,
                            ex_showroom_price_inr, engine_cc, power_bhp, mileage_kmpl,
                            youtube_url, image_url, spec_key
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            r["motorcycle_id"],
                            b,
                            m,
                            r["variant"] or (sp["variant"] if sp else None),
                            (sp["body_type"] if sp else None) or r["body_type"],
                            sp["ex_showroom_price_inr"] if sp else None,
                            sp["engine_cc"] if sp else None,
                            sp["power_bhp"] if sp else None,
                            sp["mileage_kmpl"] if sp else None,
                            yt_embed,
                            img_url,
                            skey if sp else None,
                        ),
                    )

    def load_all_specs(self) -> Dict[str, MotorcycleSpecs]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM motorcycle_specs").fetchall()
        specs_map: Dict[str, MotorcycleSpecs] = {}
        for r in rows:
            brand = str(r["brand"])
            model = str(r["model"])
            specs_map[f"{brand.lower()}::{model.lower()}"] = MotorcycleSpecs(
                brand=brand,
                model=model,
                variant=r["variant"],
                body_type=r["body_type"],
                segment_group=r["segment_group"],
                ex_showroom_price_inr=r["ex_showroom_price_inr"],
                engine_cc=r["engine_cc"],
                power_bhp=r["power_bhp"],
                torque_nm=r["torque_nm"],
                mileage_kmpl=r["mileage_kmpl"],
                top_speed_kmph=r["top_speed_kmph"],
                transmission=r["transmission"],
                kerb_weight_kg=r["kerb_weight_kg"],
                seat_height_mm=r["seat_height_mm"],
                ground_clearance_mm=r["ground_clearance_mm"],
                abs_channels=r["abs_channels"],
            )
        return specs_map

    def load_all_chunks(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM review_chunks ORDER BY rowid ASC").fetchall()
        return [dict(r) for r in rows]

    def upsert_spec(self, specs: MotorcycleSpecs) -> str:
        key = _spec_key(specs.brand, specs.model)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO motorcycle_specs (
                    spec_key, brand, model, variant, body_type, segment_group,
                    ex_showroom_price_inr, engine_cc, power_bhp, torque_nm, mileage_kmpl,
                    top_speed_kmph, transmission, kerb_weight_kg, seat_height_mm,
                    ground_clearance_mm, abs_channels
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    key,
                    specs.brand,
                    specs.model,
                    specs.variant,
                    specs.body_type,
                    specs.segment_group,
                    specs.ex_showroom_price_inr,
                    specs.engine_cc,
                    specs.power_bhp,
                    specs.torque_nm,
                    specs.mileage_kmpl,
                    specs.top_speed_kmph,
                    specs.transmission,
                    specs.kerb_weight_kg,
                    specs.seat_height_mm,
                    specs.ground_clearance_mm,
                    specs.abs_channels,
                ),
            )
        return key

    def upsert_chunk(self, rec: Dict[str, Any]) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO review_chunks (
                    chunk_id, motorcycle_id, brand, model, variant, body_type,
                    youtube_url, text
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rec.get("chunk_id"),
                    rec.get("motorcycle_id") or "",
                    rec.get("brand"),
                    rec.get("model"),
                    rec.get("variant"),
                    rec.get("body_type"),
                    rec.get("youtube_url"),
                    rec.get("text") or "",
                ),
            )

    def upsert_motorcycle(self, moto: MotorcycleBrief, spec_key: Optional[str] = None) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO motorcycles (
                    motorcycle_id, brand, model, variant, body_type,
                    ex_showroom_price_inr, engine_cc, power_bhp, mileage_kmpl,
                    youtube_url, image_url, spec_key, official_source_url, last_verified_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    moto.motorcycle_id,
                    moto.brand or "Unknown",
                    moto.model or "Model",
                    moto.variant,
                    moto.body_type,
                    moto.ex_showroom_price_inr,
                    moto.engine_cc,
                    moto.power_bhp,
                    moto.mileage_kmpl,
                    moto.youtube_url,
                    moto.image_url,
                    spec_key,
                    moto.official_source_url,
                    moto.last_verified_at,
                ),
            )

    def query_motorcycles(
        self,
        category: Optional[str] = None,
        brand: Optional[str] = None,
        max_price: Optional[float] = None,
        search: Optional[str] = None,
        specs_lookup=None,
    ) -> List[MotorcycleBrief]:
        clauses: List[str] = []
        params: List[Any] = []
        if category and category != "All":
            clauses.append("LOWER(COALESCE(body_type, '')) LIKE ?")
            params.append(f"%{category.lower()}%")
        if brand and brand != "All":
            clauses.append("LOWER(brand) = ?")
            params.append(brand.lower())
        if max_price is not None:
            clauses.append("(ex_showroom_price_inr IS NULL OR ex_showroom_price_inr <= ?)")
            params.append(max_price)
        if search and search.strip():
            q = f"%{search.strip().lower()}%"
            clauses.append("(LOWER(brand) LIKE ? OR LOWER(model) LIKE ? OR LOWER(COALESCE(body_type, '')) LIKE ?)")
            params.extend([q, q, q])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM motorcycles {where_sql} ORDER BY brand ASC, model ASC"
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()

        results: List[MotorcycleBrief] = []
        for r in rows:
            sp = specs_lookup(r["brand"], r["model"]) if specs_lookup else None
            results.append(
                MotorcycleBrief(
                    motorcycle_id=r["motorcycle_id"],
                    brand=r["brand"],
                    model=r["model"],
                    variant=r["variant"],
                    body_type=r["body_type"],
                    ex_showroom_price_inr=r["ex_showroom_price_inr"],
                    engine_cc=r["engine_cc"],
                    power_bhp=r["power_bhp"],
                    mileage_kmpl=r["mileage_kmpl"],
                    youtube_url=r["youtube_url"],
                    image_url=r["image_url"],
                    official_source_url=r["official_source_url"],
                    last_verified_at=r["last_verified_at"],
                    specs=sp,
                )
            )
        return results

    def load_image_cache(self) -> Dict[str, Dict[str, str]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT cache_key, image_url, source, updated_at FROM image_cache").fetchall()
        return {
            r["cache_key"]: {
                "image_url": r["image_url"],
                "source": r["source"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        }

    def upsert_image_cache(self, brand: str, model: str, entry: Dict[str, str]) -> None:
        key = _spec_key(brand, model)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO image_cache (cache_key, brand, model, image_url, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    key,
                    brand.strip(),
                    model.strip(),
                    entry["image_url"],
                    entry.get("source", "bikewale"),
                    entry.get("updated_at", datetime.now(timezone.utc).isoformat()),
                ),
            )
            conn.execute(
                "UPDATE motorcycles SET image_url = ? WHERE LOWER(brand) = ? AND LOWER(model) = ?",
                (entry["image_url"], brand.strip().lower(), model.strip().lower()),
            )

    def load_discoveries(self) -> List[LaunchDiscoveryItem]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM launch_discoveries ORDER BY discovered_at DESC").fetchall()
        return [
            LaunchDiscoveryItem(
                discovery_id=r["discovery_id"],
                brand=r["brand"],
                model=r["model"],
                variant=r["variant"],
                body_type=r["body_type"],
                ex_showroom_price_inr=r["ex_showroom_price_inr"],
                engine_cc=r["engine_cc"],
                power_bhp=r["power_bhp"],
                abs_channels=r["abs_channels"],
                oem_url=r["oem_url"],
                diff_summary=r["diff_summary"],
                verification_status=r["verification_status"],
                agent_source=r["agent_source"],
                discovered_at=r["discovered_at"],
            )
            for r in rows
        ]

    def save_discovery(self, item: LaunchDiscoveryItem) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO launch_discoveries (
                    discovery_id, brand, model, variant, body_type,
                    ex_showroom_price_inr, engine_cc, power_bhp, abs_channels,
                    oem_url, diff_summary, verification_status, agent_source,
                    discovered_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item.discovery_id,
                    item.brand,
                    item.model,
                    item.variant,
                    item.body_type,
                    item.ex_showroom_price_inr,
                    item.engine_cc,
                    item.power_bhp,
                    item.abs_channels,
                    item.oem_url,
                    item.diff_summary,
                    item.verification_status,
                    item.agent_source,
                    item.discovered_at,
                ),
            )

    def get_motorcycle_by_id(self, motorcycle_id: str, specs_lookup=None) -> Optional[MotorcycleBrief]:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT * FROM motorcycles WHERE motorcycle_id = ?",
                (motorcycle_id,),
            ).fetchone()
        if not r:
            return None
        sp = specs_lookup(r["brand"], r["model"]) if specs_lookup else None
        return MotorcycleBrief(
            motorcycle_id=r["motorcycle_id"],
            brand=r["brand"],
            model=r["model"],
            variant=r["variant"],
            body_type=r["body_type"],
            ex_showroom_price_inr=r["ex_showroom_price_inr"],
            engine_cc=r["engine_cc"],
            power_bhp=r["power_bhp"],
            mileage_kmpl=r["mileage_kmpl"],
            youtube_url=r["youtube_url"],
            image_url=r["image_url"],
            official_source_url=r["official_source_url"],
            last_verified_at=r["last_verified_at"],
            specs=sp,
        )

    def get_chunks_by_motorcycle_id(self, motorcycle_id: str, limit: int = 10) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM review_chunks WHERE motorcycle_id = ? ORDER BY rowid ASC LIMIT ?",
                (motorcycle_id, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    def save_agent_run(
        self,
        run_id: str,
        agent_type: str,
        status: str,
        summary: str,
        discovered_count: int = 0,
        created_at: Optional[str] = None,
    ) -> None:
        ts = created_at or datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO agent_runs (run_id, agent_type, status, summary, discovered_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (run_id, agent_type, status, summary, discovered_count, ts),
            )

    def load_agent_runs(self, limit: int = 15) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_variants(
        self,
        motorcycle_id: Optional[str] = None,
        brand: Optional[str] = None,
        model: Optional[str] = None,
    ) -> List[MotorcycleVariant]:
        with self._connect() as conn:
            rows = []
            if motorcycle_id:
                rows = conn.execute(
                    "SELECT * FROM motorcycle_variants WHERE motorcycle_id = ? ORDER BY COALESCE(ex_showroom_price_inr, 99999999) ASC, variant_name ASC",
                    (motorcycle_id,),
                ).fetchall()
            if not rows and brand and model:
                rows = conn.execute(
                    "SELECT * FROM motorcycle_variants WHERE LOWER(brand) = ? AND LOWER(model) = ? ORDER BY COALESCE(ex_showroom_price_inr, 99999999) ASC, variant_name ASC",
                    (brand.strip().lower(), model.strip().lower()),
                ).fetchall()

        out: List[MotorcycleVariant] = []
        for r in rows:
            try:
                key_feats = json.loads(r["key_features_json"] or "[]")
            except Exception:
                key_feats = []
            try:
                diffs = json.loads(r["diff_from_base_json"] or "[]")
            except Exception:
                diffs = []
            try:
                colors = json.loads(r["colors_json"] or "[]")
            except Exception:
                colors = []

            out.append(
                MotorcycleVariant(
                    variant_id=r["variant_id"],
                    motorcycle_id=r["motorcycle_id"],
                    brand=r["brand"],
                    model=r["model"],
                    variant_name=r["variant_name"],
                    ex_showroom_price_inr=r["ex_showroom_price_inr"],
                    price_delta_inr=r["price_delta_inr"],
                    is_base=bool(r["is_base"]),
                    is_reviewed_variant=bool(r["is_reviewed_variant"]),
                    abs_channels=r["abs_channels"],
                    braking_front=r["braking_front"],
                    braking_rear=r["braking_rear"],
                    wheel_type=r["wheel_type"],
                    instrument_cluster=r["instrument_cluster"],
                    key_features=key_feats if isinstance(key_feats, list) else [],
                    diff_from_base=diffs if isinstance(diffs, list) else [],
                    colors=colors if isinstance(colors, list) else [],
                    oem_url=r["oem_url"],
                    source_type=r["source_type"] or "gemini_search",
                    verified_at=r["verified_at"],
                )
            )
        return out

    def save_variants(
        self,
        motorcycle_id: Optional[str],
        brand: str,
        model: str,
        variants: List[MotorcycleVariant],
    ) -> None:
        with self._connect() as conn:
            if motorcycle_id:
                conn.execute("DELETE FROM motorcycle_variants WHERE motorcycle_id = ?", (motorcycle_id,))
            conn.execute(
                "DELETE FROM motorcycle_variants WHERE LOWER(brand) = ? AND LOWER(model) = ?",
                (brand.strip().lower(), model.strip().lower()),
            )
            for v in variants:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO motorcycle_variants (
                        variant_id, motorcycle_id, brand, model, variant_name,
                        ex_showroom_price_inr, price_delta_inr, is_base, is_reviewed_variant,
                        abs_channels, braking_front, braking_rear, wheel_type,
                        instrument_cluster, key_features_json, diff_from_base_json,
                        colors_json, oem_url, source_type, verified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        v.variant_id,
                        v.motorcycle_id or motorcycle_id,
                        brand.strip(),
                        model.strip(),
                        v.variant_name,
                        v.ex_showroom_price_inr,
                        v.price_delta_inr,
                        1 if v.is_base else 0,
                        1 if v.is_reviewed_variant else 0,
                        v.abs_channels,
                        v.braking_front,
                        v.braking_rear,
                        v.wheel_type,
                        v.instrument_cluster,
                        json.dumps(v.key_features),
                        json.dumps(v.diff_from_base),
                        json.dumps(v.colors),
                        v.oem_url,
                        v.source_type,
                        v.verified_at,
                    ),
                )

    def get_motorcycles_missing_variants(self, limit: int = 8) -> List[MotorcycleBrief]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.* FROM motorcycles m
                LEFT JOIN (
                    SELECT LOWER(brand) AS vb, LOWER(model) AS vm, COUNT(*) AS cnt
                    FROM motorcycle_variants
                    GROUP BY LOWER(brand), LOWER(model)
                ) v ON LOWER(m.brand) = v.vb AND LOWER(m.model) = v.vm
                WHERE COALESCE(v.cnt, 0) = 0
                ORDER BY m.brand ASC, m.model ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            MotorcycleBrief(
                motorcycle_id=r["motorcycle_id"],
                brand=r["brand"],
                model=r["model"],
                variant=r["variant"],
                body_type=r["body_type"],
                ex_showroom_price_inr=r["ex_showroom_price_inr"],
                engine_cc=r["engine_cc"],
                power_bhp=r["power_bhp"],
                mileage_kmpl=r["mileage_kmpl"],
                youtube_url=r["youtube_url"],
                image_url=r["image_url"],
            )
            for r in rows
        ]

    def load_all_variants_grouped(self) -> Dict[str, List[MotorcycleVariant]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM motorcycle_variants ORDER BY COALESCE(ex_showroom_price_inr, 99999999) ASC, variant_name ASC"
            ).fetchall()
        grouped: Dict[str, List[MotorcycleVariant]] = {}
        for r in rows:
            try:
                key_feats = json.loads(r["key_features_json"] or "[]")
            except Exception:
                key_feats = []
            try:
                diffs = json.loads(r["diff_from_base_json"] or "[]")
            except Exception:
                diffs = []
            try:
                colors = json.loads(r["colors_json"] or "[]")
            except Exception:
                colors = []

            v = MotorcycleVariant(
                variant_id=r["variant_id"],
                motorcycle_id=r["motorcycle_id"],
                brand=r["brand"],
                model=r["model"],
                variant_name=r["variant_name"],
                ex_showroom_price_inr=r["ex_showroom_price_inr"],
                price_delta_inr=r["price_delta_inr"],
                is_base=bool(r["is_base"]),
                is_reviewed_variant=bool(r["is_reviewed_variant"]),
                abs_channels=r["abs_channels"],
                braking_front=r["braking_front"],
                braking_rear=r["braking_rear"],
                wheel_type=r["wheel_type"],
                instrument_cluster=r["instrument_cluster"],
                key_features=key_feats if isinstance(key_feats, list) else [],
                diff_from_base=diffs if isinstance(diffs, list) else [],
                colors=colors if isinstance(colors, list) else [],
                oem_url=r["oem_url"],
                source_type=r["source_type"] or "gemini_search",
                verified_at=r["verified_at"],
            )
            key = f"{v.brand.lower()}::{v.model.lower()}"
            grouped.setdefault(key, []).append(v)
        return grouped

    def load_chunk_embeddings(self) -> Dict[str, Tuple[str, List[float]]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT chunk_id, text_hash, vector_blob FROM chunk_embeddings"
            ).fetchall()
        out: Dict[str, Tuple[str, List[float]]] = {}
        for r in rows:
            blob = r["vector_blob"]
            if not blob:
                continue
            arr = array("f")
            arr.frombytes(blob)
            out[str(r["chunk_id"])] = (str(r["text_hash"]), list(arr))
        return out

    def save_chunk_embeddings_batch(
        self,
        items: List[Tuple[str, str, int, List[float], str, str]],
    ) -> None:
        if not items:
            return
        with self._connect() as conn:
            payload = []
            for cid, model_name, dim, vec, text_hash, updated_at in items:
                arr = array("f", vec)
                payload.append((cid, model_name, dim, arr.tobytes(), text_hash, updated_at))
            conn.executemany(
                """
                INSERT OR REPLACE INTO chunk_embeddings (
                    chunk_id, model, dimension, vector_blob, text_hash, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                payload,
            )

    def count_chunk_embeddings(self) -> int:
        with self._connect() as conn:
            return self._count(conn, "chunk_embeddings")

    def save_features_index_batch(self, entries: List[Dict[str, Any]]) -> None:
        if not entries:
            return
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            rows = [
                (
                    e["feature_key"],
                    e.get("motorcycle_id"),
                    e["brand"],
                    e["model"],
                    e.get("body_type_norm"),
                    1 if e.get("abs_dual") else 0,
                    1 if e.get("has_tft") else 0,
                    1 if e.get("has_bluetooth") else 0,
                    1 if e.get("has_quickshifter") else 0,
                    1 if e.get("has_cruise_control") else 0,
                    1 if e.get("has_traction_control") else 0,
                    1 if e.get("has_usd_forks") else 0,
                    1 if e.get("has_slipper_clutch") else 0,
                    1 if e.get("has_led") else 0,
                    1 if e.get("is_liquid_cooled") else 0,
                    json.dumps(e.get("variant_names") or []),
                    json.dumps(e.get("feature_tags") or []),
                    e.get("updated_at") or now_iso,
                )
                for e in entries
            ]
            conn.executemany(
                """
                INSERT OR REPLACE INTO motorcycle_features_index (
                    feature_key, motorcycle_id, brand, model, body_type_norm,
                    abs_dual, has_tft, has_bluetooth, has_quickshifter,
                    has_cruise_control, has_traction_control, has_usd_forks,
                    has_slipper_clutch, has_led, is_liquid_cooled,
                    variant_names_json, feature_tags_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )

    def load_features_index(self) -> Dict[str, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM motorcycle_features_index").fetchall()
        out: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            try:
                vnames = json.loads(r["variant_names_json"] or "[]")
            except Exception:
                vnames = []
            try:
                ftags = json.loads(r["feature_tags_json"] or "[]")
            except Exception:
                ftags = []
            out[str(r["feature_key"])] = {
                "feature_key": r["feature_key"],
                "motorcycle_id": r["motorcycle_id"],
                "brand": r["brand"],
                "model": r["model"],
                "body_type_norm": r["body_type_norm"],
                "abs_dual": bool(r["abs_dual"]),
                "has_tft": bool(r["has_tft"]),
                "has_bluetooth": bool(r["has_bluetooth"]),
                "has_quickshifter": bool(r["has_quickshifter"]),
                "has_cruise_control": bool(r["has_cruise_control"]),
                "has_traction_control": bool(r["has_traction_control"]),
                "has_usd_forks": bool(r["has_usd_forks"]),
                "has_slipper_clutch": bool(r["has_slipper_clutch"]),
                "has_led": bool(r["has_led"]),
                "is_liquid_cooled": bool(r["is_liquid_cooled"]),
                "variant_names": vnames if isinstance(vnames, list) else [],
                "feature_tags": ftags if isinstance(ftags, list) else [],
            }
        return out

    def get_metadata(self, key: str) -> Optional[str]:
        with self._connect() as conn:
            row = conn.execute("SELECT value FROM app_metadata WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else None

    def set_metadata(self, key: str, value: str) -> None:
        with self._connect() as conn:
            conn.execute("INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)", (key, value))

    def get_stats(self) -> Dict[str, Any]:
        with self._connect() as conn:
            return {
                "engine": "sqlite",
                "path": "data/motorag.db",
                "specs_count": self._count(conn, "motorcycle_specs"),
                "motorcycles_count": self._count(conn, "motorcycles"),
                "chunks_count": self._count(conn, "review_chunks"),
                "image_cache_count": self._count(conn, "image_cache"),
                "variants_count": self._count(conn, "motorcycle_variants"),
                "semantic_embeddings_count": self._count(conn, "chunk_embeddings"),
                "features_indexed_count": self._count(conn, "motorcycle_features_index"),
            }


sqlite_repo = SQLiteMotoRepository()
