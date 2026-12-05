import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import { GoldWaveCanvas } from '../components/GoldWaveCanvas';
import { useAuth } from '../context/AuthContext';
import {
  applyLaunchDiscovery,
  batchResearchVariants,
  computeVectorSimilarity,
  getAgentLaunches,
  getEmbeddingsStatus,
  listMotorcycles,
  rejectLaunchDiscovery,
  researchMotorcycleVariants,
  runRagBenchmarks,
  triggerAgentDiscovery,
  triggerSemanticIndexing,
  type BenchmarkRunResponse,
  type EmbeddingSimilarityResponse,
  type EmbeddingsStatusResponse,
  type LaunchDiscoveryItem,
  type MotorcycleBrief,
  type VariantResearchResponse,
} from '../services/api';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  Radar,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Gauge,
  Clock,
  ShieldCheck,
  Terminal,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Database,
  Search,
  Layers,
  Loader2,
} from 'lucide-react';

interface StoredBenchmarkSnapshot {
  runId: string;
  top1Accuracy: number;
  precisionAt5: number;
  avgLatencyMs: number;
  cacheHitRate: number;
  totalQueries: number;
}

export const IntelligencePage = () => {
  const { user, isAdmin, getIdToken, signInWithGoogle } = useAuth();

  const [launches, setLaunches] = useState<LaunchDiscoveryItem[]>([]);
  const [scheduleHourUtc, setScheduleHourUtc] = useState<number>(2);
  const [lastRunAt, setLastRunAt] = useState<string | null>(null);
  const [loadingLaunches, setLoadingLaunches] = useState(true);
  const [scanningLaunches, setScanningLaunches] = useState(false);
  const [processingDiscoveryId, setProcessingDiscoveryId] = useState<string | null>(null);
  const [launchFeedback, setLaunchFeedback] = useState<string>('');

  const [catalogBikes, setCatalogBikes] = useState<MotorcycleBrief[]>([]);
  const [selectedBikeId, setSelectedBikeId] = useState<string>('');
  const [variantLoading, setVariantLoading] = useState(false);
  const [batchVariantLoading, setBatchVariantLoading] = useState(false);
  const [variantResult, setVariantResult] = useState<VariantResearchResponse | null>(null);
  const [variantFeedback, setVariantFeedback] = useState<string>('');

  const [benchmarkResult, setBenchmarkResult] = useState<BenchmarkRunResponse | null>(null);
  const [runningBenchmark, setRunningBenchmark] = useState(false);
  const [savedSnapshots, setSavedSnapshots] = useState<StoredBenchmarkSnapshot[]>([]);
  const [showFastApiGuide, setShowFastApiGuide] = useState(true);
  const [vecStatus, setVecStatus] = useState<EmbeddingsStatusResponse | null>(null);
  const [indexingSemantic, setIndexingSemantic] = useState(false);
  const [semanticFeedback, setSemanticFeedback] = useState('');
  const [simQuery, setSimQuery] = useState('faired motorcycles for track riding');
  const [simResults, setSimResults] = useState<EmbeddingSimilarityResponse | null>(null);
  const [simLoading, setSimLoading] = useState(false);

  const loadLaunches = async () => {
    setLoadingLaunches(true);
    try {
      const data = await getAgentLaunches();
      setLaunches(data.items || []);
      setScheduleHourUtc(data.schedule_hour_utc ?? 2);
      setLastRunAt(data.last_run_at || null);
    } catch (err: any) {
      console.error(err);
    } finally {
      setLoadingLaunches(false);
    }
  };

  const loadBenchmarkSnapshots = async () => {
    try {
      const snap = await getDocs(
        query(collection(db, 'benchmarkRuns'), orderBy('createdAt', 'desc'), limit(5))
      );
      const list: StoredBenchmarkSnapshot[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          runId: String(data.runId || d.id),
          top1Accuracy: Number(data.top1Accuracy ?? 0),
          precisionAt5: Number(data.precisionAt5 ?? 0),
          avgLatencyMs: Number(data.avgLatencyMs ?? 0),
          cacheHitRate: Number(data.cacheHitRate ?? 0),
          totalQueries: Number(data.totalQueries ?? 0),
        };
      });
      setSavedSnapshots(list);
    } catch {
      // ignore initial read if empty
    }
  };

  const loadVectorStatus = async () => {
    try {
      const st = await getEmbeddingsStatus();
      setVecStatus(st);
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    loadLaunches();
    loadBenchmarkSnapshots();
    loadVectorStatus();
    listMotorcycles()
      .then((bikes) => {
        setCatalogBikes(bikes);
        if (bikes.length > 0) {
          setSelectedBikeId((prev) => prev || bikes[0].motorcycle_id);
        }
      })
      .catch(() => {
        // ignore
      });
  }, []);

  const handleResearchSelectedBike = async (forceRefresh = false) => {
    if (!selectedBikeId || variantLoading) return;
    setVariantLoading(true);
    setVariantFeedback('');
    try {
      const res = await researchMotorcycleVariants({
        motorcycle_id: selectedBikeId,
        force_refresh: forceRefresh,
      });
      setVariantResult(res);
      setVariantFeedback(
        `Loaded ${res.variants.length} variant${res.variants.length === 1 ? '' : 's'} for ${res.brand} ${res.model} (${res.cached ? 'SQLite cache' : res.source_type}).`
      );
    } catch (err: any) {
      setVariantFeedback(err?.message || 'Unable to research variants.');
    } finally {
      setVariantLoading(false);
    }
  };

  const handleBatchVariantResearch = async () => {
    if (!isAdmin || batchVariantLoading) return;
    setBatchVariantLoading(true);
    setVariantFeedback('');
    try {
      const token = await getIdToken(true);
      if (!token) throw new Error('Please sign in again to obtain a fresh admin token.');
      const res = await batchResearchVariants(token, { limit: 5, force_refresh: false });
      if (res.results.length > 0) {
        setVariantResult(res.results[0]);
      }
      setVariantFeedback(
        `Batch Variant Agent enriched ${res.researched_count} motorcycles (${res.total_variants_found} total variants indexed into SQLite & RAG).`
      );
    } catch (err: any) {
      setVariantFeedback(err?.message || 'Batch variant research failed.');
    } finally {
      setBatchVariantLoading(false);
    }
  };

  const handleBuildSemanticEmbeddings = async () => {
    if (!isAdmin || indexingSemantic) return;
    setIndexingSemantic(true);
    setSemanticFeedback('');
    try {
      const token = await getIdToken(true);
      if (!token) throw new Error('Please sign in again to obtain a fresh admin token.');
      const res = await triggerSemanticIndexing(token, {
        batch_limit: 500,
        force_reembed: false,
        sync_pinecone: true,
      });
      setSemanticFeedback(res.message);
      await loadVectorStatus();
    } catch (err: any) {
      setSemanticFeedback(err?.message || 'Semantic embedding indexing failed.');
    } finally {
      setIndexingSemantic(false);
    }
  };

  const handleRunSimilarity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simQuery.trim() || simLoading) return;
    setSimLoading(true);
    try {
      const res = await computeVectorSimilarity({ query: simQuery.trim(), top_k: 5 });
      setSimResults(res);
    } catch (err) {
      console.error(err);
    } finally {
      setSimLoading(false);
    }
  };

  const syncLaunchToFirestore = async (item: LaunchDiscoveryItem) => {
    if (!isAdmin) return;
    const safeId = item.discovery_id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    const ref = doc(db, 'launchDiscoveries', safeId);
    const safeSummary = String(item.diff_summary || 'Verified official OEM launch specification.').slice(0, 1200);
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, {
        verificationStatus: item.verification_status,
        exShowroomPriceInr: Number(item.ex_showroom_price_inr || 0),
        diffSummary: safeSummary,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        discoveryId: safeId,
        brand: String(item.brand || 'Unknown').slice(0, 80),
        model: String(item.model || 'Model').slice(0, 120),
        variant: String(item.variant || 'Standard').slice(0, 120),
        bodyType: String(item.body_type || 'Motorcycle').slice(0, 60),
        exShowroomPriceInr: Number(item.ex_showroom_price_inr || 0),
        engineCc: Number(item.engine_cc || 0),
        powerBhp: Number(item.power_bhp || 0),
        oemUrl: String(item.oem_url || 'https://www.bikewale.com').slice(0, 500),
        diffSummary: safeSummary,
        verificationStatus: item.verification_status,
        agentSource: String(item.agent_source || 'launch_discovery').slice(0, 80),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  };

  const handleScanNow = async () => {
    if (!isAdmin) return;
    setScanningLaunches(true);
    setLaunchFeedback('');
    try {
      const token = await getIdToken(true);
      if (!token) throw new Error('Please sign in again to obtain a fresh token.');
      const res = await triggerAgentDiscovery(token, false);
      const discovered: LaunchDiscoveryItem[] = res.items || res.discovered || [];
      for (const item of discovered) {
        try {
          await syncLaunchToFirestore(item);
        } catch (syncErr) {
          console.warn('Firestore launch mirror skipped:', syncErr);
        }
      }
      setLaunchFeedback(
        `Daily Launch & Price Watchdog scan finished (${discovered.length} updates reviewed).`
      );
      await loadLaunches();
    } catch (err: any) {
      setLaunchFeedback(err?.message || 'Unable to trigger scan.');
    } finally {
      setScanningLaunches(false);
    }
  };

  const handleApprove = async (item: LaunchDiscoveryItem) => {
    if (!isAdmin) {
      setLaunchFeedback('Admin privileges required to approve launches into the live catalog.');
      return;
    }
    setProcessingDiscoveryId(item.discovery_id);
    setLaunchFeedback('');
    try {
      const token = await getIdToken(true);
      if (!token) throw new Error('Please sign in again to obtain a fresh admin token.');
      await applyLaunchDiscovery(item.discovery_id, token);
      setLaunches((prev) =>
        prev.map((l) =>
          l.discovery_id === item.discovery_id
            ? { ...l, verification_status: 'applied' }
            : l
        )
      );
      try {
        await syncLaunchToFirestore({ ...item, verification_status: 'applied' });
      } catch (syncErr) {
        console.warn('Firestore launch update mirror skipped:', syncErr);
      }
      setLaunchFeedback(
        `Applied ${item.brand} ${item.model} to live SQLite catalog, vector engine & triggered variant discovery.`
      );
    } catch (err: any) {
      setLaunchFeedback(err?.message || 'Failed to apply discovery.');
    } finally {
      setProcessingDiscoveryId(null);
    }
  };

  const handleReject = async (item: LaunchDiscoveryItem) => {
    if (!isAdmin) {
      setLaunchFeedback('Admin privileges required to dismiss launches.');
      return;
    }
    setProcessingDiscoveryId(item.discovery_id);
    setLaunchFeedback('');
    try {
      const token = await getIdToken(true);
      if (!token) throw new Error('Please sign in again to obtain a fresh admin token.');
      await rejectLaunchDiscovery(item.discovery_id, token);
      setLaunches((prev) =>
        prev.map((l) =>
          l.discovery_id === item.discovery_id
            ? { ...l, verification_status: 'rejected' }
            : l
        )
      );
      try {
        await syncLaunchToFirestore({ ...item, verification_status: 'rejected' });
      } catch (syncErr) {
        console.warn('Firestore launch dismiss mirror skipped:', syncErr);
      }
      setLaunchFeedback(`Dismissed ${item.brand} ${item.model}.`);
    } catch (err: any) {
      setLaunchFeedback(err?.message || 'Failed to dismiss discovery.');
    } finally {
      setProcessingDiscoveryId(null);
    }
  };

  const handleRunBenchmarks = async () => {
    setRunningBenchmark(true);
    try {
      const res = await runRagBenchmarks();
      setBenchmarkResult(res);

      if (isAdmin) {
        const safeRunId = res.run_id.replace(/[^a-zA-Z0-9_-]/g, '_');
        try {
          await setDoc(doc(db, 'benchmarkRuns', safeRunId), {
            runId: safeRunId,
            top1Accuracy: res.top1_accuracy,
            precisionAt5: res.precision_at_5,
            avgLatencyMs: res.avg_latency_ms,
            cacheHitRate: res.cache_hit_rate,
            totalQueries: res.total_queries,
            createdAt: serverTimestamp(),
          });
          await loadBenchmarkSnapshots();
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `benchmarkRuns/${safeRunId}`);
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setRunningBenchmark(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6] relative overflow-x-hidden">
      <NavBar />

      {/* Ambient interactive gold dot wave */}
      <div className="relative border-b border-[#222634] overflow-hidden">
        <GoldWaveCanvas density="ambient" className="absolute inset-0 w-full h-full opacity-65" />
        <div className="relative z-10 max-w-6xl mx-auto px-6 py-12">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-2">
                <Radar className="w-4 h-4" />
                <span>Automated Motorcycle Intelligence</span>
              </div>
              <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
                Daily Launch Updates &amp; RAG Benchmarks
              </h1>
              <p className="text-sm text-[#9CA3AF] mt-2 max-w-2xl leading-relaxed">
                Autonomous OEM launch discovery running every 24 hours, paired with verified retrieval accuracy and latency benchmarks.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="bg-[#12141B]/90 border border-[#282D3B] rounded-xl px-4 py-2 text-xs">
                <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF] flex items-center gap-1.5">
                  <Clock className="w-3 h-3 text-[#D4AF37]" />
                  <span>Daily Schedule</span>
                </div>
                <div className="font-mono text-white font-semibold mt-0.5">
                  {String(scheduleHourUtc).padStart(2, '0')}:00 UTC · 24h cycle
                </div>
              </div>

              {isAdmin ? (
                <button
                  type="button"
                  onClick={handleScanNow}
                  disabled={scanningLaunches}
                  className="gold-cta px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-2 disabled:opacity-60 shadow-lg"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningLaunches ? 'animate-spin' : ''}`} />
                  <span>{scanningLaunches ? 'Scanning OEM Sites...' : 'Scan Launches Now'}</span>
                </button>
              ) : !user ? (
                <button
                  type="button"
                  onClick={signInWithGoogle}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#161922] hover:bg-[#1E222E] border border-[#D4AF37]/40 text-[#F3D97D] transition-colors"
                >
                  Sign In for Admin Controls
                </button>
              ) : null}
            </div>
          </div>

          {launchFeedback && (
            <div className="mt-5 px-4 py-2.5 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 text-xs text-[#FFF3C4]">
              {launchFeedback}
            </div>
          )}
        </div>
      </div>

      <main className="max-w-6xl mx-auto px-6 py-10 space-y-12">
        {/* Section 1: Daily Launch & Price Watchdog Feed */}
        <section>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-6">
            <div>
              <h2 className="text-xl font-bold text-white">
                Discovered Motorcycle Launches &amp; Spec Updates
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-0.5">
                Verified against official manufacturer pages before entering the recommendation catalog.
                {lastRunAt && (
                  <span className="ml-2 font-mono text-[#D4AF37]">
                    Last scan: {new Date(lastRunAt).toLocaleString()}
                  </span>
                )}
              </p>
            </div>
          </div>

          {loadingLaunches ? (
            <div className="py-12 flex justify-center">
              <div className="w-7 h-7 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin" />
            </div>
          ) : launches.length === 0 ? (
            <div className="bg-[#12141B] border border-[#242836] rounded-2xl p-8 text-center text-xs text-[#9CA3AF]">
              No pending launch updates at this time. Scheduled daily check runs automatically.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {launches.map((item) => (
                <div
                  key={item.discovery_id}
                  className="bg-[#12141B] border border-[#242836] hover:border-[#D4AF37]/40 rounded-xl p-5 transition-colors flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                          {item.brand} · {item.body_type}
                        </div>
                        <h3 className="text-lg font-bold text-white">
                          {item.model} {item.variant ? `(${item.variant})` : ''}
                        </h3>
                      </div>

                      <span
                        className={`text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border ${
                          item.verification_status === 'applied'
                            ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
                            : item.verification_status === 'rejected'
                            ? 'text-[#9CA3AF] bg-[#1A1D27] border-[#2C3140]'
                            : 'text-[#F3D97D] bg-[#D4AF37]/10 border-[#D4AF37]/30'
                        }`}
                      >
                        {item.verification_status}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 py-2.5 my-3 border-y border-[#202430] text-xs">
                      <div>
                        <span className="text-[10px] text-[#9CA3AF] block">Ex-Showroom</span>
                        <span className="font-mono font-bold text-white">
                          ₹{item.ex_showroom_price_inr.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-[#9CA3AF] block">Engine</span>
                        <span className="font-mono font-bold text-white">{item.engine_cc} cc</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-[#9CA3AF] block">Power</span>
                        <span className="font-mono font-bold text-white">{item.power_bhp} BHP</span>
                      </div>
                    </div>

                    <p className="text-xs text-[#D1D5DB] leading-relaxed mb-3">
                      {item.diff_summary}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#202430]">
                    <a
                      href={item.oem_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-medium text-[#D4AF37] hover:text-[#FFF3C4] inline-flex items-center gap-1"
                    >
                      <span>Official OEM Source</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    {item.verification_status === 'pending' && (
                      isAdmin ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={processingDiscoveryId === item.discovery_id}
                            onClick={() => handleReject(item)}
                            className="px-2.5 py-1 text-xs rounded-md bg-[#181B24] hover:bg-[#232735] text-[#9CA3AF] hover:text-white flex items-center gap-1 disabled:opacity-50"
                          >
                            {processingDiscoveryId === item.discovery_id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5" />
                            )}
                            <span>Dismiss</span>
                          </button>
                          <button
                            type="button"
                            disabled={processingDiscoveryId === item.discovery_id}
                            onClick={() => handleApprove(item)}
                            className="gold-cta px-3 py-1 text-xs font-bold rounded-md flex items-center gap-1 disabled:opacity-50"
                          >
                            {processingDiscoveryId === item.discovery_id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {processingDiscoveryId === item.discovery_id ? 'Applying...' : 'Approve'}
                            </span>
                          </button>
                        </div>
                      ) : !user ? (
                        <button
                          type="button"
                          onClick={signInWithGoogle}
                          className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-[#181B24] hover:bg-[#232735] border border-[#D4AF37]/30 text-[#F3D97D]"
                        >
                          Admin Sign In to Approve
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#6B7280]">Admin account required</span>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Section 1.5: Agent 6 · Variant & Feature Comparison Research Agent */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 mb-6 border-b border-[#202430]">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
                <Layers className="w-4 h-4" />
                <span>Variant &amp; Feature Research Agent</span>
              </div>
              <h2 className="text-xl font-bold text-white">
                Multi-Variant Trim &amp; Hardware Diff Discovery
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-1 max-w-2xl">
                When review videos cover only a single variant, this agent fetches every currently sold trim and highlights exact hardware, ABS, cluster, and pricing differences vs the base variant.
              </p>
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={handleBatchVariantResearch}
                disabled={batchVariantLoading}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#161922] hover:bg-[#1E222E] border border-[#D4AF37]/40 text-[#F3D97D] transition-colors flex items-center gap-2 disabled:opacity-60 shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${batchVariantLoading ? 'animate-spin' : ''}`} />
                <span>{batchVariantLoading ? 'Enriching 5 Models...' : 'Batch Enrich 5 Models'}</span>
              </button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-5">
            <select
              value={selectedBikeId}
              onChange={(e) => setSelectedBikeId(e.target.value)}
              aria-label="Select motorcycle for variant research"
              className="flex-1 bg-[#0D0F15] border border-[#282D3C] focus:border-[#D4AF37]/70 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none"
            >
              {catalogBikes.map((b) => (
                <option key={b.motorcycle_id} value={b.motorcycle_id}>
                  {b.brand} {b.model} {b.variant ? `(Video trim: ${b.variant})` : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => handleResearchSelectedBike(false)}
              disabled={variantLoading || !selectedBikeId}
              className="gold-cta px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-60 shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{variantLoading ? 'Researching...' : 'Fetch All Variants'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleResearchSelectedBike(true)}
              disabled={variantLoading || !selectedBikeId}
              className="px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-[#161922] hover:bg-[#1E222E] border border-[#2A2F3E] text-[#D1D5DB] flex items-center justify-center gap-1.5 disabled:opacity-60 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${variantLoading ? 'animate-spin' : ''}`} />
              <span>Live Refresh</span>
            </button>
          </div>

          {variantFeedback && (
            <div className="mb-5 px-4 py-2.5 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 text-xs text-[#FFF3C4]">
              {variantFeedback}
            </div>
          )}

          {variantResult ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#161923] border border-[#252A38] rounded-xl px-4 py-3 text-xs">
                <div>
                  <span className="font-bold text-white">
                    {variantResult.brand} {variantResult.model}
                  </span>
                  {variantResult.reviewed_variant && (
                    <span className="ml-2 text-[#9CA3AF]">
                      · Indexed Video Trim:{' '}
                      <span className="text-[#F3D97D] font-medium">{variantResult.reviewed_variant}</span>
                    </span>
                  )}
                  <p className="text-[11px] text-[#9CA3AF] mt-1">{variantResult.variant_summary}</p>
                </div>
                {variantResult.motorcycle_id && (
                  <Link
                    to={`/motorcycles/${variantResult.motorcycle_id}`}
                    className="text-xs font-semibold text-[#D4AF37] hover:text-[#FFF3C4] inline-flex items-center gap-1 shrink-0"
                  >
                    <span>Open Bike Page</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {variantResult.variants.map((v) => (
                  <div
                    key={v.variant_id}
                    className="bg-[#161923] border border-[#262B3A] rounded-xl p-4 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <h3 className="text-sm font-bold text-white">{v.variant_name}</h3>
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
                        <span className="text-base font-extrabold font-mono text-[#F3D97D]">
                          {v.ex_showroom_price_inr
                            ? `₹${v.ex_showroom_price_inr.toLocaleString('en-IN')}`
                            : 'Price Varies'}
                        </span>
                        {typeof v.price_delta_inr === 'number' && v.price_delta_inr > 0 && (
                          <span className="text-[11px] font-mono text-emerald-400">
                            +₹{v.price_delta_inr.toLocaleString('en-IN')} vs base
                          </span>
                        )}
                      </div>

                      <div className="space-y-1 text-[11px] text-[#9CA3AF] mb-3">
                        {v.abs_channels && (
                          <div>
                            ABS: <span className="text-white font-medium">{v.abs_channels}</span>
                          </div>
                        )}
                        {v.instrument_cluster && (
                          <div>
                            Cluster: <span className="text-white font-medium">{v.instrument_cluster}</span>
                          </div>
                        )}
                        {v.wheel_type && (
                          <div>
                            Wheels: <span className="text-white font-medium">{v.wheel_type}</span>
                          </div>
                        )}
                      </div>

                      {(v.diff_from_base.length > 0 || v.key_features.length > 0) && (
                        <div className="pt-2.5 border-t border-[#222736]">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#D4AF37] mb-1.5">
                            {v.diff_from_base.length > 0 ? 'Feature Upgrades vs Base' : 'Key Equipment'}
                          </div>
                          <ul className="space-y-1 text-[11px] text-[#D1D5DB]">
                            {(v.diff_from_base.length > 0 ? v.diff_from_base : v.key_features)
                              .slice(0, 5)
                              .map((feat, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                  <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                                  <span>{feat}</span>
                                </li>
                              ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#9CA3AF]">
              Choose any motorcycle above and click <strong className="text-white">Fetch All Variants</strong> to compare every trim and its feature upgrades side by side.
            </div>
          )}
        </section>

        {/* Section 2: Automated RAG Quality & Benchmark Guard */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 mb-6 border-b border-[#202430]">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
                <Gauge className="w-4 h-4" />
                <span>Retrieval Accuracy &amp; Latency Guard</span>
              </div>
              <h2 className="text-xl font-bold text-white">
                Automated Golden Suite Benchmarks
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-1">
                Evaluates hybrid Pinecone + BM25 + spec-filter retrieval accuracy across real rider scenarios.
              </p>
            </div>

            <button
              type="button"
              onClick={handleRunBenchmarks}
              disabled={runningBenchmark}
              className="gold-cta px-5 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-2 disabled:opacity-60 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{runningBenchmark ? 'Running Suite...' : 'Run Benchmark Suite'}</span>
            </button>
          </div>

          {benchmarkResult ? (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                  <div className="text-[11px] text-[#9CA3AF]">Top-1 Accuracy</div>
                  <div className="text-2xl font-extrabold text-[#F3D97D] font-mono tabular-nums mt-1">
                    {benchmarkResult.top1_accuracy.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                  <div className="text-[11px] text-[#9CA3AF]">Precision@5</div>
                  <div className="text-2xl font-extrabold text-white font-mono tabular-nums mt-1">
                    {benchmarkResult.precision_at_5.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                  <div className="text-[11px] text-[#9CA3AF]">Avg Retrieval Latency</div>
                  <div className="text-2xl font-extrabold text-white font-mono tabular-nums mt-1">
                    {benchmarkResult.avg_latency_ms.toFixed(1)} ms
                  </div>
                </div>
                <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                  <div className="text-[11px] text-[#9CA3AF]">Query Cache Hit Rate</div>
                  <div className="text-2xl font-extrabold text-emerald-400 font-mono tabular-nums mt-1">
                    {benchmarkResult.cache_hit_rate.toFixed(1)}%
                  </div>
                </div>
              </div>

              {benchmarkResult.cache_hit_rate === 0 && (
                <div className="px-4 py-2.5 rounded-xl bg-[#161923] border border-[#252A38] text-xs text-[#9CA3AF]">
                  First benchmark run evaluates <span className="text-white font-semibold">{benchmarkResult.total_queries} distinct queries</span> against a cold cache (0.0% hits). Click <span className="text-[#F3D97D] font-semibold">Run Benchmark Suite</span> again to measure warm cache hits and near-instant latency.
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#222634] text-[#9CA3AF]">
                      <th className="py-2.5 pr-4 font-semibold">Golden Test Query</th>
                      <th className="py-2.5 px-4 font-semibold">Top Match</th>
                      <th className="py-2.5 px-4 font-semibold">Precision@5</th>
                      <th className="py-2.5 px-4 font-semibold">Latency</th>
                      <th className="py-2.5 pl-4 font-semibold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E222E]">
                    {benchmarkResult.details.map((row) => (
                      <tr key={row.query} className="hover:bg-[#161923]">
                        <td className="py-3 pr-4 text-white max-w-md">{row.query}</td>
                        <td className="py-3 px-4 font-medium text-[#F3D97D]">{row.top_match}</td>
                        <td className="py-3 px-4 font-mono tabular-nums text-white">
                          {row.precision_at_5.toFixed(0)}%
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-[#9CA3AF]">
                          {row.latency_ms.toFixed(1)} ms
                        </td>
                        <td className="py-3 pl-4 text-right">
                          {row.top1_pass ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                              <ShieldCheck className="w-3.5 h-3.5" /> Pass
                            </span>
                          ) : (
                            <span className="text-amber-400 font-semibold">Miss</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#9CA3AF] py-4">
              Click <strong className="text-white">Run Benchmark Suite</strong> to measure live retrieval precision, cache speedup, and latency across curated rider test cases.
            </div>
          )}

          {savedSnapshots.length > 0 && (
            <div className="mt-6 pt-5 border-t border-[#202430]">
              <div className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-semibold mb-3">
                Saved Benchmark Snapshots
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {savedSnapshots.map((s) => (
                  <div
                    key={s.runId}
                    className="bg-[#161923] border border-[#242836] rounded-lg px-3.5 py-2.5 text-xs flex items-center justify-between"
                  >
                    <span className="font-mono text-[#D4AF37] truncate max-w-[120px]">
                      {s.runId}
                    </span>
                    <span className="font-mono text-white">
                      {s.top1Accuracy.toFixed(0)}% · {s.avgLatencyMs.toFixed(0)}ms
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Section 2.5: Compulsory Pinecone & Independent Vector Similarity Module */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 mb-6 border-b border-[#202430]">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
                <Database className="w-4 h-4" />
                <span>Independent Vector Engine + Compulsory Pinecone</span>
              </div>
              <h2 className="text-xl font-bold text-white">
                1024-Dim Embeddings &amp; Cosine Similarity Explorer
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-1">
                Runs independently of LLM agents with zero external API quota limits, powering compulsory Pinecone + BM25 + dense RRF retrieval.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {isAdmin ? (
                <button
                  type="button"
                  onClick={handleBuildSemanticEmbeddings}
                  disabled={indexingSemantic}
                  className="gold-cta px-3.5 py-2 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${indexingSemantic ? 'animate-spin' : ''}`} />
                  <span>
                    {indexingSemantic ? 'Indexing 500 Chunks...' : 'Build Semantic Embeddings'}
                  </span>
                </button>
              ) : !user ? (
                <button
                  type="button"
                  onClick={signInWithGoogle}
                  className="gold-cta px-3.5 py-2 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-1.5"
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>Sign In as Admin to Build Embeddings</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled
                  title="Admin Google account required to build semantic embeddings"
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#161922] border border-[#2A2F3E] text-[#6B7280] cursor-not-allowed flex items-center gap-1.5"
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>Admin Only: Build Semantic Embeddings</span>
                </button>
              )}
              <button
                type="button"
                onClick={loadVectorStatus}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#161922] hover:bg-[#1E222E] border border-[#2A2F3E] text-[#F3D97D] transition-colors shrink-0"
              >
                Refresh Index Stats
              </button>
            </div>
          </div>

          {semanticFeedback && (
            <div className="mb-5 px-4 py-2.5 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 text-xs text-[#FFF3C4]">
              {semanticFeedback}
            </div>
          )}

          {vecStatus && (
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Pinecone Index</div>
                <div className="text-sm font-bold text-[#F3D97D] font-mono mt-1">
                  {vecStatus.pinecone.index_name || 'moto-rag'} ({vecStatus.pinecone.metric || 'cosine'})
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Pinecone Vectors</div>
                <div className="text-2xl font-extrabold text-white font-mono tabular-nums mt-0.5">
                  {(vecStatus.pinecone.total_record_count ?? 0).toLocaleString('en-IN')}
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Semantic Embeddings ({vecStatus.independent_vector_engine.semantic_model || 'gemini-embedding-2'})</div>
                <div className="text-xl font-extrabold text-[#F3D97D] font-mono tabular-nums mt-0.5">
                  {(vecStatus.independent_vector_engine.semantic_embeddings_count ?? vecStatus.semantic_embeddings_db ?? 0).toLocaleString('en-IN')} / {vecStatus.independent_vector_engine.indexed_chunks.toLocaleString('en-IN')}
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Structured Features Indexed</div>
                <div className="text-2xl font-extrabold text-emerald-400 font-mono tabular-nums mt-0.5">
                  {(vecStatus.features_indexed ?? 0).toLocaleString('en-IN')} models
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Cross-Encoder Reranker</div>
                <div className="text-xs font-bold text-white font-mono mt-1.5 truncate">
                  {vecStatus.reranker?.primary || 'pinecone:bge-reranker-v2-m3'}
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Dense Vector Dim</div>
                <div className="text-2xl font-extrabold text-white font-mono tabular-nums mt-0.5">
                  {vecStatus.independent_vector_engine.dimension}d
                </div>
              </div>
            </div>
          )}

          <form onSubmit={handleRunSimilarity} className="flex items-center gap-2 bg-[#0D0F15] border border-[#282D3C] focus-within:border-[#D4AF37]/70 rounded-xl p-1.5 mb-5">
            <Search className="w-4 h-4 text-[#D4AF37] ml-3 shrink-0" />
            <input
              type="text"
              value={simQuery}
              onChange={(e) => setSimQuery(e.target.value)}
              placeholder="Test direct cosine similarity (bypasses LLM agents)..."
              className="w-full bg-transparent text-white placeholder-[#6B7280] px-2 py-2 text-xs focus:outline-none"
            />
            <button
              type="submit"
              disabled={simLoading || !simQuery.trim()}
              className="gold-cta px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider disabled:opacity-50 shrink-0"
            >
              {simLoading ? 'Scoring...' : 'Compute Cosine'}
            </button>
          </form>

          {simResults && (
            <div className="space-y-2.5">
              <div className="text-[11px] font-mono text-[#9CA3AF]">
                Dim: <span className="text-[#F3D97D]">{simResults.dimension}</span> · Mode:{' '}
                <span className="text-emerald-400">{simResults.search_mode || 'independent-local-dense-1024d'}</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {simResults.matches.map((m, idx) => (
                  <div key={m.chunk_id} className="bg-[#161923] border border-[#252A38] rounded-xl p-3.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">
                        #{idx + 1} · {m.brand} {m.model}
                      </div>
                      <p className="text-[11px] text-[#9CA3AF] mt-1 line-clamp-2">{m.snippet}</p>
                    </div>
                    <span className="font-mono text-xs font-bold text-[#F3D97D] shrink-0">
                      {m.score.toFixed(4)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Section 3: FastAPI Backend Learning Reference */}
        <section className="bg-[#12141B] border border-[#242836] rounded-2xl p-6 shadow-xl">
          <button
            type="button"
            onClick={() => setShowFastApiGuide((prev) => !prev)}
            className="w-full flex items-center justify-between text-left"
          >
            <div className="flex items-center gap-2.5">
              <Terminal className="w-4 h-4 text-[#D4AF37]" />
              <div>
                <h2 className="text-base font-bold text-white">
                  Python FastAPI Backend Architecture (Learning Guide)
                </h2>
                <p className="text-xs text-[#9CA3AF]">
                  Explore the standalone FastAPI + Pydantic v2 + Pinecone backend under <code className="text-[#F3D97D]">/backend/</code>
                </p>
              </div>
            </div>
            {showFastApiGuide ? (
              <ChevronUp className="w-4 h-4 text-[#9CA3AF]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#9CA3AF]" />
            )}
          </button>

          {showFastApiGuide && (
            <div className="mt-5 pt-5 border-t border-[#202430] grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
              <div className="space-y-2.5 text-[#D1D5DB]">
                <div className="font-semibold text-white">Module Map</div>
                <ul className="space-y-1.5 font-mono text-[11px]">
                  <li>
                    <span className="text-[#F3D97D]">backend/app/main.py</span> — FastAPI routes, SSE streaming, CORS &amp; lifespan scheduler
                  </li>
                  <li>
                    <span className="text-[#F3D97D]">backend/app/rag.py</span> — Pinecone hybrid dense+sparse RRF &amp; TTL+LRU cache
                  </li>
                  <li>
                    <span className="text-[#F3D97D]">backend/app/agents.py</span> — 5 specialized rider &amp; launch intelligence agents
                  </li>
                  <li>
                    <span className="text-[#F3D97D]">backend/app/scheduler.py</span> — 24-hour daily launch &amp; watchdog task runner
                  </li>
                  <li>
                    <span className="text-[#F3D97D]">backend/app/security.py</span> — Firebase ID token verification &amp; SSRF URL validation
                  </li>
                </ul>
              </div>

              <div className="space-y-2.5">
                <div className="font-semibold text-white">Run FastAPI + Vite Locally</div>
                <pre className="bg-[#0A0B0E] border border-[#242836] rounded-xl p-3.5 font-mono text-[11px] text-[#F3D97D] overflow-x-auto leading-relaxed">
{`python3 -m venv .venv && source .venv/bin/activate
pip install -r backend/requirements.txt
PYTHONPATH=backend uvicorn app.main:app --reload --port 8000

# Swagger Docs: http://localhost:8000/docs
# Vite UI (port 3000 -> /api -> 8000): npm run dev`}
                </pre>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};

export default IntelligencePage;
