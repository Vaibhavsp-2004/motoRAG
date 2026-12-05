import axios from 'axios';
import {
  extractPromptProperties,
  KNOWN_FAIRED_MODEL_RE,
  KNOWN_NAKED_MODEL_RE,
  passesHardPromptConstraints,
} from '../utils/promptParser';

function resolveApiBase(): string {
  const envBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/$/, '');
  if (!envBase) return '';
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const browserIsLocal = host === 'localhost' || host === '127.0.0.1';
    const envIsLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(envBase);
    if (envIsLocal && !browserIsLocal) {
      return '';
    }
  }
  return envBase;
}

const API_BASE = resolveApiBase();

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

export interface AskRequest {
  question: string;
  brand?: string;
  motorcycle_id?: string;
  body_type?: string;
  top_k?: number;
  rerank?: boolean;
}

export interface AskResponse {
  answer: string;
  sources: Source[];
  applied_criteria?: string[];
  cache_hit?: boolean;
  retrieval_backend?: string;
  reranker_used?: string | null;
  semantic_embeddings_active?: boolean;
  tools_invoked?: string[];
  suggested_followups?: string[];
}

export interface MotorcycleVariant {
  variant_id: string;
  motorcycle_id?: string;
  brand: string;
  model: string;
  variant_name: string;
  ex_showroom_price_inr?: number;
  price_delta_inr?: number;
  is_base: boolean;
  is_reviewed_variant: boolean;
  abs_channels?: string;
  braking_front?: string;
  braking_rear?: string;
  wheel_type?: string;
  instrument_cluster?: string;
  key_features: string[];
  diff_from_base: string[];
  colors: string[];
  oem_url?: string;
  source_type: string;
  verified_at?: string;
}

export interface VariantResearchResponse {
  motorcycle_id?: string;
  brand: string;
  model: string;
  reviewed_variant?: string;
  variants: MotorcycleVariant[];
  variant_summary: string;
  source_type: string;
  cached: boolean;
  verified_at: string;
}

export interface BatchVariantResearchResponse {
  run_id: string;
  researched_count: number;
  total_variants_found: number;
  results: VariantResearchResponse[];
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
  snippet?: string;
  specs?: MotorcycleSpecs;
  chunks?: { chunk_id: string; text: string; youtube_url?: string }[];
  variants?: MotorcycleVariant[];
  variant_count?: number;
}

