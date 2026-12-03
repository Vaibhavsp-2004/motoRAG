import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { DatabaseSync } from 'node:sqlite';

export interface SqlMotorcycleSpecs {
  brand: string;
  model: string;
  variant?: string;
  body_type?: string;
  fuel_type?: string;
  segment_group?: string;
  ex_showroom_price_inr?: number;
  engine_cc?: number;
  power_bhp?: number;
  torque_nm?: number;
  mileage_kmpl?: number;
  top_speed_kmph?: number;
  transmission?: string;
  kerb_weight_kg?: number;
  seat_height_mm?: number;
  ground_clearance_mm?: number;
  fuel_tank_l?: string;
  wheelbase_mm?: number;
  braking_front?: string;
  braking_rear?: string;
  abs_channels?: string;
  suspension_front?: string;
  suspension_rear?: string;
  digital_cluster_yn?: string;
  bluetooth_yn?: string;
  keyless_start_yn?: string;
  usb_charging_yn?: string;
  led_lighting_yn?: string;
  warranty?: string;
}

export interface SqlChunkRecord {
  chunk_id: string;
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  variant?: string;
  body_type?: string;
  segment_group?: string;
  youtube_url?: string;
  chunk_index?: number;
  word_count?: number;
  text: string;
  embedding_text?: string;
}

export interface SqlMotorcycleBrief {
  motorcycle_id: string;
  brand?: string;
  model?: string;
  variant?: string;
  body_type?: string;
  ex_showroom_price_inr?: number;
  engine_cc?: number;
  power_bhp?: number;
  mileage_kmpl?: number;
  youtube_url?: string;
  image_url?: string;
  official_source_url?: string;
  last_verified_at?: string;
  specs?: SqlMotorcycleSpecs;
}

export interface SqlCachedImageEntry {
  image_url: string;
  source: 'bikewale' | 'zigwheels' | 'wikipedia' | 'youtube_frame';
  updated_at: string;
}

export interface SqlLaunchDiscoveryItem {
  discovery_id: string;
  brand: string;
  model: string;
  variant?: string;
  body_type: string;
  ex_showroom_price_inr: number;
  engine_cc: number;
  power_bhp: number;
  abs_channels: string;
  oem_url: string;
  diff_summary: string;
  verification_status: 'pending' | 'applied' | 'rejected';
  agent_source: 'launch_discovery' | 'price_watchdog';
  discovered_at: string;
  review_takeaways?: string[];
}

export interface SqlAgentRunRecord {
  run_id: string;
  agent_type: 'launch_discovery' | 'price_watchdog' | 'review_consensus' | 'benchmark_guard';
  status: 'completed' | 'failed';
  summary: string;
  discovered_count: number;
  created_at: string;
}

export interface SqlPersistedAgentState {
  last_run_at: string | null;
  discoveries: SqlLaunchDiscoveryItem[];
  runs: SqlAgentRunRecord[];
}

const DB_PATH = path.resolve(process.cwd(), 'data', 'motorag.db');

let dbInstance: DatabaseSync | null = null;
let schemaInitialized = false;

function formatYouTubeEmbed(url?: string | null): string | undefined {
  if (!url) return undefined;
  const shortMatch = url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/);
  if (shortMatch) return `https://www.youtube.com/embed/${shortMatch[1]}`;
  const watchMatch = url.match(/[?&]v=([a-zA-Z0-9_-]+)/);
  if (watchMatch) return `https://www.youtube.com/embed/${watchMatch[1]}`;
  if (url.includes('/embed/')) return url;
  return url;
}

function makeSpecKey(brand: string, model: string): string {
  return `${brand.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
}

export function getDatabase(): DatabaseSync {
  if (!dbInstance) {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    dbInstance = new DatabaseSync(DB_PATH, { timeout: 5000 });
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA synchronous = NORMAL;');
    dbInstance.exec('PRAGMA foreign_keys = ON;');
  }
  if (!schemaInitialized) {
    ensureSchema(dbInstance);
    schemaInitialized = true;
  }
  return dbInstance;
}

function ensureSchema(db: DatabaseSync): void {
  db.exec(`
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

    CREATE TABLE IF NOT EXISTS app_metadata (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);
}

