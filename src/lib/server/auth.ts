import { NextRequest } from 'next/server';
import { getAdmin } from '@/lib/firebase-admin';

/**
 * Verifies the Firebase ID token in the Authorization header and that the
 * caller is an admin (users doc with userType "admin", matched by uid or by
 * email the same way the admin panel checks it). Returns the uid or null.
 */
export async function requireAdmin(req: NextRequest): Promise<string | null> {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  try {
    const admin = getAdmin();
    const decoded = await admin.auth().verifyIdToken(token);
    const db = admin.firestore();
    const own = await db.collection('users').doc(decoded.uid).get();
    if (own.exists && own.get('userType') === 'admin') return decoded.uid;
    if (decoded.email) {
      const byEmail = await db.collection('users').where('email', '==', decoded.email).limit(5).get();
      if (byEmail.docs.some((d) => d.get('userType') === 'admin')) return decoded.uid;
    }
  } catch (e) {
    console.error('Admin auth failed:', (e as any)?.message);
  }
  return null;
}
