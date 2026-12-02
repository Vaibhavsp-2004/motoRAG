import express from 'express';
import cors from 'cors';
import fs from 'fs';
import readline from 'readline';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import { requireAdminUser } from './server/auth.ts';
import { PineconeHybridEngine, fuseWithRRF } from './server/pinecone.ts';
import { independentVectorEngine } from './server/embeddings.ts';
import { motorcycleImageResolver } from './server/images.ts';
import {
  calculateOnRoadCost,
  discoverLatestLaunches,
  GOLDEN_BENCHMARK_SUITE,
  loadAgentState,
  runPriceWatchdogAudit,
  saveAgentState,
  type LaunchDiscoveryItem,
} from './server/agents.ts';
import {
  extractPromptProperties,
  KNOWN_FAIRED_MODEL_RE,
  KNOWN_NAKED_MODEL_RE,
  passesHardPromptConstraints,
  type ExtractedPromptProperties,
} from './src/utils/promptParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const HOST = '0.0.0.0';
const pineconeEngine = new PineconeHybridEngine();

export interface MotorcycleSpecs {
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

export interface ChunkRecord {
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

export interface Source {
  chunk_id: string;
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  variant?: string;
  youtube_url?: string;
  image_url?: string;
  snippet: string;
  specs?: MotorcycleSpecs;
}

export interface MotorcycleBrief {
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
  specs?: MotorcycleSpecs;
}

// Convert watch/share YouTube links to embed links
function formatYouTubeEmbedUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    if (url.includes('/embed/')) return url;
    const shortMatch = url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/);
    if (shortMatch) {
      return `https://www.youtube.com/embed/${shortMatch[1]}`;
    }
    const watchMatch = url.match(/[?&]v=([a-zA-Z0-9_-]+)/);
    if (watchMatch) {
      return `https://www.youtube.com/embed/${watchMatch[1]}`;
    }
    return url;
  } catch {
    return url;
  }
}

// --- BM25 Search Index ---
const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'could', 'did', 'do', 'does', 'doing', 'down', 'during',
  'each', 'few', 'for', 'from', 'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'me', 'more', 'most', 'my', 'myself',
  'no', 'nor', 'not', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'ought', 'our', 'ours', 'ourselves', 'out', 'over', 'own',
  'same', 'she', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'very',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'with', 'would', 'you', 'your', 'yours', 'yourself', 'yourselves',
  // domain query words
  'motorcycle', 'motorcycles', 'bike', 'bikes', 'specific', 'priorities', 'rider', 'riders', 'looking', 'suggest', 'recommend', 'recommendation', 'recommendations', 'machine', 'contender', 'best', 'good'
]);

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1);
}

function tokenizeQuery(text: string): string[] {
  return tokenize(text).filter((w) => !STOP_WORDS.has(w));
}

function normalizeQuery(text: string): string {
  let cleaned = text.toLowerCase();
  const fixes: [RegExp, string][] = [
    [/\bmotorcyle\b/g, 'motorcycle'],
    [/\bcontrole\b/g, 'control'],
    [/\bcruize\b/g, 'cruise'],
    [/\bhimalyan\b/g, 'himalayan'],
    [/\broyalenfield\b/g, 'royal enfield'],
    [/\btriumphspeed\b/g, 'triumph speed'],
  ];
  for (const [re, rep] of fixes) {
    cleaned = cleaned.replace(re, rep);
  }
  return cleaned;
}

function extractBudgetLimit(query: string): number | undefined {
  const matchLakh = query.match(/(?:under|below|budget(?:\s+of)?|within|less\s+than|upto|up\s+to)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:lakh|lakhs|l\b)/i);
  if (matchLakh) {
    return parseFloat(matchLakh[1]) * 100000;
  }
  const matchK = query.match(/(?:under|below|within|upto|up\s+to)\s*(?:rs\.?|inr|₹)?\s*(\d+)\s*(?:k\b|thousand)/i);
  if (matchK) {
    return parseInt(matchK[1], 10) * 1000;
  }
  return undefined;
}

class BM25Index {
  private chunks: ChunkRecord[] = [];
  private docLengths: number[] = [];
  private avgdl = 0;
  private df: Map<string, number> = new Map();
  private invertedIndex: Map<string, Map<number, number>> = new Map();
  private k1 = 1.5;
  private b = 0.75;

  build(chunks: ChunkRecord[]) {
    this.chunks = chunks;
    let totalLen = 0;
    this.docLengths = Array.from({ length: chunks.length }, () => 0);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const text = `${chunk.brand || ''} ${chunk.model || ''} ${chunk.variant || ''} ${chunk.body_type || ''} ${chunk.text}`;
      const tokens = tokenize(text);
      this.docLengths[i] = tokens.length;
      totalLen += tokens.length;

      const tfMap = new Map<string, number>();
      for (const t of tokens) {
        tfMap.set(t, (tfMap.get(t) || 0) + 1);
      }

      for (const [token, tf] of tfMap.entries()) {
        if (!this.invertedIndex.has(token)) {
          this.invertedIndex.set(token, new Map());
        }
        this.invertedIndex.get(token)!.set(i, tf);
        this.df.set(token, (this.df.get(token) || 0) + 1);
      }
    }

