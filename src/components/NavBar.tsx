import { useEffect, useState } from 'react';
import { NavLink, Link } from 'react-router-dom';
import { AlertTriangle, Compass, LogIn, LogOut, Menu, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const NavBar = () => {
  const { user, authError, clearAuthError, signInWithGoogle, logout } = useAuth();
  const [savedCount, setSavedCount] = useState<number>(0);
  const [compareCount, setCompareCount] = useState<number>(0);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const updateCounts = () => {
      try {
        const saved = JSON.parse(localStorage.getItem('savedMotorcycles') || '[]');
        setSavedCount(Array.isArray(saved) ? saved.length : 0);
        const compare = JSON.parse(localStorage.getItem('compareList') || '[]');
        setCompareCount(Array.isArray(compare) ? compare.length : 0);
      } catch {
        setSavedCount(0);
        setCompareCount(0);
      }
    };

    updateCounts();
    window.addEventListener('storage', updateCounts);
    return () => window.removeEventListener('storage', updateCounts);
  }, []);

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `text-sm font-medium transition-colors whitespace-nowrap shrink-0 pb-1 border-b-2 ${
      isActive
        ? 'text-[#F3D97D] border-[#D4AF37]'
        : 'text-[#9CA3AF] border-transparent hover:text-white'
    }`;

  return (
    <header className="sticky top-0 z-50 bg-[#0A0B0E]/90 backdrop-blur-md border-b border-[#222634]">
      <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand Logo */}
        <Link
          to="/"
          aria-label="motoRAG Home"
          className="whitespace-nowrap shrink-0 flex items-center hover:opacity-90 transition-opacity"
        >
          <img
            src="/assets/aistudio/motorag_badge_transparent.png"
            alt="motoRAG"
            className="h-7 sm:h-8 w-auto object-contain select-none drop-shadow-[0_2px_8px_rgba(212,175,55,0.22)]"
          />
        </Link>

        {/* Zone 2: 5 concise single-line text links */}
        <nav className="hidden lg:flex items-center gap-7">
          <NavLink to="/" className={navLinkClass} end>
            Overview
          </NavLink>
          <NavLink to="/finder" className={navLinkClass}>
            AI Finder
          </NavLink>
          <NavLink to="/compare" className={navLinkClass}>
            Compare{' '}
            {compareCount > 0 && (
              <span className="text-xs text-[#D4AF37] tabular-nums font-mono">
                ({compareCount})
              </span>
            )}
          </NavLink>
          <NavLink to="/saved" className={navLinkClass}>
            My Garage{' '}
            {savedCount > 0 && (
              <span className="text-xs text-[#D4AF37] tabular-nums font-mono">
                ({savedCount})
              </span>
            )}
          </NavLink>
          <NavLink to="/intelligence" className={navLinkClass}>
            Intelligence
          </NavLink>
        </nav>

        {/* Zone 3: Auth & Primary Action */}
        <div className="flex items-center gap-2.5 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={logout}
              title={`Signed in as ${user.email || 'Rider'} — Click to sign out`}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F3D97D] bg-[#141720] hover:bg-[#1B1F2B] border border-[#D4AF37]/30 rounded-lg transition-colors whitespace-nowrap"
            >
              <span className="max-w-[110px] truncate">
                {user.displayName?.split(' ')[0] || 'Rider'}
              </span>
              <LogOut className="w-3.5 h-3.5 text-[#9CA3AF]" />
            </button>
          ) : (
            <button
              type="button"
              onClick={signInWithGoogle}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:text-white bg-[#141720] hover:bg-[#1B1F2B] border border-[#282D3B] rounded-lg transition-colors whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>Sign In</span>
            </button>
          )}

          <Link
            to="/finder"
            className="gold-cta px-4 py-2 text-xs font-bold uppercase tracking-wider rounded-lg transition-all whitespace-nowrap shrink-0 flex items-center gap-1.5 shadow-[0_0_18px_rgba(212,175,55,0.18)]"
          >
            <Compass className="w-3.5 h-3.5" />
            <span>Launch Finder</span>
          </Link>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="lg:hidden p-2 text-[#9CA3AF] hover:text-white rounded-lg border border-[#242836] bg-[#12141B]"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Nav Drawer */}
      {mobileOpen && (
        <div className="lg:hidden border-t border-[#222634] bg-[#0A0B0E] px-6 py-4 space-y-3">
          <div className="flex flex-col gap-3">
            <NavLink to="/" className={navLinkClass} end onClick={() => setMobileOpen(false)}>
              Overview
            </NavLink>
            <NavLink to="/finder" className={navLinkClass} onClick={() => setMobileOpen(false)}>
              AI Finder
            </NavLink>
            <NavLink to="/compare" className={navLinkClass} onClick={() => setMobileOpen(false)}>
              Compare ({compareCount})
            </NavLink>
            <NavLink to="/saved" className={navLinkClass} onClick={() => setMobileOpen(false)}>
              My Garage ({savedCount})
            </NavLink>
            <NavLink to="/intelligence" className={navLinkClass} onClick={() => setMobileOpen(false)}>
              Intelligence &amp; Launches
            </NavLink>
          </div>
          <div className="pt-3 border-t border-[#202430]">
            {user ? (
              <button
                type="button"
                onClick={() => {
                  logout();
                  setMobileOpen(false);
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[#F3D97D] bg-[#141720] border border-[#D4AF37]/30 rounded-lg"
              >
                <span>{user.displayName || user.email}</span>
                <span className="inline-flex items-center gap-1 text-[#9CA3AF]">
                  <LogOut className="w-3.5 h-3.5" /> Sign Out
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  signInWithGoogle();
                  setMobileOpen(false);
                }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-[#141720] border border-[#282D3B] rounded-lg"
              >
                <LogIn className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Sign In with Google</span>
              </button>
            )}
          </div>
        </div>
      )}
      {authError && (
        <div
          role="alert"
          className="border-t border-amber-500/30 bg-amber-950/70 px-6 py-2.5 text-xs text-amber-100"
        >
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{authError}</span>
            </div>
            <button
              type="button"
              onClick={clearAuthError}
              className="text-amber-300 hover:text-white p-1 shrink-0"
              aria-label="Dismiss authentication message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
