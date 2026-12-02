export interface ExtractedPromptProperties {
  fairing?: 'faired' | 'naked';
  bodyCategories: string[];
  minPriceInr?: number;
  maxPriceInr?: number;
  targetCc?: number;
  minCc?: number;
  maxCc?: number;
  cylinders?: 'single' | 'twin' | 'triple' | 'four';
  minBhp?: number;
  maxBhp?: number;
  minMileageKmpl?: number;
  maxWeightKg?: number;
  maxSeatHeightMm?: number;
  features: {
    dualChannelAbs: boolean;
    tractionControl: boolean;
    quickshifter: boolean;
    cruiseControl: boolean;
    bluetoothTft: boolean;
  };
  useCases: {
    trackFocus: boolean;
    trackLearning: boolean;
    pillionComfort: boolean;
    cityCommute: boolean;
    highwayTouring: boolean;
    offRoad: boolean;
  };
  mentionedBrands: string[];
  isComparisonQuery: boolean;
  criteriaLabels: string[];
}

export interface MotorcycleMatchCandidate {
  brand?: string;
  model?: string;
  variant?: string;
  body_type?: string;
  ex_showroom_price_inr?: number;
  engine_cc?: number;
  power_bhp?: number;
  mileage_kmpl?: number;
  kerb_weight_kg?: number;
  seat_height_mm?: number;
  abs_channels?: string;
  bluetooth_yn?: string;
  digital_cluster_yn?: string;
  text?: string;
}

const KNOWN_BRANDS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\broyal\s*enfield\b/i, canonical: 'Royal Enfield' },
  { pattern: /\bhero\s*motocorp\b|\bhero\b/i, canonical: 'Hero' },
  { pattern: /\bbmw(\s*motorrad)?\b/i, canonical: 'BMW Motorrad' },
  { pattern: /\bharley[- ]?davidson\b/i, canonical: 'Harley-Davidson' },
  { pattern: /\bkawasaki\b/i, canonical: 'Kawasaki' },
  { pattern: /\bducati\b/i, canonical: 'Ducati' },
  { pattern: /\baprilia\b/i, canonical: 'Aprilia' },
  { pattern: /\btriumph\b/i, canonical: 'Triumph' },
  { pattern: /\byamaha\b/i, canonical: 'Yamaha' },
  { pattern: /\bktm\b/i, canonical: 'KTM' },
  { pattern: /\btvs\b/i, canonical: 'TVS' },
  { pattern: /\bhonda\b/i, canonical: 'Honda' },
  { pattern: /\bsuzuki\b/i, canonical: 'Suzuki' },
  { pattern: /\bbajaj\b/i, canonical: 'Bajaj' },
  { pattern: /\bjawa\b/i, canonical: 'Jawa' },
  { pattern: /\byezdi\b/i, canonical: 'Yezdi' },
  { pattern: /\bhusqvarna\b/i, canonical: 'Husqvarna' },
  { pattern: /\bbenza|\bbenelli\b/i, canonical: 'Benelli' },
  { pattern: /\bbsa\b/i, canonical: 'BSA' },
  { pattern: /\bather\b/i, canonical: 'Ather' },
  { pattern: /\bola\b/i, canonical: 'Ola' },
  { pattern: /\brevolt\b/i, canonical: 'Revolt' },
  { pattern: /\bultraviolette\b/i, canonical: 'Ultraviolette' },
];

// Models that are unmistakably unfaired/naked streetfighters (even if CSV tags e.g. CB1000 Hornet as superbike)
export const KNOWN_NAKED_MODEL_RE =
  /\b(z900|z650|z500|z\s*h2|street\s*triple|speed\s*triple|streetfighter|tuono|monster|hypermotard|hornet|cb1000|cb750|duke|mt[-\s]?15|mt[-\s]?03|mt[-\s]?09|apache\s*rtr|rtr\s*\d+|dominar|pulsar\s*ns|ns\s*\d+|gsx[-\s]?8s|trident|svartpilen|vitpilen|guerrilla|xtreme|fz[-\s]?x|fz\s*25|fz\s*s|speed\s*400|speed\s*t4|scrambler|srk\s*400|350r)\b/i;