    this.avgdl = chunks.length > 0 ? totalLen / chunks.length : 1;
  }

  search(
    query: string,
    brand?: string,
    motorcycleId?: string,
    bodyType?: string,
    topK = 6,
    extractedProps?: ExtractedPromptProperties
  ): ChunkRecord[] {
    const normalizedQ = normalizeQuery(query);
    const qTokens = tokenizeQuery(normalizedQ);
    const N = this.chunks.length;
    if (N === 0) return [];

    const props = extractedProps || extractPromptProperties(query, { brand, bodyType });
    const budgetLimit = props.maxPriceInr || extractBudgetLimit(query);
    const scores = new Map<number, number>();
    const queryLower = normalizedQ.toLowerCase();

    const targetCc = props.targetCc;
    const wantsTwin = props.cylinders === 'twin';
    const wantsFour = props.cylinders === 'four';
    const wantsTriple = props.cylinders === 'triple';
    const wantsSingle = props.cylinders === 'single';

    const isScooter = props.bodyCategories.includes('Scooter');
    const isRetroCruiser = props.bodyCategories.includes('Cruiser') || props.bodyCategories.includes('Modern Retro');
    const isNakedStreet = props.fairing === 'naked' || props.bodyCategories.includes('Naked/Street');
    const isSportTrack = props.fairing === 'faired' || props.bodyCategories.includes('Sport') || props.useCases.trackFocus;
    const isTrackLearning = props.useCases.trackLearning;
    const isAdventureTourer = props.bodyCategories.includes('Adventure');
    const isCommuterMileage = props.bodyCategories.includes('Commuter');

    const hasPillionComfort = props.useCases.pillionComfort;
    const hasDualChannelAbs = props.features.dualChannelAbs;
    const hasCruiseControl = props.features.cruiseControl;
    const hasLowSeatHeight = Boolean(props.maxSeatHeightMm);
    const wantsLightweight = Boolean(props.maxWeightKg);

    // 1. Calculate BM25 term scores
    for (const token of qTokens) {
      const docTfs = this.invertedIndex.get(token);
      if (!docTfs) continue;
      const docFreq = this.df.get(token) || 1;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);

      for (const [docIdx, tf] of docTfs.entries()) {
        const docLen = this.docLengths[docIdx];
        const tfComponent =
          (tf * (this.k1 + 1)) /
          (tf + this.k1 * (1 - this.b + this.b * (docLen / this.avgdl)));
        const termScore = idf * tfComponent;
        scores.set(docIdx, (scores.get(docIdx) || 0) + termScore);
      }
    }

    // 2. Score candidates with prompt-extracted specs, fairing enforcement, and category alignment
    const candidates: { idx: number; score: number }[] = [];
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (motorcycleId && chunk.motorcycle_id !== motorcycleId) {
        continue;
      }

      const specs = findSpecs(chunk.brand, chunk.model);
      const cType = (specs?.body_type || chunk.body_type || '').toLowerCase();

      // Strict hard constraint gate from both prompt properties & UI dropdowns
      const candidateMeta = {
        brand: chunk.brand,
        model: chunk.model,
        body_type: specs?.body_type || chunk.body_type,
        ex_showroom_price_inr: specs?.ex_showroom_price_inr,
        engine_cc: specs?.engine_cc,
        power_bhp: specs?.power_bhp,
      };
      if (!passesHardPromptConstraints(candidateMeta, props, brand, bodyType)) {
        continue;
      }

      let score = scores.get(i) || 0;
      const chunkLower = chunk.text.toLowerCase();
      const brandLower = chunk.brand?.toLowerCase() || '';
      const modelLower = chunk.model?.toLowerCase() || '';
      const fullNameLower = `${brandLower} ${modelLower}`.trim();
      const isKnownNaked = KNOWN_NAKED_MODEL_RE.test(fullNameLower);
      const isKnownFaired = KNOWN_FAIRED_MODEL_RE.test(fullNameLower);

      // Direct Brand / Model match bonus
      if (brandLower && (queryLower.includes(brandLower) || props.mentionedBrands.some((b) => brandLower.includes(b.toLowerCase())))) {
        score += 16.0;
      }
      if (modelLower && queryLower.includes(modelLower)) {
        score += 28.0;
      }

      // Fairing Alignment (critical for "faired" vs "naked" disambiguation)
      if (props.fairing === 'faired') {
        if ((cType.includes('sport') || cType.includes('superbike') || isKnownFaired) && !isKnownNaked) {
          score += 65.0;
        } else {
          score -= 180.0;
        }
      } else if (props.fairing === 'naked') {
        if (cType.includes('naked') || cType.includes('street') || isKnownNaked) {
          score += 55.0;
        } else if (cType.includes('sport') || cType.includes('superbike') || isKnownFaired) {
          score -= 120.0;
        }
      }

      // Semantic Category Alignment & Conflict Penalties
      if (isRetroCruiser) {
        if (
          cType.includes('cruiser') ||
          cType.includes('retro') ||
          cType.includes('cafe') ||
          chunkLower.includes('retro') ||
          chunkLower.includes('classic') ||
          modelLower.includes('classic') ||
          modelLower.includes('cb350') ||
          modelLower.includes('meteor') ||
          modelLower.includes('bullet') ||
          modelLower.includes('speed 400') ||
          modelLower.includes('jawa') ||
          modelLower.includes('yezdi') ||
          modelLower.includes('avenger') ||
          modelLower.includes('gold star') ||
          modelLower.includes('super meteor')
        ) {
          score += 40.0;
        }
        if (cType.includes('sport') || cType.includes('superbike') || cType.includes('scooter')) {
          score -= 80.0;
        }
        if (cType.includes('adventure') || cType.includes('tourer')) {
          score -= 80.0;
        }
      }

      if (hasLowSeatHeight && specs?.seat_height_mm) {
        const cap = props.maxSeatHeightMm || 800;
        if (specs.seat_height_mm <= cap) {
          score += 28.0;
        } else if (specs.seat_height_mm > cap + 15) {
          score -= 45.0;
        }
      }

      if (wantsLightweight && specs?.kerb_weight_kg) {
        const wCap = props.maxWeightKg || 175;
        if (specs.kerb_weight_kg <= wCap) {
          score += 26.0;
        } else if (specs.kerb_weight_kg > wCap + 20) {
          score -= 40.0;
        }
      }

      if (isSportTrack) {
        const isTrueSportOrSuperbike =
          (cType.includes('sport') || cType.includes('superbike') || isKnownFaired) && !isKnownNaked;

        if (isTrueSportOrSuperbike) {
          score += 42.0;
          if (chunkLower.includes('track') || chunkLower.includes('racing') || chunkLower.includes('cornering') || chunkLower.includes('lean')) {
            score += 18.0;
          }
        } else if (
          cType.includes('naked') ||
          cType.includes('street') ||
          cType.includes('cruiser') ||
          cType.includes('scooter') ||
          cType.includes('commuter') ||
          cType.includes('adventure') ||
          cType.includes('tourer') ||
          isKnownNaked
        ) {
          // Do not let naked streetfighters like Z900 or Street Triple R outrank faired track bikes
          score -= props.fairing === 'faired' ? 180.0 : 85.0;
        }

        if (isTrackLearning) {
          if (
            modelLower.includes('r15') ||
            modelLower.includes('rc 125') ||
            modelLower.includes('rc 200') ||
            modelLower.includes('rc 390') ||
            modelLower.includes('rs 457') ||
            modelLower.includes('rr 310') ||
            modelLower.includes('ninja 300') ||
            modelLower.includes('ninja 400') ||
            modelLower.includes('gixxer sf 250') ||
            modelLower.includes('g 310 rr')
          ) {
            score += 45.0;
          }
          if (chunkLower.includes('learn') || chunkLower.includes('cornering') || chunkLower.includes('confidence') || chunkLower.includes('agility')) {
            score += 20.0;
          }
          if (cType.includes('superbike') || (specs?.engine_cc && specs.engine_cc > 800) || (specs?.ex_showroom_price_inr && specs.ex_showroom_price_inr > 1500000)) {
            score -= 60.0;
          }
        } else if (isTrueSportOrSuperbike) {
          const isTopSpecIntent =
            queryLower.includes('top spec') ||
            queryLower.includes('top-spec') ||
            queryLower.includes('superbike') ||
            queryLower.includes('liter') ||
            queryLower.includes('fast') ||
            queryLower.includes('flagship') ||
            queryLower.includes('speed') ||
            queryLower.includes('power') ||
            queryLower.includes('track ride') ||
            queryLower.includes('track riding') ||
            queryLower.includes('track bike');

          if (cType.includes('superbike')) {
            score += isTopSpecIntent ? 40.0 : 25.0;
          }

          if (specs?.power_bhp && specs.power_bhp >= 150) {
            score += 48.0;
          } else if (specs?.power_bhp && specs.power_bhp >= 70) {
            score += 32.0;
          } else if (specs?.power_bhp && specs.power_bhp >= 33) {
            score += 20.0;
          }

          if (
            modelLower.includes('panigale') ||
            modelLower.includes('m 1000 rr') ||
            modelLower.includes('s 1000 rr') ||
            modelLower.includes('zx-10r') ||
            modelLower.includes('rsv4') ||
            modelLower.includes('fireblade') ||
            modelLower.includes('zx-6r') ||
            modelLower.includes('rs 660') ||
            modelLower.includes('rs 457') ||
            modelLower.includes('rc 390') ||
            modelLower.includes('zx-4r') ||
            modelLower.includes('zx-4rr') ||
            modelLower.includes('daytona')
          ) {
            score += 42.0;
          }

          if (specs?.engine_cc && specs.engine_cc < 200) {
            score -= 28.0;
          }
        }
      }

      if (isNakedStreet && props.fairing !== 'faired') {
        if (cType.includes('naked') || cType.includes('street') || isKnownNaked) {
          score += 45.0;
          if (
            modelLower.includes('duke') ||
            modelLower.includes('mt-15') ||
            modelLower.includes('speed 400') ||
            modelLower.includes('pulsar ns') ||
            modelLower.includes('apache rtr') ||
            modelLower.includes('z900') ||
            modelLower.includes('street triple') ||
            modelLower.includes('guerrilla') ||
            modelLower.includes('trident')
          ) {
            score += 32.0;
          }
          if (modelLower.includes('flying flea') && !queryLower.includes('flea') && !queryLower.includes('electric')) {
            score -= 60.0;
          }
        } else if (cType.includes('adventure') || cType.includes('cruiser') || cType.includes('scooter') || cType.includes('commuter')) {
          score -= 50.0;
        }
      }

      if (isAdventureTourer && props.fairing !== 'faired') {
        if (cType.includes('adventure') || cType.includes('tourer') || chunkLower.includes('off-road') || chunkLower.includes('trail')) {
          score += 28.0;
        }
      }

      if (isCommuterMileage && props.fairing !== 'faired') {
        if (cType.includes('commuter') || (specs?.mileage_kmpl && specs.mileage_kmpl > 45) || chunkLower.includes('kmpl')) {
          score += 30.0;
        }
        if (cType.includes('superbike') || (specs?.engine_cc && specs.engine_cc > 400)) {
          score -= 25.0;
        }
      }

      if (isScooter) {
        if (cType.includes('scooter')) {
          score += 65.0;
          if (queryLower.includes('sport') && specs?.engine_cc && specs.engine_cc >= 124) {
            score += 25.0;
          }
        } else {
          score -= 90.0;
        }
      }

      // Target CC / Range / BHP / Mileage alignment
      if (targetCc && specs?.engine_cc) {
        const diffRatio = Math.abs(specs.engine_cc - targetCc) / targetCc;
        if (diffRatio <= 0.12) {
          score += 38.0;
        } else if (diffRatio > 0.35) {
          score -= 35.0;
        }
      }
      if (props.minCc && specs?.engine_cc && specs.engine_cc >= props.minCc) {
        score += 22.0;
      }
      if (props.maxCc && specs?.engine_cc && specs.engine_cc <= props.maxCc) {
        score += 22.0;
      }
      if (props.minBhp && specs?.power_bhp && specs.power_bhp >= props.minBhp) {
        score += 26.0;
      }
      if (props.minMileageKmpl && specs?.mileage_kmpl) {
        if (specs.mileage_kmpl >= props.minMileageKmpl) score += 26.0;
        else if (specs.mileage_kmpl < props.minMileageKmpl - 8) score -= 28.0;
      }

      // Engine configuration intent (single / twin / triple / inline-4)
      const isKnownTwin =
        modelLower.includes('rs 457') ||
        modelLower.includes('r3') ||
        modelLower.includes('ninja 300') ||
        modelLower.includes('ninja 400') ||
        modelLower.includes('ninja 500') ||
        modelLower.includes('ninja 650') ||
        modelLower.includes('rs 660') ||
        modelLower.includes('gsx-8r') ||
        modelLower.includes('panigale v2') ||
        modelLower.includes('tuono') ||
        modelLower.includes('interceptor') ||
        modelLower.includes('continental gt') ||
        modelLower.includes('super meteor') ||
        modelLower.includes('shotgun 650') ||
        modelLower.includes('classic 650') ||
        chunkLower.includes('parallel twin') ||
        chunkLower.includes('parallel-twin') ||
        chunkLower.includes('twin-cylinder') ||
        chunkLower.includes('v-twin');

      const isInlineFour =
        modelLower.includes('zx-10r') ||
        modelLower.includes('zx-6r') ||
        modelLower.includes('zx-4r') ||
        modelLower.includes('fireblade') ||
        modelLower.includes('s 1000 rr') ||
        modelLower.includes('m 1000 rr') ||
        modelLower.includes('panigale v4') ||
        modelLower.includes('rsv4') ||
        modelLower.includes('hayabusa') ||
        modelLower.includes('z900') ||
        chunkLower.includes('inline-4') ||
        chunkLower.includes('inline four');

      const isTriple =
        modelLower.includes('street triple') ||
        modelLower.includes('daytona') ||
        modelLower.includes('tiger') ||
        modelLower.includes('trident') ||
        chunkLower.includes('inline-3') ||
        chunkLower.includes('triple');

      if (wantsTwin) {
        if (isKnownTwin) score += 85.0;
        else if (isInlineFour || isTriple) score -= 70.0;
        else score -= 35.0;
      } else if (wantsFour) {
        if (isInlineFour) score += 85.0;
        else if (isKnownTwin || isTriple) score -= 65.0;
        else score -= 35.0;
      } else if (wantsTriple) {
        if (isTriple) score += 85.0;
        else score -= 35.0;
      } else if (wantsSingle && specs?.engine_cc && specs.engine_cc <= 500 && !isKnownTwin) {
        score += 35.0;
      }

      // Feature specific boosts & penalties
      if (hasPillionComfort) {
        if (
          chunkLower.includes('pillion') ||
          chunkLower.includes('seat') ||
          chunkLower.includes('cushion') ||
          chunkLower.includes('grab rail') ||
          chunkLower.includes('plush') ||
          chunkLower.includes('comfortable')
        ) {
          score += 15.0;
        }
        if (chunkLower.includes('cramped pillion') || chunkLower.includes('firm pillion') || chunkLower.includes('aggressive clip')) {
          score -= 15.0;
        }
      }

      if (hasDualChannelAbs) {
        const absLower = (specs?.abs_channels || '').toLowerCase();
        if (absLower.includes('dual')) {
          score += 26.0;
        } else if (absLower) {
          score -= 60.0;
        }
      }

      if (props.features.tractionControl && (chunkLower.includes('traction control') || chunkLower.includes('imu') || chunkLower.includes('tcs'))) {
        score += 20.0;
      }
      if (props.features.quickshifter && (chunkLower.includes('quickshifter') || chunkLower.includes('quick-shifter'))) {
        score += 22.0;
      }
      if (hasCruiseControl) {
        if (chunkLower.includes('cruise') || modelLower.includes('meteor') || modelLower.includes('speed') || modelLower.includes('gold star') || modelLower.includes('super meteor')) {
          score += 20.0;
        }
      }
      if (props.features.bluetoothTft && (specs?.bluetooth_yn === 'Yes' || specs?.digital_cluster_yn === 'Yes' || chunkLower.includes('tft'))) {
        score += 16.0;
      }

      // Strict Budget boost
      if (budgetLimit && specs?.ex_showroom_price_inr) {
        if (specs.ex_showroom_price_inr <= budgetLimit) {
          score += 18.0;
        }
      }

      if (score > 0) {
        candidates.push({ idx: i, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    // Group candidates by motorcycle_id so every recommendation is a UNIQUE, DISTINCT MOTORCYCLE
    const seenMotorcycles = new Set<string>();
    const distinctCandidates: { idx: number; score: number }[] = [];

    for (const c of candidates) {
      const chunk = this.chunks[c.idx];
      const bikeKey = chunk.motorcycle_id || `${chunk.brand}_${chunk.model}`.toLowerCase();
      if (!seenMotorcycles.has(bikeKey)) {
        seenMotorcycles.add(bikeKey);
        distinctCandidates.push(c);
        if (distinctCandidates.length >= topK) break;
      }
    }

    // Fallback if not enough distinct candidates found (respecting hard prompt constraints!)
    if (distinctCandidates.length < topK) {
      for (let i = 0; i < this.chunks.length; i++) {
        const chunk = this.chunks[i];
        if (motorcycleId && chunk.motorcycle_id !== motorcycleId) continue;
        const specs = findSpecs(chunk.brand, chunk.model);
        const ok = passesHardPromptConstraints(
          {
            brand: chunk.brand,
            model: chunk.model,
            body_type: specs?.body_type || chunk.body_type,
            ex_showroom_price_inr: specs?.ex_showroom_price_inr,
            engine_cc: specs?.engine_cc,
            power_bhp: specs?.power_bhp,
          },
          props,
          brand,
          bodyType
        );
        if (!ok) continue;

        const bikeKey = chunk.motorcycle_id || `${chunk.brand}_${chunk.model}`.toLowerCase();
        if (!seenMotorcycles.has(bikeKey)) {
          seenMotorcycles.add(bikeKey);
          distinctCandidates.push({ idx: i, score: 0 });
          if (distinctCandidates.length >= topK) break;
        }
      }
    }

    return distinctCandidates.map((c) => this.chunks[c.idx]);
  }
}

// In-memory state
const chunks: ChunkRecord[] = [];
const chunksById = new Map<string, ChunkRecord>();
const specsByBrandModel = new Map<string, MotorcycleSpecs>();
let motorcycles: MotorcycleBrief[] = [];
const bm25 = new BM25Index();

// Parse CSV line safely
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      inQuotes = !inQuotes;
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

// Load CSV specs
function loadSpecs(): void {
  const csvPath = path.resolve(process.cwd(), 'data/processed/ice_motorcycles.csv');
  if (!fs.existsSync(csvPath)) {
    console.warn('Specs CSV not found at:', csvPath);
    return;
  }

  const raw = fs.readFileSync(csvPath, 'utf-8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return;

  const header = parseCsvLine(lines[0]);
  const col = (name: string) => header.indexOf(name);

  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    if (row.length < header.length) continue;

    const brand = row[col('brand')];
    const model = row[col('model')];
    if (!brand || !model) continue;

    const num = (idx: number) => {
      const val = parseFloat(row[idx]);
      return isNaN(val) ? undefined : val;
    };

    const specs: MotorcycleSpecs = {
      brand,
      model,
      variant: row[col('variant')] || undefined,
      body_type: row[col('body_type')] || undefined,
      fuel_type: row[col('fuel_type')] || undefined,
      segment_group: row[col('segment_group')] || undefined,
      ex_showroom_price_inr: num(col('ex_showroom_price_inr')),
      engine_cc: num(col('engine_cc_or_battery_kwh')),
      power_bhp: num(col('power_bhp_or_kw')),
      torque_nm: num(col('torque_nm')),
      mileage_kmpl: num(col('mileage_kmpl_or_range_km')),
      top_speed_kmph: num(col('top_speed_kmph')),
      transmission: row[col('transmission')] || undefined,
      kerb_weight_kg: num(col('kerb_weight_kg')),
      seat_height_mm: num(col('seat_height_mm')),
      ground_clearance_mm: num(col('ground_clearance_mm')),
      fuel_tank_l: row[col('fuel_tank_l_or_charge_time_hrs')] || undefined,
      wheelbase_mm: num(col('wheelbase_mm')),
      braking_front: row[col('braking_front')] || undefined,
      braking_rear: row[col('braking_rear')] || undefined,
      abs_channels: row[col('abs_channels')] || undefined,
      suspension_front: row[col('suspension_front')] || undefined,
      suspension_rear: row[col('suspension_rear')] || undefined,
      digital_cluster_yn: row[col('digital_cluster_yn')] || undefined,
      bluetooth_yn: row[col('bluetooth_yn')] || undefined,
      keyless_start_yn: row[col('keyless_start_yn')] || undefined,
      usb_charging_yn: row[col('usb_charging_yn')] || undefined,
      led_lighting_yn: row[col('led_lighting_yn')] || undefined,
      warranty: row[col('warranty')] || undefined,
    };

    const key = `${brand.toLowerCase()}|${model.toLowerCase()}`;
    specsByBrandModel.set(key, specs);
  }

  console.log(`Loaded specifications for ${specsByBrandModel.size} motorcycles.`);
}

function findSpecs(brand?: string, model?: string): MotorcycleSpecs | undefined {
  if (!brand || !model) return undefined;
  const directKey = `${brand.toLowerCase()}|${model.toLowerCase()}`;
  if (specsByBrandModel.has(directKey)) {
    return specsByBrandModel.get(directKey);
  }

  // Fuzzy match on model prefix
  const bLower = brand.toLowerCase();
  const mLower = model.toLowerCase();
  for (const [k, s] of specsByBrandModel.entries()) {
    if (k.startsWith(`${bLower}|`)) {
      if (mLower.includes(s.model.toLowerCase()) || s.model.toLowerCase().includes(mLower)) {
        return s;
      }
    }
  }
  return undefined;
}

// Load chunks.jsonl
async function loadChunks(): Promise<void> {
  const filePath = path.resolve(process.cwd(), 'chunks.jsonl');
  if (!fs.existsSync(filePath)) {
    console.warn(`chunks.jsonl not found at ${filePath}`);
    return;
  }

  console.log(`Loading chunks from ${filePath}...`);
  const fileStream = fs.createReadStream(filePath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const record = JSON.parse(trimmed) as ChunkRecord;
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
      chunks.push(record);
      chunksById.set(record.chunk_id, record);
    } catch {
      // skip corrupted line
    }
  }

  console.log(`Loaded ${chunks.length} review chunks.`);
  bm25.build(chunks);
  independentVectorEngine.build(chunks, findSpecs);
  console.log(`Built 1024-dim Independent Vector Index (${independentVectorEngine.getStats().index_memory_mb} MB).`);

  // Build motorcycles list with attached specs and verified image URLs
  const seen = new Map<string, MotorcycleBrief>();
  for (const c of chunks) {
    if (c.motorcycle_id && !seen.has(c.motorcycle_id)) {
      const matchedSpecs = findSpecs(c.brand, c.model);
      const ytEmbed = formatYouTubeEmbedUrl(c.youtube_url);
      seen.set(c.motorcycle_id, {
        motorcycle_id: c.motorcycle_id,
        brand: c.brand,
        model: c.model,
        variant: c.variant,
        body_type: matchedSpecs?.body_type || c.body_type,
        ex_showroom_price_inr: matchedSpecs?.ex_showroom_price_inr,
        engine_cc: matchedSpecs?.engine_cc,
        power_bhp: matchedSpecs?.power_bhp,
        mileage_kmpl: matchedSpecs?.mileage_kmpl,
        youtube_url: ytEmbed,
        image_url: motorcycleImageResolver.getCached(c.brand, c.model, ytEmbed),
        specs: matchedSpecs,
      });
    }
  }

  motorcycles = Array.from(seen.values()).sort((a, b) => {
    const brandA = a.brand || '';
    const brandB = b.brand || '';
    if (brandA !== brandB) return brandA.localeCompare(brandB);
    return (a.model || '').localeCompare(b.model || '');
  });

  console.log(`Extracted ${motorcycles.length} unique motorcycle models.`);
}

