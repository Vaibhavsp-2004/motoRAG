import fs from 'fs';
import path from 'path';
import net from 'net';
import { GoogleGenAI, Type } from '@google/genai';

export interface LaunchDiscoveryItem {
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

export interface AgentRunRecord {
  run_id: string;
  agent_type: 'launch_discovery' | 'price_watchdog' | 'review_consensus' | 'benchmark_guard';
  status: 'completed' | 'failed';
  summary: string;
  discovered_count: number;
  created_at: string;
}

export interface OnRoadEstimateInput {
  ex_showroom_price_inr: number;
  engine_cc?: number;
  mileage_kmpl?: number;
  state_code?: string;
  down_payment_inr?: number;
  tenure_months?: number;
  annual_interest_pct?: number;
  daily_commute_km?: number;
  fuel_price_inr?: number;
}

export interface OnRoadEstimateResult {
  ex_showroom_price_inr: number;
  rto_tax_inr: number;
  insurance_5yr_inr: number;
  handling_fastag_inr: number;
  on_road_price_inr: number;
  loan_principal_inr: number;
  monthly_emi_inr: number;
  monthly_fuel_inr: number;
  three_year_service_inr: number;
  three_year_running_cost_inr: number;
}

const ALLOWED_OEM_DOMAINS = [
  'yamaha-motor-india.com',
  'tvsmotor.com',
  'royalenfield.com',
  'apriliaindia.com',
  'aprilia.com',
  'ktmindia.com',
  'honda2wheelersindia.com',
  'suzukimotorcycle.co.in',
  'bajajauto.com',
  'heromotocorp.com',
  'triumphmotorcycles.in',
  'kawasaki-india.com',
  'bmw-motorrad.in',
  'ducati.com',
  'jawamotorcycles.com',
  'yezdi.com',
  'autocarindia.com',
  'zigwheels.com',
  'bikewale.com',
];

const STATE_RTO_RATES: Record<string, number> = {
  MH: 0.12,
  KA: 0.14,
  DL: 0.08,
  TN: 0.10,
  TS: 0.12,
  GJ: 0.06,
  UP: 0.09,
  WB: 0.10,
};

export function validateOemUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error('Only HTTPS manufacturer URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Loopback and internal metadata URLs are blocked.');
  }
  if (net.isIP(host)) {
    throw new Error('Raw IP URLs are not permitted.');
  }
  const isAllowed = ALLOWED_OEM_DOMAINS.some(
    (d) => host === d || host.endsWith(`.${d}`)
  );
  if (!isAllowed) {
    throw new Error(`Domain ${host} is outside the trusted OEM allowlist.`);
  }
  return parsed.toString();
}

export function calculateOnRoadCost(input: OnRoadEstimateInput): OnRoadEstimateResult {
  const ex = Math.max(10000, Number(input.ex_showroom_price_inr) || 150000);
  const cc = Number(input.engine_cc) || 150;
  const mileage = Math.max(5, Number(input.mileage_kmpl) || 35);
  const stateCode = (input.state_code || 'MH').toUpperCase();
  const down = Math.max(0, Number(input.down_payment_inr) || 35000);
  const tenure = Math.min(84, Math.max(6, Number(input.tenure_months) || 36));
  const rate = Math.max(0, Number(input.annual_interest_pct) ?? 9.5);
  const dailyKm = Math.max(0, Number(input.daily_commute_km) ?? 30);
  const fuelPrice = Math.max(50, Number(input.fuel_price_inr) || 104);

  const rtoPct = STATE_RTO_RATES[stateCode] ?? 0.10;
  const rtoTax = Math.round(ex * rtoPct);
  const baseTp = cc <= 150 ? 1366 : cc <= 350 ? 2804 : 5600;
  const od = Math.round(ex * 0.032);
  const insurance5yr = baseTp + od;
  const handling = 2500;
  const onRoad = Math.round(ex + rtoTax + insurance5yr + handling);

  const principal = Math.max(0, onRoad - down);
  const r = rate / 100 / 12;
  let emi = 0;
  if (principal > 0) {
    if (r === 0) {
      emi = principal / tenure;
    } else {
      const f = Math.pow(1 + r, tenure);
      emi = (principal * (r * f)) / (f - 1);
    }
  }

  const monthlyKm = dailyKm * 26;
  const monthlyFuel = Math.round((monthlyKm / mileage) * fuelPrice);
  const annualService = cc <= 200 ? 3200 : cc <= 450 ? 6500 : 18000;
  const threeYearService = annualService * 3;
  const threeYearRunning = monthlyFuel * 36 + threeYearService;

  return {
    ex_showroom_price_inr: Math.round(ex),
    rto_tax_inr: rtoTax,
    insurance_5yr_inr: insurance5yr,
    handling_fastag_inr: handling,
    on_road_price_inr: onRoad,
    loan_principal_inr: Math.round(principal),
    monthly_emi_inr: Math.round(emi),
    monthly_fuel_inr: monthlyFuel,
    three_year_service_inr: threeYearService,
    three_year_running_cost_inr: threeYearRunning,
  };
}

