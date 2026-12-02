import { useEffect, useMemo, useState } from 'react';
import { NavBar } from '../components/NavBar';
import { OnRoadCalculator } from '../components/OnRoadCalculator';
import { Link } from 'react-router-dom';
import {
  listMotorcycles,
  getMotorcycleDetail,
  getChunkDetails,
  analyzeComparison,
  type MotorcycleBrief,
  type CompareAnalysisResponse,
} from '../services/api';
import { getMotorcycleImage, getMotorcycleFallbackImage } from '../utils/motorcycleImages';
import {
  Scale,
  Plus,
  Trash2,
  ExternalLink,
  Check,
  X,
  Search,
  Sparkles,
  Trophy,
  ThumbsUp,
  AlertTriangle,
} from 'lucide-react';

export const ComparePage = () => {
  const [compareBikes, setCompareBikes] = useState<MotorcycleBrief[]>([]);
  const [allBikes, setAllBikes] = useState<MotorcycleBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [searchModalQuery, setSearchModalQuery] = useState('');

  const [analysis, setAnalysis] = useState<CompareAnalysisResponse | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [calcBikeIndex, setCalcBikeIndex] = useState(0);

  useEffect(() => {
    listMotorcycles().then((data) => {
      setAllBikes(data);
    });
  }, []);

  const loadCompareList = async () => {
    setLoading(true);
    try {
      const ids: string[] = JSON.parse(localStorage.getItem('compareList') || '[]');
      if (ids.length === 0) {
        setCompareBikes([]);
        setAnalysis(null);
        setLoading(false);
        return;
      }

      const fetched: MotorcycleBrief[] = [];
      for (const id of ids) {
        let b = await getMotorcycleDetail(id);
        if (!b) {
          const chunk = await getChunkDetails(id);
          if (chunk) {
            b = {
              motorcycle_id: chunk.motorcycle_id || chunk.chunk_id,
              brand: chunk.brand,
              model: chunk.model,
              variant: chunk.variant,
              specs: chunk.specs,
              youtube_url: chunk.youtube_url,
              engine_cc: chunk.specs?.engine_cc,
              power_bhp: chunk.specs?.power_bhp,
              mileage_kmpl: chunk.specs?.mileage_kmpl,
              ex_showroom_price_inr: chunk.specs?.ex_showroom_price_inr,
            };
          }
        }
        if (b) fetched.push(b);
      }
      setCompareBikes(fetched);
    } catch {
      setCompareBikes([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCompareList();
  }, []);

  useEffect(() => {
    if (compareBikes.length >= 2) {
      setAnalyzing(true);
      analyzeComparison(compareBikes.map((b) => b.motorcycle_id))
        .then((res) => setAnalysis(res))
        .catch(() => setAnalysis(null))
        .finally(() => setAnalyzing(false));
    } else {
      setAnalysis(null);
    }
  }, [compareBikes]);

  const bestMetrics = useMemo(() => {
    if (compareBikes.length < 2) return {};
    const prices = compareBikes
      .map((b) => b.ex_showroom_price_inr || b.specs?.ex_showroom_price_inr || 0)
      .filter((n) => n > 0);
    const powers = compareBikes
      .map((b) => b.power_bhp || b.specs?.power_bhp || 0)
      .filter((n) => n > 0);
    const torques = compareBikes
      .map((b) => b.specs?.torque_nm || 0)
      .filter((n) => n > 0);
    const mileages = compareBikes
      .map((b) => b.mileage_kmpl || b.specs?.mileage_kmpl || 0)
      .filter((n) => n > 0);
    const weights = compareBikes
      .map((b) => b.specs?.kerb_weight_kg || 0)
      .filter((n) => n > 0);

    return {
      minPrice: prices.length ? Math.min(...prices) : undefined,
      maxPower: powers.length ? Math.max(...powers) : undefined,
      maxTorque: torques.length ? Math.max(...torques) : undefined,
      maxMileage: mileages.length ? Math.max(...mileages) : undefined,
      minWeight: weights.length ? Math.min(...weights) : undefined,
    };
  }, [compareBikes]);

  const removeBike = (id: string) => {
    const ids: string[] = JSON.parse(localStorage.getItem('compareList') || '[]');
    const next = ids.filter((item) => item !== id);
    localStorage.setItem('compareList', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));
    setCompareBikes((prev) => prev.filter((b) => b.motorcycle_id !== id));
    setCalcBikeIndex(0);
  };

  const addBike = (bike: MotorcycleBrief) => {
    const ids: string[] = JSON.parse(localStorage.getItem('compareList') || '[]');
    if (!ids.includes(bike.motorcycle_id)) {
      ids.push(bike.motorcycle_id);
      localStorage.setItem('compareList', JSON.stringify(ids));
      window.dispatchEvent(new Event('storage'));
      loadCompareList();
    }
    setShowAddModal(false);
  };

  const clearAll = () => {
    localStorage.setItem('compareList', JSON.stringify([]));
    window.dispatchEvent(new Event('storage'));
    setCompareBikes([]);
    setAnalysis(null);
  };

  const filteredModalBikes = allBikes.filter((b) =>
    `${b.brand} ${b.model}`.toLowerCase().includes(searchModalQuery.toLowerCase())
  );

  const selectedCalcBike = compareBikes[calcBikeIndex] || compareBikes[0];

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6]">
      <NavBar />

      <main className="max-w-6xl mx-auto px-6 py-10 space-y-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[#222634]">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
              <Scale className="w-4 h-4" />
              <span>Head-to-Head Specification Matrix</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Compare Motorcycles Side-by-Side
            </h1>
            <p className="text-xs text-[#9CA3AF] mt-1">
              Analyze power, torque, curb weight, pros/cons consensus, and on-road cost across contenders.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="gold-cta px-4 py-2 text-xs font-bold uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Add Motorcycle</span>
            </button>

            {compareBikes.length > 0 && (
              <button
                type="button"
                onClick={clearAll}
                className="px-3 py-2 text-xs font-semibold text-[#9CA3AF] hover:text-white bg-[#161922] border border-[#242836] rounded-lg transition-colors"
              >
                Clear All
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="py-20 flex justify-center">
            <div className="w-8 h-8 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin" />
          </div>
        ) : compareBikes.length === 0 ? (
          <div className="bg-[#12141B] border border-[#242836] rounded-2xl p-12 text-center max-w-xl mx-auto my-12">
            <Scale className="w-10 h-10 text-[#6B7280] mx-auto mb-4" />
            <h2 className="text-lg font-bold text-white mb-2">No Motorcycles Selected Yet</h2>
            <p className="text-xs text-[#9CA3AF] mb-6 leading-relaxed">
              Add motorcycles from the catalog, search results, or click below to pick contenders from over 250 verified models.
            </p>
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="gold-cta px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl transition-all inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>Select Contenders</span>
            </button>
          </div>
        ) : (
          <>
            {/* Specification Comparison Table */}
            <div className="overflow-x-auto pb-2 rounded-2xl border border-[#222634] bg-[#12141B]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th className="p-4 text-left font-bold text-[#9CA3AF] w-48 bg-[#0E1016] border-b border-[#222634] sticky left-0 z-20">
                      Attributes
                    </th>
                    {compareBikes.map((bike) => {
                      const price =
                        bike.ex_showroom_price_inr || bike.specs?.ex_showroom_price_inr;
                      const isCheapest = price && price === bestMetrics.minPrice;

                      return (
                        <th
                          key={bike.motorcycle_id}
                          className="p-4 text-left bg-[#12141B] border-b border-[#222634] min-w-[240px]"
                        >
                          <div className="relative aspect-[16/10] bg-[#0A0B0E] rounded-lg overflow-hidden border border-[#222634] mb-3 flex items-center justify-center p-2">
                            <img
                              src={getMotorcycleImage(
                                bike.brand,
                                bike.model,
                                bike.body_type,
                                bike.image_url,
                                bike.youtube_url
                              )}
                              alt={`${bike.brand} ${bike.model}`}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                const img = e.currentTarget;
                                if (img.dataset.fallbackApplied) return;
                                img.dataset.fallbackApplied = '1';
                                img.src = getMotorcycleFallbackImage(bike.youtube_url);
                              }}
                              className="w-full h-full object-contain"
                            />
                          </div>

                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div>
                              <div className="text-[10px] text-[#9CA3AF] uppercase font-semibold">
                                {bike.brand}
                              </div>
                              <div className="text-base font-bold text-white">{bike.model}</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeBike(bike.motorcycle_id)}
                              className="text-[#6B7280] hover:text-red-400 p-1 transition-colors"
                              title="Remove from comparison"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex items-center justify-between text-xs pt-1">
                            <span
                              className={`font-bold font-mono tabular-nums ${
                                isCheapest ? 'text-[#F3D97D]' : 'text-[#D4AF37]'
                              }`}
                            >
                              {price ? `₹${price.toLocaleString('en-IN')}` : 'On Request'}
                              {isCheapest && ' · Best Value'}
                            </span>
                            <Link
                              to={`/details/${bike.motorcycle_id}`}
                              className="text-[11px] text-[#9CA3AF] hover:text-white flex items-center gap-1"
                            >
                              <span>Specs</span>
                              <ExternalLink className="w-3 h-3" />
                            </Link>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>

                <tbody className="divide-y divide-[#1E222E]">
                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Body Style
                    </td>
                    {compareBikes.map((b) => (
                      <td key={b.motorcycle_id} className="p-4 text-white">
                        {b.body_type || b.specs?.body_type || 'Motorcycle'}
                      </td>
                    ))}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Engine Displacement
                    </td>
                    {compareBikes.map((b) => (
                      <td key={b.motorcycle_id} className="p-4 font-mono tabular-nums text-white">
                        {b.engine_cc || b.specs?.engine_cc
                          ? `${b.engine_cc || b.specs?.engine_cc} cc`
                          : 'N/A'}
                      </td>
                    ))}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Peak Power
                    </td>
                    {compareBikes.map((b) => {
                      const p = b.power_bhp || b.specs?.power_bhp;
                      const best = p && p === bestMetrics.maxPower;
                      return (
                        <td
                          key={b.motorcycle_id}
                          className={`p-4 font-mono tabular-nums ${
                            best ? 'text-[#F3D97D] font-bold' : 'text-white'
                          }`}
                        >
                          {p ? `${p} BHP` : 'N/A'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Peak Torque
                    </td>
                    {compareBikes.map((b) => {
                      const t = b.specs?.torque_nm;
                      const best = t && t === bestMetrics.maxTorque;
                      return (
                        <td
                          key={b.motorcycle_id}
                          className={`p-4 font-mono tabular-nums ${
                            best ? 'text-[#F3D97D] font-bold' : 'text-white'
                          }`}
                        >
                          {t ? `${t} Nm` : 'N/A'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Claimed Mileage
                    </td>
                    {compareBikes.map((b) => {
                      const m = b.mileage_kmpl || b.specs?.mileage_kmpl;
                      const best = m && m === bestMetrics.maxMileage;
                      return (
                        <td
                          key={b.motorcycle_id}
                          className={`p-4 font-mono tabular-nums ${
                            best ? 'text-[#F3D97D] font-bold' : 'text-white'
                          }`}
                        >
                          {m ? `${m} kmpl` : 'N/A'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Kerb Weight
                    </td>
                    {compareBikes.map((b) => {
                      const w = b.specs?.kerb_weight_kg;
                      const best = w && w === bestMetrics.minWeight;
                      return (
                        <td
                          key={b.motorcycle_id}
                          className={`p-4 font-mono tabular-nums ${
                            best ? 'text-[#F3D97D] font-bold' : 'text-white'
                          }`}
                        >
                          {w ? `${w} kg` : 'N/A'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Power-to-Weight
                    </td>
                    {compareBikes.map((b) => {
                      const power = b.power_bhp || b.specs?.power_bhp;
                      const weight = b.specs?.kerb_weight_kg;
                      const ptw = power && weight ? ((power / weight) * 1000).toFixed(1) : null;
                      return (
                        <td
                          key={b.motorcycle_id}
                          className="p-4 font-mono tabular-nums text-[#F3D97D] font-semibold"
                        >
                          {ptw ? `${ptw} BHP/ton` : 'N/A'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Seat Height
                    </td>
                    {compareBikes.map((b) => (
                      <td key={b.motorcycle_id} className="p-4 font-mono tabular-nums text-white">
                        {b.specs?.seat_height_mm ? `${b.specs.seat_height_mm} mm` : 'N/A'}
                      </td>
                    ))}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Ground Clearance
                    </td>
                    {compareBikes.map((b) => (
                      <td key={b.motorcycle_id} className="p-4 font-mono tabular-nums text-white">
                        {b.specs?.ground_clearance_mm
                          ? `${b.specs.ground_clearance_mm} mm`
                          : 'N/A'}
                      </td>
                    ))}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      ABS Safety
                    </td>
                    {compareBikes.map((b) => (
                      <td key={b.motorcycle_id} className="p-4 text-white">
                        {b.specs?.abs_channels || 'Standard'}
                      </td>
                    ))}
                  </tr>

                  <tr className="hover:bg-[#161923]">
                    <td className="p-4 text-[#9CA3AF] font-semibold bg-[#0E1016] sticky left-0">
                      Bluetooth &amp; Nav
                    </td>
                    {compareBikes.map((b) => {
                      const hasBt = b.specs?.bluetooth_yn === 'Yes';
                      return (
                        <td key={b.motorcycle_id} className="p-4">
                          {hasBt ? (
                            <span className="text-emerald-400 font-semibold flex items-center gap-1">
                              <Check className="w-3.5 h-3.5" /> Yes
                            </span>
                          ) : (
                            <span className="text-[#6B7280] flex items-center gap-1">
                              <X className="w-3.5 h-3.5" /> No
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>

            {/* AI Pros & Cons Verdict Matrix */}
            {compareBikes.length >= 2 && (
              <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
                <div className="flex items-center justify-between gap-4 pb-4 mb-6 border-b border-[#202430]">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
                      <Sparkles className="w-4 h-4" />
                      <span>Grounded Pros &amp; Cons Consensus</span>
                    </div>
                    <h2 className="text-xl font-bold text-white">
                      Rider Trade-Off Matrix
                    </h2>
                  </div>
                  {analyzing && (
                    <span className="text-xs font-mono text-[#F3D97D] animate-pulse">
                      Synthesizing matrix...
                    </span>
                  )}
                </div>

                {analysis ? (
                  <div className="space-y-6">
                    <div className="bg-[#161923] border border-[#D4AF37]/30 rounded-xl p-4 flex items-start gap-3">
                      <Trophy className="w-5 h-5 text-[#F3D97D] shrink-0 mt-0.5" />
                      <p className="text-sm text-[#F3F4F6] leading-relaxed">
                        {analysis.verdict}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                      {analysis.items.map((item) => (
                        <div
                          key={item.motorcycle_id}
                          className={`bg-[#161923] border rounded-xl p-5 space-y-4 ${
                            analysis.winner_id === item.motorcycle_id
                              ? 'border-[#D4AF37]/60'
                              : 'border-[#252A38]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-base font-bold text-white">{item.name}</h3>
                            {analysis.winner_id === item.motorcycle_id && (
                              <span className="text-[10px] font-mono uppercase font-bold px-2 py-0.5 rounded bg-[#D4AF37]/15 text-[#F3D97D] border border-[#D4AF37]/30">
                                Top Pick
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[#F3D97D] font-medium">
                            Best for: {item.best_for}
                          </div>

                          <div>
                            <div className="text-[11px] uppercase tracking-wider text-emerald-400 font-semibold mb-1.5 flex items-center gap-1">
                              <ThumbsUp className="w-3 h-3" /> Strengths
                            </div>
                            <ul className="space-y-1 text-xs text-[#CBD3E1]">
                              {item.pros.map((p) => (
                                <li key={p} className="flex items-start gap-1.5">
                                  <span className="text-emerald-400">•</span>
                                  <span>{p}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div>
                            <div className="text-[11px] uppercase tracking-wider text-amber-400 font-semibold mb-1.5 flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" /> Trade-offs
                            </div>
                            <ul className="space-y-1 text-xs text-[#9CA3AF]">
                              {item.cons.map((c) => (
                                <li key={c} className="flex items-start gap-1.5">
                                  <span className="text-amber-400">•</span>
                                  <span>{c}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#9CA3AF]">
                    Evaluating specs and road-test consensus...
                  </p>
                )}
              </section>
            )}

            {/* On-Road Cost Comparison Selector */}
            {selectedCalcBike && (
              <div className="space-y-3">
                {compareBikes.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-[#9CA3AF]">Calculate On-Road Cost for:</span>
                    {compareBikes.map((b, idx) => (
                      <button
                        key={b.motorcycle_id}
                        type="button"
                        onClick={() => setCalcBikeIndex(idx)}
                        className={`px-3 py-1 rounded-md font-semibold transition-colors ${
                          idx === calcBikeIndex
                            ? 'gold-cta'
                            : 'bg-[#161922] text-[#9CA3AF] hover:text-white border border-[#242836]'
                        }`}
                      >
                        {b.brand} {b.model}
                      </button>
                    ))}
                  </div>
                )}

                <OnRoadCalculator
                  brand={selectedCalcBike.brand}
                  model={selectedCalcBike.model}
                  exShowroomPriceInr={
                    selectedCalcBike.ex_showroom_price_inr ||
                    selectedCalcBike.specs?.ex_showroom_price_inr
                  }
                  engineCc={selectedCalcBike.engine_cc || selectedCalcBike.specs?.engine_cc}
                  mileageKmpl={
                    selectedCalcBike.mileage_kmpl || selectedCalcBike.specs?.mileage_kmpl
                  }
                />
              </div>
            )}
          </>
        )}

        {/* Modal: Add Motorcycle to Compare */}
        {showAddModal && (
          <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-[#12141B] border border-[#262A38] rounded-2xl w-full max-w-lg p-6 max-h-[80vh] flex flex-col shadow-2xl">
              <div className="flex items-center justify-between pb-4 border-b border-[#202430] mb-4">
                <h3 className="text-base font-bold text-white">Add Motorcycle to Compare</h3>
                <button
                  onClick={() => setShowAddModal(false)}
                  className="text-[#9CA3AF] hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="relative mb-4">
                <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-3" />
                <input
                  type="text"
                  value={searchModalQuery}
                  onChange={(e) => setSearchModalQuery(e.target.value)}
                  placeholder="Search manufacturer or model..."
                  className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-[#6B7280] focus:outline-none focus:border-[#D4AF37]"
                  autoFocus
                />
              </div>

              <div className="overflow-y-auto space-y-2 flex-1 pr-1">
                {filteredModalBikes.slice(0, 30).map((bike) => (
                  <div
                    key={bike.motorcycle_id}
                    onClick={() => addBike(bike)}
                    className="p-3 bg-[#161923] hover:bg-[#1E2230] rounded-xl border border-[#252A38] hover:border-[#D4AF37]/40 cursor-pointer transition-colors flex items-center justify-between"
                  >
                    <div>
                      <div className="text-[10px] text-[#9CA3AF] uppercase font-semibold">
                        {bike.brand}
                      </div>
                      <div className="text-sm font-bold text-white">{bike.model}</div>
                      <div className="text-[11px] text-[#6B7280]">
                        {bike.engine_cc ? `${bike.engine_cc}cc · ` : ''}
                        {bike.power_bhp ? `${bike.power_bhp} BHP` : ''}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-[#F3D97D]">Add +</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default ComparePage;