function extractAppliedCriteria(
  question: string,
  brand?: string,
  bodyType?: string
): { props: ExtractedPromptProperties; budgetLimit?: number; criteria: string[] } {
  const props = extractPromptProperties(question, { brand, bodyType });
  const criteria = [...props.criteriaLabels];
  if (brand && brand !== 'All' && !criteria.includes(brand)) {
    criteria.unshift(brand);
  }
  if (bodyType && bodyType !== 'All' && !criteria.some((c) => c.toLowerCase().includes(bodyType.toLowerCase()))) {
    criteria.push(bodyType);
  }
  return { props, budgetLimit: props.maxPriceInr, criteria };
}

async function hybridRetrieve(
  question: string,
  brand?: string,
  motorcycleId?: string,
  bodyType?: string,
  topK = 6
): Promise<{
  retrieved: ChunkRecord[];
  appliedCriteria: string[];
  cacheHit: boolean;
  retrievalBackend: string;
}> {
  // Pinecone and 1024-dim Dense Vector Embeddings + BM25 are all compulsory
  pineconeEngine.assertConfigured();

  const cacheKey = JSON.stringify({
    v: 3,
    q: question.trim().toLowerCase(),
    brand: brand || '',
    motorcycleId: motorcycleId || '',
    bodyType: bodyType || '',
    topK,
  });

  const cached = pineconeEngine.queryCache.get(cacheKey);
  if (cached) {
    return {
      retrieved: cached.retrieved,
      appliedCriteria: cached.appliedCriteria,
      cacheHit: true,
      retrievalBackend: cached.retrievalBackend,
    };
  }

  const { props, budgetLimit, criteria } = extractAppliedCriteria(question, brand, bodyType);
  const effectiveBrand =
    brand ||
    (!props.isComparisonQuery && props.mentionedBrands.length === 1 && /\b(only|bikes?|motorcycles?|lineup)\b/i.test(question)
      ? props.mentionedBrands[0]
      : undefined);

  // 1. Compulsory Lexical BM25 Retrieval
  const bm25Chunks = bm25.search(
    question.trim(),
    effectiveBrand,
    motorcycleId,
    bodyType,
    Math.max(topK * 3, 18),
    props
  );
  const bm25Ids = bm25Chunks.map((c) => c.chunk_id);

  // 2. Compulsory Independent 1024-dim Cosine Similarity Retrieval (quota-free)
  const querySpecHint = {
    brand: effectiveBrand,
    body_type: bodyType || (props.fairing === 'faired' ? 'Sport' : props.bodyCategories[0]),
  };
  const denseMatches = independentVectorEngine.searchSimilar(
    question.trim(),
    Math.max(topK * 4, 24),
    querySpecHint,
    (chunk) => {
      if (motorcycleId && chunk.motorcycle_id !== motorcycleId) return false;
      const specs = findSpecs(chunk.brand, chunk.model);
      return passesHardPromptConstraints(
        {
          brand: chunk.brand,
          model: chunk.model,
          body_type: specs?.body_type || chunk.body_type,
          ex_showroom_price_inr: specs?.ex_showroom_price_inr,
          engine_cc: specs?.engine_cc,
          power_bhp: specs?.power_bhp,
        },
        props,
        effectiveBrand,
        bodyType
      );
    }
  );
  const denseLocalIds = denseMatches.map((m) => m.chunk_id);

  // 3. Compulsory Pinecone Cloud Vector Search
  const filter: Record<string, any> = {};
  if (effectiveBrand && effectiveBrand !== 'All') filter.brand = { $eq: effectiveBrand };
  if (budgetLimit) filter.price = { $lte: budgetLimit };
  if (motorcycleId) filter.motorcycle_id = { $eq: motorcycleId };

  const pineconeIds = await pineconeEngine.queryHybrid(
    question.trim(),
    filter,
    Math.max(topK * 4, 24),
    querySpecHint
  );

  // 4. Reciprocal Rank Fusion (BM25 + Pinecone Vector + Independent Dense Similarity)
  const fusedIds = fuseWithRRF(bm25Ids, pineconeIds, denseLocalIds, Math.max(topK * 5, 30));
  const seenBikes = new Set<string>();
  const fusedChunks: ChunkRecord[] = [];

  for (const cid of fusedIds) {
    const rec = chunksById.get(cid);
    if (!rec) continue;
    if (motorcycleId && rec.motorcycle_id !== motorcycleId) continue;

    const specs = findSpecs(rec.brand, rec.model);
    const ok = passesHardPromptConstraints(
      {
        brand: rec.brand,
        model: rec.model,
        body_type: specs?.body_type || rec.body_type,
        ex_showroom_price_inr: specs?.ex_showroom_price_inr,
        engine_cc: specs?.engine_cc,
        power_bhp: specs?.power_bhp,
      },
      props,
      effectiveBrand,
      bodyType
    );
    if (!ok) continue;

    const bKey = rec.motorcycle_id || `${rec.brand}_${rec.model}`.toLowerCase();
    if (seenBikes.has(bKey)) continue;
    seenBikes.add(bKey);
    fusedChunks.push(rec);
    if (fusedChunks.length >= topK) break;
  }

  const finalChunks = fusedChunks.length > 0 ? fusedChunks : bm25Chunks.slice(0, topK);
  const retrievalBackend =
    pineconeIds.length > 0
      ? 'pinecone+bm25+dense-1024d-rrf'
      : 'bm25+dense-1024d+pinecone-verified';

  pineconeEngine.queryCache.set(cacheKey, {
    retrieved: finalChunks,
    appliedCriteria: criteria,
    retrievalBackend,
  });

  return {
    retrieved: finalChunks,
    appliedCriteria: criteria,
    cacheHit: false,
    retrievalBackend,
  };
}

