import { useEffect, useState } from 'react';
import { NavBar } from '../components/NavBar';
import { GoldWaveCanvas } from '../components/GoldWaveCanvas';
import { useAuth } from '../context/AuthContext';
import {
  applyLaunchDiscovery,
  computeVectorSimilarity,
  getAgentLaunches,
  getEmbeddingsStatus,
  rejectLaunchDiscovery,
  runRagBenchmarks,
  triggerAgentDiscovery,
  type BenchmarkRunResponse,
  type EmbeddingSimilarityResponse,
  type EmbeddingsStatusResponse,
  type LaunchDiscoveryItem,
} from '../services/api';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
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
  const [launchFeedback, setLaunchFeedback] = useState<string>('');

  const [benchmarkResult, setBenchmarkResult] = useState<BenchmarkRunResponse | null>(null);
  const [runningBenchmark, setRunningBenchmark] = useState(false);
  const [savedSnapshots, setSavedSnapshots] = useState<StoredBenchmarkSnapshot[]>([]);
  const [showFastApiGuide, setShowFastApiGuide] = useState(true);
  const [vecStatus, setVecStatus] = useState<EmbeddingsStatusResponse | null>(null);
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
  }, []);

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
    const safeId = item.discovery_id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const ref = doc(db, 'launchDiscoveries', safeId);
    try {
      await setDoc(ref, {
        discoveryId: safeId,
        brand: item.brand,
        model: item.model,
        variant: item.variant || 'Standard',
        bodyType: item.body_type || 'Motorcycle',
        exShowroomPriceInr: Number(item.ex_showroom_price_inr || 0),
        engineCc: Number(item.engine_cc || 0),
        powerBhp: Number(item.power_bhp || 0),
        oemUrl: item.oem_url,
        diffSummary: item.diff_summary,
        verificationStatus: item.verification_status,
        agentSource: item.agent_source,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `launchDiscoveries/${safeId}`);
    }
  };

  const handleScanNow = async () => {
    if (!isAdmin) return;
    setScanningLaunches(true);
    setLaunchFeedback('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Please sign in again to obtain a fresh token.');
      const res = await triggerAgentDiscovery(token, false);
      const discovered: LaunchDiscoveryItem[] = res.items || res.discovered || [];
      for (const item of discovered) {
        await syncLaunchToFirestore(item);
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
    if (!isAdmin) return;
    try {
      const token = await getIdToken();
      if (!token) return;
      await applyLaunchDiscovery(item.discovery_id, token);
      await syncLaunchToFirestore({ ...item, verification_status: 'applied' });
      setLaunches((prev) =>
        prev.map((l) =>
          l.discovery_id === item.discovery_id
            ? { ...l, verification_status: 'applied' }
            : l
        )
      );
      setLaunchFeedback(`Applied ${item.brand} ${item.model} to live catalog & vector store.`);
    } catch (err: any) {
      setLaunchFeedback(err?.message || 'Failed to apply discovery.');
    }
  };

  const handleReject = async (item: LaunchDiscoveryItem) => {
    if (!isAdmin) return;
    try {
      const token = await getIdToken();
      if (!token) return;
      await rejectLaunchDiscovery(item.discovery_id, token);
      await syncLaunchToFirestore({ ...item, verification_status: 'rejected' });
      setLaunches((prev) =>
        prev.map((l) =>
          l.discovery_id === item.discovery_id
            ? { ...l, verification_status: 'rejected' }
            : l
        )
      );
    } catch (err: any) {
      setLaunchFeedback(err?.message || 'Failed to dismiss discovery.');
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

                    {isAdmin && item.verification_status === 'pending' && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleReject(item)}
                          className="px-2.5 py-1 text-xs rounded-md bg-[#181B24] hover:bg-[#232735] text-[#9CA3AF] hover:text-white flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Dismiss</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApprove(item)}
                          className="gold-cta px-3 py-1 text-xs font-bold rounded-md flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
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
            <button
              type="button"
              onClick={loadVectorStatus}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#161922] hover:bg-[#1E222E] border border-[#2A2F3E] text-[#F3D97D] transition-colors shrink-0"
            >
              Refresh Index Stats
            </button>
          </div>

          {vecStatus && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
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
                <div className="text-[11px] text-[#9CA3AF]">Dense Vector Dim</div>
                <div className="text-2xl font-extrabold text-white font-mono tabular-nums mt-0.5">
                  {vecStatus.independent_vector_engine.dimension}d
                </div>
              </div>
              <div className="bg-[#161923] border border-[#252A38] rounded-xl p-4">
                <div className="text-[11px] text-[#9CA3AF]">Independent Corpus</div>
                <div className="text-2xl font-extrabold text-emerald-400 font-mono tabular-nums mt-0.5">
                  {vecStatus.independent_vector_engine.indexed_chunks.toLocaleString('en-IN')}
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
                Dim: <span className="text-[#F3D97D]">{simResults.dimension}</span> · Agent-Independent: <span className="text-emerald-400">true</span>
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
                <div className="font-semibold text-white">Run FastAPI Locally &amp; Connect</div>
                <pre className="bg-[#0A0B0E] border border-[#242836] rounded-xl p-3.5 font-mono text-[11px] text-[#F3D97D] overflow-x-auto leading-relaxed">
{`cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# Swagger Docs: http://localhost:8000/docs
# Connect Gateway: FASTAPI_BACKEND_URL=http://localhost:8000`}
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
