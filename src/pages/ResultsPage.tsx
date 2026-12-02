import { useState, useEffect, useRef } from 'react';
import { useSearch } from '../context/SearchContext';
import { useAuth } from '../context/AuthContext';
import { NavBar } from '../components/NavBar';
import { SynthesisFormatter } from '../components/SynthesisFormatter';
import { useNavigate, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Bookmark,
  Scale,
  ArrowLeft,
  ExternalLink,
  Sparkles,
  Send,
  MessageSquare,
} from 'lucide-react';
import { getMotorcycleImage, getMotorcycleFallbackImage } from '../utils/motorcycleImages';
import {
  agentRecommend,
  askQuestionStream,
  type Source,
} from '../services/api';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';

const DEFAULT_FOLLOWUPS = [
  'Compare the top 2 contenders',
  'Which has better pillion comfort?',
  'Show options under ₹2.5 Lakhs',
  'Which runs cooler in city traffic?',
];

export const ResultsPage = () => {
  const { response, request, setResponse, loading, setLoading } = useSearch();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [streamingAnswer, setStreamingAnswer] = useState<string>('');
  const [streamSources, setStreamSources] = useState<Source[]>([]);
  const [appliedCriteria, setAppliedCriteria] = useState<string[]>([]);
  const [isStreaming, setIsStreaming] = useState<boolean>(false);

  const [followupInput, setFollowupInput] = useState<string>('');
  const [followupLoading, setFollowupLoading] = useState<boolean>(false);
  const [history, setHistory] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>(
    []
  );

  const startedRequestKey = useRef<string>('');

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
      setSavedIds(Array.isArray(saved) ? saved : []);
      const compare = JSON.parse(localStorage.getItem('compareList') || '[]');
      setCompareIds(Array.isArray(compare) ? compare : []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!request && !response && !loading) {
      navigate('/finder');
      return;
    }

    if (response) {
      setStreamingAnswer(response.answer);
      setStreamSources(response.sources);
      setAppliedCriteria(response.applied_criteria || []);
      return;
    }

    if (request && !response) {
      const reqKey = JSON.stringify(request);
      if (startedRequestKey.current === reqKey) return;
      startedRequestKey.current = reqKey;

      setIsStreaming(true);
      setLoading(true);
      setStreamingAnswer('');
      setStreamSources([]);
      setAppliedCriteria([]);

      let accumulated = '';
      let latestSources: Source[] = [];
      let latestCriteria: string[] = [];

      askQuestionStream(request, {
        onSources: (sources, meta) => {
          latestSources = sources;
          latestCriteria = meta?.applied_criteria || [];
          setStreamSources(sources);
          setAppliedCriteria(latestCriteria);
          setLoading(false);
        },
        onDelta: (chunk) => {
          accumulated += chunk;
          setStreamingAnswer(accumulated);
        },
        onDone: () => {
          setIsStreaming(false);
          setLoading(false);
          const finalResp = {
            answer: accumulated,
            sources: latestSources,
            applied_criteria: latestCriteria,
          };
          setResponse(finalResp);
          setHistory([
            { role: 'user', content: request.question },
            { role: 'assistant', content: accumulated },
          ]);
        },
        onError: () => {
          setIsStreaming(false);
          setLoading(false);
        },
      });
    }
  }, [request, response, loading, navigate, setLoading, setResponse]);

  const handleFollowup = async (questionText: string) => {
    const clean = questionText.trim();
    if (!clean || followupLoading) return;
    setFollowupLoading(true);
    setFollowupInput('');
    try {
      const resp = await agentRecommend({
        question: clean,
        history,
        top_k: request?.top_k || 6,
      });
      setStreamingAnswer(resp.answer);
      setStreamSources(resp.sources);
      setAppliedCriteria(resp.applied_criteria || appliedCriteria);
      setResponse(resp);
      setHistory((prev) => [
        ...prev,
        { role: 'user', content: clean },
        { role: 'assistant', content: resp.answer },
      ]);
    } catch (err) {
      console.error(err);
    } finally {
      setFollowupLoading(false);
    }
  };

  const toggleSave = async (src: Source) => {
    const id = src.motorcycle_id || src.chunk_id;
    const isCurrentlySaved = savedIds.includes(id) || savedIds.includes(src.chunk_id);
    const next = isCurrentlySaved
      ? savedIds.filter((item) => item !== id && item !== src.chunk_id)
      : [...savedIds, id];

    setSavedIds(next);
    localStorage.setItem('savedMotorcycles', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));

    if (user?.uid && user?.emailVerified) {
      const safeBikeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const garageRef = doc(db, 'users', user.uid, 'garage', safeBikeId);
      try {
        if (isCurrentlySaved) {
          await deleteDoc(garageRef);
        } else {
          await setDoc(garageRef, {
            motorcycleId: safeBikeId,
            ownerId: user.uid,
            brand: src.brand || 'Motorcycle',
            model: src.model || id,
            bodyType: src.specs?.body_type || 'Motorcycle',
            exShowroomPriceInr: src.specs?.ex_showroom_price_inr || 0,
            statusTag: 'Shortlisted',
            notes: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(
          err,
          isCurrentlySaved ? OperationType.DELETE : OperationType.WRITE,
          `users/${user.uid}/garage/${safeBikeId}`
        );
      }
    }
  };

  const toggleCompare = (id: string) => {
    const next = compareIds.includes(id)
      ? compareIds.filter((item) => item !== id)
      : [...compareIds, id];
    setCompareIds(next);
    localStorage.setItem('compareList', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));
  };

  const activeSources = response?.sources?.length ? response.sources : streamSources;
  const activeAnswer = streamingAnswer || response?.answer || '';
  const activeFollowups =
    response?.suggested_followups && response.suggested_followups.length > 0
      ? response.suggested_followups
      : DEFAULT_FOLLOWUPS;

  if (loading && activeSources.length === 0 && !activeAnswer) {
    return (
      <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6] flex flex-col">
        <NavBar />
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <div className="w-8 h-8 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin mb-4" />
          <h2 className="text-xl font-bold text-white">Synthesizing Road Test Intelligence</h2>
          <p className="text-xs text-[#9CA3AF] mt-2 max-w-sm">
            Matching hybrid vector + BM25 records across verified rider reviews...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6]">
      <NavBar />

      <main className="max-w-5xl mx-auto px-6 py-10">
        {/* Navigation & Query Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 pb-6 border-b border-[#222634]">
          <div>
            <Link
              to="/finder"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white mb-2 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Refine Query</span>
            </Link>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Test Ride Analysis &amp; Recommendations
            </h1>
            {request?.question && (
              <p className="text-xs text-[#9CA3AF] mt-1 max-w-2xl italic">
                &ldquo;{request.question}&rdquo;
              </p>
            )}
            {appliedCriteria.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 mt-2.5 text-[11px] text-[#F3D97D] font-mono">
                <span className="text-[#6B7280] uppercase font-sans tracking-wider">
                  Criteria:
                </span>
                {appliedCriteria.map((c, idx) => (
                  <span key={c}>
                    {idx > 0 && <span className="text-[#4B5563] mr-2">·</span>}
                    {c}
                  </span>
                ))}
              </div>
            )}
          </div>

          {compareIds.length > 0 && (
            <Link
              to="/compare"
              className="gold-cta px-4 py-2 text-xs font-bold uppercase tracking-wider rounded-lg transition-all whitespace-nowrap shrink-0 flex items-center gap-1.5 self-start sm:self-auto"
            >
              <Scale className="w-3.5 h-3.5" />
              <span>Compare Selected ({compareIds.length})</span>
            </Link>
          )}
        </div>

        {/* Grounded AI Synthesis + Conversational Refinement */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 mb-10 shadow-xl relative overflow-hidden">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#D4AF37]">
              <Sparkles className="w-4 h-4" />
              <span>Reviewer Consensus &amp; Verdict</span>
            </div>
            {(isStreaming || followupLoading) && (
              <span className="text-[11px] font-mono text-[#F3D97D] animate-pulse">
                Streaming response...
              </span>
            )}
          </div>

          <div className="mt-2">
            {activeAnswer ? (
              <SynthesisFormatter content={activeAnswer} />
            ) : (
              <div className="py-6 text-xs text-[#9CA3AF]">Generating synthesis...</div>
            )}
          </div>

          {/* Conversational Follow-up Advisor */}
          <div className="mt-8 pt-6 border-t border-[#202430]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F3D97D] mb-3">
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Ask a Follow-Up Question to Refine Shortlist</span>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleFollowup(followupInput);
              }}
              className="flex items-center gap-2 bg-[#0D0F15] border border-[#282D3C] focus-within:border-[#D4AF37]/70 rounded-xl p-1.5 mb-3 transition-colors"
            >
              <input
                type="text"
                value={followupInput}
                onChange={(e) => setFollowupInput(e.target.value)}
                placeholder="e.g. Compare the top 2 on highway cruising or filter under ₹2.5L..."
                className="w-full bg-transparent text-white placeholder-[#6B7280] px-3 py-2 text-xs focus:outline-none"
              />
              <button
                type="submit"
                disabled={followupLoading || !followupInput.trim()}
                className="gold-cta px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider disabled:opacity-50 flex items-center gap-1.5 shrink-0"
              >
                <Send className="w-3 h-3" />
                <span>{followupLoading ? 'Refining...' : 'Refine'}</span>
              </button>
            </form>

            <div className="flex flex-wrap gap-2">
              {activeFollowups.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={followupLoading}
                  onClick={() => handleFollowup(prompt)}
                  className="text-[11px] text-[#9CA3AF] hover:text-[#FFF3C4] bg-[#161923] hover:bg-[#1E2230] border border-[#252A38] hover:border-[#D4AF37]/40 rounded-md px-2.5 py-1 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Source Transcripts Grid */}
        <section>
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-xl font-bold text-white">
                Distinct Matching Motorcycles &amp; Road Test Evidence
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-1">
                Direct road test quotes, specifications, and video reviews for each candidate motorcycle.
              </p>
            </div>
            <span className="text-xs font-mono text-[#F3D97D] tabular-nums font-semibold bg-[#D4AF37]/10 border border-[#D4AF37]/30 px-2.5 py-1 rounded-lg">
              {activeSources.length} matching motorcycles
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {activeSources.map((src, index) => {
              const bikeId = src.motorcycle_id || src.chunk_id;
              const isSaved = savedIds.includes(bikeId) || savedIds.includes(src.chunk_id);
              const isComparing =
                compareIds.includes(bikeId) || compareIds.includes(src.chunk_id);
              const specs = src.specs;

              return (
                <motion.div
                  key={src.chunk_id}
                  className="bg-[#12141B] border border-[#242836] rounded-xl p-5 flex flex-col justify-between hover:border-[#D4AF37]/45 transition-colors shadow-lg"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2, delay: index * 0.04 }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div>
                        <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                          Match #{index + 1} · {src.brand}
                        </div>
                        <h3 className="text-lg font-bold text-white">
                          {src.model} {src.variant ? `(${src.variant})` : ''}
                        </h3>
                      </div>
                      {specs?.ex_showroom_price_inr && (
                        <div className="text-right">
                          <div className="text-[10px] text-[#6B7280]">Ex-Showroom</div>
                          <div className="text-xs font-bold text-[#F3D97D] font-mono tabular-nums">
                            ₹{specs.ex_showroom_price_inr.toLocaleString('en-IN')}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="relative aspect-[16/9] bg-[#0A0B0E] rounded-lg overflow-hidden border border-[#222634] my-2 flex items-center justify-center p-2">
                      <img
                        src={getMotorcycleImage(
                          src.brand,
                          src.model,
                          specs?.body_type,
                          src.image_url,
                          src.youtube_url
                        )}
                        alt={`${src.brand} ${src.model}`}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img.dataset.fallbackApplied) return;
                          img.dataset.fallbackApplied = '1';
                          img.src = getMotorcycleFallbackImage(src.youtube_url);
                        }}
                        className="w-full h-full object-contain"
                      />
                    </div>

                    {specs && (
                      <div className="grid grid-cols-3 gap-2 py-2.5 my-3 border-y border-[#202430] text-[11px]">
                        <div>
                          <span className="text-[#6B7280] block">Engine</span>
                          <span className="font-semibold text-white font-mono tabular-nums">
                            {specs.engine_cc ? `${specs.engine_cc} cc` : 'N/A'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#6B7280] block">Power</span>
                          <span className="font-semibold text-white font-mono tabular-nums">
                            {specs.power_bhp ? `${specs.power_bhp} BHP` : 'N/A'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#6B7280] block">Mileage</span>
                          <span className="font-semibold text-white font-mono tabular-nums">
                            {specs.mileage_kmpl ? `${specs.mileage_kmpl} kmpl` : 'N/A'}
                          </span>
                        </div>
                      </div>
                    )}

                    {src.youtube_url && (
                      <div className="relative aspect-video rounded-lg overflow-hidden my-3 border border-[#222634] bg-black">
                        <iframe
                          src={src.youtube_url}
                          title={`Review video for ${src.brand} ${src.model}`}
                          allowFullScreen
                          className="w-full h-full"
                          loading="lazy"
                        />
                      </div>
                    )}

                    <div className="bg-[#161923] border border-[#252A38] rounded-lg p-3 my-2">
                      <div className="text-[11px] font-semibold text-[#D4AF37] mb-1">
                        Reviewer Road Impression:
                      </div>
                      <p className="text-xs text-[#CBD3E1] leading-relaxed italic">
                        &ldquo;{src.snippet}&rdquo;
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-4 mt-2 border-t border-[#202430]">
                    <Link
                      to={`/details/${bikeId}`}
                      className="px-3 py-1.5 text-xs font-semibold text-[#F3D97D] hover:text-[#090A0D] hover:bg-[#D4AF37] border border-[#D4AF37]/60 rounded-lg transition-colors flex items-center gap-1"
                    >
                      <span>Full Specs</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleCompare(bikeId)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1 ${
                          isComparing
                            ? 'gold-cta border-[#D4AF37] font-bold'
                            : 'bg-[#181B24] text-[#9CA3AF] border-[#282D3B] hover:text-white'
                        }`}
                      >
                        <Scale className="w-3.5 h-3.5" />
                        <span>{isComparing ? 'Comparing' : 'Compare'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleSave(src)}
                        className={`p-1.5 rounded-lg border transition-colors ${
                          isSaved
                            ? 'bg-emerald-600 text-white border-emerald-500'
                            : 'bg-[#181B24] text-[#9CA3AF] border-[#282D3B] hover:text-white'
                        }`}
                        title={isSaved ? 'Saved in Garage' : 'Save to Garage'}
                      >
                        <Bookmark className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
};

export default ResultsPage;