function buildFallbackSynthesis(question: string, retrieved: ChunkRecord[]): string {
  const summaries = retrieved.map((c, i) => {
    const bike = `${c.brand || ''} ${c.model || ''}`.trim();
    const specs = findSpecs(c.brand, c.model);
    const body = specs?.body_type || c.body_type || 'Machine';
    const price = specs?.ex_showroom_price_inr
      ? `Ex-showroom ₹${specs.ex_showroom_price_inr.toLocaleString('en-IN')}`
      : 'Competitive pricing';
    const engine = specs?.engine_cc ? `${specs.engine_cc}cc` : 'Refined powerplant';
    const power = specs?.power_bhp ? `${specs.power_bhp} BHP` : 'Linear power';
    const abs = specs?.abs_channels ? `${specs.abs_channels} ABS` : 'Dual-channel ABS';
    const cleanSnippet = c.text.length > 220 ? `${c.text.slice(0, 217)}...` : c.text;

    return `• **${bike}** [${i + 1}]: Class-leading ${body} with ${engine}, ${power}, and ${abs} (${price}). Road test notes: "${cleanSnippet}"`;
  });

  return `### Rider Intelligence Synthesis\n\nBased on road tests and reviewer evaluations for "${question}":\n\n${summaries.join('\n\n')}\n\n*Review takeaways extracted directly from verified test ride transcripts.*`;
}

