import crypto from 'crypto';
import { Pinecone } from '@pinecone-database/pinecone';
import {
  independentVectorEngine,
  VECTOR_DIMENSION,
  type EmbeddingSpecMeta,
  type EmbeddedChunkInput,
} from './embeddings.ts';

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

export interface PineconeStatus {
  compulsory: true;
  configured: boolean;
  index_name: string;
  namespace: string;
  metric: string;
  dimension: number;
  is_document_index: boolean;
  dense_field: string | null;
  schema_fields: string[];
  total_record_count: number;
  synced: boolean;
  sync_in_progress: boolean;
  last_error?: string;
}

export class PineconeHybridEngine {
  public readonly queryCache = new TTLLRUCache<any>(512, 15 * 60 * 1000);
  public readonly embeddingCache = new TTLLRUCache<number[]>(2048, 60 * 60 * 1000);
  private pc: Pinecone | null = null;
  private index: ReturnType<Pinecone['index']> | null = null;
  private readonly namespace = process.env.PINECONE_NAMESPACE || 'motorag-reviews';
  private indexMetric: 'cosine' | 'dotproduct' | 'euclidean' = 'cosine';
  private indexDimension: number = VECTOR_DIMENSION;
  private indexName = 'moto-rag';
  private isDocumentIndex = false;
  private denseFieldName: string | null = null;
  private sparseFieldName: string | null = null;
  private embedTextFieldName: string | null = null;
  private fullTextFieldName: string | null = null;
  private schemaFields: string[] = [];
  private schemaFieldTypes: Record<string, string> = {};
  private metricChecked = false;
  private lastKnownRecordCount = 0;
  private syncInProgress = false;
  private lastError: string | undefined;

  public isConfigured(): boolean {
    return Boolean(process.env.PINECONE_API_KEY && process.env.PINECONE_INDEX_HOST);
  }

