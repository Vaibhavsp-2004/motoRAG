/**
 * Independent 1024-Dimensional Vector Embedding & Cosine Similarity Engine
 *
 * Operates completely independently of LLM agents and external API quotas/limits.
 * Produces deterministic, L2-normalized 1024-dim vectors matching the live Pinecone
 * index (`moto-rag`, metric: cosine, dimension: 1024) using three complementary subspaces:
 *   - Subspace 0 [0..511]   : Signed lexical unigrams/bigrams + motorcycle semantic synonyms
 *   - Subspace 1 [512..895] : Character 3-gram & 4-gram subword hashes (model codes & typos)
 *   - Subspace 2 [896..1023]: Structured specification, fairing, displacement & price features
 */

export const VECTOR_DIMENSION = 1024;

const LEXICAL_DIM = 512;
const SUBWORD_DIM = 384;
const STRUCT_OFFSET = LEXICAL_DIM + SUBWORD_DIM; // 896
const STRUCT_DIM = VECTOR_DIMENSION - STRUCT_OFFSET; // 128

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'with', 'that', 'this', 'from', 'into',
  'are', 'was', 'were', 'been', 'have', 'has', 'had', 'will', 'would', 'could',
  'should', 'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'can',
  'i', 'you', 'my', 'your', 'me', 'want', 'need', 'looking', 'best', 'good',
  'suggest', 'recommend', 'bike', 'bikes', 'motorcycle', 'motorcycles', 'ride',
  'riding', 'very', 'more', 'most', 'some', 'under', 'above', 'over', 'below',
]);

const DOMAIN_SYNONYMS: Record<string, string[]> = {
  faired: ['fairing', 'aerodynamic', 'supersport', 'sportbike', 'clipon', 'windscreen'],
  fairing: ['faired', 'supersport', 'aerodynamic', 'sportbike'],
  naked: ['unfaired', 'streetfighter', 'upright', 'street'],
  unfaired: ['naked', 'streetfighter', 'street'],
  streetfighter: ['naked', 'unfaired', 'agile', 'street'],
  track: ['circuit', 'cornering', 'leaning', 'apex', 'lap', 'supersport', 'race', 'quickshifter'],
  leaning: ['cornering', 'track', 'lean', 'apex', 'chassis'],
  cornering: ['track', 'leaning', 'apex', 'handling'],
  superbike: ['liter', 'track', 'faired', 'highpower', 'flagship'],
  supersport: ['faired', 'track', 'sport', 'clipon'],
  sport: ['faired', 'track', 'sporty', 'agile'],
  cruiser: ['retro', 'classic', 'relaxed', 'lowseat', 'torque', 'highway'],
  retro: ['classic', 'heritage', 'cruiser', 'roadster', 'thump'],
  classic: ['retro', 'cruiser', 'heritage', 'roadster'],
  adventure: ['offroad', 'trail', 'tourer', 'suspension', 'groundclearance', 'adv'],
  touring: ['highway', 'cruising', 'luggage', 'pillion', 'comfort', 'tourer'],
  commuter: ['mileage', 'daily', 'office', 'city', 'traffic', 'fueleconomy'],
  mileage: ['kmpl', 'fueleconomy', 'commuter', 'efficient'],
  scooter: ['cvt', 'gearless', 'underseat', 'floorboard', 'storage'],
  pillion: ['passenger', 'rear', 'comfort', 'seat', 'cushion'],
  twin: ['paralleltwin', 'vtwin', 'twincylinder'],
  inline4: ['inlinefour', 'fourcylinder', 'screamer'],
  triple: ['threecylinder', 'inline3'],
  lightweight: ['nimble', 'flickable', 'light', 'agile'],
  abs: ['braking', 'dualchannel', 'safety'],
};

export interface EmbeddingSpecMeta {
  brand?: string;
  model?: string;
  body_type?: string;
  ex_showroom_price_inr?: number;
  engine_cc?: number;
  power_bhp?: number;
  mileage_kmpl?: number;
  kerb_weight_kg?: number;
  seat_height_mm?: number;
  abs_channels?: string;
}

export interface EmbeddedChunkInput {
  chunk_id: string;
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  variant?: string;
  body_type?: string;
  youtube_url?: string;
  text: string;
}

export interface VectorSearchMatch {
  chunk_id: string;
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  body_type?: string;
  score: number;
  snippet: string;
}

export interface VectorEngineStats {
  ready: boolean;
  dimension: number;
  indexed_chunks: number;
  index_memory_mb: number;
  mode: string;
  independent_of_agents: boolean;
}