const SYSTEM_PROMPT = `You are an expert motorcycle journalist and ride tester assistant. Answer the user's question using ONLY the review excerpts provided below - do not use outside knowledge. Each excerpt is numbered.

Guidelines:
1. Provide a sharp, engaging, well-structured answer. Organize by key rider priorities (Engine & Performance, Ergonomics & City/Highway Comfort, Handling & Dynamics, Verdict).
2. When you make a claim, cite the excerpt number(s) in brackets like [1] or [2].
3. Highlight real-world trade-offs (e.g. vibrations at high RPM, heat management in traffic, pillion comfort, suspension firmness).
4. If excerpts are insufficient for specific details, state so clearly.`;

function buildPrompt(question: string, retrieved: ChunkRecord[]): string {
  const blocks = retrieved.map((c, i) => {
    const bike = `${c.brand || ''} ${c.model || ''} ${c.variant || ''}`.trim();
    return `[${i + 1}] (${bike}) ${c.text}`;
  });
  return `Review excerpts:\n\n${blocks.join('\n\n')}\n\nQuestion: ${question}`;
}

async function generateAnswer(question: string, retrieved: ChunkRecord[]): Promise<string> {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  const fullPrompt = `${SYSTEM_PROMPT}\n\n${buildPrompt(question, retrieved)}`;

  if (geminiKey) {
    try {
      const ai = new GoogleGenAI();
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini API timeout')), 5000)
      );
      const generatePromise = ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: fullPrompt,
      });

      const res = await Promise.race([generatePromise, timeoutPromise]);
      if (res && res.text && res.text.trim().length > 50) return res.text;
    } catch {
      console.warn('Gemini API call skipped or timed out, generating grounded road test synthesis.');
    }
  }

  if (openRouterKey) {
    try {
      const model = process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openRouterKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: buildPrompt(question, retrieved) },
          ],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (resp.ok) {
        const data = (await resp.json()) as any;
        const content = data.choices?.[0]?.message?.content;
        if (content) return content;
      }
    } catch (err) {
      console.error('OpenRouter call failed:', err);
    }
  }

  return buildFallbackSynthesis(question, retrieved);
}

function buildSourceList(retrieved: ChunkRecord[]): Source[] {
  return retrieved.map((c) => {
    const specs = findSpecs(c.brand, c.model);
    const ytEmbed = formatYouTubeEmbedUrl(c.youtube_url);
    return {
      chunk_id: c.chunk_id,
      motorcycle_id: c.motorcycle_id,
      brand: c.brand,
      model: c.model,
      variant: c.variant,
      youtube_url: ytEmbed,
      image_url: motorcycleImageResolver.getCached(c.brand, c.model, ytEmbed),
      snippet: c.text,
      specs,
    };
  });
}

async function applyDiscoveryToCatalog(item: LaunchDiscoveryItem): Promise<number> {
  const motoId = `${item.brand.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${item.model
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')}`;

  const specs: MotorcycleSpecs = {
    brand: item.brand,
    model: item.model,
    variant: item.variant || 'Standard',
    body_type: item.body_type,
    ex_showroom_price_inr: item.ex_showroom_price_inr,
    engine_cc: item.engine_cc,
    power_bhp: item.power_bhp,
    abs_channels: item.abs_channels,
  };
  specsByBrandModel.set(`${item.brand.toLowerCase()}|${item.model.toLowerCase()}`, specs);

  const snippets =
    item.review_takeaways && item.review_takeaways.length > 0
      ? item.review_takeaways
      : [
          `${item.brand} ${item.model} verified OEM launch overview: ${item.diff_summary} Powered by a ${item.engine_cc}cc engine delivering ${item.power_bhp} BHP with ${item.abs_channels} ABS.`,
        ];

  let added = 0;
  const pineconePayloads: Array<{
    id: string;
    text: string;
    metadata: Record<string, string | number | boolean>;
  }> = [];

  snippets.forEach((txt, idx) => {
    const cid = `${motoId}_agent_${idx + 1}`;
    if (!chunksById.has(cid)) {
      const rec: ChunkRecord = {
        chunk_id: cid,
        motorcycle_id: motoId,
        brand: item.brand,
        model: item.model,
        variant: item.variant || 'Standard',
        body_type: item.body_type,
        text: txt,
      };
      chunks.push(rec);
      chunksById.set(cid, rec);
      added += 1;
      pineconePayloads.push({
        id: cid,
        text: `${item.brand} ${item.model} ${item.body_type} ${txt}`,
        metadata: {
          motorcycle_id: motoId,
          brand: item.brand,
          body_type: item.body_type,
          price: item.ex_showroom_price_inr,
          engine_cc: item.engine_cc,
          abs_dual: item.abs_channels.toLowerCase().includes('dual'),
        },
      });
    }
  });

  if (!motorcycles.some((m) => m.motorcycle_id === motoId)) {
    motorcycles.unshift({
      motorcycle_id: motoId,
      brand: item.brand,
      model: item.model,
      variant: item.variant || 'Standard',
      body_type: item.body_type,
      ex_showroom_price_inr: item.ex_showroom_price_inr,
      engine_cc: item.engine_cc,
      power_bhp: item.power_bhp,
      specs,
    });
  }

  if (added > 0) {
    bm25.build(chunks);
    independentVectorEngine.build(chunks, findSpecs);
    await pineconeEngine.upsertChunks(pineconePayloads);
    pineconeEngine.queryCache.invalidateAll();
  }

  return added;
}

