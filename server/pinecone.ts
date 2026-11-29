import crypto from 'crypto';
import { Pinecone } from '@pinecone-database/pinecone';
import { GoogleGenAI } from '@google/genai';

export class TTLLRUCache<T> {
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly store = new Map<string, { expiresAt: number; value: T }>();
  public hits = 0;
  public misses = 0;

  constructor(maxSize = 512, ttlMs = 15 * 60 * 1000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, { expiresAt: Date.now() + this.ttlMs, value });
    if (this.store.size > this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
  }

  invalidateAll(): void {
    this.store.clear();
  }

  get hitRate(): number {
    const total = this.hits + this.misses;
    return total > 0 ? Number(((this.hits / total) * 100).toFixed(1)) : 0;
  }
}

export function buildSparseVector(text: string): { indices: number[]; values: number[] } {
  const tokens = (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1);
  const counts = new Map<number, number>();
  for (const tok of tokens) {
    const hash = crypto.createHash('md5').update(tok).digest('hex').slice(0, 8);
    const idx = parseInt(hash, 16) % 250000;
    counts.set(idx, (counts.get(idx) || 0) + 1);
  }
  const indices = Array.from(counts.keys()).sort((a, b) => a - b);
  let normSq = 0;
  for (const v of counts.values()) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  const values = indices.map((i) => Number(((counts.get(i) || 0) / norm).toFixed(5)));
  return { indices, values };
}

export class PineconeHybridEngine {
  public readonly queryCache = new TTLLRUCache<any>(512, 15 * 60 * 1000);
  public readonly embeddingCache = new TTLLRUCache<number[]>(1024, 60 * 60 * 1000);
  private index: ReturnType<Pinecone['index']> | null = null;
  private readonly namespace = process.env.PINECONE_NAMESPACE || 'motorag-reviews';

  public isConfigured(): boolean {
    return Boolean(process.env.PINECONE_API_KEY && process.env.PINECONE_INDEX_HOST);
  }

  private getIndex() {
    if (this.index) return this.index;
    const apiKey = process.env.PINECONE_API_KEY;
    const host = process.env.PINECONE_INDEX_HOST;
    if (!apiKey || !host) return null;
    try {
      const pc = new Pinecone({ apiKey });
      this.index = pc.index(this.namespace, host);
      return this.index;
    } catch {
      return null;
    }
  }

  public async embedText(text: string): Promise<number[] | null> {
    const cached = this.embeddingCache.get(text);
    if (cached) return cached;
    if (!process.env.GEMINI_API_KEY) return null;
    try {
      const ai = new GoogleGenAI();
      const res = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: text,
      });
      const vec = res.embeddings?.[0]?.values;
      if (vec && vec.length > 0) {
        this.embeddingCache.set(text, vec);
        return vec;
      }
    } catch {
      return null;
    }
    return null;
  }

  public async queryHybrid(
    query: string,
    filter: Record<string, any> | undefined,
    topK = 24
  ): Promise<string[]> {
    const idx = this.getIndex();
    if (!idx) return [];
    const vector = await this.embedText(query);
    if (!vector) return [];

    try {
      const sparseVector = buildSparseVector(query);
      const res = await idx.namespace(this.namespace).query({
        vector,
        sparseVector,
        filter: filter && Object.keys(filter).length > 0 ? filter : undefined,
        topK,
        includeMetadata: false,
      });
      return (res.matches || []).map((m) => m.id).filter(Boolean);
    } catch {
      return [];
    }
  }

  public async upsertChunks(
    items: Array<{
      id: string;
      text: string;
      metadata: Record<string, string | number | boolean>;
    }>
  ): Promise<number> {
    const idx = this.getIndex();
    if (!idx || items.length === 0) return 0;

    const records: Array<{
      id: string;
      values: number[];
      sparseValues: { indices: number[]; values: number[] };
      metadata: Record<string, string | number | boolean>;
    }> = [];

    for (const item of items) {
      const vec = await this.embedText(item.text);
      if (!vec) continue;
      records.push({
        id: item.id,
        values: vec,
        sparseValues: buildSparseVector(item.text),
        metadata: item.metadata,
      });
    }

    if (records.length === 0) return 0;
    try {
      await idx.namespace(this.namespace).upsert(records);
      return records.length;
    } catch {
      return 0;
    }
  }
}

export function fuseWithRRF(
  bm25Ids: string[],
  pineconeIds: string[],
  topN = 15
): string[] {
  const scores = new Map<string, number>();
  bm25Ids.forEach((id, rank) => {
    scores.set(id, (scores.get(id) || 0) + 1 / (60 + rank + 1));
  });
  pineconeIds.forEach((id, rank) => {
    scores.set(id, (scores.get(id) || 0) + 1.15 / (60 + rank + 1));
  });
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([id]) => id);
}