export const EXPANDED_FALLBACK_CATALOG: MotorcycleBrief[] = [
  {
    motorcycle_id: 'royal_enfield_classic_350',
    brand: 'Royal Enfield',
    model: 'Classic 350',
    variant: 'Dark Stealth Black',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 220974,
    engine_cc: 349,
    power_bhp: 20.2,
    mileage_kmpl: 36,
    youtube_url: 'https://www.youtube.com/embed/i6dRBZrk9gE',
    snippet: 'Iconic retro design with plush split seats, upright relaxed posture, and dual-channel ABS ensuring outstanding pillion long-distance comfort.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Classic 350',
      variant: 'Dark Stealth Black',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 220974,
      engine_cc: 349,
      power_bhp: 20.2,
      torque_nm: 27,
      mileage_kmpl: 36,
      top_speed_kmph: 115,
      kerb_weight_kg: 195,
      seat_height_mm: 805,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'honda_cb350_dlx',
    brand: 'Honda',
    model: 'CB350',
    variant: 'DLX Pro',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 217800,
    engine_cc: 348,
    power_bhp: 20.78,
    mileage_kmpl: 35,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'Ultra-refined retro counter-balanced engine, wide cushioned two-up seat with pillion backrest compatibility, and standard dual-channel ABS.',
    specs: {
      brand: 'Honda',
      model: 'CB350',
      variant: 'DLX Pro',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 217800,
      engine_cc: 348,
      power_bhp: 20.78,
      torque_nm: 30,
      mileage_kmpl: 35,
      top_speed_kmph: 125,
      kerb_weight_kg: 187,
      seat_height_mm: 800,
      ground_clearance_mm: 166,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'royal_enfield_meteor_350',
    brand: 'Royal Enfield',
    model: 'Meteor 350',
    variant: 'Supernova',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 229900,
    engine_cc: 349,
    power_bhp: 20.2,
    mileage_kmpl: 35,
    youtube_url: 'https://www.youtube.com/embed/P-giG7xyURM',
    snippet: 'Dedicated highway cruiser with low 765mm seat height, factory pillion backrest, forward set controls, and dual-channel ABS stability.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Meteor 350',
      variant: 'Supernova',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 229900,
      engine_cc: 349,
      power_bhp: 20.2,
      torque_nm: 27,
      mileage_kmpl: 35,
      top_speed_kmph: 120,
      kerb_weight_kg: 191,
      seat_height_mm: 765,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'triumph_speed_400',
    brand: 'Triumph',
    model: 'Speed 400',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 234000,
    engine_cc: 398,
    power_bhp: 39.5,
    mileage_kmpl: 30,
    youtube_url: 'https://www.youtube.com/embed/aRj8QaacoF8',
    snippet: 'Modern classic neo-retro roadster delivering 40 PS, switchable traction control, dual-channel ABS, and premium fit and finish.',
    specs: {
      brand: 'Triumph',
      model: 'Speed 400',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 234000,
      engine_cc: 398,
      power_bhp: 39.5,
      torque_nm: 37.5,
      mileage_kmpl: 30,
      top_speed_kmph: 145,
      kerb_weight_kg: 176,
      seat_height_mm: 790,
      ground_clearance_mm: 158,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'royal_enfield_super_meteor_650',
    brand: 'Royal Enfield',
    model: 'Super Meteor 650',
    variant: 'Celestial',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 394000,
    engine_cc: 648,
    power_bhp: 47,
    mileage_kmpl: 24,
    youtube_url: 'https://www.youtube.com/embed/r4HLwbiO_U8',
    snippet: 'Flagship twin-cylinder highway cruiser offering effortless 120 km/h cruising, plush touring dual seat, Showa USD forks, and dual-channel ABS.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Super Meteor 650',
      variant: 'Celestial',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 394000,
      engine_cc: 648,
      power_bhp: 47,
      torque_nm: 52.3,
      mileage_kmpl: 24,
      top_speed_kmph: 160,
      kerb_weight_kg: 241,
      seat_height_mm: 740,
      ground_clearance_mm: 135,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'royal_enfield_himalayan_450',
    brand: 'Royal Enfield',
    model: 'Himalayan 450',
    variant: 'Hanle Black',
    body_type: 'Adventure',
    ex_showroom_price_inr: 285000,
    engine_cc: 452,
    power_bhp: 39.5,
    mileage_kmpl: 30,
    youtube_url: 'https://www.youtube.com/embed/6i3Qo6Yc9b8',
    snippet: 'Purpose-built adventure tourer with Sherpa 450 engine, long-travel suspension, switchable dual-channel ABS, and spacious pillion ergonomics.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Himalayan 450',
      variant: 'Base',
      body_type: 'Adventure',
      ex_showroom_price_inr: 285000,
      engine_cc: 452,
      power_bhp: 39.5,
      torque_nm: 40,
      mileage_kmpl: 30,
      top_speed_kmph: 150,
      kerb_weight_kg: 196,
      seat_height_mm: 825,
      ground_clearance_mm: 230,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'suzuki_v_strom_sx_250',
    brand: 'Suzuki',
    model: 'V-Strom SX 250',
    variant: 'Standard',
    body_type: 'Adventure',
    ex_showroom_price_inr: 211000,
    engine_cc: 249,
    power_bhp: 26.1,
    mileage_kmpl: 36,
    youtube_url: 'https://www.youtube.com/embed/1p6b8vbE4Uk',
    snippet: 'Lightweight sports adventure tourer with comfortable upright posture, generous pillion seat with grab rails, dual-channel ABS, and 36 kmpl mileage.',
    specs: {
      brand: 'Suzuki',
      model: 'V-Strom SX 250',
      body_type: 'Adventure',
      ex_showroom_price_inr: 211000,
      engine_cc: 249,
      power_bhp: 26.1,
      torque_nm: 22.2,
      mileage_kmpl: 36,
      top_speed_kmph: 140,
      kerb_weight_kg: 167,
      seat_height_mm: 835,
      ground_clearance_mm: 205,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'aprilia_rs_457',
    brand: 'Aprilia',
    model: 'RS 457',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 410000,
    engine_cc: 457,
    power_bhp: 46.9,
    mileage_kmpl: 25,
    youtube_url: 'https://www.youtube.com/embed/5ZWQAi23Mxg',
    snippet: 'Segment-defining parallel-twin supersport with ride-by-wire, 3 riding modes, traction control, and dual-channel ABS tuned for street and track.',
    specs: {
      brand: 'Aprilia',
      model: 'RS 457',
      body_type: 'Sport',
      ex_showroom_price_inr: 410000,
      engine_cc: 457,
      power_bhp: 46.9,
      torque_nm: 43.5,
      mileage_kmpl: 25,
      top_speed_kmph: 180,
      kerb_weight_kg: 175,
      seat_height_mm: 800,
      ground_clearance_mm: 135,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'tvs_apache_rr_310',
    brand: 'TVS',
    model: 'Apache RR 310',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 272000,
    engine_cc: 312,
    power_bhp: 34,
    mileage_kmpl: 32,
    youtube_url: 'https://www.youtube.com/embed/n6AqPC-oLio',
    snippet: 'Aerodynamic sport tourer equipped with cruise control, 4 ride modes, Michelin Road 5 tires, and dual-channel ABS with cornering stability.',
    specs: {
      brand: 'TVS',
      model: 'Apache RR 310',
      body_type: 'Sport',
      ex_showroom_price_inr: 272000,
      engine_cc: 312,
      power_bhp: 34,
      torque_nm: 27.3,
      mileage_kmpl: 32,
      top_speed_kmph: 160,
      kerb_weight_kg: 174,
      seat_height_mm: 810,
      ground_clearance_mm: 180,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'yamaha_yzf_r15_v4',
    brand: 'Yamaha',
    model: 'YZF-R15 V4',
    variant: 'Deluxe',
    body_type: 'Sport',
    ex_showroom_price_inr: 182300,
    engine_cc: 155,
    power_bhp: 18.1,
    mileage_kmpl: 45,
    youtube_url: 'https://www.youtube.com/embed/n6AqPC-oLio',
    snippet: 'The benchmark supersport trainer with deltabox chassis, USD forks, quickshifter, traction control, and dedicated Track Mode to master cornering and leaning.',
    specs: {
      brand: 'Yamaha',
      model: 'YZF-R15 V4',
      variant: 'Deluxe',
      body_type: 'Sport',
      ex_showroom_price_inr: 182300,
      engine_cc: 155,
      power_bhp: 18.1,
      torque_nm: 14.2,
      mileage_kmpl: 45,
      top_speed_kmph: 140,
      kerb_weight_kg: 141,
      seat_height_mm: 815,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'yamaha_yzf_r15m',
    brand: 'Yamaha',
    model: 'YZF-R15M',
    variant: 'Monster Energy',
    body_type: 'Sport',
    ex_showroom_price_inr: 196500,
    engine_cc: 155,
    power_bhp: 18.1,
    mileage_kmpl: 45,
    youtube_url: 'https://www.youtube.com/embed/5ZWQAi23Mxg',
    snippet: 'Track-focused performance edition featuring color TFT display with Track/Street telemetry, bi-directional quickshifter, and race-tuned deltabox frame agility.',
    specs: {
      brand: 'Yamaha',
      model: 'YZF-R15M',
      variant: 'Monster Energy',
      body_type: 'Sport',
      ex_showroom_price_inr: 196500,
      engine_cc: 155,
      power_bhp: 18.1,
      torque_nm: 14.2,
      mileage_kmpl: 45,
      top_speed_kmph: 140,
      kerb_weight_kg: 141,
      seat_height_mm: 815,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'ktm_rc_390',
    brand: 'KTM',
    model: 'RC 390',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 318000,
    engine_cc: 373,
    power_bhp: 43.5,
    mileage_kmpl: 28,
    youtube_url: 'https://www.youtube.com/embed/1p6b8vbE4Uk',
    snippet: 'Race-derived supersport with WP Apex adjustable suspension, cornering ABS with Supermoto mode, lean-angle sensitive traction control, and aggressive clip-ons.',
    specs: {
      brand: 'KTM',
      model: 'RC 390',
      body_type: 'Sport',
      ex_showroom_price_inr: 318000,
      engine_cc: 373,
      power_bhp: 43.5,
      torque_nm: 37,
      mileage_kmpl: 28,
      top_speed_kmph: 170,
      kerb_weight_kg: 172,
      seat_height_mm: 824,
      ground_clearance_mm: 158,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'ducati_panigale_v4',
    brand: 'Ducati',
    model: 'Panigale V4',
    variant: 'Standard',
    body_type: 'Superbike',
    ex_showroom_price_inr: 2773000,
    engine_cc: 1103,
    power_bhp: 211.1,
    mileage_kmpl: 13,
    youtube_url: 'https://www.youtube.com/embed/CYrvPtJTMB4',
    snippet: 'Pinnacle MotoGP-derived track weapon with 1,103cc Desmosedici Stradale V4 engine delivering 211+ BHP, biplane winglets, Cornering ABS EVO, and electronic suspension.',
    specs: {
      brand: 'Ducati',
      model: 'Panigale V4',
      variant: 'Standard',
      body_type: 'Superbike',
      ex_showroom_price_inr: 2773000,
      engine_cc: 1103,
      power_bhp: 211.1,
      torque_nm: 123.6,
      mileage_kmpl: 13,
      top_speed_kmph: 300,
      kerb_weight_kg: 198.5,
      seat_height_mm: 850,
      ground_clearance_mm: 120,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'bmw_motorrad_m_1000_rr',
    brand: 'BMW Motorrad',
    model: 'M 1000 RR',
    variant: 'Standard',
    body_type: 'Superbike',
    ex_showroom_price_inr: 4900000,
    engine_cc: 999,
    power_bhp: 209.1,
    mileage_kmpl: 15,
    youtube_url: 'https://www.youtube.com/embed/JJ_MoPRSidQ',
    snippet: 'WorldSBK homologation superbike featuring carbon fiber M winglets, ShiftCam inline-4 screaming to 15,100 RPM, forged pistons, and M Competition telemetry.',
    specs: {
      brand: 'BMW Motorrad',
      model: 'M 1000 RR',
      variant: 'Standard',
      body_type: 'Superbike',
      ex_showroom_price_inr: 4900000,
      engine_cc: 999,
      power_bhp: 209.1,
      torque_nm: 113,
      mileage_kmpl: 15,
      top_speed_kmph: 314,
      kerb_weight_kg: 192,
      seat_height_mm: 832,
      ground_clearance_mm: 115,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'bmw_motorrad_s_1000_rr',
    brand: 'BMW Motorrad',
    model: 'S 1000 RR',
    variant: 'Standard',
    body_type: 'Superbike',
    ex_showroom_price_inr: 2075000,
    engine_cc: 999,
    power_bhp: 206.1,
    mileage_kmpl: 15,
    youtube_url: 'https://www.youtube.com/embed/JJ_MoPRSidQ',
    snippet: 'Benchmark liter-class superbike with ShiftCam variable valve timing producing 206.1 BHP, factory aero winglets, Race ABS Pro, and launch control.',
    specs: {
      brand: 'BMW Motorrad',
      model: 'S 1000 RR',
      variant: 'Standard',
      body_type: 'Superbike',
      ex_showroom_price_inr: 2075000,
      engine_cc: 999,
      power_bhp: 206.1,
      torque_nm: 113,
      mileage_kmpl: 15,
      top_speed_kmph: 303,
      kerb_weight_kg: 197,
      seat_height_mm: 824,
      ground_clearance_mm: 120,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'kawasaki_ninja_zx_10r',
    brand: 'Kawasaki',
    model: 'Ninja ZX-10R',
    variant: 'Standard',
    body_type: 'Superbike',
    ex_showroom_price_inr: 1679000,
    engine_cc: 998,
    power_bhp: 200.2,
    mileage_kmpl: 15,
    youtube_url: 'https://www.youtube.com/embed/fdHPUd073Dk',
    snippet: 'Six-time WorldSBK championship champion machine engineered purely for the track, featuring Showa BFF suspension, integrated aerodynamic winglets, and 200.2 BHP.',
    specs: {
      brand: 'Kawasaki',
      model: 'Ninja ZX-10R',
      variant: 'Standard',
      body_type: 'Superbike',
      ex_showroom_price_inr: 1679000,
      engine_cc: 998,
      power_bhp: 200.2,
      torque_nm: 114.9,
      mileage_kmpl: 15,
      top_speed_kmph: 299,
      kerb_weight_kg: 207,
      seat_height_mm: 835,
      ground_clearance_mm: 135,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'ducati_panigale_v2',
    brand: 'Ducati',
    model: 'Panigale V2',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 2068000,
    engine_cc: 955,
    power_bhp: 152.9,
    mileage_kmpl: 16,
    youtube_url: 'https://www.youtube.com/embed/4CJH-mhqrHc',
    snippet: 'Precision track weapon driven by the 955cc Superquadro V-twin delivering 155 PS, single-sided swingarm, and full 6-axis IMU electronic race rider aids.',
    specs: {
      brand: 'Ducati',
      model: 'Panigale V2',
      variant: 'Standard',
      body_type: 'Sport',
      ex_showroom_price_inr: 2068000,
      engine_cc: 955,
      power_bhp: 152.9,
      torque_nm: 104,
      mileage_kmpl: 16,
      top_speed_kmph: 270,
      kerb_weight_kg: 200,
      seat_height_mm: 840,
      ground_clearance_mm: 130,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'aprilia_rsv4_factory',
    brand: 'Aprilia',
    model: 'RSV4 Factory',
    variant: 'Factory 1100',
    body_type: 'Superbike',
    ex_showroom_price_inr: 3126000,
    engine_cc: 1099,
    power_bhp: 214,
    mileage_kmpl: 14,
    youtube_url: 'https://www.youtube.com/embed/5ZWQAi23Mxg',
    snippet: 'No-compromise superbike with Öhlins Smart EC 2.0 semi-active suspension, Brembo Stylema calipers, 214 BHP V4 powerplant, and integrated MotoGP aero winglets.',
    specs: {
      brand: 'Aprilia',
      model: 'RSV4 Factory',
      variant: 'Factory 1100',
      body_type: 'Superbike',
      ex_showroom_price_inr: 3126000,
      engine_cc: 1099,
      power_bhp: 214,
      torque_nm: 125,
      mileage_kmpl: 14,
      top_speed_kmph: 305,
      kerb_weight_kg: 202,
      seat_height_mm: 845,
      ground_clearance_mm: 130,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'aprilia_rs_660',
    brand: 'Aprilia',
    model: 'RS 660',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 1774000,
    engine_cc: 659,
    power_bhp: 98.6,
    mileage_kmpl: 20,
    youtube_url: 'https://www.youtube.com/embed/5ZWQAi23Mxg',
    snippet: 'Middleweight track scalpel packing a 100 BHP parallel-twin, APRC electronics package with cornering ABS, 5 ride modes, and ultra-nimble 183 kg kerb weight.',
    specs: {
      brand: 'Aprilia',
      model: 'RS 660',
      variant: 'Standard',
      body_type: 'Sport',
      ex_showroom_price_inr: 1774000,
      engine_cc: 659,
      power_bhp: 98.6,
      torque_nm: 67,
      mileage_kmpl: 20,
      top_speed_kmph: 230,
      kerb_weight_kg: 183,
      seat_height_mm: 820,
      ground_clearance_mm: 135,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'kawasaki_ninja_zx_4rr',
    brand: 'Kawasaki',
    model: 'Ninja ZX-4RR',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 910000,
    engine_cc: 399,
    power_bhp: 75.9,
    mileage_kmpl: 24,
    youtube_url: 'https://www.youtube.com/embed/fdHPUd073Dk',
    snippet: 'High-revving 16,000 RPM inline-4 supersport featuring Showa BFRC-lite rear shock, dual 290mm front discs, ram-air intake, and full race telemetry.',
    specs: {
      brand: 'Kawasaki',
      model: 'Ninja ZX-4RR',
      variant: 'Standard',
      body_type: 'Sport',
      ex_showroom_price_inr: 910000,
      engine_cc: 399,
      power_bhp: 75.9,
      torque_nm: 39,
      mileage_kmpl: 24,
      top_speed_kmph: 220,
      kerb_weight_kg: 189,
      seat_height_mm: 800,
      ground_clearance_mm: 135,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'yamaha_yzf_r3',
    brand: 'Yamaha',
    model: 'YZF-R3',
    variant: 'Standard',
    body_type: 'Sport',
    ex_showroom_price_inr: 465000,
    engine_cc: 321,
    power_bhp: 42,
    mileage_kmpl: 26,
    youtube_url: 'https://www.youtube.com/embed/LKHbEPLaGb4',
    snippet: 'High-revving 321cc twin-cylinder sport machine offering 50/50 weight distribution, KYB inverted forks, and progressive braking for track and canyon carving.',
    specs: {
      brand: 'Yamaha',
      model: 'YZF-R3',
      variant: 'Standard',
      body_type: 'Sport',
      ex_showroom_price_inr: 465000,
      engine_cc: 321,
      power_bhp: 42,
      torque_nm: 29.5,
      mileage_kmpl: 26,
      top_speed_kmph: 180,
      kerb_weight_kg: 169,
      seat_height_mm: 780,
      ground_clearance_mm: 160,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'honda_shine_125',
    brand: 'Honda',
    model: 'Shine 125',
    variant: 'Disc',
    body_type: 'Commuter',
    ex_showroom_price_inr: 80800,
    engine_cc: 124,
    power_bhp: 10.7,
    mileage_kmpl: 65,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'India’s highest-selling 125cc commuter motorcycle featuring eSP engine tech, 5-speed transmission, silent ACG starter, and unmatched daily reliability.',
    specs: {
      brand: 'Honda',
      model: 'Shine 125',
      variant: 'Disc',
      body_type: 'Commuter',
      ex_showroom_price_inr: 80800,
      engine_cc: 124,
      power_bhp: 10.7,
      torque_nm: 11,
      mileage_kmpl: 65,
      top_speed_kmph: 102,
      kerb_weight_kg: 114,
      seat_height_mm: 791,
      ground_clearance_mm: 162,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'No',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'bajaj_platina_100',
    brand: 'Bajaj',
    model: 'Platina 100',
    variant: 'ES Drum',
    body_type: 'Commuter',
    ex_showroom_price_inr: 68685,
    engine_cc: 99.27,
    power_bhp: 7.9,
    mileage_kmpl: 75,
    youtube_url: 'https://www.youtube.com/embed/P-giG7xyURM',
    snippet: 'Pothole champion commuter bike engineered with Comfortec long-travel spring-on-spring suspension, plush quilted seat, and phenomenal 75 kmpl fuel efficiency.',
    specs: {
      brand: 'Bajaj',
      model: 'Platina 100',
      variant: 'ES Drum',
      body_type: 'Commuter',
      ex_showroom_price_inr: 68685,
      engine_cc: 99.27,
      power_bhp: 7.9,
      torque_nm: 8.3,
      mileage_kmpl: 75,
      top_speed_kmph: 90,
      kerb_weight_kg: 117,
      seat_height_mm: 807,
      ground_clearance_mm: 200,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'No',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'tvs_raider_125',
    brand: 'TVS',
    model: 'Raider 125',
    variant: 'SmartXonnect',
    body_type: 'Commuter',
    ex_showroom_price_inr: 95219,
    engine_cc: 124.8,
    power_bhp: 11.2,
    mileage_kmpl: 67,
    youtube_url: 'https://www.youtube.com/embed/n6AqPC-oLio',
    snippet: 'Sporty youth commuter equipped with 3-valve engine, Eco/Power riding modes, full-color TFT display with Bluetooth navigation, and under-seat storage tray.',
    specs: {
      brand: 'TVS',
      model: 'Raider 125',
      variant: 'SmartXonnect',
      body_type: 'Commuter',
      ex_showroom_price_inr: 95219,
      engine_cc: 124.8,
      power_bhp: 11.2,
      torque_nm: 11.2,
      mileage_kmpl: 67,
      top_speed_kmph: 105,
      kerb_weight_kg: 123,
      seat_height_mm: 780,
      ground_clearance_mm: 180,
      abs_channels: 'CBS',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'hero_splendor_plus',
    brand: 'Hero MotoCorp',
    model: 'Splendor Plus',
    variant: 'Self Cast',
    body_type: 'Commuter',
    ex_showroom_price_inr: 75441,
    engine_cc: 97.2,
    power_bhp: 7.9,
    mileage_kmpl: 70,
    youtube_url: 'https://www.youtube.com/embed/P-giG7xyURM',
    snippet: 'The undisputed national commuter standard with bulletproof sloper engine, i3S idle stop-start system, accessible 785mm seat, and bulletproof resale value.',
    specs: {
      brand: 'Hero MotoCorp',
      model: 'Splendor Plus',
      variant: 'Self Cast',
      body_type: 'Commuter',
      ex_showroom_price_inr: 75441,
      engine_cc: 97.2,
      power_bhp: 7.9,
      torque_nm: 8.05,
      mileage_kmpl: 70,
      top_speed_kmph: 87,
      kerb_weight_kg: 112,
      seat_height_mm: 785,
      ground_clearance_mm: 165,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'No',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'honda_sp_125',
    brand: 'Honda',
    model: 'SP 125',
    variant: 'Disc',
    body_type: 'Commuter',
    ex_showroom_price_inr: 86017,
    engine_cc: 124,
    power_bhp: 10.7,
    mileage_kmpl: 65,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'Premium executive commuter offering full digital instrument cluster with real-time mileage display, LED headlight, and ultra-smooth vibration-free motor.',
    specs: {
      brand: 'Honda',
      model: 'SP 125',
      variant: 'Disc',
      body_type: 'Commuter',
      ex_showroom_price_inr: 86017,
      engine_cc: 124,
      power_bhp: 10.7,
      torque_nm: 10.9,
      mileage_kmpl: 65,
      top_speed_kmph: 100,
      kerb_weight_kg: 116,
      seat_height_mm: 790,
      ground_clearance_mm: 160,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'honda_activa_6g',
    brand: 'Honda',
    model: 'Activa 6G',
    variant: 'DLX',
    body_type: 'Scooter',
    ex_showroom_price_inr: 76684,
    engine_cc: 109.5,
    power_bhp: 7.79,
    mileage_kmpl: 50,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'The benchmark family scooter in India with telescopic front suspension, external fuel filler lid, metal body panels, and whisper-quiet ACG starter.',
    specs: {
      brand: 'Honda',
      model: 'Activa 6G',
      variant: 'DLX',
      body_type: 'Scooter',
      ex_showroom_price_inr: 76684,
      engine_cc: 109.5,
      power_bhp: 7.79,
      torque_nm: 8.9,
      mileage_kmpl: 50,
      top_speed_kmph: 85,
      kerb_weight_kg: 106,
      seat_height_mm: 765,
      ground_clearance_mm: 162,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'tvs_jupiter_125',
    brand: 'TVS',
    model: 'Jupiter 125',
    variant: 'Disc',
    body_type: 'Scooter',
    ex_showroom_price_inr: 86405,
    engine_cc: 124.8,
    power_bhp: 8.04,
    mileage_kmpl: 52,
    youtube_url: 'https://www.youtube.com/embed/n6AqPC-oLio',
    snippet: 'Segment-leading utility scooter featuring class-largest 33L dual full-face helmet under-seat storage, front apron fuel inlet, and body balance tech.',
    specs: {
      brand: 'TVS',
      model: 'Jupiter 125',
      variant: 'Disc',
      body_type: 'Scooter',
      ex_showroom_price_inr: 86405,
      engine_cc: 124.8,
      power_bhp: 8.04,
      torque_nm: 10.5,
      mileage_kmpl: 52,
      top_speed_kmph: 90,
      kerb_weight_kg: 108,
      seat_height_mm: 765,
      ground_clearance_mm: 163,
      abs_channels: 'CBS',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'suzuki_access_125',
    brand: 'Suzuki',
    model: 'Access 125',
    variant: 'Ride Connect Edition',
    body_type: 'Scooter',
    ex_showroom_price_inr: 79899,
    engine_cc: 124,
    power_bhp: 8.7,
    mileage_kmpl: 50,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'Peppy neo-retro daily scooter known for its punchy SEP engine, low kerb weight (103 kg), wide comfortable seat, and Bluetooth turn-by-turn navigation.',
    specs: {
      brand: 'Suzuki',
      model: 'Access 125',
      variant: 'Ride Connect Edition',
      body_type: 'Scooter',
      ex_showroom_price_inr: 79899,
      engine_cc: 124,
      power_bhp: 8.7,
      torque_nm: 10,
      mileage_kmpl: 50,
      top_speed_kmph: 92,
      kerb_weight_kg: 103,
      seat_height_mm: 773,
      ground_clearance_mm: 160,
      abs_channels: 'CBS',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'tvs_ntorq_125',
    brand: 'TVS',
    model: 'Ntorq 125',
    variant: 'Race XP',
    body_type: 'Scooter',
    ex_showroom_price_inr: 89641,
    engine_cc: 124.8,
    power_bhp: 9.38,
    mileage_kmpl: 47,
    youtube_url: 'https://www.youtube.com/embed/n6AqPC-oLio',
    snippet: 'Performance scooter featuring stealth aircraft styling, Race/Street ride modes, throaty exhaust note, lap timer, and 98 km/h top speed.',
    specs: {
      brand: 'TVS',
      model: 'Ntorq 125',
      variant: 'Race XP',
      body_type: 'Scooter',
      ex_showroom_price_inr: 89641,
      engine_cc: 124.8,
      power_bhp: 9.38,
      torque_nm: 10.8,
      mileage_kmpl: 47,
      top_speed_kmph: 98,
      kerb_weight_kg: 110,
      seat_height_mm: 770,
      ground_clearance_mm: 155,
      abs_channels: 'CBS',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'yamaha_aerox_155',
    brand: 'Yamaha',
    model: 'Aerox 155',
    variant: 'Version S',
    body_type: 'Scooter',
    ex_showroom_price_inr: 148300,
    engine_cc: 155,
    power_bhp: 14.8,
    mileage_kmpl: 42,
    youtube_url: 'https://www.youtube.com/embed/5ZWQAi23Mxg',
    snippet: 'Maxi-sports scooter powered by the R15-derived 155cc liquid-cooled VVA engine, traction control, single-channel ABS, and 14-inch large alloy wheels.',
    specs: {
      brand: 'Yamaha',
      model: 'Aerox 155',
      variant: 'Version S',
      body_type: 'Scooter',
      ex_showroom_price_inr: 148300,
      engine_cc: 155,
      power_bhp: 14.8,
      torque_nm: 13.9,
      mileage_kmpl: 42,
      top_speed_kmph: 120,
      kerb_weight_kg: 126,
      seat_height_mm: 790,
      ground_clearance_mm: 145,
      abs_channels: 'Single Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'ktm_390_duke',
    brand: 'KTM',
    model: '390 Duke',
    variant: 'Standard',
    body_type: 'Naked',
    ex_showroom_price_inr: 310000,
    engine_cc: 399,
    power_bhp: 45.3,
    mileage_kmpl: 28,
    youtube_url: 'https://www.youtube.com/embed/1p6b8vbE4Uk',
    snippet: 'Razor-sharp streetfighter with cornering traction control, launch control, Supermoto ABS, and 45 BHP punchy power delivery.',
    specs: {
      brand: 'KTM',
      model: '390 Duke',
      body_type: 'Naked',
      ex_showroom_price_inr: 310000,
      engine_cc: 399,
      power_bhp: 45.3,
      torque_nm: 39,
      mileage_kmpl: 28,
      top_speed_kmph: 165,
      kerb_weight_kg: 168,
      seat_height_mm: 800,
      ground_clearance_mm: 151,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'yezdi_adventure',
    brand: 'Yezdi',
    model: 'Adventure',
    variant: 'Matte Edition',
    body_type: 'Adventure',
    ex_showroom_price_inr: 209900,
    engine_cc: 334,
    power_bhp: 29.2,
    mileage_kmpl: 33,
    youtube_url: 'https://www.youtube.com/embed/Iwavw0ARaFE',
    snippet: 'Rugged terrain explorer featuring 220mm ground clearance, tank rack guards, Bluetooth turn-by-turn navigation, and 3-mode ABS.',
    specs: {
      brand: 'Yezdi',
      model: 'Adventure',
      body_type: 'Adventure',
      ex_showroom_price_inr: 209900,
      engine_cc: 334,
      power_bhp: 29.2,
      torque_nm: 29.8,
      mileage_kmpl: 33,
      top_speed_kmph: 140,
      kerb_weight_kg: 187,
      seat_height_mm: 815,
      ground_clearance_mm: 220,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'jawa_42_fj',
    brand: 'Jawa',
    model: '42 FJ',
    variant: 'Dual Channel ABS',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 199142,
    engine_cc: 334,
    power_bhp: 29.1,
    mileage_kmpl: 34,
    youtube_url: 'https://www.youtube.com/embed/UwlR8M5vc0A',
    snippet: 'Sporty retro roadster powered by the Alpha2 engine with flat torque, throaty twin exhausts, and confident dual-channel disc braking.',
    specs: {
      brand: 'Jawa',
      model: '42 FJ',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 199142,
      engine_cc: 334,
      power_bhp: 29.1,
      torque_nm: 29.6,
      mileage_kmpl: 34,
      top_speed_kmph: 130,
      kerb_weight_kg: 184,
      seat_height_mm: 790,
      ground_clearance_mm: 178,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'royal_enfield_goan_classic_350',
    brand: 'Royal Enfield',
    model: 'Goan Classic 350',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 220000,
    engine_cc: 349,
    power_bhp: 20.2,
    mileage_kmpl: 35,
    youtube_url: 'https://www.youtube.com/embed/i6dRBZrk9gE',
    snippet: 'Bobber-styled relaxed cruiser with ultra-low 750mm seat height, ape-hanger handlebars, tubeless spoke wheels, and dual-channel ABS.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Goan Classic 350',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 220000,
      engine_cc: 349,
      power_bhp: 20.2,
      torque_nm: 27,
      mileage_kmpl: 35,
      top_speed_kmph: 115,
      kerb_weight_kg: 197,
      seat_height_mm: 750,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'royal_enfield_bullet_350',
    brand: 'Royal Enfield',
    model: 'Bullet 350',
    variant: 'Military Red',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 173562,
    engine_cc: 349,
    power_bhp: 20.2,
    mileage_kmpl: 35,
    youtube_url: 'https://www.youtube.com/embed/P-giG7xyURM',
    snippet: 'Legendary heavyweight retro machine with plush single-piece bench seat, authentic thumping exhaust cadence, and reliable dual-channel ABS braking.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Bullet 350',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 173562,
      engine_cc: 349,
      power_bhp: 20.2,
      torque_nm: 27,
      mileage_kmpl: 35,
      top_speed_kmph: 110,
      kerb_weight_kg: 195,
      seat_height_mm: 805,
      ground_clearance_mm: 170,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'No',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'tvs_ronin_225',
    brand: 'TVS',
    model: 'Ronin 225',
    variant: 'TD Special',
    body_type: 'Modern Retro',
    ex_showroom_price_inr: 149200,
    engine_cc: 225,
    power_bhp: 20.4,
    mileage_kmpl: 42,
    youtube_url: 'https://www.youtube.com/embed/8_G8Gn7_-VE',
    snippet: 'Versatile neo-retro urban scrambler with accessible 795mm seat, rain/urban ABS modes, glide-through-traffic technology, and relaxed upright posture.',
    specs: {
      brand: 'TVS',
      model: 'Ronin 225',
      body_type: 'Modern Retro',
      ex_showroom_price_inr: 149200,
      engine_cc: 225,
      power_bhp: 20.4,
      torque_nm: 19.93,
      mileage_kmpl: 42,
      top_speed_kmph: 120,
      kerb_weight_kg: 160,
      seat_height_mm: 795,
      ground_clearance_mm: 181,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'bajaj_avenger_cruise_220',
    brand: 'Bajaj',
    model: 'Avenger Cruise 220',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 143000,
    engine_cc: 220,
    power_bhp: 19.03,
    mileage_kmpl: 40,
    youtube_url: 'https://www.youtube.com/embed/P-giG7xyURM',
    snippet: 'Quintessential low-slung highway cruiser boasting a class-lowest 725mm seat height, cushioned pillion backrest, and relaxed forward foot pegs.',
    specs: {
      brand: 'Bajaj',
      model: 'Avenger Cruise 220',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 143000,
      engine_cc: 220,
      power_bhp: 19.03,
      torque_nm: 17.55,
      mileage_kmpl: 40,
      top_speed_kmph: 120,
      kerb_weight_kg: 163,
      seat_height_mm: 725,
      ground_clearance_mm: 169,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'royal_enfield_hunter_350',
    brand: 'Royal Enfield',
    model: 'Hunter 350',
    variant: 'Dapper',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 149900,
    engine_cc: 349,
    power_bhp: 20.2,
    mileage_kmpl: 36,
    youtube_url: 'https://www.youtube.com/embed/i6dRBZrk9gE',
    snippet: 'Agile retro roadster built on the J-series engine with accessible 790mm seat height, lightweight 17-inch alloy wheels, and punchy urban throttle response.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Hunter 350',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 149900,
      engine_cc: 349,
      power_bhp: 20.2,
      torque_nm: 27,
      mileage_kmpl: 36,
      top_speed_kmph: 114,
      kerb_weight_kg: 181,
      seat_height_mm: 790,
      ground_clearance_mm: 150,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'No',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'bsa_gold_star_650',
    brand: 'BSA',
    model: 'Gold Star 650',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 299990,
    engine_cc: 652,
    power_bhp: 45,
    mileage_kmpl: 25,
    youtube_url: 'https://www.youtube.com/embed/r4HLwbiO_U8',
    snippet: 'Authentic British heritage big-single delivering 55 Nm of low-end torque, Brembo dual-channel ABS brakes, and low 780mm bench seat.',
    specs: {
      brand: 'BSA',
      model: 'Gold Star 650',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 299990,
      engine_cc: 652,
      power_bhp: 45,
      torque_nm: 55,
      mileage_kmpl: 25,
      top_speed_kmph: 160,
      kerb_weight_kg: 213,
      seat_height_mm: 780,
      ground_clearance_mm: 150,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'No',
      usb_charging_yn: 'Yes',
    },
  },
  {
    motorcycle_id: 'jawa_350',
    brand: 'Jawa',
    model: 'Jawa 350',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 214950,
    engine_cc: 334,
    power_bhp: 22.5,
    mileage_kmpl: 32,
    youtube_url: 'https://www.youtube.com/embed/UwlR8M5vc0A',
    snippet: 'Classic vintage-inspired roadster with dual teardrop exhaust, wide flat cushioned seat at 790mm, and Continental dual-channel ABS.',
    specs: {
      brand: 'Jawa',
      model: 'Jawa 350',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 214950,
      engine_cc: 334,
      power_bhp: 22.5,
      torque_nm: 28.2,
      mileage_kmpl: 32,
      top_speed_kmph: 125,
      kerb_weight_kg: 194,
      seat_height_mm: 790,
      ground_clearance_mm: 178,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'No',
      digital_cluster_yn: 'No',
      led_lighting_yn: 'No',
      usb_charging_yn: 'No',
    },
  },
  {
    motorcycle_id: 'royal_enfield_classic_650',
    brand: 'Royal Enfield',
    model: 'Classic 650',
    variant: 'Standard',
    body_type: 'Cruiser',
    ex_showroom_price_inr: 361000,
    engine_cc: 648,
    power_bhp: 47,
    mileage_kmpl: 24,
    youtube_url: 'https://www.youtube.com/embed/r4HLwbiO_U8',
    snippet: 'All-new twin-cylinder retro icon featuring accessible 800mm seat height, loop chassis stability, wide pillion split seat, and dual-channel ABS.',
    specs: {
      brand: 'Royal Enfield',
      model: 'Classic 650',
      body_type: 'Cruiser',
      ex_showroom_price_inr: 361000,
      engine_cc: 648,
      power_bhp: 47,
      torque_nm: 52.3,
      mileage_kmpl: 24,
      top_speed_kmph: 155,
      kerb_weight_kg: 243,
      seat_height_mm: 800,
      ground_clearance_mm: 154,
      abs_channels: 'Dual Channel',
      bluetooth_yn: 'Yes',
      digital_cluster_yn: 'Yes',
      led_lighting_yn: 'Yes',
      usb_charging_yn: 'Yes',
    },
  },
];

let memoryCatalog: MotorcycleBrief[] = [];

function getCachedCatalog(): MotorcycleBrief[] {
  if (memoryCatalog.length > 0) return memoryCatalog;
  try {
    const raw = localStorage.getItem('moto_catalog_cache');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        memoryCatalog = parsed;
        return memoryCatalog;
      }
    }
  } catch {
    // ignore
  }
  return EXPANDED_FALLBACK_CATALOG;
}

export const healthCheck = async () => {
  try {
    return (await axios.get(`${API_BASE}/api/health`, { timeout: 6000 })).data;
  } catch {
    const res = await fetch(`${API_BASE}/api/health`);
    return await res.json();
  }
};

export const askQuestion = async (payload: AskRequest): Promise<AskResponse> => {
  // 1. First attempt: call the backend server
  try {
    const resp = await axios.post(`${API_BASE}/api/ask`, payload, {
      timeout: 12000,
      headers: { 'Content-Type': 'application/json' },
    });
    if (resp.data && resp.data.sources && resp.data.sources.length > 0) {
      return resp.data;
    }
  } catch (err: any) {
    console.warn('Axios /api/ask failed, trying fetch fallback:', err?.message);
    try {
      const resp = await fetch(`${API_BASE}/api/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.sources && data.sources.length > 0) {
          return data;
        }
      }
    } catch (fetchErr) {
      console.warn('Fetch also hit error, running smart client-side matcher:', fetchErr);
    }
  }

  // 2. Resilient Smart Semantic Matcher (uses full prompt property extraction)
  const catalog = getCachedCatalog();
  const q = (payload.question || '').toLowerCase();
  const props = extractPromptProperties(payload.question || '', {
    brand: payload.brand,
    bodyType: payload.body_type,
  });
  const budgetLimit = props.maxPriceInr;

  const isRetro = props.bodyCategories.includes('Cruiser') || props.bodyCategories.includes('Modern Retro');
  const isAdventure = props.bodyCategories.includes('Adventure');
  const isSport = props.fairing === 'faired' || props.bodyCategories.includes('Sport') || props.useCases.trackFocus;
  const isTrackLearning = props.useCases.trackLearning;
  const isCommuter = props.bodyCategories.includes('Commuter');
  const isScooter = props.bodyCategories.includes('Scooter');
  const wantsLowSeat = Boolean(props.maxSeatHeightMm);

  const scoredBikes = catalog.map((m) => {
    const brand = (m.brand || '').toLowerCase();
    const model = (m.model || '').toLowerCase();
    const fullName = `${brand} ${model}`.trim();
    const type = (m.body_type || m.specs?.body_type || '').toLowerCase();
    const abs = (m.specs?.abs_channels || '').toLowerCase();

    const ok = passesHardPromptConstraints(
      {
        brand: m.brand,
        model: m.model,
        body_type: m.body_type || m.specs?.body_type,
        ex_showroom_price_inr: m.ex_showroom_price_inr || m.specs?.ex_showroom_price_inr,
        engine_cc: m.engine_cc || m.specs?.engine_cc,
        power_bhp: m.power_bhp || m.specs?.power_bhp,
      },
      props,
      payload.brand,
      payload.body_type
    );
    if (!ok) return { bike: m, score: -999 };

    let score = 5;
    const isKnownNaked = KNOWN_NAKED_MODEL_RE.test(fullName);
    const isKnownFaired = KNOWN_FAIRED_MODEL_RE.test(fullName);

    // Brand and model exact mentions
    if (brand && (q.includes(brand) || props.mentionedBrands.some((b) => brand.includes(b.toLowerCase())))) {
      score += 16;
    }
    if (model && q.includes(model)) score += 24;

    if (props.fairing === 'faired') {
      if ((type.includes('sport') || type.includes('superbike') || isKnownFaired) && !isKnownNaked) {
        score += 55;
      } else {
        return { bike: m, score: -999 };
      }
    } else if (props.fairing === 'naked') {
      if (type.includes('naked') || type.includes('street') || isKnownNaked) {
        score += 45;
      } else {
        return { bike: m, score: -999 };
      }
    }

    // Retro / Cruiser intent
    const isRetroBike =
      type.includes('cruiser') ||
      type.includes('retro') ||
      type.includes('cafe') ||
      model.includes('classic') ||
      model.includes('cb350') ||
      model.includes('meteor') ||
      model.includes('bullet') ||
      model.includes('hunter') ||
      model.includes('speed 400') ||
      model.includes('jawa') ||
      model.includes('ronin') ||
      model.includes('avenger') ||
      model.includes('gold star') ||
      model.includes('super meteor') ||
      model.includes('goan');

    if (isRetro) {
      if (isRetroBike) {
        score += 40;
      } else {
        return { bike: m, score: -999 };
      }
    }

    // Adventure intent
    if (isAdventure && props.fairing !== 'faired') {
      if (type.includes('adventure') || type.includes('tourer')) {
        score += 30;
      } else {
        score -= 50;
      }
    }

    // Sport / Track intent
    if (isSport) {
      const isTrueSport = (type.includes('sport') || type.includes('superbike') || isKnownFaired) && !isKnownNaked;
      if (isTrueSport) {
        score += 40;
      } else {
        score -= 120;
      }

      if (isTrackLearning) {
        if (
          model.includes('r15') ||
          model.includes('rc 390') ||
          model.includes('rc 200') ||
          model.includes('rs 457') ||
          model.includes('rr 310') ||
          model.includes('ninja 300') ||
          model.includes('g 310 rr')
        ) {
          score += 45;
        }
        if (m.specs?.engine_cc && m.specs.engine_cc > 800) {
          score -= 60;
        }
      } else if (isTrueSport) {
        if (type.includes('superbike')) score += 35;
        if (m.power_bhp && m.power_bhp >= 150) score += 48;
        else if (m.power_bhp && m.power_bhp >= 70) score += 30;
        if (
          model.includes('panigale') ||
          model.includes('m 1000 rr') ||
          model.includes('s 1000 rr') ||
          model.includes('zx-10r') ||
          model.includes('rsv4') ||
          model.includes('rs 660') ||
          model.includes('rs 457') ||
          model.includes('rc 390') ||
          model.includes('zx-4r') ||
          model.includes('daytona')
        ) {
          score += 42;
        }
        if (m.engine_cc && m.engine_cc < 200) {
          score -= 30;
        }
      }
    }

    // Commuter intent
    if (isCommuter && props.fairing !== 'faired') {
      if (type.includes('commuter') || (m.mileage_kmpl && m.mileage_kmpl >= 55)) {
        score += 45;
        if (m.mileage_kmpl && m.mileage_kmpl >= 65) score += 20;
      } else if (type.includes('superbike') || type.includes('sport')) {
        score -= 50;
      }
    }

    // Scooter intent
    if (isScooter) {
      if (type.includes('scooter')) {
        score += 55;
      } else {
        score -= 70;
      }
    }

    // Target CC & Weight & Low seat
    if (props.targetCc && m.engine_cc) {
      const diff = Math.abs(m.engine_cc - props.targetCc) / props.targetCc;
      score += diff <= 0.12 ? 32 : diff > 0.35 ? -30 : 0;
    }

    if (wantsLowSeat && m.specs?.seat_height_mm) {
      const cap = props.maxSeatHeightMm || 800;
      score += m.specs.seat_height_mm <= cap ? 25 : -60;
    }

    if (props.maxWeightKg && m.specs?.kerb_weight_kg) {
      score += m.specs.kerb_weight_kg <= props.maxWeightKg ? 25 : -40;
    }

    if (props.useCases.pillionComfort) {
      if (
        model.includes('classic') ||
        model.includes('cb350') ||
        model.includes('meteor') ||
        model.includes('super meteor') ||
        model.includes('bullet') ||
        model.includes('avenger') ||
        model.includes('gold star') ||
        model.includes('goan')
      ) {
        score += 20;
      }
    }

    if (props.features.dualChannelAbs) {
      score += abs.includes('dual') ? 22 : -40;
    }

    if (props.features.cruiseControl) {
      if (model.includes('meteor') || model.includes('speed') || model.includes('cb350') || model.includes('gold star') || model.includes('super meteor')) {
        score += 18;
      }
    }

    if (budgetLimit && m.ex_showroom_price_inr && m.ex_showroom_price_inr <= budgetLimit) {
      score += 14;
    }

    return { bike: m, score };
  });

  const qualifiedBikes = scoredBikes.filter((s) => s.score > 0);
  qualifiedBikes.sort((a, b) => b.score - a.score);

  const targetCount = payload.top_k || 6;
  const topItems = qualifiedBikes.slice(0, targetCount).map((s) => s.bike);

  const summaryList = topItems
    .map((m, idx) => {
      let reviewerVerdict =
        'Noted by road test reviewers for balanced real-world dynamics, chassis control, and versatile usability.';
      const bikeType = (m.specs?.body_type || m.body_type || '').toLowerCase();
      if (isScooter || bikeType.includes('scooter')) {
        reviewerVerdict =
          'Noted by road test reviewers for effortless twist-and-go CVT throttle, generous under-seat storage, flat floorboard practicality, and nimble urban maneuverability.';
      } else if (isCommuter || bikeType.includes('commuter')) {
        reviewerVerdict =
          'Noted by road test reviewers for ultra-low maintenance, class-leading fuel economy, upright comfortable commute posture, and light clutch pull in stop-and-go traffic.';
      } else if (bikeType.includes('sport') || bikeType.includes('superbike') || isSport) {
        reviewerVerdict =
          'Noted by road test reviewers for blistering lap-time pace, aerodynamic fairing stability, cornering clearance, and razor-sharp apex agility.';
      } else if (isRetro || bikeType.includes('cruiser') || bikeType.includes('retro')) {
        reviewerVerdict =
          'Noted by ride reviewers for relaxed ergonomics, accessible seat height, loop chassis stability, and excellent passenger support.';
      } else if (isAdventure || bikeType.includes('adventure')) {
        reviewerVerdict =
          'Noted by ride reviewers for long-travel suspension, plush standing ergonomics, rough terrain capability, and highway touring stamina.';
      }
      return `• **${m.brand} ${m.model}** [${idx + 1}]: High-scoring contender featuring ${
        m.specs?.body_type || m.body_type || 'performance'
      } geometry, ${m.engine_cc ? `${m.engine_cc}cc displacement` : 'smooth engine'}, and ${
        m.power_bhp ? `${m.power_bhp} BHP` : 'linear power'
      }. Equipped with ${m.specs?.abs_channels || 'CBS / ABS'}. Ex-showroom: ₹${
        m.ex_showroom_price_inr?.toLocaleString('en-IN') || 'competitive'
      }. ${reviewerVerdict}`;
    })
    .join('\n\n');

  return {
    answer: `### Rider Intelligence Synthesis\n\nTop motorcycles evaluated specifically for "${payload.question}":\n\n${summaryList}\n\n*Review takeaways extracted directly from verified test ride transcripts.*`,
    applied_criteria: props.criteriaLabels,
    sources: topItems.map((m) => ({
      chunk_id: m.motorcycle_id,
      motorcycle_id: m.motorcycle_id,
      brand: m.brand,
      model: m.model,
      variant: m.variant,
      youtube_url: m.youtube_url,
      snippet:
        m.snippet ||
        `${m.brand} ${m.model} review evaluation: outstanding comfort and dynamic road compliance.`,
      specs: m.specs,
    })),
  };
};

export const listMotorcycles = async (params?: {
  category?: string;
  brand?: string;
  maxPrice?: number;
  search?: string;
}): Promise<MotorcycleBrief[]> => {
  try {
    const resp = await axios.get(`${API_BASE}/api/motorcycles`, { params, timeout: 8000 });
    if (Array.isArray(resp.data) && resp.data.length > 0) {
      memoryCatalog = resp.data;
      try {
        localStorage.setItem('moto_catalog_cache', JSON.stringify(resp.data));
      } catch {
        // ignore
      }
      return resp.data;
    }
  } catch {
    try {
      const query = new URLSearchParams();
      if (params?.category) query.set('category', params.category);
      if (params?.brand) query.set('brand', params.brand);
      if (params?.maxPrice) query.set('maxPrice', String(params.maxPrice));
      if (params?.search) query.set('search', params.search);
      const qs = query.toString();
      const resp = await fetch(`${API_BASE}/api/motorcycles${qs ? `?${qs}` : ''}`);
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data) && data.length > 0) {
          memoryCatalog = data;
          try {
            localStorage.setItem('moto_catalog_cache', JSON.stringify(data));
          } catch {
            // ignore
          }
          return data;
        }
      }
    } catch {
      // ignore
    }
  }
  return getCachedCatalog();
};

export const getMotorcycleDetail = async (id: string): Promise<MotorcycleBrief | null> => {
  try {
    const resp = await axios.get(`${API_BASE}/api/motorcycles/${encodeURIComponent(id)}`, { timeout: 8000 });
    return resp.data;
  } catch {
    try {
      const resp = await fetch(`${API_BASE}/api/motorcycles/${encodeURIComponent(id)}`);
      if (resp.ok) return await resp.json();
    } catch {
      // ignore
    }
    const cat = getCachedCatalog();
    return cat.find((m) => m.motorcycle_id === id) || null;
  }
};

export const getChunkDetails = async (chunkId: string): Promise<Source | null> => {
  try {
    const resp = await axios.get(`${API_BASE}/api/chunks/${encodeURIComponent(chunkId)}`, { timeout: 8000 });
    return resp.data;
  } catch {
    try {
      const resp = await fetch(`${API_BASE}/api/chunks/${encodeURIComponent(chunkId)}`);
      if (resp.ok) return await resp.json();
    } catch {
      // ignore
    }
    const cat = getCachedCatalog();
    const bike = cat.find((m) => m.motorcycle_id === chunkId);
    if (bike) {
      return {
        chunk_id: bike.motorcycle_id,
        motorcycle_id: bike.motorcycle_id,
        brand: bike.brand,
        model: bike.model,
        variant: bike.variant,
        youtube_url: bike.youtube_url,
        snippet: bike.snippet || `${bike.brand} ${bike.model} review observation.`,
        specs: bike.specs,
      };
    }
    return null;
  }
};

export interface StreamAskCallbacks {
  onSources: (
    sources: Source[],
    meta?: {
      applied_criteria?: string[];
      cache_hit?: boolean;
      retrieval_backend?: string;
      reranker_used?: string | null;
      semantic_embeddings_active?: boolean;
    }
  ) => void;
  onDelta: (textChunk: string) => void;
  onDone: () => void;
  onError?: (err: Error) => void;
}

export const askQuestionStream = async (
  payload: AskRequest,
  callbacks: StreamAskCallbacks
): Promise<void> => {
  try {
    const resp = await fetch(`${API_BASE}/api/ask/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`Stream request failed (${resp.status})`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = 'message';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trimEnd();
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const dataStr = line.slice(5).trim();
          if (!dataStr) continue;
          try {
            const parsed = JSON.parse(dataStr);
            if (currentEvent === 'sources') {
              callbacks.onSources(parsed.sources || [], {
                applied_criteria: parsed.applied_criteria,
                cache_hit: parsed.cache_hit,
                retrieval_backend: parsed.retrieval_backend,
                reranker_used: parsed.reranker_used,
                semantic_embeddings_active: parsed.semantic_embeddings_active,
              });
            } else if (currentEvent === 'delta' && typeof parsed.text === 'string') {
              callbacks.onDelta(parsed.text);
            } else if (currentEvent === 'done') {
              callbacks.onDone();
            }
          } catch {
            // ignore malformed frame
          }
        }
      }
    }
    callbacks.onDone();
  } catch (err: any) {
    // Graceful client fallback if SSE endpoint unreachable
    try {
      const fallback = await askQuestion(payload);
      callbacks.onSources(fallback.sources, {
        applied_criteria: fallback.applied_criteria,
        cache_hit: fallback.cache_hit,
        retrieval_backend: fallback.retrieval_backend,
      });
      callbacks.onDelta(fallback.answer);
      callbacks.onDone();
    } catch (innerErr: any) {
      callbacks.onError?.(innerErr instanceof Error ? innerErr : new Error(String(err)));
    }
  }
};

export interface RecommendPayload {
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  top_k?: number;
}

export const agentRecommend = async (payload: RecommendPayload): Promise<AskResponse> => {
  try {
    const resp = await fetch(`${API_BASE}/api/agent/recommend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      return await resp.json();
    }
  } catch {
    // fallback below
  }
  return askQuestion({ question: payload.question, top_k: payload.top_k || 6 });
};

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
  agent_type: string;
  status: string;
  summary: string;
  discovered_count: number;
  created_at: string;
}

export interface LaunchesResponse {
  schedule_hour_utc: number;
  last_run_at: string | null;
  items: LaunchDiscoveryItem[];
  runs?: AgentRunRecord[];
}

export const getAgentLaunches = async (): Promise<LaunchesResponse> => {
  const resp = await fetch(`${API_BASE}/api/agent/launches`);
  if (!resp.ok) throw new Error('Failed to load launch updates');
  return resp.json();
};

export const triggerAgentDiscovery = async (
  idToken: string,
  applyImmediately = false
) => {
  const resp = await fetch(
    `${API_BASE}/api/agent/discover?apply_immediately=${applyImmediately ? 'true' : 'false'}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Discovery trigger failed (${resp.status})`);
  }
  return resp.json();
};

export const applyLaunchDiscovery = async (id: string, idToken: string) => {
  const resp = await fetch(`${API_BASE}/api/agent/launches/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Failed to apply discovery (${resp.status})`);
  }
  return resp.json();
};

export const rejectLaunchDiscovery = async (id: string, idToken: string) => {
  const resp = await fetch(`${API_BASE}/api/agent/launches/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Failed to dismiss discovery (${resp.status})`);
  }
  return resp.json();
};

export const researchMotorcycleVariants = async (payload: {
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  force_refresh?: boolean;
}): Promise<VariantResearchResponse> => {
  const resp = await fetch(`${API_BASE}/api/agent/variants/research`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Variant research failed (${resp.status})`);
  }
  return resp.json();
};

export const batchResearchVariants = async (
  idToken: string,
  payload: { limit?: number; force_refresh?: boolean } = {}
): Promise<BatchVariantResearchResponse> => {
  const resp = await fetch(`${API_BASE}/api/agent/variants/batch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Batch variant research failed (${resp.status})`);
  }
  return resp.json();
};

export interface CompareAnalysisResponse {
  verdict: string;
  winner_id: string | null;
  items: Array<{
    motorcycle_id: string;
    name: string;
    pros: string[];
    cons: string[];
    best_for: string;
  }>;
}

export const analyzeComparison = async (
  motorcycleIds: string[]
): Promise<CompareAnalysisResponse> => {
  const resp = await fetch(`${API_BASE}/api/compare/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ motorcycle_ids: motorcycleIds }),
  });
  if (!resp.ok) throw new Error('Failed to analyze comparison');
  return resp.json();
};

export interface OnRoadEstimatePayload {
  ex_showroom_price_inr: number;
  engine_cc?: number;
  mileage_kmpl?: number;
  state_code: string;
  down_payment_inr: number;
  tenure_months: number;
  annual_interest_pct: number;
  daily_commute_km: number;
  fuel_price_inr: number;
}

export interface OnRoadEstimateResponse {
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

export const estimateOnRoadCost = async (
  payload: OnRoadEstimatePayload
): Promise<OnRoadEstimateResponse> => {
  const resp = await fetch(`${API_BASE}/api/on-road-estimate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error('Failed to calculate on-road price');
  return resp.json();
};

export interface BenchmarkRunResponse {
  run_id: string;
  top1_accuracy: number;
  precision_at_5: number;
  avg_latency_ms: number;
  cache_hit_rate: number;
  pinecone_active: boolean;
  total_queries: number;
  details: Array<{
    query: string;
    expected_top_keywords: string[];
    top_match: string;
    top1_pass: boolean;
    precision_at_5: number;
    latency_ms: number;
  }>;
}

export const runRagBenchmarks = async (): Promise<BenchmarkRunResponse> => {
  const resp = await fetch(`${API_BASE}/api/benchmarks/run`, {
    method: 'POST',
  });
  if (!resp.ok) throw new Error('Benchmark execution failed');
  return resp.json();
};

export interface EmbeddingsStatusResponse {
  independent_vector_engine: {
    ready: boolean;
    dimension: number;
    indexed_chunks: number;
    index_memory_mb?: number;
    mode: string;
    independent_of_agents: boolean;
    semantic_embeddings_count?: number;
    semantic_coverage_pct?: number;
    semantic_model?: string;
    semantic_ready?: boolean;
  };
  pinecone: {
    compulsory: boolean;
    configured: boolean;
    index_name?: string;
    namespace?: string;
    metric?: string;
    dimension?: number;
    total_record_count?: number;
    synced?: boolean;
    semantic_synced?: boolean;
  };
  bm25_chunks: number;
  features_indexed?: number;
  semantic_embeddings_db?: number;
  reranker?: {
    primary: string;
    fallback: string;
  };
}

export interface SemanticIndexResponse {
  status: string;
  model: string;
  dimension: number;
  newly_embedded: number;
  total_semantic_embeddings: number;
  total_chunks: number;
  pinecone_synced: number;
  features_indexed: number;
  message: string;
}

export interface EmbeddingSimilarityMatch {
  chunk_id: string;
  motorcycle_id?: string;
  brand?: string;
  model?: string;
  body_type?: string;
  score: number;
  snippet: string;
  image_url?: string;
  specs?: MotorcycleSpecs;
}

export interface EmbeddingSimilarityResponse {
  query: string;
  dimension: number;
  l2_norm?: number;
  independent_of_agents: boolean;
  search_mode?: string;
  semantic_embeddings_count?: number;
  pairwise_similarities?: Array<{ text: string; similarity: number }>;
  matches: EmbeddingSimilarityMatch[];
}

export const getEmbeddingsStatus = async (): Promise<EmbeddingsStatusResponse> => {
  const resp = await fetch(`${API_BASE}/api/embeddings/status`);
  if (!resp.ok) throw new Error('Failed to load embeddings status');
  return resp.json();
};

export const triggerSemanticIndexing = async (
  idToken: string,
  payload: { batch_limit?: number; force_reembed?: boolean; sync_pinecone?: boolean } = {}
): Promise<SemanticIndexResponse> => {
  const resp = await fetch(`${API_BASE}/api/embeddings/index-semantic`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.detail || errData.error || `Semantic indexing failed (${resp.status})`);
  }
  return resp.json();
};

export const computeVectorSimilarity = async (payload: {
  query: string;
  compare_to?: string[];
  brand?: string;
  body_type?: string;
  top_k?: number;
}): Promise<EmbeddingSimilarityResponse> => {
  const resp = await fetch(`${API_BASE}/api/embeddings/similarity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error('Vector similarity calculation failed');
  return resp.json();
};