function fnv1a(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function addHashedFeature(
  vec: Float32Array,
  offset: number,
  span: number,
  key: string,
  weight: number
): void {
  const h1 = fnv1a(key, 2166136261);
  const h2 = fnv1a(key, 374761393);
  const idx = offset + (h1 % span);
  const sign = (h2 & 1) === 0 ? 1 : -1;
  vec[idx] += sign * weight;
}

function tokenizeNormalized(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/inline[-\s]?4/g, 'inline4')
    .replace(/inline\s*four/g, 'inline4')
    .replace(/dual[-\s]?channel/g, 'dualchannel')
    .replace(/low[-\s]?seat/g, 'lowseat')
    .replace(/off[-\s]?road/g, 'offroad');
  return cleaned.match(/[a-z0-9]+/g) || [];
}

function l2Normalize(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-12) {
    const inv = 1.0 / norm;
    for (let i = 0; i < vec.length; i++) {
      vec[i] *= inv;
    }
  } else {
    // Never emit an all-zero vector (Pinecone rejects all-zero dense vectors)
    vec[0] = 1.0;
  }
  return vec;
}

export class IndependentVectorEngine {
  private matrix: Float32Array = new Float32Array(0);
  private records: EmbeddedChunkInput[] = [];
  private recordIdToRow = new Map<string, number>();

