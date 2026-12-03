import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import { OnRoadCalculator } from '../components/OnRoadCalculator';
import { useAuth } from '../context/AuthContext';
import {
  getMotorcycleDetail,
  getChunkDetails,
  researchMotorcycleVariants,
  type MotorcycleBrief,
  type MotorcycleVariant,
  type Source,
} from '../services/api';
import { getMotorcycleImage, handleMotorcycleImageError } from '../utils/motorcycleImages';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  ArrowLeft,
  Gauge,
  Zap,
  Fuel,
  Weight,
  Ruler,
  ShieldCheck,
  Check,
  X,
  Scale,
  Bookmark,
  Youtube,
  Sparkles,
  Layers,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';

export const DetailsPage = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [bike, setBike] = useState<MotorcycleBrief | null>(null);
  const [chunkSource, setChunkSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(true);

  const [variants, setVariants] = useState<MotorcycleVariant[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [variantSummary, setVariantSummary] = useState<string>('');
  const [researchingVariants, setResearchingVariants] = useState(false);
  const [variantError, setVariantError] = useState<string>('');

  const [isSaved, setIsSaved] = useState(false);
  const [isComparing, setIsComparing] = useState(false);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setVariants([]);
    setSelectedVariantId(null);
    setVariantSummary('');
    setVariantError('');

    const checkSaved = () => {
      try {
        const saved = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
        setIsSaved(saved.includes(id));
        const compare = JSON.parse(localStorage.getItem('compareList') || '[]');
        setIsComparing(compare.includes(id));
      } catch {
        // ignore
      }
    };
    checkSaved();

    getMotorcycleDetail(id).then((data) => {
      if (data) {
        setBike(data);
        if (Array.isArray(data.variants) && data.variants.length > 0) {
          setVariants(data.variants);
          const reviewed = data.variants.find((v) => v.is_reviewed_variant);
          setSelectedVariantId((reviewed || data.variants[0]).variant_id);
        }
        setLoading(false);
      } else {
        getChunkDetails(id).then((src) => {
          if (src) {
            setChunkSource(src);
            if (src.motorcycle_id) {
              getMotorcycleDetail(src.motorcycle_id).then((m) => {
                if (m) {
                  setBike(m);
                  if (Array.isArray(m.variants) && m.variants.length > 0) {
                    setVariants(m.variants);
                    const reviewed = m.variants.find((v) => v.is_reviewed_variant);
                    setSelectedVariantId((reviewed || m.variants[0]).variant_id);
                  }
                }
              });
            }
          }
          setLoading(false);
        });
      }
    });
  }, [id]);

  const handleResearchVariants = async (forceRefresh = false) => {
    if (researchingVariants) return;
    const b = bike?.brand || chunkSource?.brand;
    const m = bike?.model || chunkSource?.model;
    if (!b || !m) return;
    setResearchingVariants(true);
    setVariantError('');
    try {
      const res = await researchMotorcycleVariants({
        motorcycle_id: bike?.motorcycle_id || chunkSource?.motorcycle_id || id,
        brand: b,
        model: m,
        force_refresh: forceRefresh,
      });
      setVariants(res.variants || []);
      setVariantSummary(res.variant_summary || '');
      if (res.variants?.length) {
        const reviewed = res.variants.find((v) => v.is_reviewed_variant);
        setSelectedVariantId((reviewed || res.variants[0]).variant_id);
      }
    } catch (err: any) {
      setVariantError(err?.message || 'Unable to fetch variants right now.');
    } finally {
      setResearchingVariants(false);
    }
  };

  const toggleSave = async () => {
    if (!id) return;
    const saved: string[] = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
    const wasSaved = saved.includes(id);
    const next = wasSaved ? saved.filter((item) => item !== id) : [...saved, id];
    setIsSaved(!wasSaved);
    localStorage.setItem('savedMotorcycles', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));

    if (user?.uid && user?.emailVerified) {
      const safeBikeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const garageRef = doc(db, 'users', user.uid, 'garage', safeBikeId);
      try {
        if (wasSaved) {
          await deleteDoc(garageRef);
        } else {
          await setDoc(garageRef, {
            motorcycleId: safeBikeId,
            ownerId: user.uid,
            brand: bike?.brand || chunkSource?.brand || 'Motorcycle',
            model: bike?.model || chunkSource?.model || id,
            bodyType: bike?.body_type || bike?.specs?.body_type || 'Motorcycle',
            exShowroomPriceInr:
              bike?.ex_showroom_price_inr || bike?.specs?.ex_showroom_price_inr || 0,
            statusTag: 'Shortlisted',
            notes: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(
          err,
          wasSaved ? OperationType.DELETE : OperationType.WRITE,
          `users/${user.uid}/garage/${safeBikeId}`
        );
      }
    }
  };

  const toggleCompare = () => {
    if (!id) return;
    const compare: string[] = JSON.parse(localStorage.getItem('compareList') || '[]');
    const next = compare.includes(id)
      ? compare.filter((item) => item !== id)
      : [...compare, id];
    setIsComparing(!compare.includes(id));
    localStorage.setItem('compareList', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6] flex flex-col">
        <NavBar />
        <div className="flex-1 flex items-center justify-center">
          <div className="w-8 h-8 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin" />
        </div>
      </div>
    );
  }

  const specs = bike?.specs || chunkSource?.specs;
  const brand = bike?.brand || chunkSource?.brand || 'Motorcycle';
  const model = bike?.model || chunkSource?.model || 'Model';
  const variant = bike?.variant || chunkSource?.variant;
  const selectedVariant = variants.find((v) => v.variant_id === selectedVariantId) || null;
  const effectivePriceInr =
    selectedVariant?.ex_showroom_price_inr ||
    specs?.ex_showroom_price_inr ||
    bike?.ex_showroom_price_inr;
  const youtubeUrl =
    bike?.youtube_url ||
    (bike?.chunks && bike.chunks[0]?.youtube_url) ||
    chunkSource?.youtube_url;

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6]">
      <NavBar />

      <main className="max-w-5xl mx-auto px-6 py-10 space-y-8">
        <div>
          <button
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>
        </div>

        {/* Hero Specs Header */}
        <div className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-6 border-b border-[#202430]">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider mb-1">
                <span>{brand}</span>
                {specs?.body_type && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#D4AF37]">{specs.body_type}</span>
                  </>
                )}
              </div>
              <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
                {model}{' '}
                {variant ? <span className="text-lg font-normal text-[#9CA3AF]">({variant})</span> : ''}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {specs?.ex_showroom_price_inr && (
                <div className="mr-4 text-left sm:text-right">
                  <div className="text-[11px] text-[#6B7280]">Ex-Showroom Price</div>
                  <div className="text-xl sm:text-2xl font-extrabold text-[#F3D97D] font-mono tabular-nums">
                    ₹{specs.ex_showroom_price_inr.toLocaleString('en-IN')}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={toggleCompare}
                className={`px-4 py-2.5 text-xs font-semibold uppercase tracking-wider rounded-lg border transition-colors flex items-center gap-1.5 ${
                  isComparing
                    ? 'gold-cta border-[#D4AF37] font-bold'
                    : 'bg-[#181B24] text-[#9CA3AF] border-[#2B3040] hover:text-white'
                }`}
              >
                <Scale className="w-4 h-4" />
                <span>{isComparing ? 'Comparing' : 'Compare'}</span>
              </button>

              <button
                type="button"
                onClick={toggleSave}
                className={`px-4 py-2.5 text-xs font-semibold uppercase tracking-wider rounded-lg border transition-colors flex items-center gap-1.5 ${
                  isSaved
                    ? 'bg-emerald-600 text-white border-emerald-500'
                    : 'bg-[#181B24] text-[#9CA3AF] border-[#2B3040] hover:text-white'
                }`}
              >
                <Bookmark className="w-4 h-4" />
                <span>{isSaved ? 'In Garage' : 'Save to Garage'}</span>
              </button>
            </div>
          </div>

          {/* Studio Showcase Image */}
          <div className="relative aspect-[21/9] sm:aspect-[24/9] bg-[#0A0B0E] rounded-xl overflow-hidden border border-[#232733] my-6 flex items-center justify-center p-4">
            <img
              src={getMotorcycleImage(
                brand,
                model,
                specs?.body_type,
                bike?.image_url || chunkSource?.image_url,
                youtubeUrl
              )}
              alt={`${brand} ${model}`}
              referrerPolicy="no-referrer"
              onError={(e) =>
                handleMotorcycleImageError(e.currentTarget, brand, model, youtubeUrl)
              }
              className="h-full object-contain"
            />
          </div>

          {/* Key Metric Highlights Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-6">
            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Gauge className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Engine</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.engine_cc ? `${specs.engine_cc} cc` : 'N/A'}
              </div>
            </div>

            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Zap className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Peak Power</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.power_bhp ? `${specs.power_bhp} BHP` : 'N/A'}
              </div>
            </div>

            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Fuel className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Torque</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.torque_nm ? `${specs.torque_nm} Nm` : 'N/A'}
              </div>
            </div>

            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Fuel className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Mileage</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.mileage_kmpl ? `${specs.mileage_kmpl} kmpl` : 'N/A'}
              </div>
            </div>

            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Weight className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Kerb Weight</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.kerb_weight_kg ? `${specs.kerb_weight_kg} kg` : 'N/A'}
              </div>
            </div>

            <div className="bg-[#161923] rounded-xl p-3 border border-[#232733]">
              <div className="text-[11px] text-[#6B7280] flex items-center gap-1">
                <Ruler className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Seat Height</span>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums mt-1">
                {specs?.seat_height_mm ? `${specs.seat_height_mm} mm` : 'N/A'}
              </div>
            </div>
          </div>
        </div>

        {/* All Variants & Feature Differences Section */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 mb-5 border-b border-[#202430]">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
                <Layers className="w-4 h-4" />
                <span>All Available Variants &amp; Trim Differences</span>
              </div>
              <h2 className="text-xl font-bold text-white">
                {brand} {model} Variant Lineup
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-1">
                {variant
                  ? `Our indexed road test video covers the ${variant} trim. Inspect all sold variants below to compare pricing and hardware upgrades.`
                  : `Compare every available trim of the ${brand} ${model} with feature differences vs the base model.`}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {variants.length === 0 ? (
                <button
                  type="button"
                  onClick={() => handleResearchVariants(false)}
                  disabled={researchingVariants}
                  className="gold-cta px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{researchingVariants ? 'Researching Variants...' : 'Research All Variants'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleResearchVariants(true)}
                  disabled={researchingVariants}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#181B24] hover:bg-[#222736] border border-[#2B3040] text-[#F3D97D] flex items-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${researchingVariants ? 'animate-spin' : ''}`} />
                  <span>{researchingVariants ? 'Refreshing...' : 'Refresh Variants'}</span>
                </button>
              )}
              {variants[0]?.oem_url && (
                <a
                  href={variants[0].oem_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-[#D4AF37] hover:text-[#FFF3C4] inline-flex items-center gap-1"
                >
                  <span>OEM Source</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {variantError && (
            <div className="mb-4 px-4 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {variantError}
            </div>
          )}

          {variantSummary && (
            <p className="text-xs text-[#D1D5DB] mb-4 bg-[#161923] border border-[#242836] rounded-xl px-4 py-3">
              {variantSummary}
            </p>
          )}

          {variants.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {variants.map((v) => {
                const isSelected = selectedVariant?.variant_id === v.variant_id;
                return (
                  <button
                    key={v.variant_id}
                    type="button"
                    onClick={() => setSelectedVariantId(v.variant_id)}
                    className={`text-left rounded-xl p-4 border transition-all flex flex-col justify-between ${
                      isSelected
                        ? 'bg-[#171B26] border-[#D4AF37] shadow-lg shadow-[#D4AF37]/5'
                        : 'bg-[#161923] border-[#252A38] hover:border-[#3A4156]'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="font-bold text-sm text-white">{v.variant_name}</div>
                        <div className="flex flex-wrap gap-1 justify-end">
                          {v.is_base && (
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#1E2330] text-[#9CA3AF] border border-[#2D3344]">
                              Base
                            </span>
                          )}
                          {v.is_reviewed_variant && (
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                              Video Trim
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-baseline gap-2 mb-3">
                        <span className="text-lg font-extrabold font-mono text-[#F3D97D]">
                          {v.ex_showroom_price_inr
                            ? `₹${v.ex_showroom_price_inr.toLocaleString('en-IN')}`
                            : 'N/A'}
                        </span>
                        {typeof v.price_delta_inr === 'number' && v.price_delta_inr > 0 && (
                          <span className="text-[11px] font-mono text-emerald-400">
                            +₹{v.price_delta_inr.toLocaleString('en-IN')} vs base
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-1.5 text-[11px] text-[#9CA3AF] mb-3">
                        {v.abs_channels && (
                          <div className="bg-[#11131B] px-2 py-1 rounded border border-[#222634] truncate">
                            ABS: <span className="text-white">{v.abs_channels}</span>
                          </div>
                        )}
                        {v.wheel_type && (
                          <div className="bg-[#11131B] px-2 py-1 rounded border border-[#222634] truncate">
                            {v.wheel_type}
                          </div>
                        )}
                        {v.instrument_cluster && (
                          <div className="col-span-2 bg-[#11131B] px-2 py-1 rounded border border-[#222634] truncate">
                            Cluster: <span className="text-white">{v.instrument_cluster}</span>
                          </div>
                        )}
                      </div>

                      {(v.diff_from_base.length > 0 || v.key_features.length > 0) && (
                        <div className="pt-2.5 border-t border-[#222736]">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#D4AF37] mb-1.5">
                            {v.diff_from_base.length > 0 ? 'Difference vs Base' : 'Key Features'}
                          </div>
                          <ul className="space-y-1 text-[11px] text-[#D1D5DB]">
                            {(v.diff_from_base.length > 0 ? v.diff_from_base : v.key_features)
                              .slice(0, 5)
                              .map((feat, idx) => (
                                <li key={idx} className="flex items-start gap-1.5">
                                  <Check className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                                  <span>{feat}</span>
                                </li>
                              ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    {v.colors.length > 0 && (
                      <div className="mt-3 pt-2 border-t border-[#222736] text-[10px] text-[#9CA3AF] truncate">
                        Colors: <span className="text-[#D1D5DB]">{v.colors.slice(0, 4).join(', ')}</span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#2A2F3E] bg-[#0E1016] p-5 text-xs text-[#9CA3AF]">
              Only the <strong className="text-white">{variant || 'primary'}</strong> trim specs are currently indexed. Click{' '}
              <strong className="text-[#F3D97D]">Research All Variants</strong> above to pull all trims and feature differences.
            </div>
          )}
        </section>

        {/* Video & Features 2-Column Split */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 shadow-xl flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#D4AF37] mb-3">
                <Youtube className="w-4 h-4" />
                <span>Verified Test Ride Review Video</span>
              </div>
              <h2 className="text-lg font-bold text-white mb-4">
                Watch Expert Ride Evaluation
              </h2>

              {youtubeUrl ? (
                <div className="aspect-video rounded-xl overflow-hidden border border-[#262A38] bg-black shadow-inner">
                  <iframe
                    src={youtubeUrl}
                    title={`Review video for ${brand} ${model}`}
                    allowFullScreen
                    className="w-full h-full"
                    loading="lazy"
                  />
                </div>
              ) : (
                <div className="aspect-video rounded-xl border border-dashed border-[#2B3040] bg-[#0D0F15] flex items-center justify-center text-xs text-[#9CA3AF]">
                  Test ride video coming soon.
                </div>
              )}
            </div>

            {specs?.warranty && (
              <div className="mt-4 pt-4 border-t border-[#202430] flex items-center justify-between text-xs text-[#9CA3AF]">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>Factory Warranty:</span>
                </span>
                <span className="font-semibold text-white">{specs.warranty}</span>
              </div>
            )}
          </section>

          <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 shadow-xl">
            <h2 className="text-lg font-bold text-white mb-4">Detailed Technical Specifications</h2>

            <dl className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Top Speed</dt>
                <dd className="font-semibold text-white font-mono tabular-nums">
                  {specs?.top_speed_kmph ? `${specs.top_speed_kmph} km/h` : 'N/A'}
                </dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Transmission</dt>
                <dd className="font-semibold text-white">{specs?.transmission || 'Manual'}</dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Ground Clearance</dt>
                <dd className="font-semibold text-white font-mono tabular-nums">
                  {specs?.ground_clearance_mm ? `${specs.ground_clearance_mm} mm` : 'N/A'}
                </dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Fuel Tank Capacity</dt>
                <dd className="font-semibold text-white font-mono tabular-nums">
                  {specs?.fuel_tank_l ? `${specs.fuel_tank_l} L` : 'N/A'}
                </dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Braking System</dt>
                <dd className="font-semibold text-white">
                  {specs?.braking_front || 'Disc'} (Front) / {specs?.braking_rear || 'Disc'} (Rear)
                </dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">ABS Configuration</dt>
                <dd className="font-semibold text-white">{specs?.abs_channels || 'Standard'}</dd>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b border-[#202430]">
                <dt className="text-[#9CA3AF]">Suspension Setup</dt>
                <dd className="font-semibold text-white text-right max-w-xs truncate">
                  {specs?.suspension_front || 'Telescopic'} / {specs?.suspension_rear || 'Monoshock'}
                </dd>
              </div>
            </dl>

            <div className="mt-6 pt-4 border-t border-[#202430]">
              <div className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider mb-3">
                Features &amp; Connectivity
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  { label: 'Digital TFT/LCD Cluster', active: specs?.digital_cluster_yn === 'Yes' },
                  { label: 'Bluetooth Connectivity', active: specs?.bluetooth_yn === 'Yes' },
                  { label: 'USB Phone Charger', active: specs?.usb_charging_yn === 'Yes' },
                  { label: 'All-LED Lighting', active: specs?.led_lighting_yn === 'Yes' },
                  { label: 'Keyless Ignition', active: specs?.keyless_start_yn === 'Yes' },
                ].map((feat) => (
                  <div
                    key={feat.label}
                    className="flex items-center gap-2 p-2 bg-[#161923] rounded-lg border border-[#232733]"
                  >
                    {feat.active ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <X className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                    )}
                    <span className={feat.active ? 'text-white' : 'text-[#6B7280]'}>
                      {feat.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        {/* On-Road Price & Running Cost Calculator */}
        <OnRoadCalculator
          brand={brand}
          model={selectedVariant ? `${model} (${selectedVariant.variant_name})` : model}
          exShowroomPriceInr={effectivePriceInr}
          engineCc={specs?.engine_cc || bike?.engine_cc}
          mileageKmpl={specs?.mileage_kmpl || bike?.mileage_kmpl}
        />

        {/* Reviewer Transcripts Section */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#D4AF37] mb-3">
            <Sparkles className="w-4 h-4" />
            <span>Indexed Road Test Transcripts</span>
          </div>
          <h2 className="text-xl font-bold text-white mb-6">
            Reviewer Impressions &amp; Road Findings
          </h2>

          <div className="space-y-4">
            {bike?.chunks && bike.chunks.length > 0 ? (
              bike.chunks.map((ch, idx) => (
                <div
                  key={ch.chunk_id || idx}
                  className="bg-[#161923] border border-[#252A38] rounded-xl p-4"
                >
                  <div className="text-[11px] font-semibold text-[#9CA3AF] mb-1">
                    Road Observation #{idx + 1}
                  </div>
                  <p className="text-xs text-[#D2D6E3] leading-relaxed italic">
                    &ldquo;{ch.text}&rdquo;
                  </p>
                </div>
              ))
            ) : chunkSource?.snippet ? (
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] font-semibold text-[#9CA3AF] mb-1">
                  Road Observation
                </div>
                <p className="text-xs text-[#D2D6E3] leading-relaxed italic">
                  &ldquo;{chunkSource.snippet}&rdquo;
                </p>
              </div>
            ) : (
              <p className="text-xs text-[#9CA3AF]">
                No review excerpts directly linked for this model.
              </p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
};

export default DetailsPage;