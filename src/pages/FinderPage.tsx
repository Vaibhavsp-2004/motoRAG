import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import { GoldWaveCanvas } from '../components/GoldWaveCanvas';
import { useSearch } from '../context/SearchContext';
import { listMotorcycles } from '../services/api';
import { Sparkles, Compass, Check, ArrowRight } from 'lucide-react';

const CATEGORIES = [
  { label: 'Any Style', value: '' },
  { label: 'Adventure / Tourer', value: 'Adventure' },
  { label: 'Naked / Streetfighter', value: 'Naked' },
  { label: 'Sport / Track', value: 'Sport' },
  { label: 'Cruiser / Retro', value: 'Cruiser' },
  { label: 'Commuter / Daily', value: 'Commuter' },
  { label: 'Maxi / Urban Scooter', value: 'Scooter' },
];

const BUDGET_OPTIONS = [
  { label: 'Any Budget', maxPrice: undefined },
  { label: 'Under ₹1.5 Lakh', maxPrice: 150000 },
  { label: '₹1.5L – ₹3 Lakh', maxPrice: 300000 },
  { label: '₹3L – ₹6 Lakh', maxPrice: 600000 },
  { label: 'Above ₹6 Lakh', maxPrice: undefined },
];

const RIDER_PREFERENCES = [
  'Comfortable upright ergonomics',
  'Pillion rider comfort for touring',
  'Low seat height (< 800mm)',
  'High fuel economy (> 40 kmpl)',
  'Dual-channel ABS & safety tech',
  'Lightweight & easy in city traffic',
  'Smooth highway cruising at 110+ km/h',
  'Tractable low-end torque for daily commute',
];

const SAMPLE_SCENARIOS = [
  {
    title: 'Daily City Commuter + Weekend Getaways',
    query:
      'Looking for a reliable motorcycle under 2.5 lakhs with comfortable suspension for potholes, good pillion seat, and easy handling in dense Bangalore traffic.',
  },
  {
    title: 'Mid-Weight Highway Tourer',
    query:
      'Need an adventure or sports-tourer between 3 to 5 lakhs that can cruise comfortably at 110-120 km/h on highways with minimal vibrations and luggage space.',
  },
  {
    title: 'Beginner Track & Corner Carver',
    query:
      'Recommend an engaging, agile sportbike for occasional track days and canyon carving with precise front-end feel and forgiving power delivery.',
  },
  {
    title: 'Relaxed Retro Cruiser for Solo Cruising',
    query:
      'Want a classic roadster with rich exhaust thump, low seat height, and laid-back seating for relaxed evening rides and weekend breakfasts.',
  },
];