function rowToSpecs(row: Record<string, any>): SqlMotorcycleSpecs {
  return {
    brand: String(row.brand),
    model: String(row.model),
    variant: row.variant ?? undefined,
    body_type: row.body_type ?? undefined,
    fuel_type: row.fuel_type ?? undefined,
    segment_group: row.segment_group ?? undefined,
    ex_showroom_price_inr: row.ex_showroom_price_inr != null ? Number(row.ex_showroom_price_inr) : undefined,
    engine_cc: row.engine_cc != null ? Number(row.engine_cc) : undefined,
    power_bhp: row.power_bhp != null ? Number(row.power_bhp) : undefined,
    torque_nm: row.torque_nm != null ? Number(row.torque_nm) : undefined,
    mileage_kmpl: row.mileage_kmpl != null ? Number(row.mileage_kmpl) : undefined,
    top_speed_kmph: row.top_speed_kmph != null ? Number(row.top_speed_kmph) : undefined,
    transmission: row.transmission ?? undefined,
    kerb_weight_kg: row.kerb_weight_kg != null ? Number(row.kerb_weight_kg) : undefined,
    seat_height_mm: row.seat_height_mm != null ? Number(row.seat_height_mm) : undefined,
    ground_clearance_mm: row.ground_clearance_mm != null ? Number(row.ground_clearance_mm) : undefined,
    fuel_tank_l: row.fuel_tank_l ?? undefined,
    wheelbase_mm: row.wheelbase_mm != null ? Number(row.wheelbase_mm) : undefined,
    braking_front: row.braking_front ?? undefined,
    braking_rear: row.braking_rear ?? undefined,
    abs_channels: row.abs_channels ?? undefined,
    suspension_front: row.suspension_front ?? undefined,
    suspension_rear: row.suspension_rear ?? undefined,
    digital_cluster_yn: row.digital_cluster_yn ?? undefined,
    bluetooth_yn: row.bluetooth_yn ?? undefined,
    keyless_start_yn: row.keyless_start_yn ?? undefined,
    usb_charging_yn: row.usb_charging_yn ?? undefined,
    led_lighting_yn: row.led_lighting_yn ?? undefined,
    warranty: row.warranty ?? undefined,
  };
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  result.push(cur.trim());
  return result;
}

function countTableRows(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number } | undefined;
  return Number(row?.cnt || 0);
}

function findMatchingSpecKeyFromMap(
  specMap: Map<string, SqlMotorcycleSpecs>,
  brand?: string,
  model?: string
): { specKey: string; specs: SqlMotorcycleSpecs } | undefined {
  if (!brand || !model) return undefined;
  const direct = makeSpecKey(brand, model);
  if (specMap.has(direct)) {
    return { specKey: direct, specs: specMap.get(direct)! };
  }
  const bLower = brand.toLowerCase();
  const mLower = model.toLowerCase();
  for (const [k, s] of specMap.entries()) {
    if (k.startsWith(`${bLower}|`)) {
      const sModel = s.model.toLowerCase();
      if (mLower.includes(sModel) || sModel.includes(mLower)) {
        return { specKey: k, specs: s };
      }
    }
  }
  return undefined;
}

/**
 * One-time bootstrap: seeds empty SQLite tables from legacy CSV / JSONL / JSON files.
 * Once populated in `data/motorag.db`, normal runtime loads strictly from SQLite.
 */
