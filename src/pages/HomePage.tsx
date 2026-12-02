import { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import { GoldWaveCanvas } from '../components/GoldWaveCanvas';
import { useSearch } from '../context/SearchContext';
import { listMotorcycles, type MotorcycleBrief } from '../services/api';
import { getMotorcycleImage, getMotorcycleFallbackImage } from '../utils/motorcycleImages';
import { extractPromptProperties } from '../utils/promptParser';
import { Search, ArrowRight, Gauge, Fuel, Zap } from 'lucide-react';

const HERO_IMAGE = '/src/assets/images/hero_motorcycle_showcase_1791705992085.jpg';
const ADVENTURE_IMAGE = '/src/assets/images/moto_adventure_trail_1791706004672.jpg';
const SPORT_IMAGE = '/src/assets/images/moto_sport_apex_1791706016325.jpg';
const ROADSTER_IMAGE = '/src/assets/images/moto_classic_roadster_1791706029378.jpg';

const QUICK_PROMPTS = [
  'Faired motorcycles for track riding',
  'Royal Enfield Himalayan 450 vs Triumph Scrambler 400X for touring',
  'Best comfortable bike for daily Bangalore traffic and bad roads under 2.5 lakhs',
  'Lightweight low seat height bike with dual-channel ABS for city commute',
];

export const HomePage = () => {
  const navigate = useNavigate();
  const { setRequest, setResponse, loading } = useSearch();
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<MotorcycleBrief[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [searchFilter, setSearchFilter] = useState('');

  useEffect(() => {
    listMotorcycles().then((data) => {
      setCatalog(data);
    });
  }, []);

  const detectedProperties = useMemo(() => {
    if (query.trim().length < 4) return [];
    return extractPromptProperties(query).criteriaLabels;
  }, [query]);

  const handleAsk = (textToAsk: string) => {
    if (!textToAsk.trim() || loading) return;
    const payload = { question: textToAsk.trim(), top_k: 6 };
    setResponse(null);
    setRequest(payload);
    navigate('/results');
  };

  const filteredBikes = catalog.filter((b) => {
    const matchCat =
      activeCategory === 'All' ||
      b.body_type?.toLowerCase().includes(activeCategory.toLowerCase()) ||
      b.specs?.body_type?.toLowerCase().includes(activeCategory.toLowerCase());
    const matchSearch =
      !searchFilter ||
      `${b.brand} ${b.model}`.toLowerCase().includes(searchFilter.toLowerCase());
    return matchCat && matchSearch;
  });

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6]">
      <NavBar />

      {/* Hero Section with Interactive 24k Metallic Gold Micro-Dot Wave */}
      <section className="relative overflow-hidden border-b border-[#262B3A]">
        <div className="absolute inset-0 z-0">
          <img
            src={HERO_IMAGE}
            alt="Performance motorcycle on coastal highway at dusk"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-28"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0A0B0E] via-[#0A0B0E]/75 to-[#0A0B0E]/45" />
        </div>

        <GoldWaveCanvas
          density="hero"
          className="absolute inset-0 w-full h-full z-[1] opacity-95"
        />

        <div className="relative z-10 max-w-6xl mx-auto px-6 py-20 lg:py-28">
          <div className="max-w-3xl">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#F3D97D] mb-4">
              <span>Grounded Motorcycle Intelligence</span>
              <span aria-hidden="true" className="text-[#8E6817]">·</span>
              <span>4,600+ Verified Video Transcripts</span>
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-white mb-6 leading-tight">
              Real rider consensus.
              <br />
              <span className="gold-gradient-text">No marketing fluff.</span>
            </h1>

            <p className="text-lg text-[#9CA3AF] mb-8 leading-relaxed max-w-2xl">
              Ask anything about faired track machines, ride ergonomics, real-world mileage, or highway stability. Grounded directly in professional road test transcripts across 250+ motorcycles.
            </p>

            {/* Direct Ask Input */}
            <div className="gold-metallic-panel focus-within:border-[#F3D97D]/75 rounded-xl p-2 backdrop-blur-md mb-3 max-w-2xl transition-colors">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAsk(query);
                }}
                className="flex items-center gap-2"
              >
                <Search className="w-5 h-5 text-[#D4AF37] ml-3 shrink-0" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Ask naturally (e.g. faired motorcycles for track riding under 12 lakhs)..."
                  className="w-full bg-transparent text-white placeholder-[#6B7280] px-2 py-2.5 text-sm focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={loading || !query.trim()}
                  className="gold-cta px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-lg transition-all disabled:opacity-50 shrink-0 flex items-center gap-1.5"
                >
                  <span>Ask AI</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>

            {detectedProperties.length > 0 && (
              <div className="mb-3 text-[11px] font-mono text-[#F3D97D]">
                <span className="text-[#9CA3AF] font-sans uppercase tracking-wider mr-2">
                  Auto-parsed filters:
                </span>
                {detectedProperties.join(' · ')}
              </div>
            )}

            {/* Quick Prompts */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#9CA3AF]">
              <span className="text-[#6B7280]">Try:</span>
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    setQuery(prompt);
                    handleAsk(prompt);
                  }}
                  className="text-left bg-[#141720]/90 hover:bg-[#1D212D] hover:text-[#FFF3C4] border border-[#262B38] hover:border-[#D4AF37]/55 rounded-md px-2.5 py-1 transition-all truncate max-w-xs"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Proof & Metrics Strip */}
      <section className="border-b border-[#222634] bg-[#0F1117]">
        <div className="max-w-6xl mx-auto px-6 py-6 grid grid-cols-2 md:grid-cols-4 gap-6">
          <div>
            <div className="text-2xl font-bold text-white tabular-nums font-mono">4,672</div>
            <div className="text-xs text-[#9CA3AF] mt-1">Review excerpts indexed</div>
          </div>
          <div>
            <div className="text-2xl font-bold text-white tabular-nums font-mono">254</div>
            <div className="text-xs text-[#9CA3AF] mt-1">Motorcycles with OEM specs</div>
          </div>
          <div>
            <div className="text-2xl font-bold gold-gradient-text tabular-nums font-mono">100%</div>
            <div className="text-xs text-[#9CA3AF] mt-1">Source-grounded citations</div>
          </div>
          <div>
            <div className="text-2xl font-bold text-white tabular-nums font-mono">Pinecone + BM25 + 1024d</div>
            <div className="text-xs text-[#9CA3AF] mt-1">Compulsory hybrid vector retrieval</div>
          </div>
        </div>
      </section>

      {/* Featured Rider Categories Bento */}
      <section className="max-w-6xl mx-auto px-6 py-16">
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div>
            <h2 className="text-2xl font-bold text-white">Explore by Riding Discipline</h2>
            <p className="text-sm text-[#9CA3AF] mt-1">
              Curated motorcycle segments tested under Indian terrain and riding conditions.
            </p>
          </div>
          <Link
            to="/finder"
            className="text-xs font-semibold uppercase tracking-wider text-[#F3D97D] hover:text-[#FFF3C4] flex items-center gap-1 transition-colors"
          >
            <span>Open Custom Finder</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Card 1: Adventure & Touring */}
          <div
            onClick={() => {
              setActiveCategory('Adventure');
              const el = document.getElementById('catalog-section');
              el?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="group relative overflow-hidden rounded-xl bg-[#12141B] border border-[#262A36] hover:border-[#D4AF37]/55 hover:shadow-[0_0_24px_rgba(212,175,55,0.12)] transition-all cursor-pointer h-72 flex flex-col justify-end p-6"
          >
            <img
              src={ADVENTURE_IMAGE}
              alt="Adventure motorcycle"
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-45 group-hover:scale-105 transition-transform duration-500"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0A0B0E] via-[#0A0B0E]/45 to-transparent" />
            <div className="relative z-10">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#D4AF37]">
                Off-road &amp; Highway
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Adventure &amp; Tourers</h3>
              <p className="text-xs text-[#9CA3AF] mt-1">
                High ground clearance, upright ergonomics, luggage capability.
              </p>
            </div>
          </div>

          {/* Card 2: Performance Sport */}
          <div
            onClick={() => {
              setActiveCategory('Sport');
              const el = document.getElementById('catalog-section');
              el?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="group relative overflow-hidden rounded-xl bg-[#12141B] border border-[#262A36] hover:border-[#D4AF37]/55 hover:shadow-[0_0_24px_rgba(212,175,55,0.12)] transition-all cursor-pointer h-72 flex flex-col justify-end p-6"
          >
            <img
              src={SPORT_IMAGE}
              alt="Sport motorcycle"
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-45 group-hover:scale-105 transition-transform duration-500"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0A0B0E] via-[#0A0B0E]/45 to-transparent" />
            <div className="relative z-10">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#D4AF37]">
                Track &amp; Cornering
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Sport &amp; Track Machines</h3>
              <p className="text-xs text-[#9CA3AF] mt-1">
                Aggressive clip-ons, aerodynamic fairings, high-rev powerbands.
              </p>
            </div>
          </div>

          {/* Card 3: Modern Classic / Roadster */}
          <div
            onClick={() => {
              setActiveCategory('Cruiser');
              const el = document.getElementById('catalog-section');
              el?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="group relative overflow-hidden rounded-xl bg-[#12141B] border border-[#262A36] hover:border-[#D4AF37]/55 hover:shadow-[0_0_24px_rgba(212,175,55,0.12)] transition-all cursor-pointer h-72 flex flex-col justify-end p-6"
          >
            <img
              src={ROADSTER_IMAGE}
              alt="Classic roadster motorcycle"
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-45 group-hover:scale-105 transition-transform duration-500"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0A0B0E] via-[#0A0B0E]/45 to-transparent" />
            <div className="relative z-10">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#D4AF37]">
                Torque &amp; Heritage
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Roadsters &amp; Cruisers</h3>
              <p className="text-xs text-[#9CA3AF] mt-1">
                Low-end grunt, relaxed seating, timeless neo-retro aesthetics.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Motorcycle Catalog & Specification Hub */}
      <section id="catalog-section" className="border-t border-[#222634] bg-[#0D0F14] py-16">
        <div className="max-w-6xl mx-auto px-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
            <div>
              <h2 className="text-2xl font-bold text-white">
                Motorcycle Specification &amp; Review Library
              </h2>
              <p className="text-sm text-[#9CA3AF] mt-1">
                Browse detailed technical specs and reviewer impressions from 250+ motorcycles.
              </p>
            </div>

            {/* Search within catalog */}
            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-3" />
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Search model or brand..."
                className="w-full bg-[#141720] border border-[#2A2E3D] rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-[#6B7280] focus:outline-none focus:border-[#D4AF37]"
              />
            </div>
          </div>

          {/* Interactive Category Filter Bar */}
          <div className="flex items-center gap-2 overflow-x-auto pb-4 mb-6 border-b border-[#202430]">
            {['All', 'Sport', 'Adventure', 'Naked', 'Cruiser', 'Commuter', 'Scooter'].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap shrink-0 ${
                  activeCategory === cat
                    ? 'gold-cta font-bold shadow-[0_0_12px_rgba(212,175,55,0.2)]'
                    : 'bg-[#161922] text-[#9CA3AF] hover:text-white hover:bg-[#1E222E]'
                }`}
              >
                {cat === 'Naked' ? 'Naked / Street' : cat}
              </button>
            ))}
          </div>

          {/* Catalog Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredBikes.slice(0, 18).map((bike) => {
              const price = bike.ex_showroom_price_inr
                ? `₹${bike.ex_showroom_price_inr.toLocaleString('en-IN')}`
                : 'Price on request';

              return (
                <div
                  key={bike.motorcycle_id}
                  className="group bg-[#12141B] border border-[#242836] rounded-xl overflow-hidden hover:border-[#D4AF37]/45 hover:shadow-[0_0_24px_rgba(212,175,55,0.1)] transition-all flex flex-col justify-between"
                >
                  <div className="relative aspect-[16/10] bg-[#0A0B0E] border-b border-[#202430] flex items-center justify-center p-3">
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
                      loading="lazy"
                      onError={(e) => {
                        const img = e.currentTarget;
                        if (img.dataset.fallbackApplied) return;
                        img.dataset.fallbackApplied = '1';
                        img.src = getMotorcycleFallbackImage(bike.youtube_url);
                      }}
                      className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute top-2.5 right-2.5 bg-black/80 backdrop-blur-sm text-[10px] font-semibold text-[#F3D97D] px-2 py-0.5 rounded border border-[#D4AF37]/30">
                      {bike.body_type || 'Motorcycle'}
                    </div>
                  </div>

                  <div className="p-5 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div>
                          <span className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
                            {bike.brand}
                          </span>
                          <h4 className="text-lg font-bold text-white group-hover:text-[#F3D97D] transition-colors">
                            {bike.model}
                          </h4>
                        </div>
                      </div>

                      {/* Spec Indicators */}
                      <div className="grid grid-cols-3 gap-2 my-4 py-3 border-y border-[#202430] text-xs">
                        <div>
                          <div className="text-[#6B7280] flex items-center gap-1">
                            <Gauge className="w-3 h-3 text-[#D4AF37]" />
                            <span>Displacement</span>
                          </div>
                          <div className="font-semibold text-white font-mono tabular-nums mt-0.5">
                            {bike.engine_cc ? `${bike.engine_cc} cc` : 'N/A'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#6B7280] flex items-center gap-1">
                            <Zap className="w-3 h-3 text-[#D4AF37]" />
                            <span>Power</span>
                          </div>
                          <div className="font-semibold text-white font-mono tabular-nums mt-0.5">
                            {bike.power_bhp ? `${bike.power_bhp} BHP` : 'N/A'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#6B7280] flex items-center gap-1">
                            <Fuel className="w-3 h-3 text-[#D4AF37]" />
                            <span>Mileage</span>
                          </div>
                          <div className="font-semibold text-white font-mono tabular-nums mt-0.5">
                            {bike.mileage_kmpl ? `${bike.mileage_kmpl} kmpl` : 'N/A'}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-[11px] text-[#6B7280]">Ex-Showroom</div>
                        <div className="text-sm font-bold text-white font-mono tabular-nums">
                          {price}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const compare = JSON.parse(localStorage.getItem('compareList') || '[]');
                            if (!compare.includes(bike.motorcycle_id)) {
                              compare.push(bike.motorcycle_id);
                              localStorage.setItem('compareList', JSON.stringify(compare));
                              window.dispatchEvent(new Event('storage'));
                            }
                            navigate('/compare');
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium text-[#9CA3AF] hover:text-white bg-[#181B24] rounded-md transition-colors"
                        >
                          Compare
                        </button>

                        <Link
                          to={`/details/${bike.motorcycle_id}`}
                          className="gold-cta px-3 py-1.5 text-xs font-bold rounded-md transition-all"
                        >
                          Reviews
                        </Link>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredBikes.length === 0 && (
            <div className="text-center py-12 text-[#9CA3AF]">
              No motorcycles matched your search criteria.
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export default HomePage;