export const FinderPage = () => {
  const { setRequest, setResponse, loading } = useSearch();
  const navigate = useNavigate();

  const [question, setQuestion] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedBudget, setSelectedBudget] = useState<number | undefined>(undefined);
  const [selectedBrand, setSelectedBrand] = useState('');
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedPriorities, setSelectedPriorities] = useState<string[]>([]);
  const [matchCount, setMatchCount] = useState<number>(6);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    listMotorcycles().then((bikes) => {
      const uniqueBrands = Array.from(
        new Set(bikes.map((b) => b.brand).filter(Boolean) as string[])
      ).sort();
      setBrands(uniqueBrands);
    });
  }, []);

  const togglePriority = (p: string) => {
    setSelectedPriorities((prev) =>
      prev.includes(p) ? prev.filter((item) => item !== p) : [...prev, p]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) {
      setFormError('Please enter what you are looking for, or pick a sample scenario below.');
      return;
    }

    setFormError('');

    let enrichedQuery = question.trim();
    if (selectedBudget) {
      enrichedQuery += ` Maximum budget under ₹${(selectedBudget / 100000).toFixed(1)} Lakhs.`;
    }
    if (selectedPriorities.length > 0) {
      enrichedQuery += ` Specific rider priorities: ${selectedPriorities.join(', ')}.`;
    }

    const payload = {
      question: enrichedQuery,
      brand: selectedBrand || undefined,
      body_type: selectedCategory || undefined,
      top_k: matchCount,
    };

    setResponse(null);
    setRequest(payload);
    navigate('/results');
  };

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6] relative overflow-x-hidden">
      <GoldWaveCanvas
        density="ambient"
        className="fixed inset-0 w-full h-full opacity-35 z-0"
      />
      <div className="relative z-10">
        <NavBar />

        <main className="max-w-4xl mx-auto px-6 py-12">
          <div className="mb-8">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-2">
              <Compass className="w-4 h-4" />
              <span>AI Motorcycle Matchmaker</span>
            </div>
            <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
              Find the Exact Motorcycle for Your Riding Life
            </h1>
            <p className="text-sm text-[#9CA3AF] mt-2 max-w-2xl leading-relaxed">
              Specify your riding routine, physical height/build, budget constraints, or highway expectations. Our hybrid retrieval engine scans thousands of test ride transcripts to stream tailored matches.
            </p>
          </div>

          {/* Finder Form */}
          <form
            onSubmit={handleSubmit}
            className="space-y-8 bg-[#12141B]/95 border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-2xl backdrop-blur-md"
          >
            {/* Main Query Area */}
            <div>
              <label htmlFor="question" className="block text-sm font-semibold text-white mb-2">
                Describe Your Requirements &amp; Riding Style
              </label>
              <textarea
                id="question"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={4}
                placeholder="e.g. I am 5'7&quot;, daily office commute is 25km in heavy traffic with terrible potholes. On weekends I want to ride to the hills with my spouse. Budget is 2.5 to 3.5 lakhs. Looking for comfortable suspension and good low-end torque."
                className="w-full bg-[#181B24] border border-[#2B3040] rounded-xl p-4 text-sm text-white placeholder-[#6B7280] focus:outline-none focus:border-[#D4AF37] transition-colors resize-y"
              />
              {formError && (
                <div className="bg-red-950/40 border border-red-500/30 rounded-xl p-3.5 mt-3 flex items-center justify-between gap-3 text-xs text-red-200">
                  <span>{formError}</span>
                </div>
              )}
            </div>

            {/* Quick Priority Checklist */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#9CA3AF] mb-3">
                Rider Priority Tags (Click to include)
              </label>
              <div className="flex flex-wrap gap-2">
                {RIDER_PREFERENCES.map((pref) => {
                  const active = selectedPriorities.includes(pref);
                  return (
                    <button
                      key={pref}
                      type="button"
                      onClick={() => togglePriority(pref)}
                      className={`text-xs px-3 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 ${
                        active
                          ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F3E5AB] font-medium'
                          : 'bg-[#161922] border-[#282D3B] text-[#9CA3AF] hover:text-white hover:border-[#3A4052]'
                      }`}
                    >
                      {active && <Check className="w-3 h-3 text-[#D4AF37]" />}
                      <span>{pref}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Filters Row: Category, Brand, Budget, and Match Count */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-[#202430]">
              <div>
                <label htmlFor="category" className="block text-xs font-semibold text-[#9CA3AF] mb-2">
                  Body / Category Style
                </label>
                <select
                  id="category"
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.label} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="brand" className="block text-xs font-semibold text-[#9CA3AF] mb-2">
                  Brand Filter (Optional)
                </label>
                <select
                  id="brand"
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
                >
                  <option value="">Any Manufacturer</option>
                  {brands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="budget" className="block text-xs font-semibold text-[#9CA3AF] mb-2">
                  Price Target
                </label>
                <select
                  id="budget"
                  value={selectedBudget ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedBudget(val ? Number(val) : undefined);
                  }}
                  className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
                >
                  {BUDGET_OPTIONS.map((b) => (
                    <option key={b.label} value={b.maxPrice ?? ''}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="match-count" className="block text-xs font-semibold text-[#9CA3AF] mb-2">
                  Number of Recommendations
                </label>
                <select
                  id="match-count"
                  value={matchCount}
                  onChange={(e) => setMatchCount(Number(e.target.value))}
                  className="w-full bg-[#181B24] border border-[#2B3040] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37]"
                >
                  <option value={4}>Top 4 Focused</option>
                  <option value={6}>Top 6 Curated (Default)</option>
                  <option value={8}>Top 8 Extended</option>
                  <option value={10}>Top 10 All Matches</option>
                  <option value={12}>Top 12 Deep Comparison</option>
                </select>
              </div>
            </div>

            {/* Submit Button */}
            <div className="pt-2">
              <button
                type="submit"
                disabled={loading}
                className="gold-cta w-full sm:w-auto px-8 py-3.5 text-xs font-bold uppercase tracking-widest rounded-xl transition-all shadow-[0_0_24px_rgba(212,175,55,0.2)] disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                <span>Synthesize Recommendations</span>
              </button>
            </div>
          </form>

          {/* Sample Scenarios */}
          <section className="mt-14">
            <h2 className="text-base font-bold text-white mb-4">Sample Real-World Scenarios</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {SAMPLE_SCENARIOS.map((sc) => (
                <div
                  key={sc.title}
                  onClick={() => {
                    setQuestion(sc.query);
                    window.scrollTo({ top: 120, behavior: 'smooth' });
                  }}
                  className="bg-[#12141B]/95 border border-[#242836] hover:border-[#D4AF37]/45 rounded-xl p-4 cursor-pointer transition-colors group"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-white group-hover:text-[#E8C864] transition-colors">
                      {sc.title}
                    </h3>
                    <ArrowRight className="w-3.5 h-3.5 text-[#6B7280] group-hover:text-[#D4AF37] transition-colors" />
                  </div>
                  <p className="text-xs text-[#9CA3AF] mt-2 line-clamp-2 leading-relaxed">
                    {sc.query}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
};

export default FinderPage;