export async function seedSqliteFromLegacyFilesIfNeeded(): Promise<{ seeded: boolean }> {
  const db = getDatabase();
  let seeded = false;

  const upsertSpecStmt = db.prepare(`
    INSERT OR REPLACE INTO motorcycle_specs (
      spec_key, brand, model, variant, body_type, fuel_type, segment_group,
      ex_showroom_price_inr, engine_cc, power_bhp, torque_nm, mileage_kmpl,
      top_speed_kmph, transmission, kerb_weight_kg, seat_height_mm,
      ground_clearance_mm, fuel_tank_l, wheelbase_mm, braking_front, braking_rear,
      abs_channels, suspension_front, suspension_rear, digital_cluster_yn,
      bluetooth_yn, keyless_start_yn, usb_charging_yn, led_lighting_yn, warranty, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')
    )
  `);

  // 1. Seed motorcycle_specs from CSV only if empty
  if (countTableRows(db, 'motorcycle_specs') === 0) {
    const csvPath = path.resolve(process.cwd(), 'data/processed/ice_motorcycles.csv');
    if (fs.existsSync(csvPath)) {
      const raw = fs.readFileSync(csvPath, 'utf-8');
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length >= 2) {
        const header = parseCsvLine(lines[0]);
        const col = (name: string) => header.indexOf(name);
        db.exec('BEGIN');
        try {
          for (let i = 1; i < lines.length; i++) {
            const row = parseCsvLine(lines[i]);
            if (row.length < header.length) continue;
            const brand = row[col('brand')];
            const model = row[col('model')];
            if (!brand || !model) continue;
            const num = (idx: number) => {
              if (idx < 0) return null;
              const val = parseFloat(row[idx]);
              return Number.isNaN(val) ? null : val;
            };
            const str = (idx: number) => (idx >= 0 && row[idx] ? row[idx] : null);
            upsertSpecStmt.run(
              makeSpecKey(brand, model),
              brand,
              model,
              str(col('variant')),
              str(col('body_type')),
              str(col('fuel_type')),
              str(col('segment_group')),
              num(col('ex_showroom_price_inr')),
              num(col('engine_cc_or_battery_kwh')),
              num(col('power_bhp_or_kw')),
              num(col('torque_nm')),
              num(col('mileage_kmpl_or_range_km')),
              num(col('top_speed_kmph')),
              str(col('transmission')),
              num(col('kerb_weight_kg')),
              num(col('seat_height_mm')),
              num(col('ground_clearance_mm')),
              str(col('fuel_tank_l_or_charge_time_hrs')),
              num(col('wheelbase_mm')),
              str(col('braking_front')),
              str(col('braking_rear')),
              str(col('abs_channels')),
              str(col('suspension_front')),
              str(col('suspension_rear')),
              str(col('digital_cluster_yn')),
              str(col('bluetooth_yn')),
              str(col('keyless_start_yn')),
              str(col('usb_charging_yn')),
              str(col('led_lighting_yn')),
              str(col('warranty'))
            );
          }
          db.exec('COMMIT');
          seeded = true;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
    }
  }

  // 2. Seed image_cache from JSON only if empty
  if (countTableRows(db, 'image_cache') === 0) {
    const imgCachePath = path.resolve(process.cwd(), 'data', 'image_cache.json');
    if (fs.existsSync(imgCachePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(imgCachePath, 'utf-8')) as Record<string, any>;
        if (parsed && typeof parsed === 'object') {
          const insertImg = db.prepare(`
            INSERT OR IGNORE INTO image_cache (cache_key, brand, model, image_url, source, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `);
          db.exec('BEGIN');
          try {
            for (const [k, v] of Object.entries(parsed)) {
              if (!v?.image_url) continue;
              const [bPart, mPart] = k.split('|');
              insertImg.run(
                k.toLowerCase(),
                bPart || null,
                mPart || null,
                String(v.image_url),
                String(v.source || 'bikewale'),
                String(v.updated_at || new Date().toISOString())
              );
            }
            db.exec('COMMIT');
            seeded = true;
          } catch (err) {
            db.exec('ROLLBACK');
            throw err;
          }
        }
      } catch {
        // ignore corrupt legacy image cache json
      }
    }
  }

  // 3. Seed review_chunks from chunks.jsonl only if empty
  if (countTableRows(db, 'review_chunks') === 0) {
    const chunksPath = path.resolve(process.cwd(), 'chunks.jsonl');
    if (fs.existsSync(chunksPath)) {
      const insertChunk = db.prepare(`
        INSERT OR IGNORE INTO review_chunks (
          chunk_id, motorcycle_id, brand, model, variant, body_type,
          segment_group, youtube_url, chunk_index, word_count, text, embedding_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const fileStream = fs.createReadStream(chunksPath, { encoding: 'utf-8' });
      const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

      db.exec('BEGIN');
      try {
        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const record = JSON.parse(trimmed) as SqlChunkRecord;
            if (!record.chunk_id || !record.text) continue;
            if (!record.brand || record.brand === 'null' || !record.model || record.model === 'null') {
              const parts = (record.motorcycle_id || '').split('_');
              if (parts.length > 0 && parts[0]) {
                record.brand = parts[0].toUpperCase();
                record.model = parts
                  .slice(1)
                  .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
                  .join(' ');
              }
            }
            insertChunk.run(
              record.chunk_id,
              record.motorcycle_id || `${(record.brand || 'bike').toLowerCase()}_${(record.model || 'model').toLowerCase()}`,
              record.brand ?? null,
              record.model ?? null,
              record.variant ?? null,
              record.body_type ?? null,
              record.segment_group ?? null,
              record.youtube_url ?? null,
              record.chunk_index ?? null,
              record.word_count ?? null,
              record.text,
              record.embedding_text ?? null
            );
          } catch {
            // skip malformed JSONL line
          }
        }
        db.exec('COMMIT');
        seeded = true;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  // 4. Populate normalized motorcycles table if empty
  if (countTableRows(db, 'motorcycles') === 0 && countTableRows(db, 'review_chunks') > 0) {
    rebuildMotorcyclesTableFromSql();
    seeded = true;
  }

  // 5. Seed launch_discoveries & agent_runs from agent_state.json only if empty
  if (countTableRows(db, 'launch_discoveries') === 0 && countTableRows(db, 'agent_runs') === 0) {
    const stateFile = path.resolve(process.cwd(), 'data', 'agent_state.json');
    if (fs.existsSync(stateFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as SqlPersistedAgentState;
        if (parsed && (Array.isArray(parsed.discoveries) || Array.isArray(parsed.runs))) {
          saveAgentStateSql({
            last_run_at: parsed.last_run_at || null,
            discoveries: Array.isArray(parsed.discoveries) ? parsed.discoveries : [],
            runs: Array.isArray(parsed.runs) ? parsed.runs : [],
          });
          seeded = true;
        }
      } catch {
        // ignore corrupt agent state file
      }
    }
  }

  return { seeded };
}

export function rebuildMotorcyclesTableFromSql(): void {
  const db = getDatabase();
  const specsMap = getAllSpecsMapSql();
  const imgMap = getAllImageCacheSql();

  const distinctRows = db
    .prepare(
      `SELECT motorcycle_id, MIN(rowid) AS first_row, brand, model, variant, body_type, youtube_url
       FROM review_chunks
       WHERE motorcycle_id IS NOT NULL AND motorcycle_id != ''
       GROUP BY motorcycle_id
       ORDER BY brand ASC, model ASC`
    )
    .all() as Array<Record<string, any>>;

  const upsertMoto = db.prepare(`
    INSERT OR REPLACE INTO motorcycles (
      motorcycle_id, brand, model, variant, body_type,
      ex_showroom_price_inr, engine_cc, power_bhp, mileage_kmpl,
      youtube_url, image_url, spec_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const r of distinctRows) {
      const brand = String(r.brand || 'Unknown');
      const model = String(r.model || 'Model');
      const matched = findMatchingSpecKeyFromMap(specsMap, brand, model);
      const sp = matched?.specs;
      const ytEmbed = formatYouTubeEmbed(r.youtube_url) ?? null;
      const imgEntry = imgMap.get(makeSpecKey(brand, model));
      const ytThumb = (() => {
        if (!ytEmbed) return undefined;
        const m = ytEmbed.match(/\/embed\/([a-zA-Z0-9_-]{6,})/);
        return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : undefined;
      })();

      upsertMoto.run(
        String(r.motorcycle_id),
        brand,
        model,
        r.variant ?? sp?.variant ?? null,
        sp?.body_type ?? r.body_type ?? null,
        sp?.ex_showroom_price_inr ?? null,
        sp?.engine_cc ?? null,
        sp?.power_bhp ?? null,
        sp?.mileage_kmpl ?? null,
        ytEmbed,
        imgEntry?.image_url ?? ytThumb ?? null,
        matched?.specKey ?? null
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getAllSpecsMapSql(): Map<string, SqlMotorcycleSpecs> {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM motorcycle_specs').all() as Array<Record<string, any>>;
  const map = new Map<string, SqlMotorcycleSpecs>();
  for (const r of rows) {
    map.set(String(r.spec_key), rowToSpecs(r));
  }
  return map;
}

export function upsertSpecSql(specs: SqlMotorcycleSpecs): string {
  const db = getDatabase();
  const key = makeSpecKey(specs.brand, specs.model);
  db.prepare(`
    INSERT OR REPLACE INTO motorcycle_specs (
      spec_key, brand, model, variant, body_type, fuel_type, segment_group,
      ex_showroom_price_inr, engine_cc, power_bhp, torque_nm, mileage_kmpl,
      top_speed_kmph, transmission, kerb_weight_kg, seat_height_mm,
      ground_clearance_mm, fuel_tank_l, wheelbase_mm, braking_front, braking_rear,
      abs_channels, suspension_front, suspension_rear, digital_cluster_yn,
      bluetooth_yn, keyless_start_yn, usb_charging_yn, led_lighting_yn, warranty, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')
    )
  `).run(
    key,
    specs.brand,
    specs.model,
    specs.variant ?? null,
    specs.body_type ?? null,
    specs.fuel_type ?? null,
    specs.segment_group ?? null,
    specs.ex_showroom_price_inr ?? null,
    specs.engine_cc ?? null,
    specs.power_bhp ?? null,
    specs.torque_nm ?? null,
    specs.mileage_kmpl ?? null,
    specs.top_speed_kmph ?? null,
    specs.transmission ?? null,
    specs.kerb_weight_kg ?? null,
    specs.seat_height_mm ?? null,
    specs.ground_clearance_mm ?? null,
    specs.fuel_tank_l ?? null,
    specs.wheelbase_mm ?? null,
    specs.braking_front ?? null,
    specs.braking_rear ?? null,
    specs.abs_channels ?? null,
    specs.suspension_front ?? null,
    specs.suspension_rear ?? null,
    specs.digital_cluster_yn ?? null,
    specs.bluetooth_yn ?? null,
    specs.keyless_start_yn ?? null,
    specs.usb_charging_yn ?? null,
    specs.led_lighting_yn ?? null,
    specs.warranty ?? null
  );
  return key;
}

export function getAllChunksSql(): SqlChunkRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare('SELECT * FROM review_chunks ORDER BY rowid ASC')
    .all() as Array<Record<string, any>>;
  return rows.map((r) => ({
    chunk_id: String(r.chunk_id),
    motorcycle_id: r.motorcycle_id ?? undefined,
    brand: r.brand ?? undefined,
    model: r.model ?? undefined,
    variant: r.variant ?? undefined,
    body_type: r.body_type ?? undefined,
    segment_group: r.segment_group ?? undefined,
    youtube_url: r.youtube_url ?? undefined,
    chunk_index: r.chunk_index != null ? Number(r.chunk_index) : undefined,
    word_count: r.word_count != null ? Number(r.word_count) : undefined,
    text: String(r.text),
    embedding_text: r.embedding_text ?? undefined,
  }));
}

export function getChunkByIdSql(chunkId: string): SqlChunkRecord | undefined {
  const db = getDatabase();
  const r = db
    .prepare('SELECT * FROM review_chunks WHERE chunk_id = ?')
    .get(chunkId) as Record<string, any> | undefined;
  if (!r) return undefined;
  return {
    chunk_id: String(r.chunk_id),
    motorcycle_id: r.motorcycle_id ?? undefined,
    brand: r.brand ?? undefined,
    model: r.model ?? undefined,
    variant: r.variant ?? undefined,
    body_type: r.body_type ?? undefined,
    segment_group: r.segment_group ?? undefined,
    youtube_url: r.youtube_url ?? undefined,
    chunk_index: r.chunk_index != null ? Number(r.chunk_index) : undefined,
    word_count: r.word_count != null ? Number(r.word_count) : undefined,
    text: String(r.text),
    embedding_text: r.embedding_text ?? undefined,
  };
}

export function getChunksByMotorcycleIdSql(motorcycleId: string, limit = 10): SqlChunkRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare('SELECT * FROM review_chunks WHERE motorcycle_id = ? ORDER BY COALESCE(chunk_index, 0) ASC LIMIT ?')
    .all(motorcycleId, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    chunk_id: String(r.chunk_id),
    motorcycle_id: r.motorcycle_id ?? undefined,
    brand: r.brand ?? undefined,
    model: r.model ?? undefined,
    variant: r.variant ?? undefined,
    body_type: r.body_type ?? undefined,
    segment_group: r.segment_group ?? undefined,
    youtube_url: r.youtube_url ?? undefined,
    chunk_index: r.chunk_index != null ? Number(r.chunk_index) : undefined,
    word_count: r.word_count != null ? Number(r.word_count) : undefined,
    text: String(r.text),
    embedding_text: r.embedding_text ?? undefined,
  }));
}

export function upsertChunkSql(chunk: SqlChunkRecord): void {
  const db = getDatabase();
  db.prepare(`
    INSERT OR IGNORE INTO review_chunks (
      chunk_id, motorcycle_id, brand, model, variant, body_type,
      segment_group, youtube_url, chunk_index, word_count, text, embedding_text
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    chunk.chunk_id,
    chunk.motorcycle_id || '',
    chunk.brand ?? null,
    chunk.model ?? null,
    chunk.variant ?? null,
    chunk.body_type ?? null,
    chunk.segment_group ?? null,
    chunk.youtube_url ?? null,
    chunk.chunk_index ?? null,
    chunk.word_count ?? null,
    chunk.text,
    chunk.embedding_text ?? null
  );
}

export function upsertMotorcycleSql(moto: SqlMotorcycleBrief, specKey?: string): void {
  const db = getDatabase();
  db.prepare(`
    INSERT OR REPLACE INTO motorcycles (
      motorcycle_id, brand, model, variant, body_type,
      ex_showroom_price_inr, engine_cc, power_bhp, mileage_kmpl,
      youtube_url, image_url, spec_key, official_source_url, last_verified_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    moto.motorcycle_id,
    moto.brand || 'Unknown',
    moto.model || 'Model',
    moto.variant ?? null,
    moto.body_type ?? null,
    moto.ex_showroom_price_inr ?? null,
    moto.engine_cc ?? null,
    moto.power_bhp ?? null,
    moto.mileage_kmpl ?? null,
    moto.youtube_url ?? null,
    moto.image_url ?? null,
    specKey ?? null,
    moto.official_source_url ?? null,
    moto.last_verified_at ?? null
  );
}

export function queryMotorcyclesSql(filters: {
  category?: string;
  brand?: string;
  maxPrice?: number;
  search?: string;
}, specsLookup: (brand?: string, model?: string) => SqlMotorcycleSpecs | undefined): SqlMotorcycleBrief[] {
  const db = getDatabase();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filters.category && filters.category !== 'All') {
    where.push("LOWER(COALESCE(body_type, '')) LIKE ?");
    params.push(`%${filters.category.toLowerCase()}%`);
  }
  if (filters.brand && filters.brand !== 'All') {
    where.push('LOWER(brand) = ?');
    params.push(filters.brand.toLowerCase());
  }
  if (filters.maxPrice !== undefined && !Number.isNaN(filters.maxPrice)) {
    where.push('(ex_showroom_price_inr IS NULL OR ex_showroom_price_inr <= ?)');
    params.push(filters.maxPrice);
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    where.push("(LOWER(brand) LIKE ? OR LOWER(model) LIKE ? OR LOWER(COALESCE(body_type, '')) LIKE ?)");
    params.push(q, q, q);
  }

  const sql = `SELECT * FROM motorcycles ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY brand ASC, model ASC`;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, any>>;

  return rows.map((r) => {
    const brand = r.brand ?? undefined;
    const model = r.model ?? undefined;
    const sp = specsLookup(brand, model);
    return {
      motorcycle_id: String(r.motorcycle_id),
      brand,
      model,
      variant: r.variant ?? undefined,
      body_type: r.body_type ?? undefined,
      ex_showroom_price_inr: r.ex_showroom_price_inr != null ? Number(r.ex_showroom_price_inr) : undefined,
      engine_cc: r.engine_cc != null ? Number(r.engine_cc) : undefined,
      power_bhp: r.power_bhp != null ? Number(r.power_bhp) : undefined,
      mileage_kmpl: r.mileage_kmpl != null ? Number(r.mileage_kmpl) : undefined,
      youtube_url: r.youtube_url ?? undefined,
      image_url: r.image_url ?? undefined,
      official_source_url: r.official_source_url ?? undefined,
      last_verified_at: r.last_verified_at ?? undefined,
      specs: sp,
    };
  });
}

export function getMotorcycleByIdSql(
  motorcycleId: string,
  specsLookup: (brand?: string, model?: string) => SqlMotorcycleSpecs | undefined
): SqlMotorcycleBrief | undefined {
  const db = getDatabase();
  const r = db
    .prepare('SELECT * FROM motorcycles WHERE motorcycle_id = ?')
    .get(motorcycleId) as Record<string, any> | undefined;
  if (!r) return undefined;
  const brand = r.brand ?? undefined;
  const model = r.model ?? undefined;
  return {
    motorcycle_id: String(r.motorcycle_id),
    brand,
    model,
    variant: r.variant ?? undefined,
    body_type: r.body_type ?? undefined,
    ex_showroom_price_inr: r.ex_showroom_price_inr != null ? Number(r.ex_showroom_price_inr) : undefined,
    engine_cc: r.engine_cc != null ? Number(r.engine_cc) : undefined,
    power_bhp: r.power_bhp != null ? Number(r.power_bhp) : undefined,
    mileage_kmpl: r.mileage_kmpl != null ? Number(r.mileage_kmpl) : undefined,
    youtube_url: r.youtube_url ?? undefined,
    image_url: r.image_url ?? undefined,
    official_source_url: r.official_source_url ?? undefined,
    last_verified_at: r.last_verified_at ?? undefined,
    specs: specsLookup(brand, model),
  };
}

export function updateMotorcycleImageSql(brand: string, model: string, imageUrl: string): void {
  const db = getDatabase();
  db.prepare('UPDATE motorcycles SET image_url = ? WHERE LOWER(brand) = ? AND LOWER(model) = ?').run(
    imageUrl,
    brand.trim().toLowerCase(),
    model.trim().toLowerCase()
  );
}

export function getAllImageCacheSql(): Map<string, SqlCachedImageEntry> {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM image_cache').all() as Array<Record<string, any>>;
  const map = new Map<string, SqlCachedImageEntry>();
  for (const r of rows) {
    map.set(String(r.cache_key), {
      image_url: String(r.image_url),
      source: String(r.source) as SqlCachedImageEntry['source'],
      updated_at: String(r.updated_at),
    });
  }
  return map;
}

export function upsertImageCacheSql(brand: string, model: string, entry: SqlCachedImageEntry): void {
  const db = getDatabase();
  const key = makeSpecKey(brand, model);
  db.prepare(`
    INSERT OR REPLACE INTO image_cache (cache_key, brand, model, image_url, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(key, brand.trim(), model.trim(), entry.image_url, entry.source, entry.updated_at);
  updateMotorcycleImageSql(brand, model, entry.image_url);
}

export function loadAgentStateSql(): SqlPersistedAgentState {
  const db = getDatabase();
  const metaRow = db
    .prepare("SELECT value FROM app_metadata WHERE key = 'daily_discovery_last_run'")
    .get() as { value: string | null } | undefined;

  const discRows = db
    .prepare('SELECT * FROM launch_discoveries ORDER BY discovered_at DESC')
    .all() as Array<Record<string, any>>;

  const runRows = db
    .prepare('SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT 25')
    .all() as Array<Record<string, any>>;

  return {
    last_run_at: metaRow?.value ?? null,
    discoveries: discRows.map((d) => ({
      discovery_id: String(d.discovery_id),
      brand: String(d.brand),
      model: String(d.model),
      variant: d.variant ?? undefined,
      body_type: String(d.body_type),
      ex_showroom_price_inr: Number(d.ex_showroom_price_inr),
      engine_cc: Number(d.engine_cc),
      power_bhp: Number(d.power_bhp),
      abs_channels: String(d.abs_channels),
      oem_url: String(d.oem_url),
      diff_summary: String(d.diff_summary),
      verification_status: String(d.verification_status) as SqlLaunchDiscoveryItem['verification_status'],
      agent_source: String(d.agent_source) as SqlLaunchDiscoveryItem['agent_source'],
      discovered_at: String(d.discovered_at),
      review_takeaways: d.review_takeaways_json ? JSON.parse(String(d.review_takeaways_json)) : [],
    })),
    runs: runRows.map((r) => ({
      run_id: String(r.run_id),
      agent_type: String(r.agent_type) as SqlAgentRunRecord['agent_type'],
      status: String(r.status) as SqlAgentRunRecord['status'],
      summary: String(r.summary),
      discovered_count: Number(r.discovered_count),
      created_at: String(r.created_at),
    })),
  };
}

export function saveAgentStateSql(state: SqlPersistedAgentState): void {
  const db = getDatabase();
  const upsertMeta = db.prepare('INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)');
  const upsertDisc = db.prepare(`
    INSERT OR REPLACE INTO launch_discoveries (
      discovery_id, brand, model, variant, body_type,
      ex_showroom_price_inr, engine_cc, power_bhp, abs_channels,
      oem_url, diff_summary, verification_status, agent_source,
      discovered_at, review_takeaways_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const upsertRun = db.prepare(`
    INSERT OR REPLACE INTO agent_runs (
      run_id, agent_type, status, summary, discovered_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    upsertMeta.run('daily_discovery_last_run', state.last_run_at);
    for (const d of state.discoveries) {
      upsertDisc.run(
        d.discovery_id,
        d.brand,
        d.model,
        d.variant ?? null,
        d.body_type,
        d.ex_showroom_price_inr,
        d.engine_cc,
        d.power_bhp,
        d.abs_channels,
        d.oem_url,
        d.diff_summary,
        d.verification_status,
        d.agent_source,
        d.discovered_at,
        JSON.stringify(d.review_takeaways || [])
      );
    }
    for (const r of state.runs.slice(0, 25)) {
      upsertRun.run(
        r.run_id,
        r.agent_type,
        r.status,
        r.summary,
        r.discovered_count,
        r.created_at
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getDatabaseStats() {
  const db = getDatabase();
  return {
    engine: 'sqlite',
    path: 'data/motorag.db',
    specs_count: countTableRows(db, 'motorcycle_specs'),
    motorcycles_count: countTableRows(db, 'motorcycles'),
    chunks_count: countTableRows(db, 'review_chunks'),
    image_cache_count: countTableRows(db, 'image_cache'),
    discoveries_count: countTableRows(db, 'launch_discoveries'),
  };
}
