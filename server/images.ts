import fs from 'fs';
import path from 'path';

export interface CachedImageEntry {
  image_url: string;
  source: 'bikewale' | 'zigwheels' | 'wikipedia' | 'youtube_frame';
  updated_at: string;
}

const IMAGE_CACHE_PATH = path.resolve(process.cwd(), 'data', 'image_cache.json');

const BRAND_BIKEWALE_SLUG: Record<string, string> = {
  'aprilia': 'aprilia-bikes',
  'ather': 'ather-bikes',
  'bajaj': 'bajaj-bikes',
  'benelli': 'benelli-bikes',
  'bmw': 'bmw-bikes',
  'bmw motorrad': 'bmw-bikes',
  'brixton': 'brixton-bikes',
  'brixton motorcycles': 'brixton-bikes',
  'bsa': 'bsa-bikes',
  'cfmoto': 'cfmoto-bikes',
  'ducati': 'ducati-bikes',
  'harley-davidson': 'harleydavidson-bikes',
  'harley davidson': 'harleydavidson-bikes',
  'hero': 'hero-bikes',
  'hero motocorp': 'hero-bikes',
  'honda': 'honda-bikes',
  'husqvarna': 'husqvarna-bikes',
  'indian': 'indian-bikes',
  'jawa': 'jawa-bikes',
  'kawasaki': 'kawasaki-bikes',
  'keeway': 'keeway-bikes',
  'ktm': 'ktm-bikes',
  'moto morini': 'motomorini-bikes',
  'ola': 'ola-bikes',
  'qj motor': 'qjmotor-bikes',
  'revolt': 'revolt-bikes',
  'royal enfield': 'royalenfield-bikes',
  'suzuki': 'suzuki-bikes',
  'triumph': 'triumph-bikes',
  'tvs': 'tvs-bikes',
  'ultraviolette': 'ultraviolette-bikes',
  'vespa': 'vespa-bikes',
  'yamaha': 'yamaha-bikes',
  'yezdi': 'yezdi-bikes',
  'zontes': 'zontes-bikes',
};

