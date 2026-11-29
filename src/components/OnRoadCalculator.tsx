import React, { useEffect, useState } from 'react';
import { Calculator, IndianRupee, Fuel, Landmark, Shield } from 'lucide-react';
import { estimateOnRoadCost, type OnRoadEstimateResponse } from '../services/api';

interface OnRoadCalculatorProps {
  brand?: string;
  model?: string;
  exShowroomPriceInr?: number;
  engineCc?: number;
  mileageKmpl?: number;
}

const STATE_OPTIONS = [
  { code: 'MH', label: 'Maharashtra (Mumbai / Pune)', rtoRate: 0.11 },
  { code: 'KA', label: 'Karnataka (Bangalore)', rtoRate: 0.14 },
  { code: 'DL', label: 'Delhi NCR', rtoRate: 0.08 },
  { code: 'TN', label: 'Tamil Nadu (Chennai)', rtoRate: 0.10 },
  { code: 'GJ', label: 'Gujarat (Ahmedabad)', rtoRate: 0.06 },
  { code: 'TS', label: 'Telangana (Hyderabad)', rtoRate: 0.12 },
];

function computeLocalEstimate(params: {
  exShowroom: number;
  engineCc: number;
  mileageKmpl: number;
  rtoRate: number;
  downPayment: number;
  tenureMonths: number;
  interestPct: number;
  dailyKm: number;
  fuelPrice: number;
}): OnRoadEstimateResponse {
  const {
    exShowroom,
    engineCc,
    mileageKmpl,
    rtoRate,
    downPayment,
    tenureMonths,
    interestPct,
    dailyKm,
    fuelPrice,
  } = params;

  const rtoTax = Math.round(exShowroom * rtoRate);
  const insurance =
    engineCc <= 150
      ? Math.round(exShowroom * 0.065)
      : engineCc <= 350
      ? Math.round(exShowroom * 0.075)
      : Math.round(exShowroom * 0.085);
  const handling = 4500;
  const onRoad = exShowroom + rtoTax + insurance + handling;
  const principal = Math.max(0, onRoad - downPayment);
  const monthlyRate = interestPct / 12 / 100;
  let emi = 0;
  if (principal > 0 && tenureMonths > 0) {
    if (monthlyRate === 0) {
      emi = Math.round(principal / tenureMonths);
    } else {
      const factor = Math.pow(1 + monthlyRate, tenureMonths);
      emi = Math.round((principal * monthlyRate * factor) / (factor - 1));
    }
  }
  const effectiveMileage = Math.max(10, mileageKmpl || 32);
  const monthlyFuel = Math.round(((dailyKm * 26) / effectiveMileage) * fuelPrice);
  const service3Yr = engineCc > 500 ? 36000 : engineCc > 250 ? 18500 : 9500;
  const running3Yr = monthlyFuel * 36 + service3Yr;

  return {
    ex_showroom_price_inr: exShowroom,
    rto_tax_inr: rtoTax,
    insurance_5yr_inr: insurance,
    handling_fastag_inr: handling,
    on_road_price_inr: onRoad,
    loan_principal_inr: principal,
    monthly_emi_inr: emi,
    monthly_fuel_inr: monthlyFuel,
    three_year_service_inr: service3Yr,
    three_year_running_cost_inr: running3Yr,
  };
}

