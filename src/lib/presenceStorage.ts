import { collection, doc, limit, onSnapshot, orderBy, query, setDoc } from 'firebase/firestore';
import { db } from './firebase';

export interface ActiveUserSession {
  sessionId: string;
  operatorName: string;
  operatorUsername: string;
  userEmail: string;
  userPhotoUrl?: string;
  role: string;
  projectId: string;
  projectName: string;
  activeMenu: string;
  activeMenuLabel: string;
  assignedDesas: string[];
  authMode: 'GOOGLE' | 'GUEST_BYPASS';
  loginAt: number;
  lastSeenAt: number;
  isOnline: boolean;
}

const SESSION_ID_KEY = 'project_ventura_presence_session_id_v1';
const SESSION_LOGIN_AT_KEY = 'project_ventura_presence_login_at_v1';
const COLLECTION_NAME = 'active_sessions';

/** Session is considered live online if heartbeat arrived within the last 2 minutes */
export const ONLINE_THRESHOLD_MS = 2 * 60 * 1000;
/** Show recent sessions from the last 24 hours in Admin's presence monitor */
export const RECENT_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;

export function getOrCreateClientSessionId(): string {
  if (typeof window === 'undefined') return 'ssr-session';
  try {
    let id = window.sessionStorage.getItem(SESSION_ID_KEY);
    if (!id) {
      id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      window.sessionStorage.setItem(SESSION_ID_KEY, id);
    }
    return id;
  } catch {
    return `sess_${Date.now()}`;
  }
}

export function getSessionLoginTimestamp(): number {
  if (typeof window === 'undefined') return Date.now();
  try {
    const raw = window.sessionStorage.getItem(SESSION_LOGIN_AT_KEY);
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const now = Date.now();
    window.sessionStorage.setItem(SESSION_LOGIN_AT_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

export function resetSessionLoginTimestamp(): number {
  const now = Date.now();
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(SESSION_LOGIN_AT_KEY, String(now));
    } catch {}
  }
  return now;
}

export function formatActiveMenuLabel(menu: string): string {
  switch (menu) {
    case 'dashboard': return 'Beranda / Dashboard';
    case 'nominatif': return '1.1 Daftar Nominatif';
    case 'input': return '1.1 Input / Edit Data';
    case 'map': return '1.2 Peta Spasial';
    case 'map_span': return '1.3 Peta Bidang Tanah';
    case 'resume_project': return '1.4 Resume Proyek';
    case 'surat_instansi': return '1.5 Surat Instansi';
    case 'qc': return '3. QC Kelengkapan';
    case 'qc_sanding': return '3.1 Sanding GeoJSON';
    case 'qc_sanding_esdm': return '3.2 Sanding ESDM';
    case 'qc_tanaman': return '3.3 QC Repetisi Tanaman';
    case 'logs': return '4. Log Aktivitas';
    case 'project': return '5. Manajemen Proyek';
    default: return menu || 'Beranda';
  }
}

export function isSessionLiveOnline(session: ActiveUserSession, nowMs: number = Date.now()): boolean {
  if (session.isOnline === false) return false;
  const seen = Number(session.lastSeenAt || 0);
  if (!Number.isFinite(seen) || seen <= 0) return false;
  return nowMs - seen <= ONLINE_THRESHOLD_MS;
}

export async function upsertPresenceSession(
  payload: Omit<ActiveUserSession, 'sessionId' | 'loginAt'>
): Promise<void> {
  try {
    const sessionId = getOrCreateClientSessionId();
    const loginAt = getSessionLoginTimestamp();
    await setDoc(
      doc(db, COLLECTION_NAME, sessionId),
      {
        ...payload,
        sessionId,
        loginAt,
        lastSeenAt: payload.lastSeenAt || Date.now()
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[Presence] Heartbeat write warning:', err);
  }
}

export async function markPresenceOffline(explicitSessionId?: string): Promise<void> {
  try {
    const sessionId = explicitSessionId || getOrCreateClientSessionId();
    await setDoc(
      doc(db, COLLECTION_NAME, sessionId),
      {
        isOnline: false,
        lastSeenAt: Date.now()
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[Presence] Offline mark warning:', err);
  }
}

export function subscribeActiveSessions(
  onUpdate: (sessions: ActiveUserSession[]) => void,
  onError?: (err: any) => void
): () => void {
  const q = query(
    collection(db, COLLECTION_NAME),
    orderBy('lastSeenAt', 'desc'),
    limit(100)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: ActiveUserSession[] = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data() || {};
        list.push({
          sessionId: String(d.sessionId || docSnap.id),
          operatorName: String(d.operatorName || ''),
          operatorUsername: String(d.operatorUsername || ''),
          userEmail: String(d.userEmail || ''),
          userPhotoUrl: d.userPhotoUrl ? String(d.userPhotoUrl) : undefined,
          role: String(d.role || 'PILIH_PERAN'),
          projectId: String(d.projectId || ''),
          projectName: String(d.projectName || ''),
          activeMenu: String(d.activeMenu || 'dashboard'),
          activeMenuLabel: String(d.activeMenuLabel || formatActiveMenuLabel(String(d.activeMenu || ''))),
          assignedDesas: Array.isArray(d.assignedDesas) ? d.assignedDesas.map(String) : [],
          authMode: d.authMode === 'GUEST_BYPASS' ? 'GUEST_BYPASS' : 'GOOGLE',
          loginAt: Number(d.loginAt || d.lastSeenAt || Date.now()),
          lastSeenAt: Number(d.lastSeenAt || 0),
          isOnline: d.isOnline !== false
        });
      });
      onUpdate(list);
    },
    (err) => {
      console.warn('[Presence] Subscribe active_sessions error:', err);
      onError?.(err);
    }
  );
}