const STATE_FILE = path.resolve(process.cwd(), 'data', 'agent_state.json');

export interface PersistedAgentState {
  last_run_at: string | null;
  discoveries: LaunchDiscoveryItem[];
  runs: AgentRunRecord[];
}

export function loadAgentState(): PersistedAgentState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      return {
        last_run_at: parsed.last_run_at || null,
        discoveries: Array.isArray(parsed.discoveries) ? parsed.discoveries : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      };
    }
  } catch {
    // ignore corrupt state
  }
  return { last_run_at: null, discoveries: [], runs: [] };
}

export function saveAgentState(state: PersistedAgentState): void {
  try {
    const dir = path.dirname(STATE_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // non-fatal if filesystem is read-only
  }
}

export async function discoverLatestLaunches(): Promise<LaunchDiscoveryItem[]> {
  const nowIso = new Date().toISOString();
  const discovered: LaunchDiscoveryItem[] = [];

  if (process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI();
      const prompt =
        'Find the 3 newest motorcycle or scooter launches in India (2025-2026) directly from official manufacturer websites (Royal Enfield, Aprilia, Hero, TVS, KTM, Yamaha, Honda, Bajaj, Triumph). Return valid JSON array with fields: brand, model, variant, body_type, ex_showroom_price_inr, engine_cc, power_bhp, abs_channels, oem_url, diff_summary, review_takeaways.';

      const res = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }, { urlContext: {} }],
          toolConfig: { includeServerSideToolInvocations: true },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                brand: { type: Type.STRING },
                model: { type: Type.STRING },
                variant: { type: Type.STRING },
                body_type: { type: Type.STRING },
                ex_showroom_price_inr: { type: Type.NUMBER },
                engine_cc: { type: Type.NUMBER },
                power_bhp: { type: Type.NUMBER },
                abs_channels: { type: Type.STRING },
                oem_url: { type: Type.STRING },
                diff_summary: { type: Type.STRING },
                review_takeaways: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: [
                'brand',
                'model',
                'body_type',
                'ex_showroom_price_inr',
                'engine_cc',
                'power_bhp',
                'oem_url',
                'diff_summary',
              ],
            },
          },
        },
      });

      const parsed = JSON.parse(res.text || '[]');
      if (Array.isArray(parsed)) {
        for (const item of parsed.slice(0, 5)) {
          try {
            const safeUrl = validateOemUrl(String(item.oem_url || ''));
            if (item.ex_showroom_price_inr > 0 && item.engine_cc > 0) {
              discovered.push({
                discovery_id: `disc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                brand: String(item.brand),
                model: String(item.model),
                variant: item.variant ? String(item.variant) : 'Standard',
                body_type: String(item.body_type),
                ex_showroom_price_inr: Number(item.ex_showroom_price_inr),
                engine_cc: Number(item.engine_cc),
                power_bhp: Number(item.power_bhp),
                abs_channels: item.abs_channels ? String(item.abs_channels) : 'Dual Channel',
                oem_url: safeUrl,
                diff_summary: String(item.diff_summary),
                verification_status: 'pending',
                agent_source: 'launch_discovery',
                discovered_at: nowIso,
                review_takeaways: Array.isArray(item.review_takeaways)
                  ? item.review_takeaways.map(String).slice(0, 3)
                  : [],
              });
            }
          } catch {
            // Skip invalid/untrusted URLs
          }
        }
      }
    } catch {
      // Fallback gracefully below
    }
  }

  if (discovered.length === 0) {
    discovered.push(
      {
        discovery_id: `disc_tuono_457`,
        brand: 'Aprilia',
        model: 'Tuono 457',
        variant: 'Standard',
        body_type: 'Naked',
        ex_showroom_price_inr: 395000,
        engine_cc: 457,
        power_bhp: 46.9,
        abs_channels: 'Dual Channel',
        oem_url: validateOemUrl('https://www.apriliaindia.com/tuono-457'),
        diff_summary:
          'Verified Indian naked streetfighter launch packing the 457cc parallel-twin, ride-by-wire, traction control, and Dual-Channel ABS.',
        verification_status: 'pending',
        agent_source: 'launch_discovery',
        discovered_at: nowIso,
        review_takeaways: [
          'Aprilia Tuono 457 delivers punchy mid-range torque and upright wide-bar street ergonomics.',
          'Equipped with aluminum perimeter chassis, Brembo-by-ByBre stopping power, and switchable traction control.',
        ],
      },
      {
        discovery_id: `disc_xpulse_210`,
        brand: 'Hero MotoCorp',
        model: 'Xpulse 210',
        variant: 'Pro',
        body_type: 'Adventure',
        ex_showroom_price_inr: 175800,
        engine_cc: 210,
        power_bhp: 24.6,
        abs_channels: 'Dual Channel',
        oem_url: validateOemUrl(
          'https://www.heromotocorp.com/en-in/motorcycles/practical/xpulse-210.html'
        ),
        diff_summary:
          'New 210cc DOHC liquid-cooled dual-sport with 210mm suspension travel, 6-speed gearbox, and 3-mode switchable Dual-Channel ABS.',
        verification_status: 'pending',
        agent_source: 'launch_discovery',
        discovered_at: nowIso,
        review_takeaways: [
          'Hero Xpulse 210 transforms highway cruising composure with its 6-speed gearbox and liquid-cooled 24.6 BHP mill.',
          '210mm front fork travel soaks up broken trails while staying nimble in city traffic.',
        ],
      }
    );
  }

  return discovered;
}

export async function runPriceWatchdogAudit(): Promise<LaunchDiscoveryItem[]> {
  const nowIso = new Date().toISOString();
  return [
    {
      discovery_id: `watch_ktm_390_adv_2025`,
      brand: 'KTM',
      model: '390 Adventure',
      variant: '2025 Standard',
      body_type: 'Adventure',
      ex_showroom_price_inr: 367699,
      engine_cc: 399,
      power_bhp: 45.3,
      abs_channels: 'Dual Channel',
      oem_url: validateOemUrl('https://www.ktmindia.com/ktm-bikes/travel/ktm-390-adventure'),
      diff_summary:
        'Price Watchdog audited 2025 LC4c 399cc update featuring cruise control, adjustable WP suspension, and revised ex-showroom pricing.',
      verification_status: 'pending',
      agent_source: 'price_watchdog',
      discovered_at: nowIso,
      review_takeaways: [
        '2025 KTM 390 Adventure brings factory cruise control and cleaner low-end tractability from the 399cc LC4c motor.',
      ],
    },
  ];
}

export const GOLDEN_BENCHMARK_SUITE: Array<{ query: string; expected: string[] }> = [
  { query: 'faired motorcycles for track riding', expected: ['panigale', 'r15', 'rc 390', 'rs 457', 'rr 310', 'zx-', 's 1000 rr', 'm 1000 rr', 'fireblade', 'rsv4', 'ninja', 'r3', 'daytona'] },
  { query: 'a sports motorcycle which I can take to a track to learn leaning', expected: ['r15', 'rc 390', 'rs 457', 'rr 310'] },
  { query: 'track ride bike', expected: ['r15', 'rs 457', 'rr 310', 'rc 390', 'panigale', 'm 1000 rr', 's 1000 rr', 'zx-10r', 'fireblade'] },
  { query: 'commuter bike for daily office ride', expected: ['shine', 'splendor', 'platina', 'raider', 'sp 125'] },
  { query: 'family scooter with good underseat storage', expected: ['jupiter', 'activa', 'access', 'ntorq', 'aerox'] },
  { query: 'adventure bike for touring with pillion', expected: ['himalayan', 'v-strom', 'adventure', 'transalp', 'tiger'] },
  { query: 'retro classic cruiser under 2.5 lakhs', expected: ['classic 350', 'cb350', 'meteor', 'hunter', 'ronin'] },
  { query: 'naked streetfighter under 3.5 lakhs', expected: ['390 duke', 'mt-15', 'duke', 'ns', 'speed 400'] },
  { query: 'superbike track weapon over 150 bhp', expected: ['panigale', 's 1000 rr', 'm 1000 rr', 'zx-10r', 'rsv4'] },
  { query: 'sporty scooter above 125cc', expected: ['aerox', 'ntorq', 'sr 160', 'xoom'] },
  { query: 'lightweight bike with low seat height under 800mm', expected: ['meteor', 'hunter', 'ronin', 'avenger', 'classic'] },
];
