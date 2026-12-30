import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { Routes, Route, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { 
  googleSignIn, logout, auth, setAccessToken, db
} from './lib/firebase';
import { doc, getDoc, setDoc, collection, addDoc, getDocs, deleteDoc, onSnapshot } from 'firebase/firestore';
import { 
  findOrCreateSpreadsheet, fetchSpreadsheetRecords, saveRecordToSpreadsheet, setupProjectDriveStructure, findOrCreateFolder, fetchWithTimeout, registerTokenRefreshHandler, deleteSpreadsheetRow, overwriteSpreadsheetRecords,
  createDedicatedResumeSpreadsheet,
  createDedicatedAgencyLetterSpreadsheet,
  fetchDriveGeoJSONFiles,
  listDriveGeoJSONMetadata,
  extractDriveFolderId
} from './lib/googleApi';
import { executeDeleteParcel, isSameRecord } from './lib/parcelManagement';
import {
  saveGeoJSONLayerToFirestore,
  loadGeoJSONLayerDoc,
  deleteGeoJSONLayerFromFirestore,
  saveLayerToLocalStorage,
  removeLayerFromLocalStorage,
  getDriveLayerDocId,
  loadDeployedDefaultGeoJSONs,
  loadGeoJSONLayersFromSnapshotDocs
} from './lib/geojsonStorage';
import {
  extractGoogleDriveFileId,
  getLocalAerialCogConfig,
  getLocalCustomDriveApiKey,
  loadAerialCogConfigFromCloud,
  saveAerialCogConfigToCloud
} from './lib/aerialCogStorage';
import {
  DEFAULT_SUPABASE_URL,
  DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  subscribeAllSupabaseGeoConfigs,
  saveSupabaseGeoConfigToCloud,
  resolveEffectiveSupabaseGeoConfig,
  listSupabasePostgisLayers,
  fetchSupabasePostgisGeoJSONLayer,
  loadCachedSupabaseLayer,
  type SupabaseProjectGeoConfig,
  type SupabasePostgisTableInfo
} from './lib/supabaseGeoStorage';
import { 
  type LandRecord, 
  compareLandRecords, 
  type OperatorConfig, 
  type DataIntegrityLog, 
  type ActivityLog, 
  type ProjectConfig,
  type InventoryFormPdfConfig,
  type ResumeStageConfig,
  DEFAULT_RESUME_STAGES,
  getSheetHeaders,
  getAgencyLetterSheetHeaders
} from './types';
import { saveActivityLog, saveIntegrityLog } from './lib/activityStorage';
import {
  upsertPresenceSession,
  markPresenceOffline,
  subscribeActiveSessions,
  isSessionLiveOnline,
  formatActiveMenuLabel,
  resetSessionLoginTimestamp,
  RECENT_SESSION_WINDOW_MS,
  type ActiveUserSession
} from './lib/presenceStorage';
import CacheDiffModal from './components/CacheDiffModal';
import ProjectPdfConfigModal from './components/ProjectPdfConfigModal';
import BackgroundPdfToast from './components/BackgroundPdfToast';
import { getCoordinateProjectionOption } from './lib/geoUtils';
import ModuleLoadingFallback from './components/ModuleLoadingFallback';
import { TutorialGuideModal } from './components/TutorialGuideModal';
import { CsvPublishGuideModal } from './components/CsvPublishGuideModal';
import { 
  downloadSheetHeaderTemplate, 
  downloadResumeHeaderTemplate, 
  downloadAgencyLetterHeaderTemplate, 
  copySheetHeadersToClipboard, 
  copyResumeHeadersToClipboard, 
  copyAgencyLetterHeadersToClipboard 
} from './lib/sheetTemplateHelper';

// Code-splitting with React.lazy for high performance and reduced initial memory footprint
const Dashboard = lazy(() => import('./components/Dashboard'));
const FormInput = lazy(() => import('./components/FormInput'));
const QCPanel = lazy(() => import('./components/QCPanel'));
const ActivityLogsPanel = lazy(() => import('./components/ActivityLogsPanel'));
const InteractiveMap = lazy(() => import('./components/InteractiveMap'));
const PetaBidangTanah = lazy(() => import('./components/PetaBidangTanah'));
const SandingDataPanel = lazy(() => import('./components/SandingDataPanel'));
const SandingEsdmPanel = lazy(() => import('./components/SandingEsdmPanel'));
const QCPlantRepetitionPanel = lazy(() => import('./components/QCPlantRepetitionPanel'));
const DaftarNominatifPanel = lazy(() => import('./components/DaftarNominatifPanel'));
const ResumeProjectPanel = lazy(() => import('./components/ResumeProjectPanel'));
const SuratInstansiPanel = lazy(() => import('./components/SuratInstansiPanel'));
const AerialCogManagerPanel = lazy(() => import('./components/AerialCogManagerPanel'));
const PostgisMapEditorPanel = lazy(() => import('./components/PostgisMapEditorPanel'));
import { 
  Map as MapIcon, Database, UploadCloud, ShieldAlert, LogOut, 
  RefreshCw, FileSpreadsheet, KeyRound, CheckSquare, Search,
  Plus, User, UserCheck, Settings, Folder, Key, Eye, EyeOff, Lock, Unlock, Info, ShieldCheck, HelpCircle, Briefcase, Filter,
  Pin, Menu, Clock, LayoutGrid, Sun, Moon, Copy, Users, ExternalLink, Layers, Trash2, X, Globe, GitCompare,
  CheckCircle2, AlertCircle, FileText, Landmark, Mail, Sparkles, BookOpen, Save, Download, Table, Edit3, Sprout, Bell, Scissors, Link2, Check
} from 'lucide-react';

const DEFAULT_PROJECTS: ProjectConfig[] = [
  { id: 'proj-1', name: 'KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN', folderId: null, spreadsheetId: null, uploadsFolderId: null, geojsonFolderId: null, resumeUploadsFolderId: null, agencyLetterUploadsFolderId: null, publicCsvUrl: null, resumeStages: DEFAULT_RESUME_STAGES },
  { id: 'proj-2', name: 'KOMPENSASI ROW 150 kV BANGIL - BULUKANDANG', folderId: null, spreadsheetId: null, uploadsFolderId: null, geojsonFolderId: null, resumeUploadsFolderId: null, agencyLetterUploadsFolderId: null, publicCsvUrl: null, resumeStages: DEFAULT_RESUME_STAGES },
  { id: 'proj-3', name: 'KOMPENSASI ROW 150 kV LAWANG - BULUKANDANG', folderId: null, spreadsheetId: null, uploadsFolderId: null, geojsonFolderId: null, resumeUploadsFolderId: null, agencyLetterUploadsFolderId: null, publicCsvUrl: null, resumeStages: DEFAULT_RESUME_STAGES },
  { id: 'proj-4', name: 'KOMPENSASI ROW 150 kV GRATI - BANGIL', folderId: null, spreadsheetId: null, uploadsFolderId: null, geojsonFolderId: null, resumeUploadsFolderId: null, agencyLetterUploadsFolderId: null, publicCsvUrl: null, resumeStages: DEFAULT_RESUME_STAGES },
];

// RFC-compliant CSV Parser
function parseCSV(text: string): string[][] {
  const result: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];
    
    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        cell += '"';
        i++; // skip next quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      row.push(cell);
      cell = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && nextChar === '\n') {
        i++; // skip \n
      }
      row.push(cell);
      if (row.length > 1 || row[0] !== '') {
        result.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (row.length > 0 || cell !== '') {
    row.push(cell);
    result.push(row);
  }
  return result;
}

// Helper to transform Google Sheets URL to direct CSV export URL
function formatGoogleCsvUrl(url: string): string {
  if (!url) return url;
  let clean = url.trim();
  if (clean.includes('/pubhtml')) {
    return clean.replace('/pubhtml', '/pub?output=csv');
  }
  if (clean.includes('docs.google.com/spreadsheets/d/')) {
    const match = clean.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      const spreadsheetId = match[1];
      const gidMatch = clean.match(/[?&#]gid=([0-9]+)/);
      const gidParam = gidMatch ? `&gid=${gidMatch[1]}` : '';
      if (!clean.includes('/pub?')) {
        return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv${gidParam}`;
      }
    }
  }
  return clean;
}

// Resilient CSV fetch with timeout and multi-proxy CORS fallback
async function fetchPublicCsvContent(url: string): Promise<string> {
  const formattedUrl = formatGoogleCsvUrl(url);
  
  // 1. Direct fetch
  try {
    const res = await fetchWithTimeout(formattedUrl, { mode: 'cors' }, 12000);
    if (res.ok) {
      const text = await res.text();
      if (text && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
        return text;
      }
    }
  } catch (directErr) {
    // Ignore direct fetch error
  }

  // 2. AllOrigins proxy fallback
  try {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(formattedUrl)}`;
    const res = await fetchWithTimeout(proxyUrl, {}, 12000);
    if (res.ok) {
      const text = await res.text();
      if (text && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
        return text;
      }
    }
  } catch (proxyErr) {
    // Ignore proxy error
  }

  // 3. CodeTabs proxy fallback
  try {
    const proxyUrl2 = `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(formattedUrl)}`;
    const res = await fetchWithTimeout(proxyUrl2, {}, 12000);
    if (res.ok) {
      const text = await res.text();
      if (text && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
        return text;
      }
    }
  } catch (proxyErr2) {
    // Ignore proxy error 2
  }

  throw new Error("Tautan CSV publik tidak dapat diakses atau spreadsheet belum dipublikasikan ke web. Pastikan Anda telah memilih menu File ➔ Bagikan ➔ Publikasikan ke Web (format .CSV).");
}

import { rowToRecord, compactPlantsArray, compactBuildingsArray } from './types';

const GUEST_SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ALLOWED_GUEST_MENUS = new Set([
  'dashboard', 'nominatif', 'map', 'map_span', 'resume_project', 'surat_instansi'
]);

function extractGuestSlugFromLocation(pathname: string, search: string): string | null {
  const pathMatch = String(pathname || '').match(/^\/t\/([a-zA-Z0-9_-]{3,40})\/?$/i);
  if (pathMatch && pathMatch[1]) {
    return pathMatch[1].trim();
  }
  try {
    const params = new URLSearchParams(search || '');
    const qSlug = params.get('t');
    if (qSlug && /^[a-zA-Z0-9_-]{3,40}$/.test(qSlug.trim())) {
      return qSlug.trim();
    }
  } catch {
    // ignore URLSearchParams error
  }
  return null;
}

function generateUniqueGuestSlug(existingProjects: ProjectConfig[], excludeProjectId?: string): string {
  const used = new Set(
    existingProjects
      .filter(p => p.id !== excludeProjectId && p.guestSlug)
      .map(p => String(p.guestSlug).trim().toLowerCase())
  );
  for (let attempt = 0; attempt < 64; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += GUEST_SLUG_ALPHABET[Math.floor(Math.random() * GUEST_SLUG_ALPHABET.length)];
    }
    if (!used.has(code)) return code;
  }
  return Math.random().toString(36).slice(2, 7);
}

async function copyStringToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();

  // Helper to map pathname to activeMenu
  const getMenuFromPath = (pathname: string): 'dashboard' | 'nominatif' | 'input' | 'qc' | 'qc_sanding' | 'qc_sanding_esdm' | 'qc_tanaman' | 'map' | 'map_span' | 'map_editor' | 'resume_project' | 'surat_instansi' | 'logs' | 'project' => {
    const cleanPath = pathname.replace(/^\/+/, '').split('/')[0] || '';
    switch (cleanPath) {
      case 'nominatif': return 'nominatif';
      case 'input': return 'input';
      case 'qc': return 'qc';
      case 'sanding': return 'qc_sanding';
      case 'sanding-esdm': return 'qc_sanding_esdm';
      case 'qc-tanaman': return 'qc_tanaman';
      case 'map': return 'map';
      case 'peta-bidang': return 'map_span';
      case 'editor-peta': return 'map_editor';
      case 'resume-project':
      case 'resume': return 'resume_project';
      case 'surat-instansi':
      case 'surat': return 'surat_instansi';
      case 'logs': return 'logs';
      case 'project': return 'project';
      case 'dashboard':
      default: return 'dashboard';
    }
  };

  // Helper to map activeMenu to route URL path
  const getPathFromMenu = (menu: string): string => {
    switch (menu) {
      case 'nominatif': return '/nominatif';
      case 'input': return '/input';
      case 'qc': return '/qc';
      case 'qc_sanding': return '/sanding';
      case 'qc_sanding_esdm': return '/sanding-esdm';
      case 'qc_tanaman': return '/qc-tanaman';
      case 'map': return '/map';
      case 'map_span': return '/peta-bidang';
      case 'map_editor': return '/editor-peta';
      case 'resume_project': return '/resume-project';
      case 'surat_instansi': return '/surat-instansi';
      case 'logs': return '/logs';
      case 'project': return '/project';
      case 'dashboard':
      default: return '/dashboard';
    }
  };

  // Theme state
  const [isLightMode, setIsLightMode] = useState<boolean>(() => {
    return localStorage.getItem('theme') === 'light';
  });

  useEffect(() => {
    if (isLightMode) {
      document.documentElement.classList.add('light');
      localStorage.setItem('theme', 'light');
    } else {
      document.documentElement.classList.remove('light');
      localStorage.setItem('theme', 'dark');
    }
  }, [isLightMode]);

  // Auth state
  const [user, setUser] = useState<any | null>(() => {
    const isBypass = localStorage.getItem('project_ventura_guest_bypass') === 'true';
    if (isBypass) {
      return {
        uid: 'guest-bypass-user',
        displayName: 'Tamu Kontraktor',
        email: 'tamu@projectventura.com',
        photoURL: '',
        emailVerified: true,
      };
    }
    return null;
  });
  const [token, setToken] = useState<string | null>(() => {
    const isBypass = localStorage.getItem('project_ventura_guest_bypass') === 'true';
    if (isBypass) return 'GUEST_BYPASS';
    return typeof window !== 'undefined' ? sessionStorage.getItem('project_ventura_oauth_token') : null;
  });
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<React.ReactNode | null>(null);

  // Re-authenticate / Refresh Google OAuth session on-demand
  const handleRefreshGoogleAuth = useCallback(async (): Promise<string | null> => {
    setIsLoggingIn(true);
    try {
      localStorage.removeItem('project_ventura_guest_bypass');
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setToken(result.accessToken);
        setAccessToken(result.accessToken);
        return result.accessToken;
      }
      return null;
    } catch (err: any) {
      const isPopupBlocked = err?.code === 'auth/popup-blocked' || String(err?.message || '').includes('popup-blocked');
      const isPopupCancelled = err?.code === 'auth/cancelled-popup-request' || err?.code === 'auth/popup-closed-by-user';
      if (isPopupBlocked) {
        console.warn("Popup Google diblokir oleh peramban/iframe saat memperbarui izin.");
      } else if (isPopupCancelled) {
        console.warn("Penyegaran izin Google dibatalkan oleh pengguna.");
      } else {
        console.error("Gagal memperbarui izin Google:", err);
      }
      throw err;
    } finally {
      setIsLoggingIn(false);
    }
  }, []);

  // Register Google API 401 interceptor handler so all API requests auto-refresh and retry seamlessly
  useEffect(() => {
    registerTokenRefreshHandler(handleRefreshGoogleAuth);
    return () => {
      registerTokenRefreshHandler(null);
    };
  }, [handleRefreshGoogleAuth]);

  // Guest Bypass Login Action
  const handleGuestBypassLogin = () => {
    localStorage.setItem('project_ventura_guest_bypass', 'true');
    setUser({
      uid: 'guest-bypass-user',
      displayName: 'Tamu Kontraktor',
      email: 'tamu@projectventura.com',
      photoURL: '',
      emailVerified: true,
    } as any);
    setToken('GUEST_BYPASS');
    setLoginRole('GUEST');
    loadProjectsFromCloud();
  };

  // Direct Operator / Admin PIN Bypass Login (for Iframe Preview where Google OAuth Popup is blocked by browser storage partitioning)
  const handleDirectOperatorBypassLogin = () => {
    localStorage.setItem('project_ventura_guest_bypass', 'true');
    setUser({
      uid: 'operator-iframe-user',
      displayName: 'Operator / Admin',
      email: 'operator@projectventura.com',
      photoURL: '',
      emailVerified: true,
    } as any);
    setToken('IFRAME_OPERATOR_BYPASS');
    setLoginRole('ADMIN');
    loadProjectsFromCloud();
    loadOperatorsFromCloud();
  };

  // Role based access control (RBAC) states
  const [role, setRole] = useState<'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY' | 'GUEST' | null>(() => {
    return (localStorage.getItem('project_ventura_role') as any) || null;
  });
  const [isFieldNotifOpen, setIsFieldNotifOpen] = useState(false);
  const [isQcNotifOpen, setIsQcNotifOpen] = useState(false);
  const [isOnlineUsersPopoverOpen, setIsOnlineUsersPopoverOpen] = useState(false);
  const [activeSessions, setActiveSessions] = useState<ActiveUserSession[]>([]);
  const [presenceError, setPresenceError] = useState<string | null>(null);
  const [logsPreferredTab, setLogsPreferredTab] = useState<'activity' | 'integrity' | 'online'>('activity');
  const [presenceNowTick, setPresenceNowTick] = useState<number>(() => Date.now());
  const [selectedRecordForQcInspect, setSelectedRecordForQcInspect] = useState<LandRecord | null>(null);
  const [loginRole, setLoginRole] = useState<'ADMIN' | 'FIELD' | 'QC' | 'GUEST'>('ADMIN');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [showPin, setShowPin] = useState(false);

  // Selected record for direct navigation to FormInput
  const [selectedRecordForEdit, setSelectedRecordForEdit] = useState<LandRecord | null>(null);

  // Global setting for Dashboard Utama filtering: Sembunyikan Luas 0/Null (Admin Config)
  const [hideZeroLuas, setHideZeroLuas] = useState<boolean>(() => {
    return localStorage.getItem('project_ventura_hide_zero_luas') !== 'false';
  });

  const handleToggleHideZeroLuas = (value: boolean) => {
    setHideZeroLuas(value);
    localStorage.setItem('project_ventura_hide_zero_luas', value ? 'true' : 'false');
    saveProjectsToCloud(projects, value);
  };

  // Default role PINs (editable/customizable by Admin in settings if needed, or static defaults)
  const [rolePins, setRolePins] = useState(() => {
    const saved = localStorage.getItem('project_ventura_role_pins');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.ADMIN === 'admin123') {
          parsed.ADMIN = 'djancok123';
        }
        return parsed;
      } catch (e) {}
    }
    return {
      ADMIN: 'djancok123',
      FIELD: 'lapangan123',
      QC: 'qc123',
      GUEST: 'tamu123'
    };
  });

  // Projects state
  const [projects, setProjects] = useState<ProjectConfig[]>(() => {
    const saved = localStorage.getItem('project_ventura_projects');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    return DEFAULT_PROJECTS;
  });

  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    const savedRole = localStorage.getItem('project_ventura_role');
    const guestLock = localStorage.getItem('project_ventura_guest_locked_project_id');
    if (savedRole === 'GUEST' && guestLock) return guestLock;
    return localStorage.getItem('project_ventura_active_project_id') || 'proj-1';
  });

  // Short Guest Link (/t/<slug>) resolution & per-jalur lock state
  const [guestLockedProjectId, setGuestLockedProjectId] = useState<string>(() => {
    return localStorage.getItem('project_ventura_guest_locked_project_id') || '';
  });
  const [pendingGuestSlug, setPendingGuestSlug] = useState<string | null>(() => {
    return extractGuestSlugFromLocation(window.location.pathname, window.location.search);
  });
  const [guestLinkError, setGuestLinkError] = useState<string | null>(null);
  const [hasLoadedCloudProjects, setHasLoadedCloudProjects] = useState<boolean>(false);
  const [copiedGuestProjectId, setCopiedGuestProjectId] = useState<string | null>(null);

  // Main master records and Google Sheets states
  const [records, setRecords] = useState<LandRecord[]>([]);
  const [spreadsheetId, setSpreadsheetId] = useState<string | null>(null);
  const [projectUploadsFolderId, setProjectUploadsFolderId] = useState<string | null>(null);
  const [activeMenu, setActiveMenuState] = useState<'dashboard' | 'nominatif' | 'input' | 'qc' | 'qc_sanding' | 'qc_sanding_esdm' | 'qc_tanaman' | 'map' | 'map_span' | 'map_editor' | 'resume_project' | 'surat_instansi' | 'logs' | 'project'>(() => {
    return getMenuFromPath(window.location.pathname);
  });

  // Navigate function that syncs activeMenu state and URL
  const setActiveMenu = useCallback((menu: 'dashboard' | 'nominatif' | 'input' | 'qc' | 'qc_sanding' | 'qc_sanding_esdm' | 'qc_tanaman' | 'map' | 'map_span' | 'map_editor' | 'resume_project' | 'surat_instansi' | 'logs' | 'project') => {
    setActiveMenuState(menu);
    const targetPath = getPathFromMenu(menu);
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
  }, [navigate, location.pathname]);

  // Keep activeMenu & /t/<slug> synced when location changes
  useEffect(() => {
    const slug = extractGuestSlugFromLocation(location.pathname, location.search);
    if (slug) {
      setGuestLinkError(null);
      setPendingGuestSlug(slug);
      return;
    }
    const currentMenu = getMenuFromPath(location.pathname);
    setActiveMenuState(prev => prev !== currentMenu ? currentMenu : prev);
  }, [location.pathname, location.search]);
  
  // Sidebar state
  const [isSidebarPinned, setIsSidebarPinned] = useState<boolean>(() => {
    const saved = localStorage.getItem('project_ventura_sidebar_pinned');
    return saved === null ? true : saved === 'true';
  });
  const [isSidebarHovered, setIsSidebarHovered] = useState(false);
  
  // Loading and feedback states
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [isLiveGoogleConnected, setIsLiveGoogleConnected] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{ type: 'success' | 'warning' | 'info' | 'error'; message: string; timestamp: number } | null>(null);
  const [sheetNameInfo, setSheetNameInfo] = useState<string | null>(null);
  const [integrityStatus, setIntegrityStatus] = useState<DataIntegrityLog | null>(null);
  const [isIntegrityDismissed, setIsIntegrityDismissed] = useState(false);

  // Comparison modal states for Admin (Cache vs Spreadsheet)
  const [isDiffModalOpen, setIsDiffModalOpen] = useState(false);
  const [spreadsheetRecordsForDiff, setSpreadsheetRecordsForDiff] = useState<LandRecord[]>([]);
  const [cachedRecordsForDiff, setCachedRecordsForDiff] = useState<LandRecord[]>([]);
  const [isApplyingDiffDecision, setIsApplyingDiffDecision] = useState(false);

  // User Guide & Tutorial Modal state
  const [isTutorialModalOpen, setIsTutorialModalOpen] = useState(false);

  // Admin specific states
  const [isAddingProject, setIsAddingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectFolderId, setNewProjectFolderId] = useState('');
  const [newProjectUploadsFolderId, setNewProjectUploadsFolderId] = useState('');
  const [newProjectResumeUploadsFolderId, setNewProjectResumeUploadsFolderId] = useState('');
  const [newProjectAgencyLetterUploadsFolderId, setNewProjectAgencyLetterUploadsFolderId] = useState('');
  const [newProjectGeojsonFolderId, setNewProjectGeojsonFolderId] = useState('');
  // File 1: Data Lahan
  const [newProjectSpreadsheetId, setNewProjectSpreadsheetId] = useState('');
  const [newProjectPublicCsvUrl, setNewProjectPublicCsvUrl] = useState('');
  // File 2: Resume Project
  const [newProjectResumeSpreadsheetId, setNewProjectResumeSpreadsheetId] = useState('');
  const [newProjectResumePublicCsvUrl, setNewProjectResumePublicCsvUrl] = useState('');
  // File 3: Surat Instansi
  const [newProjectAgencyLetterSpreadsheetId, setNewProjectAgencyLetterSpreadsheetId] = useState('');
  const [newProjectAgencyLetterPublicCsvUrl, setNewProjectAgencyLetterPublicCsvUrl] = useState('');
  // Foto Udara COG (Google Drive) per Jalur
  const [newProjectAerialCogUrl, setNewProjectAerialCogUrl] = useState('');
  const [newProjectAerialCogEpsg, setNewProjectAerialCogEpsg] = useState('');

  const [showPinSettings, setShowPinSettings] = useState(false);
  const [newAdminPin, setNewAdminPin] = useState('');
  const [newFieldPin, setNewFieldPin] = useState('');
  const [newQcPin, setNewQcPin] = useState('');

  // Operator / Team Member Name Tracking
  const [operatorName, setOperatorName] = useState<string>(() => {
    return localStorage.getItem('project_ventura_operator_name') || '';
  });

  // Project ID configuration & Syncing tools
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editFolderId, setEditFolderId] = useState('');
  const [editUploadsFolderId, setEditUploadsFolderId] = useState('');
  const [editGeojsonFolderId, setEditGeojsonFolderId] = useState('');
  const [editResumeUploadsFolderId, setEditResumeUploadsFolderId] = useState('');
  const [editAgencyLetterUploadsFolderId, setEditAgencyLetterUploadsFolderId] = useState('');
  // File 1: Data Lahan
  const [editSpreadsheetId, setEditSpreadsheetId] = useState('');
  const [editPublicCsvUrl, setEditPublicCsvUrl] = useState('');
  // File 2: Resume Project
  const [editResumeSpreadsheetId, setEditResumeSpreadsheetId] = useState('');
  const [editResumePublicCsvUrl, setEditResumePublicCsvUrl] = useState('');
  // File 3: Surat Instansi
  const [editAgencyLetterSpreadsheetId, setEditAgencyLetterSpreadsheetId] = useState('');
  const [editAgencyLetterPublicCsvUrl, setEditAgencyLetterPublicCsvUrl] = useState('');
  // Foto Udara COG (Google Drive) per Jalur di Edit ID
  const [editAerialCogUrl, setEditAerialCogUrl] = useState('');
  const [editAerialCogEpsg, setEditAerialCogEpsg] = useState('');
  const [isTestingCog, setIsTestingCog] = useState(false);
  const [cogTestFeedback, setCogTestFeedback] = useState<{ success: boolean; message: string } | null>(null);

  // GeoJSON Drive Sync state
  const [isSyncingDriveGeoJSON, setIsSyncingDriveGeoJSON] = useState<string | null>(null);
  const [driveGeoJsonFolderInput, setDriveGeoJsonFolderInput] = useState('');
  const [driveGeoJsonTargetProjectId, setDriveGeoJsonTargetProjectId] = useState<string>('');
  const [firestoreGeoJsonReady, setFirestoreGeoJsonReady] = useState<boolean>(false);
  const loadedGeoJSONsRef = useRef<any[]>([]);
  const lastDriveGeoCheckRef = useRef<Record<string, number>>({});
  const activeGeoSyncPromiseRef = useRef<Record<string, Promise<void> | undefined>>({});

  // Supabase PostGIS Live GeoJSON state (single source of truth directly from Postgres/PostGIS)
  const [supabaseGeoConfigs, setSupabaseGeoConfigs] = useState<Record<string, SupabaseProjectGeoConfig>>({});
  const [supabaseGeoLayers, setSupabaseGeoLayers] = useState<any[]>([]);
  const [isSyncingSupabaseGeo, setIsSyncingSupabaseGeo] = useState<boolean>(false);
  const [supabaseTablesList, setSupabaseTablesList] = useState<SupabasePostgisTableInfo[]>([]);
  const [supabaseGeoFeedback, setSupabaseGeoFeedback] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [supaFormUrl, setSupaFormUrl] = useState<string>(DEFAULT_SUPABASE_URL);
  const [supaFormKey, setSupaFormKey] = useState<string>(DEFAULT_SUPABASE_PUBLISHABLE_KEY);
  const [supaFormBidangTable, setSupaFormBidangTable] = useState<string>('');
  const [supaFormJalurTable, setSupaFormJalurTable] = useState<string>('');
  const [supaFormTowerTable, setSupaFormTowerTable] = useState<string>('');
  const lastSupabaseGeoCheckRef = useRef<Record<string, number>>({});

  const [editingStagesProjectId, setEditingStagesProjectId] = useState<string | null>(null);
  const [tempProjectStages, setTempProjectStages] = useState<ResumeStageConfig[]>(DEFAULT_RESUME_STAGES);
  const [editingPdfConfigProjectId, setEditingPdfConfigProjectId] = useState<string | null>(null);

  // CSV Web Publish Test & Guide state
  const [isCsvGuideModalOpen, setIsCsvGuideModalOpen] = useState(false);
  const [isTestingCsv, setIsTestingCsv] = useState(false);
  const [csvTestFeedback, setCsvTestFeedback] = useState<{ success: boolean; message: string; rows?: number } | null>(null);
  
  const [showBackupTools, setShowBackupTools] = useState(false);
  const [projectDisplayMode, setProjectDisplayMode] = useState<'cards' | 'table'>('table');
  const [projectSubTab, setProjectSubTab] = useState<'projects' | 'geojson' | 'operators' | 'pins' | 'migration'>('projects');
  const [backupJsonString, setBackupJsonString] = useState('');
  const [importStatus, setImportStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [importMessage, setImportMessage] = useState('');

  // GeoJSON Layer State & Configuration for project management
  const [loadedGeoJSONs, setLoadedGeoJSONs] = useState<any[]>([]);
  const [configuringLayer, setConfiguringLayer] = useState<any | null>(null);
  const [tempLayerProjectId, setTempLayerProjectId] = useState<string>('global');
  const [tempLayerType, setTempLayerType] = useState<'bidang' | 'jalur' | 'tower'>('bidang');
  const [geoJsonFilterProject, setGeoJsonFilterProject] = useState<string>('ALL');
  const [tempMapping, setTempMapping] = useState<{
    desa?: string;
    span?: string;
    nobid?: string;
    nama?: string;
    tower?: string;
    jalurName?: string;
    rotasi?: string;
  }>({});

  // Registered Operator specific states
  const [operators, setOperators] = useState<OperatorConfig[]>([]);
  const [isLoadingOperators, setIsLoadingOperators] = useState(false);
  const [isOperatorLocked, setIsOperatorLocked] = useState<boolean>(() => {
    return localStorage.getItem('project_ventura_operator_locked') === 'true';
  });
  const [operatorLockedProjectId, setOperatorLockedProjectId] = useState<string>(() => {
    return localStorage.getItem('project_ventura_operator_locked_project_id') || '';
  });
  const isGuestJalurLocked = role === 'GUEST' && Boolean(guestLockedProjectId);
  const isProjectSwitcherLocked = Boolean((isOperatorLocked && operatorLockedProjectId) || isGuestJalurLocked);
  const [activeOperatorUsername, setActiveOperatorUsername] = useState<string>(() => {
    return localStorage.getItem('project_ventura_operator_username') || '';
  });
  const [operatorAssignedDesas, setOperatorAssignedDesas] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('project_ventura_operator_assigned_desas');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((d: any) => typeof d === 'string' && d.trim() !== '') : [];
    } catch {
      return [];
    }
  });
  const [isOperatorLoginMode, setIsOperatorLoginMode] = useState(false);
  const [operatorLoginUsername, setOperatorLoginUsername] = useState('');
  const [operatorLoginPassword, setOperatorLoginPassword] = useState('');

  // Form states for creating a new operator
  const [newOpUsername, setNewOpUsername] = useState('');
  const [newOpPassword, setNewOpPassword] = useState('');
  const [newOpName, setNewOpName] = useState('');
  const [newOpRole, setNewOpRole] = useState<'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY'>('FIELD');
  const [newOpProjectId, setNewOpProjectId] = useState('');
  const [newOpAssignedDesas, setNewOpAssignedDesas] = useState<string[]>([]);
  const [newOpCustomDesa, setNewOpCustomDesa] = useState('');
  const [operatorError, setOperatorError] = useState<string | null>(null);
  const [operatorSuccess, setOperatorSuccess] = useState<string | null>(null);

  // Form states for editing an existing operator
  const [editingOperator, setEditingOperator] = useState<OperatorConfig | null>(null);
  const [editOpName, setEditOpName] = useState('');
  const [editOpPassword, setEditOpPassword] = useState('');
  const [editOpRole, setEditOpRole] = useState<'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY'>('FIELD');
  const [editOpProjectId, setEditOpProjectId] = useState('');
  const [editOpAssignedDesas, setEditOpAssignedDesas] = useState<string[]>([]);
  const [editOpCustomDesa, setEditOpCustomDesa] = useState('');
  const [isSavingEditOp, setIsSavingEditOp] = useState(false);
  const [editOpError, setEditOpError] = useState<string | null>(null);

  // Strip undefined values recursively before writing to Firestore (Firestore rejects undefined fields)
  const sanitizeForFirestore = <T,>(payload: T): T => {
    return JSON.parse(JSON.stringify(payload));
  };

  // Dedicated cloud map of per-jalur PDF Kop/Footer/Projection configs (synced across all accounts/roles)
  const cloudPdfConfigsRef = useRef<{
    byProjectId: Record<string, InventoryFormPdfConfig>;
    byProjectName: Record<string, InventoryFormPdfConfig>;
  }>({ byProjectId: {}, byProjectName: {} });

  const mergePdfConfigsIntoProjects = useCallback((list: ProjectConfig[]): ProjectConfig[] => {
    const { byProjectId, byProjectName } = cloudPdfConfigsRef.current;
    return list.map(p => {
      const normName = (p.name || '').trim().toUpperCase();
      const cloudCfg = byProjectId[p.id] || (normName ? byProjectName[normName] : undefined);
      if (cloudCfg) {
        return { ...p, inventoryPdfConfig: cloudCfg };
      }
      return p;
    });
  }, []);

  // Save projects to Firestore cloud database (so other accounts can sync automatically)
  const saveProjectsToCloud = async (updatedProjects: ProjectConfig[], overrideHideZeroLuas?: boolean): Promise<boolean> => {
    try {
      const isHide = overrideHideZeroLuas !== undefined ? overrideHideZeroLuas : hideZeroLuas;
      const cleanProjectsList = sanitizeForFirestore(updatedProjects);
      await setDoc(doc(db, 'configs', 'projects'), {
        projectsList: cleanProjectsList,
        hideZeroLuas: isHide,
        lastUpdated: Date.now(),
        updatedBy: user?.email || 'unknown'
      });
      console.log("Konfigurasi proyek & filter berhasil disimpan di Firestore cloud!");
      return true;
    } catch (err) {
      console.warn("Gagal menyimpan ke Firestore cloud (Mungkin Firestore belum diaktifkan):", err);
      return false;
    }
  };

  // Load projects from Firestore cloud database (for automatic cross-device sync)
  const loadProjectsFromCloud = useCallback(async () => {
    try {
      // Load dedicated PDF Kop/Footer/Projection map first so it is always merged cleanly
      try {
        const pdfSnap = await getDoc(doc(db, 'configs', 'pdf_configs'));
        if (pdfSnap.exists()) {
          const pdfData = pdfSnap.data();
          if (pdfData?.byProjectId && typeof pdfData.byProjectId === 'object') {
            cloudPdfConfigsRef.current = {
              byProjectId: { ...cloudPdfConfigsRef.current.byProjectId, ...pdfData.byProjectId },
              byProjectName: { ...cloudPdfConfigsRef.current.byProjectName, ...(pdfData.byProjectName || {}) }
            };
          }
        }
      } catch (pdfErr) {
        console.warn("Gagal memuat configs/pdf_configs:", pdfErr);
      }

      const docRef = doc(db, 'configs', 'projects');
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data) {
          if (Array.isArray(data.projectsList) && data.projectsList.length > 0) {
            const mergedList = mergePdfConfigsIntoProjects(data.projectsList);
            setProjects(mergedList);
            localStorage.setItem('project_ventura_projects', JSON.stringify(mergedList));
            console.log("Konfigurasi proyek disinkronkan dari Firestore cloud!");
            
            // Also verify active project still exists
            const savedRole = localStorage.getItem('project_ventura_role');
            const lockedGuestId = localStorage.getItem('project_ventura_guest_locked_project_id');
            const currentActive = (savedRole === 'GUEST' && lockedGuestId)
              ? lockedGuestId
              : (localStorage.getItem('project_ventura_active_project_id') || 'proj-1');
            const activeExists = mergedList.some((p: any) => p.id === currentActive);
            if (!activeExists) {
              const fallbackId = mergedList[0].id;
              setActiveProjectId(fallbackId);
              localStorage.setItem('project_ventura_active_project_id', fallbackId);
            }
          }
          if (typeof data.hideZeroLuas === 'boolean') {
            setHideZeroLuas(data.hideZeroLuas);
            localStorage.setItem('project_ventura_hide_zero_luas', data.hideZeroLuas ? 'true' : 'false');
          }
        }
      }
    } catch (err) {
      console.warn("Gagal mengambil dari Firestore cloud (Menggunakan local storage):", err);
    } finally {
      setHasLoadedCloudProjects(true);
    }
  }, [mergePdfConfigsIntoProjects]);

  // Realtime Cloud Synchronization for Project Configs, Global Filters & Dedicated Per-Jalur PDF Kop Configs
  useEffect(() => {
    let unsubProjects: (() => void) | null = null;
    let unsubPdfConfigs: (() => void) | null = null;

    try {
      unsubPdfConfigs = onSnapshot(doc(db, 'configs', 'pdf_configs'), (docSnap) => {
        if (docSnap.exists()) {
          const pdfData = docSnap.data();
          if (pdfData && typeof pdfData === 'object') {
            cloudPdfConfigsRef.current = {
              byProjectId: { ...(pdfData.byProjectId || {}) },
              byProjectName: { ...(pdfData.byProjectName || {}) }
            };
            setProjects(prev => {
              const merged = mergePdfConfigsIntoProjects(prev);
              try {
                localStorage.setItem('project_ventura_projects', JSON.stringify(merged));
              } catch (e) {}
              return merged;
            });
          }
        }
      }, (err) => {
        console.warn("Realtime pdf_configs sync error:", err);
      });
    } catch (e) {}

    try {
      unsubProjects = onSnapshot(doc(db, 'configs', 'projects'), (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data) {
            if (Array.isArray(data.projectsList) && data.projectsList.length > 0) {
              const mergedList = mergePdfConfigsIntoProjects(data.projectsList);
              setProjects(mergedList);
              localStorage.setItem('project_ventura_projects', JSON.stringify(mergedList));
            }
            if (typeof data.hideZeroLuas === 'boolean') {
              setHideZeroLuas(data.hideZeroLuas);
              localStorage.setItem('project_ventura_hide_zero_luas', data.hideZeroLuas ? 'true' : 'false');
            }
          }
        }
      }, (err) => {
        console.warn("Realtime cloud sync error:", err);
      });
    } catch (e) {}

    return () => {
      if (unsubProjects) unsubProjects();
      if (unsubPdfConfigs) unsubPdfConfigs();
    };
  }, [mergePdfConfigsIntoProjects]);

  // Track timestamp of our own local Firestore cache writes to prevent self-echo race conditions in onSnapshot
  const lastLocalCacheWriteRef = useRef<number>(0);
  const firestoreCacheWritingRef = useRef<boolean>(false);
  const pendingFirestoreCacheWriteRef = useRef<{
    projectId: string;
    list: LandRecord[];
    hasPendingSheetMutation: boolean;
  } | null>(null);

  // Realtime Cloud Synchronization for Land Records (records_cache) across devices
  useEffect(() => {
    if (!activeProjectId) return;
    let unsub: (() => void) | null = null;
    try {
      unsub = onSnapshot(doc(db, 'records_cache', activeProjectId), async (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data) {
            // Skip self-echo if we just wrote this exact snapshot locally within the last 2.5 seconds
            if (data.lastUpdated && Math.abs(Date.now() - lastLocalCacheWriteRef.current) < 2500) {
              return;
            }

            let loadedRecords: LandRecord[] = [];
            if (data.chunked && data.totalChunks > 0) {
              const chunkPromises = [];
              for (let i = 0; i < data.totalChunks; i++) {
                chunkPromises.push(
                  getDoc(doc(db, 'records_cache', `${activeProjectId}__chunk_${i}`)).catch(() => null)
                );
              }
              const chunkSnaps = await Promise.all(chunkPromises);
              for (let i = 0; i < chunkSnaps.length; i++) {
                const snap = chunkSnaps[i];
                if (snap && snap.exists() && Array.isArray(snap.data()?.records)) {
                  loadedRecords.push(...snap.data().records);
                } else {
                  try {
                    const subSnap = await getDoc(doc(db, 'records_cache', activeProjectId, 'chunks', `chunk_${i}`));
                    if (subSnap.exists() && Array.isArray(subSnap.data()?.records)) {
                      loadedRecords.push(...subSnap.data().records);
                    }
                  } catch (e) {}
                }
              }
            } else if (Array.isArray(data.records)) {
              loadedRecords = data.records;
            }

            if (loadedRecords.length > 0 || data.totalRecords === 0) {
              setRecords(loadedRecords);
              try {
                localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(loadedRecords));
              } catch (e) {}
            }
          }
        }
      }, (err) => {
        console.warn("Realtime records cache sync warning:", err);
      });
    } catch (e) {}

    return () => {
      if (unsub) unsub();
    };
  }, [activeProjectId]);

  // Load registered operators from local cache and Firestore cloud database
  const loadOperatorsFromCloud = useCallback(async () => {
    setIsLoadingOperators(true);
    let localOps: OperatorConfig[] = [];
    try {
      const saved = localStorage.getItem('project_ventura_registered_operators');
      if (saved) {
        localOps = JSON.parse(saved);
        if (Array.isArray(localOps)) {
          setOperators(localOps);
        }
      }
    } catch (e) {}

    try {
      const qSnap = await getDocs(collection(db, 'registered_operators'));
      const opsList: OperatorConfig[] = [];
      qSnap.forEach((doc) => {
        const data = doc.data();
        opsList.push({
          id: doc.id,
          username: data.username || doc.id,
          password: data.password || '',
          name: data.name || '',
          role: data.role || 'FIELD',
          projectId: data.projectId || '',
          createdAt: data.createdAt || Date.now(),
        });
      });

      const mergedMap = new Map<string, OperatorConfig>();
      localOps.forEach(op => mergedMap.set(op.username, op));
      opsList.forEach(op => mergedMap.set(op.username, op));

      const mergedList = Array.from(mergedMap.values()).sort((a, b) => b.createdAt - a.createdAt);
      setOperators(mergedList);
      localStorage.setItem('project_ventura_registered_operators', JSON.stringify(mergedList));
      console.log("Daftar operator berhasil disinkronkan!");
    } catch (err) {
      console.warn("Firestore cloud operator load warning (menggunakan cache lokal):", err);
    } finally {
      setIsLoadingOperators(false);
    }
  }, []);

  // Action: Add new Operator
  const handleAddOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    setOperatorError(null);
    setOperatorSuccess(null);

    const usernameTrimmed = newOpUsername.trim().toLowerCase();
    const passwordTrimmed = newOpPassword.trim();
    const nameTrimmed = newOpName.trim();
    const projectIdSelected = newOpProjectId || 'all';

    if (!usernameTrimmed || !passwordTrimmed || !nameTrimmed) {
      setOperatorError("Semua kolom (Nama Pengguna, Sandi, & Nama Lengkap) wajib diisi!");
      return;
    }

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(usernameTrimmed)) {
      setOperatorError("Nama pengguna harus 3-20 karakter dan hanya boleh berisi huruf, angka, atau garis bawah (_).");
      return;
    }

    // Check duplicate
    const exists = operators.some(op => op.username === usernameTrimmed);
    if (exists) {
      setOperatorError(`Nama pengguna "${usernameTrimmed}" sudah terdaftar.`);
      return;
    }

    const newOp: OperatorConfig = {
      id: usernameTrimmed,
      username: usernameTrimmed,
      password: passwordTrimmed,
      name: nameTrimmed,
      role: newOpRole,
      projectId: projectIdSelected,
      assignedDesas: newOpRole === 'ADMIN' ? [] : Array.from(new Set(newOpAssignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean))),
      createdAt: Date.now(),
    };

    // 1. Immediately update React state & LocalStorage so it saves without blocking
    const updatedOperators = [newOp, ...operators];
    setOperators(updatedOperators);
    try {
      localStorage.setItem('project_ventura_registered_operators', JSON.stringify(updatedOperators));
    } catch (e) {}

    // Reset form & show feedback
    setNewOpUsername('');
    setNewOpPassword('');
    setNewOpName('');
    setNewOpRole('FIELD');
    setNewOpProjectId('');
    setNewOpAssignedDesas([]);
    setNewOpCustomDesa('');
    setOperatorSuccess(`Akun operator "${usernameTrimmed}" berhasil terdaftar & disimpan!`);
    setTimeout(() => setOperatorSuccess(null), 5000);

    // 2. Background sync to Firestore cloud
    try {
      await setDoc(doc(db, 'registered_operators', usernameTrimmed), newOp);
      console.log("Operator disinkronkan ke cloud Firestore:", usernameTrimmed);
    } catch (err: any) {
      console.warn("Gagal menyinkronkan operator ke Firestore cloud (Tersimpan di penyimpanan lokal):", err);
    }
  };

  // Action: Delete Operator
  const handleDeleteOperator = async (username: string) => {
    if (!window.confirm(`Apakah Anda yakin ingin menghapus operator "${username}"?`)) {
      return;
    }

    const updated = operators.filter(op => op.username !== username);
    setOperators(updated);
    try {
      localStorage.setItem('project_ventura_registered_operators', JSON.stringify(updated));
    } catch (e) {}

    try {
      await deleteDoc(doc(db, 'registered_operators', username));
      console.log("Operator berhasil dihapus dari cloud:", username);
    } catch (err: any) {
      console.warn("Gagal menghapus operator dari Firestore cloud:", err);
    }
  };

  // Action: Open Edit Operator Modal
  const handleStartEditOperator = (op: OperatorConfig) => {
    setEditingOperator(op);
    setEditOpName(op.name || '');
    setEditOpPassword(op.password || '');
    setEditOpRole(op.role || 'FIELD');
    setEditOpProjectId(op.projectId || 'all');
    setEditOpAssignedDesas(Array.isArray(op.assignedDesas) ? op.assignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean) : []);
    setEditOpCustomDesa('');
    setEditOpError(null);
  };

  // Action: Save Updated Operator
  const handleSaveEditOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOperator) return;
    setEditOpError(null);

    const nameTrimmed = editOpName.trim();
    const passwordTrimmed = editOpPassword.trim();
    const projectIdSelected = editOpProjectId || 'all';

    if (!nameTrimmed || !passwordTrimmed) {
      setEditOpError("Nama Lengkap dan Sandi Akses wajib diisi!");
      return;
    }

    setIsSavingEditOp(true);
    const cleanAssignedDesas =
      editOpRole === 'ADMIN'
        ? []
        : Array.from(new Set(editOpAssignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean)));
    const updatedOp: OperatorConfig = {
      ...editingOperator,
      name: nameTrimmed,
      password: passwordTrimmed,
      role: editOpRole,
      projectId: projectIdSelected,
      assignedDesas: cleanAssignedDesas,
    };

    // 1. Immediately update React state & LocalStorage
    const updatedOperators = operators.map(op => 
      op.username === editingOperator.username ? updatedOp : op
    );
    setOperators(updatedOperators);
    try {
      localStorage.setItem('project_ventura_registered_operators', JSON.stringify(updatedOperators));
    } catch (e) {}

    // 2. If the currently active logged-in user is this operator, sync session immediately!
    const activeOpUser = localStorage.getItem('project_ventura_operator_username');
    if (activeOpUser && activeOpUser.toLowerCase() === editingOperator.username.toLowerCase()) {
      setOperatorName(nameTrimmed);
      localStorage.setItem('project_ventura_operator_name', nameTrimmed);
      setRole(editOpRole);
      localStorage.setItem('project_ventura_role', editOpRole);
      setOperatorAssignedDesas(cleanAssignedDesas);
      localStorage.setItem('project_ventura_operator_assigned_desas', JSON.stringify(cleanAssignedDesas));
      if (projectIdSelected !== 'all') {
        setIsOperatorLocked(true);
        setOperatorLockedProjectId(projectIdSelected);
        localStorage.setItem('project_ventura_operator_locked', 'true');
        localStorage.setItem('project_ventura_operator_locked_project_id', projectIdSelected);
        setActiveProjectId(projectIdSelected);
        localStorage.setItem('project_ventura_active_project_id', projectIdSelected);
      } else {
        setIsOperatorLocked(false);
        setOperatorLockedProjectId('');
        localStorage.removeItem('project_ventura_operator_locked');
        localStorage.removeItem('project_ventura_operator_locked_project_id');
      }
    }

    setOperatorSuccess(`Data operator "${editingOperator.username}" berhasil diperbarui!`);
    setTimeout(() => setOperatorSuccess(null), 5000);

    // 3. Sync to Firestore cloud
    try {
      await setDoc(doc(db, 'registered_operators', editingOperator.username), updatedOp, { merge: true });
      console.log("Perubahan operator disinkronkan ke Firestore:", editingOperator.username);
    } catch (err) {
      console.warn("Gagal menyinkronkan edit operator ke Firestore:", err);
    } finally {
      setIsSavingEditOp(false);
      setEditingOperator(null);
    }
  };

  // Initialize auth state and load projects and operators from cloud on mount
  useEffect(() => {
    loadProjectsFromCloud();
    loadOperatorsFromCloud();
  }, [loadProjectsFromCloud, loadOperatorsFromCloud]);

  // Initialize auth state
  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged((currentUser) => {
      const isBypass = localStorage.getItem('project_ventura_guest_bypass') === 'true';
      if (isBypass) {
        // If guest bypass is active, ignore Firebase Auth updates
        return;
      }
      if (currentUser) {
        setUser(currentUser);
        loadProjectsFromCloud();
        loadOperatorsFromCloud();
      } else {
        setUser(null);
        setToken(null);
        setSpreadsheetId(null);
        setRecords([]);
      }
    });
    return () => unsubscribe();
  }, [loadProjectsFromCloud, loadOperatorsFromCloud]);

  // Helper to extract property keys from GeoJSON features for mapping
  const getGeoJSONKeys = (geojson: any): string[] => {
    if (!geojson || !geojson.features || !geojson.features.length) return [];
    const keysSet = new Set<string>();
    const sampleCount = Math.min(geojson.features.length, 15);
    for (let i = 0; i < sampleCount; i++) {
      const props = geojson.features[i].properties;
      if (props) {
        Object.keys(props).forEach(k => keysSet.add(k));
      }
    }
    return Array.from(keysSet).sort();
  };

  // Keep ref in sync with loadedGeoJSONs for background auto-sync comparisons
  useEffect(() => {
    loadedGeoJSONsRef.current = loadedGeoJSONs;
  }, [loadedGeoJSONs]);

  // Real-time synchronization of GeoJSON layers from Firestore (accessible by ALL roles: Admin, Operator, QC, Guest)
  useEffect(() => {
    let isMounted = true;

    const syncLayers = async (snapshotDocs: any[]) => {
      const customLayers = await loadGeoJSONLayersFromSnapshotDocs(snapshotDocs);

      // 1. Fetch default deployed GeoJSON files from /public/geojson/
      const defaultDeployedLayers = await loadDeployedDefaultGeoJSONs();

      // 2. Read local fallback map only to recover data if a chunked doc momentarily returns empty features
      const localMap = new Map<string, any>();
      try {
        const localLayers: any[] = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
        localLayers.forEach(l => localMap.set(l.id, l));
      } catch (e) {}

      // 3. Combine: deployed defaults + Firestore cloud layers (Firestore is the source of truth)
      const mergedMap = new Map<string, any>();
      defaultDeployedLayers.forEach(d => mergedMap.set(d.id, d));

      customLayers.forEach(c => {
        const existingDefault = mergedMap.get(c.id);
        const localFallback = localMap.get(c.id);
        mergedMap.set(c.id, {
          ...(existingDefault || {}),
          ...c,
          name: c.name || existingDefault?.name || localFallback?.name || '',
          data: (c.data?.features?.length
            ? c.data
            : (existingDefault?.data?.features?.length
              ? existingDefault.data
              : (localFallback?.data || c.data))),
          type: c.type || existingDefault?.type || localFallback?.type || 'bidang',
          isDefault: existingDefault ? true : Boolean(c.isDefault),
          fieldMapping: c.fieldMapping || existingDefault?.fieldMapping || localFallback?.fieldMapping || null
        });
      });

      if (isMounted) {
        const nextLayers = Array.from(mergedMap.values());
        loadedGeoJSONsRef.current = nextLayers;
        setLoadedGeoJSONs(nextLayers);
        setFirestoreGeoJsonReady(true);
      }
    };

    // Load default deployed files + local cached layers immediately on mount while waiting for Firestore snapshot
    loadDeployedDefaultGeoJSONs().then(defaults => {
      if (!isMounted) return;
      let localLayers: any[] = [];
      try {
        const parsed = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
        if (Array.isArray(parsed)) localLayers = parsed;
      } catch {}
      if (defaults.length > 0 || localLayers.length > 0) {
        setLoadedGeoJSONs(prev => {
          const map = new Map<string, any>();
          defaults.forEach(d => map.set(d.id, d));
          localLayers.forEach(l => {
            if (l?.id && Array.isArray(l?.data?.features) && l.data.features.length > 0) {
              map.set(l.id, l);
            }
          });
          prev.forEach(p => map.set(p.id, p));
          return Array.from(map.values());
        });
      }
    });

    const unsubscribe = onSnapshot(collection(db, 'geojson_layers'), (snapshot) => {
      syncLayers(snapshot.docs);
    }, (err) => {
      console.warn('Error listening to geojson_layers collection in App (falling back to local cache):', err);
      if (isMounted) {
        try {
          const localLayers: any[] = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
          if (localLayers.length > 0) {
            setLoadedGeoJSONs(prev => {
              const map = new Map<string, any>();
              prev.forEach(p => map.set(p.id, p));
              localLayers.forEach(l => map.set(l.id, l));
              return Array.from(map.values());
            });
          }
        } catch (e) {}
        setFirestoreGeoJsonReady(true);
      }
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  // GeoJSON layers strictly scoped to the currently active Jalur (prevents cross-project overlap on Map/Peta Bidang/Resume/Sanding)
  const activeProjectGeoJSONs = useMemo(() => {
    const activeProj = projects.find(p => p.id === activeProjectId);
    const activeProjNameUpper = (activeProj?.name || '').toUpperCase();
    const isDefaultJelokProject =
      activeProjectId === 'proj-1' ||
      activeProjectId === 'JELOK-SANGGRAHAN' ||
      activeProjNameUpper.includes('JELOK');

    const hasFeatures = (g: any) => Array.isArray(g?.data?.features) && g.data.features.length > 0;

    // 0. Live PostGIS layers pulled directly from Supabase Postgres (highest priority per layer type)
    const supaLayers = supabaseGeoLayers.filter(
      g => g.projectId === activeProjectId && hasFeatures(g)
    );
    const supaCoveredTypes = new Set(supaLayers.map(l => l.type));

    // 1. Layers explicitly belonging to activeProjectId (synced from Drive or uploaded for this jalur)
    const projectLayers = loadedGeoJSONs.filter(
      g => !g.isDefault && g.projectId === activeProjectId && !supaCoveredTypes.has(g.type) && hasFeatures(g)
    );
    const coveredTypes = new Set([...supaCoveredTypes, ...projectLayers.map(l => l.type)]);

    // 2. Legacy global layers (only for layer types not yet defined specifically for this jalur)
    const globalLayers = loadedGeoJSONs.filter(
      g => !g.isDefault && (!g.projectId || g.projectId === 'global') && hasFeatures(g) && !coveredTypes.has(g.type)
    );
    globalLayers.forEach(l => coveredTypes.add(l.type));

    // 3. Static deployed fallback layers (only for Jelok-Sanggarahan and only if not overridden by non-empty Firestore layers)
    const fallbackDefaultLayers = isDefaultJelokProject
      ? loadedGeoJSONs.filter(g => g.isDefault && hasFeatures(g) && !coveredTypes.has(g.type))
      : [];

    return [...supaLayers, ...projectLayers, ...globalLayers, ...fallbackDefaultLayers];
  }, [supabaseGeoLayers, loadedGeoJSONs, activeProjectId, projects]);

  const handleAddGeoJSON = async (data: any, name: string, type: 'bidang' | 'jalur' | 'tower') => {
    const newId = `${type}_${Date.now()}`;
    const newLayer: any = {
      id: newId,
      name,
      type,
      data,
      visible: true,
      isDefault: false,
      fieldMapping: null,
      projectId: activeProjectId || 'global'
    };

    // Update local state immediately for instant feedback
    setLoadedGeoJSONs(prev => {
      if (prev.some(p => p.id === newId)) return prev;
      return [...prev, newLayer];
    });

    // Always update localStorage safely without throwing quota error
    saveLayerToLocalStorage(newLayer);

    try {
      await saveGeoJSONLayerToFirestore(newLayer);
    } catch (err: any) {
      console.warn('Gagal menyimpan GeoJSON ke Firestore:', err);
    }
  };

  const handleToggleVisibility = async (id: string, visible: boolean) => {
    try {
      await setDoc(doc(db, 'geojson_layers', id), {
        visible: !visible
      }, { merge: true });
    } catch (err) {
      console.warn('Gagal mengubah visibilitas:', err);
    }
    setLoadedGeoJSONs(prev => prev.map(g => g.id === id ? { ...g, visible: !visible } : g));
  };

  const handleRemoveGeoJSON = async (id: string) => {
    const targetLayer = loadedGeoJSONs.find(g => g.id === id);

    // 1. Immediately remove from localStorage first
    try {
      const localGeoJSONs = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
      const filtered = localGeoJSONs.filter((l: any) => l.id !== id);
      localStorage.setItem('local_geojson_layers', JSON.stringify(filtered));
    } catch (e) {}

    // 2. Immediately remove from React state for instant UI update
    setLoadedGeoJSONs(prev => prev.filter(g => g.id !== id));

    // 3. Delete from Firestore in background
    try {
      await deleteGeoJSONLayerFromFirestore(id, targetLayer?.chunked);
    } catch (err) {
      console.warn('Gagal menghapus GeoJSON dari Firestore:', err);
    }
  };

  const handleGeoJSONUpload = (e: React.ChangeEvent<HTMLInputElement>, type: 'bidang' | 'jalur' | 'tower') => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        const nameClean = file.name.replace(/\.[^/.]+$/, ""); // strip extension
        handleAddGeoJSON(json, `${nameClean} (${type.toUpperCase()})`, type);
      } catch (err) {
        alert('File format salah! Pastikan mengunggah file .geojson yang valid.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Handle SignIn action
  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthError(null);
    try {
      localStorage.removeItem('project_ventura_guest_bypass');
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setToken(result.accessToken);
        setAccessToken(result.accessToken);
      }
    } catch (err: any) {
      console.warn("Login attempt completed with status:", err?.code || err?.message || err);
      const errStr = err.message || String(err);
      const isPopupBlocked = errStr.includes('popup-blocked') || err.code === 'auth/popup-blocked';
      const isPopupCancelled =
        errStr.includes('cancelled-popup-request') ||
        errStr.includes('popup-closed-by-user') ||
        err.code === 'auth/cancelled-popup-request' ||
        err.code === 'auth/popup-closed-by-user';
      const isUnauthorizedDomain = errStr.includes('unauthorized-domain') || err.code === 'auth/unauthorized-domain';
      
      if (isUnauthorizedDomain) {
        const currentDomain = window.location.hostname;
        setAuthError(
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-rose-400 font-bold">
              <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
              <span>Domain Belum Terotorisasi (auth/unauthorized-domain)</span>
            </div>
            <p className="text-slate-300 font-normal text-[11px] leading-relaxed">
              Firebase menolak login dari domain preview container ini karena belum didaftarkan di Firebase Console.
            </p>
            <div className="bg-slate-900/90 border border-slate-700/70 rounded-lg p-2 flex items-center justify-between gap-2 text-[11px] font-mono text-amber-300">
              <span className="truncate select-all">{currentDomain}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(currentDomain);
                  alert(`Domain "${currentDomain}" berhasil disalin! Tambahkan ke Firebase Console > Authentication > Settings > Authorized domains.`);
                }}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-2 py-1 rounded text-[10px] font-sans font-semibold shrink-0 cursor-pointer"
              >
                Salin Domain
              </button>
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleDirectOperatorBypassLogin}
                className="inline-flex items-center justify-center gap-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] px-3.5 py-2.5 rounded-xl transition-all w-full cursor-pointer shadow-md"
              >
                <Key className="w-3.5 h-3.5" /> Masuk Langsung via PIN Operator / Admin (Tanpa Popup)
              </button>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={handleGuestBypassLogin}
                  className="inline-flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] px-3.5 py-2 rounded-xl transition-all w-full cursor-pointer shadow-md"
                >
                  <UserCheck className="w-3.5 h-3.5" /> Masuk via Mode Tamu
                </button>
                <a 
                  href={window.location.href} 
                  target="_blank" 
                  rel="noopener noreferrer" 
                  className="inline-flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-amber-400 border border-amber-500/30 font-bold text-[11px] px-3.5 py-2 rounded-xl transition-all w-full"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Buka di Tab Baru
                </a>
              </div>
            </div>
          </div>
        );
      } else if (isPopupBlocked || isPopupCancelled) {
        const currentDomain = window.location.hostname;
        setAuthError(
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-amber-400 font-bold">
              <ShieldAlert className="w-4 h-4 shrink-0 text-amber-400" />
              <span>Popup Google Sign-In Terputus di Dalam Frame Preview (auth/popup-closed-by-user)</span>
            </div>
            <p className="text-slate-300 font-normal text-[11px] leading-relaxed">
              Karena panel preview ini berjalan di dalam <strong>iframe</strong> (atau domain preview <code className="text-amber-300">{currentDomain}</code> belum ditambahkan ke <em>Authorized Domains</em> Firebase), browser otomatis memutus komunikasi popup Google. Pilih salah satu cara di bawah ini:
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleDirectOperatorBypassLogin}
                className="inline-flex items-center justify-center gap-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] px-3.5 py-2.5 rounded-xl transition-all w-full cursor-pointer shadow-md"
              >
                <Key className="w-3.5 h-3.5" /> Masuk Langsung via PIN Operator / Admin di Sini (Tanpa Popup)
              </button>
              <div className="flex flex-col sm:flex-row gap-2">
                <a 
                  href={window.location.href} 
                  target="_blank" 
                  rel="noopener noreferrer" 
                  className="inline-flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] px-3.5 py-2 rounded-xl transition-all w-full"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Buka di Tab Browser Biasa
                </a>
                <button
                  type="button"
                  onClick={handleGuestBypassLogin}
                  className="inline-flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 font-bold text-[11px] px-3.5 py-2 rounded-xl transition-all w-full cursor-pointer shadow-md"
                >
                  <UserCheck className="w-3.5 h-3.5" /> Masuk via Mode Tamu
                </button>
              </div>
            </div>
          </div>
        );
      } else {
        setAuthError(errStr || 'Gagal masuk dengan akun Google.');
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Handle Logout action
  const handleLogout = async () => {
    try {
      await markPresenceOffline();
      localStorage.removeItem('project_ventura_guest_bypass');
      await logout();
      setUser(null);
      setToken(null);
      setSpreadsheetId(null);
      setRecords([]);
      setRole(null);
      setActiveSessions([]);
      setIsOnlineUsersPopoverOpen(false);
      setOperatorName('');
      setActiveOperatorUsername('');
      setOperatorAssignedDesas([]);
      setIsOperatorLocked(false);
      setOperatorLockedProjectId('');
      setGuestLockedProjectId('');
      setPendingGuestSlug(null);
      setGuestLinkError(null);
      localStorage.removeItem('project_ventura_role');
      localStorage.removeItem('project_ventura_operator_name');
      localStorage.removeItem('project_ventura_operator_username');
      localStorage.removeItem('project_ventura_operator_assigned_desas');
      localStorage.removeItem('project_ventura_operator_locked');
      localStorage.removeItem('project_ventura_operator_locked_project_id');
      localStorage.removeItem('project_ventura_guest_locked_project_id');
      setActiveMenuState('dashboard');
      navigate('/', { replace: true });
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  // Helper to create fully typed mock records for guest mode
  const createMockRecord = (
    code: string,
    name: string,
    desa: string,
    span: string,
    nobid: string,
    luas: string,
    progres_pemberkasan: string,
    progres_upload_trabas: string,
    qc_status: 'PENDING' | 'APPROVED' | 'REJECTED',
    qc_notes: string
  ): LandRecord => {
    const buildings = Array.from({ length: 8 }, () => ({ luas: "", bentuk: "", jenis: "" }));
    const plants = Array.from({ length: 30 }, () => ({
      jenis: "", sudah_menghasilkan: "", belum_menghasilkan: "", kecil: "", sedang: "", besar: "", keterangan: ""
    }));
    return {
      CODE: code,
      DESA: desa,
      SPAN: span,
      NOBID: nobid,
      LUAS: luas,
      PENUTUP_LAHAN: "SAWAH",
      STATUS_PENUTUP_LAHAN: "TANAH MASYARAKAT",
      STATUS_KEPEMILIKAN: "PEMILIK DIKETAHUI",
      NAMA: name,
      NIK: "320101" + Math.floor(1000000000 + Math.random() * 9000000000),
      TTL: "Mojokerto, 12-05-1980",
      JENIS_KELAMIN: "Laki-laki",
      ALAMAT_KTP_BARIS_1: "RT 02 RW 04",
      ALAMAT_KTP_BARIS_2: "Dusun Krajan",
      ALAMAT_KTP_BARIS_3: desa,
      ALAMAT_KTP_BARIS_4: "Jawa Timur",
      PEKERJAAN: "Petani",
      JENIS_ALAS_HAK: "SERTIPIKAT HAK MILIK",
      NOMER_HAK: "M." + Math.floor(100 + Math.random() * 900),
      NAMA_ALAS_HAK: name,
      LUAS_YANG_ADA_PADA_ALAS_HAK: luas,
      KETERANGAN_ALAS_HAK: "SESUAI",
      buildings,
      plants,
      STATUS_DESA: "Selesai",
      STATUS_KEPALA: "Lengkap",
      NAMA_KADES: "H. Mulyono",
      NAMA_SAKSI_1: "Slamet",
      NAMA_SAKSI_2: "Kusno",
      nama_tim_1: "Tim Lapangan A",
      nama_tim_2: "Tim Lapangan B",
      TANGGAL_PELAKSANAAN: "2026-07-10",
      KECAMATAN: "Trowulan",
      KABUPATEN: "Mojokerto",
      KONFIRMASI_BPN: "Sudah",
      PROGRES_PEMBERKASAN: progres_pemberkasan,
      PROGRES_UPLOAD_TRABAS: progres_upload_trabas,
      KEKURANGAN_BERKAS: progres_pemberkasan === "Lengkap" ? "" : "Kekurangan berkas Surat Kuasa",
      KETERANGAN: "",
      LINK_KTP: "https://drive.google.com/open?id=mock-ktp",
      LINK_KK: "https://drive.google.com/open?id=mock-kk",
      LINK_ALAS_HAK: "https://drive.google.com/open?id=mock-alas-hak",
      LINK_PERALIHAN_HAK: "",
      QC_STATUS: qc_status,
      QC_NOTES: qc_notes,
      QC_BY: "Verifikator Pusat",
      QC_DATE: "2026-07-12",
      ID_UNIK: `ID-${code.replace(/[\s-]/g, '_')}`,
      JENIS_PERALIHAN_HAK: "WARIS",
      LINK_JUAL_BELI: "",
      LINK_KETERANGAN_WARIS: "",
      LINK_KUASA_WARIS: "",
      LINK_SURAT_KUASA: "",
      LINK_KET_BEDA_NAMA: "",
      LINK_WAKAF: "",
      LINK_KLAIM_TANAMAN: "",
      LINK_KLAIM_BANGUNAN: "",
      LINK_DOKUMEN_LAIN: "",
      LINK_DOKUMENTASI_BIDANG: "",
      LINK_DOKUMENTASI_BIDANG_2: "",
      LINK_DOKUMENTASI_BIDANG_3: "",
      LINK_WAJAH_PEMILIK: "",
      DRIVE_FOLDER_ID: "",
      BATAS_UTARA: "Sri Suyani",
      BATAS_SELATAN: "Sri Suyani",
      BATAS_TIMUR: "Sri Suyani",
      BATAS_BARAT: "Tumirah",
      TTD_SAKSI_1: "",
      TTD_SAKSI_2: "",
      TTD_TIM_1: "",
      TTD_TIM_2: "",
      TTD_KADES: "",
      CAP_DESA: "",
      TTD_PEMILIK: ""
    };
  };

  // Helper to sanitize any oversized binary/base64 from being stored in text-based Firestore cache
  const sanitizeRecordForCloudCache = (record: LandRecord): LandRecord => {
    const clean: any = { ...record };
    for (const key of Object.keys(clean)) {
      const val = clean[key];
      if (val === undefined) {
        clean[key] = '';
      } else if (typeof val === 'string') {
        // Strip data URLs (base64 images, PDFs, etc.) and oversized raw base64 strings
        if (val.startsWith('data:') || (val.length > 1500 && !val.startsWith('http://') && !val.startsWith('https://'))) {
          clean[key] = '';
        }
      }
    }
    return clean as LandRecord;
  };

  // Helper to read records from Firestore cloud cache (transparently supporting single or chunked docs)
  const fetchRecordsFromFirestoreCache = async (
    projectId: string
  ): Promise<LandRecord[]> => {
    if (!projectId) return [];
    try {
      const cacheRef = doc(db, 'records_cache', projectId);
      const cacheSnap = await getDoc(cacheRef);
      if (!cacheSnap.exists()) return [];
      const data = cacheSnap.data();
      if (!data) return [];

      if (data.chunked && data.totalChunks > 0) {
        const chunkPromises = [];
        for (let i = 0; i < data.totalChunks; i++) {
          chunkPromises.push(
            getDoc(doc(db, 'records_cache', `${projectId}__chunk_${i}`)).catch(() => null)
          );
        }
        const chunkSnaps = await Promise.all(chunkPromises);
        const combined: LandRecord[] = [];
        for (let i = 0; i < chunkSnaps.length; i++) {
          const snap = chunkSnaps[i];
          if (snap && snap.exists() && Array.isArray(snap.data()?.records)) {
            combined.push(...snap.data().records);
          } else {
            // Fallback to legacy subcollection if present
            try {
              const subSnap = await getDoc(doc(db, 'records_cache', projectId, 'chunks', `chunk_${i}`));
              if (subSnap.exists() && Array.isArray(subSnap.data()?.records)) {
                combined.push(...subSnap.data().records);
              }
            } catch (e) {}
          }
        }
        return combined.length > 0 ? combined : (data.records || []);
      }

      if (Array.isArray(data.records)) {
        return data.records;
      }
      return [];
    } catch (e) {
      console.warn("Gagal membaca records_cache dari Firestore:", e);
      return [];
    }
  };

  // Save records cache to Firestore so guests and operators can access and sync real data safely.
  // Coalesces rapid back-to-back writes so concurrent saves/uploads never race out-of-order or stall UI.
  const saveRecordsToFirestoreCache = async (
    projectId: string,
    list: LandRecord[],
    hasPendingSheetMutation: boolean = false
  ) => {
    if (!projectId) return;

    // If a write is already in-flight, coalesce into the latest pending write (preserving true if any pending mutation)
    if (firestoreCacheWritingRef.current) {
      const prevPending = pendingFirestoreCacheWriteRef.current;
      pendingFirestoreCacheWriteRef.current = {
        projectId,
        list,
        hasPendingSheetMutation:
          prevPending && prevPending.projectId === projectId
            ? prevPending.hasPendingSheetMutation || hasPendingSheetMutation
            : hasPendingSheetMutation
      };
      return;
    }

    firestoreCacheWritingRef.current = true;
    let currentJob: { projectId: string; list: LandRecord[]; hasPendingSheetMutation: boolean } | null = {
      projectId,
      list,
      hasPendingSheetMutation
    };

    try {
      while (currentJob) {
        const job = currentJob;
        currentJob = null;
        try {
          lastLocalCacheWriteRef.current = Date.now();
          const recordsToSave = job.list.map((r, idx) => ({
            ...sanitizeRecordForCloudCache(r),
            rowNumber: r.rowNumber && r.rowNumber > 1 ? r.rowNumber : idx + 2,
            ID_UNIK: r.ID_UNIK || `ID-${(r.CODE || 'REC').replace(/[\s-]/g, '_')}`
          }));

          // Calculate payload size
          const jsonLen = JSON.stringify(recordsToSave).length;
          const MAX_SINGLE_DOC_SIZE = 500000; // 500KB safe threshold (Firestore limit is 1,048,576 bytes)

          if (jsonLen <= MAX_SINGLE_DOC_SIZE) {
            // Fits comfortably in a single document
            await setDoc(doc(db, 'records_cache', job.projectId), {
              records: recordsToSave,
              chunked: false,
              totalRecords: recordsToSave.length,
              hasPendingSheetMutation: job.hasPendingSheetMutation,
              lastUpdated: Date.now(),
              updatedBy: operatorName || user?.email || 'operator'
            });
          } else {
            // Dataset is large: chunk into top-level records_cache/{projectId}__chunk_{i} documents
            // (permitted by match /records_cache/{projectId} rules) AND write chunks BEFORE parent doc!
            const targetChunkBytes = 350000; // ~350KB per chunk
            const estimatedChunkCount = Math.max(2, Math.ceil(jsonLen / targetChunkBytes));
            const chunkSize = Math.max(10, Math.ceil(recordsToSave.length / estimatedChunkCount));

            const chunks: LandRecord[][] = [];
            for (let i = 0; i < recordsToSave.length; i += chunkSize) {
              chunks.push(recordsToSave.slice(i, i + chunkSize));
            }

            // 1. Write all chunk documents FIRST so onSnapshot on the parent document never reads stale chunks
            await Promise.all(
              chunks.map((chunkRecords, i) =>
                setDoc(doc(db, 'records_cache', `${job.projectId}__chunk_${i}`), {
                  projectId: job.projectId,
                  chunkIndex: i,
                  records: chunkRecords,
                  lastUpdated: Date.now()
                })
              )
            );

            // 2. Save metadata doc in root collection last
            await setDoc(doc(db, 'records_cache', job.projectId), {
              records: chunks[0] || [],
              chunked: true,
              totalChunks: chunks.length,
              totalRecords: recordsToSave.length,
              hasPendingSheetMutation: job.hasPendingSheetMutation,
              lastUpdated: Date.now(),
              updatedBy: operatorName || user?.email || 'operator'
            });
          }
          lastLocalCacheWriteRef.current = Date.now();
          console.log("Records cache updated in Firestore successfully for project:", job.projectId);
        } catch (err) {
          console.error("Gagal menyimpan cache ke Firestore:", err);
        }

        if (pendingFirestoreCacheWriteRef.current) {
          currentJob = pendingFirestoreCacheWriteRef.current;
          pendingFirestoreCacheWriteRef.current = null;
        }
      }
    } finally {
      firestoreCacheWritingRef.current = false;
    }
  };

  // Helper to load realistic Indonesian dummy compensation records for testing & demo
  const handleLoadDemoData = (targetProjectId?: string) => {
    const projId = targetProjectId || activeProjectId;
    const proj = projects.find(p => p.id === projId);
    const projName = proj?.name || 'JALUR TRANSMISI';

    const demoRecords: LandRecord[] = [
      createMockRecord("DEMO-001", "Budi Santoso", "Sukamaju", "SPAN-1 (T.01 - T.02)", "001", "350", "Lengkap", "Selesai", "APPROVED", "Semua berkas dan hasil ukur valid BPN"),
      createMockRecord("DEMO-002", "Siti Rahmawati", "Sukamaju", "SPAN-1 (T.01 - T.02)", "002", "420", "Sebagian", "Belum", "PENDING", "Menunggu tanda tangan Surat Kuasa Waris"),
      createMockRecord("DEMO-003", "Ahmad Fauzi", "Sukamaju", "SPAN-1 (T.01 - T.02)", "003", "180", "Belum", "Belum", "PENDING", "Belum mengumpulkan fotokopi KTP dan SPPT PBB"),
      createMockRecord("DEMO-004", "Dewi Lestari", "Kebondalem", "SPAN-2 (T.02 - T.03)", "004", "510", "Lengkap", "Selesai", "APPROVED", "Terverifikasi siap pembayaran kompensasi tahap 1"),
      createMockRecord("DEMO-005", "Hendra Wijaya", "Kebondalem", "SPAN-2 (T.02 - T.03)", "005", "640", "Sebagian", "Selesai", "REJECTED", "Perbedaan nama antara KTP dan Sertipikat Hak Milik"),
      createMockRecord("DEMO-006", "Slamet Riyadi", "Kebondalem", "SPAN-2 (T.02 - T.03)", "006", "290", "Lengkap", "Selesai", "APPROVED", "Validasi alas hak Letter C oleh Kepala Desa selesai"),
      createMockRecord("DEMO-007", "Sri Wahyuni", "Jatisari", "SPAN-3 (T.03 - T.04)", "007", "475", "Sebagian", "Belum", "PENDING", "Menunggu inventarisasi ulang jumlah tegakan pohon sengon"),
      createMockRecord("DEMO-008", "Supriyadi", "Jatisari", "SPAN-3 (T.03 - T.04)", "008", "820", "Lengkap", "Selesai", "APPROVED", "Bangunan rumah tinggal dan tanah telah dinilai tim KJPP")
    ];

    setRecords(demoRecords);
    try {
      localStorage.setItem(`project_ventura_records_cache_${projId}`, JSON.stringify(demoRecords));
    } catch (e) {
      console.warn("localStorage quota exceeded:", e);
    }
    saveRecordsToFirestoreCache(projId, demoRecords);

    setSyncFeedback({
      type: 'success',
      message: `🧪 Mode Demo: Data Dummy (${demoRecords.length} bidang) berhasil dimuat untuk ${projName}!`,
      timestamp: Date.now()
    });
  };

  const handleClearProjectRecords = (targetProjectId?: string) => {
    const projId = targetProjectId || activeProjectId;
    const proj = projects.find(p => p.id === projId);
    setRecords([]);
    try {
      localStorage.removeItem(`project_ventura_records_cache_${projId}`);
    } catch (e) {}
    saveRecordsToFirestoreCache(projId, []);
    setSyncFeedback({
      type: 'success',
      message: `Semua data bidang pada jalur "${proj?.name || projId}" telah dibersihkan.`,
      timestamp: Date.now()
    });
  };

  // Connect and load/create project-specific Google Drive/Spreadsheet
  const loadProjectData = useCallback(async (
    accessToken: string, 
    projectId: string, 
    options?: { isManualSync?: boolean; forceDirectSheet?: boolean }
  ) => {
    setIsLoadingData(true);
    setDataError(null);
    try {
      const activeProj = projects.find(p => p.id === projectId);
      if (!activeProj) throw new Error("Proyek tidak ditemukan.");

      // Immediately scope records to this projectId's local cache (or empty array) so previous jalur records never bleed while syncing
      const cached = localStorage.getItem(`project_ventura_records_cache_${projectId}`);
      let hasLoadedLocal = false;
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed)) {
            setRecords(parsed);
            if (parsed.length > 0) {
              hasLoadedLocal = true;
            }
          } else {
            setRecords([]);
          }
        } catch (e) {
          console.warn("Gagal membaca cache lokal:", e);
          setRecords([]);
        }
      } else {
        setRecords([]);
      }

      if (!accessToken || accessToken === 'GUEST_BYPASS' || accessToken === 'IFRAME_OPERATOR_BYPASS' || accessToken === 'null' || accessToken === 'undefined' || accessToken.trim() === '') {
        setIsLiveGoogleConnected(false);
        setSpreadsheetId(activeProj.spreadsheetId || 'guest_bypass');
        setProjectUploadsFolderId(activeProj.uploadsFolderId || 'guest_bypass');
        setSheetNameInfo(activeProj.spreadsheetId ? `${activeProj.name} (Sinkron Cloud / ID Spreadsheet Terhubung)` : `${activeProj.name} (Mode Tim Lapangan / Cloud Firestore)`);

        // 2. Fetch from Firestore cloud cache FIRST (so live Merge, Split, Delete, and Field Edits are NEVER overwritten by stale read-only CSV!)
        try {
          const cacheDocSnap = await getDoc(doc(db, 'records_cache', projectId));
          const cloudRecords = await fetchRecordsFromFirestoreCache(projectId);
          if (cloudRecords.length > 0 || cacheDocSnap.exists()) {
            const sortedCloud = [...cloudRecords].sort(compareLandRecords);
            setRecords(sortedCloud);
            try {
              localStorage.setItem(`project_ventura_records_cache_${projectId}`, JSON.stringify(sortedCloud));
            } catch (e) {}
            if (options?.isManualSync) {
              setSyncFeedback({
                type: 'success',
                message: `Data terbaru dimuat dari Database Cloud Firestore (${sortedCloud.length} bidang). Hubungkan Google OAuth jika ingin menyinkronkan langsung dengan Google Sheets.`,
                timestamp: Date.now()
              });
            }
            if (cloudRecords.length > 0 || !activeProj.publicCsvUrl) {
              return; // Successfully got up-to-date real data (including intentionally emptied 0-record state) from Firestore!
            }
          }
        } catch (fsErr) {
          console.warn("Gagal mengambil cache data dari Firestore:", fsErr);
        }

        // 3. Only if Firestore cache is empty, try to fetch from public CSV URL if configured
        if (!hasLoadedLocal && activeProj.publicCsvUrl) {
          try {
            console.log("Fetching public CSV URL:", activeProj.publicCsvUrl);
            const csvText = await fetchPublicCsvContent(activeProj.publicCsvUrl);
            const csvRows = parseCSV(csvText);
            
            // Accept csvRows.length >= 1 so a spreadsheet with ONLY the header row (0 data rows) is valid!
            if (csvRows.length >= 1) {
              const dataRows = csvRows.slice(1);
              const parsedRecords = dataRows
                .map((row, rawIdx) => ({ row, rawIdx }))
                .filter(({ row }) => row && row.length > 0 && row.some(cell => cell && String(cell).trim() !== '') && String(row[0]).trim().toUpperCase() !== 'CODE' && String(row[1]).trim().toUpperCase() !== 'DESA')
                .map(({ row, rawIdx }) => {
                  const record = rowToRecord(row, rawIdx, csvRows[0]);
                  record.rowNumber = rawIdx + 2;
                  if (!record.CODE || record.CODE.trim() === '') {
                    const cleanDesa = (record.DESA || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    const cleanSpan = (record.SPAN || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    const cleanNobid = (record.NOBID || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    if (cleanDesa && cleanSpan && cleanNobid) {
                      record.CODE = `${cleanDesa}_${cleanSpan}_${cleanNobid}`;
                    } else {
                      record.CODE = `BIDANG_${rawIdx + 2}`;
                    }
                  }
                  return record;
                });
              
              const sorted = [...parsedRecords].sort(compareLandRecords);
              setRecords(sorted);
              setSheetNameInfo(`${activeProj.name} (Web Publish CSV)`);
              
              try {
                localStorage.setItem(`project_ventura_records_cache_${projectId}`, JSON.stringify(sorted));
              } catch (storageError) {
                console.warn("localStorage quota exceeded, unable to cache records locally:", storageError);
              }
              saveRecordsToFirestoreCache(projectId, sorted, false);
              if (options?.isManualSync) {
                setSyncFeedback({
                  type: 'success',
                  message: sorted.length > 0
                    ? `Berhasil memuat ${sorted.length} data bidang dari Web Publish CSV Google Sheet (${activeProj.name}).`
                    : `Spreadsheet terhubung (${activeProj.name}) saat ini kosong (0 bidang / hanya baris header). Silakan mulai input data baru.`,
                  timestamp: Date.now()
                });
              }
              return;
            }
          } catch (csvErr: any) {
            console.warn("Tautan Publik CSV tidak dapat diakses langsung, mengalihkan ke cache lokal/cloud:", csvErr);
          }
        }

        // 4. If we didn't get from Firestore, local storage, or CSV, only use default mocks if no custom spreadsheet/CSV is configured
        if (!hasLoadedLocal) {
          if (projectId === 'proj-1' && !activeProj.spreadsheetId && !activeProj.publicCsvUrl) {
            const mockList: LandRecord[] = [
              createMockRecord("VT-001", "Budi Santoso", "Sukamaju", "SPAN-1", "015", "250", "Lengkap", "Selesai", "APPROVED", "Semua berkas sudah valid"),
              createMockRecord("VT-002", "Siti Rahmawati", "Sukamaju", "SPAN-1", "016", "410", "Sebagian", "Belum", "PENDING", "Menunggu Surat Kuasa ditandatangani"),
              createMockRecord("VT-003", "Ahmad Fauzi", "Sukamaju", "SPAN-2", "017", "180", "Belum", "Belum", "PENDING", "Belum ada berkas fisik"),
              createMockRecord("VT-004", "Dewi Lestari", "Jatisari", "SPAN-3", "005", "320", "Lengkap", "Selesai", "APPROVED", "Validasi BPN sesuai"),
              createMockRecord("VT-005", "Hendra Wijaya", "Jatisari", "SPAN-3", "006", "550", "Sebagian", "Selesai", "REJECTED", "Nama di sertifikat beda dengan KTP, belum ada Surat Keterangan Beda Nama")
            ];
            setRecords(mockList);
          } else {
            setRecords([]);
          }
        }
        return;
      }
      
      let folderId = activeProj.folderId ? extractDriveFolderId(activeProj.folderId) : null;
      let sheetId = activeProj.spreadsheetId ? extractDriveFolderId(activeProj.spreadsheetId) : null;
      let uploadsFolderId = activeProj.uploadsFolderId ? extractDriveFolderId(activeProj.uploadsFolderId) : null;
      
      // Execute setup & fetch with a 35-second maximum timeout
      const syncPromise = (async () => {
        // Fetch cached Firestore records FIRST so we know if this project already has shared data
        let cachedCount = records.length;
        let existingCacheList: LandRecord[] = [];
        let hasPendingSheetMutation = false;
        try {
          const cacheDocSnap = await getDoc(doc(db, 'records_cache', projectId));
          if (cacheDocSnap.exists() && cacheDocSnap.data()?.hasPendingSheetMutation) {
            hasPendingSheetMutation = true;
          }
          existingCacheList = await fetchRecordsFromFirestoreCache(projectId);
          if (existingCacheList.length > 0) {
            cachedCount = existingCacheList.length;
            if (existingCacheList.some(r => r._needsSheetSync)) {
              hasPendingSheetMutation = true;
            }
          }
        } catch (cErr) {
          console.warn("Could not retrieve cached count for integrity check:", cErr);
        }

        if (existingCacheList.length === 0) {
          try {
            const local = localStorage.getItem(`project_ventura_records_cache_${projectId}`);
            if (local) {
              const parsed = JSON.parse(local);
              if (Array.isArray(parsed) && parsed.length > 0) {
                existingCacheList = parsed;
                cachedCount = existingCacheList.length;
                if (existingCacheList.some((r: LandRecord) => r._needsSheetSync)) {
                  hasPendingSheetMutation = true;
                }
              }
            }
          } catch (e) {}
        }

        // Only auto-create Drive structure if sheetId is completely missing AND project has no existing cloud/CSV data,
        // or if folderId/uploadsFolderId are missing (without EVER overwriting an existing sheetId!)
        if (!folderId || !sheetId || !uploadsFolderId) {
          // If sheetId is missing but cloud cache or publicCsvUrl already exists, do NOT create an empty spreadsheet in another user's Drive!
          if (!sheetId && (existingCacheList.length > 0 || activeProj.publicCsvUrl)) {
            throw new Error("Menggunakan data sinkronisasi Cloud / CSV karena Spreadsheet utama berada di akun pemilik database.");
          }
          const setup = await setupProjectDriveStructure(accessToken, activeProj.name);
          folderId = folderId || setup.folderId;
          sheetId = sheetId || setup.spreadsheetId;
          uploadsFolderId = uploadsFolderId || setup.uploadsFolderId;
          
          // Save back to projects state and localStorage
          const updatedProjects = projects.map(p => {
            if (p.id === projectId) {
              return { ...p, folderId, spreadsheetId: sheetId, uploadsFolderId };
            }
            return p;
          });
          setProjects(updatedProjects);
          localStorage.setItem('project_ventura_projects', JSON.stringify(updatedProjects));
          saveProjectsToCloud(updatedProjects);
        }
        
        setSpreadsheetId(sheetId);
        setProjectUploadsFolderId(uploadsFolderId);

        // If Firestore/localStorage has pending mutations (e.g. Merge, Split, Delete, or offline edits),
        // push them directly to Google Spreadsheet FIRST so the Spreadsheet is updated rather than overwriting our changes!
        if (hasPendingSheetMutation && existingCacheList.length > 0 && !options?.forceDirectSheet) {
          try {
            const syncedList = await overwriteSpreadsheetRecords(accessToken, sheetId, existingCacheList);
            await saveRecordsToFirestoreCache(projectId, syncedList, false);
            existingCacheList = syncedList;
            cachedCount = syncedList.length;
            hasPendingSheetMutation = false;
          } catch (pushErr) {
            console.warn("Auto-push pending mutations to Google Sheets failed, keeping cache:", pushErr);
          }
        }

        setCachedRecordsForDiff(existingCacheList);

        // Fetch all rows with integrity audit
        const items = await fetchSpreadsheetRecords(accessToken, sheetId, {
          projectId,
          cachedFirestoreCount: cachedCount,
          onIntegrityCheck: (log) => {
            setIntegrityStatus(log);
            setIsIntegrityDismissed(false);
            saveIntegrityLog({
              ...log,
              timestamp: Date.now(),
              message: log.message || `[Audit Integritas] ${activeProj.name || projectId}: ${log.status}`
            });
          }
        });
        return { items, folderId, sheetId, uploadsFolderId, existingCacheList, hasPendingSheetMutation };
      })();

      const timeoutPromise = new Promise<never>((_, reject) => 
        setTimeout(() => reject(new Error('Koneksi Google Drive/Sheets timeout (35 detik). Mengalihkan ke data cadangan...')), 35000)
      );

      const { items, existingCacheList, hasPendingSheetMutation } = await Promise.race([syncPromise, timeoutPromise]);

      const sortedItems = [...items].sort(compareLandRecords);
      setSpreadsheetRecordsForDiff(sortedItems);

      // If there are still unpushed mutations in existingCacheList, preserve existingCacheList in UI state!
      if (hasPendingSheetMutation && existingCacheList.length > 0 && !options?.forceDirectSheet) {
        const sortedCache = [...existingCacheList].sort(compareLandRecords);
        setRecords(sortedCache);
        setIsLiveGoogleConnected(true);
        setSheetNameInfo(activeProj.name);
        return;
      }

      // Guard: if the connected sheet returned 0 rows (e.g. an empty sheet created by a secondary account)
      // while Firestore cache or Public CSV actually has data for this jalur, fall back to the populated data!
      if (sortedItems.length === 0 && !options?.forceDirectSheet) {
        if (existingCacheList.length > 0) {
          const sortedCache = [...existingCacheList].sort(compareLandRecords);
          setRecords(sortedCache);
          setSheetNameInfo(`${activeProj.name} (Sinkron Cloud Firestore)`);
          return;
        }
        if (activeProj.publicCsvUrl) {
          try {
            const csvText = await fetchPublicCsvContent(activeProj.publicCsvUrl);
            const csvRows = parseCSV(csvText);
            if (csvRows.length > 1) {
              const dataRows = csvRows.slice(1);
              const parsedRecords = dataRows
                .map((row, rawIdx) => ({ row, rawIdx }))
                .filter(({ row }) => row && row.length > 0 && row.some(cell => cell && String(cell).trim() !== '') && String(row[0]).trim().toUpperCase() !== 'CODE' && String(row[1]).trim().toUpperCase() !== 'DESA')
                .map(({ row, rawIdx }) => {
                  const record = rowToRecord(row, rawIdx, csvRows[0]);
                  record.rowNumber = rawIdx + 2;
                  if (!record.CODE || record.CODE.trim() === '') {
                    const cleanDesa = (record.DESA || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    const cleanSpan = (record.SPAN || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    const cleanNobid = (record.NOBID || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                    record.CODE = (cleanDesa && cleanSpan && cleanNobid) ? `${cleanDesa}_${cleanSpan}_${cleanNobid}` : `BIDANG_${rawIdx + 2}`;
                  }
                  return record;
                });
              if (parsedRecords.length > 0) {
                const sortedCsv = [...parsedRecords].sort(compareLandRecords);
                setRecords(sortedCsv);
                saveRecordsToFirestoreCache(projectId, sortedCsv, false);
                setSheetNameInfo(`${activeProj.name} (Web Publish CSV)`);
                return;
              }
            }
          } catch (e) {}
        }
      }

      setRecords(sortedItems);
      setIsLiveGoogleConnected(true);
      
      // Cache records in localStorage safely
      try {
        localStorage.setItem(`project_ventura_records_cache_${projectId}`, JSON.stringify(sortedItems));
      } catch (storageError) {
        console.warn("localStorage quota exceeded, unable to cache records locally:", storageError);
      }

      // Always keep Firestore cache synced with Google Sheets when there are no pending local mutations
      // so other accounts/emails logging in can immediately view the full Daftar Nominatif!
      if (!hasPendingSheetMutation || options?.isManualSync) {
        saveRecordsToFirestoreCache(projectId, sortedItems, false);
      }
      setSheetNameInfo(activeProj.name);
      
      if (options?.isManualSync) {
        setSyncFeedback({
          type: 'success',
          message: sortedItems.length > 0
            ? `✅ Sinkronisasi Master Berhasil! ${sortedItems.length} baris data berhasil dimuat langsung dari Google Spreadsheet.`
            : `✅ Sinkronisasi Master Berhasil! Google Spreadsheet saat ini kosong (0 data / hanya baris header). Silakan mulai input data baru.`,
          timestamp: Date.now()
        });
      }
    } catch (err: any) {
      console.warn("Gagal sinkronisasi langsung dengan Google Sheets, mengaktifkan mode cadangan:", err?.message || err);
      setIsLiveGoogleConnected(false);
      
      let loadedFromFallback = false;
      let fallbackCount = 0;
      const activeProj = projects.find(p => p.id === projectId);

      // 1. Try Firestore Cache (Most up-to-date shared cloud cache)
      try {
        const cacheDocSnap = await getDoc(doc(db, 'records_cache', projectId));
        const cloudRecords = await fetchRecordsFromFirestoreCache(projectId);
        if (cloudRecords.length > 0 || cacheDocSnap.exists()) {
          setRecords(cloudRecords);
          fallbackCount = cloudRecords.length;
          if (cloudRecords.length > 0 || !activeProj?.publicCsvUrl) {
            loadedFromFallback = true;
          }
        }
      } catch (fsErr) {
        console.warn("Gagal memuat dari Firestore cache:", fsErr);
      }

      // 2. Try LocalStorage Cache
      if (!loadedFromFallback) {
        const cached = localStorage.getItem(`project_ventura_records_cache_${projectId}`);
        if (cached) {
          try {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) {
              setRecords(parsed);
              fallbackCount = parsed.length;
              if (parsed.length > 0 || !activeProj?.publicCsvUrl) {
                loadedFromFallback = true;
              }
            }
          } catch (e) {
            console.warn("Gagal memuat dari LocalStorage cache:", e);
          }
        }
      }

      // 3. Try Public CSV URL if configured (accepts header-only CSV with 0 data rows!)
      if (!loadedFromFallback && activeProj?.publicCsvUrl) {
        try {
          const csvText = await fetchPublicCsvContent(activeProj.publicCsvUrl);
          const csvRows = parseCSV(csvText);
          if (csvRows.length >= 1) {
            const dataRows = csvRows.slice(1);
            const parsedRecords = dataRows
              .map((row, rawIdx) => ({ row, rawIdx }))
              .filter(({ row }) => row && row.length > 0 && row.some(cell => cell && String(cell).trim() !== '') && String(row[0]).trim().toUpperCase() !== 'CODE' && String(row[1]).trim().toUpperCase() !== 'DESA')
              .map(({ row, rawIdx }) => {
                const record = rowToRecord(row, rawIdx, csvRows[0]);
                record.rowNumber = rawIdx + 2;
                if (!record.CODE || record.CODE.trim() === '') {
                  const cleanDesa = (record.DESA || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                  const cleanSpan = (record.SPAN || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                  const cleanNobid = (record.NOBID || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
                  if (cleanDesa && cleanSpan && cleanNobid) {
                    record.CODE = `${cleanDesa}_${cleanSpan}_${cleanNobid}`;
                  } else {
                    record.CODE = `BIDANG_${rawIdx + 2}`;
                  }
                }
                return record;
              });
            const sorted = [...parsedRecords].sort(compareLandRecords);
            setRecords(sorted);
            fallbackCount = sorted.length;
            loadedFromFallback = true;
          }
        } catch (csvErr) {
          console.warn("Gagal memuat dari Public CSV URL:", csvErr);
        }
      }

      // 4. Even if Firestore, LocalStorage, and CSV all had 0 rows (e.g. a brand-new or cleared header-only sheet),
      // initialize an empty record list [] rather than locking the entire Dashboard with dataError!
      if (!loadedFromFallback) {
        setRecords([]);
        fallbackCount = 0;
        loadedFromFallback = true;
      }

      const isAuthIssue = err?.isAuthError || 
        err?.code === 'UNAUTHENTICATED' || 
        String(err?.message || '').includes('Token') || 
        String(err?.message || '').includes('OAuth') ||
        String(err?.message || '').includes('401') ||
        String(err?.message || '').includes('invalid authentication credentials') ||
        String(err?.message || '').includes('Google Drive terputus') ||
        String(err?.message || '').includes('Failed to fetch');

      const isPermissionIssue = err?.isPermissionError ||
        err?.code === 'PERMISSION_DENIED' ||
        String(err?.message || '').toLowerCase().includes('caller does not have permission') ||
        String(err?.message || '').includes('403');

      setSheetNameInfo(`${activeProj?.name || ''} (Cadangan Cloud Firestore)`);
      // Never set blocking dataError here so the Dashboard and Menus remain accessible!
      setDataError(null);

      if (isPermissionIssue) {
        setSyncFeedback({
          type: 'warning',
          message: `Mode Cadangan Cloud Aktif (${fallbackCount} bidang). Akun Google saat ini belum memiliki akses langsung ke Google Spreadsheet tersebut ("The caller does not have permission"). Pastikan email Anda sudah diberi akses Editor pada file Spreadsheet atau klik "Perbarui Sesi Google".`,
          timestamp: Date.now()
        });
      } else if (isAuthIssue) {
        setSyncFeedback({
          type: 'warning',
          message: `Mode Cadangan Cloud Aktif (${fallbackCount} bidang). Sesi Google Sheets kedaluwarsa/belum terhubung. Klik tombol 'Perbarui Sesi Google' jika ingin menyinkronkan langsung ke Master Spreadsheet.`,
          timestamp: Date.now()
        });
      } else {
        setSyncFeedback({
          type: 'warning',
          message: `Mode Cadangan Cloud Aktif (${fallbackCount} bidang). Gagal terhubung langsung ke Google Sheets (${err?.message || 'Koneksi terputus'}).`,
          timestamp: Date.now()
        });
      }
    } finally {
      setIsLoadingData(false);
    }
  }, [projects]);

  // Sync when token/projectId becomes available
  useEffect(() => {
    if (activeProjectId && role) {
      const activeToken = token || 'GUEST_BYPASS';
      loadProjectData(activeToken, activeProjectId).catch(() => {});
    }
  }, [token, activeProjectId, role, loadProjectData]);

  // Re-sync button handler with automated auth refresh
  const handleManualSync = async (forceReauth = false) => {
    if (!activeProjectId) return;
    setIsLoadingData(true);
    setSyncFeedback({
      type: 'info',
      message: 'Sedang menghubungkan ke Google Sheets & menyinkronkan data terbaru...',
      timestamp: Date.now()
    });

    // If user is in GUEST mode, sync directly from public CSV or cloud cache without Google OAuth
    if (role === 'GUEST') {
      try {
        await loadProjectData('GUEST_BYPASS', activeProjectId, { isManualSync: true });
        setSyncFeedback({
          type: 'success',
          message: 'Data proyek berhasil dimuat ulang untuk Mode Tamu.',
          timestamp: Date.now()
        });
      } catch (guestErr: any) {
        console.warn("Guest sync issue:", guestErr);
      } finally {
        setIsLoadingData(false);
      }
      return;
    }

    let currentToken = token;

    // If user explicitly requested reauth or if current token is missing / guest bypass
    if (forceReauth || !currentToken || currentToken === 'GUEST_BYPASS' || currentToken === 'null') {
      try {
        const freshToken = await handleRefreshGoogleAuth();
        if (freshToken) {
          currentToken = freshToken;
        }
      } catch (authErr: any) {
        console.warn("Autentikasi Google dibatalkan atau gagal:", authErr);
        setSyncFeedback({
          type: 'warning',
          message: 'Otentikasi Google tidak selesai. Menggunakan data cadangan cloud.',
          timestamp: Date.now()
        });
      }
    }

    try {
      const activeToken = currentToken || 'GUEST_BYPASS';
      await loadProjectData(activeToken, activeProjectId, { isManualSync: true });
    } catch (err: any) {
      console.error("Manual sync failed:", err);
      
      const isAuthIssue = err?.isAuthError || 
        err?.code === 'UNAUTHENTICATED' || 
        String(err?.message || '').includes('Token') || 
        String(err?.message || '').includes('OAuth') ||
        String(err?.message || '').includes('401') ||
        String(err?.message || '').includes('invalid authentication credentials') ||
        String(err?.message || '').includes('Google Drive terputus') ||
        String(err?.message || '').includes('Failed to fetch');

      // If failed with auth issue and we haven't prompted reauth yet, prompt once if user gesture is active
      if (isAuthIssue && !forceReauth) {
        const hasUserGesture = typeof navigator !== 'undefined' && 'userActivation' in navigator 
          ? navigator.userActivation.isActive 
          : true;
        if (hasUserGesture) {
          try {
            const freshToken = await handleRefreshGoogleAuth();
            if (freshToken) {
              await loadProjectData(freshToken, activeProjectId, { isManualSync: true });
              return;
            }
          } catch (reauthErr: any) {
            console.warn("Penyegaran otentikasi Google dilewati/dibatalkan:", reauthErr?.message || reauthErr);
          }
        }
      }
    } finally {
      setIsLoadingData(false);
    }
  };

  // Diff comparison modal handlers for Admin
  const handleOpenDiffModal = async () => {
    let sheetList = spreadsheetRecordsForDiff;
    if (sheetList.length === 0 && records.length > 0) {
      sheetList = records;
      setSpreadsheetRecordsForDiff(records);
    }
    let cacheList = cachedRecordsForDiff;
    if (cacheList.length === 0) {
      try {
        cacheList = await fetchRecordsFromFirestoreCache(activeProjectId);
      } catch (e) {
        console.warn("Could not retrieve cache from Firestore:", e);
      }
      if (cacheList.length === 0) {
        try {
          const local = localStorage.getItem(`project_ventura_records_cache_${activeProjectId}`);
          if (local) {
            const parsed = JSON.parse(local);
            if (Array.isArray(parsed)) cacheList = parsed;
          }
        } catch (e) {}
      }
      setCachedRecordsForDiff(cacheList);
    }
    setIsDiffModalOpen(true);
  };

  const handleApplySpreadsheetData = async () => {
    setIsApplyingDiffDecision(true);
    try {
      const sorted = [...(spreadsheetRecordsForDiff.length > 0 ? spreadsheetRecordsForDiff : records)].sort(compareLandRecords);
      setRecords(sorted);
      try {
        localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sorted));
      } catch (e) {
        console.warn("localStorage quota exceeded:", e);
      }
      await saveRecordsToFirestoreCache(activeProjectId, sorted);
      if (integrityStatus) {
        setIntegrityStatus({
          ...integrityStatus,
          status: 'CONSISTENT',
          cacheCount: sorted.length,
          spreadsheetCount: sorted.length,
          difference: 0,
          message: `[Log Integritas Data] Sinkron: Data diselaraskan dengan Google Spreadsheet (${sorted.length} baris).`
        });
      }
      setIsIntegrityDismissed(true);
      setIsDiffModalOpen(false);
      setSyncFeedback({
        type: 'success',
        message: `✅ Berhasil menerapkan ${sorted.length} baris data dari Google Spreadsheet (Master)! Cache telah diperbarui.`,
        timestamp: Date.now()
      });
      logActivity(
        'SYNC-MASTER',
        'UPDATE',
        `Admin menyelaraskan ${sorted.length} baris data dari Google Spreadsheet (Master) ke Firestore Cache.`
      );
    } catch (err: any) {
      alert("Gagal menerapkan data spreadsheet: " + (err?.message || err));
    } finally {
      setIsApplyingDiffDecision(false);
    }
  };

  const handleApplyCacheData = async () => {
    setIsApplyingDiffDecision(true);
    try {
      const sorted = [...cachedRecordsForDiff].sort(compareLandRecords).map((r, idx) => ({
        ...r,
        rowNumber: idx + 2
      }));
      setRecords(sorted);
      try {
        localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sorted));
      } catch (e) {}

      const targetSpreadsheetId = spreadsheetId && spreadsheetId !== 'guest_bypass'
        ? spreadsheetId
        : projects.find(p => p.id === activeProjectId)?.spreadsheetId;

      if (targetSpreadsheetId && targetSpreadsheetId !== 'guest_bypass' && token && token !== 'GUEST_BYPASS') {
        await executeWithAuthRetry(async (activeAuthToken) => {
          await overwriteSpreadsheetRecords(activeAuthToken, targetSpreadsheetId, sorted);
        });
        await saveRecordsToFirestoreCache(activeProjectId, sorted, false);
      } else {
        await saveRecordsToFirestoreCache(activeProjectId, sorted, true);
      }

      setIsIntegrityDismissed(true);
      setIsDiffModalOpen(false);
      setSyncFeedback({
        type: 'success',
        message: `✅ Data Cache (${sorted.length} baris) berhasil diterapkan dan disinkronkan ke Google Spreadsheet!`,
        timestamp: Date.now()
      });
      logActivity(
        'RESOLVE-CACHE',
        'UPDATE',
        `Admin menerapkan data dari Cache Firestore (${sorted.length} baris) ke Google Spreadsheet.`
      );
    } catch (err: any) {
      setSyncFeedback({
        type: 'error',
        message: `Gagal menerapkan data cache: ${err?.message || err}`,
        timestamp: Date.now()
      });
    } finally {
      setIsApplyingDiffDecision(false);
    }
  };

  // State & Handler to push field edits directly into Google Sheets master
  const [isPushingFieldEdits, setIsPushingFieldEdits] = useState(false);
  const pendingFieldEditsCount = useMemo(() => {
    return records.filter(r => r._needsSheetSync).length;
  }, [records]);

  const handlePushFieldEditsToSpreadsheet = async () => {
    const targetSpreadsheetId = spreadsheetId && spreadsheetId !== 'guest_bypass'
      ? spreadsheetId
      : projects.find(p => p.id === activeProjectId)?.spreadsheetId;

    if (!targetSpreadsheetId || targetSpreadsheetId === 'guest_bypass') {
      setSyncFeedback({
        type: 'error',
        message: 'ID Spreadsheet proyek belum disetel. Periksa pengaturan proyek.',
        timestamp: Date.now()
      });
      return;
    }

    const pending = records.filter(r => r._needsSheetSync);
    if (pending.length === 0) {
      setSyncFeedback({
        type: 'info',
        message: 'Semua data bidang sudah tersinkronisasi dengan master Google Spreadsheet.',
        timestamp: Date.now()
      });
      return;
    }

    setIsPushingFieldEdits(true);
    try {
      await executeWithAuthRetry(async (activeAuthToken) => {
        const sortedCurrent = [...records].sort(compareLandRecords);
        const synced = await overwriteSpreadsheetRecords(activeAuthToken, targetSpreadsheetId, sortedCurrent);
        const finalSorted = [...synced].sort(compareLandRecords);
        setRecords(finalSorted);
        try {
          localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(finalSorted));
        } catch (e) {}
        await saveRecordsToFirestoreCache(activeProjectId, finalSorted, false);
      });

      setSyncFeedback({
        type: 'success',
        message: `✅ Berhasil menyinkronkan seluruh perubahan (${pending.length} mutasi/editan) ke Google Spreadsheet master!`,
        timestamp: Date.now()
      });
    } catch (err: any) {
      setSyncFeedback({
        type: 'error',
        message: `Gagal menyinkronkan ke spreadsheet: ${err?.message || err}`,
        timestamp: Date.now()
      });
    } finally {
      setIsPushingFieldEdits(false);
    }
  };

  // Helper to log activities in LocalStorage and Firestore
  const logActivity = async (
    recordCode: string,
    actionType: 'CREATE' | 'UPDATE' | 'UPLOAD' | 'QC',
    details: string
  ) => {
    const activeProj = projects.find(p => p.id === activeProjectId);
    const storedOp = typeof window !== 'undefined' ? localStorage.getItem('project_ventura_operator_name') : null;
    const opName = (storedOp && storedOp.trim()) || operatorName || (user?.displayName) || (user?.email ? user.email.split('@')[0] : 'Operator');
    const uEmail = user?.email || (role === 'ADMIN' ? 'admin@pln.co.id' : 'operator@pln.co.id');
    
    await saveActivityLog({
      projectId: activeProjectId,
      projectName: activeProj?.name || 'Unknown Project',
      timestamp: Date.now(),
      userEmail: uEmail,
      operatorName: opName,
      userRole: role || 'GUEST',
      actionType,
      recordCode,
      details
    });
  };

  // Helper to execute operations with automatic token expiry detection & seamless refresh
  const executeWithAuthRetry = async <T,>(operation: (authToken: string) => Promise<T>): Promise<T> => {
    let currentToken = token;
    if (!currentToken || currentToken === 'GUEST_BYPASS') {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem('project_ventura_oauth_token') : null;
      if (stored) {
        currentToken = stored;
        setToken(stored);
      }
    }

    if (!currentToken || currentToken === 'GUEST_BYPASS') {
      const freshToken = await handleRefreshGoogleAuth();
      if (!freshToken) throw new Error('Otentikasi Google diperlukan untuk menyimpan ke Google Sheets.');
      currentToken = freshToken;
    }

    try {
      return await operation(currentToken);
    } catch (err: any) {
      const errStr = String(err?.message || err);
      const isAuthIssue = err?.isAuthError || 
        err?.code === 'UNAUTHENTICATED' || 
        errStr.includes('Token Expired') ||
        errStr.includes('invalid authentication credentials') ||
        errStr.includes('OAuth 2') ||
        errStr.includes('UNAUTHENTICATED') ||
        errStr.includes('Google Drive terputus');

      if (isAuthIssue) {
        const hasUserGesture = typeof navigator !== 'undefined' && 'userActivation' in navigator 
          ? navigator.userActivation.isActive 
          : false;
        if (hasUserGesture) {
          console.warn("OAuth token expired during operation, prompting auto-refresh...");
          try {
            const freshToken = await handleRefreshGoogleAuth();
            if (freshToken) {
              return await operation(freshToken);
            }
          } catch (reauthErr: any) {
            console.warn("Penyegaran token saat operasi dibatalkan atau diblokir:", reauthErr?.message || reauthErr);
          }
        }
      }
      throw err;
    }
  };

  // Helper to ensure atomic record verification and prevent row drop or duplicate
  const verifyAndMergeRecords = (
    fetchedRecords: LandRecord[],
    targetRecord: LandRecord
  ): LandRecord[] => {
    const compactedTarget: LandRecord = {
      ...targetRecord,
      plants: compactPlantsArray(targetRecord.plants),
      buildings: compactBuildingsArray(targetRecord.buildings)
    };
    const cleanList: LandRecord[] = [];
    const seenIds = new Set<string>();
    const seenCodes = new Set<string>();

    const targetCodeKey = (compactedTarget.CODE || '').trim().toUpperCase();
    const targetIdKey = (compactedTarget.ID_UNIK || '').trim();
    let foundTarget = false;

    for (const r of fetchedRecords) {
      const codeKey = (r.CODE || '').trim().toUpperCase();
      const idKey = (r.ID_UNIK || '').trim();
      if (codeKey && seenCodes.has(codeKey)) continue;
      if (idKey && seenIds.has(idKey)) continue;
      if (codeKey) seenCodes.add(codeKey);
      if (idKey) seenIds.add(idKey);

      const isTargetMatch =
        (targetIdKey && idKey && idKey === targetIdKey) ||
        (targetCodeKey && codeKey && codeKey === targetCodeKey);

      if (isTargetMatch && !foundTarget) {
        foundTarget = true;
        cleanList.push({
          ...r,
          ...compactedTarget,
          rowNumber: compactedTarget.rowNumber || r.rowNumber,
          plants: compactedTarget.plants,
          buildings: compactedTarget.buildings
        });
      } else {
        cleanList.push({
          ...r,
          plants: compactPlantsArray(r.plants),
          buildings: compactBuildingsArray(r.buildings)
        });
      }
    }

    if (!foundTarget) {
      cleanList.push(compactedTarget);
    }

    return cleanList;
  };

  // Callback to add/update a record in the sheet
  const handleSaveRecord = async (rawRecord: LandRecord, isEdit: boolean, originalRecord?: LandRecord | null) => {
    if (isOperatorLocked && operatorLockedProjectId && activeProjectId !== operatorLockedProjectId) {
      throw new Error('Izin Ditolak: Akun operator Anda dikunci hanya untuk jalur proyek yang teregister.');
    }

    // Always compact plants and buildings left so deleted slots never leave empty gaps
    const record: LandRecord = {
      ...rawRecord,
      plants: compactPlantsArray(rawRecord.plants),
      buildings: compactBuildingsArray(rawRecord.buildings)
    };

    // Check if we have an active or restorable token
    let activeToken = token;
    if (!activeToken || activeToken === 'GUEST_BYPASS') {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem('project_ventura_oauth_token') : null;
      if (stored && stored !== 'GUEST_BYPASS') {
        activeToken = stored;
        setToken(stored);
      }
    }

    const targetSpreadsheetId = (spreadsheetId && spreadsheetId !== 'guest_bypass') 
      ? spreadsheetId 
      : projects.find(p => p.id === activeProjectId)?.spreadsheetId;

    const isOfflineOrGuest =
      !activeToken ||
      activeToken === 'GUEST_BYPASS' ||
      activeToken === 'IFRAME_OPERATOR_BYPASS' ||
      !targetSpreadsheetId ||
      targetSpreadsheetId === 'guest_bypass';

    // 1. Optimistic update immediately so data ALWAYS persists ("nyantol" langsung)
    // Match strictly ONE record by unique identity (never overwrite a neighbor record via colliding rowNumber!)
    const targetCode = (record.CODE || '').trim().toUpperCase();
    const origCode = (originalRecord?.CODE || '').trim().toUpperCase();
    const origId = (originalRecord?.ID_UNIK || record.ID_UNIK || '').trim();
    const origRow = originalRecord?.rowNumber || record.rowNumber;
    const origDesa = (originalRecord?.DESA || '').trim().toUpperCase();
    const origSpan = (originalRecord?.SPAN || '').trim().toUpperCase();
    const origNobid = (originalRecord?.NOBID || '').trim().toUpperCase();

    // Safeguard: FormInput cannot delete uploaded Drive links (only DocUpload can via handleUpdateRecord).
    // If live record already has non-empty LINK_* / DRIVE_FOLDER_ID, never let an empty string from a stale form overwrite it!
    const PROTECTED_LINK_KEYS: (keyof LandRecord)[] = [
      'LINK_KTP', 'LINK_KK', 'LINK_ALAS_HAK', 'LINK_PERALIHAN_HAK',
      'LINK_JUAL_BELI', 'LINK_KETERANGAN_WARIS', 'LINK_KUASA_WARIS', 'LINK_SURAT_KUASA',
      'LINK_KET_BEDA_NAMA', 'LINK_WAKAF', 'LINK_KLAIM_TANAMAN', 'LINK_KLAIM_BANGUNAN',
      'LINK_DOKUMEN_LAIN', 'LINK_DOKUMENTASI_BIDANG', 'LINK_DOKUMENTASI_BIDANG_2',
      'LINK_DOKUMENTASI_BIDANG_3', 'LINK_DOKUMENTASI_BIDANG_4', 'LINK_WAJAH_PEMILIK',
      'DRIVE_FOLDER_ID'
    ];

    let updatedList: LandRecord[];
    if (isEdit) {
      let matchIdx = -1;
      if (origId) {
        matchIdx = records.findIndex(r => (r.ID_UNIK || '').trim() === origId);
      }
      if (matchIdx === -1 && origCode) {
        matchIdx = records.findIndex(r => (r.CODE || '').trim().toUpperCase() === origCode);
      }
      if (matchIdx === -1 && origDesa && origSpan && origNobid) {
        matchIdx = records.findIndex(
          r =>
            (r.DESA || '').trim().toUpperCase() === origDesa &&
            (r.SPAN || '').trim().toUpperCase() === origSpan &&
            (r.NOBID || '').trim().toUpperCase() === origNobid
        );
      }
      if (matchIdx === -1 && targetCode) {
        matchIdx = records.findIndex(r => (r.CODE || '').trim().toUpperCase() === targetCode);
      }

      if (matchIdx !== -1) {
        const existingRec = records[matchIdx];
        for (const k of PROTECTED_LINK_KEYS) {
          if (!String((record as any)[k] || '').trim() && String((existingRec as any)[k] || '').trim()) {
            (record as any)[k] = (existingRec as any)[k];
          }
        }
        updatedList = records.map((r, idx) => {
          if (idx !== matchIdx) return r;
          return {
            ...r,
            ...record,
            plants: record.plants,
            buildings: record.buildings,
            rowNumber: r.rowNumber || record.rowNumber || origRow,
            ID_UNIK: r.ID_UNIK || origId || record.ID_UNIK,
            _lastModified: Date.now(),
            _needsSheetSync: isOfflineOrGuest
          };
        });
      } else {
        updatedList = [...records, {
          ...record,
          rowNumber: record.rowNumber || origRow,
          ID_UNIK: record.ID_UNIK || origId || `ID-${(record.CODE || 'REC').replace(/[\s-]/g, '_')}`,
          _lastModified: Date.now(),
          _needsSheetSync: isOfflineOrGuest
        }];
      }
    } else {
      const maxExistingRow = records.reduce((max, r) => Math.max(max, r.rowNumber || 0), records.length + 1);
      const newRecordWithRow = {
        ...record,
        rowNumber: maxExistingRow + 1,
        ID_UNIK: record.ID_UNIK || `LOCAL_${Date.now()}`,
        _lastModified: Date.now(),
        _needsSheetSync: isOfflineOrGuest
      };
      updatedList = [...records, newRecordWithRow];
    }

    const sortedRecords = [...updatedList].sort(compareLandRecords);
    setRecords(sortedRecords);
    try {
      localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sortedRecords));
    } catch (e) {
      console.warn("Gagal menyimpan ke cache lokal:", e);
    }

    // 2. Synchronize to Google Spreadsheet if connected (FAST PATH: 1-row write + instant local merge + async Firestore sync)
    if (!isOfflineOrGuest && targetSpreadsheetId) {
      try {
        await executeWithAuthRetry(async (activeAuthToken) => {
          const saved = await saveRecordToSpreadsheet(activeAuthToken, targetSpreadsheetId, record, isEdit, records, originalRecord);
          const verifiedRecords = verifyAndMergeRecords(sortedRecords, {
            ...saved,
            _lastModified: Date.now(),
            _needsSheetSync: false
          });
          const sortedVerified = [...verifiedRecords].sort(compareLandRecords);
          setRecords(sortedVerified);
          try {
            localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sortedVerified));
          } catch (e) {}
          // Sync Firestore cache in background without blocking the Save button spinner (Sheets already confirmed 200 OK!)
          void saveRecordsToFirestoreCache(activeProjectId, sortedVerified, false);
        });
        setSyncFeedback({
          type: 'success',
          message: `✅ Berhasil disimpan ke Google Spreadsheet (${record.CODE}). Data telah tersinkronisasi penuh.`,
          timestamp: Date.now()
        });
      } catch (sheetErr: any) {
        console.warn("Sinkronisasi Google Spreadsheet tertunda:", sheetErr);
        // CRITICAL: Flag hasPendingSheetMutation = true so next sync pushes this record TO Sheets instead of letting Sheets wipe it!
        const flaggedRecords = sortedRecords.map(r =>
          (r.ID_UNIK && record.ID_UNIK && r.ID_UNIK === record.ID_UNIK) ||
          (r.CODE && record.CODE && r.CODE.toUpperCase() === record.CODE.toUpperCase())
            ? { ...r, _needsSheetSync: true }
            : r
        );
        setRecords(flaggedRecords);
        try {
          localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(flaggedRecords));
        } catch (e) {}
        await saveRecordsToFirestoreCache(activeProjectId, flaggedRecords, true);
        setSyncFeedback({
          type: 'warning',
          message: `⚠️ Data (${record.CODE}) tersimpan di Cloud Firestore, namun gagal menulis ke Google Sheets (${sheetErr?.message || 'Cek izin Editor Spreadsheet'}). Akan otomatis disinkronkan saat Admin/Editor menyinkronkan.`,
          timestamp: Date.now()
        });
      }
    } else {
      await saveRecordsToFirestoreCache(activeProjectId, sortedRecords, isOfflineOrGuest);
      setSyncFeedback({
        type: 'success',
        message: `✅ Berhasil disimpan (${record.CODE}). Data tersimpan aman di Database Cloud Firestore & Cache Lokal.`,
        timestamp: Date.now()
      });
    }
    
    // Calculate log details
    let logType: 'CREATE' | 'UPDATE' = isEdit ? 'UPDATE' : 'CREATE';
    let logDetails = '';
    
    if (!isEdit) {
      logDetails = `Menambahkan data lahan baru dengan CODE: ${record.CODE} (Nama: ${record.NAMA || '-'})`;
    } else {
      const originalRecord = records.find(r => r.CODE === record.CODE);
      if (originalRecord) {
        const changedFields: string[] = [];
        const fieldsToCompare = [
          { label: 'Nama Pemilik', key: 'NAMA' },
          { label: 'NIK Pemilik', key: 'NIK' },
          { label: 'Desa', key: 'DESA' },
          { label: 'Span', key: 'SPAN' },
          { label: 'No. Bidang', key: 'NOBID' },
          { label: 'Luas Lahan', key: 'LUAS' },
          { label: 'Progres Pemberkasan', key: 'PROGRES_PEMBERKASAN' },
          { label: 'Progres Trabas', key: 'PROGRES_UPLOAD_TRABAS' }
        ] as const;

        fieldsToCompare.forEach(({ label, key }) => {
          if (record[key] !== originalRecord[key]) {
            changedFields.push(`${label} ("${originalRecord[key] || ''}" ➔ "${record[key] || ''}")`);
          }
        });

        if (changedFields.length > 0) {
          logDetails = `Mengubah data lahan CODE: ${record.CODE} pada bagian: ${changedFields.join(', ')}`;
        } else {
          logDetails = `Memperbarui data lahan CODE: ${record.CODE}`;
        }
      } else {
        logDetails = `Mengubah data lahan CODE: ${record.CODE}`;
      }
    }

    // Save log asynchronously
    logActivity(record.CODE, logType, logDetails);
  };

  // Callback to update a record (e.g. after adding file links or admin QC)
  const handleUpdateRecord = async (updatedRecord: LandRecord) => {
    if (isOperatorLocked && operatorLockedProjectId && activeProjectId !== operatorLockedProjectId) {
      throw new Error('Izin Ditolak: Akun operator Anda dikunci hanya untuk jalur proyek yang teregister.');
    }

    if (!spreadsheetId) {
      throw new Error('ID Spreadsheet proyek belum disetel. Periksa konfigurasi di menu Pengaturan.');
    }

    const originalRecord = records.find(r => r.CODE === updatedRecord.CODE);
    let actionType: 'CREATE' | 'UPDATE' | 'UPLOAD' | 'QC' = 'UPDATE';
    let details = `Mengubah data lahan dengan CODE: ${updatedRecord.CODE}`;

    if (originalRecord) {
      // Check if QC status changed
      if (updatedRecord.QC_STATUS !== originalRecord.QC_STATUS) {
        actionType = 'QC';
        details = `Melakukan verifikasi QC untuk CODE: ${updatedRecord.CODE} dengan status: ${updatedRecord.QC_STATUS || 'PENDING'}`;
        if (updatedRecord.QC_NOTES) {
          details += ` (Catatan: "${updatedRecord.QC_NOTES}")`;
        }
      }
      // Check if file upload links changed
      else {
        const fileFields = [
          { name: 'KTP', field: 'LINK_KTP' },
          { name: 'Kartu Keluarga', field: 'LINK_KK' },
          { name: 'Alas Hak', field: 'LINK_ALAS_HAK' },
          { name: 'Surat Kuasa', field: 'LINK_SURAT_KUASA' },
          { name: 'Peralihan Hak', field: 'LINK_PERALIHAN_HAK' },
          { name: 'Keterangan Waris', field: 'LINK_KETERANGAN_WARIS' },
          { name: 'Kuasa Waris', field: 'LINK_KUASA_WARIS' },
          { name: 'Klaim Tanaman', field: 'LINK_KLAIM_TANAMAN' },
          { name: 'Klaim Bangunan', field: 'LINK_KLAIM_BANGUNAN' },
          { name: 'Beda Nama', field: 'LINK_KET_BEDA_NAMA' },
          { name: 'Akta Jual Beli', field: 'LINK_JUAL_BELI' },
          { name: 'Wakaf', field: 'LINK_WAKAF' },
          { name: 'Lainnya', field: 'LINK_DOKUMEN_LAIN' },
          { name: 'Foto Bidang 1', field: 'LINK_DOKUMENTASI_BIDANG' },
          { name: 'Foto Bidang 2', field: 'LINK_DOKUMENTASI_BIDANG_2' },
          { name: 'Foto Bidang 3', field: 'LINK_DOKUMENTASI_BIDANG_3' },
          { name: 'Foto Bidang 4', field: 'LINK_DOKUMENTASI_BIDANG_4' },
          { name: 'Foto Wajah Pemilik', field: 'LINK_WAJAH_PEMILIK' }
        ] as const;

        const uploadedFields: string[] = [];
        const deletedFields: string[] = [];

        fileFields.forEach(({ name, field }) => {
          if (updatedRecord[field] && !originalRecord[field]) {
            uploadedFields.push(name);
          } else if (!updatedRecord[field] && originalRecord[field]) {
            deletedFields.push(name);
          }
        });

        if (uploadedFields.length > 0 || deletedFields.length > 0) {
          actionType = 'UPLOAD';
          const parts: string[] = [];
          if (uploadedFields.length > 0) {
            parts.push(`Mengunggah berkas ${uploadedFields.join(', ')}`);
          }
          if (deletedFields.length > 0) {
            parts.push(`Menghapus berkas ${deletedFields.join(', ')}`);
          }
          details = `${parts.join(' dan ')} untuk CODE: ${updatedRecord.CODE}`;
        } else {
          // General field edits
          const changedFields: string[] = [];
          const fieldsToCompare = [
            { label: 'Nama Pemilik', key: 'NAMA' },
            { label: 'NIK Pemilik', key: 'NIK' },
            { label: 'Desa', key: 'DESA' },
            { label: 'Span', key: 'SPAN' },
            { label: 'No. Bidang', key: 'NOBID' },
            { label: 'Luas Lahan', key: 'LUAS' },
            { label: 'Progres Pemberkasan', key: 'PROGRES_PEMBERKASAN' },
            { label: 'Progres Trabas', key: 'PROGRES_UPLOAD_TRABAS' }
          ] as const;

          fieldsToCompare.forEach(({ label, key }) => {
            if (updatedRecord[key] !== originalRecord[key]) {
              changedFields.push(`${label} ("${originalRecord[key] || ''}" ➔ "${updatedRecord[key] || ''}")`);
            }
          });

          if (changedFields.length > 0) {
            details = `Mengubah data lahan CODE: ${updatedRecord.CODE} pada bagian: ${changedFields.join(', ')}`;
          } else {
            details = `Memperbarui data lahan CODE: ${updatedRecord.CODE}`;
          }
        }
      }
    }

    let activeToken = token;
    if (!activeToken || activeToken === 'GUEST_BYPASS') {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem('project_ventura_oauth_token') : null;
      if (stored && stored !== 'GUEST_BYPASS') {
        activeToken = stored;
        setToken(stored);
      }
    }

    const targetSpreadsheetId = (spreadsheetId && spreadsheetId !== 'guest_bypass') 
      ? spreadsheetId 
      : projects.find(p => p.id === activeProjectId)?.spreadsheetId;

    const isOfflineOrGuest =
      !activeToken ||
      activeToken === 'GUEST_BYPASS' ||
      activeToken === 'IFRAME_OPERATOR_BYPASS' ||
      !targetSpreadsheetId ||
      targetSpreadsheetId === 'guest_bypass';

    // 1. Optimistically update local state & cache immediately
    updatedRecord.plants = compactPlantsArray(updatedRecord.plants);
    updatedRecord.buildings = compactBuildingsArray(updatedRecord.buildings);

    const origId = (updatedRecord.ID_UNIK || '').trim();
    const targetCode = (updatedRecord.CODE || '').trim().toUpperCase();

    let matchIdx = -1;
    if (origId) {
      matchIdx = records.findIndex(r => (r.ID_UNIK || '').trim() === origId);
    }
    if (matchIdx === -1 && targetCode) {
      matchIdx = records.findIndex(r => (r.CODE || '').trim().toUpperCase() === targetCode);
    }
    if (matchIdx === -1 && updatedRecord.DESA && updatedRecord.SPAN && updatedRecord.NOBID) {
      const uDesa = updatedRecord.DESA.trim().toUpperCase();
      const uSpan = updatedRecord.SPAN.trim().toUpperCase();
      const uNobid = updatedRecord.NOBID.trim().toUpperCase();
      matchIdx = records.findIndex(
        r =>
          (r.DESA || '').trim().toUpperCase() === uDesa &&
          (r.SPAN || '').trim().toUpperCase() === uSpan &&
          (r.NOBID || '').trim().toUpperCase() === uNobid
      );
    }

    const updatedList =
      matchIdx !== -1
        ? records.map((r, idx) =>
            idx === matchIdx
              ? { ...r, ...updatedRecord, rowNumber: r.rowNumber || updatedRecord.rowNumber, _lastModified: Date.now(), _needsSheetSync: isOfflineOrGuest }
              : r
          )
        : [
            ...records,
            { ...updatedRecord, _lastModified: Date.now(), _needsSheetSync: isOfflineOrGuest }
          ];
    const sortedRefreshed = [...updatedList].sort(compareLandRecords);
    setRecords(sortedRefreshed);
    try {
      localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sortedRefreshed));
    } catch (e) {}

    // 2. Synchronize to Google Spreadsheet if connected (FAST PATH: 1-row write + instant local merge + async Firestore sync)
    if (!isOfflineOrGuest && targetSpreadsheetId) {
      try {
        await executeWithAuthRetry(async (activeAuthToken) => {
          const saved = await saveRecordToSpreadsheet(activeAuthToken, targetSpreadsheetId, updatedRecord, true, records, originalRecord);
          const verified = verifyAndMergeRecords(sortedRefreshed, {
            ...saved,
            _lastModified: Date.now(),
            _needsSheetSync: false
          });
          const finalSorted = [...verified].sort(compareLandRecords);
          setRecords(finalSorted);
          try {
            localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(finalSorted));
          } catch (e) {}
          void saveRecordsToFirestoreCache(activeProjectId, finalSorted, false);
        });
        setSyncFeedback({
          type: 'success',
          message: `✅ Perubahan & tautan berkas berhasil disimpan ke Google Spreadsheet (${updatedRecord.CODE}).`,
          timestamp: Date.now()
        });
      } catch (sheetErr: any) {
        console.warn("Sinkronisasi update spreadsheet tertunda:", sheetErr);
        // CRITICAL: Flag hasPendingSheetMutation = true so links in Firestore are NEVER overwritten by stale Spreadsheet on next sync!
        const flaggedRefreshed = sortedRefreshed.map(r =>
          (origId && r.ID_UNIK === origId) ||
          (targetCode && (r.CODE || '').trim().toUpperCase() === targetCode)
            ? { ...r, _needsSheetSync: true }
            : r
        );
        setRecords(flaggedRefreshed);
        try {
          localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(flaggedRefreshed));
        } catch (e) {}
        await saveRecordsToFirestoreCache(activeProjectId, flaggedRefreshed, true);
        setSyncFeedback({
          type: 'warning',
          message: `⚠️ Tautan berkas (${updatedRecord.CODE}) tersimpan di Cloud Firestore, namun Google Sheets menolak pembaruan (${sheetErr?.message || 'Pastikan akun Google memiliki izin Editor pada Spreadsheet'}). Otomatis tersinkron saat Admin/Editor melakukan Sync.`,
          timestamp: Date.now()
        });
      }
    } else {
      await saveRecordsToFirestoreCache(activeProjectId, sortedRefreshed, isOfflineOrGuest);
      setSyncFeedback({
        type: 'success',
        message: `✅ Perubahan berhasil disimpan (${updatedRecord.CODE}).`,
        timestamp: Date.now()
      });
    }

    // Save log asynchronously
    logActivity(updatedRecord.CODE, actionType, details);
  };

  // Handle Batch Update of Records (e.g. from Merge / Gabung Bidang, Split / Pecah Bidang, or Delete / Hapus Bidang)
  const handleBatchUpdateRecords = async (newRecords: LandRecord[], logDetails: string) => {
    let activeToken = token;
    if (!activeToken || activeToken === 'GUEST_BYPASS' || activeToken === 'IFRAME_OPERATOR_BYPASS') {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem('project_ventura_oauth_token') : null;
      if (stored && stored !== 'GUEST_BYPASS' && stored !== 'IFRAME_OPERATOR_BYPASS') {
        activeToken = stored;
        setToken(stored);
      }
    }

    const targetSpreadsheetId = (spreadsheetId && spreadsheetId !== 'guest_bypass')
      ? spreadsheetId
      : projects.find(p => p.id === activeProjectId)?.spreadsheetId;

    const isOfflineOrGuest =
      !activeToken ||
      activeToken === 'GUEST_BYPASS' ||
      activeToken === 'IFRAME_OPERATOR_BYPASS' ||
      !targetSpreadsheetId ||
      targetSpreadsheetId === 'guest_bypass';

    // Sort and assign clean sequential rowNumber (idx + 2)
    const sorted = [...newRecords].sort(compareLandRecords).map((r, idx) => ({
      ...r,
      rowNumber: idx + 2,
      _lastModified: Date.now(),
      _needsSheetSync: isOfflineOrGuest ? true : Boolean(r._needsSheetSync)
    }));

    setRecords(sorted);

    // 1. Update localStorage cache immediately
    try {
      localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(sorted));
    } catch (e) {
      console.warn("localStorage quota exceeded:", e);
    }

    // 2. Save to Firestore cloud cache (mark hasPendingSheetMutation = true until Google Sheets confirms write)
    try {
      await saveRecordsToFirestoreCache(activeProjectId, sorted, true);
    } catch (e) {
      console.warn("Gagal menyimpan cache Firestore:", e);
    }

    // 3. Synchronize full table (including re-indexed n-1 / +N parcels and cleared trailing rows) to Google Spreadsheet
    let sheetSynced = false;
    let sheetErrorMsg = '';
    if (!isOfflineOrGuest && targetSpreadsheetId) {
      try {
        await executeWithAuthRetry(async (activeAuthToken) => {
          const syncedRecords = await overwriteSpreadsheetRecords(activeAuthToken, targetSpreadsheetId, sorted);
          const finalSorted = [...syncedRecords].sort(compareLandRecords).map((r, idx) => ({
            ...r,
            rowNumber: idx + 2,
            _needsSheetSync: false
          }));
          setRecords(finalSorted);
          setSpreadsheetRecordsForDiff(finalSorted);
          setCachedRecordsForDiff(finalSorted);
          try {
            localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(finalSorted));
          } catch (e) {}
          await saveRecordsToFirestoreCache(activeProjectId, finalSorted, false);
          sheetSynced = true;
        });
      } catch (sheetErr: any) {
        console.warn("Sinkronisasi mutasi bidang ke Google Spreadsheet tertunda:", sheetErr);
        sheetErrorMsg = sheetErr?.message || 'Koneksi Google Sheets terputus';
        // Ensure records are flagged so they auto-sync to Google Sheets on next connection
        const flagged = sorted.map(r => ({ ...r, _needsSheetSync: true }));
        setRecords(flagged);
        try {
          localStorage.setItem(`project_ventura_records_cache_${activeProjectId}`, JSON.stringify(flagged));
        } catch (e) {}
        await saveRecordsToFirestoreCache(activeProjectId, flagged, true);
      }
    }

    // 4. Log Activity
    logActivity('MUTASI_BIDANG', 'UPDATE', logDetails);

    // 5. Update integrity status if active
    if (integrityStatus) {
      setIntegrityStatus({
        ...integrityStatus,
        status: sheetSynced ? 'CONSISTENT' : integrityStatus.status,
        cacheCount: sorted.length,
        spreadsheetCount: sheetSynced ? sorted.length : integrityStatus.spreadsheetCount,
        difference: sheetSynced ? 0 : Math.abs(sorted.length - integrityStatus.spreadsheetCount),
        message: `[Mutasi Bidang Sukses] ${logDetails} (Total: ${sorted.length} bidang).`
      });
    }

    // 6. Toast Feedback
    if (sheetSynced) {
      setSyncFeedback({
        type: 'success',
        message: `✅ Berhasil & Tersinkron ke Database + Google Spreadsheet: ${logDetails}`,
        timestamp: Date.now()
      });
    } else if (sheetErrorMsg) {
      setSyncFeedback({
        type: 'warning',
        message: `✅ Tersimpan di Database Cloud Firestore (${sorted.length} bidang): ${logDetails}. Sinkron ke Google Spreadsheet akan dilanjutkan otomatis saat sesi Google terhubung (${sheetErrorMsg}).`,
        timestamp: Date.now()
      });
    } else {
      setSyncFeedback({
        type: 'success',
        message: `✅ Berhasil disimpan ke Database Cloud Firestore (${sorted.length} bidang): ${logDetails}`,
        timestamp: Date.now()
      });
    }
  };

  // Handle Delete Record (Admin Only)
  const handleDeleteRecord = async (targetRecord: LandRecord, adjustNextParcels: boolean = true) => {
    if (role !== 'ADMIN') {
      setSyncFeedback({
        type: 'error',
        message: 'Akses Ditolak: Hanya akun dengan peran Administrator (ADMIN) yang diizinkan untuk menghapus data bidang.',
        timestamp: Date.now()
      });
      return;
    }

    const { updatedRecords, logSummary } = executeDeleteParcel(records, {
      targetRecord,
      adjustNextParcels
    });

    if (selectedRecordForEdit && isSameRecord(selectedRecordForEdit, targetRecord)) {
      setSelectedRecordForEdit(null);
    }

    await handleBatchUpdateRecords(updatedRecords, logSummary);
  };

  // Handle Registered Operator Verification
  const handleVerifyOperator = (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);

    const userLower = operatorLoginUsername.trim().toLowerCase();
    const passTrimmed = operatorLoginPassword.trim();

    if (!userLower || !passTrimmed) {
      setPinError('Nama pengguna dan sandi/PIN wajib diisi.');
      return;
    }

    // 1. Check for built-in Admin login
    if (userLower === 'agung763' || userLower === 'admin') {
      if (passTrimmed === rolePins.ADMIN || passTrimmed === 'djancok123') {
        resetSessionLoginTimestamp();
        setRole('ADMIN');
        setOperatorName('agung763');
        localStorage.setItem('project_ventura_role', 'ADMIN');
        localStorage.setItem('project_ventura_operator_name', 'agung763');
        
        setIsOperatorLocked(false);
        setOperatorLockedProjectId('');
        localStorage.removeItem('project_ventura_operator_locked');
        localStorage.removeItem('project_ventura_operator_locked_project_id');

        setOperatorLoginUsername('');
        setOperatorLoginPassword('');
        setActiveMenu('dashboard');
        console.log("Admin logged in successfully!");
        return;
      } else {
        setPinError('Sandi PIN Administrator salah.');
        return;
      }
    }

    // 2. Otherwise look in registered operators list
    const matchedOp = operators.find(op => op.username === userLower);

    if (!matchedOp) {
      setPinError('Akun tidak ditemukan. Periksa nama pengguna atau hubungi Admin.');
      return;
    }

    if (matchedOp.password !== passTrimmed) {
      setPinError('Sandi/PIN salah. Hubungi Administrator.');
      return;
    }

    // Success! Log them in
    resetSessionLoginTimestamp();
    const opDesas =
      matchedOp.role === 'ADMIN'
        ? []
        : Array.isArray(matchedOp.assignedDesas)
        ? matchedOp.assignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean)
        : [];
    setRole(matchedOp.role);
    setOperatorName(matchedOp.name);
    setActiveOperatorUsername(matchedOp.username);
    setOperatorAssignedDesas(opDesas);
    localStorage.setItem('project_ventura_role', matchedOp.role);
    localStorage.setItem('project_ventura_operator_name', matchedOp.name);
    localStorage.setItem('project_ventura_operator_username', matchedOp.username);
    localStorage.setItem('project_ventura_operator_assigned_desas', JSON.stringify(opDesas));

    // If restricted to 1 project path
    if (matchedOp.projectId && matchedOp.projectId !== 'all') {
      setIsOperatorLocked(true);
      setOperatorLockedProjectId(matchedOp.projectId);
      setActiveProjectId(matchedOp.projectId);
      localStorage.setItem('project_ventura_operator_locked', 'true');
      localStorage.setItem('project_ventura_operator_locked_project_id', matchedOp.projectId);
      localStorage.setItem('project_ventura_active_project_id', matchedOp.projectId);
    } else {
      setIsOperatorLocked(false);
      setOperatorLockedProjectId('');
      localStorage.removeItem('project_ventura_operator_locked');
      localStorage.removeItem('project_ventura_operator_locked_project_id');
    }

    // Clear login fields
    setOperatorLoginUsername('');
    setOperatorLoginPassword('');
    setActiveMenu('dashboard');
    console.log(`Operator "${matchedOp.name}" successfully logged in with role ${matchedOp.role}`);
  };

  // Handle Role Verification (Legacy PIN approach)
  const handleVerifyRole = (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);

    const trimmedName = operatorName.trim();
    if (loginRole !== 'GUEST' && !trimmedName) {
      setPinError('Nama Petugas Lapangan / Operator wajib diisi untuk pelacakan perubahan data.');
      return;
    }

    // Save final trimmed name to localStorage
    const finalOperatorName = trimmedName || 'Tamu Kontraktor';
    setOperatorName(finalOperatorName);
    localStorage.setItem('project_ventura_operator_name', finalOperatorName);

    const isBypass = localStorage.getItem('project_ventura_guest_bypass') === 'true';

    if (loginRole === 'GUEST') {
      // Guest doesn't need strict PIN or can use tamu123
      if (pinInput && pinInput !== rolePins.GUEST) {
        setPinError('PIN Tamu salah. Masukkan "tamu123" atau biarkan kosong.');
        return;
      }
      resetSessionLoginTimestamp();
      setRole('GUEST');
      localStorage.setItem('project_ventura_role', 'GUEST');
      setActiveMenu('dashboard');
      setPinInput('');
      return;
    }

    if (isBypass) {
      setPinError(`Peran ${loginRole} memerlukan akses penuh Google Drive & Google Sheets. Silakan kembali ke halaman utama dan hubungkan akun Google Anda.`);
      return;
    }

    const expectedPin = rolePins[loginRole];
    if (pinInput === expectedPin) {
      resetSessionLoginTimestamp();
      setRole(loginRole);
      localStorage.setItem('project_ventura_role', loginRole);
      setPinInput('');
      setActiveMenu('dashboard');
    } else {
      setPinError(`PIN untuk peran ${loginRole} salah.`);
    }
  };

  // Switch role action (returns to role selection screen)
  const handleSwitchRole = () => {
    void markPresenceOffline();
    setRole(null);
    setActiveSessions([]);
    setIsOnlineUsersPopoverOpen(false);
    setOperatorName('');
    setActiveOperatorUsername('');
    setOperatorAssignedDesas([]);
    setIsOperatorLocked(false);
    setOperatorLockedProjectId('');
    localStorage.removeItem('project_ventura_role');
    localStorage.removeItem('project_ventura_operator_name');
    localStorage.removeItem('project_ventura_operator_username');
    localStorage.removeItem('project_ventura_operator_assigned_desas');
    localStorage.removeItem('project_ventura_operator_locked');
    localStorage.removeItem('project_ventura_operator_locked_project_id');
  };

  // Keep active operator's assignedDesas synced live whenever operators load/update from Firestore
  useEffect(() => {
    if (!activeOperatorUsername || operators.length === 0) return;
    const match = operators.find(op => op.username.toLowerCase() === activeOperatorUsername.toLowerCase());
    if (!match) return;
    const latestDesas =
      match.role === 'ADMIN'
        ? []
        : Array.isArray(match.assignedDesas)
        ? match.assignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean)
        : [];
    const currentKey = operatorAssignedDesas.join('|');
    const latestKey = latestDesas.join('|');
    if (currentKey !== latestKey) {
      setOperatorAssignedDesas(latestDesas);
      try {
        localStorage.setItem('project_ventura_operator_assigned_desas', JSON.stringify(latestDesas));
      } catch {}
    }
  }, [operators, activeOperatorUsername, operatorAssignedDesas]);

  // Available unique villages (Desa) in the active project (for Admin Operator assignment UI)
  const availableDesasInActiveProject = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      const d = (r.DESA || '').trim().toUpperCase();
      if (d) set.add(d);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }, [records]);

  // Opsi A: Strict per-Desa record scoping for restricted FIELD / QC operators (ADMIN always sees all villages)
  const normalizedAssignedDesas = useMemo(
    () => (role === 'ADMIN' ? [] : operatorAssignedDesas.map(d => d.trim().toUpperCase()).filter(Boolean)),
    [role, operatorAssignedDesas]
  );

  const scopedRecords = useMemo(() => {
    if (normalizedAssignedDesas.length === 0) return records;
    const allowed = new Set(normalizedAssignedDesas);
    return records.filter(r => allowed.has((r.DESA || '').trim().toUpperCase()));
  }, [records, normalizedAssignedDesas]);

  // FIELD-only QC notifications (Admin does NOT get cluttered with revision notifications!)
  const fieldNotifications = useMemo(() => {
    if (role !== 'FIELD') {
      return { revisions: [] as LandRecord[], readyTrabas: [] as LandRecord[] };
    }
    const revisions = scopedRecords.filter(
      r => r.QC_STATUS === 'REJECTED' || r.QC_STATUS === 'REVOKED'
    );
    const readyTrabas = scopedRecords.filter(
      r =>
        r.QC_STATUS === 'APPROVED' &&
        String(r.PROGRES_UPLOAD_TRABAS || '').trim().toUpperCase() !== 'SUDAH'
    );
    return { revisions, readyTrabas };
  }, [role, scopedRecords]);

  // Role capability helpers:
  // - QC (Verifikator QC lama): tetap bisa buka QC + Edit Lahan
  // - QC_ONLY (QC Baru): semua menu & QC terbuka, HANYA Edit Lahan yang dikunci/dibuang
  const isQcRole = role === 'QC' || role === 'QC_ONLY';
  const canEditLahan = role === 'ADMIN' || role === 'FIELD' || role === 'QC';

  // QC-only notifications (scoped to QC operator's assignedDesas; NOT shown to Admin!)
  const qcNotifications = useMemo(() => {
    if (!isQcRole) {
      return {
        resubmissions: [] as LandRecord[],
        newSubmissions: [] as LandRecord[],
        allIncoming: [] as LandRecord[]
      };
    }
    const incoming = scopedRecords.filter(
      r =>
        String(r.AJUKAN_QC || '').trim().toUpperCase() === 'IYA' &&
        (!r.QC_STATUS || r.QC_STATUS === 'PENDING')
    );
    const resubmissions = incoming.filter(r => Boolean(r.QC_DATE || r.QC_BY));
    const newSubmissions = incoming.filter(r => !r.QC_DATE && !r.QC_BY);
    return {
      resubmissions,
      newSubmissions,
      allIncoming: [...resubmissions, ...newSubmissions]
    };
  }, [isQcRole, scopedRecords]);

  // Guard: QC_ONLY cannot stay on the Input & Edit Lahan route
  useEffect(() => {
    if (role === 'QC_ONLY' && activeMenu === 'input') {
      setActiveMenu('qc');
    }
  }, [role, activeMenu, setActiveMenu]);

  // Guard: Locked Guest (/t/<slug>) stays strictly on that 1 jalur and allowed read-only menus
  useEffect(() => {
    if (role === 'GUEST' && guestLockedProjectId && activeProjectId !== guestLockedProjectId) {
      setActiveProjectId(guestLockedProjectId);
      localStorage.setItem('project_ventura_active_project_id', guestLockedProjectId);
    }
  }, [role, guestLockedProjectId, activeProjectId]);

  useEffect(() => {
    if (role === 'GUEST' && !ALLOWED_GUEST_MENUS.has(activeMenu)) {
      setActiveMenu('dashboard');
    }
  }, [role, activeMenu, setActiveMenu]);

  // Resolve short Guest Link (/t/<slug>) once project configs load
  useEffect(() => {
    if (!pendingGuestSlug) return;
    const slugLower = pendingGuestSlug.toLowerCase();
    const matched = projects.find(
      (p) =>
        (p.guestSlug && String(p.guestSlug).trim().toLowerCase() === slugLower) ||
        String(p.id).trim().toLowerCase() === slugLower
    );

    if (!matched) {
      if (!hasLoadedCloudProjects) return;
      setGuestLinkError(
        `Link Tamu "/t/${pendingGuestSlug}" tidak ditemukan atau kode link sudah diperbarui oleh Admin.`
      );
      setPendingGuestSlug(null);
      return;
    }

    // If an Admin/Operator/QC is already logged in on this browser, keep their role & switch to that jalur
    if (user && token && role && role !== 'GUEST') {
      setActiveProjectId(matched.id);
      localStorage.setItem('project_ventura_active_project_id', matched.id);
      setPendingGuestSlug(null);
      setGuestLinkError(null);
      setSyncFeedback({
        type: 'warning',
        message: `Link Tamu valid untuk jalur ${matched.name}. Anda sedang masuk sebagai ${role}; buka link di Incognito atau Logout untuk melihat tampilan Tamu terkunci.`,
        timestamp: Date.now()
      });
      navigate('/dashboard', { replace: true });
      return;
    }

    // Visitor / Guest: Auto-enter Read-Only Mode Tamu locked strictly to matched.id
    localStorage.setItem('project_ventura_guest_bypass', 'true');
    localStorage.setItem('project_ventura_guest_locked_project_id', matched.id);
    localStorage.setItem('project_ventura_active_project_id', matched.id);
    localStorage.setItem('project_ventura_role', 'GUEST');

    setGuestLockedProjectId(matched.id);
    setActiveProjectId(matched.id);
    setUser({
      uid: 'guest-bypass-user',
      displayName: `Tamu Jalur (${matched.name.slice(0, 32)})`,
      email: 'tamu@projectventura.com',
      photoURL: '',
      emailVerified: true,
    } as any);
    setToken('GUEST_BYPASS');
    setRole('GUEST');
    setGuestLinkError(null);
    setPendingGuestSlug(null);
    navigate('/dashboard', { replace: true });
  }, [pendingGuestSlug, projects, hasLoadedCloudProjects, user, token, role, navigate]);

  const visibleProjectsForSession = useMemo(() => {
    if (isGuestJalurLocked) {
      return projects.filter((p) => p.id === guestLockedProjectId || p.id === activeProjectId);
    }
    return projects;
  }, [isGuestJalurLocked, projects, guestLockedProjectId, activeProjectId]);

  const handleCopyGuestLink = useCallback(
    async (proj: ProjectConfig, regenerate = false) => {
      if (regenerate && !window.confirm(
        `Buat kode link pendek baru untuk jalur "${proj.name}"?\n\nLink tamu lama untuk jalur ini tidak akan berlaku lagi.`
      )) {
        return;
      }

      let slug = !regenerate && proj.guestSlug ? String(proj.guestSlug).trim() : '';
      let nextProjects = projects;
      if (!slug) {
        slug = generateUniqueGuestSlug(projects, proj.id);
        nextProjects = projects.map((p) => (p.id === proj.id ? { ...p, guestSlug: slug } : p));
        setProjects(nextProjects);
        localStorage.setItem('project_ventura_projects', JSON.stringify(nextProjects));
        await saveProjectsToCloud(nextProjects);
      }

      const shortUrl = `${window.location.origin}/t/${slug}`;
      const ok = await copyStringToClipboard(shortUrl);
      setCopiedGuestProjectId(proj.id);
      window.setTimeout(() => {
        setCopiedGuestProjectId((curr) => (curr === proj.id ? null : curr));
      }, 2600);

      setSyncFeedback({
        type: ok ? 'success' : 'warning',
        message: ok
          ? `Link Tamu pendek tersalin: ${shortUrl} (Tamu hanya bisa melihat jalur ${proj.name}).`
          : `Salin manual Link Tamu untuk ${proj.name}: ${shortUrl}`,
        timestamp: Date.now()
      });
    },
    [projects]
  );

  // Admin action: Add new project path
  const handleAddProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;

    const cleanNewFolder = extractDriveFolderId(newProjectFolderId) || null;
    const cleanNewUploadsFolder = extractDriveFolderId(newProjectUploadsFolderId) || null;
    const cleanNewGeojsonFolder = extractDriveFolderId(newProjectGeojsonFolderId) || null;
    const cleanNewResumeUploadsFolder = extractDriveFolderId(newProjectResumeUploadsFolderId) || null;
    const cleanNewAgencyUploadsFolder = extractDriveFolderId(newProjectAgencyLetterUploadsFolderId) || null;
    const cleanNewSpreadsheetId = extractDriveFolderId(newProjectSpreadsheetId) || null;
    const cleanNewResumeSpreadsheetId = extractDriveFolderId(newProjectResumeSpreadsheetId) || null;
    const cleanNewAgencySpreadsheetId = extractDriveFolderId(newProjectAgencyLetterSpreadsheetId) || null;
    const cleanNewAerialCogUrl = newProjectAerialCogUrl.trim() || null;
    const cleanNewAerialCogFileId = extractGoogleDriveFileId(cleanNewAerialCogUrl) || null;
    const cleanNewAerialCogEpsg = newProjectAerialCogEpsg.trim() || null;

    const newProj: ProjectConfig = {
      id: `proj-${Date.now()}`,
      name: newProjectName.trim().toUpperCase(),
      folderId: cleanNewFolder,
      uploadsFolderId: cleanNewUploadsFolder,
      geojsonFolderId: cleanNewGeojsonFolder,
      resumeUploadsFolderId: cleanNewResumeUploadsFolder,
      agencyLetterUploadsFolderId: cleanNewAgencyUploadsFolder,
      // File 1: Data Lahan (267 Kolom)
      spreadsheetId: cleanNewSpreadsheetId,
      publicCsvUrl: newProjectPublicCsvUrl.trim() || null,
      // File 2: Resume Project (36 Kolom)
      resumeSpreadsheetId: cleanNewResumeSpreadsheetId,
      resumePublicCsvUrl: newProjectResumePublicCsvUrl.trim() || null,
      // File 3: Surat Instansi (13 Kolom)
      agencyLetterSpreadsheetId: cleanNewAgencySpreadsheetId,
      agencyLetterPublicCsvUrl: newProjectAgencyLetterPublicCsvUrl.trim() || null,
      // Foto Udara COG (Google Drive)
      aerialCogUrl: cleanNewAerialCogUrl,
      aerialCogFileId: cleanNewAerialCogFileId,
      aerialCogEpsg: cleanNewAerialCogEpsg,
      guestSlug: generateUniqueGuestSlug(projects),
      resumeStages: DEFAULT_RESUME_STAGES
    };

    const updated = [...projects, newProj];
    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
    saveProjectsToCloud(updated);
    if (cleanNewAerialCogFileId && cleanNewAerialCogUrl) {
      void saveAerialCogConfigToCloud(newProj.id, {
        driveUrl: cleanNewAerialCogUrl,
        fileId: cleanNewAerialCogFileId,
        enabled: true,
        opacity: 1,
        epsgOverride: cleanNewAerialCogEpsg || '',
        updatedAt: Date.now(),
        updatedBy: user?.email || ''
      });
    }
    setActiveProjectId(newProj.id);
    localStorage.setItem('project_ventura_active_project_id', newProj.id);
    setSpreadsheetId(newProj.spreadsheetId);
    setProjectUploadsFolderId(newProj.uploadsFolderId);
    setRecords([]); // Immediately clear records so new path starts completely clean

    setSyncFeedback({
      type: 'success',
      message: cleanNewGeojsonFolder
        ? `✨ Jalur proyek baru "${newProj.name}" berhasil ditambahkan! Memulai sinkronisasi otomatis GeoJSON dari Google Drive ke Firestore...`
        : `✨ Jalur proyek baru "${newProj.name}" berhasil ditambahkan! Anda dapat mulai menginput data atau memuat data dummy demo.`,
      timestamp: Date.now()
    });

    // Auto-sync GeoJSON from Google Drive immediately if folder link/ID was provided
    if (cleanNewGeojsonFolder && token && token !== 'GUEST_BYPASS' && token !== 'null') {
      void handleSyncDriveGeoJSON(newProj, cleanNewGeojsonFolder, { silent: true, force: true });
    }
    
    setNewProjectName('');
    setNewProjectFolderId('');
    setNewProjectUploadsFolderId('');
    setNewProjectGeojsonFolderId('');
    setNewProjectResumeUploadsFolderId('');
    setNewProjectAgencyLetterUploadsFolderId('');
    setNewProjectSpreadsheetId('');
    setNewProjectPublicCsvUrl('');
    setNewProjectResumeSpreadsheetId('');
    setNewProjectResumePublicCsvUrl('');
    setNewProjectAgencyLetterSpreadsheetId('');
    setNewProjectAgencyLetterPublicCsvUrl('');
    setNewProjectAerialCogUrl('');
    setNewProjectAerialCogEpsg('');
    setIsAddingProject(false);
  };

  // Admin action: Delete project path
  const handleDeleteProject = (id: string) => {
    if (projects.length <= 1) {
      alert("Harus ada minimal 1 proyek di aplikasi.");
      return;
    }
    if (confirm("Apakah Anda yakin ingin menghapus jalur proyek ini dari daftar aplikasi? (Data di Google Drive/Sheets tidak akan terhapus)")) {
      const updated = projects.filter(p => p.id !== id);
      setProjects(updated);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
      saveProjectsToCloud(updated);
      if (activeProjectId === id) {
        const nextActive = updated[0].id;
        setActiveProjectId(nextActive);
        localStorage.setItem('project_ventura_active_project_id', nextActive);
      }
    }
  };

  // Update Inventory Form PDF config (Header, Footer & Coordinate Projection) per jalur
  // Persists cleanly to BOTH configs/pdf_configs AND configs/projects in Firestore so ALL Google accounts & roles stay synced.
  const handleSaveProjectPdfConfig = async (projectId: string, pdfConfig: InventoryFormPdfConfig) => {
    const targetProj = projects.find(p => p.id === projectId);
    const cleanPdfConfig = sanitizeForFirestore(pdfConfig);
    const normName = (targetProj?.name || '').trim().toUpperCase();

    // Update in-memory cloudPdfConfigs map immediately
    cloudPdfConfigsRef.current = {
      byProjectId: {
        ...cloudPdfConfigsRef.current.byProjectId,
        [projectId]: cleanPdfConfig
      },
      byProjectName: normName
        ? { ...cloudPdfConfigsRef.current.byProjectName, [normName]: cleanPdfConfig }
        : cloudPdfConfigsRef.current.byProjectName
    };

    const updated = projects.map(p =>
      p.id === projectId ? { ...p, inventoryPdfConfig: cleanPdfConfig } : p
    );
    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));

    // 1. Write to dedicated configs/pdf_configs document (immune to projectsList overwrites / Master Sheet sync)
    let savedDedicated = false;
    let cloudErrorMsg = '';
    try {
      await setDoc(
        doc(db, 'configs', 'pdf_configs'),
        sanitizeForFirestore({
          byProjectId: cloudPdfConfigsRef.current.byProjectId,
          byProjectName: cloudPdfConfigsRef.current.byProjectName,
          lastUpdated: Date.now(),
          updatedBy: user?.email || 'unknown'
        }),
        { merge: true }
      );
      savedDedicated = true;
    } catch (err: any) {
      cloudErrorMsg = err?.message || String(err);
      console.error('Gagal menyimpan configs/pdf_configs ke Firestore:', err);
    }

    // 2. Also update configs/projects (now fully sanitized against undefined values)
    const savedProjectsList = await saveProjectsToCloud(updated);

    const projOpt = getCoordinateProjectionOption(cleanPdfConfig.coordinateProjection || 'UTM_49S');
    if (savedDedicated || savedProjectsList) {
      setSyncFeedback({
        type: 'success',
        message: `✅ Pengaturan Kop PDF, Footer & Proyeksi (${projOpt.shortName}) untuk "${targetProj?.name || projectId}" berhasil tersimpan di Firestore & sinkron untuk semua akun.`,
        timestamp: Date.now()
      });
    } else {
      setSyncFeedback({
        type: 'error',
        message: `⚠️ Pengaturan PDF baru tersimpan lokal dan GAGAL ke Firestore (${cloudErrorMsg || 'periksa koneksi internet'}).`,
        timestamp: Date.now()
      });
      alert(`Gagal menyimpan pengaturan Kop PDF ke Firestore Cloud:\n${cloudErrorMsg || 'Periksa koneksi internet Anda.'}\n\nPengaturan belum akan muncul di akun Google lain sampai berhasil tersimpan ke cloud.`);
    }
  };

  // Switch active project path helper
  const handleSwitchProject = (newId: string) => {
    setActiveProjectId(newId);
    localStorage.setItem('project_ventura_active_project_id', newId);
  };

  // Admin action: Save customized PIN codes
  const handleSavePins = (e: React.FormEvent) => {
    e.preventDefault();
    const updatedPins = {
      ADMIN: newAdminPin || rolePins.ADMIN,
      FIELD: newFieldPin || rolePins.FIELD,
      QC: newQcPin || rolePins.QC,
      GUEST: rolePins.GUEST
    };
    setRolePins(updatedPins);
    localStorage.setItem('project_ventura_role_pins', JSON.stringify(updatedPins));
    setShowPinSettings(false);
    alert("PIN Akses berhasil diperbarui!");
  };

  // Start editing manual Spreadsheet & Folder IDs for a project
  const startEditingProject = (proj: ProjectConfig) => {
    setEditingProjectId(proj.id);
    setEditFolderId(proj.folderId || '');
    setEditUploadsFolderId(proj.uploadsFolderId || '');
    setEditGeojsonFolderId(proj.geojsonFolderId || '');
    setEditResumeUploadsFolderId(proj.resumeUploadsFolderId || '');
    setEditAgencyLetterUploadsFolderId(proj.agencyLetterUploadsFolderId || '');
    // File 1: Data Lahan
    setEditSpreadsheetId(proj.spreadsheetId || '');
    setEditPublicCsvUrl(proj.publicCsvUrl || '');
    // File 2: Resume Project
    setEditResumeSpreadsheetId(proj.resumeSpreadsheetId || '');
    setEditResumePublicCsvUrl(proj.resumePublicCsvUrl || '');
    // File 3: Surat Instansi
    setEditAgencyLetterSpreadsheetId(proj.agencyLetterSpreadsheetId || '');
    setEditAgencyLetterPublicCsvUrl(proj.agencyLetterPublicCsvUrl || '');
    // Foto Udara COG (Google Drive) — check local/cloud dedicated config first, then project fields
    const localCog = getLocalAerialCogConfig(proj.id);
    setEditAerialCogUrl(localCog?.driveUrl || proj.aerialCogUrl || proj.aerialCogFileId || '');
    setEditAerialCogEpsg(localCog?.epsgOverride || proj.aerialCogEpsg || '');
    setCogTestFeedback(null);
    void loadAerialCogConfigFromCloud(proj.id).then((cloudCog) => {
      if (cloudCog?.driveUrl) {
        setEditAerialCogUrl((prev) => prev || cloudCog.driveUrl);
        setEditAerialCogEpsg((prev) => prev || cloudCog.epsgOverride || '');
      }
    });
  };

  // Cancel editing IDs
  const cancelEditingProject = () => {
    setEditingProjectId(null);
    setEditFolderId('');
    setEditUploadsFolderId('');
    setEditGeojsonFolderId('');
    setEditResumeUploadsFolderId('');
    setEditAgencyLetterUploadsFolderId('');
    setEditSpreadsheetId('');
    setEditPublicCsvUrl('');
    setEditResumeSpreadsheetId('');
    setEditResumePublicCsvUrl('');
    setEditAgencyLetterSpreadsheetId('');
    setEditAgencyLetterPublicCsvUrl('');
    setEditAerialCogUrl('');
    setEditAerialCogEpsg('');
    setCogTestFeedback(null);
  };

  // Test Google Drive COG link (Guest API Key mode or OAuth) directly from Edit ID form
  const handleTestEditAerialCog = async (rawUrl: string, epsgOverride: string, testGuestMode: boolean) => {
    const fileId = extractGoogleDriveFileId(rawUrl);
    if (!fileId) {
      setCogTestFeedback({
        success: false,
        message: 'Format link/ID Google Drive COG tidak dikenali. Contoh: https://drive.google.com/file/d/FILE_ID/view'
      });
      return;
    }
    setIsTestingCog(true);
    setCogTestFeedback(null);
    try {
      const { probeCogDriveMetadata } = await import('./lib/cogDriveLayer');
      const meta = await probeCogDriveMetadata({
        fileId,
        accessToken: testGuestMode ? undefined : (token || undefined),
        googleApiKey: getLocalCustomDriveApiKey(),
        preferApiKey: testGuestMode,
        epsgOverride
      });
      const sizeStr = meta.fileSizeBytes
        ? (meta.fileSizeBytes >= 1024 ** 3
            ? `${(meta.fileSizeBytes / 1024 ** 3).toFixed(2)} GB`
            : `${(meta.fileSizeBytes / 1024 ** 2).toFixed(1)} MB`)
        : '';
      setCogTestFeedback({
        success: true,
        message: `✓ ${testGuestMode ? 'Akses Tamu (API Key) OK' : 'Akses Login OK'} — ${meta.fileName || fileId}${sizeStr ? ` (${sizeStr})` : ''} · ${meta.crsLabel} · ${meta.compressionName} · ${meta.overviewCount} Overviews`
      });
    } catch (err: any) {
      setCogTestFeedback({
        success: false,
        message: err?.message || String(err)
      });
    } finally {
      setIsTestingCog(false);
    }
  };

  // Save manual Spreadsheet & Folder IDs (supports both bare IDs and full Google URLs!)
  const handleSaveProjectIDs = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProjectId) return;

    const cleanFolder = extractDriveFolderId(editFolderId) || null;
    const cleanUploadsFolder = extractDriveFolderId(editUploadsFolderId) || null;
    const cleanGeojsonFolder = extractDriveFolderId(editGeojsonFolderId) || null;
    const cleanResumeUploadsFolder = extractDriveFolderId(editResumeUploadsFolderId) || null;
    const cleanAgencyUploadsFolder = extractDriveFolderId(editAgencyLetterUploadsFolderId) || null;

    const cleanSpreadsheetId = extractDriveFolderId(editSpreadsheetId) || null;
    const cleanResumeSpreadsheetId = extractDriveFolderId(editResumeSpreadsheetId) || null;
    const cleanAgencySpreadsheetId = extractDriveFolderId(editAgencyLetterSpreadsheetId) || null;
    const cleanAerialCogUrl = editAerialCogUrl.trim() || null;
    const cleanAerialCogFileId = extractGoogleDriveFileId(cleanAerialCogUrl) || null;
    const cleanAerialCogEpsg = editAerialCogEpsg.trim() || null;

    if (cleanAerialCogUrl && !cleanAerialCogFileId) {
      setCogTestFeedback({
        success: false,
        message: 'Link/ID Foto Udara COG tidak valid. Kosongkan jika belum ada, atau tempel link Google Drive file .tif yang benar.'
      });
      return;
    }

    const updated = projects.map(p => {
      if (p.id === editingProjectId) {
        return {
          ...p,
          folderId: cleanFolder,
          uploadsFolderId: cleanUploadsFolder,
          geojsonFolderId: cleanGeojsonFolder,
          resumeUploadsFolderId: cleanResumeUploadsFolder,
          agencyLetterUploadsFolderId: cleanAgencyUploadsFolder,
          // File 1: Data Lahan
          spreadsheetId: cleanSpreadsheetId,
          publicCsvUrl: editPublicCsvUrl.trim() || null,
          // File 2: Resume Project
          resumeSpreadsheetId: cleanResumeSpreadsheetId,
          resumePublicCsvUrl: editResumePublicCsvUrl.trim() || null,
          // File 3: Surat Instansi
          agencyLetterSpreadsheetId: cleanAgencySpreadsheetId,
          agencyLetterPublicCsvUrl: editAgencyLetterPublicCsvUrl.trim() || null,
          // Foto Udara COG (Google Drive)
          aerialCogUrl: cleanAerialCogUrl,
          aerialCogFileId: cleanAerialCogFileId,
          aerialCogEpsg: cleanAerialCogEpsg
        };
      }
      return p;
    });

    const previousProj = projects.find(p => p.id === editingProjectId);
    const updatedProj = updated.find(p => p.id === editingProjectId);

    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
    saveProjectsToCloud(updated);

    // Sync Foto Udara COG link to dedicated Firestore configs/aerial_cog_configs (immune to Master Sheet sync)
    if (cleanAerialCogFileId && cleanAerialCogUrl) {
      const existingCog = getLocalAerialCogConfig(editingProjectId);
      void saveAerialCogConfigToCloud(editingProjectId, {
        driveUrl: cleanAerialCogUrl,
        fileId: cleanAerialCogFileId,
        enabled: existingCog ? existingCog.enabled : true,
        opacity: existingCog ? existingCog.opacity : 1,
        epsgOverride: cleanAerialCogEpsg || '',
        updatedAt: Date.now(),
        updatedBy: user?.email || ''
      });
    } else {
      void saveAerialCogConfigToCloud(editingProjectId, null);
    }

    // Force data reload if we just edited the active project
    if (activeProjectId === editingProjectId) {
      setSpreadsheetId(cleanSpreadsheetId);
      setProjectUploadsFolderId(cleanUploadsFolder);
      if (token) {
        loadProjectData(token, activeProjectId);
      }
    }

    // Automatically sync GeoJSON from Google Drive to Firestore when a folder link/ID is configured or changed
    const geojsonFolderChanged = cleanGeojsonFolder && cleanGeojsonFolder !== (previousProj?.geojsonFolderId || null);
    const hasSyncedDriveLayerForFolder = cleanGeojsonFolder
      ? loadedGeoJSONsRef.current.some(l => l.projectId === editingProjectId && l.driveFolderId === cleanGeojsonFolder)
      : false;
    const willAutoSyncGeoJSON = Boolean(
      updatedProj &&
      cleanGeojsonFolder &&
      (geojsonFolderChanged || !hasSyncedDriveLayerForFolder) &&
      token &&
      token !== 'GUEST_BYPASS' &&
      token !== 'null'
    );

    cancelEditingProject();

    if (willAutoSyncGeoJSON && updatedProj && cleanGeojsonFolder) {
      setSyncFeedback({
        type: 'info',
        message: `Konfigurasi disimpan. Menarik & menyinkronkan GeoJSON dari folder Google Drive ke Firestore untuk "${updatedProj.name}"...`,
        timestamp: Date.now()
      });
      void handleSyncDriveGeoJSON(updatedProj, cleanGeojsonFolder, { silent: true, force: true });
    } else {
      alert("Konfigurasi 3 Spreadsheet & Folder ID berhasil disimpan!");
    }
  };

  // Auto-sync 3 GeoJSON layers directly from Google Drive folder -> Firestore (readable by ALL roles)
  const handleSyncDriveGeoJSON = async (
    proj: ProjectConfig,
    explicitFolderId?: string,
    options?: { silent?: boolean; force?: boolean; persistFolderId?: boolean }
  ) => {
    const silent = options?.silent ?? false;
    const force = options?.force ?? true;
    const persistFolderId = options?.persistFolderId ?? false;

    const rawFolder = explicitFolderId || proj.geojsonFolderId || '';
    const cleanFolderId = extractDriveFolderId(rawFolder || '');
    
    if (!cleanFolderId) {
      if (!silent) {
        alert("ID atau Tautan Folder Google Drive untuk GeoJSON belum diisi.\n\nSilakan masukkan ID atau Tautan Folder Google Drive pada kolom 'ID Folder Google Drive Berkas GeoJSON'.");
      }
      return;
    }

    // Persist the GeoJSON folder ID to project config (Firestore + localStorage) if requested or changed
    if (persistFolderId && proj.geojsonFolderId !== cleanFolderId) {
      const updatedProjects = projects.map(p =>
        p.id === proj.id ? { ...p, geojsonFolderId: cleanFolderId } : p
      );
      setProjects(updatedProjects);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updatedProjects));
      saveProjectsToCloud(updatedProjects);
    }

    let activeAuthToken = token;
    if (!activeAuthToken || activeAuthToken === 'GUEST_BYPASS' || activeAuthToken === 'null') {
      if (silent) {
        // In silent auto-sync mode (e.g. Guest / PIN Operator / unauthenticated), never force popup;
        // all levels automatically read the already-synced GeoJSON layers from Firestore.
        return;
      }
      try {
        activeAuthToken = (await handleRefreshGoogleAuth()) || null;
      } catch (e) {
        console.warn("Auth failed:", e);
      }
    }

    if (!activeAuthToken || activeAuthToken === 'GUEST_BYPASS' || activeAuthToken === 'null') {
      if (!silent) {
        alert("Silakan hubungkan akun Google Anda terlebih dahulu untuk membaca folder Google Drive.");
      }
      return;
    }

    // Prevent concurrent duplicate syncs for the exact same project+folder
    const syncKey = `${proj.id}::${cleanFolderId}`;
    if (activeGeoSyncPromiseRef.current[syncKey]) {
      return activeGeoSyncPromiseRef.current[syncKey];
    }

    const runSync = async () => {
      let syncStage: 'drive' | 'firestore' = 'drive';
      try {
        // Lightweight modifiedTime check when not forced (automatic background sync)
        if (!force) {
          const driveFilesMeta = await listDriveGeoJSONMetadata(activeAuthToken!, cleanFolderId);
          lastDriveGeoCheckRef.current[syncKey] = Date.now();

          if (!driveFilesMeta || driveFilesMeta.length === 0) {
            return;
          }

          const existingProjectDriveLayers = loadedGeoJSONsRef.current.filter(
            l => !l.isDefault && l.projectId === proj.id && l.driveFolderId === cleanFolderId
          );

          // Check if every file currently in Drive is already in Firestore with the exact same modifiedTime
          const isUpToDate =
            existingProjectDriveLayers.length > 0 &&
            existingProjectDriveLayers.length >= Math.min(driveFilesMeta.length, 3) &&
            driveFilesMeta.every(meta => {
              const matched = existingProjectDriveLayers.find(l => l.driveFileId === meta.id);
              if (!matched) return false;
              if (meta.modifiedTime && matched.driveModifiedTime && matched.driveModifiedTime !== meta.modifiedTime) {
                return false;
              }
              return Boolean(matched.data?.features?.length);
            });

          if (isUpToDate) {
            return;
          }
        }

        setIsSyncingDriveGeoJSON(proj.id);
        setSyncFeedback({
          type: 'info',
          message: `Sedang memindai & menyinkronkan GeoJSON dari Google Drive ke Firestore untuk "${proj.name}"...`,
          timestamp: Date.now()
        });

        const detectedFiles = await fetchDriveGeoJSONFiles(activeAuthToken!, cleanFolderId);
        lastDriveGeoCheckRef.current[syncKey] = Date.now();

        if (!detectedFiles || detectedFiles.length === 0) {
          if (!silent) {
            alert("Tidak ditemukan berkas .geojson di dalam folder Google Drive tersebut.");
          }
          return;
        }

        // Deduplicate by layer type (keep the latest modified file if multiple files match one type)
        const bestByType = new Map<'bidang' | 'jalur' | 'tower', typeof detectedFiles[number]>();
        for (const item of detectedFiles) {
          const prev = bestByType.get(item.type);
          if (!prev) {
            bestByType.set(item.type, item);
          } else {
            const prevTime = prev.modifiedTime ? Date.parse(prev.modifiedTime) : 0;
            const currTime = item.modifiedTime ? Date.parse(item.modifiedTime) : 0;
            if (currTime >= prevTime) {
              bestByType.set(item.type, item);
            }
          }
        }
        const uniqueDetectedFiles = Array.from(bestByType.values());

        const nowIso = new Date().toISOString();
        const existingLayers = loadedGeoJSONsRef.current;
        const newLayers: any[] = [];
        const removedLegacyIds: string[] = [];

        for (const item of uniqueDetectedFiles) {
          const layerId = getDriveLayerDocId(proj.id, item.type);

          // Preserve previous fieldMapping & visibility if user already configured this project+type
          const prevMatchingLayers = existingLayers.filter(
            l => !l.isDefault && l.projectId === proj.id && l.type === item.type
          );
          const prevExact = prevMatchingLayers.find(l => l.id === layerId) || prevMatchingLayers[0];

          const savedLayer = {
            id: layerId,
            name: item.name,
            type: item.type,
            data: item.data,
            visible: prevExact?.visible !== undefined ? prevExact.visible : true,
            isDefault: false,
            fieldMapping: prevExact?.fieldMapping || null,
            projectId: proj.id,
            driveFileId: item.id,
            driveFolderId: cleanFolderId,
            driveModifiedTime: item.modifiedTime || null,
            source: 'drive' as const,
            createdAt: prevExact?.createdAt || nowIso,
            updatedAt: nowIso
          };

          // Always keep fetched Drive GeoJSON in local cache & memory EVEN IF Firestore write fails/throttles!
          saveLayerToLocalStorage(savedLayer);
          newLayers.push(savedLayer);

          syncStage = 'firestore';
          try {
            await saveGeoJSONLayerToFirestore(savedLayer);
          } catch (fsErr) {
            console.warn(`GeoJSON "${savedLayer.name}" berhasil dimuat dari Drive tetapi gagal disimpan ke Firestore:`, fsErr);
            if (!silent) {
              throw fsErr;
            }
          }

          // Clean up any legacy timestamp-suffixed duplicate documents for this project+type in Firestore
          for (const oldLayer of prevMatchingLayers) {
            if (oldLayer.id !== layerId) {
              removedLegacyIds.push(oldLayer.id);
              removeLayerFromLocalStorage(oldLayer.id);
              try {
                await deleteGeoJSONLayerFromFirestore(oldLayer.id, oldLayer.chunked);
              } catch (cleanupErr) {
                console.warn(`Gagal membersihkan duplikat layer lama ${oldLayer.id}:`, cleanupErr);
              }
            }
          }
        }

        // Refresh loadedGeoJSONs in state immediately
        setLoadedGeoJSONs(prev => {
          const replacedIds = new Set([...newLayers.map(nl => nl.id), ...removedLegacyIds]);
          const filtered = prev.filter(l => !replacedIds.has(l.id));
          return [...filtered, ...newLayers];
        });

        const summaryDetails = uniqueDetectedFiles.map(f => {
          const typeLabel = f.type === 'bidang' ? '1. Bidang Tanah (Polygon)' : f.type === 'jalur' ? '2. Jalur ROW (LineString)' : '3. Tapak Tower (Point)';
          return `• ${typeLabel}: "${f.name}" (${f.featureCount} fitur, geometri: ${f.geometryType})`;
        }).join('\n');

        setSyncFeedback({
          type: 'success',
          message: `✅ Auto-Sync berhasil: ${uniqueDetectedFiles.length} berkas GeoJSON "${proj.name}" tersimpan di Firestore & siap dibaca semua level.`,
          timestamp: Date.now()
        });

        if (!silent) {
          alert(`✅ Berhasil Menarik & Menyimpan ${uniqueDetectedFiles.length} Berkas GeoJSON ke Firestore!\n\nJalur: ${proj.name}\nRincian Deteksi:\n${summaryDetails}\n\nSemua level pengguna (Admin, Operator, QC, dan Tamu) otomatis membaca peta terbaru ini dari Firestore.`);
        }
      } catch (err: any) {
        console.error("Error syncing GeoJSON from Drive:", err);
        if (!silent) {
          const rawMsg = String(err?.message || err || '');
          const isFirestorePermErr =
            syncStage === 'firestore' &&
            (err?.code === 'permission-denied' || rawMsg.toLowerCase().includes('missing or insufficient permissions'));

          const displayMsg = isFirestorePermErr
            ? `File GeoJSON berhasil dibaca dari Google Drive, tetapi gagal disimpan ke Cloud Firestore (Missing or insufficient permissions).\n\nPenyebab: Aturan Firestore Security Rules di Firebase Console proyek "proyek-ventura" belum mengizinkan tulis ke koleksi "geojson_layers".\nSolusi: Buka Firebase Console → proyek-ventura → Firestore Database → Rules → tempel isi file firestore.rules lalu klik Publish.`
            : syncStage === 'firestore'
            ? `File GeoJSON berhasil dibaca dari Google Drive, tetapi gagal disimpan ke Cloud Firestore: ${rawMsg}`
            : `Gagal menarik GeoJSON dari Google Drive: ${rawMsg}`;

          setSyncFeedback({
            type: 'error',
            message: displayMsg,
            timestamp: Date.now()
          });
          alert(displayMsg);
        }
      } finally {
        setIsSyncingDriveGeoJSON(prev => (prev === proj.id ? null : prev));
        delete activeGeoSyncPromiseRef.current[syncKey];
      }
    };

    const promise = runSync();
    activeGeoSyncPromiseRef.current[syncKey] = promise;
    return promise;
  };

  // Automatic background GeoJSON Drive -> Firestore synchronization when active project changes or Google token becomes available
  useEffect(() => {
    if (!firestoreGeoJsonReady) return;
    if (!token || token === 'GUEST_BYPASS' || token === 'null') return;

    const activeProj = projects.find(p => p.id === activeProjectId);
    const cleanFolderId = extractDriveFolderId(activeProj?.geojsonFolderId || '');
    if (!activeProj || !cleanFolderId) return;

    const syncKey = `${activeProj.id}::${cleanFolderId}`;
    const lastChecked = lastDriveGeoCheckRef.current[syncKey] || 0;
    const COOLDOWN_MS = 60 * 1000; // Check Drive modifiedTime at most once per minute per project+folder
    const hasNoLayersLoaded = activeProjectGeoJSONs.length === 0;

    if (!hasNoLayersLoaded && Date.now() - lastChecked < COOLDOWN_MS) return;

    const timer = setTimeout(() => {
      void handleSyncDriveGeoJSON(activeProj, cleanFolderId, { silent: true, force: hasNoLayersLoaded });
    }, hasNoLayersLoaded ? 250 : 800);

    return () => clearTimeout(timer);
  }, [activeProjectId, token, projects, firestoreGeoJsonReady, activeProjectGeoJSONs.length]);

  // Subscribe to per-project Supabase PostGIS GeoJSON bindings in Firestore
  useEffect(() => {
    const unsub = subscribeAllSupabaseGeoConfigs((byProj) => {
      setSupabaseGeoConfigs(byProj);
    });
    return () => unsub();
  }, []);

  // Keep GeoJSON Cloud form inputs synced with the selected target project
  useEffect(() => {
    const targetId = driveGeoJsonTargetProjectId || activeProjectId;
    const targetProj = projects.find(p => p.id === targetId);
    const eff = resolveEffectiveSupabaseGeoConfig(targetId, targetProj?.name, supabaseGeoConfigs);
    setSupaFormUrl(eff?.supabaseUrl || DEFAULT_SUPABASE_URL);
    setSupaFormKey(eff?.publishableKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY);
    setSupaFormBidangTable(eff?.bidangTable || '');
    setSupaFormJalurTable(eff?.jalurTable || '');
    setSupaFormTowerTable(eff?.towerTable || '');
  }, [driveGeoJsonTargetProjectId, activeProjectId, projects, supabaseGeoConfigs]);

  const syncSupabaseLayersForProject = useCallback(async (
    proj: ProjectConfig,
    opts?: { force?: boolean; silent?: boolean; overrideConfig?: SupabaseProjectGeoConfig }
  ) => {
    const effCfg = opts?.overrideConfig || resolveEffectiveSupabaseGeoConfig(proj.id, proj.name, supabaseGeoConfigs);
    if (!effCfg) {
      setSupabaseGeoLayers(prev => prev.filter(l => l.projectId !== proj.id));
      return;
    }

    const targets: Array<{ type: 'bidang' | 'jalur' | 'tower'; table: string }> = [];
    if (effCfg.bidangTable) targets.push({ type: 'bidang', table: effCfg.bidangTable });
    if (effCfg.jalurTable) targets.push({ type: 'jalur', table: effCfg.jalurTable });
    if (effCfg.towerTable) targets.push({ type: 'tower', table: effCfg.towerTable });
    if (targets.length === 0) return;

    const syncKey = `${proj.id}::${effCfg.supabaseUrl}::${targets.map(t => `${t.type}=${t.table}`).join('|')}`;
    const lastChecked = lastSupabaseGeoCheckRef.current[syncKey] || 0;
    if (!opts?.force && Date.now() - lastChecked < 60 * 1000) return;

    setIsSyncingSupabaseGeo(true);
    if (!opts?.silent) {
      setSupabaseGeoFeedback({
        type: 'info',
        message: `Menarik ${targets.length} layer PostGIS live dari Supabase untuk "${proj.name}"...`
      });
    }

    try {
      const fetched = await Promise.all(
        targets.map((t) =>
          fetchSupabasePostgisGeoJSONLayer({
            supabaseUrl: effCfg.supabaseUrl,
            publishableKey: effCfg.publishableKey,
            tableName: t.table,
            type: t.type,
            projectId: proj.id
          })
        )
      );

      lastSupabaseGeoCheckRef.current[syncKey] = Date.now();
      setSupabaseGeoLayers((prev) => {
        const otherProjects = prev.filter(l => l.projectId !== proj.id);
        return [...otherProjects, ...fetched];
      });

      const summary = fetched
        .map(l => `${l.supabaseTable || l.name} (${l.data?.features?.length || 0} fitur)`)
        .join(', ');
      if (!opts?.silent) {
        setSupabaseGeoFeedback({
          type: 'success',
          message: `Sukses! Layer PostGIS tersambung live dari Supabase: ${summary}. Tidak perlu convert GeoJSON manual lagi.`
        });
      }
    } catch (err: any) {
      console.warn('[SupabaseGeo] Gagal menarik PostGIS live layer:', err);
      if (!opts?.silent) {
        setSupabaseGeoFeedback({
          type: 'error',
          message: err?.message || 'Gagal menarik layer PostGIS dari Supabase.'
        });
      }
    } finally {
      setIsSyncingSupabaseGeo(false);
    }
  }, [supabaseGeoConfigs]);

  // Auto-load cached Supabase layer instantly + pull fresh PostGIS geometry when switching projects or returning to tab
  useEffect(() => {
    const activeProj = projects.find(p => p.id === activeProjectId);
    if (!activeProj) return;
    const effCfg = resolveEffectiveSupabaseGeoConfig(activeProj.id, activeProj.name, supabaseGeoConfigs);
    if (!effCfg) return;

    const cached: any[] = [];
    if (effCfg.bidangTable) {
      const c = loadCachedSupabaseLayer(activeProj.id, 'bidang');
      if (c) cached.push(c);
    }
    if (effCfg.jalurTable) {
      const c = loadCachedSupabaseLayer(activeProj.id, 'jalur');
      if (c) cached.push(c);
    }
    if (effCfg.towerTable) {
      const c = loadCachedSupabaseLayer(activeProj.id, 'tower');
      if (c) cached.push(c);
    }

    if (cached.length > 0) {
      setSupabaseGeoLayers(prev => {
        const hasCurrent = prev.some(l => l.projectId === activeProj.id);
        if (hasCurrent) return prev;
        return [...prev, ...cached];
      });
    }

    void syncSupabaseLayersForProject(activeProj, { silent: true, force: cached.length === 0 });

    const onFocusRefresh = () => {
      void syncSupabaseLayersForProject(activeProj, { silent: true, force: false });
    };
    window.addEventListener('focus', onFocusRefresh);
    return () => window.removeEventListener('focus', onFocusRefresh);
  }, [activeProjectId, projects, supabaseGeoConfigs, syncSupabaseLayersForProject]);

  // Real-Time Online Presence Broadcast (runs for all logged-in users) & Admin Live Monitor
  useEffect(() => {
    if (!user || !token) return;

    const currentProj = projects.find(p => p.id === activeProjectId);
    const effOperatorName =
      (operatorName && operatorName.trim()) ||
      user.displayName ||
      (user.email ? user.email.split('@')[0] : '') ||
      'Pengguna';
    const effAuthMode: 'GOOGLE' | 'GUEST_BYPASS' =
      token === 'GUEST_BYPASS' || token === 'IFRAME_OPERATOR_BYPASS' ? 'GUEST_BYPASS' : 'GOOGLE';

    const sendHeartbeat = () => {
      void upsertPresenceSession({
        operatorName: effOperatorName,
        operatorUsername: activeOperatorUsername || '',
        userEmail: user.email || '-',
        userPhotoUrl: user.photoURL || undefined,
        role: role || 'PILIH_PERAN',
        projectId: activeProjectId || '',
        projectName: currentProj?.name || activeProjectId || '-',
        activeMenu: role ? activeMenu : 'pilih_peran',
        activeMenuLabel: role ? formatActiveMenuLabel(activeMenu) : 'Memilih Jalur / Peran',
        assignedDesas: role === 'ADMIN' ? [] : operatorAssignedDesas,
        authMode: effAuthMode,
        lastSeenAt: Date.now(),
        isOnline: true
      });
    };

    sendHeartbeat();

    const intervalId = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    }, 45000);

    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };
    const onUnload = () => {
      void markPresenceOffline();
    };

    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [
    user,
    token,
    role,
    operatorName,
    activeOperatorUsername,
    activeProjectId,
    activeMenu,
    operatorAssignedDesas,
    projects
  ]);

  useEffect(() => {
    if (!user || !token || role !== 'ADMIN') {
      setActiveSessions([]);
      setPresenceError(null);
      return;
    }

    setPresenceError(null);
    const unsub = subscribeActiveSessions(
      (sessions) => {
        setActiveSessions(sessions);
        setPresenceNowTick(Date.now());
        setPresenceError(null);
      },
      (err) => {
        const msg = String(err?.message || err?.code || '');
        if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
          setPresenceError('Izin baca koleksi active_sessions belum aktif di Firestore Rules. Deploy firestore.rules terbaru via Firebase CLI agar monitor pengguna online aktif di server.');
        } else {
          setPresenceError(`Gagal memuat daftar pengguna online: ${msg || 'koneksi terputus'}`);
        }
      }
    );

    const tickId = window.setInterval(() => setPresenceNowTick(Date.now()), 20000);
    return () => {
      unsub();
      window.clearInterval(tickId);
    };
  }, [user, token, role]);

  const recentSessions24h = useMemo(() => {
    const cutoff = presenceNowTick - RECENT_SESSION_WINDOW_MS;
    return activeSessions
      .filter((s) => (s.lastSeenAt || 0) >= cutoff)
      .sort((a, b) => {
        const aOn = Number(isSessionLiveOnline(a, presenceNowTick));
        const bOn = Number(isSessionLiveOnline(b, presenceNowTick));
        if (aOn !== bOn) return bOn - aOn;
        return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
      });
  }, [activeSessions, presenceNowTick]);

  const liveOnlineSessions = useMemo(
    () => recentSessions24h.filter((s) => isSessionLiveOnline(s, presenceNowTick)),
    [recentSessions24h, presenceNowTick]
  );

  const [isAutoCreatingSheet, setIsAutoCreatingSheet] = useState(false);

  // Update spreadsheet ID for a project
  const handleUpdateProjectSpreadsheetId = async (projId: string, newSpreadsheetId: string) => {
    const updated = projects.map(p => {
      if (p.id === projId) {
        return { ...p, spreadsheetId: newSpreadsheetId };
      }
      return p;
    });
    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
    saveProjectsToCloud(updated);
    if (activeProjectId === projId) {
      setSpreadsheetId(newSpreadsheetId);
    }
  };

  // Update public CSV URL for a project
  const handleUpdateProjectPublicCsvUrl = async (projId: string, newCsvUrl: string) => {
    const updated = projects.map(p => {
      if (p.id === projId) {
        return { ...p, publicCsvUrl: newCsvUrl };
      }
      return p;
    });
    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
    saveProjectsToCloud(updated);
  };

  // Test any public CSV URL live
  const handleTestPublicCsv = async (urlToTest: string) => {
    if (!urlToTest || !urlToTest.trim()) {
      setCsvTestFeedback({
        success: false,
        message: 'Tautan CSV belum diisi. Masukkan URL hasil publikasi web Google Sheets.'
      });
      return;
    }

    setIsTestingCsv(true);
    setCsvTestFeedback(null);
    try {
      const csvText = await fetchPublicCsvContent(urlToTest.trim());
      const parsedRows = parseCSV(csvText);
      if (parsedRows.length <= 1) {
        setCsvTestFeedback({
          success: false,
          message: 'Tautan berhasil diakses, namun belum ada baris data lahan (hanya baris header atau berkas kosong).'
        });
      } else {
        const rowCount = parsedRows.length - 1;
        setCsvTestFeedback({
          success: true,
          message: `✅ Berhasil terhubung! Ditemukan ${rowCount} baris data nominatif pada Google Spreadsheet.`,
          rows: rowCount
        });
      }
    } catch (err: any) {
      console.error("Test CSV Error:", err);
      setCsvTestFeedback({
        success: false,
        message: `Gagal mengakses CSV: ${err?.message || 'Pastikan Google Sheet telah dipublikasikan ke web dengan format Nilai yang dipisahkan koma (.csv).'}`
      });
    } finally {
      setIsTestingCsv(false);
    }
  };

  // Copy 267 Headers in TSV format to clipboard for pasting directly into cell A1
  const handleCopyHeadersA1 = async () => {
    const ok = await copySheetHeadersToClipboard();
    if (ok) {
      setSyncFeedback({
        type: 'success',
        message: '📋 267 Header Standar berhasil disalin! Buka Google Sheets baru dan tekan Ctrl+V di sel A1.',
        timestamp: Date.now()
      });
      alert("📋 Seluruh 267 Header Standar berhasil disalin ke clipboard!\n\nLangkah cepat:\n1. Buka spreadsheet baru di Google Sheets\n2. Klik sel A1\n3. Tekan tombol Ctrl+V (atau Cmd+V)\nSeluruh 267 kolom akan langsung terisi rapi!");
    } else {
      alert("Gagal menyalin ke clipboard. Silakan buka 'Panduan Web CSV' untuk petunjuk manual.");
    }
  };

  // Auto-generate Google Drive Folder & Spreadsheet (267 Kolom) for a project
  const handleAutoCreateProjectSpreadsheet = async (proj: ProjectConfig) => {
    let currentToken = token;
    if (!currentToken || currentToken === 'GUEST_BYPASS' || currentToken === 'null') {
      try {
        currentToken = (await handleRefreshGoogleAuth()) || null;
      } catch (e) {
        console.warn("Auth failed:", e);
      }
    }
    if (!currentToken) {
      alert("Silakan hubungkan akun Google Anda terlebih dahulu untuk membuat Spreadsheet di Google Drive.");
      return;
    }

    setIsAutoCreatingSheet(true);
    setSyncFeedback({
      type: 'info',
      message: `Sedang menyiapkan folder Google Drive & Google Spreadsheet 267 kolom untuk "${proj.name}"...`,
      timestamp: Date.now()
    });

    try {
      const setup = await setupProjectDriveStructure(currentToken, proj.name);

      const updated = projects.map(p => {
        if (p.id === proj.id) {
          return {
            ...p,
            folderId: setup.folderId,
            spreadsheetId: setup.spreadsheetId,
            uploadsFolderId: setup.uploadsFolderId
          };
        }
        return p;
      });

      setProjects(updated);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
      saveProjectsToCloud(updated);

      if (activeProjectId === proj.id) {
        setSpreadsheetId(setup.spreadsheetId);
        setProjectUploadsFolderId(setup.uploadsFolderId);
      }

      setSyncFeedback({
        type: 'success',
        message: `✨ Berhasil membuat Google Spreadsheet & Folder Drive untuk "${proj.name}"! Spreadsheet ID: ${setup.spreadsheetId}`,
        timestamp: Date.now()
      });

      const openNow = window.confirm(
        `✨ Google Spreadsheet Lahan (267 Kolom Standar) untuk "${proj.name}" berhasil dibuat di Google Drive Anda!\n\nID Spreadsheet: ${setup.spreadsheetId}\nFolder Drive: ${setup.folderId}\nFolder Berkas PDF: ${setup.uploadsFolderId}\n\nApakah Anda ingin membuka Google Spreadsheet tersebut sekarang untuk melihat dan mengeditnya?`
      );
      if (openNow) {
        window.open(`https://docs.google.com/spreadsheets/d/${setup.spreadsheetId}/edit`, '_blank');
      }
    } catch (err: any) {
      console.error("Gagal membuat Spreadsheet Lahan:", err);
      alert("Gagal membuat Spreadsheet: " + (err?.message || err));
      setSyncFeedback({
        type: 'error',
        message: `Gagal membuat Spreadsheet: ${err?.message || err}`,
        timestamp: Date.now()
      });
    } finally {
      setIsAutoCreatingSheet(false);
    }
  };

  // Auto create dedicated resume spreadsheet for a project
  const handleAutoCreateResumeSpreadsheetForProject = async (proj: ProjectConfig) => {
    let currentToken = token;
    if (!currentToken || currentToken === 'GUEST_BYPASS' || currentToken === 'null') {
      try {
        currentToken = (await handleRefreshGoogleAuth()) || null;
      } catch (e) {
        console.warn("Auth failed:", e);
      }
    }
    if (!currentToken) {
      alert("Silakan hubungkan akun Google Anda terlebih dahulu untuk membuat Spreadsheet di Google Drive.");
      return;
    }

    setIsAutoCreatingSheet(true);
    try {
      const result = await createDedicatedResumeSpreadsheet(
        currentToken,
        proj.name,
        proj.uploadsFolderId || proj.folderId
      );

      const updated = projects.map(p => {
        if (p.id === proj.id) {
          return {
            ...p,
            resumeSpreadsheetId: result.spreadsheetId
          };
        }
        return p;
      });

      setProjects(updated);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
      saveProjectsToCloud(updated);

      setSyncFeedback({
        type: 'success',
        message: `✨ Berhasil membuat Spreadsheet Resume untuk "${proj.name}" di Google Drive! ID: ${result.spreadsheetId}`,
        timestamp: Date.now()
      });

      const openNow = window.confirm(
        `✨ Google Spreadsheet Resume (36 Kolom) untuk "${proj.name}" berhasil dibuat di Google Drive Anda!\n\nID: ${result.spreadsheetId}\n\nApakah Anda ingin membuka Spreadsheet tersebut sekarang untuk melihat dan mengeditnya?`
      );
      if (openNow) {
        window.open(result.spreadsheetUrl, '_blank');
      }
    } catch (err: any) {
      console.error("Gagal membuat Spreadsheet Resume:", err);
      alert("Gagal membuat Spreadsheet: " + (err?.message || err));
    } finally {
      setIsAutoCreatingSheet(false);
    }
  };

  // Auto create dedicated Agency Letter spreadsheet for a project (File 3)
  const handleAutoCreateAgencyLetterSpreadsheetForProject = async (proj: ProjectConfig) => {
    let currentToken = token;
    if (!currentToken || currentToken === 'GUEST_BYPASS' || currentToken === 'null') {
      try {
        currentToken = (await handleRefreshGoogleAuth()) || null;
      } catch (e) {
        console.warn("Auth failed:", e);
      }
    }
    if (!currentToken) {
      alert("Silakan hubungkan akun Google Anda terlebih dahulu untuk membuat Spreadsheet di Google Drive.");
      return;
    }

    setIsAutoCreatingSheet(true);
    try {
      const result = await createDedicatedAgencyLetterSpreadsheet(
        currentToken,
        proj.name,
        proj.uploadsFolderId || proj.folderId
      );

      const updated = projects.map(p => {
        if (p.id === proj.id) {
          return {
            ...p,
            agencyLetterSpreadsheetId: result.spreadsheetId
          };
        }
        return p;
      });

      setProjects(updated);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
      saveProjectsToCloud(updated);

      setSyncFeedback({
        type: 'success',
        message: `✨ Berhasil membuat Spreadsheet Surat Instansi untuk "${proj.name}" di Google Drive! ID: ${result.spreadsheetId}`,
        timestamp: Date.now()
      });

      const openNow = window.confirm(
        `✨ Google Spreadsheet Surat Instansi (13 Kolom) untuk "${proj.name}" berhasil dibuat di Google Drive Anda!\n\nID: ${result.spreadsheetId}\n\nApakah Anda ingin membuka Spreadsheet tersebut sekarang untuk melihat dan mengeditnya?`
      );
      if (openNow) {
        window.open(result.spreadsheetUrl, '_blank');
      }
    } catch (err: any) {
      console.error("Gagal membuat Spreadsheet Surat Instansi:", err);
      alert("Gagal membuat Spreadsheet: " + (err?.message || err));
    } finally {
      setIsAutoCreatingSheet(false);
    }
  };

  // Auto create ALL 3 spreadsheets & folder structure in 1 click
  const handleAutoCreateAllSpreadsheetsForProject = async (proj: ProjectConfig) => {
    let currentToken = token;
    if (!currentToken || currentToken === 'GUEST_BYPASS' || currentToken === 'null') {
      try {
        currentToken = (await handleRefreshGoogleAuth()) || null;
      } catch (e) {
        console.warn("Auth failed:", e);
      }
    }
    if (!currentToken) {
      alert("Silakan hubungkan akun Google Anda terlebih dahulu untuk membuat Spreadsheet di Google Drive.");
      return;
    }

    setIsAutoCreatingSheet(true);
    setSyncFeedback({
      type: 'info',
      message: `Sedang membuat lengkap 3 Google Spreadsheet & Folder Drive untuk "${proj.name}"...`,
      timestamp: Date.now()
    });

    try {
      // 1. Folder Utama & Uploads Lahan (267 Kolom)
      const setup = await setupProjectDriveStructure(currentToken, proj.name);
      
      // 2. Folder Khusus Berkas Resume Proyek (Per Desa/Kegiatan)
      const resumeFolderId = await findOrCreateFolder(currentToken, "SIP_RESUME_PROYEK_DESA", setup.folderId);

      // 3. Folder Khusus Berkas Surat Instansi (Per Instansi)
      const agencyFolderId = await findOrCreateFolder(currentToken, "SIP_SURAT_INSTANSI", setup.folderId);

      // 4. File 2: Resume Project (42 Kolom)
      const resumeResult = await createDedicatedResumeSpreadsheet(
        currentToken,
        proj.name,
        resumeFolderId || setup.uploadsFolderId || setup.folderId
      );

      // 5. File 3: Surat Instansi (14 Kolom)
      const letterResult = await createDedicatedAgencyLetterSpreadsheet(
        currentToken,
        proj.name,
        agencyFolderId || setup.uploadsFolderId || setup.folderId
      );

      const updated = projects.map(p => {
        if (p.id === proj.id) {
          return {
            ...p,
            folderId: setup.folderId,
            uploadsFolderId: setup.uploadsFolderId,
            resumeUploadsFolderId: resumeFolderId,
            agencyLetterUploadsFolderId: agencyFolderId,
            spreadsheetId: setup.spreadsheetId,
            resumeSpreadsheetId: resumeResult.spreadsheetId,
            agencyLetterSpreadsheetId: letterResult.spreadsheetId
          };
        }
        return p;
      });

      setProjects(updated);
      localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
      saveProjectsToCloud(updated);

      if (activeProjectId === proj.id) {
        setSpreadsheetId(setup.spreadsheetId);
        setProjectUploadsFolderId(setup.uploadsFolderId);
      }

      setSyncFeedback({
        type: 'success',
        message: `✨ Selesai! Berhasil membuat 3 Google Spreadsheet lengkap untuk "${proj.name}" di Google Drive!`,
        timestamp: Date.now()
      });

      alert(
        `✨ Berhasil membuat 3 Google Spreadsheet lengkap untuk "${proj.name}" di Google Drive!\n\n` +
        `1. File Data Lahan (267 Kolom): ${setup.spreadsheetId}\n` +
        `2. File Resume Proyek (36 Kolom): ${resumeResult.spreadsheetId}\n` +
        `3. File Surat Instansi (13 Kolom): ${letterResult.spreadsheetId}\n\n` +
        `Seluruh file telah tersimpan rapi di folder Google Drive proyek ini.`
      );
    } catch (err: any) {
      console.error("Gagal membuat 3 spreadsheet:", err);
      alert("Gagal membuat spreadsheet: " + (err?.message || err));
    } finally {
      setIsAutoCreatingSheet(false);
    }
  };

  // Open Stage Config Modal for a Project
  const startEditingProjectStages = (proj: ProjectConfig) => {
    setEditingStagesProjectId(proj.id);
    const existing = proj.resumeStages && proj.resumeStages.length > 0 
      ? proj.resumeStages 
      : DEFAULT_RESUME_STAGES;
    setTempProjectStages(JSON.parse(JSON.stringify(existing)));
  };

  // Update Resume Stages for a Project (both from Project Management and from ResumeProjectPanel)
  const handleUpdateProjectStages = async (projectId: string, newStages: ResumeStageConfig[]) => {
    const updated = projects.map(p => {
      if (p.id === projectId) {
        return {
          ...p,
          resumeStages: newStages
        };
      }
      return p;
    });

    setProjects(updated);
    localStorage.setItem('project_ventura_projects', JSON.stringify(updated));
    await saveProjectsToCloud(updated);
  };

  // Copy full project settings JSON to Clipboard
  const handleExportConfig = () => {
    const jsonStr = JSON.stringify(projects, null, 2);
    navigator.clipboard.writeText(jsonStr)
      .then(() => {
        alert("Konfigurasi proyek berhasil disalin ke Clipboard! Silakan paste (tempel) di menu Impor di web Anda.");
      })
      .catch(err => {
        console.error("Gagal menyalin:", err);
        // Fallback: show in textarea
        setBackupJsonString(jsonStr);
        alert("Gagal otomatis menyalin. Silakan salin teks dari kotak yang muncul di bawah.");
      });
  };

  // Import project settings from JSON
  const handleImportConfig = (e: React.FormEvent) => {
    e.preventDefault();
    setImportStatus('idle');
    setImportMessage('');

    if (!backupJsonString.trim()) {
      setImportStatus('error');
      setImportMessage('Masukkan kode konfigurasi terlebih dahulu.');
      return;
    }

    try {
      const parsed = JSON.parse(backupJsonString.trim());
      if (!Array.isArray(parsed)) {
        throw new Error("Data konfigurasi harus berupa Array.");
      }

      // Basic structure validation
      const isValid = parsed.every(p => p && typeof p === 'object' && p.id && p.name);
      if (!isValid) {
        throw new Error("Format data tidak valid. Pastikan setiap proyek memiliki ID dan Nama.");
      }

      setProjects(parsed);
      localStorage.setItem('project_ventura_projects', JSON.stringify(parsed));
      saveProjectsToCloud(parsed);
      
      // Select the first project as active
      if (parsed.length > 0) {
        setActiveProjectId(parsed[0].id);
        localStorage.setItem('project_ventura_active_project_id', parsed[0].id);
        
        // Force refresh active spreadsheet configuration
        setSpreadsheetId(parsed[0].spreadsheetId || null);
        setProjectUploadsFolderId(parsed[0].uploadsFolderId || null);
        
        if (token) {
          loadProjectData(token, parsed[0].id);
        }
      }

      setImportStatus('success');
      setImportMessage('Konfigurasi berhasil diimpor! Data Anda sekarang sepenuhnya sinkron.');
      setBackupJsonString('');
      setTimeout(() => {
        setShowBackupTools(false);
        setImportStatus('idle');
      }, 3000);
    } catch (err: any) {
      setImportStatus('error');
      setImportMessage(`Gagal mengimpor: ${err.message || 'Format tidak valid.'}`);
    }
  };

  // Initialize Admin PIN settings form on open
  useEffect(() => {
    if (showPinSettings) {
      setNewAdminPin(rolePins.ADMIN);
      setNewFieldPin(rolePins.FIELD);
      setNewQcPin(rolePins.QC);
    }
  }, [showPinSettings, rolePins]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans relative overflow-x-hidden" id="sip_root_app">
      {/* Dynamic Background Blur Blobs - VSS Gold & Charcoal */}
      <div className="absolute top-[-10%] left-[-10%] w-[550px] h-[550px] bg-amber-500/10 rounded-full blur-[140px] pointer-events-none z-0"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[600px] h-[600px] bg-amber-600/10 rounded-full blur-[150px] pointer-events-none z-0"></div>
      <div className="absolute top-[35%] right-[5%] w-[400px] h-[400px] bg-yellow-500/5 rounded-full blur-[120px] pointer-events-none z-0"></div>

      {/* 1. TOP BAR NAVBAR */}
      <header className="glass-card border-t-0 border-x-0 sticky top-0 z-40 px-6 py-3.5 flex flex-col md:flex-row justify-between items-center gap-4 shadow-xl border-b border-amber-500/20 bg-slate-950/80">
        <div className="flex items-center gap-3.5">
          {/* Compass Icon Badge reflecting VSS Geodetic/GIS Logo */}
          <div className="p-2 bg-amber-500/15 text-amber-400 rounded-xl border border-amber-500/30 shadow-inner flex items-center justify-center">
            <Globe className="w-5 h-5 text-amber-400" />
          </div>
          <div className="flex items-center gap-2">
            <div className="w-2.5 h-2.5 bg-amber-400 rounded-full animate-pulse shadow-md shadow-amber-400/50"></div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-base font-black text-white tracking-tight leading-none font-sans uppercase">
                  VENTURA <span className="text-amber-400 font-extrabold">SKALA SIMETRIS</span>
                </span>
                <span className="text-[9px] font-black bg-amber-400/20 text-amber-300 border border-amber-400/30 px-1.5 py-0.5 rounded tracking-wider">
                  VSS
                </span>
              </div>
              <p className="text-[9px] text-slate-400 font-bold tracking-wider uppercase mt-1">Sistem Informasi Pertanahan & Jalur Transmisi</p>
            </div>
          </div>
        </div>

        {/* Project Display Banner and Profile Area */}
        <div className="flex flex-col md:flex-row items-center gap-3 w-full md:w-auto self-stretch md:self-auto justify-end z-10">
          {/* Day/Night Toggle Button */}
          <button
            onClick={() => setIsLightMode(prev => !prev)}
            className="p-2 bg-white/5 hover:bg-white/10 text-slate-300 rounded-xl border border-white/10 hover:border-white/20 transition-all cursor-pointer flex items-center justify-center gap-2 text-xs font-bold shrink-0 self-stretch md:self-auto"
            title={isLightMode ? 'Aktifkan Mode Malam' : 'Aktifkan Mode Terang'}
            id="theme_toggle_btn"
          >
            {isLightMode ? (
              <>
                <Moon className="w-4 h-4 text-amber-500 shrink-0" />
                <span className="md:hidden lg:inline">Mode Malam</span>
              </>
            ) : (
              <>
                <Sun className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="md:hidden lg:inline">Mode Siang</span>
              </>
            )}
          </button>

          {user && role && (
            <div className="flex flex-col sm:flex-row items-center gap-3 w-full md:w-auto self-stretch md:self-auto justify-end">
              {/* Interactive Jalur / Proyek Selector Dropdown */}
              {isProjectSwitcherLocked ? (
                <div className="flex items-center gap-2 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl w-full sm:w-auto sm:max-w-[320px] lg:max-w-[420px] truncate shadow-inner" title={isGuestJalurLocked ? 'Link Tamu Khusus 1 Jalur (Terkunci)' : 'Jalur dikunci oleh akun operator'}>
                  <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-[9px] font-extrabold text-amber-300 uppercase tracking-wider shrink-0">Jalur:</span>
                  <span className="text-xs font-extrabold text-white truncate font-sans">
                    {projects.find(p => p.id === activeProjectId)?.name || 'MEMUAT...'}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-2 bg-slate-900/90 hover:bg-slate-900 border border-amber-500/40 hover:border-amber-400 px-3 py-1 rounded-xl w-full sm:w-auto sm:max-w-[340px] lg:max-w-[440px] shadow-sm transition-all group">
                  <Briefcase className="w-3.5 h-3.5 text-amber-400 shrink-0 group-hover:text-amber-300" />
                  <span className="text-[9px] font-extrabold text-amber-300 uppercase tracking-wider shrink-0">Jalur:</span>
                  <select
                    id="header_active_project_select"
                    value={activeProjectId}
                    onChange={(e) => {
                      const newId = e.target.value;
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                    className="bg-transparent text-xs font-extrabold text-white focus:outline-none focus:ring-0 cursor-pointer w-full truncate font-sans py-0.5"
                    title="Klik untuk memilih & beralih ke Jalur Transmisi lain"
                  >
                    {projects.map((proj) => (
                      <option key={proj.id} value={proj.id} className="bg-slate-950 text-white font-semibold py-1">
                        {proj.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                {/* Sync Button & Connection Status */}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleManualSync(false)}
                    disabled={isLoadingData}
                    className="p-1.5 bg-white/5 hover:bg-white/10 text-slate-300 rounded-lg border border-white/10 hover:border-white/20 transition-all inline-flex items-center gap-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                    title="Sinkronisasi Ulang Data Master Google Sheets"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>

                  {isLiveGoogleConnected ? (
                    <span 
                      onClick={() => handleManualSync(false)}
                      className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-md flex items-center gap-1.5 font-mono cursor-pointer hover:bg-emerald-500/20 transition-all"
                      title="Terhubung Live ke Google Spreadsheet. Klik untuk sinkronisasi."
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                      Live Sheets
                    </span>
                  ) : role === 'GUEST' && projects.find(p => p.id === activeProjectId)?.publicCsvUrl ? (
                    <span 
                      onClick={() => handleManualSync(false)}
                      className="text-[9px] font-bold text-sky-400 bg-sky-500/10 border border-sky-500/20 px-2.5 py-1 rounded-md flex items-center gap-1.5 font-mono cursor-pointer hover:bg-sky-500/20 transition-all"
                      title="Mode Tamu: Terhubung ke Tautan Publik CSV Google Sheets. Klik untuk memuat ulang data."
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse"></span>
                      Web CSV Live
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleManualSync(true)}
                      className="text-[9px] font-bold text-amber-400 bg-amber-500/15 border border-amber-500/30 px-2 py-1 rounded-md flex items-center gap-1 font-mono hover:bg-amber-500/25 transition-all cursor-pointer"
                      title={role === 'GUEST' ? "Mode Tamu (Read-Only). Klik untuk memuat ulang data." : "Menggunakan Data Cadangan Cloud. Klik untuk menghubungkan Google Account & Sync Live"}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                      {role === 'GUEST' ? 'Mode Tamu' : 'Mode Cadangan (Hubungkan)'}
                    </button>
                  )}
                </div>

                {/* FIELD-Only Notification Bell (ALWAYS visible for FIELD, even at 0; NOT shown to Admin/QC!) */}
                {role === 'FIELD' && (() => {
                  const revCount = fieldNotifications.revisions.length;
                  const trabasCount = fieldNotifications.readyTrabas.length;
                  const totalNotif = revCount + trabasCount;
                  return (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        onClick={() => setIsFieldNotifOpen(prev => !prev)}
                        className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black transition-all cursor-pointer shrink-0 ${
                          revCount > 0
                            ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-500/40'
                            : trabasCount > 0
                            ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/40'
                            : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/15'
                        }`}
                        title={
                          totalNotif > 0
                            ? `Notifikasi QC: ${revCount} Revisi/Batal Approve, ${trabasCount} Siap Upload Trabas`
                            : 'Notifikasi QC: Belum ada revisi atau bidang siap Upload Trabas'
                        }
                      >
                        <Bell className={`w-3.5 h-3.5 shrink-0 ${revCount > 0 ? 'animate-bounce text-rose-400' : trabasCount > 0 ? 'text-emerald-400' : 'text-slate-400'}`} />
                        {revCount > 0 ? (
                          <span>
                            {revCount} Revisi{trabasCount > 0 ? ` · ${trabasCount} Trabas` : ''}
                          </span>
                        ) : trabasCount > 0 ? (
                          <span>{trabasCount} Siap Trabas</span>
                        ) : (
                          <span>0</span>
                        )}
                        {totalNotif > 0 && (
                          <span className={`w-2 h-2 rounded-full ${revCount > 0 ? 'bg-rose-500' : 'bg-emerald-500'} animate-ping absolute -top-0.5 -right-0.5`} />
                        )}
                      </button>

                      {isFieldNotifOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-40"
                            onClick={() => setIsFieldNotifOpen(false)}
                          />
                          <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-slate-900 border border-white/15 shadow-2xl z-50 overflow-hidden animate-fadeIn">
                            <div className="px-4 py-3 bg-slate-950/80 border-b border-white/10 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Bell className="w-4 h-4 text-amber-400" />
                                <span className="text-xs font-extrabold text-white">Notifikasi QC (Tim Input)</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setIsFieldNotifOpen(false)}
                                className="text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>

                            <div className="max-h-80 overflow-y-auto p-3 space-y-2.5 scrollbar-thin">
                              {totalNotif === 0 ? (
                                <div className="py-6 px-3 text-center space-y-1.5">
                                  <CheckSquare className="w-7 h-7 text-emerald-400 mx-auto opacity-80" />
                                  <p className="text-xs font-bold text-white">Semua Aman — Belum Ada Notifikasi</p>
                                  <p className="text-[11px] text-slate-400 leading-relaxed">
                                    Jika Tim QC mengembalikan bidang untuk revisi, membatalkan approval, atau menyetujui bidang agar siap Upload Trabas, pemberitahuan akan langsung muncul di lonceng ini.
                                  </p>
                                </div>
                              ) : (
                                <>
                                  {revCount > 0 && (
                                    <div className="space-y-1.5">
                                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-rose-300 px-1">
                                        Perlu Revisi &amp; Batal Approve ({revCount})
                                      </p>
                                      {fieldNotifications.revisions.slice(0, 5).map((rec, idx) => (
                                        <button
                                          key={`notif-rev-${rec.ID_UNIK || rec.CODE}-${idx}`}
                                          type="button"
                                          onClick={() => {
                                            setIsFieldNotifOpen(false);
                                            setSelectedRecordForEdit(rec);
                                            setActiveMenu('input');
                                            setTimeout(() => {
                                              document.getElementById('sip_form_card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                            }, 180);
                                          }}
                                          className="w-full text-left p-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 transition-all cursor-pointer space-y-0.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-[11px] font-extrabold text-amber-300 truncate">{rec.CODE}</span>
                                            <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0 ${
                                              rec.QC_STATUS === 'REVOKED'
                                                ? 'bg-amber-500/20 text-amber-300'
                                                : 'bg-rose-500/20 text-rose-300'
                                            }`}>
                                              {rec.QC_STATUS === 'REVOKED' ? 'Batal Approve' : 'Revisi QC'}
                                            </span>
                                          </div>
                                          <p className="text-[11px] font-bold text-white truncate">{rec.NAMA || '-'}</p>
                                          {(rec.QC_NOTES || rec.KEKURANGAN_BERKAS) && (
                                            <p className="text-[10px] text-slate-300 line-clamp-2">
                                              {rec.QC_NOTES || rec.KEKURANGAN_BERKAS}
                                            </p>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  {trabasCount > 0 && (
                                    <div className="space-y-1.5">
                                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300 px-1">
                                        Lolos QC · Siap Upload Trabas ({trabasCount})
                                      </p>
                                      {fieldNotifications.readyTrabas.slice(0, 5).map((rec, idx) => (
                                        <button
                                          key={`notif-trabas-${rec.ID_UNIK || rec.CODE}-${idx}`}
                                          type="button"
                                          onClick={() => {
                                            setIsFieldNotifOpen(false);
                                            setSelectedRecordForEdit(rec);
                                            setActiveMenu('input');
                                            setTimeout(() => {
                                              document.getElementById('sip_field_qc_inbox')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                            }, 180);
                                          }}
                                          className="w-full text-left p-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 transition-all cursor-pointer space-y-0.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-[11px] font-extrabold text-amber-300 truncate">{rec.CODE}</span>
                                            <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 shrink-0">
                                              Siap Trabas
                                            </span>
                                          </div>
                                          <p className="text-[11px] font-bold text-white truncate">{rec.NAMA || '-'}</p>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>

                            <div className="p-2.5 bg-slate-950/70 border-t border-white/10">
                              <button
                                type="button"
                                onClick={() => {
                                  setIsFieldNotifOpen(false);
                                  setActiveMenu('input');
                                  setTimeout(() => {
                                    document.getElementById('sip_field_qc_inbox')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                  }, 180);
                                }}
                                className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-extrabold cursor-pointer transition-all"
                              >
                                Buka Menu Input &amp; Kotak Notifikasi →
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                {/* QC-Only Notification Bell (ALWAYS visible for QC & QC Baru, scoped to their assignedDesas; NOT shown to Admin!) */}
                {isQcRole && (() => {
                  const resubCount = qcNotifications.resubmissions.length;
                  const newCount = qcNotifications.newSubmissions.length;
                  const totalQc = qcNotifications.allIncoming.length;
                  return (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        onClick={() => setIsQcNotifOpen(prev => !prev)}
                        className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black transition-all cursor-pointer shrink-0 ${
                          totalQc > 0
                            ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/45'
                            : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/15'
                        }`}
                        title={
                          totalQc > 0
                            ? `Antrean QC: ${totalQc} bidang siap diperiksa (${newCount} baru, ${resubCount} revisi masuk lagi)`
                            : 'Notifikasi QC: Belum ada bidang baru yang diajukan untuk QC'
                        }
                      >
                        <Bell className={`w-3.5 h-3.5 shrink-0 ${totalQc > 0 ? 'animate-bounce text-amber-400' : 'text-slate-400'}`} />
                        {totalQc > 0 ? (
                          <span>{totalQc} Siap QC</span>
                        ) : (
                          <span>0</span>
                        )}
                        {totalQc > 0 && (
                          <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping absolute -top-0.5 -right-0.5" />
                        )}
                      </button>

                      {isQcNotifOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-40"
                            onClick={() => setIsQcNotifOpen(false)}
                          />
                          <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-slate-900 border border-white/15 shadow-2xl z-50 overflow-hidden animate-fadeIn">
                            <div className="px-4 py-3 bg-slate-950/80 border-b border-white/10 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <Bell className="w-4 h-4 text-amber-400 shrink-0" />
                                <div className="min-w-0">
                                  <span className="text-xs font-extrabold text-white block">Notifikasi Pengajuan QC</span>
                                  {normalizedAssignedDesas.length > 0 && (
                                    <span className="text-[10px] text-sky-300 font-semibold truncate block">
                                      Desa Tugas: {normalizedAssignedDesas.join(', ')}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setIsQcNotifOpen(false)}
                                className="text-slate-400 hover:text-white p-0.5 rounded cursor-pointer shrink-0"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>

                            <div className="max-h-80 overflow-y-auto p-3 space-y-2.5 scrollbar-thin">
                              {totalQc === 0 ? (
                                <div className="py-6 px-3 text-center space-y-1.5">
                                  <CheckSquare className="w-7 h-7 text-emerald-400 mx-auto opacity-80" />
                                  <p className="text-xs font-bold text-white">Antrean QC Kosong</p>
                                  <p className="text-[11px] text-slate-400 leading-relaxed">
                                    Belum ada bidang baru yang diajukan Tim Input pada desa tugas Anda. Jika ada bidang baru diajukan untuk QC, notifikasi otomatis muncul di sini.
                                  </p>
                                </div>
                              ) : (
                                <>
                                  {resubCount > 0 && (
                                    <div className="space-y-1.5">
                                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-sky-300 px-1">
                                        Revisi Masuk Lagi ({resubCount})
                                      </p>
                                      {qcNotifications.resubmissions.slice(0, 5).map((rec, idx) => (
                                        <button
                                          key={`qc-resub-${rec.ID_UNIK || rec.CODE}-${idx}`}
                                          type="button"
                                          onClick={() => {
                                            setIsQcNotifOpen(false);
                                            setSelectedRecordForQcInspect(rec);
                                            setActiveMenu('qc');
                                          }}
                                          className="w-full text-left p-2.5 rounded-xl bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 transition-all cursor-pointer space-y-0.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-[11px] font-extrabold text-amber-300 truncate">{rec.CODE}</span>
                                            <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-300 shrink-0">
                                              Revisi Masuk Lagi
                                            </span>
                                          </div>
                                          <p className="text-[11px] font-bold text-white truncate">
                                            {rec.NAMA || '-'} <span className="text-slate-400 font-normal">· Desa {rec.DESA}</span>
                                          </p>
                                          <p className="text-[10px] text-slate-300 truncate">
                                            Pengaju: {rec.DIAJUKAN_OLEH || 'Tim Input'} {rec.TGL_AJUKAN_QC ? `(${rec.TGL_AJUKAN_QC})` : ''}
                                          </p>
                                          {rec.CATATAN_PENGINPUT && (
                                            <p className="text-[10px] text-amber-300 line-clamp-1">
                                              Catatan: {rec.CATATAN_PENGINPUT}
                                            </p>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  {newCount > 0 && (
                                    <div className="space-y-1.5">
                                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-amber-300 px-1">
                                        Pengajuan Baru Siap QC ({newCount})
                                      </p>
                                      {qcNotifications.newSubmissions.slice(0, 6).map((rec, idx) => (
                                        <button
                                          key={`qc-new-${rec.ID_UNIK || rec.CODE}-${idx}`}
                                          type="button"
                                          onClick={() => {
                                            setIsQcNotifOpen(false);
                                            setSelectedRecordForQcInspect(rec);
                                            setActiveMenu('qc');
                                          }}
                                          className="w-full text-left p-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 transition-all cursor-pointer space-y-0.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-[11px] font-extrabold text-amber-300 truncate">{rec.CODE}</span>
                                            <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 shrink-0">
                                              Baru Diajukan
                                            </span>
                                          </div>
                                          <p className="text-[11px] font-bold text-white truncate">
                                            {rec.NAMA || '-'} <span className="text-slate-400 font-normal">· Desa {rec.DESA}</span>
                                          </p>
                                          <p className="text-[10px] text-slate-300 truncate">
                                            Pengaju: {rec.DIAJUKAN_OLEH || 'Tim Input'} {rec.TGL_AJUKAN_QC ? `(${rec.TGL_AJUKAN_QC})` : ''}
                                          </p>
                                          {rec.CATATAN_PENGINPUT && (
                                            <p className="text-[10px] text-slate-300 line-clamp-1">
                                              Catatan: {rec.CATATAN_PENGINPUT}
                                            </p>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>

                            <div className="p-2.5 bg-slate-950/70 border-t border-white/10">
                              <button
                                type="button"
                                onClick={() => {
                                  setIsQcNotifOpen(false);
                                  setActiveMenu('qc');
                                }}
                                className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-extrabold cursor-pointer transition-all"
                              >
                                Buka Antrean Siap QC ({totalQc}) →
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                {/* ADMIN-Only Live Online Users Pill + Quick Monitor Popover */}
                {role === 'ADMIN' && (
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsOnlineUsersPopoverOpen(prev => !prev)}
                      className="relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-black transition-all cursor-pointer shrink-0 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/35"
                      title={`Pengguna Online Saat Ini: ${liveOnlineSessions.length} Online (${recentSessions24h.length} sesi 24 jam terakhir)`}
                    >
                      <span className={`w-2 h-2 rounded-full shrink-0 ${liveOnlineSessions.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`}></span>
                      <Users className="w-3.5 h-3.5 shrink-0" />
                      <span>{liveOnlineSessions.length} Online</span>
                    </button>

                    {isOnlineUsersPopoverOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-40"
                          onClick={() => setIsOnlineUsersPopoverOpen(false)}
                        />
                        <div className="absolute right-0 mt-2 w-80 sm:w-96 max-h-[70vh] flex flex-col bg-slate-900 border border-white/15 rounded-2xl shadow-2xl z-50 overflow-hidden">
                          <div className="px-4 py-3 bg-slate-950/80 border-b border-white/10 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                              <span className="text-xs font-extrabold text-white">
                                Pengguna Online ({liveOnlineSessions.length})
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setIsOnlineUsersPopoverOpen(false)}
                              className="p-1 text-slate-400 hover:text-white rounded-md cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="overflow-y-auto divide-y divide-white/5 p-2 space-y-1 max-h-[360px]">
                            {presenceError && (
                              <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-200">
                                {presenceError}
                              </div>
                            )}
                            {recentSessions24h.length === 0 ? (
                              <div className="py-8 text-center text-[11px] text-slate-400">
                                Belum ada sesi login terekam saat ini.
                              </div>
                            ) : (
                              recentSessions24h.slice(0, 15).map((sess) => {
                                const isLive = isSessionLiveOnline(sess, presenceNowTick);
                                const roleLabel =
                                  sess.role === 'ADMIN' ? 'Admin' :
                                  sess.role === 'FIELD' ? 'Lapangan' :
                                  sess.role === 'QC' ? 'QC' :
                                  sess.role === 'QC_ONLY' ? 'QC Baru' :
                                  sess.role === 'GUEST' ? 'Tamu' : 'Pilih Peran';
                                const diffMin = Math.max(0, Math.floor((presenceNowTick - (sess.lastSeenAt || 0)) / 60000));
                                return (
                                  <div key={sess.sessionId} className={`p-2.5 rounded-xl ${isLive ? 'bg-emerald-950/20' : 'opacity-65'}`}>
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className={`w-2 h-2 rounded-full shrink-0 ${isLive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`}></span>
                                        <span className="text-[11px] font-black text-white uppercase truncate">
                                          {sess.operatorName || sess.userEmail}
                                        </span>
                                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-white/10 text-amber-300 font-bold uppercase shrink-0">
                                          {roleLabel}
                                        </span>
                                      </div>
                                      <span className={`text-[9px] font-mono shrink-0 ${isLive ? 'text-emerald-300 font-bold' : 'text-slate-400'}`}>
                                        {isLive ? 'Online' : `${diffMin} mnt lalu`}
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-400 mt-1 truncate pl-4">
                                      {sess.userEmail} &bull; {sess.activeMenuLabel}
                                    </div>
                                    <div className="text-[9px] text-amber-300/80 truncate pl-4">
                                      {sess.projectName}
                                    </div>
                                  </div>
                                );
                              })
                            )}
                          </div>

                          <div className="p-2.5 bg-slate-950/70 border-t border-white/10">
                            <button
                              type="button"
                              onClick={() => {
                                setIsOnlineUsersPopoverOpen(false);
                                setLogsPreferredTab('online');
                                setActiveMenu('logs');
                              }}
                              className="w-full py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl text-xs font-black cursor-pointer transition-all"
                            >
                              Buka Monitor Lengkap Pengguna Online →
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Role Badge and Switch */}
                <div className="flex items-center gap-2 pl-2.5 border-l border-white/10 shrink-0">
                  {operatorName && (
                    <div className="flex flex-col text-right pr-1">
                      <span className="text-[10px] font-extrabold text-slate-200 uppercase leading-none">{operatorName}</span>
                      <span className="text-[8px] font-mono text-amber-400 mt-0.5">
                        {normalizedAssignedDesas.length > 0
                          ? `Desa: ${normalizedAssignedDesas.slice(0, 2).join(', ')}${normalizedAssignedDesas.length > 2 ? ` +${normalizedAssignedDesas.length - 2}` : ''}`
                          : 'Operator'}
                      </span>
                    </div>
                  )}
                  <span className={`text-[10px] font-extrabold px-2.5 py-1 rounded-lg border uppercase tracking-wider ${
                    role === 'ADMIN' ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' :
                    role === 'FIELD' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' :
                    role === 'QC' ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' :
                    role === 'QC_ONLY' ? 'bg-sky-500/15 text-sky-300 border-sky-500/35' :
                    'bg-slate-500/15 text-slate-300 border-slate-500/30'
                  }`} title={`Peran saat ini: ${role === 'QC_ONLY' ? 'QC Baru (Khusus QC)' : role}`}>
                    {role === 'ADMIN' ? 'Admin' : role === 'FIELD' ? 'Lapangan' : role === 'QC' ? 'QC' : role === 'QC_ONLY' ? 'QC Baru' : 'Tamu'}
                  </span>

                  <button
                    onClick={() => setIsTutorialModalOpen(true)}
                    className="p-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 rounded-lg border border-amber-500/30 hover:border-amber-500/50 transition-all text-[10px] font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
                    title="Buku Panduan Pengguna & Tutorial Resmi (PDF)"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-amber-400" />
                    <span className="hidden md:inline">Buku Panduan (PDF)</span>
                    <span className="md:hidden">Panduan</span>
                  </button>

                  <button
                    onClick={handleSwitchRole}
                    className="p-1.5 bg-white/5 hover:bg-white/10 text-slate-300 rounded-lg border border-white/10 hover:border-white/20 transition-all text-[10px] font-bold cursor-pointer shrink-0"
                    title="Ganti Jalur Proyek atau Hak Akses / Peran"
                  >
                    Ganti Jalur/Peran
                  </button>
                </div>

                {/* Profile Image & Logout */}
                <div className="flex items-center gap-2 pl-2.5 border-l border-white/10 shrink-0">
                  {user.photoURL ? (
                    <img src={user.photoURL} alt={user.displayName} referrerPolicy="no-referrer" className="w-7 h-7 rounded-full border border-white/10" />
                  ) : (
                    <div className="w-7 h-7 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center font-bold text-xs shrink-0">
                      {user.displayName?.charAt(0) || user.email?.charAt(0) || 'U'}
                    </div>
                  )}
                  <button
                    onClick={handleLogout}
                    className="p-1.5 hover:bg-rose-500/15 text-rose-400 hover:text-rose-300 rounded-lg transition-colors cursor-pointer"
                    title="Keluar Google Account"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* 2. AUTHENTICATION & PORTAL LOGINS GATE */}
      {pendingGuestSlug ? (
        <main className="flex-1 max-w-xl mx-auto w-full px-6 py-16 flex flex-col justify-center items-center z-10">
          <div className="bg-slate-900/95 rounded-3xl p-8 w-full shadow-2xl border border-emerald-500/30 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <RefreshCw className="w-6 h-6 text-emerald-400 animate-spin" />
            </div>
            <h2 className="text-lg font-black text-white uppercase tracking-tight">Membuka Portal Tamu Jalur...</h2>
            <p className="text-xs text-slate-400 font-mono">Memverifikasi kode tautan: /t/{pendingGuestSlug}</p>
          </div>
        </main>
      ) : guestLinkError ? (
        <main className="flex-1 max-w-xl mx-auto w-full px-6 py-16 flex flex-col justify-center items-center z-10">
          <div className="bg-slate-900/95 rounded-3xl p-8 w-full shadow-2xl border border-rose-500/30 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center">
              <ShieldAlert className="w-6 h-6 text-rose-400" />
            </div>
            <h2 className="text-lg font-black text-white uppercase tracking-tight">Link Tamu Tidak Valid</h2>
            <p className="text-xs text-slate-300 leading-relaxed">{guestLinkError}</p>
            <button
              type="button"
              onClick={() => {
                setGuestLinkError(null);
                navigate('/', { replace: true });
              }}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer"
            >
              Kembali ke Halaman Login
            </button>
          </div>
        </main>
      ) : (!user || !token) ? (
        // A. Google Authentication Landing Card (Needs authorization first) - Ventura VSS Corporate Theme
        <main className="flex-1 max-w-5xl mx-auto w-full px-4 sm:px-6 py-8 md:py-12 flex flex-col justify-center items-center z-10" id="sip_auth_landing">
          
          {/* Main Hero Container */}
          <div className="w-full max-w-2xl space-y-6">
            
            {/* Top Brand Header Card */}
            <div className="bg-slate-900/95 rounded-3xl overflow-hidden p-7 sm:p-10 text-center space-y-6 shadow-2xl border border-amber-500/25 relative">
              {/* Subtle top accent bar in VSS Gold */}
              <div className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-amber-600 via-amber-400 to-yellow-500"></div>

              <div className="mx-auto w-16 h-16 bg-amber-500/15 text-amber-400 rounded-2xl flex items-center justify-center border border-amber-500/30 shadow-lg shadow-amber-500/10">
                <Globe className="w-8 h-8 text-amber-400" />
              </div>

              <div className="space-y-2">
                <div className="inline-flex items-center gap-2 bg-amber-500/10 border border-amber-500/20 px-3 py-1 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                  <span className="text-[10px] font-black text-amber-300 uppercase tracking-widest">
                    PT. VENTURA SKALA SIMETRIS
                  </span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight uppercase font-sans">
                  Sistem Informasi Pertanahan & GIS
                </h2>
                <p className="text-slate-300 text-xs sm:text-sm leading-relaxed max-w-lg mx-auto font-normal">
                  Platform terpadu inventarisasi pengadaan tanah, survei tegakan & bangunan, pemetaan spasial koridor Right of Way (RoW), serta penyusunan daftar nominatif jalur transmisi.
                </p>
              </div>

              {/* Quick Insight Overview Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 text-left">
                <div className="p-3 bg-slate-950/80 rounded-xl border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-amber-400 font-bold text-xs">
                    <MapIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>Peta Spasial GIS</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-tight">
                    Visualisasi batas poligon bidang, tapak tower, dan as jalur transmisi interaktif.
                  </p>
                </div>

                <div className="p-3 bg-slate-950/80 rounded-xl border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-emerald-400 font-bold text-xs">
                    <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                    <span>Daftar Nominatif</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-tight">
                    Sinkronisasi berkas kepemilikan, alas hak, NIK, dan kompensasi tanam tumbuh.
                  </p>
                </div>

                <div className="p-3 bg-slate-950/80 rounded-xl border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-sky-400 font-bold text-xs">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>QC & Administrasi</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-tight">
                    Validasi berlapis data lapangan, mutasi pecah/gabung bidang, & ekspor laporan.
                  </p>
                </div>
              </div>

              {/* Detect if inside iframe and render warning */}
              {typeof window !== 'undefined' && window.self !== window.top && !authError && (
                <div className="p-3.5 bg-amber-500/10 border border-amber-500/20 text-slate-300 text-xs rounded-xl text-left space-y-2 leading-relaxed">
                  <div className="flex items-center gap-2 text-amber-400 font-bold">
                    <Info className="w-4 h-4 shrink-0 text-amber-400" />
                    <span className="uppercase tracking-wider text-[10px]">Perhatian Akses Iframe</span>
                  </div>
                  <p className="text-[11px]">
                    Jika popup Google Sign-In terhalang pembatasan browser, Anda dapat membuka portal langsung di jendela baru:
                  </p>
                  <a 
                    href={window.location.href} 
                    target="_blank" 
                    rel="noopener noreferrer" 
                    className="w-full flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs py-2 px-3 rounded-lg transition-all"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Buka Aplikasi di Tab Baru
                  </a>
                </div>
              )}

              {authError && (
                <div className="p-3.5 bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs font-semibold rounded-xl flex items-start gap-2 text-left">
                  <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div className="flex-1">{authError}</div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="space-y-3 pt-1">
                <button 
                  onClick={handleLogin}
                  disabled={isLoggingIn}
                  className="w-full flex items-center justify-center gap-3 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black rounded-xl px-5 py-3.5 text-sm transition-all cursor-pointer shadow-lg shadow-amber-500/20 active:scale-[0.99]"
                >
                  <div className="flex items-center justify-center gap-3">
                    <div className="shrink-0 bg-white p-1 rounded-md">
                      <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block', width: '18px', height: '18px' }}>
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                        <path fill="none" d="M0 0h48v48H0z"></path>
                      </svg>
                    </div>
                    <span className="text-xs uppercase tracking-wider font-extrabold text-slate-950">
                      {isLoggingIn ? 'Menghubungkan Akun...' : 'Masuk Dengan Akun Google (Operator / Admin)'}
                    </span>
                  </div>
                </button>

                <div className="flex items-center justify-center gap-2 text-slate-600">
                  <span className="h-px bg-white/10 flex-1"></span>
                  <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">ATAU</span>
                  <span className="h-px bg-white/10 flex-1"></span>
                </div>

                <button 
                  type="button"
                  onClick={handleDirectOperatorBypassLogin}
                  className="w-full flex items-center justify-center gap-2.5 bg-slate-900 hover:bg-slate-800 border border-amber-500/40 hover:border-amber-400 rounded-xl px-5 py-3 text-xs font-extrabold text-amber-300 hover:text-amber-200 transition-all cursor-pointer shadow-md"
                >
                  <Key className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>MASUK VIA USERNAME & PIN OPERATOR / ADMIN (TANPA POPUP)</span>
                </button>

                <button 
                  type="button"
                  onClick={handleGuestBypassLogin}
                  className="w-full flex items-center justify-center gap-2.5 bg-slate-950 hover:bg-slate-900 border border-amber-500/20 hover:border-amber-500/50 rounded-xl px-5 py-3 text-xs font-bold text-slate-200 hover:text-white transition-all cursor-pointer shadow-md"
                >
                  <UserCheck className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>MASUK SEBAGAI TAMU (MODE PANTAU / READ-ONLY)</span>
                </button>

                <button 
                  type="button"
                  onClick={() => setIsTutorialModalOpen(true)}
                  className="w-full flex items-center justify-center gap-2.5 bg-gradient-to-r from-amber-500/10 via-amber-500/20 to-amber-500/10 hover:from-amber-500/25 hover:to-amber-500/25 border border-amber-500/30 hover:border-amber-400 rounded-xl px-5 py-3 text-xs font-bold text-amber-300 hover:text-amber-200 transition-all cursor-pointer shadow-md"
                >
                  <BookOpen className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>BUKU PANDUAN PENGGUNA & TUTORIAL SISTEM (PDF)</span>
                </button>
              </div>

              {/* Bantuan & Hubungi Admin (WhatsApp & Email Icon Only) */}
              <div className="border-t border-white/10 pt-5 text-left">
                <div className="flex items-center justify-between gap-4 bg-slate-950/70 p-4 rounded-2xl border border-white/5">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <p className="text-xs font-bold text-white flex items-center gap-1.5">
                      <HelpCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      Pusat Bantuan & Layanan Informasi
                    </p>
                    <p className="text-[11px] text-slate-400 leading-snug">
                      Butuh bantuan akses, izin folder proyek, atau pertanyaan teknis? Hubungi admin kami:
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {/* WhatsApp Icon Button (Direct Click) */}
                    <a
                      href="https://wa.me/6281225085742?text=Halo%20Admin%20Ventura,%20saya%20membutuhkan%20informasi%20bantuan%20terkait%20Sistem%20Informasi%20Pertanahan%20VSS."
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-10 h-10 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center transition-all shadow-md hover:shadow-emerald-500/20 active:scale-95 cursor-pointer"
                      title="Hubungi Admin via WhatsApp"
                      aria-label="Hubungi Admin via WhatsApp"
                    >
                      <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                        <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/>
                      </svg>
                    </a>

                    {/* Email Icon Button (Direct Click) */}
                    <a
                      href="mailto:agungpambudi763@gmail.com?subject=Pertanyaan%20Sistem%20Informasi%20Pertanahan%20VSS"
                      className="w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 hover:text-amber-300 border border-white/10 flex items-center justify-center transition-all shadow-md active:scale-95 cursor-pointer"
                      title="Kirim Email ke Admin"
                      aria-label="Kirim Email ke Admin"
                    >
                      <Mail className="w-5 h-5" />
                    </a>
                  </div>
                </div>
              </div>

            </div>
          </div>
        </main>
      ) : !role ? (
        // B. Streamlined Gate based on Auth Type (Guest Bypass vs. Unified Operator/Admin Login)
        token === 'GUEST_BYPASS' ? (
          // 1. Streamlined Guest Gate (Request 2)
          <main className="flex-1 max-w-4xl mx-auto w-full px-6 py-12 flex flex-col justify-center items-center z-10" id="sip_role_gate_guest">
            <div className="glass-card rounded-3xl p-8 md:p-10 max-w-lg w-full shadow-2xl border border-white/10 space-y-6 animate-fadeIn">
              <div className="text-center space-y-2">
                <div className="w-12 h-12 bg-emerald-500/10 text-emerald-400 rounded-xl flex items-center justify-center border border-white/5 mx-auto">
                  <Briefcase className="w-6 h-6" />
                </div>
                <h2 className="text-xl font-black text-white uppercase tracking-tight font-sans">Masuk Mode Tamu</h2>
                <p className="text-xs text-slate-400 leading-normal max-w-xs mx-auto">
                  Silakan pilih jalur transmisi / proyek yang ingin Anda pantau (Read-Only).
                </p>
              </div>

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="guest_project_select" className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider block">
                    Pilih Jalur Transmisi / Proyek
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-emerald-400">
                      <Briefcase className="w-4 h-4" />
                    </span>
                    <select
                      id="guest_project_select"
                      value={activeProjectId}
                      onChange={(e) => {
                        setActiveProjectId(e.target.value);
                        localStorage.setItem('project_ventura_active_project_id', e.target.value);
                      }}
                      className="w-full pl-10 pr-4 py-3 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-emerald-500 cursor-pointer font-sans font-bold"
                    >
                      {projects.map((proj) => (
                        <option key={proj.id} value={proj.id} className="bg-slate-950 text-white font-semibold">
                          {proj.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex-1 py-2.5 bg-slate-900 border border-white/10 hover:bg-slate-950 text-slate-300 text-xs font-bold rounded-xl transition-all cursor-pointer"
                  >
                    Kembali
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRole('GUEST');
                      localStorage.setItem('project_ventura_role', 'GUEST');
                      setActiveMenu('dashboard');
                    }}
                    className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-lg shadow-emerald-600/25 cursor-pointer"
                  >
                    Masuk Dashboard
                  </button>
                </div>
              </div>
            </div>
          </main>
        ) : (
          // 2. Unified Operator & Admin Login Form (Request 3) - VSS Theme
          <main className="flex-1 max-w-4xl mx-auto w-full px-6 py-12 flex flex-col justify-center items-center z-10" id="sip_role_gate_auth">
            <div className="bg-slate-900/95 rounded-3xl p-8 md:p-10 max-w-lg w-full shadow-2xl border border-amber-500/25 space-y-6 animate-fadeIn relative overflow-hidden">
              <div className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-amber-600 via-amber-400 to-yellow-500"></div>
              
              <div className="text-center space-y-2">
                <div className="w-12 h-12 bg-amber-500/15 text-amber-400 rounded-xl flex items-center justify-center border border-amber-500/30 mx-auto">
                  <UserCheck className="w-6 h-6" />
                </div>
                <h2 className="text-xl font-black text-white uppercase tracking-tight font-sans">Masuk Akun Operator</h2>
                <p className="text-xs text-slate-400 leading-normal max-w-xs mx-auto">
                  Terhubung dengan Google Drive. Silakan masukkan kredensial Nama Pengguna & Sandi/PIN.
                </p>
              </div>

              <form onSubmit={handleVerifyOperator} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="op_login_username" className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">
                    Nama Pengguna (Username)
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                      <User className="w-4 h-4" />
                    </span>
                    <input
                      id="op_login_username"
                      type="text"
                      required
                      value={operatorLoginUsername}
                      onChange={(e) => setOperatorLoginUsername(e.target.value)}
                      placeholder="Masukkan nama pengguna..."
                      className="w-full pl-10 pr-4 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold font-sans"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between items-center">
                    <label htmlFor="op_login_password" className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">
                      Sandi Akses / PIN
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowPin(!showPin)}
                      className="text-[10px] text-amber-400 hover:text-amber-300 flex items-center gap-1 font-bold cursor-pointer"
                    >
                      {showPin ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      {showPin ? 'Sembunyikan' : 'Tampilkan'}
                    </button>
                  </div>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                      <Key className="w-4 h-4" />
                    </span>
                    <input
                      id="op_login_password"
                      type={showPin ? 'text' : 'password'}
                      required
                      value={operatorLoginPassword}
                      onChange={(e) => setOperatorLoginPassword(e.target.value)}
                      placeholder="Masukkan sandi atau PIN..."
                      className="w-full pl-10 pr-4 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                    />
                  </div>
                </div>

                {pinError && (
                  <div className="p-3 bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs rounded-lg font-semibold flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                    <p>{pinError}</p>
                  </div>
                )}

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex-1 py-2.5 bg-slate-950 border border-white/10 hover:bg-slate-900 text-slate-300 text-xs font-bold rounded-xl transition-all cursor-pointer"
                  >
                    Ganti Akun Google
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-400 active:bg-amber-600 text-slate-950 text-xs font-black rounded-xl transition-all shadow-lg shadow-amber-500/20 cursor-pointer"
                  >
                    Masuk Operator
                  </button>
                </div>
              </form>
            </div>
          </main>
        )
      ) : (
        /* 3. CORE APP VIEW (NAVBAR + VIEW PANEL) */
        <div className="flex-1 flex flex-col md:flex-row max-w-full w-full p-4 sm:p-6 lg:p-8 gap-6 relative" id="sip_main_layout">
          
          {/* Backdrop overlay when sidebar is auto-hiding and opened */}
          {!isSidebarPinned && isSidebarHovered && (
            <div 
              className="fixed inset-0 bg-black/50 backdrop-blur-xs z-45 transition-opacity duration-300"
              onClick={() => setIsSidebarHovered(false)}
            />
          )}

          {/* Floating trigger button and hover strip when unpinned */}
          {!isSidebarPinned && (
            <div className="fixed left-0 top-[120px] z-40 flex items-center">
              {/* Floating Tab Button */}
              <button
                onMouseEnter={() => setIsSidebarHovered(true)}
                onClick={() => setIsSidebarHovered(true)}
                className="p-3 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-r-2xl shadow-xl border border-l-0 border-amber-400/50 transition-all hover:pr-5 cursor-pointer flex items-center justify-center group font-black"
                title="Arahkan kursor atau klik untuk membuka menu"
              >
                <Menu className="w-4 h-4 group-hover:scale-110 transition-all text-slate-950" />
              </button>
              
              {/* Secret hover-trigger border zone */}
              <div 
                onMouseEnter={() => setIsSidebarHovered(true)}
                className="fixed inset-y-0 left-0 w-3.5 z-30"
              />
            </div>
          )}

          {/* Menu Sidebar */}
          <aside 
            onMouseEnter={() => setIsSidebarHovered(true)}
            onMouseLeave={() => setIsSidebarHovered(false)}
            className={`
              transition-all duration-300 ease-in-out shadow-lg flex flex-col gap-1.5 shrink-0
              ${isSidebarPinned 
                ? 'md:w-64 glass-card p-4 rounded-2xl h-fit border-amber-500/15' 
                : `fixed top-0 left-0 h-full w-72 p-6 z-50 bg-slate-950/98 backdrop-blur-md border-r border-amber-500/20 shadow-2xl transform ${
                    isSidebarHovered ? 'translate-x-0' : '-translate-x-full'
                  }`
              }
            `}
          >
            {/* Sidebar Title with Pinned/Unpinned toggle button */}
            <div className="flex items-center justify-between border-b border-white/5 pb-2.5 mb-2.5 px-1">
              <span className="text-[10px] font-extrabold text-amber-400 tracking-wider uppercase">
                Menu Aplikasi VSS
              </span>
              <button
                type="button"
                onClick={() => {
                  const newPinned = !isSidebarPinned;
                  setIsSidebarPinned(newPinned);
                  localStorage.setItem('project_ventura_sidebar_pinned', String(newPinned));
                }}
                className="p-1.5 text-slate-400 hover:text-white hover:bg-white/5 rounded-lg transition-all cursor-pointer"
                title={isSidebarPinned ? "Sembunyikan menu otomatis (Auto-hide)" : "Sematkan menu di samping (Pinned)"}
              >
                {isSidebarPinned ? (
                  <Pin className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Pin className="w-3.5 h-3.5 rotate-45 text-slate-500 hover:text-amber-400" />
                )}
              </button>
            </div>

            {/* Menu 1. Dashboard Utama - All roles can see */}
            <button
              onClick={() => {
                setActiveMenu('dashboard');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'dashboard' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <LayoutGrid className="w-4 h-4 shrink-0" />
              1. Dashboard Utama
            </button>

            {/* Menu 1.1. Daftar Nominatif - All roles can see */}
            <button
              onClick={() => {
                setActiveMenu('nominatif');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'nominatif' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              1.1. Daftar Nominatif
            </button>

            {/* Menu 1.2. Peta Spasial (GIS) - All roles can see */}
            <button
              onClick={() => {
                setActiveMenu('map');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'map' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              1.2. Peta Spasial (GIS)
            </button>

            {/* Menu 1.3. Peta Bidang Tanah - All roles can see */}
            <button
              onClick={() => {
                setActiveMenu('map_span');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'map_span' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              1.3. Peta Bidang Tanah
            </button>

            {/* Menu 1.3B. Editor & Split Peta PostGIS - Admin Only */}
            {role === 'ADMIN' && (
              <button
                onClick={() => {
                  setActiveMenu('map_editor');
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                  activeMenu === 'map_editor' 
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-inner' 
                    : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                }`}
              >
                <Scissors className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                1.3B. Editor &amp; Split Peta
              </button>
            )}

            {/* Menu 1.4. Resume Project - All roles can see */}
            <button
              id="sidebar_menu_resume_project_btn"
              onClick={() => {
                setActiveMenu('resume_project');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'resume_project' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <Landmark className="w-3.5 h-3.5 shrink-0 text-yellow-400" />
              1.4. Resume Project
            </button>

            {/* Menu 1.5. Surat Instansi - All roles can see */}
            <button
              id="sidebar_menu_surat_instansi_btn"
              onClick={() => {
                setActiveMenu('surat_instansi');
                if (!isSidebarPinned) setIsSidebarHovered(false);
              }}
              className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                activeMenu === 'surat_instansi' 
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                  : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
              }`}
            >
              <Mail className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              1.5. Surat Instansi
            </button>

            {/* Menu 2. Input & Edit Lahan - Locked for Guests & QC Baru (QC_ONLY) */}
            {canEditLahan && (
              <button
                onClick={() => {
                  setActiveMenu('input');
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                  activeMenu === 'input' 
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                    : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                }`}
              >
                <Database className="w-4 h-4 shrink-0" />
                2. Input & Edit Lahan
              </button>
            )}

            {/* Menu 3. Verifikasi & QC - Admin, QC, and QC Baru (QC_ONLY) */}
            {(role === 'ADMIN' || isQcRole) && (
              <>
                <button
                  onClick={() => {
                    setActiveMenu('qc');
                    if (!isSidebarPinned) setIsSidebarHovered(false);
                  }}
                  className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                    activeMenu === 'qc' 
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                      : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                  }`}
                >
                  <CheckSquare className="w-4 h-4 shrink-0" />
                  <span className="flex-1">3. Verifikasi &amp; QC</span>
                  {isQcRole && qcNotifications.allIncoming.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-black leading-none">
                      {qcNotifications.allIncoming.length}
                    </span>
                  )}
                </button>

                {/* Menu 3.1. Sanding Data (Peta vs Input) */}
                <button
                  onClick={() => {
                    setActiveMenu('qc_sanding');
                    if (!isSidebarPinned) setIsSidebarHovered(false);
                  }}
                  className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                    activeMenu === 'qc_sanding' 
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                      : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                  }`}
                >
                  <GitCompare className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                  3.1. Sanding Data (Peta vs Input)
                </button>

                {/* Menu 3.2. Sanding Data ESDM (PDF vs Input) */}
                <button
                  onClick={() => {
                    setActiveMenu('qc_sanding_esdm');
                    if (!isSidebarPinned) setIsSidebarHovered(false);
                  }}
                  className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                    activeMenu === 'qc_sanding_esdm' 
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                      : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                  3.2. Sanding Data ESDM (PDF)
                </button>

                {/* Menu 3.3. QC Repetisi Tanaman Per Bidang */}
                <button
                  onClick={() => {
                    setActiveMenu('qc_tanaman');
                    if (!isSidebarPinned) setIsSidebarHovered(false);
                  }}
                  className={`w-full text-left pl-7 pr-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                    activeMenu === 'qc_tanaman' 
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                      : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                  }`}
                >
                  <Sprout className="w-3.5 h-3.5 shrink-0 text-purple-400" />
                  3.3. QC Repetisi Tanaman
                </button>
              </>
            )}

            {/* Menu 3.3. QC Repetisi Tanaman (For FIELD role too) */}
            {role === 'FIELD' && (
              <button
                onClick={() => {
                  setActiveMenu('qc_tanaman');
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                  activeMenu === 'qc_tanaman' 
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                    : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                }`}
              >
                <Sprout className="w-4 h-4 shrink-0 text-purple-400" />
                3.3. QC Repetisi Tanaman
              </button>
            )}

            {/* Menu 4. Log Aktivitas - Admin only */}
            {role === 'ADMIN' && (
              <button
                onClick={() => {
                  setLogsPreferredTab('activity');
                  setActiveMenu('logs');
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                  activeMenu === 'logs' 
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                    : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                }`}
              >
                <Clock className="w-4 h-4 shrink-0" />
                4. Log Aktivitas
              </button>
            )}

            {/* Menu 5. Manajemen Proyek - Admin only */}
            {role === 'ADMIN' && (
              <button
                onClick={() => {
                  setActiveMenu('project');
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2.5 cursor-pointer ${
                  activeMenu === 'project' 
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-inner' 
                    : 'text-slate-400 hover:bg-white/5 hover:text-white border border-transparent'
                }`}
              >
                <Briefcase className="w-4 h-4 shrink-0 text-amber-400" />
                5. Manajemen Proyek
              </button>
            )}

            {/* Menu Komparasi Cache vs Spreadsheet - Admin only */}
            {role === 'ADMIN' && (
              <button
                id="sidebar_open_diff_modal_btn"
                type="button"
                onClick={() => {
                  handleOpenDiffModal();
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className="w-full text-left px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-between cursor-pointer text-slate-400 hover:bg-white/5 hover:text-white border border-transparent group"
                title="Buka Komparasi Data Cache vs Google Spreadsheet"
              >
                <div className="flex items-center gap-2.5">
                  <GitCompare className="w-4 h-4 shrink-0 text-amber-400 group-hover:text-amber-300" />
                  <span>Komparasi Cache vs Master</span>
                </div>
                {integrityStatus && integrityStatus.status === 'INCONSISTENT' && (
                  <span className="px-1.5 py-0.2 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-mono border border-rose-500/30">
                    Selisih
                  </span>
                )}
              </button>
            )}

            {/* Tombol Buku Panduan Pengguna & PDF Tutorial */}
            <div className="pt-2 border-t border-white/5">
              <button
                type="button"
                onClick={() => {
                  setIsTutorialModalOpen(true);
                  if (!isSidebarPinned) setIsSidebarHovered(false);
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-between cursor-pointer bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:border-amber-400 group shadow-sm"
                title="Buka Buku Panduan Pengguna & Unduh Tutorial Lengkap (PDF)"
              >
                <div className="flex items-center gap-2.5">
                  <BookOpen className="w-4 h-4 shrink-0 text-amber-400 group-hover:scale-110 transition-transform" />
                  <span>Buku Panduan (PDF)</span>
                </div>
                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-mono font-extrabold border border-amber-500/30">
                  v4.0
                </span>
              </button>
            </div>

            {/* Connected Sheet Display & Fast Jalur Selector */}
            <div className="mt-4 p-3 bg-white/5 rounded-xl border border-white/10 text-[10px] text-slate-400 space-y-2 font-sans shadow-inner">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-200 uppercase tracking-wide block text-[10px] flex items-center gap-1.5">
                  <Briefcase className="w-3 h-3 text-amber-400" />
                  Jalur Transmisi
                </span>
                <span className="text-[9px] font-mono text-amber-400 font-bold bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                  {isProjectSwitcherLocked ? 'Terkunci' : `${projects.length} Jalur`}
                </span>
              </div>

              {!isProjectSwitcherLocked ? (
                <div className="relative">
                  <select
                    id="sidebar_active_project_select"
                    value={activeProjectId}
                    onChange={(e) => {
                      const newId = e.target.value;
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                    className="w-full px-2.5 py-2 bg-slate-900 border border-amber-500/30 hover:border-amber-400/60 rounded-lg text-[11px] font-bold text-white focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer truncate shadow-sm"
                    title="Pilih Jalur Transmisi / Proyek Aktif"
                  >
                    {projects.map((proj) => (
                      <option key={proj.id} value={proj.id} className="bg-slate-950 text-white py-1">
                        {proj.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                  <p className="font-bold text-amber-300 truncate font-sans text-[11px]">
                    {projects.find(p => p.id === activeProjectId)?.name}
                  </p>
                </div>
              )}

              <div className="text-[9px] text-slate-500 leading-normal pt-1.5 border-t border-white/5 space-y-0.5">
                <p className="flex justify-between">
                  <span>Status DB:</span>
                  <span className="font-mono text-slate-300 font-semibold truncate max-w-[130px]">{sheetNameInfo || 'Terhubung'}</span>
                </p>
                <p className="flex justify-between">
                  <span>Hak Akses:</span>
                  <span className="font-semibold text-slate-300">{role === 'ADMIN' ? 'Admin' : role === 'FIELD' ? 'Lapangan' : role === 'QC' ? 'Verifikator' : role === 'QC_ONLY' ? 'QC Baru' : 'Tamu'}</span>
                </p>
              </div>
            </div>
          </aside>

          {/* Main Display Panel */}
          <main className="flex-1 min-w-0 space-y-6">
            
            {/* INLINE ADMIN FORM: ADD PROJECT PATH - DISABLED (MOVED TO PROJECT MENU) */}
            {false && role === 'ADMIN' && isAddingProject && (
              <div className="glass-card p-5 rounded-2xl border border-amber-500/30 shadow-lg space-y-4 animate-fadeIn" id="admin_add_project_form">
                <div className="flex items-center gap-1.5 text-amber-300 text-xs font-bold uppercase tracking-wider">
                  <Plus className="w-4 h-4" />
                  Tambah Jalur Kompensasi Baru
                </div>
                <p className="text-xs text-slate-400">
                  Masukkan nama jalur baru. Jika Anda membiarkan kolom ID Spreadsheet/Folder kosong, sistem akan otomatis membuatnya di Google Drive Anda (memerlukan masuk akun Google). Atau Anda dapat menempelkan ID yang sudah ada langsung di bawah ini.
                </p>
                <form onSubmit={handleAddProject} className="space-y-3 mt-2">
                  <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Nama Jalur Kompensasi (Wajib)</label>
                    <input
                      type="text"
                      required
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder="Contoh: KOMPENSASI ROW 150 kV GRATI - BANGIL"
                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 uppercase font-semibold placeholder:normal-case placeholder:font-normal"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Google Spreadsheet (Opsional)</label>
                      <input
                        type="text"
                        value={newProjectSpreadsheetId}
                        onChange={(e) => setNewProjectSpreadsheetId(e.target.value)}
                        placeholder="ID Spreadsheet (Contoh: 1aBcDe...)"
                        className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Tautan Publik CSV Google Sheet (Opsional)</label>
                      <input
                        type="text"
                        value={newProjectPublicCsvUrl}
                        onChange={(e) => setNewProjectPublicCsvUrl(e.target.value)}
                        placeholder="Contoh: https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                        className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Folder Utama Drive (Opsional)</label>
                      <input
                        type="text"
                        value={newProjectFolderId}
                        onChange={(e) => setNewProjectFolderId(e.target.value)}
                        placeholder="ID Folder (Contoh: 1XyZ...)"
                        className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Folder PDF Bukti (Opsional)</label>
                      <input
                        type="text"
                        value={newProjectUploadsFolderId}
                        onChange={(e) => setNewProjectUploadsFolderId(e.target.value)}
                        placeholder="ID Folder PDF (Contoh: 1AbC...)"
                        className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-2 border-t border-white/5">
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddingProject(false);
                        setNewProjectName('');
                        setNewProjectSpreadsheetId('');
                        setNewProjectFolderId('');
                        setNewProjectUploadsFolderId('');
                        setNewProjectPublicCsvUrl('');
                      }}
                      className="px-4 py-2 bg-slate-900 hover:bg-slate-950 text-slate-300 text-xs font-bold rounded-xl border border-white/10 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs font-bold rounded-xl cursor-pointer shadow-md"
                    >
                      Simpan & Tambah Jalur
                    </button>
                  </div>
                </form>

                 {/* List of current projects with Delete & Edit option */}
                 <div className="border-t border-white/5 pt-3 mt-3">
                   <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-2">Daftar Jalur Saat Ini & ID Koneksi:</span>
                   <div className="max-h-[180px] overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                     {projects.map(proj => (
                       <div key={proj.id} className="flex flex-col gap-1 bg-white/5 p-3 rounded-lg border border-white/5">
                         <div className="flex justify-between items-center text-xs">
                           <span className="font-bold text-slate-200 truncate pr-4">{proj.name}</span>
                           <div className="flex items-center gap-1.5 shrink-0">
                             <span className="text-[8px] font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300">
                               {proj.spreadsheetId ? 'Tersinkron' : 'Belum Setup'}
                             </span>
                             <button
                               type="button"
                               onClick={() => startEditingProject(proj)}
                               className="text-amber-400 hover:text-amber-300 text-[10px] font-bold px-2 py-1 bg-amber-500/10 rounded-md cursor-pointer border border-amber-500/15 hover:bg-amber-500/20"
                               title="Edit Manual ID Spreadsheet & Folder"
                             >
                               Edit ID
                             </button>
                             <button
                               type="button"
                               onClick={() => handleDeleteProject(proj.id)}
                               className="text-rose-400 hover:text-rose-300 text-[10px] font-bold px-2 py-1 bg-rose-500/10 rounded-md cursor-pointer border border-rose-500/15 hover:bg-rose-500/20"
                             >
                               Hapus
                             </button>
                           </div>
                         </div>
                         {proj.spreadsheetId && (
                           <div className="text-[9px] font-mono text-slate-500 truncate pt-1 border-t border-white/5 flex flex-col gap-0.5">
                             <span>Sheet ID: <span className="text-slate-400">{proj.spreadsheetId}</span></span>
                              {proj.publicCsvUrl && <span className="text-emerald-400 font-semibold">Tautan CSV: <span className="text-slate-400">{proj.publicCsvUrl}</span></span>}
                             {proj.folderId && <span>Folder ID: <span className="text-slate-400">{proj.folderId}</span></span>}
                           </div>
                         )}
                       </div>
                     ))}
                   </div>
                 </div>

                 {/* Manual IDs editor section */}
                 {editingProjectId && (
                   <form onSubmit={handleSaveProjectIDs} className="mt-4 p-4 bg-slate-900 rounded-xl border border-amber-500/30 space-y-3 animate-fadeIn">
                     <div className="flex items-center justify-between">
                       <span className="text-[10px] font-bold text-amber-300 uppercase tracking-wider block">
                         Edit ID Google Drive & Sheets untuk Jalur:
                       </span>
                       <button 
                         type="button"
                         onClick={cancelEditingProject}
                         className="text-slate-400 hover:text-slate-200 font-bold text-xs"
                       >
                         ✕
                       </button>
                     </div>
                     <p className="text-[11px] text-white font-bold font-mono truncate">
                       {projects.find(p => p.id === editingProjectId)?.name}
                     </p>
                     
                     <div className="space-y-3">
                       <div>
                         <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Google Spreadsheet ID</label>
                         <input
                           type="text"
                           required
                           value={editSpreadsheetId}
                           onChange={(e) => setEditSpreadsheetId(e.target.value)}
                           placeholder="Contoh: 1aBcDeFgH123456789..."
                           className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/10 rounded-lg text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                         />
                         <span className="text-[8px] text-slate-500 leading-none">ID dari URL spreadsheet: https://docs.google.com/spreadsheets/d/<span className="font-bold text-slate-400">SPREADSHEET_ID</span>/edit</span>
                          <span className="block mt-2.5">
                            <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Tautan Publik CSV Google Sheet (Untuk Mode Tamu)</label>
                            <input
                              type="text"
                              value={editPublicCsvUrl}
                              onChange={(e) => setEditPublicCsvUrl(e.target.value)}
                              placeholder="Contoh: https://docs.google.com/spreadsheets/d/e/2PACX-.../pub?output=csv"
                              className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/10 rounded-lg text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                            />
                            <span className="text-[8px] text-slate-500 leading-none block mt-1">Cara mendapatkan: Di Google Sheet, klik <strong>File ➔ Bagikan ➔ Publikasikan ke Web</strong>, pilih format <strong>Nilai Terpisah Koma (.csv)</strong>, klik Publikasikan, lalu salin tautannya.</span>
                          </span>
                       </div>
                       
                       <div className="grid grid-cols-2 gap-2">
                         <div>
                           <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Folder Utama ID (Optional)</label>
                           <input
                             type="text"
                             value={editFolderId}
                             onChange={(e) => setEditFolderId(e.target.value)}
                             placeholder="Contoh: 1XyZ..."
                             className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/10 rounded-lg text-xs text-slate-200 font-mono focus:outline-none"
                           />
                         </div>
                         <div>
                           <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Folder PDF ID (Optional)</label>
                           <input
                             type="text"
                             value={editUploadsFolderId}
                             onChange={(e) => setEditUploadsFolderId(e.target.value)}
                             placeholder="Contoh: 1AbC..."
                             className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/10 rounded-lg text-xs text-slate-200 font-mono focus:outline-none"
                           />
                         </div>
                       </div>
                     </div>

                     <div className="flex justify-end gap-1.5 pt-1.5 border-t border-white/5">
                       <button
                         type="button"
                         onClick={cancelEditingProject}
                         className="px-3 py-1.5 bg-slate-950 hover:bg-slate-900 text-slate-400 text-[10px] font-bold rounded-lg border border-white/10"
                       >
                         Batal
                       </button>
                       <button
                         type="submit"
                         className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-bold rounded-lg"
                       >
                         Simpan ID & Sinkronkan
                       </button>
                     </div>
                   </form>
                 )}
              </div>
            )}

            {/* INLINE ADMIN FORM: MANAGE Access PIN codes - DISABLED (MOVED TO PROJECT MENU) */}
            {false && role === 'ADMIN' && showPinSettings && (
              <form onSubmit={handleSavePins} className="glass-card p-5 rounded-2xl border border-amber-500/30 shadow-lg space-y-4 animate-fadeIn" id="admin_manage_pins">
                <div className="flex items-center gap-1.5 text-amber-300 text-xs font-bold uppercase tracking-wider">
                  <Settings className="w-4 h-4" />
                  Pengaturan Keamanan: Kelola PIN Akses Peran
                </div>
                <p className="text-xs text-slate-400 leading-normal">
                  Kustomisasi PIN sandi untuk masing-masing level peran pekerjaan lapangan agar keamanan berkas dan spreadsheet terjamin.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Admin</label>
                    <input
                      type="text"
                      required
                      value={newAdminPin}
                      onChange={(e) => setNewAdminPin(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Lapangan (Field)</label>
                    <input
                      type="text"
                      required
                      value={newFieldPin}
                      onChange={(e) => setNewFieldPin(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Verifikator (QC)</label>
                    <input
                      type="text"
                      required
                      value={newQcPin}
                      onChange={(e) => setNewQcPin(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2 border-t border-white/5">
                  <button
                    type="button"
                    onClick={() => setShowPinSettings(false)}
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-950 text-slate-300 text-xs font-bold rounded-xl border border-white/10 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold rounded-xl cursor-pointer shadow-md"
                  >
                    Perbarui PIN
                  </button>
                </div>
              </form>
            )}

            {/* Backup & Import Configurations Tools - DISABLED (MOVED TO PROJECT MENU) */}
            {false && role === 'ADMIN' && showBackupTools && (
              <div className="glass-card p-5 rounded-2xl border border-emerald-500/30 shadow-lg space-y-4 animate-fadeIn" id="admin_backup_sync">
                <div className="flex items-center gap-1.5 text-emerald-300 text-xs font-bold uppercase tracking-wider">
                  <RefreshCw className="w-4 h-4 text-emerald-400" />
                  Alat Migrasi & Sinkronisasi Database (Google Drive & Sheets)
                </div>
                
                <p className="text-xs text-slate-400 leading-relaxed">
                  Gunakan alat ini untuk memindahkan konfigurasi ID Spreadsheet/Folder Google Drive Anda dari halaman Pratinjau (AI Studio) ke Web Mandiri Anda (atau sebaliknya). Ini memastikan data Anda yang berisi ribuan baris langsung tersambung sempurna tanpa harus setup ulang.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
                  {/* Export section */}
                  <div className="bg-slate-900/60 p-4 rounded-xl border border-white/5 space-y-3">
                    <span className="text-[10px] font-extrabold text-emerald-300 uppercase tracking-wider block">1. Ekspor Konfigurasi</span>
                    <p className="text-[11px] text-slate-400">
                      Klik tombol di bawah untuk menyalin seluruh konfigurasi ID jalur proyek saat ini ke clipboard Anda.
                    </p>
                    <button
                      type="button"
                      onClick={handleExportConfig}
                      className="w-full py-2 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 hover:text-emerald-200 border border-emerald-500/30 text-xs font-bold rounded-xl cursor-pointer transition-all"
                    >
                      Salin Kode Konfigurasi Ke Clipboard
                    </button>
                    <p className="text-[9px] text-slate-500 italic">
                      Lakukan ini di halaman tempat data Anda muncul dengan benar (misalnya di panel Pratinjau AI Studio).
                    </p>
                  </div>

                  {/* Import section */}
                  <form onSubmit={handleImportConfig} className="bg-slate-900/60 p-4 rounded-xl border border-white/5 space-y-3">
                    <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">2. Impor Konfigurasi</span>
                    <p className="text-[11px] text-slate-400">
                      Tempel (paste) kode konfigurasi yang telah Anda ekspor di sini untuk menyinkronkan seluruh ID secara instan.
                    </p>
                    <textarea
                      rows={3}
                      value={backupJsonString}
                      onChange={(e) => setBackupJsonString(e.target.value)}
                      placeholder='Tempel kode JSON di sini (diawali dengan "[" dan diakhiri "]")'
                      className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-[11px] font-mono text-slate-300 focus:outline-none focus:ring-1 focus:ring-amber-500"
                    />
                    
                    {importStatus === 'success' && (
                      <p className="text-[10px] text-emerald-400 font-bold bg-emerald-500/10 px-2 py-1 rounded border border-emerald-500/20">{importMessage}</p>
                    )}
                    {importStatus === 'error' && (
                      <p className="text-[10px] text-rose-400 font-bold bg-rose-500/10 px-2 py-1 rounded border border-rose-500/20">{importMessage}</p>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setBackupJsonString('');
                          setImportStatus('idle');
                        }}
                        className="px-3 py-1.5 bg-slate-950 hover:bg-slate-900 text-slate-400 text-xs font-bold rounded-lg border border-white/10"
                      >
                        Clear
                      </button>
                      <button
                        type="submit"
                        className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-lg shadow-sm"
                      >
                        Impor & Sinkronkan
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Main view container display state */}
            {isLoadingData ? (
              <div className="glass-card p-12 rounded-2xl flex flex-col items-center justify-center text-center space-y-4 min-h-[350px] shadow-lg">
                <div className="w-8 h-8 border-3 border-amber-400 border-t-transparent rounded-full animate-spin"></div>
                <p className="text-xs font-semibold text-slate-200 font-sans">Mengkoneksikan Google Drive & Memuat Data Proyek...</p>
                <p className="text-[10px] text-slate-400 italic font-sans max-w-sm">Ini memakan waktu beberapa saat untuk memverifikasi folder & spreadsheet di Google Drive Anda.</p>
                <button
                  onClick={() => {
                    if (activeProjectId) {
                      loadProjectData('GUEST_BYPASS', activeProjectId);
                    }
                  }}
                  className="mt-2 px-3.5 py-1.5 bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[11px] font-medium rounded-lg border border-slate-700 transition-all cursor-pointer"
                >
                  Batal & Guanakan Mode Cadangan (Lokal/Cloud)
                </button>
              </div>
            ) : dataError ? (
              <div className="glass-card p-8 rounded-2xl space-y-4 shadow-lg">
                <div className="p-3.5 bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs font-semibold rounded-xl flex items-center gap-3">
                  <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0" />
                  <div>
                    <strong className="block text-white font-sans">Sinkronisasi Proyek Memerlukan Perhatian</strong>
                    <p className="font-sans text-[11px] mt-0.5">{dataError}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    onClick={handleRefreshGoogleAuth}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition-all shadow-md shadow-emerald-500/10 cursor-pointer flex items-center gap-2"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Perbarui Sesi Google
                  </button>
                  <button
                    onClick={handleManualSync}
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl transition-all shadow-md shadow-amber-500/20 cursor-pointer"
                  >
                    Coba Sinkronisasi Ulang
                  </button>
                  <button
                    onClick={() => {
                      if (activeProjectId) {
                        loadProjectData('GUEST_BYPASS', activeProjectId);
                      }
                    }}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium rounded-xl border border-slate-700 transition-all cursor-pointer"
                  >
                    Buka Mode Cadangan (Lokal/Cloud)
                  </button>
                </div>
              </div>
            ) : (
              <div className="animate-fadeIn space-y-4">
                {/* Sync Feedback Notification Toast Banner */}
                {syncFeedback && (
                  <div className={`p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg border animate-fadeIn ${
                    syncFeedback.type === 'success' 
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300' 
                      : syncFeedback.type === 'warning'
                      ? 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                      : syncFeedback.type === 'error'
                      ? 'bg-rose-500/10 border-rose-500/25 text-rose-300'
                      : 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                  }`}>
                    <div className="flex items-start gap-3">
                      <div className={`p-2 rounded-xl shrink-0 ${
                        syncFeedback.type === 'success' ? 'bg-emerald-500/20 text-emerald-400' :
                        syncFeedback.type === 'warning' ? 'bg-amber-500/20 text-amber-400' :
                        syncFeedback.type === 'error' ? 'bg-rose-500/20 text-rose-400' :
                        'bg-amber-500/20 text-amber-400'
                      }`}>
                        {syncFeedback.type === 'success' && <CheckCircle2 className="w-5 h-5" />}
                        {syncFeedback.type === 'warning' && <AlertCircle className="w-5 h-5" />}
                        {syncFeedback.type === 'error' && <ShieldAlert className="w-5 h-5" />}
                        {syncFeedback.type === 'info' && <RefreshCw className="w-5 h-5 animate-spin" />}
                      </div>
                      <div>
                        <div className="text-xs font-bold font-sans">{syncFeedback.message}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {syncFeedback.type === 'warning' && (
                        <button
                          type="button"
                          onClick={() => handleManualSync(true)}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          Perbarui Sesi Google
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSyncFeedback(null)}
                        className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-white/5 transition-all cursor-pointer"
                        title="Tutup Pesan"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Banner Editan Tim Lapangan Menunggu Sinkronisasi ke Spreadsheet */}
                {pendingFieldEditsCount > 0 && (
                  <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg animate-fadeIn">
                    <div className="flex items-start gap-3">
                      <div className="p-2 bg-amber-500/20 rounded-xl text-amber-400 shrink-0">
                        <UploadCloud className="w-5 h-5 animate-bounce" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-extrabold text-amber-300 uppercase tracking-wide">
                            Editan Lapangan Menunggu Sinkronisasi ke Spreadsheet
                          </span>
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-500/30">
                            {pendingFieldEditsCount} Bidang Baru/Diedit
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 mt-1 leading-normal">
                          Terdapat {pendingFieldEditsCount} data bidang yang telah diedit/disimpan oleh Tim Lapangan di Cloud Firestore. Klik tombol di samping untuk langsung menuliskan pembaruan ini ke Master Google Spreadsheet.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={handlePushFieldEditsToSpreadsheet}
                        disabled={isPushingFieldEdits}
                        className="px-4 py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isPushingFieldEdits ? 'animate-spin' : ''}`} />
                        <span>{isPushingFieldEdits ? 'Menyinkronkan...' : 'Sinkronkan ke Spreadsheet Sekarang'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Data Integrity Warning Banner - KHUSUS LEVEL ADMIN */}
                {role === 'ADMIN' && integrityStatus && integrityStatus.status === 'INCONSISTENT' && !isIntegrityDismissed && (
                  <div className="p-4 bg-rose-500/10 border border-rose-500/25 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg animate-fadeIn">
                    <div className="flex items-start gap-3">
                      <div className="p-2 bg-rose-500/20 rounded-xl text-rose-400 shrink-0">
                        <ShieldAlert className="w-5 h-5 animate-pulse" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-extrabold text-rose-300 uppercase tracking-wide">
                            Peringatan: Data Inkonsisten Terdeteksi
                          </span>
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/30">
                            Selisih: {integrityStatus.difference > 0 ? `+${integrityStatus.difference}` : integrityStatus.difference} Baris
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 mt-1 leading-normal">
                          {integrityStatus.message}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                      <button
                        id="banner_open_diff_modal_btn"
                        type="button"
                        onClick={handleOpenDiffModal}
                        className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
                        title="Buka Komparasi Rincian Data Cache vs Spreadsheet"
                      >
                        <GitCompare className="w-3.5 h-3.5" />
                        Periksa Perbedaan Data
                      </button>

                      <button
                        type="button"
                        onClick={() => handleManualSync(true)}
                        disabled={isLoadingData}
                        className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="Sinkronkan Ulang Data Langsung dari Google Spreadsheet (Master)"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`} />
                        {isLoadingData ? 'Menyinkronkan...' : 'Sinkronkan Ulang dari Master'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsIntegrityDismissed(true)}
                        className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-white/5 transition-all cursor-pointer"
                        title="Tutup Notifikasi"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Empty State Helper Banner when current project has 0 records */}
                {records.length === 0 && !isLoadingData && activeMenu !== 'input' && activeMenu !== 'proyek' && (
                  <div className="bg-gradient-to-r from-amber-500/10 via-slate-900 to-amber-500/10 border border-amber-500/30 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xl animate-fadeIn">
                    <div className="flex items-start gap-3">
                      <div className="p-2.5 bg-amber-500/20 text-amber-400 rounded-xl shrink-0 mt-0.5">
                        <Sparkles className="w-5 h-5 animate-pulse" />
                      </div>
                      <div>
                        <h4 className="text-sm font-extrabold text-white">
                          Jalur Transmisi Belum Memiliki Data Bidang Tanah
                        </h4>
                        <p className="text-xs text-slate-400 mt-0.5 max-w-xl leading-relaxed">
                          Jalur <strong className="text-amber-300">"{projects.find(p => p.id === activeProjectId)?.name || 'Proyek'}"</strong> masih kosong. Anda dapat langsung menginput bidang baru atau memuat 8 data contoh (dummy) untuk simulasi demo dan uji coba fitur.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => handleLoadDemoData()}
                        className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all cursor-pointer active:scale-95"
                        title="Muat 8 bidang tanah contoh untuk latihan dan demo aplikasi"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Muat Data Dummy (Demo)</span>
                      </button>
                      {canEditLahan && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRecordForEdit(null);
                            setActiveMenu('input');
                          }}
                          className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs rounded-xl border border-white/10 transition-all cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>+ Input Bidang Baru</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <Suspense fallback={
                  <ModuleLoadingFallback activeMenu={activeMenu} isLightMode={isLightMode} />
                }>
                {activeMenu === 'dashboard' && (
                  <Dashboard 
                    records={scopedRecords} 
                    role={role} 
                    activeProjectId={activeProjectId}
                    activeProject={projects.find(p => p.id === activeProjectId)}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name} 
                    hideZeroLuas={hideZeroLuas}
                    onNavigateToNominatif={() => setActiveMenu('nominatif')}
                    isLiveConnected={isLiveGoogleConnected}
                    onForceSyncMaster={() => handleManualSync(false)}
                    onRefreshGoogleToken={() => handleManualSync(true)}
                    isSyncingMaster={isLoadingData}
                    accessToken={token || undefined}
                    spreadsheetId={projects.find(p => p.id === activeProjectId)?.spreadsheetId || undefined}
                    resumeSpreadsheetId={projects.find(p => p.id === activeProjectId)?.resumeSpreadsheetId || undefined}
                    resumePublicCsvUrl={projects.find(p => p.id === activeProjectId)?.resumePublicCsvUrl || undefined}
                    agencyLetterSpreadsheetId={projects.find(p => p.id === activeProjectId)?.agencyLetterSpreadsheetId || undefined}
                    agencyLetterPublicCsvUrl={projects.find(p => p.id === activeProjectId)?.agencyLetterPublicCsvUrl || undefined}
                  />
                )}

                {activeMenu === 'nominatif' && (
                  <DaftarNominatifPanel
                    records={scopedRecords}
                    role={role}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    projects={visibleProjectsForSession}
                    activeProjectId={activeProjectId}
                    inventoryPdfConfig={projects.find(p => p.id === activeProjectId)?.inventoryPdfConfig}
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    operatorName={operatorName}
                    uploadsFolderId={
                      projectUploadsFolderId && projectUploadsFolderId !== 'guest_bypass'
                        ? projectUploadsFolderId
                        : projects.find(p => p.id === activeProjectId)?.uploadsFolderId ||
                          projects.find(p => p.id === activeProjectId)?.folderId ||
                          ''
                    }
                    accessToken={token}
                    onRequestGoogleAuth={handleRefreshGoogleAuth}
                    onRefreshSupabaseGeo={async () => {
                      const activeProj = projects.find(p => p.id === activeProjectId);
                      if (activeProj) {
                        await syncSupabaseLayersForProject(activeProj, { force: true, silent: true });
                      }
                    }}
                    onSwitchProject={isProjectSwitcherLocked ? undefined : (newId) => {
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    onUpdateRecord={handleUpdateRecord}
                    onBatchUpdateRecords={handleBatchUpdateRecords}
                    onDeleteRecord={handleDeleteRecord}
                  />
                )}
                
                {activeMenu === 'map' && (
                  <InteractiveMap 
                    records={scopedRecords} 
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    role={role} 
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    activeProjectId={activeProjectId}
                    accessToken={token || undefined}
                    onDeleteRecord={handleDeleteRecord}
                  />
                )}

                {activeMenu === 'map_span' && (
                  <PetaBidangTanah
                    key={activeProjectId}
                    records={scopedRecords} 
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    role={role} 
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    activeProjectId={activeProjectId}
                    accessToken={token || undefined}
                    userEmail={user?.email || undefined}
                    isSyncingGeoJSON={isSyncingDriveGeoJSON === activeProjectId}
                    onSyncGeoJSON={async () => {
                      const activeProj = projects.find(p => p.id === activeProjectId);
                      if (activeProj) {
                        await handleSyncDriveGeoJSON(activeProj, activeProj.geojsonFolderId, { silent: false, force: true });
                      }
                    }}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    onDeleteRecord={handleDeleteRecord}
                  />
                )}

                {activeMenu === 'map_editor' && role === 'ADMIN' && (
                  <PostgisMapEditorPanel
                    key={`editor-${activeProjectId}`}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    accessToken={token || undefined}
                    onRefreshSupabaseGeo={async () => {
                      const activeProj = projects.find(p => p.id === activeProjectId);
                      if (activeProj) {
                        await syncSupabaseLayersForProject(activeProj, { force: true, silent: true });
                      }
                    }}
                  />
                )}

                {/* Menu 1.4: Resume Project (Per Desa - Strictly Scoped Per Jalur) */}
                {activeMenu === 'resume_project' && (
                  <ResumeProjectPanel 
                    key={activeProjectId}
                    records={scopedRecords}
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    role={role}
                    userEmail={user?.email || 'operator@ventura.id'}
                    operatorName={operatorName}
                    accessToken={token || undefined}
                    spreadsheetId={projects.find(p => p.id === activeProjectId)?.resumeSpreadsheetId || projects.find(p => p.id === activeProjectId)?.spreadsheetId || undefined}
                    allProjects={visibleProjectsForSession}
                    uploadsFolderId={projectUploadsFolderId || undefined}
                    resumeUploadsFolderId={projects.find(p => p.id === activeProjectId)?.resumeUploadsFolderId || undefined}
                    onRefreshGoogleToken={handleRefreshGoogleAuth}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    resumeStages={projects.find(p => p.id === activeProjectId)?.resumeStages || DEFAULT_RESUME_STAGES}
                    publicCsvUrl={projects.find(p => p.id === activeProjectId)?.resumePublicCsvUrl || projects.find(p => p.id === activeProjectId)?.publicCsvUrl || undefined}
                    onUpdateResumeStages={async (newStages) => {
                      await handleUpdateProjectStages(activeProjectId, newStages);
                    }}
                    onUpdateProjectSpreadsheetId={async (newId) => {
                      await handleUpdateProjectSpreadsheetId(activeProjectId, newId);
                    }}
                    onUpdateProjectPublicCsvUrl={async (newUrl) => {
                      await handleUpdateProjectPublicCsvUrl(activeProjectId, newUrl);
                    }}
                  />
                )}

                {/* Menu 1.5: Surat Instansi */}
                {activeMenu === 'surat_instansi' && (
                  <SuratInstansiPanel 
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    role={role}
                    userEmail={user?.email || 'operator@ventura.id'}
                    operatorName={operatorName}
                    accessToken={token || undefined}
                    uploadsFolderId={projectUploadsFolderId || undefined}
                    agencyLetterUploadsFolderId={projects.find(p => p.id === activeProjectId)?.agencyLetterUploadsFolderId || undefined}
                    spreadsheetId={projects.find(p => p.id === activeProjectId)?.agencyLetterSpreadsheetId || undefined}
                    publicCsvUrl={projects.find(p => p.id === activeProjectId)?.agencyLetterPublicCsvUrl || undefined}
                    onRefreshGoogleToken={handleRefreshGoogleAuth}
                  />
                )}
                
                {activeMenu === 'input' && canEditLahan && (
                  <FormInput 
                    records={scopedRecords}
                    allProjectRecords={records}
                    role={role}
                    assignedDesas={normalizedAssignedDesas}
                    operatorUsername={activeOperatorUsername || operatorName || user?.email || ''}
                    onSave={handleSaveRecord} 
                    accessToken={token!} 
                    onUpdateRecord={handleUpdateRecord} 
                    onDeleteRecord={handleDeleteRecord}
                    uploadsFolderId={projectUploadsFolderId || undefined}
                    projects={visibleProjectsForSession}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    onSwitchProject={isProjectSwitcherLocked ? undefined : (newId) => {
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                    inventoryPdfConfig={projects.find(p => p.id === activeProjectId)?.inventoryPdfConfig}
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    initialSelectedRecord={selectedRecordForEdit}
                    onClearInitialRecord={() => setSelectedRecordForEdit(null)}
                    onRefreshGoogleToken={handleRefreshGoogleAuth}
                  />
                )}
                

                {activeMenu === 'qc' && (role === 'ADMIN' || isQcRole) && (
                  <QCPanel 
                    records={scopedRecords} 
                    adminEmail={operatorName || user?.email || 'Admin'} 
                    assignedDesas={normalizedAssignedDesas}
                    initialInspectRecord={selectedRecordForQcInspect}
                    onClearInitialInspectRecord={() => setSelectedRecordForQcInspect(null)}
                    onSaveQC={handleUpdateRecord}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    onNavigateToSanding={() => setActiveMenu('qc_sanding')}
                    onNavigateToSandingEsdm={() => setActiveMenu('qc_sanding_esdm')}
                    onNavigateToPlantQC={() => setActiveMenu('qc_tanaman')}
                    projects={visibleProjectsForSession}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    onSwitchProject={isProjectSwitcherLocked ? undefined : (newId) => {
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                  />
                )}

                {activeMenu === 'qc_tanaman' && (role === 'ADMIN' || isQcRole || role === 'FIELD') && (
                  <QCPlantRepetitionPanel
                    records={scopedRecords}
                    role={role}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    projects={projects}
                    onSwitchProject={isProjectSwitcherLocked ? undefined : (newId) => {
                      setActiveProjectId(newId);
                      localStorage.setItem('project_ventura_active_project_id', newId);
                    }}
                    onNavigateToQC={() => setActiveMenu('qc')}
                    onNavigateToSanding={() => setActiveMenu('qc_sanding')}
                    onNavigateToSandingEsdm={() => setActiveMenu('qc_sanding_esdm')}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    onUpdateRecord={handleUpdateRecord}
                    onBatchUpdateRecords={handleBatchUpdateRecords}
                  />
                )}

                {activeMenu === 'qc_sanding' && (role === 'ADMIN' || isQcRole || role === 'FIELD') && (
                  <SandingDataPanel 
                    records={scopedRecords} 
                    loadedGeoJSONs={activeProjectGeoJSONs}
                    role={role}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                    onNavigateToMap={(span) => {
                      setActiveMenu('map_span');
                    }}
                    onNavigateToQC={() => setActiveMenu('qc')}
                    onNavigateToSandingEsdm={() => setActiveMenu('qc_sanding_esdm')}
                  />
                )}

                {activeMenu === 'qc_sanding_esdm' && (role === 'ADMIN' || isQcRole || role === 'FIELD') && (
                  <SandingEsdmPanel 
                    records={scopedRecords}
                    role={role || 'FIELD'}
                    activeProjectId={activeProjectId}
                    activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
                    userEmail={user?.email || 'operator@ventura.id'}
                    operatorName={operatorName}
                    onNavigateToQC={() => setActiveMenu('qc')}
                    onNavigateToSandingGeo={() => setActiveMenu('qc_sanding')}
                    onNavigateToInput={canEditLahan ? (rec) => {
                      setSelectedRecordForEdit(rec);
                      setActiveMenu('input');
                    } : undefined}
                  />
                )}
                
                {activeMenu === 'logs' && role === 'ADMIN' && (
                  <ActivityLogsPanel 
                    activeProjectId={activeProjectId} 
                    activeSpreadsheetId={spreadsheetId}
                    projects={projects}
                    accessToken={token}
                    onRequestGoogleAuth={handleRefreshGoogleAuth}
                    latestIntegrityLog={integrityStatus}
                    onForceSyncMaster={handleManualSync}
                    onOpenDiffModal={handleOpenDiffModal}
                    isSyncingMaster={isLoadingData}
                    onlineSessions={recentSessions24h}
                    presenceError={presenceError}
                    initialTab={logsPreferredTab}
                  />
                )}
                </Suspense>
                
                {activeMenu === 'project' && role === 'ADMIN' && (
                  <div className="space-y-6">
                    {/* Header */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
                      <div>
                        <h1 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
                          <Briefcase className="w-5 h-5 text-amber-400" />
                          MANAJEMEN PROYEK & PIN AKSES
                        </h1>
                        <p className="text-xs text-slate-400 mt-1">
                          Kelola seluruh jalur kompensasi, tambah jalur baru, ekspor/impor database, dan atur sandi PIN keamanan peran.
                        </p>
                      </div>
                    </div>

                    {/* Secondary Navigation (Sub Tabs) */}
                    <div className="flex items-center gap-2 border-b border-white/10 pb-0.5">
                      <button
                        onClick={() => setProjectSubTab('projects')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all cursor-pointer flex items-center gap-2 ${
                          projectSubTab === 'projects'
                            ? 'border-amber-500 text-amber-300 bg-amber-500/10 rounded-t-xl'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Briefcase className="w-4 h-4 text-amber-400" />
                        Jalur Transmisi / Proyek
                      </button>
                      <button
                        onClick={() => setProjectSubTab('geojson')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all cursor-pointer flex items-center gap-2 ${
                          projectSubTab === 'geojson'
                            ? 'border-amber-500 text-amber-300 bg-amber-500/10 rounded-t-xl'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Layers className="w-4 h-4 text-amber-400" />
                        Manajemen GeoJSON &amp; Foto Udara (COG)
                      </button>
                      <button
                        onClick={() => setProjectSubTab('operators')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all cursor-pointer flex items-center gap-2 ${
                          projectSubTab === 'operators'
                            ? 'border-amber-500 text-amber-300 bg-amber-500/10 rounded-t-xl'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Users className="w-4 h-4 text-amber-400" />
                        Registrasi & Kelola Operator
                      </button>
                      <button
                        onClick={() => setProjectSubTab('pins')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all cursor-pointer flex items-center gap-2 ${
                          projectSubTab === 'pins'
                            ? 'border-amber-500 text-amber-300 bg-amber-500/10 rounded-t-xl'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Settings className="w-4 h-4 text-amber-400" />
                        PIN Keamanan Peran
                      </button>
                      <button
                        onClick={() => setProjectSubTab('migration')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all cursor-pointer flex items-center gap-2 ${
                          projectSubTab === 'migration'
                            ? 'border-amber-500 text-amber-300 bg-amber-500/10 rounded-t-xl'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <RefreshCw className="w-4 h-4 text-amber-400" />
                        Ekspor & Impor Database
                      </button>
                    </div>

                    {/* Tab 1: Jalur Transmisi & Proyek */}
                    {projectSubTab === 'projects' && (
                      <div className="space-y-6">
                        {/* Global Dashboard Display Settings Card */}
                        <div className="glass-card p-6 rounded-2xl border border-amber-500/25 bg-slate-900/80 shadow-xl space-y-4">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400">
                                <Filter className="w-4 h-4" />
                              </div>
                              <div>
                                <h3 className="text-sm font-bold text-white tracking-tight">Pengaturan Filter Data Dashboard Utama</h3>
                                <p className="text-[11px] text-slate-400">
                                  Atur penyaringan data otomatis yang berlaku secara global untuk seluruh peran pengguna (Admin, QC, Lapangan, Tamu) pada Menu 1: Dashboard Utama.
                                </p>
                              </div>
                            </div>
                            <span className="text-[10px] font-mono font-bold px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20 self-start sm:self-auto">
                              Global Admin Setting
                            </span>
                          </div>

                          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-950/70 p-4 rounded-xl border border-white/5">
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-slate-200">Sembunyikan Bidang dengan LUAS = 0 / Kosong / Null</span>
                                <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${hideZeroLuas ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'bg-slate-800 text-slate-400 border border-slate-700'}`}>
                                  {hideZeroLuas ? 'AKTIF (Data Disembunyikan)' : 'NONAKTIF (Seluruh Data Tampil)'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-400 leading-relaxed max-w-2xl">
                                Jika tombol ini diaktifkan oleh Administrator, data bidang tanah yang belum memiliki nilai LUAS atau bertuliskan LUAS = 0 m² tidak akan dihitung dalam statistik, diagram pie, dan grafik di <strong>Menu 1: Dashboard Utama</strong> untuk SEMUA PENGGUNA (QC, Lapangan, Tamu, Admin).
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleToggleHideZeroLuas(!hideZeroLuas)}
                              className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-2 shrink-0 border ${
                                hideZeroLuas
                                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-lg shadow-amber-500/20 font-black border-amber-400'
                                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 shadow-md border-slate-600'
                              }`}
                            >
                              <Filter className="w-4 h-4" />
                              {hideZeroLuas ? 'Matikan Filter (Tampilkan Semua Data)' : 'Aktifkan Filter (Sembunyikan Luas 0/Null)'}
                            </button>
                          </div>

                          <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-start gap-2.5 text-[11px] text-amber-200">
                            <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                            <p>
                              <strong>Aturan Lingkup Filter:</strong> Aturan ini <u>HANYA BERLAKU DI DASHBOARD UTAMA (MENU 1)</u>. Seluruh sub-menu lainnya seperti <strong>Peta Spasial (GIS), Peta Bidang Tanah, Form Input Data, Verifikasi QC, dan Log Aktivitas</strong> tetap menampilkan 100% seluruh data bidang tanah secara lengkap.
                            </p>
                          </div>
                        </div>

                        {/* List of current projects with Delete & Edit option */}
                        <div className="glass-card p-6 rounded-2xl border border-white/10 shadow-xl space-y-4">
                          {/* Banner 3 Spreadsheet Terpisah Per Jalur & Web Publish CSV */}
                          <div className="p-4 bg-gradient-to-r from-sky-950/40 via-slate-900 to-amber-950/30 border border-sky-500/30 rounded-2xl flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                            <div className="flex items-start gap-3">
                              <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
                                <FileSpreadsheet className="w-5 h-5" />
                              </div>
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                                    Arsitektur 3 Google Spreadsheet Terpisah Per Jalur
                                  </h4>
                                  <span className="text-[9px] font-bold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                                    1. Data Lahan (267 Kolom)
                                  </span>
                                  <span className="text-[9px] font-bold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono">
                                    2. Resume Proyek (36 Kolom)
                                  </span>
                                  <span className="text-[9px] font-bold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-mono">
                                    3. Surat Instansi (13 Kolom)
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-400 leading-relaxed max-w-3xl">
                                  Setiap jalur transmisi memiliki 3 file Google Spreadsheet terpisah agar data independen, bebas bentrok, dan mudah dibagikan. Masing-masing file dapat dimasukkan <strong>Tautan Web Publish CSV</strong> (read-only) untuk tamu/stakeholder tanpa perlu login Google.
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setIsCsvGuideModalOpen(true)}
                                className="px-3 py-2 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                                title="Buka Panduan Publikasi Google Sheets ke Web CSV (3 File)"
                              >
                                <HelpCircle className="w-3.5 h-3.5 text-sky-400" />
                                Panduan Web CSV
                              </button>
                              <button
                                type="button"
                                onClick={() => downloadSheetHeaderTemplate('xlsx', projects.find(p => p.id === activeProjectId)?.name || 'Jalur_Kompensasi')}
                                className="px-2.5 py-2 bg-emerald-600/80 hover:bg-emerald-500 text-white rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 shadow-sm"
                                title="Unduh Template Excel Data Lahan (267 Kolom)"
                              >
                                <Download className="w-3.5 h-3.5 text-emerald-300" />
                                Template Lahan (.xlsx)
                              </button>
                              <button
                                type="button"
                                onClick={() => downloadResumeHeaderTemplate('xlsx', projects.find(p => p.id === activeProjectId)?.name || 'Jalur_Kompensasi')}
                                className="px-2.5 py-2 bg-amber-600/80 hover:bg-amber-500 text-white rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 shadow-sm"
                                title="Unduh Template Excel Resume Proyek (36 Kolom)"
                              >
                                <Download className="w-3.5 h-3.5 text-amber-300" />
                                Template Resume (.xlsx)
                              </button>
                              <button
                                type="button"
                                onClick={() => downloadAgencyLetterHeaderTemplate('xlsx', projects.find(p => p.id === activeProjectId)?.name || 'Jalur_Kompensasi')}
                                className="px-2.5 py-2 bg-sky-600/80 hover:bg-sky-500 text-white rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 shadow-sm"
                                title="Unduh Template Excel Surat Instansi (13 Kolom)"
                              >
                                <Download className="w-3.5 h-3.5 text-sky-300" />
                                Template Surat (.xlsx)
                              </button>
                            </div>
                          </div>

                          {/* Controls & View Switcher */}
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/5 pb-2.5">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider block">
                                  Manajemen Data Jalur & Koneksi 3 File Spreadsheet ({projects.length} Jalur)
                                </span>
                                <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  +4 Kolom Manajemen
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                Kolom 1-2: Spreadsheet & CSV Resume Proyek | Kolom 3-4: Spreadsheet & CSV Surat Instansi
                              </p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {/* View Mode Toggle */}
                              <div className="bg-slate-950/80 p-1 rounded-xl border border-white/10 flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setProjectDisplayMode('table')}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                                    projectDisplayMode === 'table'
                                      ? 'bg-amber-500 text-slate-950 font-black shadow-sm'
                                      : 'text-slate-400 hover:text-white'
                                  }`}
                                  title="Tampilkan dalam Tabel Manajemen Data (+4 Kolom Tambahan)"
                                >
                                  <Table className="w-3.5 h-3.5" />
                                  <span>Tabel Data (+4 Kolom)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setProjectDisplayMode('cards')}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                                    projectDisplayMode === 'cards'
                                      ? 'bg-amber-500 text-slate-950 font-black shadow-sm'
                                      : 'text-slate-400 hover:text-white'
                                  }`}
                                  title="Tampilkan dalam bentuk Kartu Jalur Proyek"
                                >
                                  <LayoutGrid className="w-3.5 h-3.5" />
                                  <span>Kartu Jalur</span>
                                </button>
                              </div>

                              {!isAddingProject && (
                                <button
                                  onClick={() => setIsAddingProject(true)}
                                  className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-1.5"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  Tambah Jalur
                                </button>
                              )}
                            </div>
                          </div>
                          
                          {/* TABEL MANAJEMEN DATA (+4 Kolom Baru) */}
                          {projectDisplayMode === 'table' ? (
                            <div className="overflow-x-auto rounded-xl border border-white/10 shadow-lg">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="bg-slate-950/90 text-slate-300 font-bold border-b border-white/10 text-[11px] whitespace-nowrap">
                                    <th className="py-3 px-3 w-10 text-center">No</th>
                                    <th className="py-3 px-3 min-w-[200px]">Jalur Transmisi</th>
                                    <th className="py-3 px-3 min-w-[210px]">
                                      <div className="flex items-center gap-1.5 text-emerald-400">
                                        <FileSpreadsheet className="w-3.5 h-3.5" />
                                        <span>1. File Data Lahan</span>
                                      </div>
                                      <span className="text-[9px] font-normal text-slate-400 font-mono">267 Kolom • ID & Link CSV</span>
                                    </th>
                                    <th className="py-3 px-3 min-w-[190px] bg-amber-500/5">
                                      <div className="flex items-center gap-1.5 text-amber-300">
                                        <Layers className="w-3.5 h-3.5 text-amber-400" />
                                        <span>2. ID Sheet Resume</span>
                                        <span className="text-[8px] font-mono font-bold px-1 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">+Kolom 1</span>
                                      </div>
                                      <span className="text-[9px] font-normal text-slate-400 font-mono">36 Kolom Tahapan</span>
                                    </th>
                                    <th className="py-3 px-3 min-w-[180px] bg-amber-500/5">
                                      <div className="flex items-center gap-1.5 text-amber-300">
                                        <Globe className="w-3.5 h-3.5 text-amber-400" />
                                        <span>2. Link CSV Resume</span>
                                        <span className="text-[8px] font-mono font-bold px-1 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">+Kolom 2</span>
                                      </div>
                                      <span className="text-[9px] font-normal text-slate-400 font-mono">Tautan Publik Tamu</span>
                                    </th>
                                    <th className="py-3 px-3 min-w-[190px] bg-sky-500/5">
                                      <div className="flex items-center gap-1.5 text-sky-300">
                                        <Mail className="w-3.5 h-3.5 text-sky-400" />
                                        <span>3. ID Sheet Surat</span>
                                        <span className="text-[8px] font-mono font-bold px-1 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">+Kolom 3</span>
                                      </div>
                                      <span className="text-[9px] font-normal text-slate-400 font-mono">13 Kolom Administrasi</span>
                                    </th>
                                    <th className="py-3 px-3 min-w-[180px] bg-sky-500/5">
                                      <div className="flex items-center gap-1.5 text-sky-300">
                                        <Globe className="w-3.5 h-3.5 text-sky-400" />
                                        <span>3. Link CSV Surat</span>
                                        <span className="text-[8px] font-mono font-bold px-1 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">+Kolom 4</span>
                                      </div>
                                      <span className="text-[9px] font-normal text-slate-400 font-mono">Tautan Publik Tamu</span>
                                    </th>
                                    <th className="py-3 px-3 min-w-[160px]">Folder Google Drive</th>
                                    <th className="py-3 px-3 text-center min-w-[160px]">Aksi & Pengaturan</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5 bg-slate-900/40">
                                  {projects.map((proj, idx) => (
                                    <tr 
                                      key={proj.id} 
                                      className={`hover:bg-white/5 transition-colors ${activeProjectId === proj.id ? 'bg-amber-500/5' : ''}`}
                                    >
                                      {/* No */}
                                      <td className="py-3 px-3 text-center font-mono font-bold text-slate-400">
                                        {idx + 1}
                                      </td>

                                      {/* Nama Jalur */}
                                      <td className="py-3 px-3">
                                        <div className="space-y-0.5">
                                          <span className="font-extrabold text-white block text-xs leading-snug">
                                            {proj.name}
                                          </span>
                                          <div className="flex items-center gap-2">
                                            <span className="text-[10px] text-amber-400 font-mono">ID: {proj.id}</span>
                                            {activeProjectId === proj.id && (
                                              <span className="text-[8px] font-extrabold px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                                Jalur Aktif
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      </td>

                                      {/* File 1: Data Lahan (267 Kolom) */}
                                      <td className="py-3 px-3">
                                        <div className="space-y-1">
                                          <div className="flex items-center gap-1.5">
                                            {proj.spreadsheetId ? (
                                              <span className="text-emerald-300 font-mono text-[10px] truncate max-w-[130px]" title={proj.spreadsheetId}>
                                                {proj.spreadsheetId}
                                              </span>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={isAutoCreatingSheet}
                                                onClick={() => handleAutoCreateProjectSpreadsheet(proj)}
                                                className="text-[9px] font-bold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20 cursor-pointer flex items-center gap-1"
                                                title="Buat Google Sheet Lahan (267 Kolom)"
                                              >
                                                <Sparkles className="w-2.5 h-2.5" />
                                                Buat Sheet
                                              </button>
                                            )}
                                            {proj.spreadsheetId && (
                                              <a
                                                href={`https://docs.google.com/spreadsheets/d/${proj.spreadsheetId}/edit`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-emerald-400 hover:text-emerald-300 shrink-0"
                                                title="Buka di Google Sheets"
                                              >
                                                <ExternalLink className="w-3 h-3" />
                                              </a>
                                            )}
                                          </div>
                                          {proj.publicCsvUrl ? (
                                            <div className="flex items-center gap-1.5 text-[9px]">
                                              <span className="text-sky-300 font-mono truncate max-w-[100px]" title={proj.publicCsvUrl}>CSV Aktif</span>
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.publicCsvUrl!)}
                                                className="text-[8px] font-bold px-1 py-0.2 bg-sky-500/20 text-sky-300 rounded hover:bg-sky-500/30 cursor-pointer"
                                                title="Uji akses CSV Lahan"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.publicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-sky-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                          ) : (
                                            <span className="text-[9px] text-slate-600 italic block">CSV: Belum diisi</span>
                                          )}
                                        </div>
                                      </td>

                                      {/* [KOLOM BARU 1] File 2: ID Sheet Resume */}
                                      <td className="py-3 px-3 bg-amber-500/5">
                                        <div className="space-y-1">
                                          <div className="flex items-center gap-1.5">
                                            {proj.resumeSpreadsheetId ? (
                                              <span className="text-amber-300 font-mono text-[10px] truncate max-w-[120px]" title={proj.resumeSpreadsheetId}>
                                                {proj.resumeSpreadsheetId}
                                              </span>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={isAutoCreatingSheet}
                                                onClick={() => handleAutoCreateResumeSpreadsheetForProject(proj)}
                                                className="text-[9px] font-bold text-amber-400 hover:text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20 cursor-pointer flex items-center gap-1"
                                                title="Buat Google Sheet Resume (36 Kolom)"
                                              >
                                                <Sparkles className="w-2.5 h-2.5" />
                                                Buat Sheet
                                              </button>
                                            )}
                                            {proj.resumeSpreadsheetId && (
                                              <a
                                                href={`https://docs.google.com/spreadsheets/d/${proj.resumeSpreadsheetId}/edit`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-amber-400 hover:text-amber-300 shrink-0"
                                                title="Buka Spreadsheet Resume di Google Sheets"
                                              >
                                                <ExternalLink className="w-3 h-3" />
                                              </a>
                                            )}
                                          </div>
                                          <span className="text-[9px] font-mono text-slate-400 block">36 Kolom Tahapan</span>
                                        </div>
                                      </td>

                                      {/* [KOLOM BARU 2] File 2: Link CSV Resume */}
                                      <td className="py-3 px-3 bg-amber-500/5">
                                        {proj.resumePublicCsvUrl ? (
                                          <div className="space-y-1">
                                            <div className="flex items-center gap-1.5 text-[9px]">
                                              <span className="text-amber-300 font-mono truncate max-w-[110px]" title={proj.resumePublicCsvUrl}>
                                                CSV Resume Aktif
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.resumePublicCsvUrl!)}
                                                className="text-[8px] font-bold px-1 py-0.2 bg-amber-500/20 text-amber-300 rounded hover:bg-amber-500/30 cursor-pointer"
                                                title="Uji akses CSV Resume"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.resumePublicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-amber-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                            <span className="text-[8px] text-emerald-400 font-bold">✓ Siap Mode Tamu</span>
                                          </div>
                                        ) : (
                                          <span className="text-[9px] text-slate-600 italic block">Belum diisi</span>
                                        )}
                                      </td>

                                      {/* [KOLOM BARU 3] File 3: ID Sheet Surat Instansi */}
                                      <td className="py-3 px-3 bg-sky-500/5">
                                        <div className="space-y-1">
                                          <div className="flex items-center gap-1.5">
                                            {proj.agencyLetterSpreadsheetId ? (
                                              <span className="text-sky-300 font-mono text-[10px] truncate max-w-[120px]" title={proj.agencyLetterSpreadsheetId}>
                                                {proj.agencyLetterSpreadsheetId}
                                              </span>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={isAutoCreatingSheet}
                                                onClick={() => handleAutoCreateAgencyLetterSpreadsheetForProject(proj)}
                                                className="text-[9px] font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 px-2 py-0.5 rounded border border-sky-500/20 cursor-pointer flex items-center gap-1"
                                                title="Buat Google Sheet Surat Instansi (13 Kolom)"
                                              >
                                                <Sparkles className="w-2.5 h-2.5" />
                                                Buat Sheet
                                              </button>
                                            )}
                                            {proj.agencyLetterSpreadsheetId && (
                                              <a
                                                href={`https://docs.google.com/spreadsheets/d/${proj.agencyLetterSpreadsheetId}/edit`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-sky-400 hover:text-sky-300 shrink-0"
                                                title="Buka Spreadsheet Surat di Google Sheets"
                                              >
                                                <ExternalLink className="w-3 h-3" />
                                              </a>
                                            )}
                                          </div>
                                          <span className="text-[9px] font-mono text-slate-400 block">13 Kolom Administrasi</span>
                                        </div>
                                      </td>

                                      {/* [KOLOM BARU 4] File 3: Link CSV Surat Instansi */}
                                      <td className="py-3 px-3 bg-sky-500/5">
                                        {proj.agencyLetterPublicCsvUrl ? (
                                          <div className="space-y-1">
                                            <div className="flex items-center gap-1.5 text-[9px]">
                                              <span className="text-sky-300 font-mono truncate max-w-[110px]" title={proj.agencyLetterPublicCsvUrl}>
                                                CSV Surat Aktif
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.agencyLetterPublicCsvUrl!)}
                                                className="text-[8px] font-bold px-1 py-0.2 bg-sky-500/20 text-sky-300 rounded hover:bg-sky-500/30 cursor-pointer"
                                                title="Uji akses CSV Surat Instansi"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.agencyLetterPublicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-sky-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                            <span className="text-[8px] text-emerald-400 font-bold">✓ Siap Mode Tamu</span>
                                          </div>
                                        ) : (
                                          <span className="text-[9px] text-slate-600 italic block">Belum diisi</span>
                                        )}
                                      </td>

                                      {/* Folder Google Drive */}
                                      <td className="py-3 px-3 font-mono text-[9px]">
                                        <div className="space-y-0.5">
                                          <div>
                                            <span className="text-slate-500">Utama: </span>
                                            <span className="text-slate-300">{proj.folderId ? `${proj.folderId.slice(0, 10)}...` : '-'}</span>
                                          </div>
                                          <div>
                                            <span className="text-slate-500">PDF: </span>
                                            <span className="text-slate-300">{proj.uploadsFolderId ? `${proj.uploadsFolderId.slice(0, 10)}...` : '-'}</span>
                                          </div>
                                          {proj.resumeUploadsFolderId && (
                                            <div className="text-amber-300">
                                              <span className="text-amber-400 font-bold">Resume: </span>
                                              <span title={proj.resumeUploadsFolderId}>{`${proj.resumeUploadsFolderId.slice(0, 10)}...`}</span>
                                            </div>
                                          )}
                                          {proj.agencyLetterUploadsFolderId && (
                                            <div className="text-sky-300">
                                              <span className="text-sky-400 font-bold">Surat: </span>
                                              <span title={proj.agencyLetterUploadsFolderId}>{`${proj.agencyLetterUploadsFolderId.slice(0, 10)}...`}</span>
                                            </div>
                                          )}
                                          {proj.geojsonFolderId && (
                                            <div className="text-amber-300">
                                              <span className="text-amber-400 font-bold">GeoJSON: </span>
                                              <span>{`${proj.geojsonFolderId.slice(0, 10)}...`}</span>
                                            </div>
                                          )}
                                        </div>
                                      </td>

                                      {/* Aksi & Pengaturan */}
                                      <td className="py-3 px-3">
                                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                                          <div className="inline-flex items-center rounded overflow-hidden border border-emerald-500/35 bg-emerald-500/10">
                                            <button
                                              type="button"
                                              onClick={() => handleCopyGuestLink(proj, false)}
                                              className="px-2 py-1 hover:bg-emerald-500/20 text-emerald-300 text-[10px] font-bold cursor-pointer flex items-center gap-1"
                                              title={proj.guestSlug ? `Salin Link Tamu Pendek: ${window.location.origin}/t/${proj.guestSlug}` : 'Buat & Salin Link Tamu Pendek Per-Jalur'}
                                            >
                                              {copiedGuestProjectId === proj.id ? (
                                                <Check className="w-2.5 h-2.5 text-emerald-300" />
                                              ) : (
                                                <Link2 className="w-2.5 h-2.5 text-emerald-400" />
                                              )}
                                              <span>
                                                {copiedGuestProjectId === proj.id
                                                  ? 'Tersalin!'
                                                  : proj.guestSlug
                                                    ? `/t/${proj.guestSlug}`
                                                    : 'Link Tamu'}
                                              </span>
                                            </button>
                                            {proj.guestSlug && (
                                              <button
                                                type="button"
                                                onClick={() => handleCopyGuestLink(proj, true)}
                                                className="px-1.5 py-1 border-l border-emerald-500/25 hover:bg-emerald-500/20 text-emerald-400 cursor-pointer"
                                                title="Acak ulang kode link pendek (nonaktifkan link lama)"
                                              >
                                                <RefreshCw className="w-2.5 h-2.5" />
                                              </button>
                                            )}
                                          </div>
                                          {activeProjectId !== proj.id && (
                                            <button
                                              type="button"
                                              onClick={() => handleSwitchProject(proj.id)}
                                              className="px-2 py-1 bg-white/5 hover:bg-white/10 text-slate-200 text-[10px] font-bold rounded cursor-pointer"
                                              title="Jadikan jalur ini aktif"
                                            >
                                              Buka
                                            </button>
                                          )}

                                          {proj.geojsonFolderId && (
                                            <button
                                              type="button"
                                              disabled={isSyncingDriveGeoJSON === proj.id}
                                              onClick={() => handleSyncDriveGeoJSON(proj)}
                                              className="px-2 py-1 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[10px] font-bold rounded cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                              title="Tarik 3 Berkas GeoJSON dari Google Drive Folder"
                                            >
                                              <RefreshCw className={`w-2.5 h-2.5 ${isSyncingDriveGeoJSON === proj.id ? 'animate-spin' : 'text-amber-400'}`} />
                                              GeoJSON
                                            </button>
                                          )}

                                          {(!proj.spreadsheetId || !proj.resumeSpreadsheetId || !proj.agencyLetterSpreadsheetId) && (
                                            <button
                                              type="button"
                                              disabled={isAutoCreatingSheet}
                                              onClick={() => handleAutoCreateAllSpreadsheetsForProject(proj)}
                                              className="px-2 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold rounded cursor-pointer flex items-center gap-1"
                                              title="Buat Otomatis 3 Spreadsheet Sekaligus di Drive"
                                            >
                                              <Sparkles className="w-2.5 h-2.5 text-emerald-400" />
                                              3 Sheet
                                            </button>
                                          )}

                                          <button
                                            type="button"
                                            onClick={() => setEditingPdfConfigProjectId(proj.id)}
                                            className="px-2 py-1 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-[10px] font-bold rounded cursor-pointer flex items-center gap-1"
                                            title="Atur Kop Header, Footer & Proyeksi Koordinat Form Inventarisasi PDF untuk jalur ini"
                                          >
                                            <FileText className="w-2.5 h-2.5 text-sky-400" />
                                            Kop PDF ({getCoordinateProjectionOption(proj.inventoryPdfConfig?.coordinateProjection).shortName})
                                          </button>

                                          <button
                                            type="button"
                                            onClick={() => startEditingProject(proj)}
                                            className="px-2 py-1 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/20 text-[10px] font-bold rounded cursor-pointer flex items-center gap-1"
                                            title="Edit 3 ID Sheet & 3 Link CSV"
                                          >
                                            <Settings className="w-2.5 h-2.5" />
                                            Edit
                                          </button>

                                          <button
                                            type="button"
                                            onClick={() => handleDeleteProject(proj.id)}
                                            className="px-1.5 py-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 text-[10px] font-bold rounded cursor-pointer"
                                            title="Hapus Jalur"
                                          >
                                            <Trash2 className="w-2.5 h-2.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : (
                            /* TAMPILAN KARTU JALUR PROYEK */
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                              {projects.map(proj => (
                                <div key={proj.id} className="flex flex-col gap-2.5 bg-white/5 p-4 rounded-xl border border-white/5 hover:border-white/10 transition-all">
                                  <div className="flex justify-between items-start text-xs">
                                    <div className="space-y-1">
                                      <span className="font-extrabold text-slate-200 text-sm block leading-snug">{proj.name}</span>
                                      <span className="text-[10px] text-amber-400 font-mono block">ID Jalur: {proj.id}</span>
                                    </div>
                                    <div className="flex flex-col items-end gap-1 shrink-0">
                                      <span className={`text-[8px] font-mono font-bold px-1.5 py-0.5 rounded uppercase tracking-wider border ${
                                        (proj.spreadsheetId && proj.resumeSpreadsheetId && proj.agencyLetterSpreadsheetId)
                                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' 
                                          : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                      }`}>
                                        {[proj.spreadsheetId, proj.resumeSpreadsheetId, proj.agencyLetterSpreadsheetId].filter(Boolean).length}/3 Sheets Aktif
                                      </span>
                                      <span className={`text-[8px] font-mono font-bold px-1.5 py-0.5 rounded uppercase tracking-wider border ${
                                        [proj.publicCsvUrl, proj.resumePublicCsvUrl, proj.agencyLetterPublicCsvUrl].filter(Boolean).length > 0
                                          ? 'bg-sky-500/10 text-sky-400 border-sky-500/20' 
                                          : 'bg-slate-800 text-slate-400 border-slate-700'
                                      }`}>
                                        {[proj.publicCsvUrl, proj.resumePublicCsvUrl, proj.agencyLetterPublicCsvUrl].filter(Boolean).length}/3 CSV Publik
                                      </span>
                                    </div>
                                  </div>
                                  
                                  {/* 3 Kotak Spreadsheet File Per Jalur */}
                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-white/5 text-[10px]">
                                    {/* 1. File Data Lahan */}
                                    <div className="p-2.5 bg-slate-950/70 rounded-xl border border-white/5 space-y-1.5 flex flex-col justify-between">
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between font-bold">
                                          <span className="text-slate-200 flex items-center gap-1">
                                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                                            1. Data Lahan
                                          </span>
                                          <span className={`text-[8px] font-mono font-bold px-1 py-0.2 rounded ${
                                            proj.spreadsheetId ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
                                          }`}>
                                            {proj.spreadsheetId ? '✓ Ready' : 'Belum Ada'}
                                          </span>
                                        </div>
                                        <p className="text-[9px] text-slate-400">267 Kolom Standar</p>
                                        {proj.spreadsheetId ? (
                                          <div className="flex items-center justify-between gap-1 text-[9px] font-mono">
                                            <span className="text-emerald-300 truncate max-w-[120px]" title={proj.spreadsheetId}>{proj.spreadsheetId}</span>
                                            <a
                                              href={`https://docs.google.com/spreadsheets/d/${proj.spreadsheetId}/edit`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-emerald-400 hover:text-emerald-300 shrink-0"
                                              title="Buka di Google Sheets"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                            </a>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={isAutoCreatingSheet}
                                            onClick={() => handleAutoCreateProjectSpreadsheet(proj)}
                                            className="text-[9px] font-bold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 px-2 py-0.5 rounded border border-emerald-500/20 cursor-pointer flex items-center gap-1 w-full justify-center"
                                          >
                                            <Sparkles className="w-2.5 h-2.5" />
                                            Buat File (267 Kolom)
                                          </button>
                                        )}
                                      </div>
                                      <div className="pt-1.5 border-t border-white/5 space-y-1">
                                        <div className="flex items-center justify-between text-[9px]">
                                          <span className="text-slate-400">Tautan CSV:</span>
                                          {proj.publicCsvUrl ? (
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.publicCsvUrl!)}
                                                className="text-[8px] font-bold px-1.5 py-0.2 bg-sky-500/20 text-sky-300 rounded hover:bg-sky-500/30 cursor-pointer"
                                                title="Uji akses CSV"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.publicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-sky-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                          ) : (
                                            <span className="text-slate-600 italic">Belum diisi</span>
                                          )}
                                        </div>
                                      </div>
                                    </div>

                                    {/* 2. File Resume Project */}
                                    <div className="p-2.5 bg-slate-950/70 rounded-xl border border-white/5 space-y-1.5 flex flex-col justify-between">
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between font-bold">
                                          <span className="text-slate-200 flex items-center gap-1">
                                            <Layers className="w-3.5 h-3.5 text-amber-400" />
                                            2. Resume Proyek
                                          </span>
                                          <span className={`text-[8px] font-mono font-bold px-1 py-0.2 rounded ${
                                            proj.resumeSpreadsheetId ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
                                          }`}>
                                            {proj.resumeSpreadsheetId ? '✓ Ready' : 'Belum Ada'}
                                          </span>
                                        </div>
                                        <p className="text-[9px] text-slate-400">36 Kolom Tahapan</p>
                                        {proj.resumeSpreadsheetId ? (
                                          <div className="flex items-center justify-between gap-1 text-[9px] font-mono">
                                            <span className="text-amber-300 truncate max-w-[120px]" title={proj.resumeSpreadsheetId}>{proj.resumeSpreadsheetId}</span>
                                            <a
                                              href={`https://docs.google.com/spreadsheets/d/${proj.resumeSpreadsheetId}/edit`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-amber-400 hover:text-amber-300 shrink-0"
                                              title="Buka di Google Sheets"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                            </a>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={isAutoCreatingSheet}
                                            onClick={() => handleAutoCreateResumeSpreadsheetForProject(proj)}
                                            className="text-[9px] font-bold text-amber-400 hover:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 px-2 py-0.5 rounded border border-amber-500/20 cursor-pointer flex items-center gap-1 w-full justify-center"
                                          >
                                            <Sparkles className="w-2.5 h-2.5" />
                                            Buat File (36 Kolom)
                                          </button>
                                        )}
                                      </div>
                                      <div className="pt-1.5 border-t border-white/5 space-y-1">
                                        <div className="flex items-center justify-between text-[9px]">
                                          <span className="text-slate-400">Tautan CSV:</span>
                                          {proj.resumePublicCsvUrl ? (
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.resumePublicCsvUrl!)}
                                                className="text-[8px] font-bold px-1.5 py-0.2 bg-amber-500/20 text-amber-300 rounded hover:bg-amber-500/30 cursor-pointer"
                                                title="Uji akses CSV"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.resumePublicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-amber-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                          ) : (
                                            <span className="text-slate-600 italic">Belum diisi</span>
                                          )}
                                        </div>
                                      </div>
                                    </div>

                                    {/* 3. File Surat Instansi */}
                                    <div className="p-2.5 bg-slate-950/70 rounded-xl border border-white/5 space-y-1.5 flex flex-col justify-between">
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between font-bold">
                                          <span className="text-slate-200 flex items-center gap-1">
                                            <Mail className="w-3.5 h-3.5 text-sky-400" />
                                            3. Surat Instansi
                                          </span>
                                          <span className={`text-[8px] font-mono font-bold px-1 py-0.2 rounded ${
                                            proj.agencyLetterSpreadsheetId ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
                                          }`}>
                                            {proj.agencyLetterSpreadsheetId ? '✓ Ready' : 'Belum Ada'}
                                          </span>
                                        </div>
                                        <p className="text-[9px] text-slate-400">13 Kolom Administrasi</p>
                                        {proj.agencyLetterSpreadsheetId ? (
                                          <div className="flex items-center justify-between gap-1 text-[9px] font-mono">
                                            <span className="text-sky-300 truncate max-w-[120px]" title={proj.agencyLetterSpreadsheetId}>{proj.agencyLetterSpreadsheetId}</span>
                                            <a
                                              href={`https://docs.google.com/spreadsheets/d/${proj.agencyLetterSpreadsheetId}/edit`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-sky-400 hover:text-sky-300 shrink-0"
                                              title="Buka di Google Sheets"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                            </a>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={isAutoCreatingSheet}
                                            onClick={() => handleAutoCreateAgencyLetterSpreadsheetForProject(proj)}
                                            className="text-[9px] font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 px-2 py-0.5 rounded border border-sky-500/20 cursor-pointer flex items-center gap-1 w-full justify-center"
                                          >
                                            <Sparkles className="w-2.5 h-2.5" />
                                            Buat File (13 Kolom)
                                          </button>
                                        )}
                                      </div>
                                      <div className="pt-1.5 border-t border-white/5 space-y-1">
                                        <div className="flex items-center justify-between text-[9px]">
                                          <span className="text-slate-400">Tautan CSV:</span>
                                          {proj.agencyLetterPublicCsvUrl ? (
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() => handleTestPublicCsv(proj.agencyLetterPublicCsvUrl!)}
                                                className="text-[8px] font-bold px-1.5 py-0.2 bg-sky-500/20 text-sky-300 rounded hover:bg-sky-500/30 cursor-pointer"
                                                title="Uji akses CSV"
                                              >
                                                Uji
                                              </button>
                                              <a href={proj.agencyLetterPublicCsvUrl} target="_blank" rel="noopener noreferrer" className="text-sky-400">
                                                <ExternalLink className="w-2.5 h-2.5" />
                                              </a>
                                            </div>
                                          ) : (
                                            <span className="text-slate-600 italic">Belum diisi</span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  </div>

                                  {/* Folder IDs info */}
                                  {(proj.folderId || proj.uploadsFolderId || proj.resumeUploadsFolderId || proj.agencyLetterUploadsFolderId || proj.geojsonFolderId) && (
                                    <div className="text-[9px] font-mono text-slate-500 flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-white/5 items-center">
                                      {proj.folderId && <span>Folder Drive: <span className="text-slate-300 select-all">{proj.folderId}</span></span>}
                                      {proj.uploadsFolderId && <span>Folder PDF: <span className="text-slate-300 select-all">{proj.uploadsFolderId}</span></span>}
                                      {proj.resumeUploadsFolderId && (
                                        <span className="flex items-center gap-1 text-amber-300">
                                          <Folder className="w-3 h-3 text-amber-400" />
                                          Folder Resume: <span className="text-amber-200 select-all">{proj.resumeUploadsFolderId}</span>
                                        </span>
                                      )}
                                      {proj.agencyLetterUploadsFolderId && (
                                        <span className="flex items-center gap-1 text-sky-300">
                                          <Folder className="w-3 h-3 text-sky-400" />
                                          Folder Surat: <span className="text-sky-200 select-all">{proj.agencyLetterUploadsFolderId}</span>
                                        </span>
                                      )}
                                      {proj.geojsonFolderId && (
                                        <span className="flex items-center gap-1 text-purple-300">
                                          <Layers className="w-3 h-3 text-purple-400" />
                                          Folder GeoJSON: <span className="text-purple-200 select-all">{proj.geojsonFolderId}</span>
                                        </span>
                                      )}
                                    </div>
                                  )}

                                  {/* Action Buttons Footer */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/5">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {activeProjectId === proj.id ? (
                                        <span className="text-[11px] font-extrabold text-amber-400 bg-amber-500/15 px-2.5 py-1 rounded-lg border border-amber-500/25 flex items-center gap-1">
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                          Jalur Aktif
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => handleSwitchProject(proj.id)}
                                          className="text-xs font-bold text-slate-200 hover:text-white px-2.5 py-1 bg-white/5 hover:bg-white/10 rounded-lg border border-white/10 transition-all cursor-pointer"
                                          title="Jadikan jalur ini sebagai proyek aktif"
                                        >
                                          Buka Jalur Ini
                                        </button>
                                      )}

                                      {/* Tombol Tarik 3 GeoJSON dari Drive jika folder ID disetel */}
                                      {proj.geojsonFolderId && (
                                        <button
                                          type="button"
                                          disabled={isSyncingDriveGeoJSON === proj.id}
                                          onClick={() => handleSyncDriveGeoJSON(proj)}
                                          className="text-[11px] font-bold text-amber-300 hover:text-amber-200 px-2.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 rounded-lg border border-amber-500/30 transition-all cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                          title="Tarik & sinkronkan 3 file GeoJSON (Bidang, Jalur, Tower) dari folder Google Drive ini"
                                        >
                                          <RefreshCw className={`w-3 h-3 ${isSyncingDriveGeoJSON === proj.id ? 'animate-spin' : 'text-amber-400'}`} />
                                          {isSyncingDriveGeoJSON === proj.id ? 'Menarik GeoJSON...' : 'Tarik 3 GeoJSON'}
                                        </button>
                                      )}

                                      {/* Tombol Buat Lengkap 3 Spreadsheet sekaligus jika ada yang belum dibuat */}
                                      {(!proj.spreadsheetId || !proj.resumeSpreadsheetId || !proj.agencyLetterSpreadsheetId) && (
                                        <button
                                          type="button"
                                          disabled={isAutoCreatingSheet}
                                          onClick={() => handleAutoCreateAllSpreadsheetsForProject(proj)}
                                          className="text-[11px] font-bold text-emerald-300 hover:text-emerald-200 px-2.5 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 rounded-lg border border-emerald-500/30 transition-all cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                          title="Buat Folder Drive dan 3 Spreadsheet (Lahan, Resume, Surat) sekaligus dengan 1 klik"
                                        >
                                          <Sparkles className={`w-3.5 h-3.5 ${isAutoCreatingSheet ? 'animate-spin' : 'text-emerald-400'}`} />
                                          Buat 3 Spreadsheet Lengkap
                                        </button>
                                      )}

                                      {/* Unduh Template Dropdown / Buttons */}
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => downloadSheetHeaderTemplate('xlsx', proj.name)}
                                          className="text-[10px] font-bold text-slate-300 hover:text-white px-2 py-1 bg-white/5 hover:bg-white/10 rounded-lg border border-white/10 transition-all cursor-pointer flex items-center gap-1"
                                          title="Unduh Template Excel Data Lahan (267 Kolom)"
                                        >
                                          <Download className="w-3 h-3 text-emerald-400" />
                                          Excel Lahan
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => downloadResumeHeaderTemplate('xlsx', proj.name)}
                                          className="text-[10px] font-bold text-slate-300 hover:text-white px-2 py-1 bg-white/5 hover:bg-white/10 rounded-lg border border-white/10 transition-all cursor-pointer flex items-center gap-1"
                                          title="Unduh Template Excel Resume Proyek (36 Kolom)"
                                        >
                                          <Download className="w-3 h-3 text-amber-400" />
                                          Excel Resume
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => downloadAgencyLetterHeaderTemplate('xlsx', proj.name)}
                                          className="text-[10px] font-bold text-slate-300 hover:text-white px-2 py-1 bg-white/5 hover:bg-white/10 rounded-lg border border-white/10 transition-all cursor-pointer flex items-center gap-1"
                                          title="Unduh Template Excel Surat Instansi (13 Kolom)"
                                        >
                                          <Download className="w-3 h-3 text-sky-400" />
                                          Excel Surat
                                        </button>
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <div className="inline-flex items-center rounded-lg overflow-hidden border border-emerald-500/35 bg-emerald-500/15">
                                        <button
                                          type="button"
                                          onClick={() => handleCopyGuestLink(proj, false)}
                                          className="text-emerald-300 hover:text-emerald-200 text-xs font-bold px-2.5 py-1 hover:bg-emerald-500/25 cursor-pointer transition-all flex items-center gap-1"
                                          title={proj.guestSlug ? `Salin Link Tamu: ${window.location.origin}/t/${proj.guestSlug}` : 'Buat & Salin Link Tamu Pendek Per-Jalur'}
                                        >
                                          {copiedGuestProjectId === proj.id ? (
                                            <Check className="w-3.5 h-3.5 text-emerald-300" />
                                          ) : (
                                            <Link2 className="w-3.5 h-3.5 text-emerald-400" />
                                          )}
                                          <span>
                                            {copiedGuestProjectId === proj.id
                                              ? 'Tersalin!'
                                              : proj.guestSlug
                                                ? `Link Tamu (/t/${proj.guestSlug})`
                                                : 'Salin Link Tamu'}
                                          </span>
                                        </button>
                                        {proj.guestSlug && (
                                          <button
                                            type="button"
                                            onClick={() => handleCopyGuestLink(proj, true)}
                                            className="px-2 py-1 border-l border-emerald-500/30 hover:bg-emerald-500/25 text-emerald-300 cursor-pointer"
                                            title="Ganti kode link pendek (link lama tidak berlaku)"
                                          >
                                            <RefreshCw className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => setEditingPdfConfigProjectId(proj.id)}
                                        className="text-sky-300 hover:text-sky-200 text-xs font-bold px-2.5 py-1 bg-sky-500/15 rounded-lg cursor-pointer border border-sky-500/30 hover:bg-sky-500/25 transition-all flex items-center gap-1"
                                        title="Atur Kop Header, Footer & Proyeksi Koordinat Form Inventarisasi PDF untuk jalur ini"
                                      >
                                        <FileText className="w-3.5 h-3.5 text-sky-400" />
                                        Kop PDF ({getCoordinateProjectionOption(proj.inventoryPdfConfig?.coordinateProjection).shortName})
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => startEditingProject(proj)}
                                        className="text-amber-400 hover:text-amber-300 text-xs font-bold px-2.5 py-1 bg-amber-500/10 rounded-lg cursor-pointer border border-amber-500/15 hover:bg-amber-500/20 transition-all flex items-center gap-1"
                                        title="Edit Manual 3 ID Spreadsheet, 3 Link CSV, & Folder"
                                      >
                                        <Settings className="w-3.5 h-3.5" />
                                        Edit ID
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteProject(proj.id)}
                                        className="text-rose-400 hover:text-rose-300 text-xs font-bold px-2.5 py-1 bg-rose-500/10 rounded-lg cursor-pointer border border-rose-500/15 hover:bg-rose-500/20 transition-all"
                                      >
                                        Hapus
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Tambah Jalur Kompensasi Baru Form */}
                        {isAddingProject && (
                          <div className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-4 animate-fadeIn" id="admin_add_project_form">
                            <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
                              <div className="flex items-center gap-1.5 text-amber-300 text-xs font-bold uppercase tracking-wider">
                                <Plus className="w-4 h-4 text-amber-400" />
                                Tambah Jalur Kompensasi Baru (3 Spreadsheet & Folder)
                              </div>
                              <button
                                onClick={() => setIsAddingProject(false)}
                                className="text-slate-400 hover:text-white text-sm font-bold"
                              >
                                ✕
                              </button>
                            </div>
                            <p className="text-xs text-slate-400 leading-normal">
                              Masukkan nama jalur baru. Jika Anda membiarkan kolom ID Spreadsheet kosong, sistem dapat otomatis membuatnya di Google Drive Anda (memerlukan masuk akun Google).
                            </p>
                            <form onSubmit={handleAddProject} className="space-y-4 mt-2">
                              <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Nama Jalur Kompensasi (Wajib)</label>
                                <input
                                  type="text"
                                  required
                                  value={newProjectName}
                                  onChange={(e) => setNewProjectName(e.target.value)}
                                  placeholder="Contoh: KOMPENSASI ROW 150 kV GRATI - BANGIL"
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 uppercase font-semibold placeholder:normal-case placeholder:font-normal"
                                />
                              </div>

                              {/* 1. File Data Lahan */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-emerald-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5 uppercase">
                                  <FileSpreadsheet className="w-4 h-4" />
                                  1. File Spreadsheet Data Lahan (267 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Google Spreadsheet Lahan</label>
                                    <input
                                      type="text"
                                      value={newProjectSpreadsheetId}
                                      onChange={(e) => setNewProjectSpreadsheetId(e.target.value)}
                                      placeholder="ID Spreadsheet Lahan (Kosongkan jika ingin auto-create)"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                    />
                                  </div>
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Tautan Web CSV Lahan (Tamu)</label>
                                    <input
                                      type="text"
                                      value={newProjectPublicCsvUrl}
                                      onChange={(e) => setNewProjectPublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* 2. File Resume Project */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-amber-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-amber-400 flex items-center gap-1.5 uppercase">
                                  <Layers className="w-4 h-4" />
                                  2. File Spreadsheet Resume Proyek (36 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Google Spreadsheet Resume</label>
                                    <input
                                      type="text"
                                      value={newProjectResumeSpreadsheetId}
                                      onChange={(e) => setNewProjectResumeSpreadsheetId(e.target.value)}
                                      placeholder="ID Spreadsheet Resume (Kosongkan jika ingin auto-create)"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                                    />
                                  </div>
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Tautan Web CSV Resume (Tamu)</label>
                                    <input
                                      type="text"
                                      value={newProjectResumePublicCsvUrl}
                                      onChange={(e) => setNewProjectResumePublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* 3. File Surat Instansi */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-sky-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-sky-400 flex items-center gap-1.5 uppercase">
                                  <Mail className="w-4 h-4" />
                                  3. File Spreadsheet Surat Instansi (13 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Google Spreadsheet Surat</label>
                                    <input
                                      type="text"
                                      value={newProjectAgencyLetterSpreadsheetId}
                                      onChange={(e) => setNewProjectAgencyLetterSpreadsheetId(e.target.value)}
                                      placeholder="ID Spreadsheet Surat (Kosongkan jika ingin auto-create)"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-sky-500"
                                    />
                                  </div>
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Tautan Web CSV Surat (Tamu)</label>
                                    <input
                                      type="text"
                                      value={newProjectAgencyLetterPublicCsvUrl}
                                      onChange={(e) => setNewProjectAgencyLetterPublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-sky-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* Folder Drive (Terpisah untuk Resume & Surat) */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Folder Utama Proyek (Drive)</label>
                                  <input
                                    type="text"
                                    value={newProjectFolderId}
                                    onChange={(e) => setNewProjectFolderId(e.target.value)}
                                    placeholder="ID Folder Utama (Contoh: 1XyZ...)"
                                    className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Folder PDF Lahan (Opsional)</label>
                                  <input
                                    type="text"
                                    value={newProjectUploadsFolderId}
                                    onChange={(e) => setNewProjectUploadsFolderId(e.target.value)}
                                    placeholder="ID Folder PDF Lahan (Contoh: 1AbC...)"
                                    className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-amber-400 uppercase block mb-1 flex items-center gap-1">
                                    <Folder className="w-3 h-3" />
                                    ID Folder Berkas Resume (Desa & Min. 4 Foto)
                                  </label>
                                  <input
                                    type="text"
                                    value={newProjectResumeUploadsFolderId}
                                    onChange={(e) => setNewProjectResumeUploadsFolderId(e.target.value)}
                                    placeholder="ID / Link Folder Resume Proyek di Drive"
                                    className="w-full px-3 py-2 bg-slate-900 border border-amber-500/30 rounded-xl text-xs text-amber-200 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                                  />
                                  <span className="text-[9px] text-slate-500 mt-0.5 block">Otomatis membuat subfolder per Desa & Kegiatan</span>
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-sky-400 uppercase block mb-1 flex items-center gap-1">
                                    <Folder className="w-3 h-3" />
                                    ID Folder Berkas Surat (Instansi & Min. 4 Foto)
                                  </label>
                                  <input
                                    type="text"
                                    value={newProjectAgencyLetterUploadsFolderId}
                                    onChange={(e) => setNewProjectAgencyLetterUploadsFolderId(e.target.value)}
                                    placeholder="ID / Link Folder Surat Instansi di Drive"
                                    className="w-full px-3 py-2 bg-slate-900 border border-sky-500/30 rounded-xl text-xs text-sky-200 font-mono focus:outline-none focus:ring-1 focus:ring-sky-500"
                                  />
                                  <span className="text-[9px] text-slate-500 mt-0.5 block">Otomatis membuat subfolder per Instansi</span>
                                </div>
                              </div>

                              {/* Input ID Folder Google Drive Berkas GeoJSON */}
                              <div className="p-4 bg-slate-950/80 rounded-xl border border-amber-500/30 space-y-3">
                                <label className="text-xs font-bold text-amber-300 uppercase flex items-center gap-1.5">
                                  <Layers className="w-4 h-4 text-amber-400" />
                                  ID Folder Google Drive Berkas GeoJSON (3 Berkas Spasial)
                                </label>
                                <input
                                  type="text"
                                  value={newProjectGeojsonFolderId}
                                  onChange={(e) => setNewProjectGeojsonFolderId(e.target.value)}
                                  placeholder="Masukkan ID Folder atau Tautan Google Drive (Contoh: 1aBcDeFgH123456789...)"
                                  className="w-full px-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-xs text-amber-200 font-mono focus:outline-none focus:border-amber-500"
                                />

                                {/* Kotak Contoh Format Penamaan 3 Berkas GeoJSON */}
                                <div className="p-3 bg-slate-900/90 rounded-xl border border-white/10 space-y-2">
                                  <div className="flex items-center gap-1.5 text-amber-300 font-bold text-[11px]">
                                    <Info className="w-3.5 h-3.5 text-amber-400" />
                                    <span>Contoh & Standar Penamaan 3 Berkas GeoJSON di Google Drive:</span>
                                  </div>
                                  <p className="text-[10px] text-slate-400 leading-relaxed">
                                    Cukup letakkan 3 berkas <code>.geojson</code> di dalam folder Google Drive Anda. Sistem akan secara otomatis mendeteksi dan mengklasifikasikan tipe layer berdasarkan kata kunci nama berkas atau tipe geometrinya:
                                  </p>
                                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[10px]">
                                    {/* 1. Bidang Tanah */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-emerald-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-emerald-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                        <span>1. Bidang Tanah (Polygon)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-emerald-200 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-500/20 break-all select-all">
                                        KOMPENSASI_ROW_BIDANG_WARGA.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">bidang, warga, persil, tanah, lahan</span>
                                      </p>
                                    </div>

                                    {/* 2. Jalur ROW */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-amber-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-amber-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                                        <span>2. Jalur / Koridor (LineString)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-amber-200 bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-500/20 break-all select-all">
                                        KOMPENSASI_ROW_JALUR_TRANSMISI.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">jalur, row, koridor, span, line</span>
                                      </p>
                                    </div>

                                    {/* 3. Tapak Tower */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-sky-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-sky-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
                                        <span>3. Tapak Tower (Point)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-sky-200 bg-sky-950/60 px-1.5 py-0.5 rounded border border-sky-500/20 break-all select-all">
                                        KOMPENSASI_ROW_TITIK_TOWER.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">tower, tapak, tiang, titik, point</span>
                                      </p>
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {/* Input Link / ID Google Drive Foto Udara / Drone (.tif COG) per Jalur */}
                              <div className="p-4 bg-slate-950/80 rounded-xl border border-sky-500/30 space-y-3">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <label className="text-xs font-bold text-sky-300 uppercase flex items-center gap-1.5">
                                    <Globe className="w-4 h-4 text-sky-400" />
                                    Link / ID File Google Drive Foto Udara / Drone (.tif COG) — Opsional
                                  </label>
                                  <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 self-start sm:self-auto">
                                    0 MB Kuota Firebase · Akses Tamu OK
                                  </span>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                                  <div className="md:col-span-8">
                                    <input
                                      type="text"
                                      value={newProjectAerialCogUrl}
                                      onChange={(e) => setNewProjectAerialCogUrl(e.target.value)}
                                      placeholder="Tempel link Google Drive file .tif (COG) atau File ID (Contoh: https://drive.google.com/file/d/.../view)"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-sky-200 font-mono focus:outline-none focus:border-sky-400"
                                    />
                                  </div>
                                  <div className="md:col-span-4">
                                    <select
                                      value={newProjectAerialCogEpsg}
                                      onChange={(e) => setNewProjectAerialCogEpsg(e.target.value)}
                                      className="w-full px-2.5 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-sky-400"
                                    >
                                      <option value="">Proyeksi: Otomatis dari File COG</option>
                                      <option value="EPSG:32647">UTM Zone 47N (Riau / Bangkinang / Sumut)</option>
                                      <option value="EPSG:32648">UTM Zone 48N (Kepri / Riau Timur)</option>
                                      <option value="EPSG:32747">UTM Zone 47S (Sumbar / Bengkulu / Jambi)</option>
                                      <option value="EPSG:32748">UTM Zone 48S (Lampung / Banten / Jabar)</option>
                                      <option value="EPSG:32749">UTM Zone 49S (Jateng / DIY / Jatim)</option>
                                      <option value="EPSG:32750">UTM Zone 50S (Bali / Sulsel / Kaltim)</option>
                                      <option value="EPSG:3857">Web Mercator (EPSG:3857)</option>
                                    </select>
                                  </div>
                                </div>
                                <p className="text-[10px] text-slate-400">
                                  Streaming langsung dari Google Drive per potongan tile (<span className="font-mono">HTTP Range</span>). Set file Drive ke <strong className="text-slate-200">Siapa saja yang memiliki link → Pelihat (Viewer)</strong> agar Tamu (tanpa login Google) juga bisa melihat di Peta Bidang Tanah.
                                </p>
                              </div>

                              <div className="flex justify-end gap-2 pt-2 border-t border-white/5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAddingProject(false);
                                    setNewProjectName('');
                                    setNewProjectFolderId('');
                                    setNewProjectUploadsFolderId('');
                                    setNewProjectGeojsonFolderId('');
                                    setNewProjectSpreadsheetId('');
                                    setNewProjectPublicCsvUrl('');
                                    setNewProjectResumeSpreadsheetId('');
                                    setNewProjectResumePublicCsvUrl('');
                                    setNewProjectAgencyLetterSpreadsheetId('');
                                    setNewProjectAgencyLetterPublicCsvUrl('');
                                    setNewProjectAerialCogUrl('');
                                    setNewProjectAerialCogEpsg('');
                                  }}
                                  className="px-4 py-2 bg-slate-900 hover:bg-slate-950 text-slate-300 text-xs font-bold rounded-xl border border-white/10 cursor-pointer"
                                >
                                  Batal
                                </button>
                                <button
                                  type="submit"
                                  className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl cursor-pointer shadow-md"
                                >
                                  Simpan & Tambah Jalur
                                </button>
                              </div>
                            </form>
                          </div>
                        )}

                        {/* Manual IDs editor section for 3 Spreadsheets */}
                        {editingProjectId && (
                          <form onSubmit={handleSaveProjectIDs} className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-4 animate-fadeIn">
                            <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
                              <span className="text-[11px] font-extrabold text-amber-300 uppercase tracking-wider block">
                                Edit 3 ID Spreadsheet, Tautan CSV & Folder:
                              </span>
                              <button 
                                type="button"
                                onClick={cancelEditingProject}
                                className="text-slate-400 hover:text-slate-200 font-bold text-xs"
                              >
                                ✕
                              </button>
                            </div>
                            <p className="text-xs text-white font-bold font-mono truncate bg-slate-950/50 p-2.5 rounded-xl border border-white/5">
                              {projects.find(p => p.id === editingProjectId)?.name}
                            </p>
                            
                            <div className="space-y-4">
                              {/* File 1: Data Lahan */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-emerald-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5 uppercase">
                                  <FileSpreadsheet className="w-4 h-4" />
                                  1. Google Spreadsheet Data Lahan (267 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Spreadsheet Lahan</label>
                                    <input
                                      type="text"
                                      value={editSpreadsheetId}
                                      onChange={(e) => setEditSpreadsheetId(e.target.value)}
                                      placeholder="Contoh: 1aBcDeFgH123456789..."
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-emerald-500"
                                    />
                                  </div>
                                  <div>
                                    <div className="flex items-center justify-between mb-1">
                                      <label className="text-[10px] font-bold text-slate-400 uppercase">Tautan Publik CSV Lahan</label>
                                      {editPublicCsvUrl && (
                                        <button
                                          type="button"
                                          disabled={isTestingCsv}
                                          onClick={() => handleTestPublicCsv(editPublicCsvUrl)}
                                          className="text-[9px] font-bold text-emerald-400 hover:text-emerald-300"
                                        >
                                          Uji CSV
                                        </button>
                                      )}
                                    </div>
                                    <input
                                      type="text"
                                      value={editPublicCsvUrl}
                                      onChange={(e) => setEditPublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-emerald-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* File 2: Resume Project */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-amber-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-amber-400 flex items-center gap-1.5 uppercase">
                                  <Layers className="w-4 h-4" />
                                  2. Google Spreadsheet Resume Proyek (36 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Spreadsheet Resume</label>
                                    <input
                                      type="text"
                                      value={editResumeSpreadsheetId}
                                      onChange={(e) => setEditResumeSpreadsheetId(e.target.value)}
                                      placeholder="Contoh: 1XyZ..."
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                                    />
                                  </div>
                                  <div>
                                    <div className="flex items-center justify-between mb-1">
                                      <label className="text-[10px] font-bold text-slate-400 uppercase">Tautan Publik CSV Resume</label>
                                      {editResumePublicCsvUrl && (
                                        <button
                                          type="button"
                                          disabled={isTestingCsv}
                                          onClick={() => handleTestPublicCsv(editResumePublicCsvUrl)}
                                          className="text-[9px] font-bold text-amber-400 hover:text-amber-300"
                                        >
                                          Uji CSV
                                        </button>
                                      )}
                                    </div>
                                    <input
                                      type="text"
                                      value={editResumePublicCsvUrl}
                                      onChange={(e) => setEditResumePublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* File 3: Surat Instansi */}
                              <div className="p-3.5 bg-slate-950/70 rounded-xl border border-sky-500/20 space-y-2.5">
                                <span className="text-xs font-bold text-sky-400 flex items-center gap-1.5 uppercase">
                                  <Mail className="w-4 h-4" />
                                  3. Google Spreadsheet Surat Instansi (13 Kolom)
                                </span>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">ID Spreadsheet Surat</label>
                                    <input
                                      type="text"
                                      value={editAgencyLetterSpreadsheetId}
                                      onChange={(e) => setEditAgencyLetterSpreadsheetId(e.target.value)}
                                      placeholder="Contoh: 1AbC..."
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-sky-500"
                                    />
                                  </div>
                                  <div>
                                    <div className="flex items-center justify-between mb-1">
                                      <label className="text-[10px] font-bold text-slate-400 uppercase">Tautan Publik CSV Surat</label>
                                      {editAgencyLetterPublicCsvUrl && (
                                        <button
                                          type="button"
                                          disabled={isTestingCsv}
                                          onClick={() => handleTestPublicCsv(editAgencyLetterPublicCsvUrl)}
                                          className="text-[9px] font-bold text-sky-400 hover:text-sky-300"
                                        >
                                          Uji CSV
                                        </button>
                                      )}
                                    </div>
                                    <input
                                      type="text"
                                      value={editAgencyLetterPublicCsvUrl}
                                      onChange={(e) => setEditAgencyLetterPublicCsvUrl(e.target.value)}
                                      placeholder="https://docs.google.com/spreadsheets/d/e/.../pub?output=csv"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-sky-500"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* Feedback message */}
                              {csvTestFeedback && (
                                <div className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                                  csvTestFeedback.success 
                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' 
                                    : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                                }`}>
                                  {csvTestFeedback.success ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                                  <span>{csvTestFeedback.message}</span>
                                </div>
                              )}
                              
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Folder Utama ID (Drive)</label>
                                  <input
                                    type="text"
                                    value={editFolderId}
                                    onChange={(e) => setEditFolderId(e.target.value)}
                                    placeholder="Contoh: 1XyZ..."
                                    className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Folder PDF Lahan ID</label>
                                  <input
                                    type="text"
                                    value={editUploadsFolderId}
                                    onChange={(e) => setEditUploadsFolderId(e.target.value)}
                                    placeholder="Contoh: 1AbC..."
                                    className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-amber-400 uppercase block mb-1 flex items-center gap-1">
                                    <Folder className="w-3 h-3" />
                                    Folder Berkas Resume Proyek (Desa & 4 Foto)
                                  </label>
                                  <input
                                    type="text"
                                    value={editResumeUploadsFolderId}
                                    onChange={(e) => setEditResumeUploadsFolderId(e.target.value)}
                                    placeholder="ID / Link Folder Resume di Google Drive"
                                    className="w-full px-3 py-2 bg-slate-900 border border-amber-500/30 rounded-xl text-xs text-amber-200 font-mono focus:outline-none focus:border-amber-500"
                                  />
                                  <span className="text-[9px] text-slate-500 mt-0.5 block">Subfolder dibuat otomatis per Desa & Kegiatan</span>
                                </div>
                                <div>
                                  <label className="text-[10px] font-bold text-sky-400 uppercase block mb-1 flex items-center gap-1">
                                    <Folder className="w-3 h-3" />
                                    Folder Berkas Surat Instansi (Instansi & 4 Foto)
                                  </label>
                                  <input
                                    type="text"
                                    value={editAgencyLetterUploadsFolderId}
                                    onChange={(e) => setEditAgencyLetterUploadsFolderId(e.target.value)}
                                    placeholder="ID / Link Folder Surat di Google Drive"
                                    className="w-full px-3 py-2 bg-slate-900 border border-sky-500/30 rounded-xl text-xs text-sky-200 font-mono focus:outline-none focus:border-sky-500"
                                  />
                                  <span className="text-[9px] text-slate-500 mt-0.5 block">Subfolder dibuat otomatis per Instansi</span>
                                </div>
                              </div>

                              {/* Input ID Folder Google Drive Berkas GeoJSON */}
                              <div className="p-4 bg-slate-950/80 rounded-xl border border-amber-500/30 space-y-3">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <label className="text-xs font-bold text-amber-300 uppercase flex items-center gap-1.5">
                                    <Layers className="w-4 h-4 text-amber-400" />
                                    ID Folder Google Drive Berkas GeoJSON (3 Berkas Spasial)
                                  </label>
                                  {editGeojsonFolderId && editingProjectId && (
                                    <button
                                      type="button"
                                      disabled={isSyncingDriveGeoJSON === editingProjectId}
                                      onClick={() => {
                                        const proj = projects.find(p => p.id === editingProjectId);
                                        if (proj) {
                                          void handleSyncDriveGeoJSON(proj, editGeojsonFolderId, {
                                            silent: false,
                                            force: true,
                                            persistFolderId: true
                                          });
                                        }
                                      }}
                                      className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-lg cursor-pointer flex items-center gap-1.5 shadow transition-all self-start sm:self-auto disabled:opacity-50"
                                      title="Tarik langsung 3 file GeoJSON dari Google Drive ke database Firestore & Peta"
                                    >
                                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncingDriveGeoJSON === editingProjectId ? 'animate-spin' : ''}`} />
                                      {isSyncingDriveGeoJSON === editingProjectId ? 'Mengunduh...' : 'Tarik 3 GeoJSON Sekarang'}
                                    </button>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  value={editGeojsonFolderId}
                                  onChange={(e) => setEditGeojsonFolderId(e.target.value)}
                                  placeholder="Masukkan ID Folder atau Tautan Google Drive (Contoh: 1aBcDeFgH123456789...)"
                                  className="w-full px-3 py-2.5 bg-slate-900 border border-white/10 rounded-xl text-xs text-amber-200 font-mono focus:outline-none focus:border-amber-500"
                                />

                                {/* Kotak Contoh Format Penamaan 3 Berkas GeoJSON */}
                                <div className="p-3 bg-slate-900/90 rounded-xl border border-white/10 space-y-2">
                                  <div className="flex items-center gap-1.5 text-amber-300 font-bold text-[11px]">
                                    <Info className="w-3.5 h-3.5 text-amber-400" />
                                    <span>Contoh & Standar Penamaan 3 Berkas GeoJSON di Google Drive:</span>
                                  </div>
                                  <p className="text-[10px] text-slate-400 leading-relaxed">
                                    Cukup letakkan 3 berkas <code>.geojson</code> di dalam folder Google Drive Anda. Sistem akan secara otomatis mendeteksi dan mengklasifikasikan tipe layer berdasarkan kata kunci nama berkas atau tipe geometrinya:
                                  </p>
                                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[10px]">
                                    {/* 1. Bidang Tanah */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-emerald-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-emerald-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                        <span>1. Bidang Tanah (Polygon)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-emerald-200 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-500/20 break-all select-all">
                                        KOMPENSASI_ROW_BIDANG_WARGA.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">bidang, warga, persil, tanah, lahan</span>
                                      </p>
                                    </div>

                                    {/* 2. Jalur ROW */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-amber-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-amber-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                                        <span>2. Jalur / Koridor (LineString)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-amber-200 bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-500/20 break-all select-all">
                                        KOMPENSASI_ROW_JALUR_TRANSMISI.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">jalur, row, koridor, span, line</span>
                                      </p>
                                    </div>

                                    {/* 3. Tapak Tower */}
                                    <div className="p-2 bg-slate-950 rounded-lg border border-sky-500/30 space-y-1">
                                      <div className="flex items-center gap-1 font-bold text-sky-300">
                                        <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
                                        <span>3. Tapak Tower (Point)</span>
                                      </div>
                                      <div className="font-mono text-[9px] text-sky-200 bg-sky-950/60 px-1.5 py-0.5 rounded border border-sky-500/20 break-all select-all">
                                        KOMPENSASI_ROW_TITIK_TOWER.geojson
                                      </div>
                                      <p className="text-[9px] text-slate-400">
                                        Kata kunci: <span className="text-slate-200 font-semibold">tower, tapak, tiang, titik, point</span>
                                      </p>
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {/* Input Link / ID Google Drive Foto Udara / Drone (.tif COG) Per Jalur */}
                              <div className="p-4 bg-slate-950/80 rounded-xl border border-sky-500/30 space-y-3">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <label className="text-xs font-bold text-sky-300 uppercase flex items-center gap-1.5">
                                    <Globe className="w-4 h-4 text-sky-400" />
                                    Link / ID File Google Drive Foto Udara / Drone (.tif COG)
                                  </label>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                      0 MB Kuota Firebase · Akses Tamu OK
                                    </span>
                                    {editAerialCogUrl.trim() && (
                                      <button
                                        type="button"
                                        disabled={isTestingCog}
                                        onClick={() => void handleTestEditAerialCog(editAerialCogUrl, editAerialCogEpsg, true)}
                                        className="px-2.5 py-1 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold rounded-lg cursor-pointer flex items-center gap-1 transition disabled:opacity-50"
                                        title="Uji apakah file COG bisa diakses langsung oleh Tamu (Guest) lewat Google Drive API Key"
                                      >
                                        <Sparkles className={`w-3 h-3 ${isTestingCog ? 'animate-spin' : ''}`} />
                                        {isTestingCog ? 'Menguji...' : 'Uji Akses Tamu'}
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                                  <div className="md:col-span-8">
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">
                                      Link Google Drive File COG (.tif) atau File ID
                                    </label>
                                    <input
                                      type="text"
                                      value={editAerialCogUrl}
                                      onChange={(e) => {
                                        setEditAerialCogUrl(e.target.value);
                                        setCogTestFeedback(null);
                                      }}
                                      placeholder="Tempel link Google Drive file .tif COG (Contoh: https://drive.google.com/file/d/1AbC.../view?usp=sharing)"
                                      className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-sky-200 font-mono focus:outline-none focus:border-sky-400"
                                    />
                                  </div>
                                  <div className="md:col-span-4">
                                    <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">
                                      Proyeksi / Zona UTM File COG
                                    </label>
                                    <select
                                      value={editAerialCogEpsg}
                                      onChange={(e) => setEditAerialCogEpsg(e.target.value)}
                                      className="w-full px-2.5 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-sky-400"
                                    >
                                      <option value="">Otomatis dari Metadata COG (Disarankan)</option>
                                      <option value="EPSG:32647">UTM Zone 47N — Riau / Bangkinang / Petapahan</option>
                                      <option value="EPSG:32648">UTM Zone 48N — Kepri / Riau Timur</option>
                                      <option value="EPSG:32646">UTM Zone 46N — Aceh Barat</option>
                                      <option value="EPSG:32747">UTM Zone 47S — Sumbar / Bengkulu / Jambi</option>
                                      <option value="EPSG:32748">UTM Zone 48S — Lampung / Banten / Jabar</option>
                                      <option value="EPSG:32749">UTM Zone 49S — Jateng / DIY / Jatim</option>
                                      <option value="EPSG:32750">UTM Zone 50S — Bali / Sulsel / Kaltim</option>
                                      <option value="EPSG:3857">Web Mercator (EPSG:3857)</option>
                                      <option value="EPSG:4326">Geografis WGS84 (EPSG:4326)</option>
                                    </select>
                                  </div>
                                </div>

                                {cogTestFeedback && (
                                  <div className={`p-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                                    cogTestFeedback.success
                                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                                  }`}>
                                    {cogTestFeedback.success ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                                    <span>{cogTestFeedback.message}</span>
                                  </div>
                                )}

                                <p className="text-[10px] text-slate-400 leading-relaxed">
                                  File tetap di Google Drive &amp; di-stream langsung per potongan tile (<span className="font-mono text-sky-200">HTTP Range</span>) di <strong>Peta Bidang Tanah</strong>. Agar <strong>Tamu (tanpa login Google)</strong> ikut melihat, pastikan file di Google Drive diset <strong className="text-slate-200">Siapa saja yang memiliki link → Pelihat (Viewer)</strong>. Kosongkan kolom ini jika jalur belum memiliki Foto Udara.
                                </p>
                              </div>
                            </div>

                            <div className="flex justify-end gap-2 pt-2 border-t border-white/5">
                              <button
                                type="button"
                                onClick={cancelEditingProject}
                                className="px-4 py-2 bg-slate-900 hover:bg-slate-950 text-slate-400 text-xs font-bold rounded-xl border border-white/10"
                              >
                                Batal
                              </button>
                              <button
                                type="submit"
                                className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-md"
                              >
                                Simpan 3 Spreadsheet ID & Sinkronkan
                              </button>
                            </div>
                          </form>
                        )}

                        {/* Modal: Atur Poin Resume Proyek Per Jalur */}
                        {editingStagesProjectId && (
                          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm animate-fadeIn">
                            <div className="glass-card rounded-3xl w-full max-w-2xl border border-amber-500/30 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
                              {/* Modal Header */}
                              <div className="p-5 border-b border-white/10 flex items-center justify-between bg-slate-900/95">
                                <div className="flex items-center gap-3">
                                  <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shrink-0">
                                    <Settings className="w-5 h-5" />
                                  </div>
                                  <div>
                                    <h3 className="text-base font-extrabold text-white tracking-tight flex items-center gap-2">
                                      Atur Poin Tahapan Resume Proyek
                                    </h3>
                                    <p className="text-xs text-slate-400 mt-0.5">
                                      Jalur: <span className="text-amber-300 font-bold">{projects.find(p => p.id === editingStagesProjectId)?.name}</span>
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setEditingStagesProjectId(null)}
                                  className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                                >
                                  <X className="w-5 h-5" />
                                </button>
                              </div>

                              {/* Modal Body */}
                              <div className="p-6 overflow-y-auto space-y-5 flex-1 bg-slate-950/60">
                                <div className="p-3.5 bg-amber-500/10 border border-amber-500/25 rounded-2xl flex items-start gap-3 text-xs text-amber-200">
                                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                                  <p className="leading-relaxed">
                                    Pilih poin tahapan apa saja yang dikerjakan pada proyek ini. Masing-masing proyek dapat memiliki tahapan yang berbeda. Poin yang dinonaktifkan di bawah ini <strong>tidak akan dihitung dalam persentase progres</strong> dan disembunyikan dari Menu 1.4 (Resume Proyek).
                                  </p>
                                </div>

                                {/* Quick Presets */}
                                <div className="space-y-2">
                                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">
                                    Pilihan Cepat (Presets):
                                  </span>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTempProjectStages(tempProjectStages.map(s => ({ ...s, active: true })));
                                      }}
                                      className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 transition-all cursor-pointer"
                                    >
                                      Aktifkan Semua (6 Tahap)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTempProjectStages(tempProjectStages.map(s => ({
                                          ...s,
                                          active: s.key !== 'bushClearing'
                                        })));
                                      }}
                                      className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 transition-all cursor-pointer"
                                    >
                                      Standar ROW (5 Tahap tanpa Bush Clearing)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTempProjectStages(tempProjectStages.map(s => ({
                                          ...s,
                                          active: s.key === 'baSosialisasiAwal' || s.key === 'baPengumuman' || s.key === 'lampiranBapt'
                                        })));
                                      }}
                                      className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 transition-all cursor-pointer"
                                    >
                                      Tahap Awal (Sos. Pendahuluan, Pengumuman & BAPT)
                                    </button>
                                  </div>
                                </div>

                                {/* Stages Checklist */}
                                <div className="space-y-2.5">
                                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">
                                    Daftar Poin Tahapan ({tempProjectStages.filter(s => s.active !== false).length} Aktif dari {tempProjectStages.length}):
                                  </span>
                                  <div className="space-y-2">
                                    {tempProjectStages.map((stage) => {
                                      const isChecked = stage.active !== false;
                                      return (
                                        <div
                                          key={stage.key}
                                          onClick={() => {
                                            setTempProjectStages(prev => prev.map(s => s.key === stage.key ? { ...s, active: !isChecked } : s));
                                          }}
                                          className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                            isChecked 
                                              ? 'bg-amber-500/10 border-amber-500/40 shadow-sm' 
                                              : 'bg-slate-900/40 border-white/5 opacity-60 hover:opacity-80'
                                          }`}
                                        >
                                          <div className="flex items-center gap-3">
                                            <input
                                              type="checkbox"
                                              checked={isChecked}
                                              onChange={() => {}}
                                              className="w-4 h-4 rounded text-amber-500 focus:ring-amber-500 bg-slate-900 border-white/20 cursor-pointer"
                                            />
                                            <div>
                                              <div className="flex items-center gap-2">
                                                <span className="text-xs font-extrabold text-white">
                                                  {stage.label}
                                                </span>
                                                <span className="text-xs text-slate-400 font-medium hidden sm:inline">
                                                  ({stage.fullName})
                                                </span>
                                              </div>
                                              <div className="flex items-center gap-2 pt-1 text-[10px] text-slate-400">
                                                {stage.hasPdf && (
                                                  <span className="bg-amber-500/15 text-amber-300 px-1.5 py-0.5 rounded font-bold">
                                                    Ada Berkas BA (PDF)
                                                  </span>
                                                )}
                                                {stage.hasPhoto && (
                                                  <span className="bg-purple-500/15 text-purple-300 px-1.5 py-0.5 rounded font-bold">
                                                    Ada Foto Dokumentasi
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          </div>

                                          <span className={`text-[10px] font-mono font-bold px-2 py-1 rounded-full shrink-0 ${
                                            isChecked
                                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                              : 'bg-slate-800 text-slate-500 border border-slate-700'
                                          }`}>
                                            {isChecked ? 'AKTIF' : 'NONAKTIF'}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>

                              {/* Modal Footer */}
                              <div className="p-4 border-t border-white/10 bg-slate-900 flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTempProjectStages(JSON.parse(JSON.stringify(DEFAULT_RESUME_STAGES)));
                                  }}
                                  className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white text-xs font-bold transition-all cursor-pointer"
                                >
                                  Reset ke Standar
                                </button>

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingStagesProjectId(null)}
                                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                                  >
                                    Batal
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (editingStagesProjectId) {
                                        await handleUpdateProjectStages(editingStagesProjectId, tempProjectStages);
                                        setEditingStagesProjectId(null);
                                        setSyncFeedback({
                                          type: 'success',
                                          message: 'Pengaturan poin tahapan resume proyek berhasil disimpan dan disinkronkan ke Cloud!',
                                          timestamp: Date.now()
                                        });
                                      }
                                    }}
                                    className="px-5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs font-black shadow-lg shadow-amber-600/20 cursor-pointer flex items-center gap-2"
                                  >
                                    <Save className="w-3.5 h-3.5" />
                                    <span>Simpan ke Proyek & Cloud</span>
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Tab 2: PIN Keamanan Peran */}
                    {projectSubTab === 'pins' && (
                      <form onSubmit={handleSavePins} className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-4 animate-fadeIn" id="admin_manage_pins">
                        <div className="flex items-center gap-1.5 text-amber-300 text-sm font-bold uppercase tracking-wider border-b border-white/5 pb-2.5">
                          <Settings className="w-5 h-5 text-amber-400" />
                          Pengaturan Keamanan: Kelola PIN Akses Peran
                        </div>
                        <p className="text-xs text-slate-400 leading-normal">
                          Kustomisasi PIN sandi untuk masing-masing level peran pekerjaan lapangan agar keamanan berkas dan spreadsheet terjamin.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Admin</label>
                            <input
                              type="text"
                              required
                              value={newAdminPin}
                              onChange={(e) => setNewAdminPin(e.target.value)}
                              className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Lapangan (Field)</label>
                            <input
                              type="text"
                              required
                              value={newFieldPin}
                              onChange={(e) => setNewFieldPin(e.target.value)}
                              className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide block">Sandi Verifikator (QC)</label>
                            <input
                              type="text"
                              required
                              value={newQcPin}
                              onChange={(e) => setNewQcPin(e.target.value)}
                              className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono font-bold"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end gap-2 pt-2 border-t border-white/5">
                          <button
                            type="submit"
                            className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl cursor-pointer shadow-md"
                          >
                            Perbarui PIN
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Tab 3: Ekspor & Impor Database */}
                    {projectSubTab === 'migration' && (
                      <div className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-4 animate-fadeIn" id="admin_backup_sync">
                        <div className="flex items-center gap-1.5 text-amber-300 text-sm font-bold uppercase tracking-wider border-b border-white/5 pb-2.5">
                          <RefreshCw className="w-5 h-5 text-amber-400" />
                          Alat Migrasi & Sinkronisasi Database (Google Drive & Sheets)
                        </div>
                        
                        <p className="text-xs text-slate-400 leading-relaxed">
                          Gunakan alat ini untuk memindahkan konfigurasi ID Spreadsheet/Folder Google Drive Anda dari halaman Pratinjau (AI Studio) ke Web Mandiri Anda (atau sebaliknya). Ini memastikan data Anda yang berisi ribuan baris langsung tersambung sempurna tanpa harus setup ulang.
                        </p>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
                          {/* Export section */}
                          <div className="bg-slate-900/60 p-4 rounded-xl border border-white/5 space-y-3">
                            <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">1. Ekspor Konfigurasi</span>
                            <p className="text-[11px] text-slate-400">
                              Klik tombol di bawah untuk menyalin seluruh konfigurasi ID jalur proyek saat ini ke clipboard Anda.
                            </p>
                            <button
                              type="button"
                              onClick={handleExportConfig}
                              className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-lg shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              Salin Semua ID Konfigurasi
                            </button>
                          </div>

                          {/* Import section */}
                          <form onSubmit={handleImportConfig} className="bg-slate-900/60 p-4 rounded-xl border border-white/5 space-y-3">
                            <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">2. Impor Konfigurasi</span>
                            <p className="text-[11px] text-slate-400">
                              Tempelkan kode hasil ekspor ke dalam kolom di bawah untuk memuat seluruh ID jalur proyek instan.
                            </p>
                            <div className="space-y-2">
                              <textarea
                                value={backupJsonString}
                                onChange={(e) => setBackupJsonString(e.target.value)}
                                placeholder='Tempel kode JSON di sini (diawali dengan "[" dan diakhiri "]")'
                                className="w-full h-16 p-2 bg-slate-950 border border-white/10 rounded-lg text-[10px] text-amber-300 font-mono focus:outline-none focus:ring-1 focus:ring-amber-500 font-sans"
                              />
                              
                              {importStatus === 'success' && (
                                <p className="text-[10px] text-emerald-400 font-bold bg-emerald-500/10 px-2 py-1 rounded border border-emerald-500/20">{importMessage}</p>
                              )}
                              {importStatus === 'error' && (
                                <p className="text-[10px] text-rose-400 font-bold bg-rose-500/10 px-2 py-1 rounded border border-rose-500/20">{importMessage}</p>
                              )}

                              <div className="flex justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBackupJsonString('');
                                    setImportStatus('idle');
                                  }}
                                  className="px-3 py-1.5 bg-slate-950 hover:bg-slate-900 text-slate-400 text-xs font-bold rounded-lg border border-white/10 cursor-pointer"
                                >
                                  Clear
                                </button>
                                <button
                                  type="submit"
                                  className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-lg cursor-pointer"
                                >
                                  Impor & Sinkronkan
                                </button>
                              </div>
                            </div>
                          </form>
                        </div>
                      </div>
                    )}

                    {/* Tab 4: Manajemen Berkas GeoJSON & Foto Udara (COG) */}
                    {projectSubTab === 'geojson' && (
                      <div className="space-y-6 animate-fadeIn" id="admin_manage_geojson">
                        {/* Foto Udara / Drone (COG Google Drive — Option A: OAuth + Guest API Key) */}
                        <Suspense fallback={<div className="p-6 text-xs text-slate-400">Memuat manajemen Foto Udara COG...</div>}>
                          <AerialCogManagerPanel
                            projects={projects}
                            activeProjectId={activeProjectId}
                            accessToken={token || undefined}
                            userEmail={user?.email || undefined}
                          />
                        </Suspense>

                        {/* A. Info & Description */}
                        <div className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-5">
                          <div className="flex items-center gap-1.5 text-amber-300 text-sm font-bold uppercase tracking-wider border-b border-white/5 pb-2.5">
                            <Layers className="w-5 h-5 text-amber-400" />
                            Manajemen File Spasial GeoJSON
                          </div>
                          <p className="text-xs text-slate-400 leading-normal">
                            Tarik layer SHP langsung secara live dari <strong>PostgreSQL / PostGIS (Supabase)</strong> tanpa convert GeoJSON manual, atau sinkronkan berkas <code>.geojson</code> dari Google Drive / unggah manual. Semua peta (Spasial, Input Data, Peta Bidang Tanah, Sketsa PDF) otomatis membaca layer aktif jalur.
                          </p>

                          {/* Fitur Live PostGIS: Tarik Langsung SHP dari Supabase (0 Convert GeoJSON) */}
                          <div className="p-4 bg-gradient-to-br from-emerald-950/50 via-slate-900/90 to-sky-950/40 rounded-2xl border border-emerald-500/35 space-y-3.5 shadow-inner">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-300 flex items-center justify-center border border-emerald-500/35 shrink-0">
                                  <Database className="w-4 h-4" />
                                </div>
                                <div>
                                  <h4 className="text-xs font-black text-emerald-300 uppercase tracking-wide flex items-center gap-2 flex-wrap">
                                    Live PostGIS / SHP dari Supabase (Tanpa Convert GeoJSON)
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 text-[9px] font-mono">
                                      Single Source of Truth
                                    </span>
                                  </h4>
                                  <p className="text-[10px] text-slate-400">
                                    Edit SHP di QGIS langsung ke Postgres Supabase — website otomatis menarik geometri WGS84 live saat dibuka/refresh (0 MB kuota Firestore).
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={async () => {
                                  setSupabaseGeoFeedback({ type: 'info', message: 'Mendeteksi daftar tabel PostGIS di Supabase...' });
                                  try {
                                    const list = await listSupabasePostgisLayers(supaFormUrl, supaFormKey);
                                    setSupabaseTablesList(list);
                                    setSupabaseGeoFeedback({
                                      type: 'success',
                                      message: list.length > 0
                                        ? `Ditemukan ${list.length} tabel PostGIS di Supabase: ${list.map(t => `${t.table_name} (SRID ${t.srid})`).join(', ')}`
                                        : 'Belum ada tabel PostGIS yang terdeteksi di schema public.'
                                    });
                                  } catch (err: any) {
                                    setSupabaseGeoFeedback({ type: 'error', message: err?.message || 'Gagal mendeteksi tabel PostGIS.' });
                                  }
                                }}
                                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 border border-sky-500/30 text-[11px] font-bold rounded-xl cursor-pointer flex items-center gap-1.5 shrink-0"
                              >
                                <Search className="w-3.5 h-3.5" />
                                Deteksi Tabel PostGIS
                              </button>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                              <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Supabase URL</label>
                                <input
                                  type="text"
                                  value={supaFormUrl}
                                  onChange={(e) => setSupaFormUrl(e.target.value)}
                                  placeholder="https://xxxxx.supabase.co"
                                  className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-emerald-200 font-mono focus:outline-none focus:border-emerald-500"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Publishable / Anon Key</label>
                                <input
                                  type="text"
                                  value={supaFormKey}
                                  onChange={(e) => setSupaFormKey(e.target.value)}
                                  placeholder="sb_publishable_..."
                                  className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-sky-200 font-mono focus:outline-none focus:border-emerald-500"
                                />
                              </div>
                            </div>

                            <datalist id="supabase_postgis_tables_datalist">
                              {supabaseTablesList.map((t) => (
                                <option key={t.table_name} value={t.table_name}>
                                  {t.table_name} ({t.geometry_type}, SRID {t.srid})
                                </option>
                              ))}
                            </datalist>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                              <div>
                                <label className="text-[10px] font-bold text-emerald-300 uppercase block mb-1">1. Tabel Bidang Tanah (Polygon)</label>
                                <input
                                  type="text"
                                  list="supabase_postgis_tables_datalist"
                                  value={supaFormBidangTable}
                                  onChange={(e) => setSupaFormBidangTable(e.target.value)}
                                  placeholder="Contoh: DATA ROW BANGKINANG PETAPAHAN"
                                  className="w-full px-3 py-2 bg-slate-950 border border-emerald-500/30 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-emerald-400"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] font-bold text-amber-300 uppercase block mb-1">2. Tabel Jalur / ROW (Opsional)</label>
                                <input
                                  type="text"
                                  list="supabase_postgis_tables_datalist"
                                  value={supaFormJalurTable}
                                  onChange={(e) => setSupaFormJalurTable(e.target.value)}
                                  placeholder="Kosongkan jika pakai Drive"
                                  className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-amber-400"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] font-bold text-sky-300 uppercase block mb-1">3. Tabel Tapak Tower (Opsional)</label>
                                <input
                                  type="text"
                                  list="supabase_postgis_tables_datalist"
                                  value={supaFormTowerTable}
                                  onChange={(e) => setSupaFormTowerTable(e.target.value)}
                                  placeholder="Kosongkan jika pakai Drive"
                                  className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-sky-400"
                                />
                              </div>
                            </div>

                            {supabaseGeoFeedback && (
                              <div className={`p-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                                supabaseGeoFeedback.type === 'success'
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                                  : supabaseGeoFeedback.type === 'error'
                                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-200'
                                  : 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                              }`}>
                                <Info className="w-4 h-4 shrink-0 mt-0.5" />
                                <span>{supabaseGeoFeedback.message}</span>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <span className="text-[10px] text-slate-400">
                                Jalur target: <strong className="text-emerald-300">{projects.find(p => p.id === (driveGeoJsonTargetProjectId || activeProjectId))?.name || '-'}</strong>
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={isSyncingSupabaseGeo}
                                  onClick={async () => {
                                    const targetId = driveGeoJsonTargetProjectId || activeProjectId;
                                    const targetProj = projects.find(p => p.id === targetId) || projects[0];
                                    if (!targetProj) return;
                                    await saveSupabaseGeoConfigToCloud(targetProj.id, null);
                                    setSupaFormBidangTable('');
                                    setSupaFormJalurTable('');
                                    setSupaFormTowerTable('');
                                    setSupabaseGeoLayers(prev => prev.filter(l => l.projectId !== targetProj.id));
                                    setSupabaseGeoFeedback({
                                      type: 'info',
                                      message: `Koneksi Supabase untuk "${targetProj.name}" dinonaktifkan (kembali memakai GeoJSON Drive/Upload).`
                                    });
                                  }}
                                  className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl border border-white/10 cursor-pointer disabled:opacity-50"
                                >
                                  Nonaktifkan
                                </button>
                                <button
                                  type="button"
                                  disabled={isSyncingSupabaseGeo}
                                  onClick={async () => {
                                    const targetId = driveGeoJsonTargetProjectId || activeProjectId;
                                    const targetProj = projects.find(p => p.id === targetId) || projects[0];
                                    if (!targetProj) return;
                                    if (!supaFormBidangTable.trim() && !supaFormJalurTable.trim() && !supaFormTowerTable.trim()) {
                                      setSupabaseGeoFeedback({
                                        type: 'error',
                                        message: 'Isi minimal satu nama tabel PostGIS (misal: DATA ROW BANGKINANG PETAPAHAN).'
                                      });
                                      return;
                                    }
                                    const cfgToSave: SupabaseProjectGeoConfig = {
                                      supabaseUrl: supaFormUrl.trim() || DEFAULT_SUPABASE_URL,
                                      publishableKey: supaFormKey.trim() || DEFAULT_SUPABASE_PUBLISHABLE_KEY,
                                      bidangTable: supaFormBidangTable.trim() || null,
                                      jalurTable: supaFormJalurTable.trim() || null,
                                      towerTable: supaFormTowerTable.trim() || null,
                                      enabled: true,
                                      updatedAt: Date.now(),
                                      updatedBy: operatorName || user?.email || 'Admin'
                                    };
                                    await saveSupabaseGeoConfigToCloud(targetProj.id, cfgToSave);
                                    await syncSupabaseLayersForProject(targetProj, {
                                      force: true,
                                      silent: false,
                                      overrideConfig: cfgToSave
                                    });
                                  }}
                                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black rounded-xl cursor-pointer flex items-center gap-2 shadow-lg transition-all disabled:opacity-50"
                                >
                                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncingSupabaseGeo ? 'animate-spin' : ''}`} />
                                  {isSyncingSupabaseGeo ? 'Menarik Live PostGIS...' : 'Simpan & Tarik Live Sekarang'}
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Fitur Utama: Tarik Otomatis dari Google Drive Folder */}
                          <div className="p-4 bg-amber-500/10 rounded-2xl border border-amber-500/30 space-y-3.5">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shrink-0">
                                  <Layers className="w-4 h-4" />
                                </div>
                                <div>
                                  <h4 className="text-xs font-black text-amber-300 uppercase tracking-wide">
                                    Auto-Sync 3 Berkas GeoJSON dari Google Drive Folder → Firestore
                                  </h4>
                                  <p className="text-[10px] text-slate-400">
                                    Tautan folder akan disimpan per jalur &amp; otomatis disinkronkan ke Firestore saat ada pembaruan di Drive. Semua level (Admin, Operator, QC, Tamu) otomatis membaca peta terbaru dari Firestore.
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <span className="text-[10px] font-bold text-slate-400">Untuk Jalur:</span>
                                <select
                                  value={driveGeoJsonTargetProjectId || activeProjectId || projects[0]?.id || ''}
                                  onChange={(e) => {
                                    const nextId = e.target.value;
                                    setDriveGeoJsonTargetProjectId(nextId);
                                    const selectedProj = projects.find(p => p.id === nextId);
                                    setDriveGeoJsonFolderInput(selectedProj?.geojsonFolderId || '');
                                  }}
                                  className="px-2 py-1 bg-slate-900 border border-white/10 text-amber-300 rounded-lg text-xs font-bold focus:outline-none focus:border-amber-500 max-w-[200px] truncate"
                                >
                                  {projects.map(p => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                value={
                                  driveGeoJsonFolderInput ||
                                  (projects.find(p => p.id === (driveGeoJsonTargetProjectId || activeProjectId))?.geojsonFolderId || '')
                                }
                                onChange={(e) => setDriveGeoJsonFolderInput(e.target.value)}
                                placeholder="Masukkan ID Folder atau Tautan Google Drive (Contoh: https://drive.google.com/drive/folders/...)"
                                className="flex-1 px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-amber-200 font-mono focus:outline-none focus:border-amber-500 placeholder:text-slate-600"
                              />
                              <button
                                type="button"
                                disabled={Boolean(isSyncingDriveGeoJSON)}
                                onClick={async () => {
                                  const targetId = driveGeoJsonTargetProjectId || activeProjectId;
                                  const targetProj = projects.find(p => p.id === targetId) || projects[0];
                                  if (!targetProj) {
                                    alert('Pilih atau buat jalur proyek terlebih dahulu!');
                                    return;
                                  }
                                  const folderIdToUse = driveGeoJsonFolderInput || targetProj.geojsonFolderId || '';
                                  if (!folderIdToUse.trim()) {
                                    alert('Silakan masukkan ID Folder atau Link Google Drive yang berisi 3 berkas .geojson!');
                                    return;
                                  }
                                  await handleSyncDriveGeoJSON(targetProj, folderIdToUse, {
                                    silent: false,
                                    force: true,
                                    persistFolderId: true
                                  });
                                }}
                                className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black rounded-xl cursor-pointer flex items-center justify-center gap-2 shadow-lg transition-all shrink-0 disabled:opacity-50"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingDriveGeoJSON ? 'animate-spin' : ''}`} />
                                {isSyncingDriveGeoJSON ? 'Menyinkronkan GeoJSON...' : 'Simpan & Tarik GeoJSON'}
                              </button>
                            </div>

                            {/* Kotak Panduan Contoh Nama Berkas */}
                            <div className="p-3 bg-slate-950/80 rounded-xl border border-white/10 space-y-2">
                              <div className="flex items-center gap-1.5 text-amber-300 font-bold text-[11px]">
                                <Info className="w-3.5 h-3.5 text-amber-400" />
                                <span>Contoh Standar Penamaan 3 Berkas GeoJSON di Google Drive:</span>
                              </div>
                              <p className="text-[10px] text-slate-400 leading-relaxed">
                                Letakkan 3 berkas <code>.geojson</code> di dalam folder Google Drive tersebut. Sistem mendeteksi otomatis berdasarkan kata kunci nama file atau tipe geometri:
                              </p>
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[10px]">
                                {/* 1. Bidang Tanah */}
                                <div className="p-2 bg-slate-900 rounded-lg border border-emerald-500/30 space-y-1">
                                  <div className="flex items-center gap-1 font-bold text-emerald-300">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                    <span>1. Bidang Tanah (Polygon)</span>
                                  </div>
                                  <div className="font-mono text-[9px] text-emerald-200 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-500/20 break-all select-all">
                                    KOMPENSASI_ROW_BIDANG_WARGA.geojson
                                  </div>
                                  <p className="text-[9px] text-slate-400">
                                    Kata kunci: <span className="text-slate-200 font-semibold">bidang, warga, persil, tanah, lahan</span>
                                  </p>
                                </div>

                                {/* 2. Jalur ROW */}
                                <div className="p-2 bg-slate-900 rounded-lg border border-amber-500/30 space-y-1">
                                  <div className="flex items-center gap-1 font-bold text-amber-300">
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                                    <span>2. Jalur / Koridor (LineString)</span>
                                  </div>
                                  <div className="font-mono text-[9px] text-amber-200 bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-500/20 break-all select-all">
                                    KOMPENSASI_ROW_JALUR_TRANSMISI.geojson
                                  </div>
                                  <p className="text-[9px] text-slate-400">
                                    Kata kunci: <span className="text-slate-200 font-semibold">jalur, row, koridor, span, line</span>
                                  </p>
                                </div>

                                {/* 3. Tapak Tower */}
                                <div className="p-2 bg-slate-900 rounded-lg border border-sky-500/30 space-y-1">
                                  <div className="flex items-center gap-1 font-bold text-sky-300">
                                    <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
                                    <span>3. Tapak Tower (Point)</span>
                                  </div>
                                  <div className="font-mono text-[9px] text-sky-200 bg-sky-950/60 px-1.5 py-0.5 rounded border border-sky-500/20 break-all select-all">
                                    KOMPENSASI_ROW_TITIK_TOWER.geojson
                                  </div>
                                  <p className="text-[9px] text-slate-400">
                                    Kata kunci: <span className="text-slate-200 font-semibold">tower, tapak, tiang, titik, point</span>
                                  </p>
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="pt-2">
                            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-2">
                              Atau Unggah Manual dari Perangkat (Opsional):
                            </span>
                          </div>

                          {/* Upload Cards Grid */}
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                            {/* Card upload Bidang */}
                            <div className="p-4 bg-emerald-950/20 rounded-xl border border-emerald-500/30 flex flex-col justify-between space-y-3">
                              <div>
                                <h4 className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                                  <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                                  1. GeoJSON Bidang Tanah
                                </h4>
                                <p className="text-[11px] text-slate-400 mt-1">Poligon bidang per-desa/per-jalur untuk memetakan kepemilikan lahan.</p>
                              </div>
                              <label className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 border border-emerald-400/30 text-white rounded-lg text-xs font-bold text-center cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md hover:scale-[1.02]">
                                <UploadCloud className="w-4 h-4 text-white" />
                                Unggah Bidang Tanah
                                <input type="file" accept=".geojson,application/json" onChange={(e) => handleGeoJSONUpload(e, 'bidang')} className="hidden" />
                              </label>
                            </div>

                            {/* Card upload Jalur */}
                            <div className="p-4 bg-amber-950/20 rounded-xl border border-amber-500/30 flex flex-col justify-between space-y-3">
                              <div>
                                <h4 className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                                  <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                                  2. GeoJSON Jalur Corridor
                                </h4>
                                <p className="text-[11px] text-slate-400 mt-1">Garis koridor/buffer bebas hambatan ROW transmisi 150 kV.</p>
                              </div>
                              <label className="px-3 py-2 bg-amber-600 hover:bg-amber-500 border border-amber-400/30 text-white rounded-lg text-xs font-bold text-center cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md hover:scale-[1.02]">
                                <UploadCloud className="w-4 h-4 text-white" />
                                Unggah Jalur Corridor
                                <input type="file" accept=".geojson,application/json" onChange={(e) => handleGeoJSONUpload(e, 'jalur')} className="hidden" />
                              </label>
                            </div>

                            {/* Card upload Tower */}
                            <div className="p-4 bg-orange-950/20 rounded-xl border border-orange-500/30 flex flex-col justify-between space-y-3">
                              <div>
                                <h4 className="text-xs font-bold text-orange-300 flex items-center gap-1.5">
                                  <span className="w-2 h-2 rounded-full bg-orange-400"></span>
                                  3. GeoJSON Tapak Tower
                                </h4>
                                <p className="text-[11px] text-slate-400 mt-1">Titik posisi koordinat tower penyangga lengkap dengan nomor tower.</p>
                              </div>
                              <label className="px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg text-xs font-black text-center cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md hover:scale-[1.02]">
                                <UploadCloud className="w-4 h-4 text-slate-950" />
                                Unggah Tapak Tower
                                <input type="file" accept=".geojson,application/json" onChange={(e) => handleGeoJSONUpload(e, 'tower')} className="hidden" />
                              </label>
                            </div>
                          </div>
                        </div>

                        {/* B. List of currently loaded GeoJSONs */}
                        <div className="glass-card p-6 rounded-2xl border border-white/10 shadow-xl space-y-4">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-white/10">
                            <div>
                              <span className="text-xs font-bold text-slate-200 uppercase tracking-wider block">
                                Daftar Berkas GeoJSON Cloud Terpasang ({loadedGeoJSONs.length})
                              </span>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                Berkas tersimpan permanen di Cloud Database Firestore dan disinkronkan ke seluruh operator.
                              </p>
                            </div>

                            {/* Jalur / Project Filter for GeoJSON list */}
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-bold text-slate-400 shrink-0">Filter Jalur:</span>
                              <select
                                value={geoJsonFilterProject}
                                onChange={(e) => setGeoJsonFilterProject(e.target.value)}
                                className="px-2.5 py-1.5 bg-slate-900 border border-white/10 text-amber-300 rounded-xl text-xs font-bold focus:outline-none focus:border-amber-500"
                              >
                                <option value="ALL">Semua Jalur ({loadedGeoJSONs.length})</option>
                                <option value="global">Global / Semua Jalur</option>
                                {projects.map(p => (
                                  <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {(supabaseGeoLayers.length > 0 || loadedGeoJSONs.length > 0) ? (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                              {supabaseGeoLayers
                                .filter(g => geoJsonFilterProject === 'ALL' || (g.projectId || 'global') === geoJsonFilterProject)
                                .map((g) => {
                                  const associatedProj = projects.find(p => p.id === g.projectId)?.name || `ID Jalur: ${g.projectId}`;
                                  return (
                                    <div key={g.id} className="flex items-center justify-between p-4 bg-emerald-950/35 rounded-xl border border-emerald-500/35 text-xs">
                                      <div className="flex items-center gap-3 overflow-hidden mr-2">
                                        <span className="w-3 h-3 rounded-full shrink-0 bg-emerald-400 animate-pulse" />
                                        <div className="overflow-hidden space-y-0.5">
                                          <div className="flex items-center gap-1.5 overflow-hidden">
                                            <span className="text-emerald-200 font-bold block truncate" title={g.name}>{g.name}</span>
                                            <span className="px-1.5 py-0.5 bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 rounded text-[9px] font-black shrink-0">
                                              Supabase PostGIS Live
                                            </span>
                                          </div>
                                          <div className="flex flex-wrap items-center gap-1.5 text-[9px]">
                                            <span className="text-slate-300 font-mono uppercase tracking-wider">
                                              Tipe: {g.type} • {g.data?.features ? `${g.data.features.length} Fitur` : '0 Fitur'}
                                            </span>
                                            <span className="px-1.5 py-0.2 bg-amber-500/15 text-amber-300 border border-amber-500/20 rounded font-semibold truncate max-w-[180px]" title={associatedProj}>
                                              📍 {associatedProj}
                                            </span>
                                          </div>
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        disabled={isSyncingSupabaseGeo}
                                        onClick={() => {
                                          const targetProj = projects.find(p => p.id === g.projectId);
                                          if (targetProj) void syncSupabaseLayersForProject(targetProj, { force: true, silent: false });
                                        }}
                                        className="px-3 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 border border-emerald-400/40 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                                        title="Tarik ulang versi terbaru langsung dari tabel Postgres Supabase"
                                      >
                                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncingSupabaseGeo ? 'animate-spin' : ''}`} />
                                        Refresh Live
                                      </button>
                                    </div>
                                  );
                                })}
                              {loadedGeoJSONs
                                .filter(g => geoJsonFilterProject === 'ALL' || (g.projectId || 'global') === geoJsonFilterProject || g.projectId === 'global')
                                .map((g) => {
                                  const associatedProj = g.projectId === 'global' || !g.projectId
                                    ? 'Semua Jalur (Global)'
                                    : projects.find(p => p.id === g.projectId)?.name || `ID Jalur: ${g.projectId}`;

                                  return (
                                    <div key={g.id} className="flex items-center justify-between p-4 bg-slate-900/50 rounded-xl border border-white/5 text-xs">
                                      <div className="flex items-center gap-3 overflow-hidden mr-2">
                                        <span className={`w-3 h-3 rounded-full shrink-0 ${
                                          g.type === 'bidang' ? 'bg-emerald-400' : g.type === 'jalur' ? 'bg-amber-400' : 'bg-orange-400'
                                        }`} />
                                        <div className="overflow-hidden space-y-0.5">
                                          <div className="flex items-center gap-1.5 overflow-hidden">
                                            <span className="text-slate-200 font-bold block truncate" title={g.name}>{g.name}</span>
                                            {g.isDefault && (
                                              <span className="px-1.5 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[9px] font-bold shrink-0">
                                                ⚡ Deployed / Bawaan
                                              </span>
                                            )}
                                          </div>
                                          <div className="flex flex-wrap items-center gap-1.5 text-[9px]">
                                            <span className="text-slate-400 font-mono uppercase tracking-wider">
                                              Tipe: {g.type} {g.fieldMapping ? '• Mapped' : '• Auto-Detect'} {g.data?.features ? `• ${g.data.features.length} Fitur` : ''}
                                            </span>
                                            <span className="px-1.5 py-0.2 bg-amber-500/15 text-amber-300 border border-amber-500/20 rounded font-semibold truncate max-w-[180px]" title={associatedProj}>
                                              📍 {associatedProj}
                                            </span>
                                          </div>
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0">
                                        <button
                                          onClick={() => {
                                            setTempMapping(g.fieldMapping || {
                                              desa: '',
                                              span: '',
                                              nobid: '',
                                              nama: '',
                                              tower: '',
                                              jalurName: '',
                                              rotasi: ''
                                            });
                                            setTempLayerProjectId(g.projectId || activeProjectId || 'global');
                                            setTempLayerType(g.type || 'tower');
                                            setConfiguringLayer(g);
                                          }}
                                          className="p-2 text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 rounded-lg transition-colors border border-amber-500/15"
                                          title="Atur Pemetaan Kolom Atribut & Jalur Proyek"
                                        >
                                          <Settings className="w-4 h-4" />
                                        </button>
                                        <button
                                          onClick={() => handleToggleVisibility(g.id, g.visible)}
                                          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                                            g.visible ? 'bg-amber-500/20 text-amber-300 border border-amber-500/20' : 'bg-slate-800 text-slate-500'
                                          }`}
                                        >
                                          {g.visible ? 'Sembunyikan' : 'Tampilkan'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleRemoveGeoJSON(g.id);
                                          }}
                                          className="p-2 text-rose-400/80 hover:text-rose-400 hover:bg-rose-500/20 active:scale-90 rounded-lg transition-all border border-rose-500/20 cursor-pointer shadow-sm"
                                          title="Hapus Lapisan"
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          ) : (
                            <div className="text-center py-8 text-slate-500 text-xs bg-slate-900/40 rounded-xl border border-white/5 leading-relaxed">
                              Belum ada berkas GeoJSON eksternal yang diunggah ke cloud. Gunakan tombol di atas untuk mengunggah file.
                            </div>
                          )}
                        </div>

                        {/* C. Dynamic Column Mapping Configuration Modal */}
                        {configuringLayer && (
                          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                            <div className="bg-slate-900 border border-white/10 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-scaleUp">
                              
                              {/* Modal Header */}
                              <div className="p-5 border-b border-white/10 flex items-center justify-between bg-slate-950/40">
                                <div className="flex items-center gap-2">
                                  <Layers className="w-5 h-5 text-amber-400" />
                                  <div>
                                    <h3 className="font-bold text-white text-sm">Pengaturan & Pemetaan GeoJSON</h3>
                                    <p className="text-[11px] text-slate-400 truncate max-w-[280px]">{configuringLayer.name}</p>
                                  </div>
                                </div>
                                <button 
                                  onClick={() => setConfiguringLayer(null)}
                                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-all cursor-pointer"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>

                              {/* Modal Content */}
                              <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto scrollbar-thin">
                                {/* Tipe / Kategori Layer Selection */}
                                <div className="bg-amber-950/20 p-3.5 rounded-xl border border-amber-500/20 space-y-1.5">
                                  <label className="text-[11px] font-bold text-amber-200 flex justify-between">
                                    <span>Tipe / Kategori Lapisan GeoJSON:</span>
                                    <span className="text-amber-400 font-bold text-[10px]">Ubah jika salah tipe</span>
                                  </label>
                                  <select
                                    value={tempLayerType}
                                    onChange={(e) => setTempLayerType(e.target.value as 'bidang' | 'jalur' | 'tower')}
                                    className="w-full px-3 py-2 bg-slate-950 border border-amber-500/30 text-amber-100 rounded-xl text-xs font-bold focus:outline-none focus:border-amber-400"
                                  >
                                    <option value="tower">🗼 Tapak Tower (Koordinat / Point / Tapak Tower)</option>
                                    <option value="bidang">🏞️ Bidang Tanah (Polygon Batas Lahan / Kepemilikan)</option>
                                    <option value="jalur">🛣️ Jalur Corridor (Line / Koridor Transmisi ROW)</option>
                                  </select>
                                  <p className="text-[10px] text-slate-400">
                                    Pilih jenis lapisan agar kolom atribut dan fungsi visualisasi peta disesuaikan dengan benar.
                                  </p>
                                </div>

                                {/* Project / Jalur Association */}
                                <div className="bg-slate-950/60 p-3.5 rounded-xl border border-white/10 space-y-1.5">
                                  <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                    <span>Asosiasikan Berkas ke Jalur / Proyek:</span>
                                    <span className="text-amber-400 font-normal text-[10px]">Filter per Jalur</span>
                                  </label>
                                  <select
                                    value={tempLayerProjectId}
                                    onChange={(e) => setTempLayerProjectId(e.target.value)}
                                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs font-bold focus:outline-none focus:border-amber-400"
                                  >
                                    <option value="global">🌐 Semua Jalur (Global - Selalu Tampak)</option>
                                    {projects.map(p => (
                                      <option key={p.id} value={p.id}>📍 {p.name}</option>
                                    ))}
                                  </select>
                                  <p className="text-[10px] text-slate-400">
                                    Menghubungkan berkas GeoJSON ini dengan Jalur Transmisi tertentu agar dapat difilter secara otomatis.
                                  </p>
                                </div>

                                <p className="text-xs text-slate-300 leading-relaxed pt-1">
                                  Pilih nama field (kolom) dari file GeoJSON Anda yang menyimpan data berikut untuk dicocokkan dengan database aplikasi secara real-time.
                                </p>

                                {/* List of fields in GeoJSON to show for reference */}
                                <div className="bg-slate-950 p-3 rounded-xl border border-white/5">
                                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">Kolom Tersedia di File:</p>
                                  <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto scrollbar-thin">
                                    {getGeoJSONKeys(configuringLayer.data).map(key => (
                                      <span key={key} className="text-[9px] font-mono px-1.5 py-0.5 bg-white/5 text-amber-300 rounded border border-white/5">
                                        {key}
                                      </span>
                                    ))}
                                    {getGeoJSONKeys(configuringLayer.data).length === 0 && (
                                      <span className="text-[10px] text-slate-500 font-mono">Tidak ada kolom ditemukan</span>
                                    )}
                                  </div>
                                </div>

                                <div className="space-y-3.5">
                                  {tempLayerType === 'bidang' && (
                                    <>
                                      {/* Desa */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nama Desa / Kelurahan:</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.desa || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, desa: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Span */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Span / Section (T.xx-T.xx):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.span || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, span: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Nobid */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nomor Bidang Tanah (NOBID):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.nobid || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, nobid: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Nama Pemilik */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nama Pemilik (Nama Final):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.nama || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, nama: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Rotasi */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Field Sudut Rotasi Peta (ROTASI):</span>
                                          <span className="text-emerald-400 font-normal text-[10px]">Rotasi tegak lurus</span>
                                        </label>
                                        <select
                                          value={tempMapping.rotasi || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, rotasi: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Default (Tanpa Rotasi / 0°) --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>
                                    </>
                                  )}

                                  {tempLayerType === 'tower' && (
                                    <>
                                      {/* Nomor / Label Tower */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nomor / Label Tower (towernumb):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">T.01, T.02, No_Tower</span>
                                        </label>
                                        <select
                                          value={tempMapping.tower || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, tower: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Span / Section Terkait */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Span / Section Terkait (SPAN):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Optional (T.xx - T.xx)</span>
                                        </label>
                                        <select
                                          value={tempMapping.span || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, span: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Desa */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nama Desa / Kelurahan:</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Optional</span>
                                        </label>
                                        <select
                                          value={tempMapping.desa || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, desa: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      {/* Rotasi */}
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Field Sudut Rotasi (ROTASI):</span>
                                          <span className="text-emerald-400 font-normal text-[10px]">Optional</span>
                                        </label>
                                        <select
                                          value={tempMapping.rotasi || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, rotasi: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Tanpa Rotasi / Auto --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>
                                    </>
                                  )}

                                  {tempLayerType === 'jalur' && (
                                    <>
                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Nama Jalur / Koridor:</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.jalurName || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, jalurName: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>

                                      <div className="space-y-1">
                                        <label className="text-[11px] font-bold text-slate-300 flex justify-between">
                                          <span>Span / Section (SPAN):</span>
                                          <span className="text-amber-400 font-normal text-[10px]">Auto-detect fallback</span>
                                        </label>
                                        <select
                                          value={tempMapping.span || ''}
                                          onChange={(e) => setTempMapping({ ...tempMapping, span: e.target.value })}
                                          className="w-full px-3 py-2 bg-slate-950 border border-white/10 text-slate-200 rounded-xl text-xs focus:outline-none focus:border-amber-500"
                                        >
                                          <option value="">-- Gunakan Auto-Detect --</option>
                                          {getGeoJSONKeys(configuringLayer.data).map(key => (
                                            <option key={key} value={key}>{key}</option>
                                          ))}
                                        </select>
                                      </div>
                                    </>
                                  )}
                                </div>
                              </div>

                              {/* Modal Footer */}
                              <div className="p-4 border-t border-white/10 bg-slate-950/40 flex items-center justify-end gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => setConfiguringLayer(null)}
                                  className="px-4 py-2 bg-slate-800 hover:bg-slate-750 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer transition-all"
                                >
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (!configuringLayer) return;
                                    const updatedMapping = { ...tempMapping };
                                    const updatedType = tempLayerType;
                                    
                                    // 1. Update React state immediately for instant response
                                    setLoadedGeoJSONs(prev => prev.map(g => g.id === configuringLayer.id ? { ...g, type: updatedType, fieldMapping: updatedMapping, projectId: tempLayerProjectId } : g));

                                    // 2. Update localStorage fallback
                                    try {
                                      const localGeoJSONs = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
                                      const updatedLocal = localGeoJSONs.map((l: any) => l.id === configuringLayer.id ? { ...l, type: updatedType, fieldMapping: updatedMapping, projectId: tempLayerProjectId } : l);
                                      localStorage.setItem('local_geojson_layers', JSON.stringify(updatedLocal));
                                    } catch (e) {}

                                    // 3. Close modal immediately
                                    setConfiguringLayer(null);

                                    // 4. Async sync to Firestore
                                    try {
                                      await setDoc(doc(db, 'geojson_layers', configuringLayer.id), {
                                        type: updatedType,
                                        fieldMapping: updatedMapping,
                                        projectId: tempLayerProjectId
                                      }, { merge: true });
                                    } catch (err) {
                                      console.warn('Gagal menyimpan pemetaan kolom GeoJSON ke Firestore:', err);
                                    }
                                  }}
                                  className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black shadow-md cursor-pointer transition-all hover:scale-105 active:scale-95"
                                >
                                  Simpan Pengaturan
                                </button>
                              </div>

                            </div>
                          </div>
                        )}

                      </div>
                    )}

                    {/* Tab: Registrasi & Kelola Operator */}
                    {projectSubTab === 'operators' && (
                      <div className="space-y-6 animate-fadeIn" id="admin_manage_operators">
                        <div className="glass-card p-6 rounded-2xl border border-amber-500/30 shadow-xl space-y-4">
                          <div className="flex items-center gap-1.5 text-amber-300 text-sm font-bold uppercase tracking-wider border-b border-white/5 pb-2.5">
                            <Users className="w-5 h-5 text-amber-400" />
                            Registrasi & Kelola Akun Operator
                          </div>
                          <p className="text-xs text-slate-400 leading-normal">
                            Tambahkan akun khusus untuk staf lapangan, verifikator QC, atau admin tambahan. Operator akan masuk menggunakan <strong>Nama Pengguna (Username)</strong> dan <strong>Sandi/PIN</strong> unik mereka tanpa harus memilih status secara manual. Log aktivitas perubahan data akan mencatat nama masing-masing operator secara otomatis.
                          </p>
                          
                          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
                            {/* Form Pendaftaran */}
                            <form onSubmit={handleAddOperator} className="lg:col-span-5 bg-slate-900/40 p-5 rounded-xl border border-white/5 space-y-4">
                              <span className="text-[10px] font-bold text-slate-200 uppercase tracking-wider block border-b border-white/5 pb-1.5">
                                Registrasi Akun Baru
                              </span>

                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-slate-400 uppercase">Nama Pengguna (Username)</label>
                                <input
                                  type="text"
                                  required
                                  value={newOpUsername}
                                  onChange={(e) => setNewOpUsername(e.target.value)}
                                  placeholder="contoh: budi_lapangan"
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono"
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-slate-400 uppercase">Sandi Akses / PIN</label>
                                <input
                                  type="text"
                                  required
                                  value={newOpPassword}
                                  onChange={(e) => setNewOpPassword(e.target.value)}
                                  placeholder="contoh: sandi123"
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono"
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-slate-400 uppercase">Nama Lengkap / Tim</label>
                                <input
                                  type="text"
                                  required
                                  value={newOpName}
                                  onChange={(e) => setNewOpName(e.target.value)}
                                  placeholder="contoh: Budi Hartono (Tim 1)"
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-slate-400 uppercase">Peran Pekerjaan (Role)</label>
                                <select
                                  value={newOpRole}
                                  onChange={(e) => setNewOpRole(e.target.value as any)}
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                                >
                                  <option value="FIELD">PETUGAS LAPANGAN (Input Data)</option>
                                  <option value="QC_ONLY">QC BARU (Khusus QC — Tanpa Edit Lahan)</option>
                                  <option value="QC">VERIFIKATOR QC (QC + Edit Lahan)</option>
                                  <option value="ADMIN">ADMINISTRATOR (Akses Penuh)</option>
                                </select>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-slate-400 uppercase">Kunci Akses Jalur Proyek</label>
                                <select
                                  value={newOpProjectId}
                                  onChange={(e) => setNewOpProjectId(e.target.value)}
                                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                                >
                                  <option value="all">Semua Jalur (Akses Global)</option>
                                  {projects.map(p => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                  ))}
                                </select>
                                <span className="text-[8px] text-slate-500 leading-tight block pt-0.5">
                                  Jika dikunci ke jalur tertentu, operator tidak akan bisa melihat atau mengedit data dari jalur proyek lainnya.
                                </span>
                              </div>

                              {/* Kunci Wilayah Desa Tugas (Opsi A — kosong = Semua Desa) */}
                              {newOpRole !== 'ADMIN' && (
                                <div className="space-y-1.5 pt-1 border-t border-white/5">
                                  <div className="flex items-center justify-between">
                                    <label className="text-[9px] font-bold text-slate-400 uppercase">
                                      {newOpRole === 'QC' || newOpRole === 'QC_ONLY'
                                        ? `Desa Tugas QC (${newOpAssignedDesas.length === 0 ? 'Semua Desa' : `${newOpAssignedDesas.length} Desa`})`
                                        : `Kunci Wilayah Desa Tugas (${newOpAssignedDesas.length === 0 ? 'Semua Desa' : `${newOpAssignedDesas.length} Desa`})`}
                                    </label>
                                    {newOpAssignedDesas.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setNewOpAssignedDesas([])}
                                        className="text-[9px] text-rose-400 hover:text-rose-300 font-bold cursor-pointer"
                                      >
                                        Reset (Semua Desa)
                                      </button>
                                    )}
                                  </div>
                                  {availableDesasInActiveProject.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 bg-slate-950/60 rounded-lg border border-white/10">
                                      {availableDesasInActiveProject.map((desa) => {
                                        const checked = newOpAssignedDesas.includes(desa);
                                        return (
                                          <button
                                            key={desa}
                                            type="button"
                                            onClick={() =>
                                              setNewOpAssignedDesas(prev =>
                                                prev.includes(desa) ? prev.filter(d => d !== desa) : [...prev, desa]
                                              )
                                            }
                                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all cursor-pointer ${
                                              checked
                                                ? 'bg-emerald-600 text-white-keep border-emerald-400'
                                                : 'bg-slate-900 text-slate-300 border-white/10 hover:border-amber-400/50'
                                            }`}
                                          >
                                            {checked ? '✓ ' : '+ '}{desa}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                  <div className="flex gap-1.5">
                                    <input
                                      type="text"
                                      value={newOpCustomDesa}
                                      onChange={(e) => setNewOpCustomDesa(e.target.value)}
                                      placeholder="Tambah nama desa manual..."
                                      className="flex-1 px-2.5 py-1.5 bg-slate-900 border border-white/10 rounded-lg text-[10px] text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const clean = newOpCustomDesa.trim().toUpperCase();
                                        if (clean && !newOpAssignedDesas.includes(clean)) {
                                          setNewOpAssignedDesas(prev => [...prev, clean]);
                                        }
                                        setNewOpCustomDesa('');
                                      }}
                                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-[10px] font-bold border border-white/10 cursor-pointer"
                                    >
                                      + Tambah
                                    </button>
                                  </div>
                                  {newOpAssignedDesas.length > 0 && (
                                    <div className="flex flex-wrap gap-1 pt-0.5">
                                      {newOpAssignedDesas.map(d => (
                                        <span key={d} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9px] font-bold">
                                          {d}
                                          <button type="button" onClick={() => setNewOpAssignedDesas(prev => prev.filter(x => x !== d))} className="hover:text-rose-300 cursor-pointer">×</button>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}

                              {operatorError && (
                                <p className="text-[10px] text-rose-400 bg-rose-500/10 px-2.5 py-1.5 rounded-lg border border-rose-500/25 font-semibold leading-normal">
                                  {operatorError}
                                </p>
                              )}

                              {operatorSuccess && (
                                <p className="text-[10px] text-emerald-400 bg-emerald-500/10 px-2.5 py-1.5 rounded-lg border border-emerald-500/25 font-semibold leading-normal">
                                  {operatorSuccess}
                                </p>
                              )}

                              <button
                                type="submit"
                                className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all cursor-pointer"
                              >
                                Daftarkan Akun Operator
                              </button>
                            </form>

                            {/* Daftar Operator Terdaftar */}
                            <div className="lg:col-span-7 bg-slate-900/10 p-1.5 rounded-xl border border-white/5 space-y-3">
                              <span className="text-[10px] font-bold text-slate-200 uppercase tracking-wider block border-b border-white/5 pb-1.5 px-3 pt-2">
                                Daftar Akun Terdaftar ({operators.length})
                              </span>

                              {isLoadingOperators ? (
                                <p className="text-xs text-slate-500 text-center py-10">Memuat data operator...</p>
                              ) : operators.length === 0 ? (
                                <div className="text-center py-10 border border-dashed border-white/5 rounded-xl m-2 bg-white/2">
                                  <p className="text-xs text-slate-500">Belum ada akun operator yang terdaftar.</p>
                                  <p className="text-[10px] text-slate-600 mt-1">Gunakan formulir di sebelah kiri untuk mendaftarkan akun operator baru.</p>
                                </div>
                              ) : (
                                <div className="max-h-[360px] overflow-y-auto space-y-2 pr-1.5 m-2">
                                  {operators.map((op) => {
                                    const lockedProjName = op.projectId === 'all' 
                                      ? 'Semua Jalur (Akses Global)' 
                                      : projects.find(p => p.id === op.projectId)?.name || `ID: ${op.projectId}`;
                                    
                                    return (
                                      <div key={op.id} className="flex items-center justify-between bg-white/5 p-3 rounded-lg border border-white/5 text-xs hover:bg-white/8 transition-all">
                                        <div className="space-y-1 flex-1 min-w-0 pr-4">
                                          <div className="flex items-center gap-2">
                                            <span className="font-extrabold text-slate-200 font-mono text-[11px] truncate block">{op.username}</span>
                                            <span className={`text-[8px] font-extrabold px-1.5 py-0.5 rounded border ${
                                              op.role === 'ADMIN' 
                                                ? 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                                                : op.role === 'QC'
                                                  ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                                  : op.role === 'QC_ONLY'
                                                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                                    : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                            }`}>
                                              {op.role === 'QC_ONLY' ? 'QC BARU' : op.role}
                                            </span>
                                          </div>
                                          <div className="space-y-0.5">
                                            <p className="font-semibold text-slate-300">{op.name}</p>
                                            <p className="text-[10px] text-slate-400">
                                              Sandi: <span className="font-mono text-amber-300 font-bold bg-white/5 px-1 rounded">{op.password}</span>
                                            </p>
                                            <p className="text-[9px] text-slate-500 truncate">
                                              Akses: <span className="font-bold text-slate-400">{lockedProjName}</span>
                                            </p>
                                            {op.role !== 'ADMIN' && (
                                              <p className="text-[9px] text-slate-500 truncate">
                                                Desa Tugas:{' '}
                                                <span className={`font-bold ${op.assignedDesas && op.assignedDesas.length > 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                                                  {op.assignedDesas && op.assignedDesas.length > 0
                                                    ? op.assignedDesas.join(', ')
                                                    : 'Semua Desa'}
                                                </span>
                                              </p>
                                            )}
                                          </div>
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          <button
                                            type="button"
                                            onClick={() => handleStartEditOperator(op)}
                                            className="p-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 hover:text-amber-300 border border-amber-500/20 hover:border-amber-500/30 rounded-lg cursor-pointer transition-all flex items-center gap-1 font-semibold text-[10px]"
                                            title="Edit Data Akun Operator"
                                          >
                                            <Edit3 className="w-3.5 h-3.5" />
                                            <span className="hidden sm:inline">Edit</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleDeleteOperator(op.username)}
                                            className="p-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 hover:text-rose-300 border border-rose-500/15 hover:border-rose-500/25 rounded-lg cursor-pointer transition-all"
                                            title="Hapus Akun Operator"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Modal Edit Akun Operator */}
                        {editingOperator && (
                          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-[9999] flex items-center justify-center p-4 animate-fadeIn">
                            <div className="bg-slate-900 border border-amber-500/30 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-scaleUp">
                              {/* Modal Header */}
                              <div className="p-5 border-b border-white/10 flex items-center justify-between bg-slate-950/60">
                                <div className="flex items-center gap-2.5">
                                  <div className="p-2 bg-amber-500/20 text-amber-400 rounded-xl border border-amber-500/30">
                                    <Edit3 className="w-4 h-4 text-amber-400" />
                                  </div>
                                  <div>
                                    <h3 className="font-bold text-white text-sm">Edit Data Akun Operator</h3>
                                    <p className="text-[11px] text-slate-400 font-mono">@{editingOperator.username}</p>
                                  </div>
                                </div>
                                <button 
                                  onClick={() => setEditingOperator(null)}
                                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-all cursor-pointer"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>

                              {/* Modal Form */}
                              <form onSubmit={handleSaveEditOperator} className="p-5 space-y-4">
                                {/* Username (Read-Only ID) */}
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wide flex justify-between">
                                    <span>Nama Pengguna (Username)</span>
                                    <span className="text-slate-500 text-[9px] font-normal">Terkunci / ID Sistem</span>
                                  </label>
                                  <input
                                    type="text"
                                    disabled
                                    value={editingOperator.username}
                                    className="w-full px-3 py-2 bg-slate-950/60 border border-white/5 rounded-xl text-xs text-slate-400 font-mono cursor-not-allowed select-all"
                                  />
                                </div>

                                {/* Nama Lengkap */}
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">Nama Lengkap / Tim *</label>
                                  <input
                                    type="text"
                                    required
                                    value={editOpName}
                                    onChange={(e) => setEditOpName(e.target.value)}
                                    placeholder="contoh: Budi Hartono (Tim 1)"
                                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400 font-semibold"
                                  />
                                </div>

                                {/* Sandi / PIN */}
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">Sandi Akses / PIN *</label>
                                  <input
                                    type="text"
                                    required
                                    value={editOpPassword}
                                    onChange={(e) => setEditOpPassword(e.target.value)}
                                    placeholder="contoh: sandi123"
                                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-amber-300 focus:outline-none focus:border-amber-400 font-mono font-bold"
                                  />
                                </div>

                                {/* Peran (Role) */}
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">Peran Pekerjaan (Role)</label>
                                  <select
                                    value={editOpRole}
                                    onChange={(e) => setEditOpRole(e.target.value as any)}
                                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400 font-semibold cursor-pointer"
                                  >
                                    <option value="FIELD">PETUGAS LAPANGAN (Input Data Lahan)</option>
                                    <option value="QC_ONLY">QC BARU (Khusus QC — Tanpa Edit Lahan)</option>
                                    <option value="QC">VERIFIKATOR QC (QC + Edit Lahan)</option>
                                    <option value="ADMIN">ADMINISTRATOR (Akses Penuh Seluruh Menu)</option>
                                  </select>
                                </div>

                                {/* Kunci Akses Jalur Proyek */}
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">Kunci Akses Jalur Proyek</label>
                                  <select
                                    value={editOpProjectId}
                                    onChange={(e) => setEditOpProjectId(e.target.value)}
                                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400 font-semibold cursor-pointer"
                                  >
                                    <option value="all">Semua Jalur (Akses Global)</option>
                                    {projects.map(p => (
                                      <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                                  </select>
                                  <span className="text-[9px] text-slate-500 leading-tight block pt-0.5">
                                    Operator hanya akan dapat mengakses jalur yang dipilih. Pilih "Semua Jalur" jika ingin akses menyeluruh.
                                  </span>
                                </div>

                                {/* Kunci Wilayah Desa Tugas (Opsi A — mudah ditambah saat diperbantukan ke desa lain) */}
                                {editOpRole !== 'ADMIN' && (
                                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                                    <div className="flex items-center justify-between">
                                      <label className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">
                                        {editOpRole === 'QC' || editOpRole === 'QC_ONLY'
                                          ? `Wilayah Desa Tugas QC (${editOpAssignedDesas.length === 0 ? 'Semua Desa' : `${editOpAssignedDesas.length} Desa`})`
                                          : `Wilayah Desa Tugas (${editOpAssignedDesas.length === 0 ? 'Semua Desa' : `${editOpAssignedDesas.length} Desa`})`}
                                      </label>
                                      {editOpAssignedDesas.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => setEditOpAssignedDesas([])}
                                          className="text-[9px] text-rose-400 hover:text-rose-300 font-bold cursor-pointer"
                                        >
                                          Reset (Semua Desa)
                                        </button>
                                      )}
                                    </div>
                                    {availableDesasInActiveProject.length > 0 && (
                                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 bg-slate-950 rounded-xl border border-white/10">
                                        {availableDesasInActiveProject.map((desa) => {
                                          const checked = editOpAssignedDesas.includes(desa);
                                          return (
                                            <button
                                              key={desa}
                                              type="button"
                                              onClick={() =>
                                                setEditOpAssignedDesas(prev =>
                                                  prev.includes(desa) ? prev.filter(d => d !== desa) : [...prev, desa]
                                                )
                                              }
                                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all cursor-pointer ${
                                                checked
                                                  ? 'bg-emerald-600 text-white-keep border-emerald-400'
                                                  : 'bg-slate-900 text-slate-300 border-white/10 hover:border-amber-400/50'
                                              }`}
                                            >
                                              {checked ? '✓ ' : '+ '}{desa}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                    <div className="flex gap-1.5">
                                      <input
                                        type="text"
                                        value={editOpCustomDesa}
                                        onChange={(e) => setEditOpCustomDesa(e.target.value)}
                                        placeholder="Ketik nama desa tambahan (jika belum ada di daftar)..."
                                        className="flex-1 px-2.5 py-1.5 bg-slate-950 border border-white/10 rounded-xl text-[11px] text-white focus:outline-none focus:border-amber-400"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const clean = editOpCustomDesa.trim().toUpperCase();
                                          if (clean && !editOpAssignedDesas.includes(clean)) {
                                            setEditOpAssignedDesas(prev => [...prev, clean]);
                                          }
                                          setEditOpCustomDesa('');
                                        }}
                                        className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-[10px] font-bold border border-white/10 cursor-pointer"
                                      >
                                        + Tambah
                                      </button>
                                    </div>
                                    {editOpAssignedDesas.length > 0 && (
                                      <div className="flex flex-wrap gap-1 pt-0.5">
                                        {editOpAssignedDesas.map(d => (
                                          <span key={d} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9px] font-bold">
                                            {d}
                                            <button type="button" onClick={() => setEditOpAssignedDesas(prev => prev.filter(x => x !== d))} className="hover:text-rose-300 cursor-pointer">×</button>
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                    <span className="text-[9px] text-slate-500 leading-tight block">
                                      Kosongkan jika boleh akses semua desa. Centang 1 atau lebih desa untuk membatasi operator hanya ke desa tugasnya.
                                    </span>
                                  </div>
                                )}

                                {editOpError && (
                                  <p className="text-[10px] text-rose-400 bg-rose-500/10 px-2.5 py-1.5 rounded-lg border border-rose-500/25 font-semibold">
                                    {editOpError}
                                  </p>
                                )}

                                {/* Action Buttons */}
                                <div className="pt-2 border-t border-white/10 flex items-center justify-end gap-2.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingOperator(null)}
                                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all cursor-pointer"
                                  >
                                    Batal
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={isSavingEditOp}
                                    className="px-5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs shadow-md transition-all cursor-pointer flex items-center gap-1.5 active:scale-95 disabled:opacity-50"
                                  >
                                    {isSavingEditOp ? (
                                      <div className="w-3.5 h-3.5 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
                                    ) : (
                                      <Save className="w-3.5 h-3.5" />
                                    )}
                                    <span>Simpan Perubahan</span>
                                  </button>
                                </div>
                              </form>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </main>
        </div>
      )}

      {/* Footer Global VSS Corporate - Hanya Tampil di Halaman Login Saja */}
      {(!user || !token) && (
        <footer className="w-full border-t border-white/10 bg-slate-950/80 backdrop-blur-md py-3.5 px-4 sm:px-8 mt-auto z-10">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-300">PT. Ventura Skala Simetris</span>
              <span className="text-slate-600">•</span>
              <span className="text-[11px] text-slate-400 font-mono">Sistem Informasi Pertanahan & GIS Transmisi</span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500 font-medium mr-1">Bantuan Admin:</span>
              {/* WhatsApp Icon Button (Direct Click without displaying number) */}
              <a
                href="https://wa.me/6281225085742?text=Halo%20Admin%20Ventura,%20saya%20membutuhkan%20informasi%20bantuan%20terkait%20Sistem%20Informasi%20Pertanahan%20VSS."
                target="_blank"
                rel="noopener noreferrer"
                className="w-7 h-7 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white flex items-center justify-center transition-all shadow-sm active:scale-95 cursor-pointer"
                title="Hubungi Admin via WhatsApp"
                aria-label="Hubungi Admin via WhatsApp"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/>
                </svg>
              </a>

              {/* Email Icon Button (Direct Click without displaying email address) */}
              <a
                href="mailto:agungpambudi763@gmail.com?subject=Pertanyaan%20Sistem%20Informasi%20Pertanahan%20VSS"
                className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 hover:text-amber-300 border border-white/10 flex items-center justify-center transition-all shadow-sm active:scale-95 cursor-pointer"
                title="Kirim Email ke Admin"
                aria-label="Kirim Email ke Admin"
              >
                <Mail className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </footer>
      )}
      {/* Cache vs Spreadsheet Comparison Modal for Admin */}
      <CacheDiffModal
        isOpen={isDiffModalOpen}
        onClose={() => setIsDiffModalOpen(false)}
        spreadsheetRecords={spreadsheetRecordsForDiff.length > 0 ? spreadsheetRecordsForDiff : records}
        cachedRecords={cachedRecordsForDiff}
        projectName={projects.find(p => p.id === activeProjectId)?.name}
        onApplySpreadsheet={handleApplySpreadsheetData}
        onApplyCache={handleApplyCacheData}
        isApplying={isApplyingDiffDecision}
      />

      {/* Tutorial & User Guide Modal */}
      <TutorialGuideModal
        isOpen={isTutorialModalOpen}
        onClose={() => setIsTutorialModalOpen(false)}
        activeProject={projects.find(p => p.id === activeProjectId)}
        userRole={role}
      />

      {/* CSV Web Publish Guide & 267 Headers Template Modal */}
      <CsvPublishGuideModal
        isOpen={isCsvGuideModalOpen}
        onClose={() => setIsCsvGuideModalOpen(false)}
        activeSpreadsheetId={projects.find(p => p.id === activeProjectId)?.spreadsheetId}
        activeProjectName={projects.find(p => p.id === activeProjectId)?.name}
      />

      {/* Per-Jalur Inventory Form PDF Header, Footer & Coordinate Projection Settings Modal */}
      <ProjectPdfConfigModal
        project={projects.find(p => p.id === editingPdfConfigProjectId) || null}
        accessToken={token}
        onClose={() => setEditingPdfConfigProjectId(null)}
        onSave={handleSaveProjectPdfConfig}
      />

      {/* Non-blocking Background PDF Queue Toast (for heavy COG + 4-photo PDFs on Bangkinang-Petapahan) */}
      <BackgroundPdfToast />
    </div>
  );
}
