import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import { useAuth } from '../context/AuthContext';
import {
  getMotorcycleDetail,
  getChunkDetails,
  type MotorcycleBrief,
} from '../services/api';
import { getMotorcycleImage, getMotorcycleFallbackImage } from '../utils/motorcycleImages';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  Bookmark,
  Scale,
  Trash2,
  ExternalLink,
  Compass,
  Gauge,
  Zap,
  Fuel,
  LogIn,
  Check,
} from 'lucide-react';

type StatusTag = 'Shortlisted' | 'Test Ride Booked' | 'Finalist';

interface GarageMeta {
  statusTag: StatusTag;
  notes: string;
}

export const SavedPage = () => {
  const navigate = useNavigate();
  const { user, signInWithGoogle } = useAuth();
  const [savedBikes, setSavedBikes] = useState<MotorcycleBrief[]>([]);
  const [garageMeta, setGarageMeta] = useState<Record<string, GarageMeta>>({});
  const [loading, setLoading] = useState(true);
  const [savedToast, setSavedToast] = useState<string>('');

  const loadSaved = async () => {
    setLoading(true);
    try {
      let localIds: string[] = JSON.parse(
        localStorage.getItem('savedMotorcycles') || '[]'
      );
      const nextMeta: Record<string, GarageMeta> = {};

      // Bidirectional sync with Firestore when authenticated
      if (user?.uid && user?.emailVerified) {
        try {
          const snap = await getDocs(collection(db, 'users', user.uid, 'garage'));
          const cloudIds: string[] = [];
          snap.docs.forEach((d) => {
            const data = d.data();
            const mId = String(data.motorcycleId || d.id);
            cloudIds.push(mId);
            nextMeta[mId] = {
              statusTag: (data.statusTag as StatusTag) || 'Shortlisted',
              notes: String(data.notes || ''),
            };
          });

          // Migrate local guest bookmarks into Firestore on sign-in
          const missingInCloud = localIds.filter(
            (id) => !cloudIds.includes(id.replace(/[^a-zA-Z0-9_-]/g, '_'))
          );
          for (const guestId of missingInCloud) {
            const detail =
              (await getMotorcycleDetail(guestId)) || (await getChunkDetails(guestId));
            const safeId = guestId.replace(/[^a-zA-Z0-9_-]/g, '_');
            await setDoc(doc(db, 'users', user.uid, 'garage', safeId), {
              motorcycleId: safeId,
              ownerId: user.uid,
              brand: detail?.brand || 'Motorcycle',
              model: detail?.model || guestId,
              bodyType: detail?.specs?.body_type || 'Motorcycle',
              exShowroomPriceInr: detail?.specs?.ex_showroom_price_inr || 0,
              statusTag: 'Shortlisted',
              notes: '',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            cloudIds.push(safeId);
            nextMeta[safeId] = { statusTag: 'Shortlisted', notes: '' };
          }

          localIds = Array.from(new Set(cloudIds));
          localStorage.setItem('savedMotorcycles', JSON.stringify(localIds));
          window.dispatchEvent(new Event('storage'));
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/garage`);
        }
      }

      setGarageMeta(nextMeta);

      if (localIds.length === 0) {
        setSavedBikes([]);
        setLoading(false);
        return;
      }

      const fetched: MotorcycleBrief[] = [];
      for (const id of localIds) {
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
              engine_cc: chunk.specs?.engine_cc,
              power_bhp: chunk.specs?.power_bhp,
              mileage_kmpl: chunk.specs?.mileage_kmpl,
              ex_showroom_price_inr: chunk.specs?.ex_showroom_price_inr,
            };
          }
        }
        if (b) fetched.push(b);
      }
      setSavedBikes(fetched);
    } catch {
      setSavedBikes([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, user?.emailVerified]);

  const removeSaved = async (id: string) => {
    const ids: string[] = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const next = ids.filter((item) => item !== id && item !== safeId);
    localStorage.setItem('savedMotorcycles', JSON.stringify(next));
    window.dispatchEvent(new Event('storage'));
    setSavedBikes((prev) => prev.filter((b) => b.motorcycle_id !== id));

    if (user?.uid && user?.emailVerified) {
      try {
        await deleteDoc(doc(db, 'users', user.uid, 'garage', safeId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `users/${user.uid}/garage/${safeId}`);
      }
    }
  };

  const updateBikeMeta = async (bike: MotorcycleBrief, patch: Partial<GarageMeta>) => {
    const safeId = bike.motorcycle_id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const current = garageMeta[safeId] || { statusTag: 'Shortlisted' as StatusTag, notes: '' };
    const updated = { ...current, ...patch };
    setGarageMeta((prev) => ({ ...prev, [safeId]: updated }));

    if (user?.uid && user?.emailVerified) {
      try {
        await setDoc(
          doc(db, 'users', user.uid, 'garage', safeId),
          {
            motorcycleId: safeId,
            ownerId: user.uid,
            brand: bike.brand || 'Motorcycle',
            model: bike.model || safeId,
            bodyType: bike.body_type || bike.specs?.body_type || 'Motorcycle',
            exShowroomPriceInr:
              bike.ex_showroom_price_inr || bike.specs?.ex_showroom_price_inr || 0,
            statusTag: updated.statusTag,
            notes: updated.notes.slice(0, 1000),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        setSavedToast(`${bike.model || 'Bike'} updated`);
        window.setTimeout(() => setSavedToast(''), 1800);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}/garage/${safeId}`);
      }
    }
  };

  const addToCompare = (id: string) => {
    const compare: string[] = JSON.parse(localStorage.getItem('compareList') || '[]');
    if (!compare.includes(id)) {
      compare.push(id);
      localStorage.setItem('compareList', JSON.stringify(compare));
      window.dispatchEvent(new Event('storage'));
    }
    navigate('/compare');
  };

  const clearAll = async () => {
    const currentIds: string[] = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
    localStorage.setItem('savedMotorcycles', JSON.stringify([]));
    window.dispatchEvent(new Event('storage'));
    setSavedBikes([]);

    if (user?.uid && user?.emailVerified) {
      for (const id of currentIds) {
        const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
        try {
          await deleteDoc(doc(db, 'users', user.uid, 'garage', safeId));
        } catch {
          // ignore
        }
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F3F4F6]">
      <NavBar />

      <main className="max-w-5xl mx-auto px-6 py-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 pb-6 border-b border-[#222634]">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#D4AF37] mb-1">
              <Bookmark className="w-4 h-4" />
              <span>Personal Shortlist</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              My Motorcycle Garage
            </h1>
            <p className="text-xs text-[#9CA3AF] mt-1">
              Saved contenders, test-ride status tags, and personal notes synced across sessions.
            </p>
          </div>

          <div className="flex items-center gap-3 self-start sm:self-auto">
            {savedToast && (
              <span className="text-xs text-emerald-400 inline-flex items-center gap-1 font-medium">
                <Check className="w-3.5 h-3.5" /> {savedToast}
              </span>
            )}
            {savedBikes.length > 0 && (
              <button
                type="button"
                onClick={clearAll}
                className="px-3 py-2 text-xs font-semibold text-[#9CA3AF] hover:text-white bg-[#161922] border border-[#242836] rounded-lg transition-colors"
              >
                Clear Garage
              </button>
            )}
          </div>
        </div>

        {!user && (
          <div className="mb-8 bg-[#12141B] border border-[#D4AF37]/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#D1D5DB]">
              <strong className="text-[#F3D97D]">Cloud Garage Sync:</strong> Sign in with Google to persist your shortlist, status tags, and test-ride notes across devices.
            </div>
            <button
              type="button"
              onClick={signInWithGoogle}
              className="gold-cta px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5 shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In with Google</span>
            </button>
          </div>
        )}

        {loading ? (
          <div className="py-20 flex justify-center">
            <div className="w-8 h-8 border-2 border-[#D4AF37]/20 border-t-[#D4AF37] rounded-full animate-spin" />
          </div>
        ) : savedBikes.length === 0 ? (
          <div className="bg-[#12141B] border border-[#242836] rounded-2xl p-12 text-center max-w-xl mx-auto my-12">
            <Bookmark className="w-10 h-10 text-[#6B7280] mx-auto mb-4" />
            <h2 className="text-lg font-bold text-white mb-2">Your Garage is Empty</h2>
            <p className="text-xs text-[#9CA3AF] mb-6 leading-relaxed">
              Bookmark motorcycles while exploring reviews, querying the AI Matchmaker, or browsing the catalog.
            </p>
            <div className="flex justify-center gap-3">
              <Link
                to="/finder"
                className="gold-cta px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl transition-all inline-flex items-center gap-2"
              >
                <Compass className="w-4 h-4" />
                <span>Launch AI Finder</span>
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {savedBikes.map((bike) => {
              const price = bike.ex_showroom_price_inr
                ? `₹${bike.ex_showroom_price_inr.toLocaleString('en-IN')}`
                : 'Price on request';
              const safeId = bike.motorcycle_id.replace(/[^a-zA-Z0-9_-]/g, '_');
              const meta = garageMeta[safeId] || {
                statusTag: 'Shortlisted' as StatusTag,
                notes: '',
              };

              return (
                <div
                  key={bike.motorcycle_id}
                  className="bg-[#12141B] border border-[#242836] rounded-xl p-5 hover:border-[#D4AF37]/45 transition-colors flex flex-col justify-between shadow-lg"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div>
                        <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                          {bike.brand}
                        </div>
                        <h3 className="text-lg font-bold text-white">
                          {bike.model} {bike.variant ? `(${bike.variant})` : ''}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSaved(bike.motorcycle_id)}
                        className="text-[#6B7280] hover:text-red-400 p-1 transition-colors"
                        title="Remove from Garage"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="relative aspect-[16/9] bg-[#0A0B0E] rounded-lg overflow-hidden border border-[#222634] my-2 flex items-center justify-center p-2">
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

                    <div className="grid grid-cols-3 gap-2 py-3 my-3 border-y border-[#202430] text-xs">
                      <div>
                        <div className="text-[#6B7280] flex items-center gap-1">
                          <Gauge className="w-3 h-3 text-[#D4AF37]" />
                          <span>Engine</span>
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

                    {user && (
                      <div className="space-y-2.5 mb-3 pt-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-[#9CA3AF]">Status:</span>
                          <select
                            value={meta.statusTag}
                            onChange={(e) =>
                              updateBikeMeta(bike, { statusTag: e.target.value as StatusTag })
                            }
                            className="bg-[#181B24] border border-[#2B3040] rounded-md px-2.5 py-1 text-xs text-[#F3D97D] focus:outline-none focus:border-[#D4AF37]"
                          >
                            <option value="Shortlisted">Shortlisted</option>
                            <option value="Test Ride Booked">Test Ride Booked</option>
                            <option value="Finalist">Finalist</option>
                          </select>
                        </div>

                        <textarea
                          rows={2}
                          value={meta.notes}
                          onChange={(e) =>
                            setGarageMeta((prev) => ({
                              ...prev,
                              [safeId]: { ...meta, notes: e.target.value },
                            }))
                          }
                          onBlur={(e) => updateBikeMeta(bike, { notes: e.target.value })}
                          placeholder="Personal notes (dealer quote, test ride feel...)"
                          className="w-full bg-[#161923] border border-[#252A38] rounded-lg px-3 py-2 text-xs text-white placeholder-[#6B7280] focus:outline-none focus:border-[#D4AF37] resize-none"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <div>
                      <div className="text-[10px] text-[#6B7280]">Ex-Showroom</div>
                      <div className="text-sm font-bold text-[#F3D97D] font-mono tabular-nums">
                        {price}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => addToCompare(bike.motorcycle_id)}
                        className="px-3 py-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white bg-[#181B24] rounded-lg transition-colors flex items-center gap-1"
                      >
                        <Scale className="w-3.5 h-3.5" />
                        <span>Compare</span>
                      </button>

                      <Link
                        to={`/details/${bike.motorcycle_id}`}
                        className="gold-cta px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1"
                      >
                        <span>Details</span>
                        <ExternalLink className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};

export default SavedPage;