  public assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new Error(
        'Pinecone is compulsory: PINECONE_API_KEY and PINECONE_INDEX_HOST must be configured.'
      );
    }
  }

  private getClient(): Pinecone {
    this.assertConfigured();
    if (!this.pc) {
      this.pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY! });
    }
    return this.pc;
  }

  private getIndex() {
    this.assertConfigured();
    if (this.index) return this.index;
    const rawHost = process.env.PINECONE_INDEX_HOST!.trim();
    const cleanHost = rawHost.replace(/^https?:\/\//i, '');
    if (!this.indexName || this.indexName === 'moto-rag') {
      const inferredName = cleanHost.split('.')[0].replace(/-[a-z0-9]+$/i, '');
      if (inferredName) this.indexName = inferredName;
    }
    const pc = this.getClient();
    this.index = pc.index({ host: cleanHost });
    return this.index;
  }

  private async ensureIndexMetadata(): Promise<void> {
    if (this.metricChecked) return;
    this.metricChecked = true;
    try {
      const pc = this.getClient();
      const rawHost = process.env.PINECONE_INDEX_HOST!.trim();
      const cleanHost = rawHost.replace(/^https?:\/\//i, '');
      const listed = await pc.listIndexes();
      const match = (listed.indexes || []).find(
        (ix) => ix.host?.replace(/^https?:\/\//i, '') === cleanHost || cleanHost.includes(ix.name)
      );
      if (match) {
        this.indexName = match.name;
        const fields = (match as any).schema?.fields || {};
        const fieldEntries = Object.entries(fields) as Array<[string, any]>;
        this.schemaFields = fieldEntries.map(([k]) => k);
        this.schemaFieldTypes = {};

        const hasLegacyReserved = Boolean(fields._values || fields._sparse_values);
        const typedEntries = fieldEntries.filter(([, def]) => def && typeof def.type === 'string');

        if (!hasLegacyReserved && typedEntries.length > 0) {
          this.isDocumentIndex = true;
        }

        for (const [fName, fDef] of fieldEntries) {
          if (!fDef || typeof fDef !== 'object') continue;
          const fType = String(fDef.type || '').toLowerCase();
          if (fType) this.schemaFieldTypes[fName] = fType;

          if (fType === 'dense_vector' && fName !== '_values') {
            this.isDocumentIndex = true;
            this.denseFieldName = fName;
            if (typeof fDef.dimension === 'number') this.indexDimension = fDef.dimension;
            const m = String(fDef.metric || 'cosine').toLowerCase();
            if (m === 'dotproduct' || m === 'euclidean' || m === 'cosine') {
              this.indexMetric = m;
            }
          } else if (fType === 'sparse_vector' && fName !== '_sparse_values') {
            this.isDocumentIndex = true;
            this.sparseFieldName = fName;
          } else if (fType === 'semantic_text' || (fType === 'string' && fDef.embed)) {
            this.isDocumentIndex = true;
            if (!this.embedTextFieldName) this.embedTextFieldName = fName;
          } else if (fType === 'string' && (fDef.fullTextSearch || fName === 'text' || fName === 'chunk_text')) {
            if (!this.fullTextFieldName) this.fullTextFieldName = fName;
          }
        }

        if ((match as any).dimension) {
          this.indexDimension = (match as any).dimension;
        }
        if ((match as any).metric) {
          const m = String((match as any).metric).toLowerCase();
          if (m === 'dotproduct' || m === 'euclidean' || m === 'cosine') {
            this.indexMetric = m;
          }
        }

        console.log(
          `Pinecone index "${this.indexName}" detected: isDocumentIndex=${this.isDocumentIndex}, denseField=${this.denseFieldName}, embedField=${this.embedTextFieldName}, schemaFields=[${this.schemaFields.join(', ')}]`
        );
      }

      const idx = this.getIndex();
      const stats = await idx.describeIndexStats();
      this.lastKnownRecordCount = stats.totalRecordCount || 0;
    } catch (err: any) {
      this.lastError = err?.message || String(err);
      console.warn('Pinecone metadata inspection warning:', this.lastError);
    }
  }

  public embedText(text: string, specs?: EmbeddingSpecMeta): number[] {
    const key = specs ? `${text}::${specs.brand || ''}|${specs.model || ''}` : text;
    const cached = this.embeddingCache.get(key);
    if (cached) return cached;
    // Compulsory rate-limit-free 1024-dim vector embedding from IndependentVectorEngine
    const vec = independentVectorEngine.embedToArray(text, specs);
    this.embeddingCache.set(key, vec);
    return vec;
  }

  private buildDocumentPayload(
    id: string,
    docText: string,
    values: number[],
    meta: Record<string, string | number | boolean>
  ): Record<string, any> {
    const doc: Record<string, any> = {
      _id: id,
    };

    // Assign metadata keys safely according to schema if declared
    for (const [k, v] of Object.entries(meta)) {
      if (k === '_id' || k === this.denseFieldName || k === this.sparseFieldName) continue;
      const declaredType = this.schemaFieldTypes[k];
      if (!declaredType || declaredType === typeof v || (declaredType === 'integer' && typeof v === 'number') || (declaredType === 'float' && typeof v === 'number')) {
        doc[k] = v;
      }
    }

    if (this.denseFieldName) {
      doc[this.denseFieldName] = values;
    }
    if (this.sparseFieldName) {
      doc[this.sparseFieldName] = buildSparseVector(docText);
    }
    if (this.embedTextFieldName) {
      doc[this.embedTextFieldName] = docText;
    }
    if (this.fullTextFieldName && this.fullTextFieldName !== this.embedTextFieldName) {
      doc[this.fullTextFieldName] = docText;
    }
    // If schema only declares text/metadata without dense_vector or named embed field, preserve chunk_text
    if (!this.denseFieldName && !this.embedTextFieldName && !this.fullTextFieldName) {
      doc.chunk_text = docText;
    }
    return doc;
  }

  public async ensureCorpusIndexed(
    chunks: EmbeddedChunkInput[],
    findSpecs: (brand?: string, model?: string) => EmbeddingSpecMeta | undefined
  ): Promise<{ total_record_count: number; upserted: number }> {
    this.assertConfigured();
    if (this.syncInProgress || chunks.length === 0) {
      return { total_record_count: this.lastKnownRecordCount, upserted: 0 };
    }
    this.syncInProgress = true;
    let upserted = 0;

    try {
      await this.ensureIndexMetadata();
      const idx = this.getIndex();
      const statsBefore = await idx.describeIndexStats();
      const nsCount =
        statsBefore.namespaces?.[this.namespace]?.recordCount ??
        statsBefore.totalRecordCount ??
        0;
      this.lastKnownRecordCount = statsBefore.totalRecordCount || nsCount || 0;

      if (nsCount >= chunks.length) {
        return { total_record_count: this.lastKnownRecordCount, upserted: 0 };
      }

      console.log(
        `Syncing ${chunks.length} review records into Pinecone index "${this.indexName}" (docIndex=${this.isDocumentIndex}, metric=${this.indexMetric}, dim=${this.indexDimension}, current=${nsCount})...`
      );

      // Document API allows 96 when embed/sparse_embed is declared, 1000 otherwise
      const BATCH_SIZE = this.isDocumentIndex ? 90 : 100;
      const sendSparse = this.indexMetric === 'dotproduct';

      for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const slice = chunks.slice(i, i + BATCH_SIZE);

        if (this.isDocumentIndex) {
          const documents = slice.map((c) => {
            const specs = findSpecs(c.brand, c.model);
            const docText = `${c.brand || ''} ${c.model || ''} ${c.variant || ''} ${specs?.body_type || c.body_type || ''} ${c.text}`;
            const values = this.embedText(docText, {
              ...specs,
              brand: c.brand || specs?.brand,
              model: c.model || specs?.model,
              body_type: specs?.body_type || c.body_type,
            });
            return this.buildDocumentPayload(c.chunk_id, docText, values, {
              motorcycle_id: c.motorcycle_id || '',
              brand: c.brand || '',
              model: c.model || '',
              body_type: specs?.body_type || c.body_type || 'Motorcycle',
              price: Number(specs?.ex_showroom_price_inr || 0),
              engine_cc: Number(specs?.engine_cc || 0),
              power_bhp: Number(specs?.power_bhp || 0),
              abs_dual: Boolean(specs?.abs_channels?.toLowerCase().includes('dual')),
            });
          });
          await idx.namespace(this.namespace).documents.upsert({ documents });
          upserted += documents.length;
        } else {
          const records = slice.map((c) => {
            const specs = findSpecs(c.brand, c.model);
            const docText = `${c.brand || ''} ${c.model || ''} ${c.variant || ''} ${specs?.body_type || c.body_type || ''} ${c.text}`;
            const values = this.embedText(docText, {
              ...specs,
              brand: c.brand || specs?.brand,
              model: c.model || specs?.model,
              body_type: specs?.body_type || c.body_type,
            });
            const rec: any = {
              id: c.chunk_id,
              values,
              metadata: {
                motorcycle_id: c.motorcycle_id || '',
                brand: c.brand || '',
                model: c.model || '',
                body_type: specs?.body_type || c.body_type || 'Motorcycle',
                price: Number(specs?.ex_showroom_price_inr || 0),
                engine_cc: Number(specs?.engine_cc || 0),
                power_bhp: Number(specs?.power_bhp || 0),
                abs_dual: Boolean(specs?.abs_channels?.toLowerCase().includes('dual')),
              },
            };
            if (sendSparse) {
              rec.sparseValues = buildSparseVector(docText);
            }
            return rec;
          });
          await idx.namespace(this.namespace).upsert({ records });
          upserted += records.length;
        }

        this.lastKnownRecordCount = Math.max(this.lastKnownRecordCount, upserted);
      }

      const statsAfter = await idx.describeIndexStats();
      this.lastKnownRecordCount = statsAfter.totalRecordCount || upserted;
      this.lastError = undefined;
      console.log(
        `Pinecone sync complete: ${upserted} records upserted (totalRecordCount=${this.lastKnownRecordCount}).`
      );
      return { total_record_count: this.lastKnownRecordCount, upserted };
    } catch (err: any) {
      this.lastError = err?.message || String(err);
      console.error('Pinecone sync failed:', this.lastError);
      throw err;
    } finally {
      this.syncInProgress = false;
    }
  }

  public async queryHybrid(
    query: string,
    filter: Record<string, any> | undefined,
    topK = 24,
    querySpecs?: EmbeddingSpecMeta
  ): Promise<string[]> {
    this.assertConfigured();
    await this.ensureIndexMetadata();
    const idx = this.getIndex();
    const vector = this.embedText(query, querySpecs);

    if (this.isDocumentIndex) {
      const scoreBy: any[] = [];
      if (this.denseFieldName) {
        scoreBy.push({ type: 'dense_vector', field: this.denseFieldName, values: vector });
      } else if (this.embedTextFieldName) {
        scoreBy.push({ type: 'embed', field: this.embedTextFieldName, query });
      } else if (this.fullTextFieldName) {
        scoreBy.push({ type: 'text', field: this.fullTextFieldName, query });
      } else {
        scoreBy.push({ type: 'text', field: 'chunk_text', query });
      }

      const searchOpts: any = {
        scoreBy,
        topK,
      };
      if (filter && Object.keys(filter).length > 0) {
        searchOpts.filter = filter;
      }

      try {
        const res = await idx.namespace(this.namespace).documents.search(searchOpts);
        return (res.matches || []).map((m: any) => m._id || m.id).filter(Boolean);
      } catch (err: any) {
        console.warn('Pinecone document search filtered retry:', err?.message || err);
        const retryRes = await idx.namespace(this.namespace).documents.search({
          scoreBy,
          topK,
        });
        return (retryRes.matches || []).map((m: any) => m._id || m.id).filter(Boolean);
      }
    }

    const queryParams: any = {
      vector,
      topK,
      includeMetadata: false,
    };
    if (filter && Object.keys(filter).length > 0) {
      queryParams.filter = filter;
    }
    if (this.indexMetric === 'dotproduct') {
      queryParams.sparseVector = buildSparseVector(query);
    }

    try {
      const res = await idx.namespace(this.namespace).query(queryParams);
      return (res.matches || []).map((m) => m.id).filter(Boolean);
    } catch (err: any) {
      // Retry once without metadata filter if filter excluded everything or failed schema, else throw
      console.warn('Pinecone filtered query retry:', err?.message || err);
      const retryParams: any = {
        vector,
        topK,
        includeMetadata: false,
      };
      if (this.indexMetric === 'dotproduct') {
        retryParams.sparseVector = buildSparseVector(query);
      }
      const retryRes = await idx.namespace(this.namespace).query(retryParams);
      return (retryRes.matches || []).map((m) => m.id).filter(Boolean);
    }
  }

  public async upsertChunks(
    items: Array<{
      id: string;
      text: string;
      metadata: Record<string, string | number | boolean>;
    }>
  ): Promise<number> {
    this.assertConfigured();
    if (items.length === 0) return 0;
    await this.ensureIndexMetadata();
    const idx = this.getIndex();
    const sendSparse = this.indexMetric === 'dotproduct';

    if (this.isDocumentIndex) {
      const documents = items.map((item) => {
        const vec = this.embedText(item.text);
        return this.buildDocumentPayload(item.id, item.text, vec, item.metadata);
      });
      await idx.namespace(this.namespace).documents.upsert({ documents });
      this.lastKnownRecordCount += documents.length;
      return documents.length;
    }

    const records = items.map((item) => {
      const vec = this.embedText(item.text);
      const rec: any = {
        id: item.id,
        values: vec,
        metadata: item.metadata,
      };
      if (sendSparse) {
        rec.sparseValues = buildSparseVector(item.text);
      }
      return rec;
    });

    await idx.namespace(this.namespace).upsert({ records });
    this.lastKnownRecordCount += records.length;
    return records.length;
  }

  public async refreshRecordCount(): Promise<number> {
    if (!this.isConfigured()) return 0;
    try {
      await this.ensureIndexMetadata();
      const idx = this.getIndex();
      const stats = await idx.describeIndexStats();
      this.lastKnownRecordCount = stats.totalRecordCount || 0;
      return this.lastKnownRecordCount;
    } catch {
      return this.lastKnownRecordCount;
    }
  }

  public getStatus(expectedChunks = 0): PineconeStatus {
    return {
      compulsory: true,
      configured: this.isConfigured(),
      index_name: this.indexName,
      namespace: this.namespace,
      metric: this.indexMetric,
      dimension: this.indexDimension,
      is_document_index: this.isDocumentIndex,
      dense_field: this.denseFieldName,
      schema_fields: this.schemaFields,
      total_record_count: this.lastKnownRecordCount,
      synced: expectedChunks > 0 ? this.lastKnownRecordCount >= expectedChunks : this.lastKnownRecordCount > 0,
      sync_in_progress: this.syncInProgress,
      ...(this.lastError ? { last_error: this.lastError } : {}),
    };
  }
}

export function fuseWithRRF(
  bm25Ids: string[],
  pineconeIds: string[],
  denseLocalIds: string[] = [],
  topN = 15
): string[] {
  const scores = new Map<string, number>();
  bm25Ids.forEach((id, rank) => {
    scores.set(id, (scores.get(id) || 0) + 1.0 / (60 + rank + 1));
  });
  pineconeIds.forEach((id, rank) => {
    scores.set(id, (scores.get(id) || 0) + 1.2 / (60 + rank + 1));
  });
  denseLocalIds.forEach((id, rank) => {
    scores.set(id, (scores.get(id) || 0) + 1.1 / (60 + rank + 1));
  });
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([id]) => id);
}