  public embedText(text: string, specs?: EmbeddingSpecMeta): Float32Array {
    const vec = new Float32Array(VECTOR_DIMENSION);
    const rawTokens = tokenizeNormalized(text);
    const tokens = rawTokens.filter((t) => t.length > 1 && !STOP_WORDS.has(t));
    const activeTokens = tokens.length > 0 ? tokens : rawTokens;

    // Subspace 0: Weighted Lexical Unigrams, Bigrams & Semantic Synonyms
    const tf = new Map<string, number>();
    for (const tok of activeTokens) {
      tf.set(tok, (tf.get(tok) || 0) + 1);
    }

    for (const [tok, count] of tf.entries()) {
      const w = 1.0 + Math.log(count);
      addHashedFeature(vec, 0, LEXICAL_DIM, `u:${tok}`, w * 1.15);

      const syns = DOMAIN_SYNONYMS[tok];
      if (syns) {
        for (const s of syns) {
          addHashedFeature(vec, 0, LEXICAL_DIM, `u:${s}`, w * 0.45);
        }
      }
    }

    for (let i = 0; i < activeTokens.length - 1; i++) {
      const bg = `${activeTokens[i]}_${activeTokens[i + 1]}`;
      addHashedFeature(vec, 0, LEXICAL_DIM, `b:${bg}`, 0.9);
    }

    // Subspace 1: Character 3/4-gram subword signatures (captures model names, codes, typos)
    const compactTokens = activeTokens.slice(0, 64);
    for (const tok of compactTokens) {
      const padded = `^${tok}$`;
      if (padded.length >= 3) {
        for (let i = 0; i <= padded.length - 3; i++) {
          const g3 = padded.slice(i, i + 3);
          addHashedFeature(vec, LEXICAL_DIM, SUBWORD_DIM, `c3:${g3}`, 0.32);
        }
      }
      if (padded.length >= 4) {
        for (let i = 0; i <= padded.length - 4; i++) {
          const g4 = padded.slice(i, i + 4);
          addHashedFeature(vec, LEXICAL_DIM, SUBWORD_DIM, `c4:${g4}`, 0.28);
        }
      }
    }

    // Subspace 2: Structured Specification & Intent Attributes (128 dims)
    const qLow = text.toLowerCase();
    const bType = (specs?.body_type || '').toLowerCase();
    const brandLow = (specs?.brand || '').toLowerCase();
    const modelLow = (specs?.model || '').toLowerCase();

    if (brandLow) addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, `brand:${brandLow}`, 1.2);
    if (modelLow) addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, `model:${modelLow}`, 1.4);

    // Body type & fairing alignment anchors
    if (bType.includes('sport') || bType.includes('superbike') || /\b(faired|fairing|supersport|superbike|r15|rc 390|rs 457|panigale|ninja|rr 310|rsv4|daytona)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:sport_faired', 1.6);
    }
    if (bType.includes('naked') || bType.includes('street') || /\b(naked|unfaired|streetfighter|duke|z900|street triple|mt-15)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:naked_street', 1.6);
    }
    if (bType.includes('cruiser') || bType.includes('retro') || bType.includes('cafe') || /\b(cruiser|retro|classic|meteor|bullet|cb350)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:cruiser_retro', 1.6);
    }
    if (bType.includes('adventure') || bType.includes('tourer') || /\b(adventure|off-road|trail|himalayan|v-strom)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:adventure', 1.6);
    }
    if (bType.includes('commuter') || /\b(commuter|splendor|shine|platina|raider)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:commuter', 1.6);
    }
    if (bType.includes('scooter') || /\b(scooter|scooty|activa|jupiter|aerox|ntorq|access)\b/i.test(qLow)) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'cat:scooter', 1.6);
    }

    // Numeric continuous buckets for specs when available
    if (specs?.engine_cc && specs.engine_cc > 0) {
      const ccBucket = specs.engine_cc <= 160 ? 'small' : specs.engine_cc <= 450 ? 'mid' : specs.engine_cc <= 800 ? 'upper_mid' : 'liter';
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, `cc:${ccBucket}`, 0.9);
    }
    if (specs?.power_bhp && specs.power_bhp > 0) {
      const bhpBucket = specs.power_bhp < 20 ? 'entry' : specs.power_bhp < 50 ? 'perf' : specs.power_bhp < 120 ? 'high' : 'superbike';
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, `bhp:${bhpBucket}`, 0.9);
    }
    if (specs?.ex_showroom_price_inr && specs.ex_showroom_price_inr > 0) {
      const priceLakh = specs.ex_showroom_price_inr / 100000;
      const pBucket = priceLakh <= 1.5 ? 'budget' : priceLakh <= 3.5 ? 'mid' : priceLakh <= 10 ? 'premium' : 'exotic';
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, `price:${pBucket}`, 0.8);
    }
    if (specs?.abs_channels && specs.abs_channels.toLowerCase().includes('dual')) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'feat:dual_abs', 0.8);
    }
    if (specs?.seat_height_mm && specs.seat_height_mm <= 800) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'feat:low_seat', 0.8);
    }
    if (specs?.kerb_weight_kg && specs.kerb_weight_kg <= 175) {
      addHashedFeature(vec, STRUCT_OFFSET, STRUCT_DIM, 'feat:lightweight', 0.8);
    }

    return l2Normalize(vec);
  }

  public embedToArray(text: string, specs?: EmbeddingSpecMeta): number[] {
    const f = this.embedText(text, specs);
    const arr = new Array<number>(VECTOR_DIMENSION);
    for (let i = 0; i < VECTOR_DIMENSION; i++) {
      arr[i] = Number(f[i].toFixed(6));
    }
    return arr;
  }

  public cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
    const len = Math.min(a.length, b.length);
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < len; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 1e-12 ? dot / denom : 0;
  }

  public build(
    chunks: EmbeddedChunkInput[],
    findSpecs: (brand?: string, model?: string) => EmbeddingSpecMeta | undefined
  ): void {
    const n = chunks.length;
    this.records = chunks;
    this.matrix = new Float32Array(n * VECTOR_DIMENSION);
    this.recordIdToRow.clear();

    for (let i = 0; i < n; i++) {
      const c = chunks[i];
      const specs = findSpecs(c.brand, c.model);
      const docText = `${c.brand || ''} ${c.model || ''} ${c.variant || ''} ${specs?.body_type || c.body_type || ''} ${c.text}`;
      const vec = this.embedText(docText, {
        ...specs,
        brand: c.brand || specs?.brand,
        model: c.model || specs?.model,
        body_type: specs?.body_type || c.body_type,
      });
      this.matrix.set(vec, i * VECTOR_DIMENSION);
      this.recordIdToRow.set(c.chunk_id, i);
    }
  }

  public searchSimilar(
    query: string,
    topK = 24,
    querySpecs?: EmbeddingSpecMeta,
    filterFn?: (chunk: EmbeddedChunkInput) => boolean
  ): VectorSearchMatch[] {
    const n = this.records.length;
    if (n === 0) return [];

    const qVec = this.embedText(query, querySpecs);
    const scored: { row: number; score: number }[] = [];

    for (let row = 0; row < n; row++) {
      const rec = this.records[row];
      if (filterFn && !filterFn(rec)) continue;

      const base = row * VECTOR_DIMENSION;
      let dot = 0;
      for (let d = 0; d < VECTOR_DIMENSION; d++) {
        dot += qVec[d] * this.matrix[base + d];
      }
      scored.push({ row, score: dot });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((s) => {
      const r = this.records[s.row];
      return {
        chunk_id: r.chunk_id,
        motorcycle_id: r.motorcycle_id,
        brand: r.brand,
        model: r.model,
        body_type: r.body_type,
        score: Number(s.score.toFixed(5)),
        snippet: r.text,
      };
    });
  }

  public compareTexts(query: string, texts: string[]): Array<{ text: string; similarity: number }> {
    const qVec = this.embedText(query);
    return texts.map((t) => {
      const tVec = this.embedText(t);
      return {
        text: t,
        similarity: Number(this.cosineSimilarity(qVec, tVec).toFixed(5)),
      };
    });
  }

  public getStats(): VectorEngineStats {
    const bytes = this.matrix.byteLength;
    return {
      ready: this.records.length > 0,
      dimension: VECTOR_DIMENSION,
      indexed_chunks: this.records.length,
      index_memory_mb: Number((bytes / (1024 * 1024)).toFixed(2)),
      mode: 'independent-local-dense-1024d',
      independent_of_agents: true,
    };
  }
}

export const independentVectorEngine = new IndependentVectorEngine();