function cacheKey(brand: string, model: string): string {
  return `${brand.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
}

function normalizeModelSlug(model: string): string {
  return model
    .toLowerCase()
    .replace(/\byzf[-\s]?/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function extractYouTubeVideoId(url?: string): string | null {
  if (!url) return null;
  const embedM = url.match(/\/embed\/([a-zA-Z0-9_-]{6,})/);
  if (embedM) return embedM[1];
  const shortM = url.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/);
  if (shortM) return shortM[1];
  const watchM = url.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
  if (watchM) return watchM[1];
  return null;
}

export function getYouTubeThumbnailUrl(url?: string): string | null {
  const vid = extractYouTubeVideoId(url);
  return vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : null;
}

function upgradeBikeWaleResolution(rawUrl: string): string {
  const clean = rawUrl.replace(/&amp;/g, '&').trim();
  return clean.replace(/\/\d+x\d+\//, '/664x374/');
}

function scoreImageMatch(imgUrl: string, model: string, modelTokens: string[]): number {
  const lower = imgUrl.toLowerCase();
  const filename = lower.split('/').pop() || lower;
  const slug = normalizeModelSlug(model);

  let hits = 0;
  for (const tok of modelTokens) {
    if (filename.includes(tok)) hits += 1;
  }
  if (hits === 0) return 0;

  let score = hits * 10;
  if (slug && filename.startsWith(`${slug}-`)) score += 25;
  else if (slug && filename.includes(`${slug}-right-side-view`)) score += 20;
  if (filename.includes('right-side-view')) score += 6;
  if (hits === modelTokens.length) score += 14;

  // Penalize variant prefixes/words present in filename that are NOT in requested model
  const variantModifiers = ['goan', 'super', 'scrambler', 'hunter', 'adventure', 'enduro', 'rally', 'pro', 'gt', 'street', 'speed', 'x', 'r'];
  for (const mod of variantModifiers) {
    const modInFile = new RegExp(`(^|[-_])${mod}([-_]|\\.|$)`).test(filename);
    const modInModel = modelTokens.includes(mod);
    if (modInFile && !modInModel && mod.length > 1) {
      score -= 18;
    }
  }
  return score;
}

class MotorcycleImageResolver {
  private cache = new Map<string, CachedImageEntry>();
  private brandCatalogImages = new Map<string, string[]>();
  private inflight = new Map<string, Promise<CachedImageEntry | null>>();
  private dirty = false;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (fs.existsSync(IMAGE_CACHE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(IMAGE_CACHE_PATH, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            const entry = v as CachedImageEntry;
            if (entry?.image_url) {
              this.cache.set(k, entry);
            }
          }
        }
      }
    } catch {
      // ignore corrupt cache file
    }
  }

  public saveToDisk(): void {
    if (!this.dirty) return;
    try {
      const dir = path.dirname(IMAGE_CACHE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const obj: Record<string, CachedImageEntry> = {};
      for (const [k, v] of this.cache.entries()) {
        obj[k] = v;
      }
      fs.writeFileSync(IMAGE_CACHE_PATH, JSON.stringify(obj, null, 2), 'utf-8');
      this.dirty = false;
    } catch {
      // non-fatal on read-only fs
    }
  }

  public getCached(brand?: string, model?: string, youtubeUrl?: string): string | undefined {
    if (brand && model) {
      const entry = this.cache.get(cacheKey(brand, model));
      if (entry?.image_url) return entry.image_url;
    }
    return getYouTubeThumbnailUrl(youtubeUrl) || undefined;
  }

  public setCached(brand: string, model: string, entry: CachedImageEntry): void {
    this.cache.set(cacheKey(brand, model), entry);
    this.dirty = true;
  }

  public getStats(): { cached_count: number } {
    return { cached_count: this.cache.size };
  }

  private async fetchText(url: string, timeoutMs = 5500): Promise<string | null> {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
          Accept: 'text/html,application/json',
        },
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  }

  private async getBrandCatalogImages(brandSlug: string): Promise<string[]> {
    if (this.brandCatalogImages.has(brandSlug)) {
      return this.brandCatalogImages.get(brandSlug)!;
    }
    const html = await this.fetchText(`https://www.bikewale.com/${brandSlug}/`);
    if (!html) {
      this.brandCatalogImages.set(brandSlug, []);
      return [];
    }
    const matches =
      html.match(/https:\/\/imgd\.aeplcdn\.com\/[^"'\s>]+\/cw\/ec\/[^"'\s>]+\.(?:png|jpg|jpeg|webp)[^"'\s>]*/gi) ||
      [];
    const unique = Array.from(new Set(matches.map(upgradeBikeWaleResolution)));
    this.brandCatalogImages.set(brandSlug, unique);
    return unique;
  }

  private async tryBikeWale(brand: string, model: string): Promise<string | null> {
    const bLow = brand.trim().toLowerCase();
    const brandSlug =
      BRAND_BIKEWALE_SLUG[bLow] || `${bLow.replace(/[^a-z0-9]+/g, '')}-bikes`;

    const modelTokens = normalizeModelSlug(model)
      .split('-')
      .filter((t) => t.length >= 2 || /^\d+$/.test(t));

    // 1. Try direct BikeWale model page og:image first (most exact)
    const slugCandidates = Array.from(
      new Set([
        normalizeModelSlug(model),
        model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
        normalizeModelSlug(model).replace(/-(std|standard|bs6|obd2b?)$/i, ''),
      ])
    ).filter(Boolean);

    for (const mSlug of slugCandidates.slice(0, 2)) {
      const html = await this.fetchText(`https://www.bikewale.com/${brandSlug}/${mSlug}/`, 4500);
      if (html) {
        const ogM = html.match(
          /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
        );
        if (ogM && ogM[1] && ogM[1].includes('aeplcdn.com')) {
          return upgradeBikeWaleResolution(ogM[1]);
        }
      }
    }

    // 2. Match against the BikeWale brand index image pool
    if (modelTokens.length > 0) {
      const pool = await this.getBrandCatalogImages(brandSlug);
      let bestUrl: string | null = null;
      let bestScore = 0;
      for (const img of pool) {
        const s = scoreImageMatch(img, model, modelTokens);
        if (s > bestScore) {
          bestScore = s;
          bestUrl = img;
        }
      }
      if (bestUrl && bestScore >= 12) {
        return bestUrl;
      }
    }

    return null;
  }

  private async tryWikipedia(brand: string, model: string): Promise<string | null> {
    const q = encodeURIComponent(`${brand} ${model} motorcycle`);
    const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${q}&gsrlimit=3&prop=pageimages&pithumbsize=900&format=json`;
    const txt = await this.fetchText(url, 4500);
    if (!txt) return null;
    try {
      const data = JSON.parse(txt);
      const pages = Object.values(data?.query?.pages || {}) as any[];
      const modelTokens = model
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2 || /^\d+$/.test(t));

      for (const p of pages) {
        const title = String(p.title || '').toLowerCase();
        const thumb = p.thumbnail?.source;
        if (!thumb) continue;
        // Strict title verification so e.g. Classic 350 never matches Hunter 350
        const matchedTokens = modelTokens.filter((t) => title.includes(t));
        const ratio = modelTokens.length > 0 ? matchedTokens.length / modelTokens.length : 0;
        if (ratio >= 0.7 || (modelTokens.length >= 2 && matchedTokens.length >= 2)) {
          return String(thumb);
        }
      }
    } catch {
      // ignore json parse error
    }
    return null;
  }

  public async resolve(
    brand: string,
    model: string,
    youtubeUrl?: string
  ): Promise<CachedImageEntry | null> {
    const key = cacheKey(brand, model);
    const existing = this.cache.get(key);
    if (existing?.image_url) return existing;

    if (this.inflight.has(key)) {
      return this.inflight.get(key)!;
    }

    const promise = (async (): Promise<CachedImageEntry | null> => {
      const nowIso = new Date().toISOString();

      const bwUrl = await this.tryBikeWale(brand, model);
      if (bwUrl) {
        const entry: CachedImageEntry = { image_url: bwUrl, source: 'bikewale', updated_at: nowIso };
        this.setCached(brand, model, entry);
        this.saveToDisk();
        return entry;
      }

      const wikiUrl = await this.tryWikipedia(brand, model);
      if (wikiUrl) {
        const entry: CachedImageEntry = { image_url: wikiUrl, source: 'wikipedia', updated_at: nowIso };
        this.setCached(brand, model, entry);
        this.saveToDisk();
        return entry;
      }

      const ytThumb = getYouTubeThumbnailUrl(youtubeUrl);
      if (ytThumb) {
        const entry: CachedImageEntry = { image_url: ytThumb, source: 'youtube_frame', updated_at: nowIso };
        this.setCached(brand, model, entry);
        this.saveToDisk();
        return entry;
      }

      return null;
    })();

    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }
}

export const motorcycleImageResolver = new MotorcycleImageResolver();
