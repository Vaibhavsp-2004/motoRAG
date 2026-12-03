import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, db, googleAuthProvider } from '../lib/firebase';

const ADMIN_EMAIL = 'vaibhavspofficial@gmail.com';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  authError: string | null;
  clearAuthError: () => void;
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function formatAuthError(err: any): string {
  const code = String(err?.code || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
  if (code === 'auth/unauthorized-domain') {
    return `OAuth domain blocked (${host}). Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains (Project: ${firebaseConfig.projectId}).`;
  }
  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In is not enabled in Firebase Authentication providers for this project.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google Auth. Check your connection or ad-blocker and try again.';
  }
  return err?.message || 'Google Sign-In failed. Please try again.';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    void getRedirectResult(auth).catch((err: any) => {
      if (err?.code && err.code !== 'auth/popup-closed-by-user') {
        console.error('Firebase redirect sign-in error:', err);
        setAuthError(formatAuthError(err));
      }
    });

    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setLoading(false);
      if (currentUser) {
        setAuthError(null);
      }

      if (currentUser && currentUser.emailVerified) {
        const userRef = doc(db, 'users', currentUser.uid);
        try {
          const snap = await getDoc(userRef);
          if (!snap.exists()) {
            await setDoc(userRef, {
              uid: currentUser.uid,
              email: currentUser.email || 'rider@example.com',
              displayName: currentUser.displayName || 'Rider',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(
              userRef,
              {
                email: currentUser.email || snap.data().email,
                displayName: currentUser.displayName || snap.data().displayName,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            );
          }
        } catch (err) {
          console.warn('User profile sync skipped:', err);
        }
      }
    });
    return () => unsub();
  }, []);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      if (code === 'auth/popup-blocked') {
        try {
          await signInWithRedirect(auth, googleAuthProvider);
          return;
        } catch (redirectErr: any) {
          console.error('Firebase Google Sign-In redirect fallback error:', redirectErr);
          setAuthError(formatAuthError(redirectErr));
          return;
        }
      }
      console.error('Firebase Google Sign-In error:', err);
      setAuthError(formatAuthError(err));
    }
  };

  const logout = async () => {
    setAuthError(null);
    await signOut(auth);
  };

  const getIdToken = async (forceRefresh = false): Promise<string | null> => {
    if (!auth.currentUser) return null;
    return auth.currentUser.getIdToken(forceRefresh);
  };

  const clearAuthError = () => setAuthError(null);

  const isAdmin = Boolean(
    user?.emailVerified && user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        authError,
        clearAuthError,
        getIdToken,
        signInWithGoogle,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