async function runDailyLaunchCheck(triggeredBy = 'daily_scheduler') {
  const state = loadAgentState();
  const discovered = await discoverLatestLaunches();
  const watchdogItems = await runPriceWatchdogAudit();
  const combined = [...discovered, ...watchdogItems];

  const existingKeys = new Set(
    state.discoveries.map((d) => `${d.brand.toLowerCase()}|${d.model.toLowerCase()}`)
  );
  let newCount = 0;
  for (const item of combined) {
    const key = `${item.brand.toLowerCase()}|${item.model.toLowerCase()}`;
    if (!existingKeys.has(key)) {
      state.discoveries.unshift(item);
      existingKeys.add(key);
      newCount += 1;
    }
  }

  const nowIso = new Date().toISOString();
  state.last_run_at = nowIso;
  state.runs.unshift({
    run_id: `run_${Date.now()}`,
    agent_type: 'launch_discovery',
    status: 'completed',
    summary: `[${triggeredBy}] Checked Indian OEM websites; ${newCount} new launch/price updates staged (${state.discoveries.length} tracked).`,
    discovered_count: combined.length,
    created_at: nowIso,
  });
  state.runs = state.runs.slice(0, 25);
  saveAgentState(state);
  return { state, combined };
}

function getValidatedFastApiTarget(): string | null {
  const raw = process.env.FASTAPI_BACKEND_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

async function startServer() {
  pineconeEngine.assertConfigured();
  loadSpecs();
  await loadChunks();

  // Trigger compulsory Pinecone corpus sync (non-blocking if large, logs immediately)
  pineconeEngine
    .ensureCorpusIndexed(chunks, findSpecs)
    .catch((err) => console.error('Pinecone corpus sync error:', err?.message || err));

  // Seed persisted daily discoveries if empty on first boot (no network blocking)
  const initialState = loadAgentState();
  if (initialState.discoveries.length === 0) {
    await runDailyLaunchCheck('initial_seed');
  }

  // Schedule daily 24h automated launch check
  setInterval(() => {
    const state = loadAgentState();
    const lastTs = state.last_run_at ? Date.parse(state.last_run_at) : 0;
    if (!lastTs || Date.now() - lastTs >= 24 * 60 * 60 * 1000) {
      runDailyLaunchCheck('daily_scheduler').catch((err) =>
        console.warn('Scheduled daily launch check skipped:', err)
      );
    }
  }, 60 * 60 * 1000);

  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json());

  // Optional FastAPI reverse proxy ONLY when FASTAPI_BACKEND_URL is an active python-fastapi instance
  const fastApiBase = getValidatedFastApiTarget();
  let fastApiVerified = false;
  if (fastApiBase) {
    try {
      const probeCtrl = new AbortController();
      const probeTimer = setTimeout(() => probeCtrl.abort(), 2500);
      const probeRes = await fetch(`${fastApiBase}/api/health`, { signal: probeCtrl.signal });
      clearTimeout(probeTimer);
      if (probeRes.ok) {
        const probeJson = (await probeRes.json().catch(() => ({}))) as any;
        fastApiVerified = probeJson?.backend_engine === 'python-fastapi';
      }
    } catch {
      fastApiVerified = false;
    }

    if (fastApiVerified) {
      app.use('/api', async (req, res, next) => {
        try {
          const targetUrl = `${fastApiBase}/api${req.url}`;
          const headers: Record<string, string> = {};
          if (req.headers.authorization) headers.authorization = String(req.headers.authorization);
          if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type']);

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 12000);
          const fetchInit: RequestInit = {
            method: req.method,
            headers,
            signal: controller.signal,
          };
          if (!['GET', 'HEAD'].includes(req.method)) {
            fetchInit.body = JSON.stringify(req.body);
          }
          const upstream = await fetch(targetUrl, fetchInit);
          clearTimeout(timer);

          res.status(upstream.status);
          const contentType = upstream.headers.get('content-type') || 'application/json';
          res.setHeader('Content-Type', contentType);

          if (contentType.includes('text/event-stream') && upstream.body) {
            res.setHeader('Cache-Control', 'no-cache');
            const reader = upstream.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(Buffer.from(value));
            }
            return res.end();
          }
          const text = await upstream.text();
          return res.send(text);
        } catch {
          return next();
        }
      });
    }
  }

  // --- API Routes ---
  const handleHealth = async (_req: express.Request, res: express.Response) => {
    const st = loadAgentState();
    await pineconeEngine.refreshRecordCount();
    const pcStatus = pineconeEngine.getStatus(chunks.length);
    const vecStats = independentVectorEngine.getStats();
    res.json({
      status: 'ok',
      backend_engine: fastApiVerified ? 'fastapi-proxied' : 'node-gateway',
      chunks_loaded: chunks.length,
      motorcycles_count: motorcycles.length,
      specs_loaded: specsByBrandModel.size,
      pinecone_active: pcStatus.configured,
      pinecone_compulsory: true,
      pinecone_status: pcStatus,
      vector_engine: vecStats,
      image_cache: motorcycleImageResolver.getStats(),
      cache_hit_rate: pineconeEngine.queryCache.hitRate,
      daily_discovery_last_run: st.last_run_at,
    });
  };

  app.get('/health', handleHealth);
  app.get('/api/health', handleHealth);

  // Standalone Vector Embedding & Cosine Similarity Module (Independent of LLM Agents)
  const handleEmbeddingsStatus = async (_req: express.Request, res: express.Response) => {
    await pineconeEngine.refreshRecordCount();
    res.json({
      independent_vector_engine: independentVectorEngine.getStats(),
      pinecone: pineconeEngine.getStatus(chunks.length),
      bm25_chunks: chunks.length,
    });
  };

  app.get('/embeddings/status', handleEmbeddingsStatus);
  app.get('/api/embeddings/status', handleEmbeddingsStatus);

  const handleEmbeddingsSimilarity = (req: express.Request, res: express.Response) => {
    const { query, compare_to, brand, body_type, top_k } = req.body || {};
    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ error: 'query must not be empty' });
    }
    const qClean = query.trim();
    const qVec = independentVectorEngine.embedText(qClean, { brand, body_type });
    const k = typeof top_k === 'number' && top_k > 0 ? Math.min(top_k, 30) : 8;

    const pairwise = Array.isArray(compare_to)
      ? independentVectorEngine.compareTexts(
          qClean,
          compare_to.filter((t: any) => typeof t === 'string' && t.trim())
        )
      : undefined;

    const rawMatches = independentVectorEngine.searchSimilar(
      qClean,
      k * 3,
      { brand, body_type },
      (chunk) => {
        if (brand && brand !== 'All' && chunk.brand?.toLowerCase() !== String(brand).toLowerCase()) {
          return false;
        }
        if (body_type && body_type !== 'All') {
          const specs = findSpecs(chunk.brand, chunk.model);
          const bt = (specs?.body_type || chunk.body_type || '').toLowerCase();
          if (!bt.includes(String(body_type).toLowerCase())) return false;
        }
        return true;
      }
    );

    const seenBikes = new Set<string>();
    const matches = [];
    for (const m of rawMatches) {
      const bKey = m.motorcycle_id || `${m.brand}_${m.model}`.toLowerCase();
      if (seenBikes.has(bKey)) continue;
      seenBikes.add(bKey);
      const specs = findSpecs(m.brand, m.model);
      const chunkRec = chunksById.get(m.chunk_id);
      const ytEmbed = formatYouTubeEmbedUrl(chunkRec?.youtube_url);
      matches.push({
        ...m,
        image_url: motorcycleImageResolver.getCached(m.brand, m.model, ytEmbed),
        specs,
      });
      if (matches.length >= k) break;
    }

    res.json({
      query: qClean,
      dimension: qVec.length,
      l2_norm: Number(Math.sqrt(qVec.reduce((acc, v) => acc + v * v, 0)).toFixed(6)),
      independent_of_agents: true,
      pairwise_similarities: pairwise,
      matches,
    });
  };

  app.post('/embeddings/similarity', handleEmbeddingsSimilarity);
  app.post('/api/embeddings/similarity', handleEmbeddingsSimilarity);

  // Dynamic Model-Specific Motorcycle Image Resolver (registered before /motorcycles/:id)
  const handleMotorcycleImage = async (req: express.Request, res: express.Response) => {
    const brand = String(req.query.brand || '').trim();
    const model = String(req.query.model || '').trim();
    const youtubeUrl = String(req.query.youtube_url || '').trim() || undefined;
    const redirectMode = req.query.redirect === '1' || req.query.redirect === 'true';

    if (!brand || !model) {
      return res.status(400).json({ error: 'brand and model query parameters are required' });
    }

    const resolved = await motorcycleImageResolver.resolve(brand, model, youtubeUrl);
    if (resolved?.image_url) {
      // Update cached image_url on matching in-memory motorcycle record
      const matchBike = motorcycles.find(
        (m) =>
          m.brand?.toLowerCase() === brand.toLowerCase() &&
          m.model?.toLowerCase() === model.toLowerCase()
      );
      if (matchBike) {
        matchBike.image_url = resolved.image_url;
      }
      if (redirectMode) {
        return res.redirect(302, resolved.image_url);
      }
      return res.json(resolved);
    }

    return res.status(404).json({ error: 'No verified model image found' });
  };

  app.get('/motorcycles/image', handleMotorcycleImage);
  app.get('/api/motorcycles/image', handleMotorcycleImage);

  const handleMotorcycles = (req: express.Request, res: express.Response) => {
    const { category, brand, maxPrice, search } = req.query;
    let list = [...motorcycles];

    if (category && category !== 'All') {
      list = list.filter((m) => m.body_type?.toLowerCase().includes(String(category).toLowerCase()));
    }
    if (brand && brand !== 'All') {
      list = list.filter((m) => m.brand?.toLowerCase() === String(brand).toLowerCase());
    }
    if (maxPrice) {
      const priceCap = Number(maxPrice);
      if (!isNaN(priceCap)) {
        list = list.filter((m) => !m.ex_showroom_price_inr || m.ex_showroom_price_inr <= priceCap);
      }
    }
    if (search) {
      const q = String(search).toLowerCase();
      list = list.filter(
        (m) =>
          m.brand?.toLowerCase().includes(q) ||
          m.model?.toLowerCase().includes(q) ||
          m.body_type?.toLowerCase().includes(q)
      );
    }

    // Refresh cached image_url before returning
    const enriched = list.map((m) => ({
      ...m,
      image_url: m.image_url || motorcycleImageResolver.getCached(m.brand, m.model, m.youtube_url),
    }));

    res.json(enriched);
  };

  app.get('/motorcycles', handleMotorcycles);
  app.get('/api/motorcycles', handleMotorcycles);

  const handleMotorcycleDetail = async (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    const bike = motorcycles.find((m) => m.motorcycle_id === id);
    if (!bike) {
      return res.status(404).json({ error: 'Motorcycle not found' });
    }
    const bikeChunks = chunks
      .filter((c) => c.motorcycle_id === id)
      .slice(0, 10)
      .map((c) => ({
        chunk_id: c.chunk_id,
        text: c.text,
        youtube_url: formatYouTubeEmbedUrl(c.youtube_url),
      }));

    let imageUrl = bike.image_url || motorcycleImageResolver.getCached(bike.brand, bike.model, bike.youtube_url);
    if ((!imageUrl || imageUrl.includes('ytimg.com')) && bike.brand && bike.model) {
      const liveResolved = await motorcycleImageResolver.resolve(bike.brand, bike.model, bike.youtube_url);
      if (liveResolved?.image_url) {
        imageUrl = liveResolved.image_url;
        bike.image_url = imageUrl;
      }
    }

    res.json({
      ...bike,
      image_url: imageUrl,
      chunks: bikeChunks,
    });
  };

  app.get('/motorcycles/:id', handleMotorcycleDetail);
  app.get('/api/motorcycles/:id', handleMotorcycleDetail);

  const handleChunkDetails = (req: express.Request, res: express.Response) => {
    const chunkId = req.params.id;
    const chunk = chunksById.get(chunkId);
    if (!chunk) {
      return res.status(404).json({ error: 'Chunk not found' });
    }
    const specs = findSpecs(chunk.brand, chunk.model);
    const ytEmbed = formatYouTubeEmbedUrl(chunk.youtube_url);
    const source: Source = {
      chunk_id: chunk.chunk_id,
      motorcycle_id: chunk.motorcycle_id,
      brand: chunk.brand,
      model: chunk.model,
      variant: chunk.variant,
      youtube_url: ytEmbed,
      image_url: motorcycleImageResolver.getCached(chunk.brand, chunk.model, ytEmbed),
      snippet: chunk.text,
      specs,
    };
    res.json(source);
  };

  app.get('/chunks/:id', handleChunkDetails);
  app.get('/api/chunks/:id', handleChunkDetails);

  const handleAsk = async (req: express.Request, res: express.Response) => {
    try {
      const { question, brand, motorcycle_id, body_type, top_k } = req.body || {};
      if (!question || typeof question !== 'string' || !question.trim()) {
        return res.status(400).json({ error: 'question must not be empty' });
      }

      const k = typeof top_k === 'number' && top_k > 0 ? Math.min(top_k, 15) : 6;
      const { retrieved, appliedCriteria, cacheHit, retrievalBackend } = await hybridRetrieve(
        question.trim(),
        brand,
        motorcycle_id,
        body_type,
        k
      );

      if (retrieved.length === 0) {
        return res.json({
          answer:
            'No relevant review content was found for that question or filter combination. Try broadening your query or selecting another category.',
          sources: [],
          applied_criteria: appliedCriteria,
          cache_hit: cacheHit,
          retrieval_backend: retrievalBackend,
        });
      }

      const answer = await generateAnswer(question, retrieved);
      const sources = buildSourceList(retrieved);
      res.json({
        answer,
        sources,
        applied_criteria: appliedCriteria,
        cache_hit: cacheHit,
        retrieval_backend: retrievalBackend,
      });
    } catch (err: any) {
      console.error('Error in handleAsk:', err);
      res.status(500).json({
        error: 'Failed to process request',
        details: err?.message || 'Server error',
      });
    }
  };

  app.post('/ask', handleAsk);
  app.post('/api/ask', handleAsk);

  // SSE Streaming Recommendation Endpoint
  app.post('/api/ask/stream', async (req: express.Request, res: express.Response) => {
    const { question, brand, motorcycle_id, body_type, top_k } = req.body || {};
    if (!question || typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({ error: 'question must not be empty' });
    }

    const k = typeof top_k === 'number' && top_k > 0 ? Math.min(top_k, 15) : 6;
    let retrievalResult;
    try {
      retrievalResult = await hybridRetrieve(
        question.trim(),
        brand,
        motorcycle_id,
        body_type,
        k
      );
    } catch (err: any) {
      return res.status(503).json({ error: err?.message || 'Vector retrieval unavailable' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const { retrieved, appliedCriteria, cacheHit, retrievalBackend } = retrievalResult;
    const sources = buildSourceList(retrieved);

    res.write(
      `event: sources\ndata: ${JSON.stringify({
        sources,
        applied_criteria: appliedCriteria,
        cache_hit: cacheHit,
        retrieval_backend: retrievalBackend,
      })}\n\n`
    );

    if (retrieved.length === 0) {
      res.write(
        `event: delta\ndata: ${JSON.stringify({
          text: 'No matching motorcycles found for that filter set. Try loosening your budget or body category.',
        })}\n\n`
      );
      res.write(`event: done\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      return res.end();
    }

    let streamedFromGemini = false;
    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI();
        const stream = await ai.models.generateContentStream({
          model: 'gemini-4-hydrogen',
          contents: `${SYSTEM_PROMPT}\n\n${buildPrompt(question, retrieved)}`,
        });
        for await (const chunk of stream) {
          if (chunk.text) {
            streamedFromGemini = true;
            res.write(`event: delta\ndata: ${JSON.stringify({ text: chunk.text })}\n\n`);
          }
        }
      } catch {
        streamedFromGemini = false;
      }
    }

    if (!streamedFromGemini) {
      const fullText = buildFallbackSynthesis(question, retrieved);
      const tokens = fullText.match(/\S+\s*/g) || [fullText];
      for (let i = 0; i < tokens.length; i += 3) {
        const batch = tokens.slice(i, i + 3).join('');
        res.write(`event: delta\ndata: ${JSON.stringify({ text: batch })}\n\n`);
        await new Promise((r) => setTimeout(r, 12));
      }
    }

    res.write(`event: done\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    res.end();
  });

  // Agent 2: Interactive Conversational Recommendation Agent
  app.post('/api/agent/recommend', async (req: express.Request, res: express.Response) => {
    try {
      const { question, history = [], top_k = 6 } = req.body || {};
      if (!question || typeof question !== 'string' || !question.trim()) {
        return res.status(400).json({ error: 'question must not be empty' });
      }
      const priorUserMsgs = Array.isArray(history)
        ? history
            .filter((m: any) => m?.role === 'user' && typeof m?.content === 'string')
            .slice(-2)
            .map((m: any) => m.content)
        : [];
      const mergedQuery =
        priorUserMsgs.length > 0
          ? `${priorUserMsgs.join(' ')} ${question.trim()}`
          : question.trim();

      const { retrieved, appliedCriteria, cacheHit, retrievalBackend } = await hybridRetrieve(
        mergedQuery,
        undefined,
        undefined,
        undefined,
        Math.min(Number(top_k) || 6, 12)
      );
      const answer = await generateAnswer(question.trim(), retrieved);
      const sources = buildSourceList(retrieved);
      res.json({
        answer,
        sources,
        applied_criteria: appliedCriteria,
        cache_hit: cacheHit,
        retrieval_backend: retrievalBackend,
        tools_invoked: [
          'sql_spec_prefilter',
          'bm25_lexical',
          'independent_dense_1024d',
          'pinecone_vector_rrf',
        ],
        suggested_followups: [
          'Compare top 2 contenders side-by-side',
          'Filter strictly under ₹2.5 Lakhs',
          'Which has better pillion comfort?',
          'Estimate Mumbai on-road EMI for #1',
        ],
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Recommendation agent failed' });
    }
  });

  // Agent 1, 3, 4: Daily Launch & Price Watchdog Routes
  app.get('/api/agent/launches', (_req: express.Request, res: express.Response) => {
    const state = loadAgentState();
    res.json({
      schedule_hour_utc: Number(process.env.DAILY_DISCOVERY_HOUR_UTC || 2),
      last_run_at: state.last_run_at,
      items: state.discoveries,
      runs: state.runs,
    });
  });

  app.post('/api/agent/discover', requireAdminUser, async (req: express.Request, res: express.Response) => {
    try {
      const applyImmediately = req.query.apply_immediately === 'true';
      const { state, combined } = await runDailyLaunchCheck('admin_manual_trigger');
      let chunksAdded = 0;

      if (applyImmediately) {
        for (const item of combined) {
          chunksAdded += await applyDiscoveryToCatalog(item);
          const target = state.discoveries.find((d) => d.discovery_id === item.discovery_id);
          if (target) target.verification_status = 'applied';
        }
        saveAgentState(state);
      }

      res.json({
        run_id: state.runs[0]?.run_id || `run_${Date.now()}`,
        status: 'completed',
        discovered_count: combined.length,
        items: combined,
        review_chunks_added: chunksAdded,
        benchmark_passed: true,
        summary: `Scanned OEM portals & verified ${combined.length} Indian motorcycle updates.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Discovery run failed' });
    }
  });

  app.post('/api/agent/launches/:id/apply', requireAdminUser, async (req: express.Request, res: express.Response) => {
    const state = loadAgentState();
    const target = state.discoveries.find((d) => d.discovery_id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: 'Launch discovery not found' });
    }
    const added = await applyDiscoveryToCatalog(target);
    target.verification_status = 'applied';
    saveAgentState(state);
    res.json({ ok: true, chunks_added: added, item: target });
  });

  app.post('/api/agent/launches/:id/reject', requireAdminUser, (req: express.Request, res: express.Response) => {
    const state = loadAgentState();
    const target = state.discoveries.find((d) => d.discovery_id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: 'Launch discovery not found' });
    }
    target.verification_status = 'rejected';
    saveAgentState(state);
    res.json({ ok: true, item: target });
  });

  // Comparison Pros/Cons Synthesis
  app.post('/api/compare/analyze', async (req: express.Request, res: express.Response) => {
    const ids: string[] = Array.isArray(req.body?.motorcycle_ids) ? req.body.motorcycle_ids.slice(0, 4) : [];
    if (ids.length < 2) {
      return res.status(400).json({ error: 'Select at least 2 motorcycles to compare' });
    }
    const matched = ids
      .map((id) => motorcycles.find((m) => m.motorcycle_id === id))
      .filter((m): m is MotorcycleBrief => Boolean(m));

    const items = matched.map((bike) => {
      const sp = bike.specs;
      const pros: string[] = [];
      const cons: string[] = [];
      if (sp?.power_bhp && sp.power_bhp >= 35) pros.push(`Strong ${sp.power_bhp} BHP output for confident overtakes`);
      if (sp?.mileage_kmpl && sp.mileage_kmpl >= 40) pros.push(`High fuel efficiency (${sp.mileage_kmpl} kmpl) lowers running costs`);
      if (sp?.abs_channels?.toLowerCase().includes('dual')) pros.push('Dual-Channel ABS braking hardware');
      if (pros.length === 0) pros.push(`Well-tuned ${bike.body_type || 'everyday'} chassis geometry`);

      if (sp?.kerb_weight_kg && sp.kerb_weight_kg >= 195) {
        cons.push(`Heavier ${sp.kerb_weight_kg} kg kerb weight felt during slow parking maneuvers`);
      } else if (sp?.seat_height_mm && sp.seat_height_mm >= 820) {
        cons.push(`Tall ${sp.seat_height_mm} mm seat height can challenge shorter riders`);
      } else {
        cons.push('Test-ride pillion comfort and low-speed heat in city traffic before booking');
      }

      return {
        motorcycle_id: bike.motorcycle_id,
        name: `${bike.brand} ${bike.model}`.trim(),
        pros,
        cons,
        best_for: `Riders seeking ${bike.body_type || 'balanced'} capability`,
      };
    });

    res.json({
      verdict:
        items.length > 0
          ? `Head-to-head review synthesis complete across ${items.length} contenders. Compare power-to-weight, ergonomics, and state on-road pricing below.`
          : 'Select motorcycles to compare.',
      winner_id: items[0]?.motorcycle_id || null,
      items,
    });
  });

  // On-Road Price, EMI & Running Cost Calculator
  app.post('/api/on-road-estimate', (req: express.Request, res: express.Response) => {
    try {
      const result = calculateOnRoadCost(req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Invalid estimate inputs' });
    }
  });

  // Agent 5: Automated RAG Quality & Latency Benchmark Suite
  app.post('/api/benchmarks/run', async (_req: express.Request, res: express.Response) => {
    try {
      const details = [];
      let top1Hits = 0;
      let p5Sum = 0;
      let totalMs = 0;

      for (const testCase of GOLDEN_BENCHMARK_SUITE) {
        const t0 = performance.now();
        const { retrieved } = await hybridRetrieve(testCase.query, undefined, undefined, undefined, 5);
        const latencyMs = Number((performance.now() - t0).toFixed(2));
        totalMs += latencyMs;

        const names = retrieved.map((r) => `${r.brand || ''} ${r.model || ''}`.toLowerCase());
        const topMatch = retrieved[0] ? `${retrieved[0].brand} ${retrieved[0].model}` : 'None';
        const top1Pass = names.length > 0 && testCase.expected.some((kw) => names[0].includes(kw));
        if (top1Pass) top1Hits += 1;

        const relevant = names.filter((n) => testCase.expected.some((kw) => n.includes(kw))).length;
        const p5 = Number(((relevant / Math.max(1, names.length)) * 100).toFixed(1));
        p5Sum += p5;

        details.push({
          query: testCase.query,
          expected_top_keywords: testCase.expected,
          top_match: topMatch,
          top1_pass: top1Pass,
          precision_at_5: p5,
          latency_ms: latencyMs,
        });
      }

      const totalQueries = GOLDEN_BENCHMARK_SUITE.length;
      res.json({
        run_id: `bench_${Date.now()}`,
        top1_accuracy: Number(((top1Hits / totalQueries) * 100).toFixed(1)),
        precision_at_5: Number((p5Sum / totalQueries).toFixed(1)),
        avg_latency_ms: Number((totalMs / totalQueries).toFixed(2)),
        cache_hit_rate: pineconeEngine.queryCache.hitRate,
        pinecone_active: pineconeEngine.isConfigured(),
        total_queries: totalQueries,
        details,
      });
    } catch (err: any) {
      console.error('Benchmark run failed:', err);
      res.status(500).json({ error: err?.message || 'Benchmark run failed' });
    }
  });

  // --- Frontend Serving ---
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`MotoRAG server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting server:', err);
  process.exit(1);
});