// Models that are genuinely faired sport / supersport / superbike machines
export const KNOWN_FAIRED_MODEL_RE =
  /\b(panigale|yzf[-\s]?r15|r15|yzf[-\s]?r3|r3|rc\s*125|rc\s*200|rc\s*390|rs\s*457|rs\s*660|rsv4|ninja|zx[-\s]?4r|zx[-\s]?4rr|zx[-\s]?6r|zx[-\s]?10r|s\s*1000\s*rr|m\s*1000\s*rr|fireblade|cbr|apache\s*rr\s*310|rr\s*310|g\s*310\s*rr|gixxer\s*sf|gsx[-\s]?8r|hayabusa|karizma\s*xmr|pulsar\s*rs|rs\s*200|daytona|350x|f77)\b/i;

function parsePriceAmount(numStr: string, unitStr: string): number {
  const num = parseFloat(numStr);
  if (isNaN(num) || num <= 0) return 0;
  const u = unitStr.toLowerCase();
  if (u.startsWith('k') || u.includes('thousand')) return num * 1000;
  return num * 100000;
}

export function extractPromptProperties(
  rawQuery: string,
  explicit?: { brand?: string; bodyType?: string; maxPriceInr?: number }
): ExtractedPromptProperties {
  const q = rawQuery
    .toLowerCase()
    .replace(/\bmotorcyle\b/g, 'motorcycle')
    .replace(/\bcontrole\b/g, 'control')
    .replace(/\bcruize\b/g, 'cruise')
    .replace(/\bhimalyan\b/g, 'himalayan');

  const criteriaLabels: string[] = [];

  // 1. Price Extraction (under / above / between)
  let minPriceInr: number | undefined;
  let maxPriceInr: number | undefined = explicit?.maxPriceInr;

  const rangeMatch = q.match(
    /(?:between|from)?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:lakh|lakhs|l\b|k)?\s*(?:to|and|-|–)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k|thousand)/i
  );
  if (rangeMatch && !q.includes('km/h') && !q.includes('kmph')) {
    const low = parsePriceAmount(rangeMatch[1], rangeMatch[3]);
    const high = parsePriceAmount(rangeMatch[2], rangeMatch[3]);
    if (low > 0 && high > low && high >= 50000) {
      minPriceInr = low;
      maxPriceInr = maxPriceInr ? Math.min(maxPriceInr, high) : high;
    }
  }

  if (!maxPriceInr) {
    const underMatch = q.match(
      /(?:under|below|within|less\s+than|max(?:imum)?(?:\s+budget)?|upto|up\s+to|budget(?:\s+of)?|<=?)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k\b|thousand)/i
    );
    if (underMatch) {
      const parsed = parsePriceAmount(underMatch[1], underMatch[2]);
      if (parsed >= 30000) maxPriceInr = parsed;
    }
  }

  if (!minPriceInr) {
    const overMatch = q.match(
      /(?:above|over|more\s+than|starting|min(?:imum)?|>=?)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|l\b|k\b|thousand)/i
    );
    if (overMatch) {
      const parsed = parsePriceAmount(overMatch[1], overMatch[2]);
      if (parsed >= 30000) minPriceInr = parsed;
    }
  }

  if (minPriceInr && maxPriceInr) {
    criteriaLabels.push(
      `₹${(minPriceInr / 100000).toFixed(1)}L–₹${(maxPriceInr / 100000).toFixed(1)}L`
    );
  } else if (maxPriceInr) {
    criteriaLabels.push(`Under ₹${(maxPriceInr / 100000).toFixed(1)}L`);
  } else if (minPriceInr) {
    criteriaLabels.push(`Above ₹${(minPriceInr / 100000).toFixed(1)}L`);
  }

  // 2. Fairing & Body Style Extraction
  const explicitBody = (explicit?.bodyType || '').toLowerCase();
  const explicitlyUnfaired = /\b(unfaired|naked|streetfighter|street\s*fighter|bare)\b/i.test(q);
  const explicitlyFaired =
    /\b(faired|fully[-\s]?faired|full[-\s]?fairing|fairing|semi[-\s]?faired|half[-\s]?faired|clip[-\s]?on|aerodynamic)\b/i.test(
      q
    ) || explicitBody.includes('sport');

  let fairing: 'faired' | 'naked' | undefined;
  if (explicitlyUnfaired && !explicitlyFaired) {
    fairing = 'naked';
  } else if (explicitlyFaired || /\b(supersport|superbike|sportbike|sport\s*bike)\b/i.test(q)) {
    fairing = 'faired';
  }

  const isScooter =
    explicitBody.includes('scooter') ||
    /\b(scooter|scooty|gearless|underseat\s*storage|activa|jupiter|access\s*125|ntorq|aerox)\b/i.test(
      q
    );

  const isRetroCruiser =
    !isScooter &&
    (explicitBody.includes('cruiser') ||
      explicitBody.includes('retro') ||
      /\b(retro|classic|cruiser|roadster|vintage|bobber|bullet|meteor|cb350|gold\s*star|avenger)\b/i.test(
        q
      ));

  const isAdventureTourer =
    !isScooter &&
    !explicitlyUnfaired &&
    (explicitBody.includes('adventure') ||
      explicitBody.includes('tourer') ||
      /\b(adventure|adv|off[-\s]?road|trail|scrambler|himalayan|v[-\s]?strom|tiger|transalp|sports[-\s]?tourer|tourer)\b/i.test(
        q
      ) ||
      (!isRetroCruiser && /\btouring\b/i.test(q)));

  const isNakedStreet =
    !isScooter &&
    !isRetroCruiser &&
    !explicitlyFaired &&
    (explicitBody.includes('naked') ||
      explicitBody.includes('street') ||
      explicitlyUnfaired ||
      /\b(duke|mt[-\s]?15|z900|street\s*triple|guerrilla)\b/i.test(q));

  const trackFocus =
    !isScooter &&
    !isRetroCruiser &&
    (/\b(track|circuit|lap\s*time|apex|cornering|lean|leaning|racing|race\s*track)\b/i.test(q) ||
      fairing === 'faired');

  const isSportTrack =
    !isScooter &&
    !isRetroCruiser &&
    !isNakedStreet &&
    (explicitBody.includes('sport') ||
      explicitBody.includes('superbike') ||
      trackFocus ||
      /\b(sport|supersport|superbike|sportbike|r15|rc\s*390|rs\s*457|rr\s*310|panigale|ninja|zx[-\s]?4r|zx[-\s]?6r|zx[-\s]?10r|s\s*1000\s*rr|rsv4|hayabusa)\b/i.test(
        q
      ));

  // If user asked for track riding without mentioning naked/streetfighter, treat fairing preference as faired when "faired" wasn't already set, OR strongly prefer sport/superbike
  if (!fairing && isSportTrack && /\b(track|supersport|superbike|sportbike)\b/i.test(q)) {
    // Only enforce strict faired-only when user asks for faired OR explicitly says sport/supersport/track bike without naked
    if (explicitlyFaired || /\b(supersport|sportbike|sports\s*motorcycle|sports\s*bike)\b/i.test(q)) {
      fairing = 'faired';
    }
  }

  const isCommuterMileage =
    !isScooter &&
    (explicitBody.includes('commuter') ||
      /\b(commuter|mileage|kmpl|fuel\s*economy|fuel\s*efficient|daily\s*commute|office|splendor|shine|platina)\b/i.test(
        q
      ));

  const bodyCategories: string[] = [];
  if (isScooter) bodyCategories.push('Scooter');
  if (isSportTrack) bodyCategories.push('Sport', 'Superbike');
  if (isNakedStreet) bodyCategories.push('Naked/Street');
  if (isAdventureTourer) bodyCategories.push('Adventure', 'Tourer');
  if (isRetroCruiser) bodyCategories.push('Cruiser', 'Modern Retro', 'Cafe Racer');
  if (isCommuterMileage) bodyCategories.push('Commuter');

  if (fairing === 'faired') criteriaLabels.push('Faired Bodywork');
  if (fairing === 'naked') criteriaLabels.push('Naked / Unfaired');

  if (isScooter) criteriaLabels.push('Scooter');
  else if (isSportTrack) criteriaLabels.push('Sport / Track');
  else if (isNakedStreet) criteriaLabels.push('Naked Street');
  else if (isAdventureTourer) criteriaLabels.push('Adventure / Tourer');
  else if (isRetroCruiser) criteriaLabels.push('Cruiser / Retro');
  else if (isCommuterMileage) criteriaLabels.push('Commuter');

  // 3. Displacement (cc)
  let targetCc: number | undefined;
  let minCc: number | undefined;
  let maxCc: number | undefined;

  const ccRange = q.match(/(\d{2,4})\s*(?:cc)?\s*(?:to|-|–)\s*(\d{2,4})\s*cc\b/i);
  if (ccRange) {
    minCc = parseInt(ccRange[1], 10);
    maxCc = parseInt(ccRange[2], 10);
    criteriaLabels.push(`${minCc}–${maxCc}cc`);
  } else {
    const ccUnder = q.match(/(?:under|below|upto|up\s+to|<)\s*(\d{2,4})\s*cc\b/i);
    const ccOver = q.match(/(?:above|over|more\s+than|>)\s*(\d{2,4})\s*cc\b/i);
    if (ccUnder) {
      maxCc = parseInt(ccUnder[1], 10);
      criteriaLabels.push(`Under ${maxCc}cc`);
    } else if (ccOver) {
      minCc = parseInt(ccOver[1], 10);
      criteriaLabels.push(`Above ${minCc}cc`);
    } else {
      const ccExact = q.match(/\b(\d{2,4})\s*cc\b/i);
      if (ccExact) {
        targetCc = parseInt(ccExact[1], 10);
        criteriaLabels.push(`~${targetCc}cc`);
      }
    }
  }

  // 4. Cylinders
  let cylinders: ExtractedPromptProperties['cylinders'];
  if (/\b(inline[-\s]?4|inline\s*four|four[-\s]?cylinder|4[-\s]?cylinder|v4)\b/i.test(q)) {
    cylinders = 'four';
    criteriaLabels.push('4-Cylinder');
  } else if (/\b(inline[-\s]?3|triple|3[-\s]?cylinder|three[-\s]?cylinder)\b/i.test(q)) {
    cylinders = 'triple';
    criteriaLabels.push('3-Cylinder');
  } else if (/\b(twin|parallel[-\s]?twin|2[-\s]?cylinder|two[-\s]?cylinder|v[-\s]?twin)\b/i.test(q)) {
    cylinders = 'twin';
    criteriaLabels.push('Twin-Cylinder');
  } else if (/\b(single[-\s]?cylinder|thumper)\b/i.test(q)) {
    cylinders = 'single';
    criteriaLabels.push('Single-Cylinder');
  }

  // 5. Power (BHP)
  let minBhp: number | undefined;
  let maxBhp: number | undefined;
  const bhpOver = q.match(/(?:above|over|more\s+than|\+|>=?)\s*(\d{2,3})\s*\+?\s*(?:bhp|hp|ps)\b/i)
    || q.match(/\b(\d{2,3})\s*\+\s*(?:bhp|hp|ps)\b/i);
  const bhpUnder = q.match(/(?:under|below|less\s+than|<)\s*(\d{2,3})\s*(?:bhp|hp|ps)\b/i);
  if (bhpOver) {
    minBhp = parseInt(bhpOver[1], 10);
    criteriaLabels.push(`${minBhp}+ BHP`);
  }
  if (bhpUnder) {
    maxBhp = parseInt(bhpUnder[1], 10);
    criteriaLabels.push(`Under ${maxBhp} BHP`);
  }

  // 6. Mileage (kmpl)
  let minMileageKmpl: number | undefined;
  const mileageMatch = q.match(/(?:above|over|more\s+than|>)?\s*(\d{2})\s*\+?\s*kmpl\b/i);
  if (mileageMatch) {
    minMileageKmpl = parseInt(mileageMatch[1], 10);
    criteriaLabels.push(`${minMileageKmpl}+ kmpl`);
  } else if (/\b(high\s*mileage|best\s*mileage|fuel\s*economy|fuel\s*efficient)\b/i.test(q)) {
    minMileageKmpl = 40;
    criteriaLabels.push('40+ kmpl');
  }

  // 7. Kerb Weight (kg)
  let maxWeightKg: number | undefined;
  const weightMatch = q.match(/(?:under|below|less\s+than|<)\s*(\d{3})\s*kg\b/i);
  if (weightMatch) {
    maxWeightKg = parseInt(weightMatch[1], 10);
    criteriaLabels.push(`Under ${maxWeightKg}kg`);
  } else if (/\b(lightweight|light\s*weight|nimble|flickable)\b/i.test(q)) {
    maxWeightKg = 175;
    criteriaLabels.push('Lightweight (<175kg)');
  }

  // 8. Seat Height (mm)
  let maxSeatHeightMm: number | undefined;
  const seatMatch = q.match(/(?:under|below|less\s+than|<)\s*(\d{3})\s*mm\b/i);
  if (seatMatch) {
    maxSeatHeightMm = parseInt(seatMatch[1], 10);
    criteriaLabels.push(`Seat <= ${maxSeatHeightMm}mm`);
  } else if (/\b(low\s*seat|short\s*rider|short\s*height|5['’][0-6])\b/i.test(q)) {
    maxSeatHeightMm = 800;
    criteriaLabels.push('Low Seat (<=800mm)');
  }

  // 9. Features & Tech
  const dualChannelAbs = /\bdual[-\s]?(?:channel)?\s*abs\b/i.test(q);
  const tractionControl = /\b(traction\s*control|tcs|cornering\s*abs|wheelie\s*control)\b/i.test(q);
  const quickshifter = /\b(quickshifter|quick[-\s]?shifter|bi[-\s]?directional)\b/i.test(q);
  const cruiseControl = /\bcruise\s*control\b/i.test(q);
  const bluetoothTft = /\b(tft|bluetooth|turn[-\s]?by[-\s]?turn|navigation)\b/i.test(q);

  if (dualChannelAbs) criteriaLabels.push('Dual-Channel ABS');
  if (tractionControl) criteriaLabels.push('Traction Control');
  if (quickshifter) criteriaLabels.push('Quickshifter');
  if (cruiseControl) criteriaLabels.push('Cruise Control');
  if (bluetoothTft) criteriaLabels.push('TFT / Connectivity');

  // 10. Use Cases
  const trackLearning = /\b(learn|beginner|starter|first\s*track|forgiving)\b/i.test(q);
  const pillionComfort = /\b(pillion|two[-\s]?up|passenger|spouse|wife|family)\b/i.test(q);
  const cityCommute = /\b(traffic|commute|daily|city|potholes|office|bumper[-\s]?to[-\s]?bumper)\b/i.test(q);
  const highwayTouring = /\b(highway|touring|long\s*ride|luggage|110|120\s*km\/h)\b/i.test(q);
  const offRoad = /\b(off[-\s]?road|trail|gravel|ladakh|bad\s*roads)\b/i.test(q);

  if (trackFocus && trackLearning) criteriaLabels.push('Track Learner Friendly');
  if (pillionComfort) criteriaLabels.push('Pillion Comfort');
  if (highwayTouring && !isAdventureTourer) criteriaLabels.push('Highway Touring');

  // 11. Brands mentioned directly in query
  const mentionedBrands: string[] = [];
  for (const b of KNOWN_BRANDS) {
    if (b.pattern.test(q) && !mentionedBrands.includes(b.canonical)) {
      mentionedBrands.push(b.canonical);
    }
  }
  const isComparisonQuery = /\b(vs\.?|versus|compare|comparison|or\b|against|better\s+than)\b/i.test(
    q
  );

  return {
    fairing,
    bodyCategories,
    minPriceInr,
    maxPriceInr,
    targetCc,
    minCc,
    maxCc,
    cylinders,
    minBhp,
    maxBhp,
    minMileageKmpl,
    maxWeightKg,
    maxSeatHeightMm,
    features: {
      dualChannelAbs,
      tractionControl,
      quickshifter,
      cruiseControl,
      bluetoothTft,
    },
    useCases: {
      trackFocus,
      trackLearning,
      pillionComfort,
      cityCommute,
      highwayTouring,
      offRoad,
    },
    mentionedBrands,
    isComparisonQuery,
    criteriaLabels,
  };
}

/**
 * Hard compatibility guard used across BM25, Pinecone RRF post-filtering, and client fallback
 * so category/bodywork mismatches (e.g. Z900/Street Triple R on "faired" queries) are strictly excluded.
 */
export function passesHardPromptConstraints(
  bike: MotorcycleMatchCandidate,
  props: ExtractedPromptProperties,
  explicitBrand?: string,
  explicitBodyType?: string
): boolean {
  const brand = (bike.brand || '').toLowerCase();
  const model = (bike.model || '').toLowerCase();
  const fullName = `${brand} ${model}`.trim();
  const bType = (bike.body_type || '').toLowerCase();

  if (explicitBrand && explicitBrand !== 'All' && brand !== explicitBrand.toLowerCase()) {
    return false;
  }

  if (explicitBodyType && explicitBodyType !== 'All') {
    const reqBt = explicitBodyType.toLowerCase();
    const ok =
      bType.includes(reqBt) ||
      reqBt.includes(bType) ||
      ((reqBt.includes('cruiser') || reqBt.includes('retro')) &&
        (bType.includes('cruiser') || bType.includes('retro') || bType.includes('cafe'))) ||
      (reqBt.includes('naked') && (bType.includes('naked') || bType.includes('street'))) ||
      (reqBt.includes('sport') && (bType.includes('sport') || bType.includes('superbike')));
    if (!ok) return false;
  }

  const isKnownNaked = KNOWN_NAKED_MODEL_RE.test(fullName);
  const isKnownFaired = KNOWN_FAIRED_MODEL_RE.test(fullName);

  // Strict Fairing Filter: when user asks for faired motorcycles, exclude all naked/street/cruiser/adv/commuter/scooter bikes
  if (props.fairing === 'faired') {
    if (isKnownNaked) return false;
    if (
      bType.includes('naked') ||
      bType.includes('street') ||
      bType.includes('cruiser') ||
      bType.includes('retro') ||
      bType.includes('adventure') ||
      bType.includes('tourer') ||
      bType.includes('commuter') ||
      bType.includes('scooter') ||
      bType.includes('moped')
    ) {
      return false;
    }
    if (!isKnownFaired && !bType.includes('sport') && !bType.includes('superbike')) {
      return false;
    }
  } else if (props.fairing === 'naked') {
    if (isKnownFaired) return false;
    if (bType.includes('scooter') || bType.includes('cruiser') || bType.includes('adventure')) {
      return false;
    }
    if (!isKnownNaked && !bType.includes('naked') && !bType.includes('street')) {
      return false;
    }
  }

  // Strict Scooter Guard
  if (props.bodyCategories.includes('Scooter') && !bType.includes('scooter')) {
    return false;
  }

  // Budget Range Check (10% headroom tolerance for ex-showroom vs on-road phrasing)
  if (props.maxPriceInr && bike.ex_showroom_price_inr) {
    if (bike.ex_showroom_price_inr > props.maxPriceInr * 1.1) {
      return false;
    }
  }
  if (props.minPriceInr && bike.ex_showroom_price_inr) {
    if (bike.ex_showroom_price_inr < props.minPriceInr * 0.85) {
      return false;
    }
  }

  // Hard CC bounds when explicitly specified
  if (props.maxCc && bike.engine_cc && bike.engine_cc > props.maxCc * 1.08) {
    return false;
  }
  if (props.minCc && bike.engine_cc && bike.engine_cc < props.minCc * 0.9) {
    return false;
  }

  // Hard BHP bounds when explicitly specified
  if (props.minBhp && bike.power_bhp && bike.power_bhp < props.minBhp * 0.88) {
    return false;
  }
  if (props.maxBhp && bike.power_bhp && bike.power_bhp > props.maxBhp * 1.12) {
    return false;
  }

  return true;
}
