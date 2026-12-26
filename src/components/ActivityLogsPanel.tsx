import React, { useState, useEffect, useMemo } from 'react';
import { 
  collection, query, orderBy, limit, onSnapshot, getFirestore 
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { 
  Clock, Search, User, FileText, CheckCircle2, AlertTriangle, 
  RefreshCw, Calendar, ArrowUpDown, ListFilter,
  ShieldCheck, ShieldAlert, Database, GitCompare, FileSpreadsheet, ExternalLink, Loader2, Users
} from 'lucide-react';
import { type DataIntegrityLog, type ActivityLog } from '../types';
import {
  getLocalActivityLogs,
  getLocalIntegrityLogs,
  fetchAllProjectActivityLogs
} from '../lib/activityStorage';
import {
  ACTIVITY_LOG_SHEET_TAB_NAME,
  syncActivityLogsToGoogleSheet
} from '../lib/googleApi';
import {
  type ActiveUserSession,
  isSessionLiveOnline
} from '../lib/presenceStorage';

interface ActivityLogsPanelProps {
  activeProjectId: string;
  activeSpreadsheetId?: string;
  projects: { id: string; name: string; spreadsheetId?: string }[];
  accessToken?: string | null;
  onRequestGoogleAuth?: () => Promise<string | null>;
  latestIntegrityLog?: DataIntegrityLog | null;
  onForceSyncMaster?: () => void;
  onOpenDiffModal?: () => void;
  isSyncingMaster?: boolean;
  onlineSessions?: ActiveUserSession[];
  presenceError?: string | null;
  initialTab?: 'activity' | 'integrity' | 'online';
}

export default function ActivityLogsPanel({ 
  activeProjectId, 
  activeSpreadsheetId,
  projects,
  accessToken,
  onRequestGoogleAuth,
  latestIntegrityLog,
  onForceSyncMaster,
  onOpenDiffModal,
  isSyncingMaster = false,
  onlineSessions = [],
  presenceError = null,
  initialTab = 'activity'
}: ActivityLogsPanelProps) {
  const [activeTab, setActiveTab] = useState<'activity' | 'integrity' | 'online'>(initialTab);
  const [onlineSearch, setOnlineSearch] = useState('');
  const [onlineStatusFilter, setOnlineStatusFilter] = useState<'ALL' | 'ONLINE' | 'OFFLINE'>('ALL');
  const [onlineRoleFilter, setOnlineRoleFilter] = useState<string>('ALL');
  const [presenceNowMs, setPresenceNowMs] = useState<number>(() => Date.now());
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [integrityLogs, setIntegrityLogs] = useState<DataIntegrityLog[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState<'all' | 'active' | string>('active');
  const [operatorFilter, setOperatorFilter] = useState<string>('ALL');
  const [actionFilter, setActionFilter] = useState<string>('ALL');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [isLoadingFullHistory, setIsLoadingFullHistory] = useState<boolean>(false);
  const [isSyncingToSheets, setIsSyncingToSheets] = useState<boolean>(false);
  const [sheetSyncFeedback, setSheetSyncFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    sheetUrl?: string;
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const timer = window.setInterval(() => setPresenceNowMs(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const liveOnlineCount = useMemo(
    () => onlineSessions.filter((s) => isSessionLiveOnline(s, presenceNowMs)).length,
    [onlineSessions, presenceNowMs]
  );

  const filteredOnlineSessions = useMemo(() => {
    const q = onlineSearch.trim().toLowerCase();
    return onlineSessions
      .filter((s) => {
        const isOnline = isSessionLiveOnline(s, presenceNowMs);
        if (onlineStatusFilter === 'ONLINE' && !isOnline) return false;
        if (onlineStatusFilter === 'OFFLINE' && isOnline) return false;
        if (onlineRoleFilter !== 'ALL' && (s.role || '').toUpperCase() !== onlineRoleFilter) return false;
        if (q) {
          const hay = `${s.operatorName} ${s.operatorUsername} ${s.userEmail} ${s.projectName} ${s.activeMenuLabel} ${s.role}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aOn = Number(isSessionLiveOnline(a, presenceNowMs));
        const bOn = Number(isSessionLiveOnline(b, presenceNowMs));
        if (aOn !== bOn) return bOn - aOn;
        return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
      });
  }, [onlineSessions, onlineSearch, onlineStatusFilter, onlineRoleFilter, presenceNowMs]);

  const formatRelativeSeen = (ts: number) => {
    if (!ts) return '-';
    const diffSec = Math.max(0, Math.floor((presenceNowMs - ts) / 1000));
    if (diffSec < 30) return 'Baru saja';
    if (diffSec < 60) return `${diffSec} dtk lalu`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} mnt lalu`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr} jam lalu`;
  };

  // Real-time subscribe to activity logs and integrity logs with local fallback
  useEffect(() => {
    // 1. Immediately hydrate with local logs so UI shows records without waiting
    const localLogs = getLocalActivityLogs();
    if (localLogs.length > 0) {
      setLogs(localLogs);
      setIsLoading(false);
    }

    const localIntegrity = getLocalIntegrityLogs();
    if (localIntegrity.length > 0) {
      setIntegrityLogs(localIntegrity);
    }

    if (localLogs.length === 0) {
      setIsLoading(true);
    }
    setError(null);

    try {
      const logsRef = collection(db, 'activity_logs');
      // Limit to 250 logs for performance and quota control
      const q = query(logsRef, orderBy('timestamp', 'desc'), limit(250));

      const unsubscribeActivity = onSnapshot(q, (snapshot) => {
        const remoteLogs: ActivityLog[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          remoteLogs.push({
            id: doc.id,
            projectId: data.projectId || '',
            projectName: data.projectName || '',
            timestamp: data.timestamp || Date.now(),
            userEmail: data.userEmail || '',
            operatorName: data.operatorName || '',
            userRole: data.userRole || '',
            actionType: data.actionType || 'UPDATE',
            details: data.details || '',
            recordCode: data.recordCode || '',
          });
        });

        // Merge remote logs with local logs
        const currentLocal = getLocalActivityLogs();
        const combined = [...remoteLogs];
        // Add any local logs not yet in remoteLogs
        currentLocal.forEach(loc => {
          if (!combined.some(r => (r.id === loc.id) || (r.recordCode === loc.recordCode && Math.abs(r.timestamp - loc.timestamp) < 5000))) {
            combined.push(loc);
          }
        });
        combined.sort((a, b) => b.timestamp - a.timestamp);

        setLogs(combined);
        setIsLoading(false);
      }, (err) => {
        console.warn("Firestore activity logs warning, using offline/local storage:", err);
        // Fallback to local logs without showing blocker error
        const cached = getLocalActivityLogs();
        setLogs(cached);
        setIsLoading(false);
      });

      // Subscribe to integrity logs
      const integrityRef = collection(db, 'integrity_logs');
      const qIntegrity = query(integrityRef, orderBy('timestamp', 'desc'), limit(100));
      const unsubscribeIntegrity = onSnapshot(qIntegrity, (snapshot) => {
        const loaded: DataIntegrityLog[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          loaded.push({
            timestamp: data.timestamp || Date.now(),
            projectId: data.projectId || '',
            spreadsheetCount: data.spreadsheetCount || 0,
            cacheCount: data.cacheCount || 0,
            difference: data.difference || 0,
            status: data.status || 'CONSISTENT',
            message: data.message || ''
          });
        });

        const currentLocalIntegrity = getLocalIntegrityLogs();
        const combinedIntegrity = [...loaded];
        currentLocalIntegrity.forEach(loc => {
          if (!combinedIntegrity.some(r => r.projectId === loc.projectId && Math.abs(r.timestamp - loc.timestamp) < 5000)) {
            combinedIntegrity.push(loc);
          }
        });
        combinedIntegrity.sort((a, b) => b.timestamp - a.timestamp);

        setIntegrityLogs(combinedIntegrity);
      }, (err) => {
        console.warn("Firestore integrity logs warning, using local storage:", err);
        setIntegrityLogs(getLocalIntegrityLogs());
      });

      return () => {
        unsubscribeActivity();
        unsubscribeIntegrity();
      };
    } catch (err: any) {
      console.warn("Error in logs subscription setup, using local logs:", err);
      setLogs(getLocalActivityLogs());
      setIntegrityLogs(getLocalIntegrityLogs());
      setIsLoading(false);
    }
  }, []);

  // Extract unique operator names from logs
  const uniqueOperators = useMemo(() => {
    const set = new Set<string>();
    logs.forEach(l => {
      if (l.operatorName && l.operatorName !== 'unknown') {
        set.add(l.operatorName);
      }
    });
    return Array.from(set).sort();
  }, [logs]);

  // Filter & sort logs
  const filteredLogs = useMemo(() => {
    return logs
      .filter((log) => {
        // Project Filter
        if (projectFilter === 'active') {
          if (log.projectId !== activeProjectId) return false;
        } else if (projectFilter !== 'all') {
          if (log.projectId !== projectFilter) return false;
        }

        // Operator Filter
        if (operatorFilter !== 'ALL') {
          if ((log.operatorName || 'unknown') !== operatorFilter) {
            return false;
          }
        }

        // Action Filter
        if (actionFilter !== 'ALL' && log.actionType !== actionFilter) {
          return false;
        }

        // Search Query (filters by user, operator name, code, or details)
        if (searchQuery.trim()) {
          const queryLower = searchQuery.toLowerCase().trim();
          return (
            log.recordCode.toLowerCase().includes(queryLower) ||
            log.userEmail.toLowerCase().includes(queryLower) ||
            (log.operatorName && log.operatorName.toLowerCase().includes(queryLower)) ||
            log.details.toLowerCase().includes(queryLower)
          );
        }

        return true;
      })
      .sort((a, b) => {
        return sortOrder === 'desc' 
          ? b.timestamp - a.timestamp 
          : a.timestamp - b.timestamp;
      });
  }, [logs, projectFilter, activeProjectId, operatorFilter, actionFilter, searchQuery, sortOrder]);

  const resolvedTargetProjectId = useMemo(() => {
    if (projectFilter === 'active') return activeProjectId;
    if (projectFilter === 'all') return 'ALL';
    return projectFilter;
  }, [projectFilter, activeProjectId]);

  const resolvedTargetProject = useMemo(() => {
    if (resolvedTargetProjectId === 'ALL') return null;
    return projects.find(p => p.id === resolvedTargetProjectId) || null;
  }, [projects, resolvedTargetProjectId]);

  const resolvedSpreadsheetId = useMemo(() => {
    if (resolvedTargetProjectId === 'ALL') return '';
    if (resolvedTargetProject?.spreadsheetId && resolvedTargetProject.spreadsheetId !== 'guest_bypass') {
      return resolvedTargetProject.spreadsheetId;
    }
    if (resolvedTargetProjectId === activeProjectId && activeSpreadsheetId && activeSpreadsheetId !== 'guest_bypass') {
      return activeSpreadsheetId;
    }
    return '';
  }, [resolvedTargetProjectId, resolvedTargetProject, activeProjectId, activeSpreadsheetId]);

  // Muat seluruh histori proyek langsung dari Firestore (tidak terpotong limit 250 global)
  const handleLoadFullHistory = async () => {
    if (isLoadingFullHistory) return;
    setIsLoadingFullHistory(true);
    setSheetSyncFeedback(null);
    try {
      const fullLogs = await fetchAllProjectActivityLogs(resolvedTargetProjectId, 5000);
      setLogs((prev) => {
        const merged = [...prev];
        fullLogs.forEach((item) => {
          if (!merged.some(m => m.id === item.id)) {
            merged.push(item);
          }
        });
        merged.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        return merged;
      });
      setSheetSyncFeedback({
        type: 'success',
        text: `Berhasil memuat total ${fullLogs.length} riwayat log dari Firestore untuk ${
          resolvedTargetProjectId === 'ALL' ? 'Semua Proyek' : (resolvedTargetProject?.name || resolvedTargetProjectId)
        }.`
      });
    } catch (err: any) {
      setSheetSyncFeedback({
        type: 'error',
        text: err?.message || 'Gagal memuat seluruh histori log dari Firestore.'
      });
    } finally {
      setIsLoadingFullHistory(false);
    }
  };

  // Opsi B: Sync On-Demand seluruh log proyek ke tab LOG_AKTIVITAS di Google Spreadsheet (hemat token)
  const handleSyncLogsToGoogleSheets = async () => {
    if (isSyncingToSheets) return;
    if (resolvedTargetProjectId === 'ALL') {
      setSheetSyncFeedback({
        type: 'error',
        text: 'Pilih "Jalur Aktif Saja" atau salah satu jalur proyek terlebih dahulu (setiap proyek memiliki workbook Google Spreadsheet masing-masing).'
      });
      return;
    }
    if (!resolvedSpreadsheetId) {
      setSheetSyncFeedback({
        type: 'error',
        text: 'Spreadsheet ID proyek ini belum dikonfigurasi. Atur terlebih dahulu di Manajemen Proyek.'
      });
      return;
    }

    setIsSyncingToSheets(true);
    setSheetSyncFeedback(null);
    try {
      let validToken =
        accessToken && accessToken !== 'GUEST_BYPASS' && accessToken !== 'IFRAME_OPERATOR_BYPASS'
          ? accessToken
          : null;

      if (!validToken && onRequestGoogleAuth) {
        validToken = await onRequestGoogleAuth();
      }
      if (!validToken || validToken === 'GUEST_BYPASS' || validToken === 'IFRAME_OPERATOR_BYPASS') {
        throw new Error('Koneksi Google belum aktif. Silakan izinkan akses Google terlebih dahulu untuk menulis ke Spreadsheet.');
      }

      // Tarik seluruh histori log proyek dari Firestore + cache lokal agar tidak ada yang terlewat batas 250 UI
      const projectLogs = await fetchAllProjectActivityLogs(resolvedTargetProjectId, 5000);
      if (projectLogs.length === 0) {
        setSheetSyncFeedback({
          type: 'success',
          text: `Belum ada log aktivitas untuk proyek "${resolvedTargetProject?.name || resolvedTargetProjectId}".`
        });
        return;
      }

      const res = await syncActivityLogsToGoogleSheet({
        accessToken: validToken,
        spreadsheetId: resolvedSpreadsheetId,
        logs: projectLogs,
        fallbackProjectName: resolvedTargetProject?.name || ''
      });

      const sheetUrl = `https://docs.google.com/spreadsheets/d/${resolvedSpreadsheetId}`;
      setSheetSyncFeedback({
        type: 'success',
        text:
          res.appendedCount > 0
            ? `Berhasil sync ${res.appendedCount} log baru ke tab "${ACTIVITY_LOG_SHEET_TAB_NAME}" Google Sheets (${res.skippedCount} log lama sudah ada / dilewati). Total baris log di Sheets: ${res.totalSheetRows}.`
            : `Semua ${res.skippedCount} log proyek ini sudah tersinkron di tab "${ACTIVITY_LOG_SHEET_TAB_NAME}" Google Sheets (tidak ada log baru yang tertinggal).`,
        sheetUrl
      });
    } catch (err: any) {
      setSheetSyncFeedback({
        type: 'error',
        text: err?.message || 'Gagal menyinkronkan log aktivitas ke Google Spreadsheet.'
      });
    } finally {
      setIsSyncingToSheets(false);
    }
  };

  // Format date helper
  const formatLogDate = (timestamp: number) => {
    try {
      const d = new Date(timestamp);
      return d.toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch (e) {
      return '-';
    }
  };

  // Get Action Badge Style helper
  const getActionBadge = (type: string) => {
    switch (type) {
      case 'CREATE':
        return {
          bg: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
          label: 'TAMBAH',
          icon: <CheckCircle2 className="w-3.5 h-3.5" />
        };
      case 'UPLOAD':
        return {
          bg: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
          label: 'UPLOAD',
          icon: <FileText className="w-3.5 h-3.5" />
        };
      case 'QC':
        return {
          bg: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
          label: 'QC / VERIFIKASI',
          icon: <CheckCircle2 className="w-3.5 h-3.5" />
        };
      case 'ESDM_APPROVAL':
        return {
          bg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
          label: 'CROSSCHECK ESDM',
          icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
        };
      case 'UPDATE':
      default:
        return {
          bg: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
          label: 'EDIT',
          icon: <RefreshCw className="w-3.5 h-3.5" />
        };
    }
  };

  // Get Role Badge Style
  const getRoleBadge = (role: string) => {
    switch (role?.toUpperCase()) {
      case 'ADMIN':
        return 'bg-amber-500/15 text-amber-300 border border-amber-500/20';
      case 'FIELD':
        return 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/20';
      case 'QC':
        return 'bg-amber-500/15 text-amber-300 border border-amber-500/20';
      default:
        return 'bg-slate-500/15 text-slate-400 border border-slate-500/20';
    }
  };

  return (
    <div className="space-y-6" id="activity_logs_panel">
      {/* 1. Header Area & Tab Navigation */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-white tracking-tight uppercase">
            LOG SISTEM & INTEGRITAS DATA
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Melacak riwayat perubahan data lahan, pengunggahan berkas fisik, serta audit integritas Spreadsheet vs Cache Firestore.
          </p>
        </div>

        {/* Tab Toggle */}
        <div className="flex flex-wrap items-center p-1 bg-white/5 border border-white/10 rounded-xl gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('online')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'online'
                ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${liveOnlineCount > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`}></span>
            <Users className="w-3.5 h-3.5" />
            Pengguna Online ({liveOnlineCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('activity')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'activity'
                ? 'bg-amber-500 text-slate-950 font-bold shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            Log Aktivitas ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('integrity')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'integrity'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Log Integritas Data {integrityLogs.some(l => l.status === 'INCONSISTENT') && (
              <span className="w-2 h-2 rounded-full bg-rose-400 animate-ping"></span>
            )}
          </button>
        </div>
      </div>

      {activeTab === 'online' ? (
        /* ONLINE USERS & ACTIVE SESSIONS TAB (ADMIN MONITOR) */
        <div className="space-y-5 animate-fadeIn">
          <div className="glass-card p-5 rounded-2xl border border-white/10 space-y-4 shadow-lg">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-extrabold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-4 h-4" />
                  Monitor Sesi Pengguna Real-Time (Khusus Admin)
                </span>
                <p className="text-xs text-slate-300 mt-1">
                  Menampilkan siapa saja yang sedang aktif membuka web (<strong className="text-emerald-300">{liveOnlineCount} Online</strong>) serta riwayat login 24 jam terakhir (<strong className="text-slate-100">{onlineSessions.length} sesi</strong>).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span className="px-3 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  {liveOnlineCount} Online
                </span>
                <span className="px-3 py-1 rounded-xl bg-slate-800 border border-white/10 text-slate-300 font-bold">
                  {onlineSessions.length - liveOnlineCount} Baru Offline
                </span>
              </div>
            </div>

            {presenceError && (
              <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{presenceError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={onlineSearch}
                  onChange={(e) => setOnlineSearch(e.target.value)}
                  placeholder="Cari nama operator, email, proyek, menu..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-900/60 border border-white/10 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>

              <select
                value={onlineStatusFilter}
                onChange={(e) => setOnlineStatusFilter(e.target.value as any)}
                className="px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer"
              >
                <option value="ALL">Semua Status ({onlineSessions.length})</option>
                <option value="ONLINE">Hanya Sedang Online ({liveOnlineCount})</option>
                <option value="OFFLINE">Baru Offline ({Math.max(0, onlineSessions.length - liveOnlineCount)})</option>
              </select>

              <select
                value={onlineRoleFilter}
                onChange={(e) => setOnlineRoleFilter(e.target.value)}
                className="px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer"
              >
                <option value="ALL">Semua Peran</option>
                <option value="ADMIN">ADMIN</option>
                <option value="FIELD">LAPANGAN (FIELD)</option>
                <option value="QC">QC</option>
                <option value="QC_ONLY">QC BARU</option>
                <option value="GUEST">TAMU (GUEST)</option>
                <option value="PILIH_PERAN">SEDANG MEMILIH PERAN</option>
              </select>
            </div>
          </div>

          {filteredOnlineSessions.length === 0 ? (
            <div className="glass-card p-10 rounded-2xl text-center space-y-2 shadow-lg">
              <Users className="w-10 h-10 text-slate-500 mx-auto" />
              <p className="text-xs font-bold text-slate-300 uppercase">Tidak Ada Sesi Pengguna Ditemukan</p>
              <p className="text-[11px] text-slate-400">
                Pengguna akan otomatis tercatat di sini begitu membuka web &amp; masuk ke aplikasi.
              </p>
            </div>
          ) : (
            <div className="glass-card rounded-2xl shadow-xl overflow-hidden">
              <div className="overflow-auto max-h-[calc(100vh-300px)] min-h-[340px] scrollbar-thin bg-slate-950/80">
                <table className="w-full border-collapse text-left text-xs text-slate-300">
                  <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-white/10 shadow-md">
                    <tr className="bg-white/5 border-b border-white/10 text-slate-400 font-extrabold uppercase text-[10px] tracking-wider">
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Operator / Nama</th>
                      <th className="py-3 px-4">Akun Google / Mode</th>
                      <th className="py-3 px-4">Peran &amp; Desa Tugas</th>
                      <th className="py-3 px-4">Proyek &amp; Menu Dibuka</th>
                      <th className="py-3 px-4">Waktu Login</th>
                      <th className="py-3 px-4">Terakhir Aktif</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredOnlineSessions.map((sess) => {
                      const live = isSessionLiveOnline(sess, presenceNowMs);
                      const roleLabel =
                        sess.role === 'ADMIN' ? 'Admin' :
                        sess.role === 'FIELD' ? 'Lapangan' :
                        sess.role === 'QC' ? 'QC' :
                        sess.role === 'QC_ONLY' ? 'QC Baru' :
                        sess.role === 'GUEST' ? 'Tamu' : 'Memilih Peran';
                      return (
                        <tr key={sess.sessionId} className={`hover:bg-white/5 transition-colors ${live ? 'bg-emerald-950/15' : 'opacity-75'}`}>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {live ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-black">
                                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                                ONLINE
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 border border-white/10 text-slate-400 text-[10px] font-bold">
                                <span className="w-2 h-2 rounded-full bg-slate-500"></span>
                                OFFLINE
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              {sess.userPhotoUrl ? (
                                <img src={sess.userPhotoUrl} alt="" referrerPolicy="no-referrer" className="w-6 h-6 rounded-full border border-white/15 shrink-0" />
                              ) : (
                                <div className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center text-[10px] font-black shrink-0">
                                  {(sess.operatorName || sess.userEmail || 'U').charAt(0).toUpperCase()}
                                </div>
                              )}
                              <div>
                                <div className="font-bold text-white uppercase text-[11px]">
                                  {sess.operatorName || (sess.userEmail ? sess.userEmail.split('@')[0] : 'Pengguna')}
                                </div>
                                {sess.operatorUsername && (
                                  <div className="text-[10px] font-mono text-amber-300">@{sess.operatorUsername}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="text-[11px] font-mono text-slate-200">{sess.userEmail || '-'}</div>
                            <span className={`inline-block mt-0.5 text-[9px] px-1.5 py-0.5 rounded font-bold ${
                              sess.authMode === 'GOOGLE'
                                ? 'bg-sky-500/15 text-sky-300 border border-sky-500/25'
                                : 'bg-amber-500/15 text-amber-300 border border-amber-500/25'
                            }`}>
                              {sess.authMode === 'GOOGLE' ? 'Google OAuth' : 'Mode Bypass/Lokal'}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <span className={`text-[9px] px-2 py-0.5 rounded-md font-extrabold uppercase tracking-wider inline-block ${getRoleBadge(sess.role)}`}>
                              {roleLabel}
                            </span>
                            {sess.assignedDesas && sess.assignedDesas.length > 0 && (
                              <div className="text-[10px] text-slate-400 mt-1 max-w-[180px] truncate" title={sess.assignedDesas.join(', ')}>
                                Desa: {sess.assignedDesas.join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-amber-300 text-[11px] max-w-[220px] truncate" title={sess.projectName}>
                              {sess.projectName || '-'}
                            </div>
                            <div className="text-[10px] text-slate-300 mt-0.5">
                              Menu: <span className="font-semibold text-white">{sess.activeMenuLabel}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-300">
                            {formatLogDate(sess.loginAt)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px]">
                            <span className={live ? 'text-emerald-300 font-bold' : 'text-slate-400'}>
                              {formatRelativeSeen(sess.lastSeenAt)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : activeTab === 'integrity' ? (
        /* INTEGRITY LOGS TAB */
        <div className="space-y-6 animate-fadeIn">
          {/* Header Action Banner */}
          <div className="glass-card p-6 rounded-2xl border border-white/10 space-y-4 shadow-lg">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div className="space-y-1">
                <span className="text-[10px] font-extrabold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Database className="w-4 h-4" />
                  Audit Integritas Data: Google Sheets (Master) vs Firestore Cache
                </span>
                <p className="text-xs text-slate-300">
                  Sistem otomatis mencatat perbandingan jumlah baris data saat fungsi <code className="text-amber-300 bg-white/5 px-1.5 py-0.5 rounded font-mono">fetchSpreadsheetRecords</code> dieksekusi.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {onOpenDiffModal && (
                  <button
                    id="open_diff_modal_from_logs_btn"
                    type="button"
                    onClick={onOpenDiffModal}
                    className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs font-bold rounded-xl shadow-lg shadow-amber-600/20 border border-amber-400/30 transition-all flex items-center gap-2 cursor-pointer shrink-0"
                  >
                    <GitCompare className="w-4 h-4" />
                    Bandingkan Cache vs Spreadsheet
                  </button>
                )}

                {onForceSyncMaster && (
                  <button
                    type="button"
                    onClick={onForceSyncMaster}
                    disabled={isSyncingMaster}
                    className="px-4 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-emerald-600/20 transition-all flex items-center gap-2 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${isSyncingMaster ? 'animate-spin' : ''}`} />
                    {isSyncingMaster ? 'Sedang Menyinkronkan...' : 'Sinkronkan Paksa dari Master'}
                  </button>
                )}
              </div>
            </div>

            {/* Quick Status Bar */}
            {latestIntegrityLog && (
              <div className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                latestIntegrityLog.status === 'CONSISTENT'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/25 text-rose-300'
              }`}>
                <div className="flex items-center gap-3">
                  {latestIntegrityLog.status === 'CONSISTENT' ? (
                    <ShieldCheck className="w-6 h-6 text-emerald-400 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0" />
                  )}
                  <div>
                    <span className="text-[11px] font-extrabold uppercase tracking-wider block">
                      Status Terkini: {latestIntegrityLog.status === 'CONSISTENT' ? 'Data Konsisten (Sinkron Sempurna)' : 'Data Inkonsisten (Ada Selisih Baris)'}
                    </span>
                    <p className="text-xs text-slate-200 mt-0.5 font-sans">
                      {latestIntegrityLog.message}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs font-mono shrink-0">
                  <span className="px-2.5 py-1 rounded bg-white/10 text-white font-bold">
                    Sheet: {latestIntegrityLog.spreadsheetCount}
                  </span>
                  <span className="text-slate-400">vs</span>
                  <span className="px-2.5 py-1 rounded bg-white/10 text-white font-bold">
                    Cache: {latestIntegrityLog.cacheCount}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Integrity Logs Table */}
          {integrityLogs.length === 0 ? (
            <div className="glass-card p-12 rounded-2xl text-center space-y-3 shadow-lg">
              <ShieldCheck className="w-10 h-10 text-slate-500 mx-auto" />
              <p className="text-xs font-bold text-slate-300 uppercase">Belum Ada Riwayat Audit Integritas</p>
              <p className="text-[11px] text-slate-400 max-w-sm mx-auto">
                Log integritas akan otomatis tercatat setiap kali data diambil dari Google Sheets.
              </p>
            </div>
          ) : (
            <div className="glass-card rounded-2xl shadow-xl overflow-hidden">
              <div className="overflow-auto max-h-[calc(100vh-280px)] min-h-[380px] scrollbar-thin bg-slate-950/80">
                <table className="w-full border-collapse text-left text-xs text-slate-300">
                  <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-white/10 shadow-md">
                    <tr className="bg-white/5 border-b border-white/10 text-slate-400 font-extrabold uppercase text-[10px] tracking-wider">
                      <th className="py-3 px-4">Waktu Audit</th>
                      <th className="py-3 px-4">Jalur Proyek</th>
                      <th className="py-3 px-4">Jumlah di Spreadsheet</th>
                      <th className="py-3 px-4">Jumlah di Cache</th>
                      <th className="py-3 px-4">Selisih</th>
                      <th className="py-3 px-4">Status Integritas</th>
                      <th className="py-3 px-4">Rincian / Catatan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {integrityLogs.map((log, idx) => {
                      const isConsistent = log.status === 'CONSISTENT';
                      const projName = projects.find(p => p.id === log.projectId)?.name || log.projectId;
                      return (
                        <tr key={idx} className="hover:bg-white/2 transition-colors">
                          <td className="py-3.5 px-4 whitespace-nowrap font-mono text-slate-300">
                            {formatLogDate(log.timestamp)}
                          </td>
                          <td className="py-3.5 px-4 font-semibold text-slate-200 truncate max-w-[200px]" title={projName}>
                            {projName}
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold text-amber-300">
                            {log.spreadsheetCount} Baris
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold text-slate-300">
                            {log.cacheCount} Baris
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold">
                            {log.difference === 0 ? (
                              <span className="text-emerald-400">0</span>
                            ) : log.difference > 0 ? (
                              <span className="text-amber-400">+{log.difference}</span>
                            ) : (
                              <span className="text-rose-400">{log.difference}</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[9px] font-extrabold uppercase tracking-wider border ${
                              isConsistent
                                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                            }`}>
                              {isConsistent ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                              {isConsistent ? 'KONSISTEN' : 'INKONSISTEN'}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-300 min-w-[250px] leading-relaxed">
                            {log.message}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="bg-white/5 px-5 py-3 border-t border-white/10 flex justify-between items-center text-[10px] font-bold text-slate-400 uppercase tracking-wide">
                <span>Total Audit: {integrityLogs.length} Riwayat</span>
                <span>Audit Otomatis Setiap Sinkronisasi Spreadsheet</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ACTIVITY LOGS TAB */
        <div className="space-y-6 animate-fadeIn">
          {/* 2. Filters Grid */}
          <div className="glass-card p-5 rounded-2xl border border-white/10 space-y-4 shadow-lg">
            <span className="text-[10px] font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5 mb-1">
              <ListFilter className="w-4 h-4" />
              Filter & Pencarian Log
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* Search bar */}
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                  <Search className="w-4 h-4" />
                </span>
                <input 
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari CODE, email, detail..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-900/50 border border-white/10 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-amber-500 text-white placeholder-slate-400"
                />
              </div>

              {/* Project select */}
              <div>
                <select
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="active">Jalur Aktif Saja</option>
                  <option value="all">Semua Jalur Proyek</option>
                  {projects.map((proj) => (
                    <option key={proj.id} value={proj.id}>{proj.name}</option>
                  ))}
                </select>
              </div>

              {/* Operator Filter */}
              <div>
                <select
                  value={operatorFilter}
                  onChange={(e) => setOperatorFilter(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="ALL">Semua Operator ({uniqueOperators.length})</option>
                  {uniqueOperators.map((op) => (
                    <option key={op} value={op}>Operator: {op}</option>
                  ))}
                </select>
              </div>

              {/* Action Filter */}
              <div>
                <select
                  value={actionFilter}
                  onChange={(e) => setActionFilter(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="ALL">Semua Jenis Tindakan</option>
                  <option value="ESDM_APPROVAL">CROSSCHECK / APPROVAL ESDM</option>
                  <option value="CREATE">TAMBAH DATA LAHAN</option>
                  <option value="UPDATE">EDIT DATA LAHAN</option>
                  <option value="UPLOAD">UPLOAD BERKAS PDF</option>
                  <option value="QC">QC / VERIFIKASI</option>
                </select>
              </div>

              {/* Sort Order */}
              <button
                type="button"
                onClick={() => setSortOrder(sortOrder === 'desc' ? 'asc' : 'desc')}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-950 border border-white/10 rounded-xl text-xs font-bold text-slate-200 flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <ArrowUpDown className="w-4 h-4 text-amber-400" />
                Urutan: {sortOrder === 'desc' ? 'Terbaru' : 'Terlama'}
              </button>
            </div>

            {/* Opsi B Action Bar: Load Full Firestore History + Sync On-Demand ke Google Sheets */}
            <div className="pt-3 border-t border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="text-[11px] text-slate-400 leading-relaxed">
                Menampilkan real-time <strong className="text-slate-200">250 log global terakhir</strong> (data lama tetap aman permanen di Firestore). Klik tombol di kanan bila ingin memuat histori penuh proyek atau mem-backup semua log ke tab <code className="text-amber-300 font-mono">{ACTIVITY_LOG_SHEET_TAB_NAME}</code> Spreadsheet.
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleLoadFullHistory}
                  disabled={isLoadingFullHistory || isSyncingToSheets}
                  className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl border border-white/15 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  title="Tarik hingga 5.000 log proyek langsung dari Firestore (hemat kuota: hanya dijalankan saat diklik)"
                >
                  {isLoadingFullHistory ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                  ) : (
                    <Database className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>{isLoadingFullHistory ? 'Memuat Histori...' : 'Muat Semua Histori Firestore'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleSyncLogsToGoogleSheets}
                  disabled={isSyncingToSheets || isLoadingFullHistory}
                  className="px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-black rounded-xl shadow-md shadow-emerald-600/20 border border-emerald-400/35 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  title="Hemat Token (On-Demand): Sync seluruh log proyek ke tab LOG_AKTIVITAS Google Spreadsheet dengan anti-duplikat"
                >
                  {isSyncingToSheets ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  <span>{isSyncingToSheets ? 'Menyinkronkan ke Sheets...' : `Sync Log ke Sheets (${ACTIVITY_LOG_SHEET_TAB_NAME})`}</span>
                </button>
              </div>
            </div>

            {sheetSyncFeedback && (
              <div
                className={`p-3 rounded-xl border text-xs font-semibold flex flex-wrap items-center justify-between gap-2 ${
                  sheetSyncFeedback.type === 'success'
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                }`}
              >
                <div className="flex items-center gap-2">
                  {sheetSyncFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{sheetSyncFeedback.text}</span>
                </div>
                {sheetSyncFeedback.sheetUrl && (
                  <a
                    href={sheetSyncFeedback.sheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition shrink-0"
                  >
                    <span>Buka Spreadsheet</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* 3. Log Output */}
          {isLoading ? (
            <div className="glass-card p-12 rounded-2xl flex flex-col items-center justify-center text-center space-y-4 min-h-[300px]">
              <div className="w-8 h-8 border-3 border-amber-400 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-xs font-semibold text-slate-300">Menghubungkan ke database log aktivitas...</p>
            </div>
          ) : error ? (
            <div className="glass-card p-8 rounded-2xl flex flex-col items-center justify-center text-center text-rose-300 border-rose-500/20 bg-rose-500/5">
              <AlertTriangle className="w-8 h-8 text-rose-400 mb-2" />
              <p className="text-xs font-bold">{error}</p>
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="glass-card p-12 rounded-2xl text-center space-y-3 shadow-lg">
              <Clock className="w-10 h-10 text-slate-500 mx-auto" />
              <p className="text-xs font-bold text-slate-300 uppercase">Tidak Ada Log Aktivitas Ditemukan</p>
              <p className="text-[11px] text-slate-400 max-w-sm mx-auto">
                Belum ada aktivitas terekam yang cocok dengan filter saat ini.
              </p>
            </div>
          ) : (
            <div className="glass-card rounded-2xl shadow-xl overflow-hidden">
              {/* Scrollable Timeline Table view */}
              <div className="overflow-auto max-h-[calc(100vh-280px)] min-h-[480px] scrollbar-thin bg-slate-950/80">
                <table className="w-full border-collapse text-left text-xs text-slate-300">
                  <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-white/10 shadow-md">
                    <tr className="bg-white/5 border-b border-white/10 text-slate-400 font-extrabold uppercase text-[10px] tracking-wider">
                      <th className="py-3 px-4">Waktu</th>
                      <th className="py-3 px-4">Pengguna (Role)</th>
                      <th className="py-3 px-4">Tindakan</th>
                      <th className="py-3 px-4">Kode Lahan</th>
                      <th className="py-3 px-4">Rincian Aktivitas</th>
                      {projectFilter === 'all' && <th className="py-3 px-4">Proyek / Jalur</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredLogs.map((log) => {
                      const badge = getActionBadge(log.actionType);
                      return (
                        <tr key={log.id} className="hover:bg-white/2 transition-colors">
                          {/* Timestamp */}
                          <td className="py-3.5 px-4 whitespace-nowrap font-semibold font-mono text-slate-300 flex items-center gap-2">
                            <Calendar className="w-3.5 h-3.5 text-amber-400" />
                            {formatLogDate(log.timestamp)}
                          </td>

                          {/* User Email, Operator Name & Role */}
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <div className="p-1 bg-white/5 rounded-md text-slate-400 shrink-0">
                                  <User className="w-3 h-3" />
                                </div>
                                <span className="font-extrabold text-slate-200 truncate max-w-[180px] block uppercase text-[11px]" title={log.operatorName || log.userEmail}>
                                  {log.operatorName && log.operatorName !== 'unknown' ? log.operatorName : log.userEmail.split('@')[0]}
                                </span>
                              </div>
                              {log.operatorName && log.operatorName !== 'unknown' && (
                                <span className="text-[9px] text-slate-400 font-mono pl-6 truncate max-w-[180px] block" title={log.userEmail}>
                                  {log.userEmail}
                                </span>
                              )}
                              <span className={`text-[8px] px-1.5 py-0.5 rounded-md font-extrabold tracking-wider self-start uppercase mt-1 ${getRoleBadge(log.userRole)}`}>
                                {log.userRole || 'GUEST'}
                              </span>
                            </div>
                          </td>

                          {/* Action Type */}
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1 text-[9px] font-extrabold border px-2 py-0.5 rounded-full uppercase tracking-wider ${badge.bg}`}>
                              {badge.icon}
                              {badge.label}
                            </span>
                          </td>

                          {/* Record Code */}
                          <td className="py-3.5 px-4 whitespace-nowrap font-bold text-slate-100 font-mono">
                            {log.recordCode || '-'}
                          </td>

                          {/* Details */}
                          <td className="py-3.5 px-4 text-xs font-semibold text-slate-200 min-w-[280px] max-w-[420px] leading-relaxed">
                            {log.details}
                          </td>

                          {/* Project Name (if in all-project view) */}
                          {projectFilter === 'all' && (
                            <td className="py-3.5 px-4 text-[10px] font-bold text-amber-300 max-w-[150px] truncate" title={log.projectName}>
                              {log.projectName || '-'}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Footer stats */}
              <div className="bg-white/5 px-5 py-3 border-t border-white/10 flex justify-between items-center text-[10px] font-bold text-slate-400 uppercase tracking-wide">
                <span>Total Terekam: {filteredLogs.length} Aktivitas</span>
                <span>Riwayat Sinkron Secara Real-time</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
