import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

export interface AuthenticatedRequest extends Request {
  user?: DecodedIdToken;
}

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'vaibhavspofficial@gmail.com').toLowerCase();

function getAdminAuth() {
  const projectId = firebaseConfig?.projectId;
  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error('Firebase project configuration missing.');
  }
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

export async function verifyBearerToken(authHeader?: string): Promise<DecodedIdToken | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  const auth = getAdminAuth();
  return auth.verifyIdToken(token);
}

export async function requireVerifiedUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const decoded = await verifyBearerToken(req.headers.authorization);
    if (!decoded) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!decoded.email_verified) {
      return res.status(403).json({ error: 'Verified email required' });
    }
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
}

export async function requireAdminUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const decoded = await verifyBearerToken(req.headers.authorization);
    if (!decoded) {
      return res.status(401).json({ error: 'Admin authentication required' });
    }
    if (!decoded.email_verified || (decoded.email || '').toLowerCase() !== ADMIN_EMAIL) {
      return res.status(403).json({ error: 'Admin privileges required for catalog updates' });
    }
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
}