export const OnRoadCalculator: React.FC<OnRoadCalculatorProps> = ({
  brand = 'Motorcycle',
  model = '',
  exShowroomPriceInr = 225000,
  engineCc = 349,
  mileageKmpl = 35,
}) => {
  const safePrice = exShowroomPriceInr > 0 ? exShowroomPriceInr : 225000;

  const [stateCode, setStateCode] = useState('KA');
  const [downPaymentPct, setDownPaymentPct] = useState(25);
  const [tenureMonths, setTenureMonths] = useState(36);
  const [interestPct, setInterestPct] = useState(10.5);
  const [dailyKm, setDailyKm] = useState(25);
  const [fuelPrice, setFuelPrice] = useState(103);

  const selectedState =
    STATE_OPTIONS.find((s) => s.code === stateCode) || STATE_OPTIONS[1];
  const downPaymentInr = Math.round((safePrice * downPaymentPct) / 100);

  const [estimate, setEstimate] = useState<OnRoadEstimateResponse>(() =>
    computeLocalEstimate({
      exShowroom: safePrice,
      engineCc,
      mileageKmpl,
      rtoRate: selectedState.rtoRate,
      downPayment: downPaymentInr,
      tenureMonths,
      interestPct,
      dailyKm,
      fuelPrice,
    })
  );

  useEffect(() => {
    const local = computeLocalEstimate({
      exShowroom: safePrice,
      engineCc,
      mileageKmpl,
      rtoRate: selectedState.rtoRate,
      downPayment: downPaymentInr,
      tenureMonths,
      interestPct,
      dailyKm,
      fuelPrice,
    });
    setEstimate(local);

    const timer = window.setTimeout(() => {
      estimateOnRoadCost({
        ex_showroom_price_inr: safePrice,
        engine_cc: engineCc,
        mileage_kmpl: mileageKmpl,
        state_code: stateCode,
        down_payment_inr: downPaymentInr,
        tenure_months: tenureMonths,
        annual_interest_pct: interestPct,
        daily_commute_km: dailyKm,
        fuel_price_inr: fuelPrice,
      })
        .then((serverRes) => setEstimate(serverRes))
        .catch(() => {
          // keep local deterministic estimate
        });
    }, 220);

    return () => window.clearTimeout(timer);
  }, [
    safePrice,
    engineCc,
    mileageKmpl,
    stateCode,
    selectedState.rtoRate,
    downPaymentInr,
    tenureMonths,
    interestPct,
    dailyKm,
    fuelPrice,
  ]);

  return (
    <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 mb-6 border-b border-[#202430]">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
            <Calculator className="w-4 h-4" />
            <span>Total Ownership Intelligence</span>
          </div>
          <h2 className="text-xl font-bold text-white tracking-tight">
            On-Road Price, EMI &amp; 3-Year Running Cost
          </h2>
          <p className="text-xs text-[#9CA3AF] mt-1">
            State-wise RTO registration, 5-year mandatory insurance, monthly loan EMI, and real fuel spend for {brand} {model}.
          </p>
        </div>

        <div className="bg-[#181B25] border border-[#D4AF37]/30 rounded-xl px-4 py-2.5 text-left sm:text-right shrink-0">
          <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
            Estimated On-Road ({stateCode})
          </div>
          <div className="text-2xl font-extrabold text-[#E8C864] font-mono tabular-nums">
            ₹{estimate.on_road_price_inr.toLocaleString('en-IN')}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Controls */}
        <div className="lg:col-span-7 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="rto-state"
                className="block text-xs font-semibold text-[#9CA3AF] mb-1.5"
              >
                Registration State / City
              </label>
              <select
                id="rto-state"
                value={stateCode}
                onChange={(e) => setStateCode(e.target.value)}
                className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
              >
                {STATE_OPTIONS.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.label} ({Math.round(st.rtoRate * 100)}% RTO)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="loan-tenure"
                className="block text-xs font-semibold text-[#9CA3AF] mb-1.5"
              >
                Loan Tenure
              </label>
              <select
                id="loan-tenure"
                value={tenureMonths}
                onChange={(e) => setTenureMonths(Number(e.target.value))}
                className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
              >
                {[12, 24, 36, 48, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} Months ({m / 12} {m === 12 ? 'Year' : 'Years'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-1">
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#9CA3AF]">Down Payment ({downPaymentPct}%)</span>
                <span className="font-mono text-white font-semibold">
                  ₹{downPaymentInr.toLocaleString('en-IN')}
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={75}
                step={5}
                value={downPaymentPct}
                onChange={(e) => setDownPaymentPct(Number(e.target.value))}
                className="w-full accent-[#D4AF37] cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#9CA3AF]">Loan Interest Rate</span>
                <span className="font-mono text-white font-semibold">{interestPct}% p.a.</span>
              </div>
              <input
                type="range"
                min={8}
                max={15}
                step={0.5}
                value={interestPct}
                onChange={(e) => setInterestPct(Number(e.target.value))}
                className="w-full accent-[#D4AF37] cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#9CA3AF]">Daily Riding Distance</span>
                <span className="font-mono text-white font-semibold">{dailyKm} km / day</span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={dailyKm}
                onChange={(e) => setDailyKm(Number(e.target.value))}
                className="w-full accent-[#D4AF37] cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#9CA3AF]">Petrol Price</span>
                <span className="font-mono text-white font-semibold">₹{fuelPrice} / L</span>
              </div>
              <input
                type="range"
                min={94}
                max={114}
                step={1}
                value={fuelPrice}
                onChange={(e) => setFuelPrice(Number(e.target.value))}
                className="w-full accent-[#D4AF37] cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* Breakdown Cards */}
        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
          <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-[#9CA3AF] mb-2 flex items-center gap-1.5">
              <Landmark className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>On-Road Price Breakdown</span>
            </div>
            <dl className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <dt className="text-[#9CA3AF]">Ex-Showroom</dt>
                <dd className="font-mono text-white">
                  ₹{estimate.ex_showroom_price_inr.toLocaleString('en-IN')}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#9CA3AF]">RTO &amp; Road Tax ({stateCode})</dt>
                <dd className="font-mono text-white">
                  ₹{estimate.rto_tax_inr.toLocaleString('en-IN')}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#9CA3AF]">5-Yr Comprehensive Insurance</dt>
                <dd className="font-mono text-white">
                  ₹{estimate.insurance_5yr_inr.toLocaleString('en-IN')}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#9CA3AF]">Handling &amp; Smart Card</dt>
                <dd className="font-mono text-white">
                  ₹{estimate.handling_fastag_inr.toLocaleString('en-IN')}
                </dd>
              </div>
            </dl>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
              <div className="text-[11px] text-[#9CA3AF] flex items-center gap-1">
                <IndianRupee className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Monthly EMI</span>
              </div>
              <div className="text-lg font-bold text-[#E8C864] font-mono tabular-nums mt-1">
                ₹{estimate.monthly_emi_inr.toLocaleString('en-IN')}
              </div>
              <div className="text-[10px] text-[#6B7280] mt-0.5 font-mono">
                Loan ₹{estimate.loan_principal_inr.toLocaleString('en-IN')}
              </div>
            </div>

            <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
              <div className="text-[11px] text-[#9CA3AF] flex items-center gap-1">
                <Fuel className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Fuel / Month</span>
              </div>
              <div className="text-lg font-bold text-white font-mono tabular-nums mt-1">
                ₹{estimate.monthly_fuel_inr.toLocaleString('en-IN')}
              </div>
              <div className="text-[10px] text-[#6B7280] mt-0.5 font-mono">
                ~{mileageKmpl || 32} kmpl est.
              </div>
            </div>
          </div>

          <div className="bg-[#161923] border border-[#252A38] rounded-xl p-3.5 flex items-center justify-between text-xs">
            <span className="text-[#9CA3AF] flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>3-Year Fuel + Service Cost</span>
            </span>
            <span className="font-mono font-bold text-white">
              ₹{estimate.three_year_running_cost_inr.toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
