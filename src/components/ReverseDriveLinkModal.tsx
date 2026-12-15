import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Search,
  RefreshCw,
  FolderOpen,
  ExternalLink,
  Eye,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  FileText,
  Image as ImageIcon,
  Loader2,
  FolderInput,
  KeyRound,
  RotateCw,
  ZoomIn,
  ZoomOut,
  Link2,
  Filter
} from 'lucide-react';
import { type LandRecord } from '../types';
import { buildSanitizedFileName, getCategoryForDocType } from '../lib/googleApi';
import {
  REVERSE_DRIVE_SLOT_OPTIONS,
  SLOT_OPTION_BY_FIELD,
  getOccupiedDbFields,
  scanOrphanDriveFilesForRecords,
  applyReverseDriveSyncBatch,
  type ParcelReverseScanResult,
  type ReverseScanSummary,
  type ScannedDriveFileItem
} from '../lib/reverseDriveSync';
import { fetchDriveKtpPreview, type DriveFilePreviewResult } from '../lib/ktpOcr';

interface ReverseDriveLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  records: LandRecord[];
  activeProjectName: string;
  uploadsFolderId: string;
  accessToken: string | null;
  initialDesa?: string;
  initialSpan?: string;
  onRequestGoogleAuth?: () => Promise<string | null>;
  onSaveUpdatedRecords: (newRecords: LandRecord[], logSummary: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const SLOT_GROUPS: Array<{
  title: string;
  items: typeof REVERSE_DRIVE_SLOT_OPTIONS[number][];
}> = [
  {
    title: 'Berkas Identitas & Kepemilikan (2. Berkas)',
    items: REVERSE_DRIVE_SLOT_OPTIONS.filter(o => o.group === 'Berkas Identitas & Kepemilikan')
  },
  {
    title: 'Dokumentasi & Foto (1. Dokumentasi)',
    items: REVERSE_DRIVE_SLOT_OPTIONS.filter(o => o.group === 'Dokumentasi & Foto')
  },
  {
    title: 'Tanda Tangan & Cap (3. Dokumen)',
    items: REVERSE_DRIVE_SLOT_OPTIONS.filter(o => o.group === 'Tanda Tangan & Cap')
  }
];

export default function ReverseDriveLinkModal({
  isOpen,
  onClose,
  records,
  activeProjectName,
  uploadsFolderId,
  accessToken,
  initialDesa = '',
  initialSpan = '',
  onRequestGoogleAuth,
  onSaveUpdatedRecords
}: ReverseDriveLinkModalProps) {
  const [selectedDesa, setSelectedDesa] = useState<string>(
    initialDesa && initialDesa !== '__ALL__' ? initialDesa.trim().toUpperCase() : 'ALL'
  );
  const [selectedSpan, setSelectedSpan] = useState<string>(
    initialSpan && initialSpan !== '__ALL__' ? initialSpan.trim().toUpperCase() : 'ALL'
  );
  // Strictly focus on parcels that still have empty DB link slots (default ON per Admin request)
  const [onlyEmptyDbSlots, setOnlyEmptyDbSlots] = useState<boolean>(true);
  // Option B: Rename & move mapped files into standard subfolders (default ON per Admin request)
  const [organizeInDrive, setOrganizeInDrive] = useState<boolean>(true);

  const [isScanning, setIsScanning] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; message: string } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);

  const [scanSummary, setScanSummary] = useState<ReverseScanSummary | null>(null);
  const [editableResults, setEditableResults] = useState<ParcelReverseScanResult[]>([]);
  const [filterMode, setFilterMode] = useState<'ALL' | 'READY' | 'MANUAL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Inline Quick-Preview Lightbox state (streams JPG/PNG/PDF directly from Google Drive)
  const [previewTarget, setPreviewTarget] = useState<{
    parcelLabel: string;
    file: ScannedDriveFileItem;
  } | null>(null);
  const [previewMedia, setPreviewMedia] = useState<DriveFilePreviewResult | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewRotate, setPreviewRotate] = useState(0);

  // Sync Desa/Span filters when modal opens
  useEffect(() => {
    if (isOpen) {
      setSelectedDesa(initialDesa && initialDesa !== '__ALL__' ? initialDesa.trim().toUpperCase() : 'ALL');
      setSelectedSpan(initialSpan && initialSpan !== '__ALL__' ? initialSpan.trim().toUpperCase() : 'ALL');
    }
  }, [isOpen, initialDesa, initialSpan]);

  // Clean up preview ObjectURL on change/unmount
  useEffect(() => {
    return () => {
      if (previewMedia?.shouldRevoke && previewMedia.imageUrl) {
        try { URL.revokeObjectURL(previewMedia.imageUrl); } catch {}
      }
    };
  }, [previewMedia]);

  const availableDesas = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (r.DESA && r.DESA.trim()) set.add(r.DESA.trim().toUpperCase());
    });
    return Array.from(set).sort();
  }, [records]);

  const availableSpans = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (selectedDesa !== 'ALL' && (r.DESA || '').trim().toUpperCase() !== selectedDesa) return;
      if (r.SPAN && r.SPAN.trim()) set.add(r.SPAN.trim().toUpperCase());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [records, selectedDesa]);

  const scopedRecords = useMemo(() => {
    return records.filter(r => {
      if (selectedDesa !== 'ALL' && (r.DESA || '').trim().toUpperCase() !== selectedDesa) return false;
      if (selectedSpan !== 'ALL' && (r.SPAN || '').trim().toUpperCase() !== selectedSpan) return false;
      if (onlyEmptyDbSlots) {
        const occupied = getOccupiedDbFields(r);
        if (occupied.size >= REVERSE_DRIVE_SLOT_OPTIONS.length) return false;
      }
      return true;
    });
  }, [records, selectedDesa, selectedSpan, onlyEmptyDbSlots]);

  const ensureValidToken = async (): Promise<string | null> => {
    if (accessToken && accessToken !== 'GUEST_BYPASS' && accessToken !== 'null') {
      return accessToken;
    }
    if (onRequestGoogleAuth) {
      return await onRequestGoogleAuth();
    }
    return null;
  };

  const handleStartScan = async () => {
    setFeedback(null);
    const token = await ensureValidToken();
    if (!token) {
      setFeedback({
        type: 'error',
        message: 'Sesi Google Drive belum aktif. Silakan klik Hubungkan Google terlebih dahulu.'
      });
      return;
    }
    if (scopedRecords.length === 0) {
      setFeedback({
        type: 'warning',
        message: 'Tidak ada bidang tanah yang cocok dengan filter Desa/Span saat ini.'
      });
      return;
    }

    setIsScanning(true);
    setProgress({ current: 0, total: scopedRecords.length, message: 'Memulai pemindaian isi folder Google Drive...' });

    try {
      const summary = await scanOrphanDriveFilesForRecords(
        token,
        uploadsFolderId,
        scopedRecords,
        (current, total, message) => setProgress({ current, total, message })
      );
      setScanSummary(summary);
      setEditableResults(summary.results);

      if (summary.results.length === 0) {
        setFeedback({
          type: 'success',
          message: `Pemindaian selesai (${summary.scannedParcels} bidang dicek, ${summary.parcelsWithFolder} punya folder). Semua file di Drive sudah tercatat di Database atau folder masih kosong!`
        });
      } else {
        setFeedback({
          type: 'success',
          message: `Ditemukan ${summary.totalOrphanFiles} file belum nempel di database pada ${summary.parcelsWithOrphanFiles} bidang (${summary.autoRecommendedCount} otomatis direkomendasikan). Silakan cek dropdown lalu klik Simpan.`
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal memindai isi folder Google Drive.'
      });
    } finally {
      setIsScanning(false);
      setProgress(null);
    }
  };

  const handleChangeFileCategory = (
    recordKey: string,
    fileId: string,
    nextField: keyof LandRecord | ''
  ) => {
    setEditableResults(prev =>
      prev.map(parcel => {
        if (parcel.recordKey !== recordKey) return parcel;
        return {
          ...parcel,
          unlinkedFiles: parcel.unlinkedFiles.map(f =>
            f.fileId === fileId ? { ...f, selectedField: nextField } : f
          )
        };
      })
    );
  };

  const handleResetAllRecommendations = () => {
    setEditableResults(prev =>
      prev.map(parcel => ({
        ...parcel,
        unlinkedFiles: parcel.unlinkedFiles.map(f => ({
          ...f,
          selectedField: f.recommendedField
        }))
      }))
    );
  };

  const handleClearAllSelections = () => {
    setEditableResults(prev =>
      prev.map(parcel => ({
        ...parcel,
        unlinkedFiles: parcel.unlinkedFiles.map(f => ({
          ...f,
          selectedField: ''
        }))
      }))
    );
  };

  const handleOpenPreview = async (parcel: ParcelReverseScanResult, file: ScannedDriveFileItem) => {
    const parcelLabel = `${parcel.record.DESA} · ${parcel.record.SPAN} · No.${parcel.record.NOBID} (${parcel.record.NAMA || '-'})`;
    setPreviewTarget({ parcelLabel, file });
    setPreviewZoom(1);
    setPreviewRotate(0);
    setPreviewError(null);
    setPreviewMedia(prev => {
      if (prev?.shouldRevoke && prev.imageUrl) {
        try { URL.revokeObjectURL(prev.imageUrl); } catch {}
      }
      return null;
    });

    const token = await ensureValidToken();
    if (!token) {
      setPreviewError('Sesi Google Drive tidak aktif.');
      return;
    }

    setIsLoadingPreview(true);
    try {
      const res = await fetchDriveKtpPreview(file.webViewLink, token);
      setPreviewMedia(res);
    } catch (err: any) {
      setPreviewError(err?.message || 'Gagal memuat pratinjau file dari Google Drive.');
    } finally {
      setIsLoadingPreview(false);
    }
  };

  // Detect duplicate target fields inside the same parcel & compute summary counts
  const selectionStats = useMemo(() => {
    let selectedFilesCount = 0;
    let selectedParcelsCount = 0;
    let duplicateConflicts = 0;
    const duplicateKeySet = new Set<string>(); // `${recordKey}::${field}`

    for (const parcel of editableResults) {
      const counts = new Map<string, number>();
      let parcelHasMapped = false;
      for (const f of parcel.unlinkedFiles) {
        if (!f.selectedField) continue;
        selectedFilesCount++;
        parcelHasMapped = true;
        const c = (counts.get(f.selectedField) || 0) + 1;
        counts.set(f.selectedField, c);
      }
      if (parcelHasMapped) selectedParcelsCount++;
      counts.forEach((c, field) => {
        if (c > 1) {
          duplicateConflicts++;
          duplicateKeySet.add(`${parcel.recordKey}::${field}`);
        }
      });
    }

    return { selectedFilesCount, selectedParcelsCount, duplicateConflicts, duplicateKeySet };
  }, [editableResults]);

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return editableResults.filter(parcel => {
      if (filterMode === 'READY' && !parcel.unlinkedFiles.some(f => Boolean(f.selectedField))) {
        return false;
      }
      if (filterMode === 'MANUAL' && !parcel.unlinkedFiles.some(f => f.confidence === 'manual' && !f.selectedField)) {
        return false;
      }
      if (q) {
        const hay = `${parcel.record.CODE} ${parcel.record.DESA} ${parcel.record.SPAN} ${parcel.record.NOBID} ${parcel.record.NAMA} ${parcel.unlinkedFiles.map(f => f.name).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [editableResults, filterMode, searchQuery]);

  const handleApplyAndSave = async () => {
    if (selectionStats.selectedFilesCount === 0) return;
    if (selectionStats.duplicateConflicts > 0) {
      setFeedback({
        type: 'error',
        message: `Masih ada ${selectionStats.duplicateConflicts} kategori ganda dalam bidang yang sama (ditandai merah). Mohon pilih kategori berbeda atau pilih "Abaikan" pada salah satunya.`
      });
      return;
    }

    const token = await ensureValidToken();
    if (!token) {
      setFeedback({
        type: 'error',
        message: 'Sesi Google Drive kedaluwarsa. Klik Hubungkan Google terlebih dahulu.'
      });
      return;
    }

    setIsApplying(true);
    setFeedback(null);
    setProgress({ current: 0, total: selectionStats.selectedFilesCount, message: 'Memulai proses penempelan link ke Database...' });

    try {
      const applyRes = await applyReverseDriveSyncBatch({
        accessToken: token,
        uploadsFolderId,
        allRecords: records,
        scanResults: editableResults,
        organizeInDrive,
        onProgress: (current, total, message) => setProgress({ current, total, message })
      });

      const logSummary = `Reverse Sync Drive (${selectedDesa === 'ALL' ? 'Semua Desa' : selectedDesa}): ${applyRes.attachedLinksCount} link ditempel pada ${applyRes.updatedParcelsCount} bidang${
        organizeInDrive ? ` (${applyRes.organizedFilesCount} file dirapikan & direname di Drive)` : ''
      }.`;

      setProgress({
        current: selectionStats.selectedFilesCount,
        total: selectionStats.selectedFilesCount,
        message: 'Menyimpan pembaruan ke Google Sheets & Firestore Cache...'
      });

      await onSaveUpdatedRecords(applyRes.updatedFullRecords, logSummary);

      // Remove already-applied files from the live list so Admin immediately sees what remains
      setEditableResults(prev =>
        prev
          .map(parcel => ({
            ...parcel,
            unlinkedFiles: parcel.unlinkedFiles.filter(f => !f.selectedField)
          }))
          .filter(parcel => parcel.unlinkedFiles.length > 0)
      );

      setFeedback({
        type: applyRes.failedFiles.length > 0 ? 'warning' : 'success',
        message:
          `Berhasil menempelkan ${applyRes.attachedLinksCount} link pada ${applyRes.updatedParcelsCount} bidang ke Database!` +
          (organizeInDrive ? ` (${applyRes.organizedFilesCount} file dirapikan & direname ke subfolder standar${applyRes.archivedOldCount > 0 ? `, ${applyRes.archivedOldCount} file lama diarsipkan ke 5. Arsip` : ''}).` : '') +
          (applyRes.failedFiles.length > 0 ? ` Catatan: ${applyRes.failedFiles.slice(0, 2).join('; ')}` : '')
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal menerapkan Reverse Sync ke Database.'
      });
    } finally {
      setIsApplying(false);
      setProgress(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[110] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-fadeIn">
      <div className="w-full max-w-6xl max-h-[94vh] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-white/15 shadow-2xl flex flex-col overflow-hidden">
        {/* HEADER */}
        <div className="px-5 py-4 bg-gradient-to-r from-indigo-700 via-sky-700 to-teal-700 text-white-keep flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Link2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-extrabold tracking-tight">
                  Reverse Sync: Tarik &amp; Petakan Link File Drive → Database
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black uppercase">
                  Khusus Admin
                </span>
              </div>
              <p className="text-[11px] text-sky-100 mt-0.5 truncate">
                Proyek: <strong>{activeProjectName}</strong> · Memindai file yang langsung diunggah ke folder Drive tapi belum nempel di database.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isScanning || isApplying}
            className="p-2 rounded-xl hover:bg-white/15 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* FILTER & SCAN CONTROLS */}
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-white/10 space-y-3 shrink-0">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[170px] flex-1 sm:flex-none">
              <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                Filter Desa
              </label>
              <select
                value={selectedDesa}
                disabled={isScanning || isApplying}
                onChange={e => {
                  setSelectedDesa(e.target.value);
                  setSelectedSpan('ALL');
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold"
              >
                <option value="ALL">Semua Desa ({availableDesas.length})</option>
                {availableDesas.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            <div className="min-w-[160px] flex-1 sm:flex-none">
              <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                Filter Span
              </label>
              <select
                value={selectedSpan}
                disabled={isScanning || isApplying}
                onChange={e => setSelectedSpan(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold"
              >
                <option value="ALL">Semua Span ({availableSpans.length})</option>
                {availableSpans.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 ml-auto">
              {(!accessToken || accessToken === 'GUEST_BYPASS') && onRequestGoogleAuth && (
                <button
                  type="button"
                  onClick={() => void onRequestGoogleAuth()}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Hubungkan Google Drive</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleStartScan}
                disabled={isScanning || isApplying}
                className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white-keep text-xs font-extrabold flex items-center gap-2 shadow-md cursor-pointer disabled:opacity-50 active:scale-95 transition-all"
              >
                {isScanning ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
                <span>
                  {isScanning ? 'Memindai Folder Drive...' : `Scan Isi Folder Drive (${scopedRecords.length} Bidang)`}
                </span>
              </button>
            </div>
          </div>

          {/* Options Checkboxes */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-slate-800 dark:text-slate-200 font-semibold">
              <input
                type="checkbox"
                checked={onlyEmptyDbSlots}
                disabled={isScanning || isApplying}
                onChange={e => setOnlyEmptyDbSlots(e.target.checked)}
                className="rounded border-slate-400 text-sky-600 focus:ring-sky-500"
              />
              <span>Hanya bidang yang masih punya kolom berkas kosong di DB</span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-emerald-900 dark:text-emerald-300 font-bold bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-2.5 py-1 rounded-lg">
              <input
                type="checkbox"
                checked={organizeInDrive}
                disabled={isApplying}
                onChange={e => setOrganizeInDrive(e.target.checked)}
                className="rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
              />
              <FolderInput className="w-3.5 h-3.5 shrink-0" />
              <span>Sekalian rename &amp; pindahkan ke subfolder standar (1. Dokumentasi / 2. Berkas / 3. Dokumen)</span>
            </label>
          </div>

          {/* Live Progress Bar */}
          {progress && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-sky-800 dark:text-sky-300">
                <span className="truncate pr-2">{progress.message}</span>
                <span className="font-mono shrink-0">
                  {progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-200"
                  style={{
                    width: `${progress.total > 0 ? Math.max(4, Math.round((progress.current / progress.total) * 100)) : 8}%`
                  }}
                />
              </div>
            </div>
          )}

          {/* Feedback Banner */}
          {feedback && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-200'
                  : feedback.type === 'warning'
                  ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/35 text-amber-900 dark:text-amber-200'
                  : 'bg-rose-50 dark:bg-rose-500/15 border-rose-300 dark:border-rose-500/35 text-rose-900 dark:text-rose-200'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{feedback.message}</span>
            </div>
          )}
        </div>

        {/* RESULTS TOOLBAR (shown once scanned) */}
        {scanSummary && (
          <div className="px-5 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
              {[
                { id: 'ALL', label: `Semua Bidang (${editableResults.length})` },
                {
                  id: 'READY',
                  label: `Siap Simpan (${editableResults.filter(p => p.unlinkedFiles.some(f => Boolean(f.selectedField))).length})`
                },
                {
                  id: 'MANUAL',
                  label: `Perlu Pilih Manual (${editableResults.filter(p => p.unlinkedFiles.some(f => f.confidence === 'manual' && !f.selectedField)).length})`
                }
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id as any)}
                  className={`px-2.5 py-1 rounded-lg font-bold text-[11px] cursor-pointer transition-all ${
                    filterMode === tab.id
                      ? 'bg-sky-600 text-white-keep shadow-xs'
                      : 'bg-slate-100 dark:bg-white/10 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/15'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Cari nama pemilik / no. bidang / nama file..."
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs w-56 sm:w-64"
                />
              </div>

              <button
                type="button"
                onClick={handleResetAllRecommendations}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 text-[11px] font-bold cursor-pointer"
                title="Kembalikan seluruh dropdown ke hasil rekomendasi otomatis"
              >
                Pakai Rekomendasi
              </button>
              <button
                type="button"
                onClick={handleClearAllSelections}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/10 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-white/15 text-[11px] font-bold cursor-pointer"
                title="Kosongkan semua pilihan dropdown"
              >
                Kosongkan Semua
              </button>
            </div>
          </div>
        )}

        {/* SCROLLABLE BODY */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 bg-slate-100/70 dark:bg-slate-950/40 scrollbar-thin">
          {!scanSummary ? (
            <div className="max-w-xl mx-auto text-center py-12 px-4 space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-sky-100 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 flex items-center justify-center mx-auto">
                <Sparkles className="w-7 h-7" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                Siap Memindai File Yatiman di Google Drive
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Pilih <strong>Desa / Span</strong> di atas lalu klik <strong>Scan Isi Folder Drive</strong>. Sistem akan mencari file yang diunggah langsung oleh tim lapangan ke folder Drive tetapi belum masuk ke database (subfolder <code className="font-mono font-bold">5. Arsip</code> otomatis dilewati), memberi rekomendasi kategori otomatis, dan opsional langsung merapikan nama &amp; subfolder-nya.
              </p>
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-500 dark:text-slate-400">
              Tidak ada file belum terpasang yang cocok dengan filter saat ini.
            </div>
          ) : (
            filteredResults.map(parcel => {
              const occupiedDb = getOccupiedDbFields(parcel.record);
              const mappedCount = parcel.unlinkedFiles.filter(f => Boolean(f.selectedField)).length;

              return (
                <div
                  key={parcel.recordKey}
                  className="rounded-2xl border border-slate-200 dark:border-white/15 bg-white dark:bg-slate-900 shadow-sm overflow-hidden"
                >
                  {/* Parcel Header */}
                  <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-950 border border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/35 font-mono text-xs font-extrabold">
                        No. {parcel.record.NOBID || '-'}
                      </span>
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                        {parcel.record.NAMA || 'Tanpa Nama'}
                      </span>
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">
                        {parcel.record.DESA} · {parcel.record.SPAN}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30">
                        {parcel.unlinkedFiles.length} file belum di DB
                      </span>
                      {parcel.alreadyLinkedCount > 0 && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-300">
                          {parcel.alreadyLinkedCount} sudah di DB
                        </span>
                      )}
                      {mappedCount > 0 && (
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/35">
                          ✓ {mappedCount} siap tempel
                        </span>
                      )}
                    </div>

                    <a
                      href={`https://drive.google.com/drive/folders/${parcel.parcelFolderId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                      className="text-[11px] font-bold text-sky-700 dark:text-sky-300 hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Buka Folder Drive</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Unlinked Files Rows */}
                  <div className="divide-y divide-slate-100 dark:divide-white/10">
                    {parcel.unlinkedFiles.map(file => {
                      const isImg =
                        (file.mimeType || '').startsWith('image/') ||
                        /\.(jpg|jpeg|png|webp)$/i.test(file.name);
                      const selectedOpt = file.selectedField
                        ? SLOT_OPTION_BY_FIELD.get(file.selectedField)
                        : undefined;
                      const isDuplicate =
                        Boolean(file.selectedField) &&
                        selectionStats.duplicateKeySet.has(`${parcel.recordKey}::${file.selectedField}`);
                      const isOverwritingDb =
                        Boolean(file.selectedField) && occupiedDb.has(file.selectedField);

                      // Preview target name if Option B (organizeInDrive) is active
                      let targetOrganizePreview = '';
                      if (organizeInDrive && selectedOpt) {
                        const ext = (file.name.split('.').pop() || '').toLowerCase() || (isImg ? 'jpg' : 'pdf');
                        const targetSub = getCategoryForDocType(selectedOpt.docType);
                        const finalTag =
                          selectedOpt.docType === 'Peralihan_Hak'
                            ? `Peralihan_${(parcel.record.JENIS_PERALIHAN_HAK || 'HAK').replace(/[\s\/\\?%*:|"<>-]/g, '_')}`
                            : selectedOpt.docType;
                        const newName = buildSanitizedFileName(finalTag, parcel.record, ext);
                        targetOrganizePreview = `${targetSub} / ${newName}`;
                      }

                      return (
                        <div
                          key={file.fileId}
                          className={`px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
                            isDuplicate
                              ? 'bg-rose-50/80 dark:bg-rose-500/10'
                              : file.selectedField
                              ? 'bg-emerald-50/35 dark:bg-emerald-500/5'
                              : 'bg-white dark:bg-slate-900'
                          }`}
                        >
                          {/* File Info */}
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            <div
                              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                                isImg
                                  ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
                                  : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
                              }`}
                            >
                              {isImg ? <ImageIcon className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-extrabold text-slate-900 dark:text-white break-all">
                                  {file.name}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300">
                                  {formatBytes(file.size)}
                                </span>
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300">
                                  📁 {file.currentSubfolderName}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                                    file.confidence === 'high'
                                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                                      : file.confidence === 'medium'
                                      ? 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                                      : file.confidence === 'skip'
                                      ? 'bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-400'
                                      : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300'
                                  }`}
                                >
                                  {file.confidence === 'high'
                                    ? 'Auto-Cocok'
                                    : file.confidence === 'medium'
                                    ? 'Rekomendasi'
                                    : file.confidence === 'skip'
                                    ? 'Dilewati'
                                    : 'Pilih Manual'}
                                </span>
                                <span className="text-slate-600 dark:text-slate-400">{file.reason}</span>
                              </div>

                              {targetOrganizePreview && (
                                <p className="text-[10px] font-mono text-emerald-800 dark:text-emerald-300 truncate">
                                  → Rapikan ke: <strong>{targetOrganizePreview}</strong>
                                </p>
                              )}

                              {isDuplicate && (
                                <p className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                                  ⚠ Kategori ini dipilih oleh lebih dari 1 file di bidang ini — ubah salah satu atau pilih Abaikan.
                                </p>
                              )}
                              {!isDuplicate && isOverwritingDb && (
                                <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                                  ⚠ Kolom ini sudah punya link di DB — jika disimpan, link lama akan diganti (dan file lama diarsipkan ke 5. Arsip).
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Preview + Category Dropdown */}
                          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleOpenPreview(parcel, file)}
                              className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-sky-100 dark:bg-white/10 dark:hover:bg-sky-500/20 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-white/15 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                              title="Intip isi file langsung dari Google Drive tanpa pindah tab"
                            >
                              <Eye className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                              <span>Intip</span>
                            </button>

                            <a
                              href={file.webViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              referrerPolicy="no-referrer"
                              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/15 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-white/15"
                              title="Buka file di tab Google Drive"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>

                            <select
                              value={file.selectedField}
                              disabled={isApplying}
                              onChange={e =>
                                handleChangeFileCategory(
                                  parcel.recordKey,
                                  file.fileId,
                                  e.target.value as keyof LandRecord | ''
                                )
                              }
                              className={`min-w-[230px] max-w-[280px] px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer ${
                                isDuplicate
                                  ? 'border-rose-500 bg-rose-50 text-rose-900 dark:bg-rose-950 dark:text-rose-200'
                                  : file.selectedField
                                  ? 'border-emerald-400 bg-emerald-50 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200'
                                  : 'border-slate-300 bg-white text-slate-800 dark:bg-slate-950 dark:text-slate-200 dark:border-white/15'
                              }`}
                            >
                              <option value="">-- Abaikan / Lewati --</option>
                              {SLOT_GROUPS.map(grp => (
                                <optgroup key={grp.title} label={grp.title}>
                                  {grp.items.map(opt => {
                                    const alreadyFilled = occupiedDb.has(opt.field);
                                    return (
                                      <option key={opt.field} value={opt.field}>
                                        {opt.label}
                                        {alreadyFilled ? ' [Sudah Terisi di DB]' : ''}
                                      </option>
                                    );
                                  })}
                                </optgroup>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* STICKY FOOTER */}
        <div className="px-5 py-3.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-700 dark:text-slate-300">
            {selectionStats.selectedFilesCount > 0 ? (
              <span>
                Siap menempelkan <strong className="text-emerald-700 dark:text-emerald-300">{selectionStats.selectedFilesCount} link</strong> pada{' '}
                <strong>{selectionStats.selectedParcelsCount} bidang</strong>
                {organizeInDrive ? ' (+ rename & rapikan ke subfolder standar)' : ' (tanpa ubah file di Drive)'}.
              </span>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">
                Pilih kategori pada minimal 1 file untuk menempelkan link ke Database.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/15 text-slate-800 dark:text-slate-200 text-xs font-bold cursor-pointer disabled:opacity-40"
            >
              Tutup
            </button>
            <button
              type="button"
              onClick={handleApplyAndSave}
              disabled={
                isApplying ||
                isScanning ||
                selectionStats.selectedFilesCount === 0 ||
                selectionStats.duplicateConflicts > 0
              }
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white-keep text-xs font-extrabold flex items-center gap-2 shadow-md cursor-pointer disabled:opacity-40 active:scale-95 transition-all"
            >
              {isApplying ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>
                {isApplying
                  ? 'Menyimpan ke Drive & Database...'
                  : `Terapkan & Simpan ${selectionStats.selectedFilesCount} Link ke Database`}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* QUICK INLINE FILE PREVIEW LIGHTBOX */}
      {previewTarget && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewTarget(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-white/15 shadow-2xl flex flex-col overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-slate-900 text-white-keep flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-extrabold truncate">{previewTarget.file.name}</p>
                <p className="text-[10px] text-slate-300 truncate">{previewTarget.parcelLabel}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewZoom(z => Math.max(1, Number((z - 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                  title="Perkecil"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-mono font-bold px-1">{Math.round(previewZoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setPreviewZoom(z => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                  title="Perbesar"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewRotate(r => (r + 90) % 360)}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                  title="Putar 90°"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
                <a
                  href={previewTarget.file.webViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Drive</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewTarget(null)}
                  className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-[360px] max-h-[75vh] overflow-auto bg-slate-950 flex items-center justify-center p-4">
              {isLoadingPreview ? (
                <div className="flex flex-col items-center gap-2 text-slate-300">
                  <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
                  <span className="text-xs font-semibold">Memuat pratinjau dari Google Drive...</span>
                </div>
              ) : previewError ? (
                <div className="text-center space-y-2 max-w-sm">
                  <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                  <p className="text-xs text-rose-200">{previewError}</p>
                  <a
                    href={previewTarget.file.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white-keep text-xs font-bold"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Buka Langsung di Google Drive</span>
                  </a>
                </div>
              ) : previewMedia?.imageUrl ? (
                <div style={{ width: `${Math.round(previewZoom * 100)}%`, minWidth: '100%' }} className="flex justify-center">
                  <img
                    src={previewMedia.imageUrl}
                    alt={previewTarget.file.name}
                    style={{ transform: `rotate(${previewRotate}deg)` }}
                    className="max-h-[68vh] w-auto object-contain rounded-lg transition-transform duration-200"
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
