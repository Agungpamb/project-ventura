import React, { useState, useMemo, useEffect } from 'react';
import {
  FolderSync,
  FolderPlus,
  FolderInput,
  CheckCircle2,
  AlertTriangle,
  X,
  RefreshCw,
  ExternalLink,
  Search,
  ShieldCheck,
  FolderOpen,
  ArrowRight,
  Sparkles,
  Check,
  FileWarning,
  GitMerge,
  CheckSquare,
  Square,
  KeyRound,
  MapPin,
  Eye,
  Scissors,
  Loader2,
  RotateCw,
  ZoomIn,
  ZoomOut,
  FileText
} from 'lucide-react';
import { type LandRecord } from '../types';
import { getRecordUniqueKey } from '../lib/parcelManagement';
import {
  auditProjectDriveFolders,
  executeUnifiedDriveFolderWorkflow,
  executeBatchMoveParcelFolders,
  buildSanitizedParcelFolderName,
  extractDriveFolderId,
  normalizeDesaFolderKey,
  normalizeSpanFolderKey,
  type ParcelFolderAuditItem,
  type ParcelFolderAuditStatus
} from '../lib/googleApi';
import {
  findDuplicateDriveFolderIdGroups,
  inspectFoldersForRecovery,
  executeMixedFolderSeparation,
  type FolderRecoveryGroup,
  type FolderFileInspectionItem,
  type RecoverySlotField
} from '../lib/driveFolderRecovery';
import { REVERSE_DRIVE_SLOT_OPTIONS } from '../lib/reverseDriveSync';
import { fetchDriveKtpPreview, type DriveFilePreviewResult } from '../lib/ktpOcr';

interface DriveFolderSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  records: LandRecord[];
  activeProjectName: string;
  uploadsFolderId: string;
  accessToken: string | null;
  initialDesa?: string;
  initialSpan?: string;
  initialSelectedCodes?: string[];
  initialOpenMovePanel?: boolean;
  onRequestGoogleAuth?: () => Promise<string | null>;
  onSaveUpdatedRecords: (newRecords: LandRecord[], logSummary: string) => Promise<void>;
}

export default function DriveFolderSyncModal({
  isOpen,
  onClose,
  records,
  activeProjectName,
  uploadsFolderId,
  accessToken,
  initialDesa = '',
  initialSpan = '',
  initialSelectedCodes,
  initialOpenMovePanel = false,
  onRequestGoogleAuth,
  onSaveUpdatedRecords
}: DriveFolderSyncModalProps) {
  const hasExplicitInitialSelection = Boolean(initialSelectedCodes && initialSelectedCodes.length > 0);
  const [selectedDesa, setSelectedDesa] = useState<string>(
    hasExplicitInitialSelection ? 'ALL' : (initialDesa && initialDesa !== '__ALL__' ? initialDesa : 'ALL')
  );
  const [selectedSpan, setSelectedSpan] = useState<string>(
    hasExplicitInitialSelection ? 'ALL' : (initialSpan || 'ALL')
  );
  const [createSubfolders, setCreateSubfolders] = useState<boolean>(true);
  // Default 'ID' because the spreadsheet column DRIVE_FOLDER_ID typically stores the raw Folder ID (e.g. 1h1iZXUpLNP8sGXcjei6Ij3hGb1I5RSJV)
  const [linkFormat, setLinkFormat] = useState<'URL' | 'ID'>('ID');

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progressInfo, setProgressInfo] = useState<{ current: number; total: number; message: string } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);

  // Audit states
  const [auditItems, setAuditItems] = useState<ParcelFolderAuditItem[] | null>(null);
  const [auditFilter, setAuditFilter] = useState<'ALL' | 'ISSUE_ONLY' | ParcelFolderAuditStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Admin-only Move Folder panel state
  const [showMovePanel, setShowMovePanel] = useState<boolean>(initialOpenMovePanel);
  const [moveMode, setMoveMode] = useState<'FOLLOW_DB' | 'EXPLICIT_TARGET'>('FOLLOW_DB');
  const [moveTargetDesa, setMoveTargetDesa] = useState<string>('');
  const [moveCustomDesa, setMoveCustomDesa] = useState<string>('');
  const [moveTargetSpan, setMoveTargetSpan] = useState<string>('__KEEP_RECORD_SPAN__');
  const [moveCustomSpan, setMoveCustomSpan] = useState<string>('');
  const [moveUpdateDbFields, setMoveUpdateDbFields] = useState<boolean>(true);

  // Admin-only Duplicate ID & Mixed Files Recovery panel state
  const [showRecoveryPanel, setShowRecoveryPanel] = useState<boolean>(false);
  const [recoveryPlans, setRecoveryPlans] = useState<FolderRecoveryGroup[] | null>(null);
  const [recoveryTargetParcelKey, setRecoveryTargetParcelKey] = useState<string>('');
  const [recoveryCustomFolderInput, setRecoveryCustomFolderInput] = useState<string>('');
  const [renameMovedFilesToTarget, setRenameMovedFilesToTarget] = useState<boolean>(true);

  // Inline File Preview Lightbox state for Recovery Inspection
  const [recoveryPreviewFile, setRecoveryPreviewFile] = useState<FolderFileInspectionItem | null>(null);
  const [recoveryPreviewMedia, setRecoveryPreviewMedia] = useState<DriveFilePreviewResult | null>(null);
  const [isLoadingRecoveryPreview, setIsLoadingRecoveryPreview] = useState<boolean>(false);
  const [recoveryPreviewError, setRecoveryPreviewError] = useState<string | null>(null);
  const [recoveryPreviewZoom, setRecoveryPreviewZoom] = useState<number>(1);
  const [recoveryPreviewRotate, setRecoveryPreviewRotate] = useState<number>(0);

  useEffect(() => {
    return () => {
      if (recoveryPreviewMedia?.shouldRevoke && recoveryPreviewMedia.imageUrl) {
        try { URL.revokeObjectURL(recoveryPreviewMedia.imageUrl); } catch {}
      }
    };
  }, [recoveryPreviewMedia]);

  // Instant 0-API detection of duplicate/shared DRIVE_FOLDER_ID across all project records
  const duplicateIdGroups = useMemo(() => findDuplicateDriveFolderIdGroups(records), [records]);
  const duplicateFolderIdSet = useMemo(
    () => new Set<string>(duplicateIdGroups.map(g => g.folderId)),
    [duplicateIdGroups]
  );

  // Checkbox selection state (stores record key from getRecordUniqueKey)
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(() => {
    if (initialSelectedCodes && initialSelectedCodes.length > 0) {
      return new Set<string>(initialSelectedCodes);
    }
    return new Set<string>();
  });

  const getRecordKey = (r: LandRecord): string => {
    return getRecordUniqueKey(r);
  };

  // Extract unique Desas
  const availableDesas = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (r.DESA && r.DESA.trim()) set.add(r.DESA.trim().toUpperCase());
    });
    return Array.from(set).sort();
  }, [records]);

  // Extract unique Spans for selected Desa
  const availableSpans = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (selectedDesa !== 'ALL' && (r.DESA || '').trim().toUpperCase() !== selectedDesa) return;
      if (r.SPAN && r.SPAN.trim()) set.add(r.SPAN.trim().toUpperCase());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [records, selectedDesa]);

  // Extract unique Spans across target Desa for the Move Folder panel
  const moveTargetDesaSpans = useMemo(() => {
    const resolvedDesa = moveTargetDesa === '__CUSTOM__' ? moveCustomDesa.trim().toUpperCase() : moveTargetDesa.trim().toUpperCase();
    const set = new Set<string>();
    records.forEach(r => {
      if (resolvedDesa && (r.DESA || '').trim().toUpperCase() !== resolvedDesa) return;
      if (r.SPAN && r.SPAN.trim()) set.add(r.SPAN.trim().toUpperCase());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [records, moveTargetDesa, moveCustomDesa]);

  // Filtered records based on selected Desa & Span
  const scopedRecords = useMemo(() => {
    return records.filter(r => {
      if (selectedDesa !== 'ALL' && (r.DESA || '').trim().toUpperCase() !== selectedDesa) return false;
      if (selectedSpan !== 'ALL' && (r.SPAN || '').trim().toUpperCase() !== selectedSpan) return false;
      return true;
    });
  }, [records, selectedDesa, selectedSpan]);

  // Default-select records in scope when Desa/Span changes (unless opened with explicit selection from Daftar Nominatif)
  const [consumedInitialSelection, setConsumedInitialSelection] = useState<boolean>(false);
  useEffect(() => {
    if (hasExplicitInitialSelection && !consumedInitialSelection) {
      setSelectedCodes(new Set<string>(initialSelectedCodes));
      setConsumedInitialSelection(true);
      return;
    }
    const initialSet = new Set<string>();
    scopedRecords.forEach(r => {
      initialSet.add(getRecordKey(r));
    });
    setSelectedCodes(initialSet);
  }, [selectedDesa, selectedSpan, scopedRecords.length]);

  // Selected LandRecord objects for the Move Folder preview
  const selectedRecordsPreview = useMemo(() => {
    return records.filter(r => selectedCodes.has(getRecordKey(r)));
  }, [records, selectedCodes]);

  // Build display rows: if auditItems is available, use auditItems; otherwise build pre-audit rows from scopedRecords
  const displayItems: ParcelFolderAuditItem[] = useMemo(() => {
    if (auditItems) return auditItems;
    return scopedRecords.map(r => {
      const rawDb = (r.DRIVE_FOLDER_ID || '').trim();
      const cleanId = rawDb ? extractDriveFolderId(rawDb) : '';
      const expectedFolderName = buildSanitizedParcelFolderName(r);
      return {
        record: r,
        code: getRecordKey(r),
        desa: r.DESA || '-',
        span: r.SPAN || '-',
        nobid: r.NOBID || '-',
        nama: r.NAMA || '-',
        expectedFolderName,
        currentDriveFolderId: cleanId,
        currentDriveFolderName: cleanId ? `ID DB: ${cleanId}` : '(Belum Ada ID Folder di DB)',
        duplicateFolderIds: [],
        duplicateFolderNames: [],
        dbFolderValue: rawDb,
        status: cleanId ? 'SYNCED' : 'MISSING_FOLDER',
        reason: cleanId
          ? 'Sudah ada ID Folder di DB. Klik "1. Cek & Pindai Struktur Drive" atau langsung "2. Proses Batch Terpilih" untuk memverifikasi nama & duplikat.'
          : 'Belum ada ID Folder di DB. Siap dicek struktur Desa/Span & dibuatkan otomatis.'
      };
    });
  }, [auditItems, scopedRecords]);

  // Count how many records in scope already have DRIVE_FOLDER_ID vs empty
  const scopeStats = useMemo(() => {
    let filledCount = 0;
    let emptyCount = 0;
    scopedRecords.forEach(r => {
      if ((r.DRIVE_FOLDER_ID || '').trim() !== '') {
        filledCount++;
      } else {
        emptyCount++;
      }
    });
    return {
      total: scopedRecords.length,
      filledCount,
      emptyCount
    };
  }, [scopedRecords]);

  // Summary counts for Audit results
  const auditSummary = useMemo(() => {
    const source = auditItems || displayItems;
    const counts = {
      total: source.length,
      SYNCED: 0,
      WRONG_LOCATION: 0,
      NAME_MISMATCH: 0,
      DUPLICATE_FOLDERS: 0,
      MISSING_DB_LINK: 0,
      MISSING_FOLDER: 0,
      BROKEN_LINK: 0,
      issueTotal: 0
    };
    source.forEach(item => {
      counts[item.status] = (counts[item.status] || 0) + 1;
      if (item.status !== 'SYNCED') {
        counts.issueTotal++;
      }
    });
    return counts;
  }, [auditItems, displayItems]);

  const filteredDisplayItems = useMemo(() => {
    return displayItems.filter(item => {
      if (auditFilter === 'ISSUE_ONLY') {
        if (item.status === 'SYNCED') return false;
      } else if (auditFilter !== 'ALL') {
        if (item.status !== auditFilter) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          item.expectedFolderName.toLowerCase().includes(q) ||
          item.currentDriveFolderName.toLowerCase().includes(q) ||
          item.nama.toLowerCase().includes(q) ||
          item.nobid.toLowerCase().includes(q) ||
          item.desa.toLowerCase().includes(q) ||
          item.span.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [displayItems, auditFilter, searchQuery]);

  if (!isOpen) return null;

  const toggleRowSelection = (item: ParcelFolderAuditItem) => {
    const key = getRecordKey(item.record);
    setSelectedCodes(prev => {
      const next = new Set<string>(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    setSelectedCodes(prev => {
      const next = new Set<string>(prev);
      filteredDisplayItems.forEach(item => {
        next.add(getRecordKey(item.record));
      });
      return next;
    });
  };

  const handleDeselectAllFiltered = () => {
    setSelectedCodes(prev => {
      const next = new Set<string>(prev);
      filteredDisplayItems.forEach(item => {
        next.delete(getRecordKey(item.record));
      });
      return next;
    });
  };

  const handleSelectActionableOnly = () => {
    const next = new Set<string>();
    displayItems.forEach(item => {
      if (item.status !== 'SYNCED') {
        next.add(getRecordKey(item.record));
      }
    });
    setSelectedCodes(next);
  };

  const handleSelectEmptyDbOnly = () => {
    const next = new Set<string>();
    scopedRecords.forEach(r => {
      if (!(r.DRIVE_FOLDER_ID || '').trim()) {
        next.add(getRecordKey(r));
      }
    });
    setSelectedCodes(next);
  };

  const allFilteredSelected =
    filteredDisplayItems.length > 0 &&
    filteredDisplayItems.every(item => selectedCodes.has(getRecordKey(item.record)));

  const ensureValidGoogleToken = async (forceRefresh = false): Promise<string | null> => {
    let validToken = forceRefresh ? null : accessToken;
    if (!validToken || validToken === 'GUEST_BYPASS' || validToken === 'IFRAME_OPERATOR_BYPASS' || validToken === 'null') {
      if (onRequestGoogleAuth) {
        validToken = await onRequestGoogleAuth();
      }
    }
    if (!validToken || validToken === 'GUEST_BYPASS' || validToken === 'IFRAME_OPERATOR_BYPASS' || validToken === 'null') {
      setFeedback({
        type: 'error',
        message: 'Fitur ini memerlukan koneksi Google Drive aktif. Pastikan Anda membuka aplikasi di tab browser utama dan login menggunakan akun Google Admin.'
      });
      return null;
    }
    return validToken;
  };

  // Step 1 Button: Scan & Audit folders in Google Drive vs Database
  const handleRunFolderAudit = async (customToken?: string) => {
    setFeedback(null);
    if (scopedRecords.length === 0) {
      setFeedback({
        type: 'warning',
        message: 'Tidak ada data bidang pada cakupan filter Desa/Span yang dipilih.'
      });
      return;
    }

    const token = customToken || (await ensureValidGoogleToken());
    if (!token) return;

    setIsProcessing(true);
    setProgressInfo({
      current: 0,
      total: scopedRecords.length,
      message: 'Mengecek ID Folder di DB, memindai struktur Desa/Span, & mendeteksi duplikat...'
    });

    try {
      const results = await auditProjectDriveFolders(token, uploadsFolderId, scopedRecords, (current, total, message) => {
        setProgressInfo({ current, total, message });
      });
      setAuditItems(results);

      const wrongLocationCount = results.filter(r => r.status === 'WRONG_LOCATION').length;
      const mismatchCount = results.filter(r => r.status === 'NAME_MISMATCH').length;
      const duplicateCount = results.filter(r => r.status === 'DUPLICATE_FOLDERS').length;
      const missingLinkCount = results.filter(r => r.status === 'MISSING_DB_LINK').length;
      const missingFolderCount = results.filter(r => r.status === 'MISSING_FOLDER').length;
      const brokenLinkCount = results.filter(r => r.status === 'BROKEN_LINK').length;
      const totalIssues =
        wrongLocationCount + mismatchCount + duplicateCount + missingLinkCount + missingFolderCount + brokenLinkCount;

      if (totalIssues === 0) {
        setAuditFilter('ALL');
        setFeedback({
          type: 'success',
          message: `Pemeriksaan selesai! Seluruh ${results.length} folder bidang pada cakupan ini sudah 100% sinkron (lokasi Desa/Span & nama <DESA>_<SPAN>_<NOBID>_<NAMA> sesuai, tidak ada duplikat).`
        });
      } else {
        setAuditFilter('ALL');
        // Auto-check all items that need action so Admin can immediately click "Proses Batch"
        const actionableSet = new Set<string>();
        results.forEach(item => {
          if (item.status !== 'SYNCED') {
            actionableSet.add(getRecordKey(item.record));
          }
        });
        if (actionableSet.size > 0) {
          setSelectedCodes(actionableSet);
        }

        setFeedback({
          type: brokenLinkCount > 0 ? 'error' : 'warning',
          message: `Hasil Pindai (${results.length} bidang): ${wrongLocationCount} salah lokasi Desa/Span (siap dipindah), ${mismatchCount} nama tidak pas, ${duplicateCount} folder duplikat (siap digabung), ${missingLinkCount} folder sudah ada tapi belum masuk DB, ${missingFolderCount} belum ada folder, dan ${brokenLinkCount} ID tidak terbaca/terhapus. (${actionableSet.size} bidang otomatis dicentang, siap diproses batch).`
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal melakukan pemeriksaan folder di Google Drive.'
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  };

  // Step 2 Button: Execute Unified 4-Stage Workflow on Checked/Selected Records (or single record)
  const handleExecuteWorkflowBatch = async (overrideTargetCodes?: Set<string>) => {
    const targetCodes = overrideTargetCodes || selectedCodes;
    if (targetCodes.size === 0) {
      setFeedback({
        type: 'warning',
        message: 'Pilih / centang minimal 1 bidang pada tabel terlebih dahulu untuk diproses.'
      });
      return;
    }

    setFeedback(null);
    const token = await ensureValidGoogleToken();
    if (!token) return;

    setIsProcessing(true);
    setProgressInfo({
      current: 0,
      total: targetCodes.size,
      message: 'Menjalankan workflow otomatis (Cek ID -> Rename Nama -> Gabung Duplikat -> Buat dari 0)...'
    });

    try {
      const result = await executeUnifiedDriveFolderWorkflow(token, uploadsFolderId, records, targetCodes, {
        createSubfolders,
        linkFormat,
        auditCache: auditItems,
        onProgress: (current, total, message) => {
          setProgressInfo({ current, total, message });
        }
      });

      setProgressInfo({
        current: targetCodes.size,
        total: targetCodes.size,
        message: 'Menyimpan ID/Link folder terbaru ke Google Spreadsheet & Cloud Firestore...'
      });

      const summaryLog = `[Admin Workflow Folder] Diproses ${targetCodes.size} bidang: ${result.movedCount} dipindah Desa/Span, ${result.renamedCount} di-rename, ${result.mergedFolderCount} folder duplikat digabung, ${result.linkedExistingCount} folder lama ditautkan, ${result.createdFromZeroCount} dibuat dari 0.`;

      await onSaveUpdatedRecords(result.updatedRecords, summaryLog);

      // Refresh audit table on current scope
      const scopedSet = new Set<string>(scopedRecords.map(r => getRecordKey(r)));
      const updatedScoped = result.updatedRecords.filter(r => scopedSet.has(getRecordKey(r)));
      const refreshedAudit = await auditProjectDriveFolders(token, uploadsFolderId, updatedScoped);
      setAuditItems(refreshedAudit);

      setFeedback({
        type: 'success',
        message: `Workflow Batch Selesai! Dari ${targetCodes.size} bidang terpilih: ${result.movedCount} folder dipindahkan ke Desa/Span baru (ID & berkas aman), ${result.renamedCount} di-rename sesuai DESA_SPAN_NOBID_NAMA, ${result.mergedFolderCount} folder duplikat digabungkan, ${result.linkedExistingCount} folder lama ditautkan ke DB, ${result.createdFromZeroCount} dibuat baru dari 0, dan ${result.verifiedSyncedCount} sudah pas${result.failedCount > 0 ? ` (${result.failedCount} gagal)` : ''}.`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal menjalankan pemrosesan batch folder di Google Drive.'
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  };

  // Admin-only Move Folder Handler (Follow DB or Explicit Target Desa/Span)
  const handleExecuteMoveFolders = async () => {
    if (selectedCodes.size === 0) {
      setFeedback({
        type: 'warning',
        message: 'Pilih / centang minimal 1 bidang pada tabel terlebih dahulu untuk dipindahkan foldernya.'
      });
      return;
    }

    const resolvedTargetDesa =
      moveMode === 'FOLLOW_DB'
        ? '__USE_DB__'
        : moveTargetDesa === '__CUSTOM__'
        ? moveCustomDesa.trim().toUpperCase()
        : moveTargetDesa.trim().toUpperCase();

    if (moveMode === 'EXPLICIT_TARGET' && !resolvedTargetDesa) {
      setFeedback({
        type: 'warning',
        message: 'Pilih Desa Tujuan (atau ketik nama Desa baru) terlebih dahulu sebelum memindahkan folder.'
      });
      return;
    }

    const resolvedTargetSpan =
      moveMode === 'FOLLOW_DB'
        ? '__KEEP_RECORD_SPAN__'
        : moveTargetSpan === '__CUSTOM__'
        ? moveCustomSpan.trim().toUpperCase() || '__KEEP_RECORD_SPAN__'
        : moveTargetSpan;

    const confirmSummary =
      moveMode === 'FOLLOW_DB'
        ? `Pindahkan ${selectedCodes.size} folder bidang terpilih agar lokasinya di Google Drive mengikuti DESA & SPAN di Database saat ini?\n\nID Folder (DRIVE_FOLDER_ID) & seluruh file berkas/foto di dalamnya 100% TETAP AMAN dan tidak terhapus.`
        : `Pindahkan ${selectedCodes.size} folder bidang terpilih ke:\n• Desa Tujuan: DESA ${normalizeDesaFolderKey(resolvedTargetDesa)}\n• Span Tujuan: ${resolvedTargetSpan === '__KEEP_RECORD_SPAN__' ? '(Tetap sesuai Span masing-masing bidang)' : `SPAN ${normalizeSpanFolderKey(resolvedTargetSpan)}`}\n• Update kolom DESA/CODE di DB: ${moveUpdateDbFields ? 'YA' : 'TIDAK (Drive saja)'}\n\nID Folder (DRIVE_FOLDER_ID) & seluruh berkas di dalamnya 100% TETAP AMAN.`;

    if (!window.confirm(confirmSummary)) return;

    setFeedback(null);
    const token = await ensureValidGoogleToken();
    if (!token) return;

    setIsProcessing(true);
    setProgressInfo({
      current: 0,
      total: selectedCodes.size,
      message: 'Memindahkan folder bidang di Google Drive (ID Folder & seluruh file tetap dipertahankan)...'
    });

    try {
      const result = await executeBatchMoveParcelFolders(
        token,
        uploadsFolderId,
        records,
        selectedCodes,
        resolvedTargetDesa,
        {
          targetSpan: resolvedTargetSpan,
          updateDatabaseFields: moveMode === 'EXPLICIT_TARGET' ? moveUpdateDbFields : false,
          createSubfolders,
          linkFormat,
          onProgress: (current, total, message) => {
            setProgressInfo({ current, total, message });
          }
        }
      );

      setProgressInfo({
        current: selectedCodes.size,
        total: selectedCodes.size,
        message: 'Menyimpan perubahan ke Google Spreadsheet & Cloud Firestore...'
      });

      const targetLabel =
        moveMode === 'FOLLOW_DB'
          ? 'sesuai DESA/SPAN Database'
          : `DESA ${normalizeDesaFolderKey(resolvedTargetDesa)}${resolvedTargetSpan !== '__KEEP_RECORD_SPAN__' ? ` / SPAN ${normalizeSpanFolderKey(resolvedTargetSpan)}` : ''}`;

      const summaryLog = `[Admin Pindah Folder] ${selectedCodes.size} bidang → ${targetLabel}: ${result.movedCount} folder dipindah, ${result.renamedCount} di-rename, ${result.mergedFolderCount} duplikat digabung, ${result.createdNewCount} dibuat baru${result.failedCount > 0 ? `, ${result.failedCount} gagal` : ''}.`;

      await onSaveUpdatedRecords(result.updatedRecords, summaryLog);

      // Update view scope if Admin moved folders to a different Desa while filtered to the old Desa
      let nextDesaScope = selectedDesa;
      let nextSpanScope = selectedSpan;
      if (moveMode === 'EXPLICIT_TARGET' && moveUpdateDbFields && resolvedTargetDesa) {
        if (selectedDesa !== 'ALL' && selectedDesa !== resolvedTargetDesa) {
          nextDesaScope = resolvedTargetDesa;
          nextSpanScope = resolvedTargetSpan !== '__KEEP_RECORD_SPAN__' ? resolvedTargetSpan : 'ALL';
          setSelectedDesa(nextDesaScope);
          setSelectedSpan(nextSpanScope);
        }
      }

      // Refresh audit table on the new/current scope
      const updatedScoped = result.updatedRecords.filter(r => {
        if (nextDesaScope !== 'ALL' && (r.DESA || '').trim().toUpperCase() !== nextDesaScope) return false;
        if (nextSpanScope !== 'ALL' && (r.SPAN || '').trim().toUpperCase() !== nextSpanScope) return false;
        return true;
      });
      if (updatedScoped.length > 0 && updatedScoped.length <= 200) {
        const refreshedAudit = await auditProjectDriveFolders(token, uploadsFolderId, updatedScoped);
        setAuditItems(refreshedAudit);
      } else {
        setAuditItems(null);
      }

      const detailErr = result.errors.length > 0 ? ` Detail gagal: ${result.errors.slice(0, 2).join(' | ')}` : '';
      setFeedback({
        type: result.failedCount > 0 ? 'warning' : 'success',
        message: `Pindah Folder Selesai (${targetLabel})! ${result.movedCount} folder berhasil dipindahkan ke lokasi baru (ID Folder & seluruh file tetap aman), ${result.renamedCount} di-rename sesuai format baru, ${result.mergedFolderCount} duplikat digabung, ${result.createdNewCount} dibuat baru, ${result.alreadyInTargetCount} sudah berada di lokasi tujuan.${result.failedCount > 0 ? ` (${result.failedCount} gagal.${detailErr})` : ''}`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal memindahkan folder bidang di Google Drive.'
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  };

  // --- RECOVERY HANDLERS: INSPECT & SPLIT MIXED FOLDERS / DUPLICATE DRIVE_FOLDER_ID ---
  const handleInspectRecoveryFolders = async (
    targetFolderIds: string[],
    options?: { onlyMixedOrDuplicate?: boolean; emptyResultMsg?: string }
  ) => {
    setFeedback(null);
    if (targetFolderIds.length === 0) {
      setFeedback({
        type: 'warning',
        message: 'Tidak ada folder Drive target yang dipilih untuk diperiksa.'
      });
      return;
    }

    const token = await ensureValidGoogleToken();
    if (!token) return;

    setIsProcessing(true);
    setProgressInfo({
      current: 0,
      total: targetFolderIds.length,
      message: 'Memeriksa isi folder Google Drive & mencocokkan nama/link file terhadap bidang...'
    });

    try {
      const inspected = await inspectFoldersForRecovery({
        accessToken: token,
        allRecords: records,
        targetFolderIds,
        onlyMixedOrDuplicate: options?.onlyMixedOrDuplicate,
        onProgress: (current, total, message) => {
          setProgressInfo({ current, total, message });
        }
      });

      setRecoveryPlans(inspected);
      if (inspected.length === 0) {
        setFeedback({
          type: 'success',
          message:
            options?.emptyResultMsg ||
            'Tidak ditemukan folder dengan ID kembar maupun file milik bidang lain yang tercampur.'
        });
      } else {
        const dupCount = inspected.filter(g => g.hasDuplicateDbId).length;
        const mixedFileTotal = inspected.reduce((sum, g) => sum + g.foreignFileCount, 0);
        setFeedback({
          type: dupCount > 0 || mixedFileTotal > 0 ? 'warning' : 'success',
          message: `Pindai Selesai: Ditemukan ${inspected.length} folder (${dupCount} dengan ID Drive kembar di DB, ${mixedFileTotal} file terindikasi milik bidang lain). Silakan cek & tentukan bidang tujuan di bawah lalu klik Eksekusi Pisah.`
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal memeriksa isi folder Google Drive.'
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  };

  const handleOpenRecoveryPreview = async (file: FolderFileInspectionItem) => {
    const token = await ensureValidGoogleToken();
    if (!token) return;

    if (recoveryPreviewMedia?.shouldRevoke && recoveryPreviewMedia.imageUrl) {
      try { URL.revokeObjectURL(recoveryPreviewMedia.imageUrl); } catch {}
    }

    setRecoveryPreviewFile(file);
    setRecoveryPreviewMedia(null);
    setRecoveryPreviewError(null);
    setRecoveryPreviewZoom(1);
    setRecoveryPreviewRotate(0);
    setIsLoadingRecoveryPreview(true);

    try {
      const previewRes = await fetchDriveKtpPreview(token, file.webViewLink || file.fileId);
      setRecoveryPreviewMedia(previewRes);
    } catch (err: any) {
      setRecoveryPreviewError(err?.message || 'Gagal memuat pratinjau file dari Google Drive.');
    } finally {
      setIsLoadingRecoveryPreview(false);
    }
  };

  const updateRecoveryPlanPrimary = (folderId: string, newPrimaryKey: string) => {
    setRecoveryPlans(prev =>
      prev
        ? prev.map(plan => {
            if (plan.folderId !== folderId) return plan;
            const sharingKeys = plan.sharingRecords.map(r => getRecordUniqueKey(r));
            const nextNeedingNew = sharingKeys.filter(k => k !== newPrimaryKey);
            const nextFiles = plan.files.map(f => {
              const targetKey = f.targetRecordKey || newPrimaryKey;
              const isForeignTarget = targetKey !== newPrimaryKey;
              if (f.detectedRecordKey) {
                return {
                  ...f,
                  shouldMove: f.detectedRecordKey !== newPrimaryKey,
                  matchStatus: f.detectedRecordKey === newPrimaryKey ? ('MATCH_PRIMARY' as const) : ('FOREIGN_PARCEL' as const)
                };
              }
              return {
                ...f,
                shouldMove: isForeignTarget
              };
            });
            return {
              ...plan,
              primaryRecordKey: newPrimaryKey,
              recordsNeedingNewFolderKeys: nextNeedingNew,
              files: nextFiles
            };
          })
        : null
    );
  };

  const updateRecoveryFileItem = (
    folderId: string,
    fileId: string,
    patch: Partial<Pick<FolderFileInspectionItem, 'shouldMove' | 'targetRecordKey' | 'selectedSlot'>>
  ) => {
    setRecoveryPlans(prev =>
      prev
        ? prev.map(plan => {
            if (plan.folderId !== folderId) return plan;
            return {
              ...plan,
              files: plan.files.map(f => (f.fileId === fileId ? { ...f, ...patch } : f))
            };
          })
        : null
    );
  };

  const handleExecuteRecoverySeparation = async () => {
    if (!recoveryPlans || recoveryPlans.length === 0) return;

    const newFoldersNeeded = recoveryPlans.reduce((sum, p) => {
      const targetKeys = new Set<string>(p.recordsNeedingNewFolderKeys);
      p.files.forEach(f => {
        if (f.shouldMove && f.targetRecordKey && f.targetRecordKey !== p.primaryRecordKey) {
          const rec = p.candidateRecords.find(c => getRecordUniqueKey(c) === f.targetRecordKey);
          const id = rec ? extractDriveFolderId(rec.DRIVE_FOLDER_ID || '') : '';
          if (!id || id === p.folderId) targetKeys.add(f.targetRecordKey);
        }
      });
      return sum + targetKeys.size;
    }, 0);
    const totalMoveCount = recoveryPlans.reduce(
      (sum, p) => sum + p.files.filter(f => f.shouldMove && f.targetRecordKey && f.targetRecordKey !== p.primaryRecordKey).length,
      0
    );

    if (newFoldersNeeded === 0 && totalMoveCount === 0) {
      setFeedback({
        type: 'warning',
        message: 'Tidak ada file yang dicentang untuk dipindah maupun ID folder kembar yang perlu dibuatkan ID baru.'
      });
      return;
    }

    const confirmed = window.confirm(
      `Eksekusi Pemisahan Folder & ID Drive?\n` +
        `• Buat Folder & ID Drive Baru yang Unik: ${newFoldersNeeded} bidang\n` +
        `• Pindahkan File Tercampur ke Bidang Tujuan: ${totalMoveCount} file\n` +
        `• Sesuaikan Nama File dengan Pemilik Tujuan: ${renameMovedFilesToTarget ? 'YA' : 'TIDAK'}\n\n` +
        `Tidak ada file yang dihapus — seluruh link di Database & Spreadsheet akan ikut disinkronkan.`
    );
    if (!confirmed) return;

    setFeedback(null);
    const token = await ensureValidGoogleToken();
    if (!token) return;

    setIsProcessing(true);
    setProgressInfo({
      current: 0,
      total: Math.max(1, newFoldersNeeded + totalMoveCount),
      message: 'Membuat folder Drive baru & memindahkan file tercampur...'
    });

    try {
      const res = await executeMixedFolderSeparation({
        accessToken: token,
        uploadsFolderId,
        allRecords: records,
        plans: recoveryPlans,
        renameMovedFilesToTarget,
        onProgress: (current, total, message) => {
          setProgressInfo({ current, total, message });
        }
      });

      const summaryLog = `[Admin Pemisahan Folder & ID Kembar] ${res.newFoldersCreated} folder/ID Drive baru dibuat, ${res.filesMovedCount} file dipindahkan ke bidang tujuan, ${res.linksUpdatedCount} kolom link & ${res.renamedFoldersCount} nama folder diperbarui${res.failedActions.length > 0 ? ` (${res.failedActions.length} gagal)` : ''}.`;

      setProgressInfo({
        current: 1,
        total: 1,
        message: 'Menyimpan ID Drive & link berkas terbaru ke Google Spreadsheet & Firestore...'
      });
      await onSaveUpdatedRecords(res.updatedFullRecords, summaryLog);

      setRecoveryPlans(null);
      setFeedback({
        type: res.failedActions.length > 0 ? 'warning' : 'success',
        message: `Pemisahan Selesai! ${res.newFoldersCreated} folder & ID Drive baru dibuat, ${res.filesMovedCount} file berhasil dipindahkan ke bidang masing-masing, dan ${res.linksUpdatedCount} link berkas di DB telah diperbarui.${res.failedActions.length > 0 ? ` Catatan kendala: ${res.failedActions.slice(0, 2).join(' | ')}` : ''}`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal mengeksekusi pemisahan folder.'
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  };

  // Refresh Google OAuth token with full Drive scope if existing folders showed BROKEN_LINK
  const handleRefreshFullDriveScope = async () => {
    if (!onRequestGoogleAuth) return;
    setFeedback(null);
    const freshToken = await onRequestGoogleAuth();
    if (freshToken) {
      await handleRunFolderAudit(freshToken);
    }
  };

  const renderStatusBadge = (item: ParcelFolderAuditItem) => {
    if (!auditItems) {
      const hasId = Boolean((item.record.DRIVE_FOLDER_ID || '').trim());
      return hasId ? (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" /> Ada ID di DB
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
          <FolderPlus className="w-3 h-3" /> Kosong di DB
        </span>
      );
    }

    switch (item.status) {
      case 'SYNCED':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            <CheckCircle2 className="w-3 h-3" /> Sinkron
          </span>
        );
      case 'WRONG_LOCATION':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-indigo-500/25 text-indigo-200 border border-indigo-400/50">
            <FolderInput className="w-3 h-3" /> Salah Lokasi (Pindah)
          </span>
        );
      case 'NAME_MISMATCH':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
            <AlertTriangle className="w-3 h-3" /> Nama Tidak Pas
          </span>
        );
      case 'DUPLICATE_FOLDERS':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-purple-500/25 text-purple-200 border border-purple-400/50">
            <GitMerge className="w-3 h-3" /> Duplikat ({item.duplicateFolderIds.length + 1} Folder)
          </span>
        );
      case 'MISSING_DB_LINK':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-sky-500/20 text-sky-300 border border-sky-500/40">
            <FolderOpen className="w-3 h-3" /> Ada di Drive (DB Kosong)
          </span>
        );
      case 'MISSING_FOLDER':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-slate-800 text-slate-300 border border-white/15">
            <FolderPlus className="w-3 h-3" /> Buat dari 0
          </span>
        );
      case 'BROKEN_LINK':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-rose-500/20 text-rose-300 border border-rose-500/40">
            <FileWarning className="w-3 h-3" /> ID Tidak Terbaca / Terhapus
          </span>
        );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-md p-4 overflow-y-auto">
      <div className="bg-slate-900 border border-amber-500/30 rounded-3xl max-w-6xl w-full max-h-[94vh] flex flex-col shadow-2xl overflow-hidden animate-fadeIn">
        {/* Top Modal Header */}
        <div className="px-6 py-4 bg-slate-950/90 border-b border-white/10 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <FolderSync className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 bg-amber-500 text-slate-950 text-[10px] font-black uppercase tracking-wider rounded-md flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" /> WORKFLOW OTOMATISASI DRIVE ADMIN
                </span>
                <span className="text-[11px] font-mono text-emerald-400 font-bold truncate">
                  {activeProjectName}
                </span>
              </div>
              <h2 className="text-base md:text-lg font-black text-white tracking-tight mt-0.5">
                Cek ID Folder DB, Komparasi & Rename Nama, Gabung Duplikat, & Buat Folder Baru (Batch)
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-all cursor-pointer disabled:opacity-50"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Alur Kerja 4 Tahap sesuai instruksi user */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 bg-slate-950/90 border border-amber-500/20 rounded-2xl p-3 text-[11px]">
            <div className="bg-slate-900/90 border border-white/10 rounded-xl p-2.5 flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-amber-500 text-slate-950 font-black flex items-center justify-center shrink-0 text-[10px]">1</span>
              <div>
                <div className="font-black text-amber-300 uppercase">Cek ID Folder di DB</div>
                <p className="text-slate-400 text-[10px] leading-snug mt-0.5">
                  Periksa apakah kolom <code className="text-white">DRIVE_FOLDER_ID</code> sudah terisi & cek struktur foldernya di Drive.
                </p>
              </div>
            </div>
            <div className="bg-slate-900/90 border border-white/10 rounded-xl p-2.5 flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-amber-500 text-slate-950 font-black flex items-center justify-center shrink-0 text-[10px]">2</span>
              <div>
                <div className="font-black text-amber-300 uppercase">Komparasi & Edit Nama</div>
                <p className="text-slate-400 text-[10px] leading-snug mt-0.5">
                  Bandingkan dengan <code className="text-emerald-300">DESA_SPAN_NOBID_NAMA</code>. Jika tidak pas, otomatis di-rename.
                </p>
              </div>
            </div>
            <div className="bg-slate-900/90 border border-white/10 rounded-xl p-2.5 flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-purple-400 text-slate-950 font-black flex items-center justify-center shrink-0 text-[10px]">3</span>
              <div>
                <div className="font-black text-purple-300 uppercase">Gabungkan Duplikat</div>
                <p className="text-slate-400 text-[10px] leading-snug mt-0.5">
                  Jika di dalam jalur ada folder Desa, Span, atau Bidang bernama sama/ganda, isinya otomatis digabung jadi satu.
                </p>
              </div>
            </div>
            <div className="bg-slate-900/90 border border-white/10 rounded-xl p-2.5 flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-emerald-400 text-slate-950 font-black flex items-center justify-center shrink-0 text-[10px]">4</span>
              <div>
                <div className="font-black text-emerald-300 uppercase">Buat dari 0 (Bila Kosong)</div>
                <p className="text-slate-400 text-[10px] leading-snug mt-0.5">
                  Jika belum ada ID Folder, cek dulu struktur Desa & Span yang ada (gabung bila sudah ada), lalu buat folder & isi ke DB.
                </p>
              </div>
            </div>
          </div>

          {/* 1. Scope & Settings Card */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 bg-slate-950/60 border border-white/10 rounded-2xl p-4">
            {/* Filter Cakupan Desa & Span */}
            <div className="lg:col-span-5 space-y-3">
              <div className="text-xs font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4" /> Pilih Cakupan Desa & Span
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Filter Desa</label>
                  <select
                    value={selectedDesa}
                    disabled={isProcessing}
                    onChange={(e) => {
                      setSelectedDesa(e.target.value);
                      setSelectedSpan('ALL');
                      setAuditItems(null);
                    }}
                    className="w-full px-3 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-500"
                  >
                    <option value="ALL">Semua Desa ({availableDesas.length} Desa)</option>
                    {availableDesas.map(desa => (
                      <option key={desa} value={desa}>{desa}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Filter Span</label>
                  <select
                    value={selectedSpan}
                    disabled={isProcessing}
                    onChange={(e) => {
                      setSelectedSpan(e.target.value);
                      setAuditItems(null);
                    }}
                    className="w-full px-3 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-500"
                  >
                    <option value="ALL">Semua Span ({availableSpans.length} Span)</option>
                    {availableSpans.map(span => (
                      <option key={span} value={span}>{span}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Opsi Subfolder & Format Link */}
              <div className="pt-2 space-y-2 border-t border-white/10">
                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={createSubfolders}
                    disabled={isProcessing}
                    onChange={(e) => setCreateSubfolders(e.target.checked)}
                    className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
                  />
                  <span>Pastikan ada <strong>4 Subfolder Standar</strong> di dalam tiap folder bidang</span>
                </label>

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                  <span className="text-slate-400 font-semibold">Format Simpan ke DB:</span>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="drive_link_format"
                      checked={linkFormat === 'ID'}
                      disabled={isProcessing}
                      onChange={() => setLinkFormat('ID')}
                    />
                    <span>ID Folder Saja (<code className="text-emerald-300">1h1iZXUp...</code>)</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="drive_link_format"
                      checked={linkFormat === 'URL'}
                      disabled={isProcessing}
                      onChange={() => setLinkFormat('URL')}
                    />
                    <span>Link Lengkap (<code className="text-amber-300">https://drive...</code>)</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Statistik Cakupan & 2 Tombol Utama */}
            <div className="lg:col-span-7 flex flex-col justify-between gap-3 border-t lg:border-t-0 lg:border-l border-white/10 pt-3 lg:pt-0 lg:pl-4">
              {duplicateIdGroups.length > 0 && (
                <div className="p-2.5 bg-rose-500/15 border border-rose-500/40 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2 text-rose-200 font-bold">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>
                      Terdeteksi <strong>{duplicateIdGroups.length}</strong> ID Folder Drive kembar dipakai bersama di Database (indikasi bekas Pecah Bidang)!
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => {
                      setShowRecoveryPanel(true);
                      handleInspectRecoveryFolders(duplicateIdGroups.map(g => g.folderId));
                    }}
                    className="px-3 py-1 bg-rose-500 hover:bg-rose-400 text-white font-black rounded-lg text-[11px] shrink-0 cursor-pointer"
                  >
                    Cek &amp; Pisah ID Kembar
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="bg-slate-900/90 border border-white/10 rounded-xl p-2.5">
                  <span className="text-[10px] font-bold text-slate-400 uppercase block">Total Cakupan</span>
                  <span className="text-lg font-black text-white">{scopeStats.total}</span>
                  <span className="text-[10px] text-slate-400 block">Bidang di filter</span>
                </div>
                <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-2.5">
                  <span className="text-[10px] font-bold text-emerald-400 uppercase block">Sudah Ada ID DB</span>
                  <span className="text-lg font-black text-emerald-300">{scopeStats.filledCount}</span>
                  <span className="text-[10px] text-emerald-400/80 block">Cek Nama & Duplikat</span>
                </div>
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
                  <span className="text-[10px] font-bold text-amber-400 uppercase block">Belum Ada ID DB</span>
                  <span className="text-lg font-black text-amber-300">{scopeStats.emptyCount}</span>
                  <span className="text-[10px] text-amber-300/80 block">Gabung / Buat dari 0</span>
                </div>
                <div className="bg-sky-500/15 border border-sky-500/35 rounded-xl p-2.5">
                  <span className="text-[10px] font-bold text-sky-300 uppercase block">Dicentang (Batch)</span>
                  <span className="text-lg font-black text-white">{selectedCodes.size}</span>
                  <span className="text-[10px] text-sky-300/90 block">Siap dieksekusi</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {/* Tombol 1: Cek & Pindai Struktur Drive */}
                <button
                  type="button"
                  disabled={isProcessing || scopeStats.total === 0}
                  onClick={() => handleRunFolderAudit()}
                  className="px-3 py-3 bg-slate-800 hover:bg-slate-700 border border-emerald-500/40 disabled:opacity-50 text-emerald-300 font-black text-xs rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Search className="w-4 h-4 shrink-0" />
                  <span>1. Pindai Drive ({scopeStats.total})</span>
                </button>

                {/* Tombol 2: Eksekusi Batch Terpilih (Pindah Salah Lokasi + Rename + Gabung + Buat) */}
                <button
                  type="button"
                  disabled={isProcessing || selectedCodes.size === 0}
                  onClick={() => handleExecuteWorkflowBatch()}
                  className="px-3 py-3 bg-gradient-to-r from-amber-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs rounded-xl transition-all shadow-lg shadow-amber-500/20 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>2. Proses Batch ({selectedCodes.size})</span>
                </button>

                {/* Tombol 3: Panel Pindahkan Folder ke Desa/Span Lain (Khusus Admin) */}
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setShowMovePanel(prev => !prev);
                    setShowRecoveryPanel(false);
                  }}
                  className={`px-3 py-3 border font-black text-xs rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    showMovePanel
                      ? 'bg-indigo-500 text-white border-indigo-300 shadow-lg shadow-indigo-500/30'
                      : 'bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 border-indigo-400/40'
                  }`}
                  title="Khusus Admin: Pindahkan folder bidang antar Desa / Span di Google Drive tanpa mengubah DRIVE_FOLDER_ID & tanpa menghapus berkas"
                >
                  <FolderInput className="w-4 h-4 shrink-0" />
                  <span>3. Pindah Folder ({selectedCodes.size})</span>
                </button>

                {/* Tombol 4: Panel Pisah File Tercampur & Buat ID Drive Baru */}
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setShowRecoveryPanel(prev => !prev);
                    setShowMovePanel(false);
                  }}
                  className={`px-3 py-3 border font-black text-xs rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer relative ${
                    showRecoveryPanel
                      ? 'bg-rose-500 text-white border-rose-300 shadow-lg shadow-rose-500/30'
                      : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border-rose-400/40'
                  }`}
                  title="Pisahkan file yang tercampur di satu folder & buatkan Folder + ID Drive baru jika ada bidang berbagi ID yang sama"
                >
                  <Scissors className="w-4 h-4 shrink-0" />
                  <span>4. Pisah ID &amp; File</span>
                  {duplicateIdGroups.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-black leading-none">
                      {duplicateIdGroups.length}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* PANEL KHUSUS ADMIN: PINDAHKAN FOLDER ANTAR DESA / SPAN */}
          {showMovePanel && (
            <div className="bg-indigo-950/40 border border-indigo-400/40 rounded-2xl p-4 space-y-3.5 animate-fadeIn">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-indigo-400/20 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300 shrink-0">
                    <FolderInput className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-black text-white">Pindahkan Folder Bidang di Google Drive</h3>
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500 text-white text-[9px] font-black uppercase tracking-wider">
                        Khusus Admin
                      </span>
                    </div>
                    <p className="text-[11px] text-indigo-200/85 mt-0.5">
                      Memindahkan folder fisik dari Desa/Span lama ke Desa/Span baru via Google Drive API (<code className="text-emerald-300">DRIVE_FOLDER_ID</code> &amp; seluruh link berkas/foto di dalamnya 100% tetap aman).
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => setShowMovePanel(false)}
                  className="self-start sm:self-center px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-300 text-[11px] font-bold cursor-pointer"
                >
                  Tutup Form Pindah
                </button>
              </div>

              {/* Pilih Mode Pemindahan */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <label
                  className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                    moveMode === 'FOLLOW_DB'
                      ? 'bg-indigo-500/20 border-indigo-400 text-white'
                      : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/25'
                  }`}
                >
                  <input
                    type="radio"
                    name="drive_move_mode"
                    checked={moveMode === 'FOLLOW_DB'}
                    disabled={isProcessing}
                    onChange={() => setMoveMode('FOLLOW_DB')}
                    className="mt-1 text-indigo-500 focus:ring-indigo-500"
                  />
                  <div>
                    <div className="text-xs font-black flex items-center gap-1.5">
                      <span>Ikuti DESA &amp; SPAN di Database Saat Ini</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] uppercase font-black">
                        Direkomendasikan
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300/90 mt-0.5 leading-snug">
                      Cocok bila kolom <code className="text-amber-300">DESA / SPAN / NOBID</code> sudah Anda ubah terlebih dahulu di Database. Folder Drive langsung dipindahkan ke Desa &amp; Span sesuai DB dan di-rename otomatis.
                    </p>
                  </div>
                </label>

                <label
                  className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                    moveMode === 'EXPLICIT_TARGET'
                      ? 'bg-indigo-500/20 border-indigo-400 text-white'
                      : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/25'
                  }`}
                >
                  <input
                    type="radio"
                    name="drive_move_mode"
                    checked={moveMode === 'EXPLICIT_TARGET'}
                    disabled={isProcessing}
                    onChange={() => setMoveMode('EXPLICIT_TARGET')}
                    className="mt-1 text-indigo-500 focus:ring-indigo-500"
                  />
                  <div>
                    <div className="text-xs font-black">Pilih Desa / Span Tujuan Manual</div>
                    <p className="text-[11px] text-slate-300/90 mt-0.5 leading-snug">
                      Pilih langsung Desa &amp; Span tujuan baru di bawah ini (bisa sekalian mengubah kolom <code className="text-amber-300">DESA / CODE</code> di Database dalam 1 klik).
                    </p>
                  </div>
                </label>
              </div>

              {/* Form Tujuan Manual (jika mode EXPLICIT_TARGET) */}
              {moveMode === 'EXPLICIT_TARGET' && (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-950/70 border border-white/10 rounded-xl p-3">
                  <div className="md:col-span-4 space-y-1.5">
                    <label className="text-[10px] font-extrabold text-indigo-300 uppercase block">
                      Desa Tujuan (Wajib)
                    </label>
                    <select
                      value={moveTargetDesa}
                      disabled={isProcessing}
                      onChange={(e) => {
                        setMoveTargetDesa(e.target.value);
                        setMoveTargetSpan('__KEEP_RECORD_SPAN__');
                      }}
                      className="w-full px-3 py-2 bg-slate-900 border border-indigo-400/40 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-indigo-400"
                    >
                      <option value="">-- Pilih Desa Tujuan --</option>
                      {availableDesas.map(desa => (
                        <option key={desa} value={desa}>
                          DESA {desa}
                        </option>
                      ))}
                      <option value="__CUSTOM__">+ Ketik Nama Desa Baru...</option>
                    </select>
                    {moveTargetDesa === '__CUSTOM__' && (
                      <input
                        type="text"
                        value={moveCustomDesa}
                        disabled={isProcessing}
                        onChange={(e) => setMoveCustomDesa(e.target.value)}
                        placeholder="Contoh: KEDUNGSARI"
                        className="w-full px-3 py-2 bg-slate-900 border border-amber-400/50 rounded-xl text-xs font-bold text-white uppercase focus:outline-none focus:border-amber-400"
                      />
                    )}
                  </div>

                  <div className="md:col-span-4 space-y-1.5">
                    <label className="text-[10px] font-extrabold text-indigo-300 uppercase block">
                      Span Tujuan (Opsional)
                    </label>
                    <select
                      value={moveTargetSpan}
                      disabled={isProcessing}
                      onChange={(e) => setMoveTargetSpan(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-indigo-400"
                    >
                      <option value="__KEEP_RECORD_SPAN__">Tetap Sesuai Span Masing-masing Bidang</option>
                      {moveTargetDesaSpans.map(sp => (
                        <option key={sp} value={sp}>
                          SPAN {sp}
                        </option>
                      ))}
                      <option value="__CUSTOM__">+ Ketik Nama Span Baru...</option>
                    </select>
                    {moveTargetSpan === '__CUSTOM__' && (
                      <input
                        type="text"
                        value={moveCustomSpan}
                        disabled={isProcessing}
                        onChange={(e) => setMoveCustomSpan(e.target.value)}
                        placeholder="Contoh: T.10 - T.11"
                        className="w-full px-3 py-2 bg-slate-900 border border-amber-400/50 rounded-xl text-xs font-bold text-white uppercase focus:outline-none focus:border-amber-400"
                      />
                    )}
                  </div>

                  <div className="md:col-span-4 flex flex-col justify-center gap-1.5">
                    <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={moveUpdateDbFields}
                        disabled={isProcessing}
                        onChange={(e) => setMoveUpdateDbFields(e.target.checked)}
                        className="mt-0.5 rounded border-slate-600 text-indigo-500 focus:ring-indigo-500"
                      />
                      <span>
                        Sekalian update kolom <strong>DESA, SPAN &amp; CODE</strong> di Database (Spreadsheet &amp; Firestore)
                      </span>
                    </label>
                    <p className="text-[10px] text-slate-400 pl-6">
                      Matikan centang ini jika Anda hanya ingin memindahkan foldernya di Google Drive tanpa mengubah data tabel.
                    </p>
                  </div>
                </div>
              )}

              {/* Preview Bidang Terpilih & Tombol Eksekusi Pindah */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-950/75 border border-white/10 rounded-xl p-3">
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="text-[11px] font-extrabold text-indigo-300 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span>Bidang Terpilih untuk Dipindahkan ({selectedRecordsPreview.length} Bidang):</span>
                  </div>
                  {selectedRecordsPreview.length === 0 ? (
                    <div className="text-[11px] text-amber-300">
                      Belum ada bidang yang dicentang pada tabel di bawah. Centang minimal 1 bidang terlebih dahulu.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedRecordsPreview.slice(0, 6).map((rec, i) => (
                        <span
                          key={`${getRecordKey(rec)}_${i}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-900 border border-indigo-400/30 text-[10px] font-mono text-slate-200"
                        >
                          <span className="text-amber-300 font-bold">{rec.DESA || '-'}</span>
                          <span>/</span>
                          <span>{rec.SPAN || '-'}</span>
                          <span>No.{rec.NOBID || '-'}</span>
                          <span className="text-slate-400 truncate max-w-[120px]">({rec.NAMA || '-'})</span>
                        </span>
                      ))}
                      {selectedRecordsPreview.length > 6 && (
                        <span className="px-2 py-0.5 rounded-lg bg-indigo-500/20 text-indigo-200 text-[10px] font-bold">
                          +{selectedRecordsPreview.length - 6} bidang lainnya
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={
                    isProcessing ||
                    selectedCodes.size === 0 ||
                    (moveMode === 'EXPLICIT_TARGET' &&
                      !(moveTargetDesa === '__CUSTOM__' ? moveCustomDesa.trim() : moveTargetDesa.trim()))
                  }
                  onClick={handleExecuteMoveFolders}
                  className="px-5 py-2.5 bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 disabled:opacity-45 text-white font-black text-xs rounded-xl transition-all shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-2 shrink-0 cursor-pointer"
                >
                  <FolderInput className="w-4 h-4 shrink-0" />
                  <span>Eksekusi Pindahkan Folder ({selectedCodes.size})</span>
                </button>
              </div>
            </div>
          )}

          {/* PANEL 4: PEMISAHAN FILE TERCAMPUR & PERBAIKAN ID DRIVE KEMBAR */}
          {showRecoveryPanel && (
            <div className="bg-rose-950/30 border border-rose-500/40 rounded-2xl p-4 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-rose-400/20 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-rose-300 shrink-0">
                    <Scissors className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-black text-white">Alat Pemisah File Tercampur &amp; ID Folder Drive Kembar</h3>
                      <span className="px-2 py-0.5 rounded-md bg-rose-500 text-white text-[9px] font-black uppercase tracking-wider">
                        Pemulihan Pecah Bidang
                      </span>
                    </div>
                    <p className="text-[11px] text-rose-100/80 mt-0.5">
                      Mendeteksi bidang yang berbagi <code className="text-amber-300">DRIVE_FOLDER_ID</code> yang sama, memindai isi folder untuk mencari file pemilik lain yang sempat tergabung, membuatkan Folder &amp; ID Drive baru yang unik, dan memindahkan file secara aman tanpa upload ulang.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => setShowRecoveryPanel(false)}
                  className="self-start sm:self-center px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-300 text-[11px] font-bold cursor-pointer"
                >
                  Tutup Alat Pemisah
                </button>
              </div>

              {/* 3 Mode Pemindaian Recovery */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                {/* Mode A: Cek ID Folder Kembar di DB */}
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-xs font-black text-rose-300 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>1. ID Drive Kembar di DB</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      {duplicateIdGroups.length > 0
                        ? `Ditemukan ${duplicateIdGroups.length} ID folder yang dipakai bersama oleh ${duplicateIdGroups.reduce((s, g) => s + g.records.length, 0)} baris bidang di proyek ini.`
                        : 'Saat ini tidak ada DRIVE_FOLDER_ID kembar di kolom Database (0 bentrok ID).'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isProcessing || duplicateIdGroups.length === 0}
                    onClick={() => handleInspectRecoveryFolders(duplicateIdGroups.map(g => g.folderId))}
                    className="w-full py-2 px-3 bg-rose-500 hover:bg-rose-400 disabled:opacity-40 text-white font-black text-xs rounded-lg cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Pindai {duplicateIdGroups.length} ID Kembar</span>
                  </button>
                </div>

                {/* Mode B: Pindai Semua Folder di Desa/Span Filter untuk Cari File Tercampur */}
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>2. Cari File Tercampur di Filter Ini</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Memindai isi seluruh folder pada cakupan <strong>{selectedDesa} / {selectedSpan}</strong> untuk menemukan folder yang terindikasi berisi file pemilik lain (mis. akibat pernah gabung duplikat).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isProcessing || scopeStats.filledCount === 0}
                    onClick={() => {
                      const folderIds = scopedRecords
                        .map(r => extractDriveFolderId(r.DRIVE_FOLDER_ID || ''))
                        .filter(Boolean);
                      handleInspectRecoveryFolders(folderIds, {
                        onlyMixedOrDuplicate: true,
                        emptyResultMsg: `Seluruh ${folderIds.length} folder pada cakupan ${selectedDesa} / ${selectedSpan} bersih (tidak ditemukan ID kembar maupun file milik bidang lain yang tercampur).`
                      });
                    }}
                    className="w-full py-2 px-3 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-black text-xs rounded-lg cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Pindai {scopeStats.filledCount} Folder di Filter</span>
                  </button>
                </div>

                {/* Mode C: Pilih Bidang / Paste ID Folder Drive Tertentu */}
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3 flex flex-col justify-between gap-2">
                  <div className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
                    <FolderSync className="w-3.5 h-3.5" />
                    <span>3. Cek Folder / Bidang Tertentu</span>
                  </div>
                  <select
                    value={recoveryTargetParcelKey}
                    disabled={isProcessing}
                    onChange={(e) => {
                      setRecoveryTargetParcelKey(e.target.value);
                      const rec = records.find(r => getRecordUniqueKey(r) === e.target.value);
                      if (rec?.DRIVE_FOLDER_ID) {
                        setRecoveryCustomFolderInput(rec.DRIVE_FOLDER_ID);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] font-bold text-white"
                  >
                    <option value="">-- Pilih Bidang di {selectedDesa} --</option>
                    {scopedRecords
                      .filter(r => extractDriveFolderId(r.DRIVE_FOLDER_ID || ''))
                      .map(r => (
                        <option key={getRecordUniqueKey(r)} value={getRecordUniqueKey(r)}>
                          {r.DESA} · {r.SPAN} · No.{r.NOBID} — {r.NAMA || '(Tanpa Nama)'}
                        </option>
                      ))}
                  </select>
                  <input
                    type="text"
                    value={recoveryCustomFolderInput}
                    disabled={isProcessing}
                    onChange={(e) => setRecoveryCustomFolderInput(e.target.value)}
                    placeholder="Atau tempel ID / Link Folder Drive tertentu..."
                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] text-white placeholder:text-slate-500 font-mono"
                  />
                  <button
                    type="button"
                    disabled={isProcessing || !extractDriveFolderId(recoveryCustomFolderInput)}
                    onClick={() => handleInspectRecoveryFolders([recoveryCustomFolderInput])}
                    className="w-full py-2 px-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs rounded-lg cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Periksa Isi Folder Ini</span>
                  </button>
                </div>
              </div>

              {/* Hasil Pindai & Penyesuaian Pemisahan */}
              {recoveryPlans && recoveryPlans.length > 0 && (
                <div className="space-y-3 pt-2 border-t border-rose-400/20">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-950/80 border border-white/10 rounded-xl p-3">
                    <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={renameMovedFilesToTarget}
                        disabled={isProcessing}
                        onChange={(e) => setRenameMovedFilesToTarget(e.target.checked)}
                        className="rounded border-slate-600 text-rose-500 focus:ring-rose-500"
                      />
                      <span>
                        Sesuaikan nama file yang dipindah ke format pemilik tujuan (<code className="text-emerald-300">&lt;TAG&gt;_&lt;DESA&gt;_&lt;SPAN&gt;_&lt;NOBID&gt;_&lt;NAMA&gt;</code>)
                      </span>
                    </label>

                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={handleExecuteRecoverySeparation}
                      className="px-4 py-2.5 bg-gradient-to-r from-rose-500 to-amber-500 hover:from-rose-400 hover:to-amber-400 disabled:opacity-50 text-white font-black text-xs rounded-xl shadow-lg shadow-rose-500/25 flex items-center justify-center gap-2 cursor-pointer shrink-0"
                    >
                      <Scissors className="w-4 h-4 shrink-0" />
                      <span>Eksekusi Pisah File &amp; Buat ID Baru</span>
                    </button>
                  </div>

                  {recoveryPlans.map(plan => {
                    const primaryRec = plan.candidateRecords.find(c => getRecordUniqueKey(c) === plan.primaryRecordKey);
                    return (
                      <div key={plan.folderId} className="bg-slate-950/90 border border-white/15 rounded-xl overflow-hidden">
                        {/* Plan Header */}
                        <div className="p-3 bg-slate-900/95 border-b border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono font-bold text-xs text-white">{plan.folderName}</span>
                              {plan.hasDuplicateDbId && (
                                <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-black">
                                  ID Kembar ({plan.sharingRecords.length} Bidang)
                                </span>
                              )}
                              {plan.foreignFileCount > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-black">
                                  {plan.foreignFileCount} File Tercampur
                                </span>
                              )}
                              <a
                                href={`https://drive.google.com/drive/folders/${plan.folderId}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[10px] text-sky-300 hover:text-sky-200 underline font-mono"
                              >
                                <span>{plan.folderId}</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>

                            {plan.sharingRecords.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="text-slate-400 font-semibold">Pemilik ID Folder Lama ini:</span>
                                {plan.sharingRecords.map(sr => {
                                  const sKey = getRecordUniqueKey(sr);
                                  const isPrimary = sKey === plan.primaryRecordKey;
                                  return (
                                    <label
                                      key={sKey}
                                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer transition-all ${
                                        isPrimary
                                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-bold'
                                          : 'bg-rose-500/10 border-rose-400/30 text-rose-200 hover:border-rose-400'
                                      }`}
                                    >
                                      <input
                                        type="radio"
                                        name={`primary_${plan.folderId}`}
                                        checked={isPrimary}
                                        disabled={isProcessing}
                                        onChange={() => updateRecoveryPlanPrimary(plan.folderId, sKey)}
                                      />
                                      <span>
                                        No.{sr.NOBID} {sr.NAMA || '(Tanpa Nama)'}
                                      </span>
                                      <span className="text-[9px] uppercase px-1 rounded bg-slate-900/80">
                                        {isPrimary ? 'Pakai ID Lama' : 'Buat ID Baru'}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* File Rows */}
                        {plan.files.length === 0 ? (
                          <div className="p-4 text-center text-[11px] text-slate-400">
                            Folder ini kosong (tidak ada file di dalamnya). Jika ID Drive kembar, klik <strong>Eksekusi Pisah</strong> di atas untuk langsung membuatkan folder &amp; ID baru bagi bidang kedua.
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-72 overflow-y-auto">
                            <table className="w-full text-left text-[11px] border-collapse">
                              <thead className="sticky top-0 bg-slate-900 text-slate-400 text-[10px] uppercase border-b border-white/10">
                                <tr>
                                  <th className="py-2 px-2.5 text-center w-14">Pindah</th>
                                  <th className="py-2 px-2.5">Nama File &amp; Lokasi Sekarang</th>
                                  <th className="py-2 px-2.5 text-center w-16">Intip</th>
                                  <th className="py-2 px-2.5 min-w-[230px]">Bidang Tujuan</th>
                                  <th className="py-2 px-2.5 min-w-[175px]">Slot / Kategori Berkas</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/5">
                                {plan.files.map(file => {
                                  const canMoveOut =
                                    Boolean(file.targetRecordKey) && file.targetRecordKey !== plan.primaryRecordKey;
                                  return (
                                    <tr
                                      key={file.fileId}
                                      className={`${
                                        file.shouldMove && canMoveOut
                                          ? 'bg-amber-500/10'
                                          : file.matchStatus === 'FOREIGN_PARCEL'
                                          ? 'bg-rose-500/5'
                                          : ''
                                      } hover:bg-white/5`}
                                    >
                                      <td className="py-2 px-2.5 text-center">
                                        <input
                                          type="checkbox"
                                          checked={file.shouldMove && canMoveOut}
                                          disabled={isProcessing || !canMoveOut}
                                          onChange={(e) =>
                                            updateRecoveryFileItem(plan.folderId, file.fileId, {
                                              shouldMove: e.target.checked
                                            })
                                          }
                                          className="rounded border-slate-600 text-amber-500 focus:ring-amber-500 cursor-pointer"
                                          title={
                                            canMoveOut
                                              ? 'Centang untuk memindahkan file ini ke bidang tujuan'
                                              : 'Pilih Bidang Tujuan selain pemilik lama untuk mengaktifkan pindah file'
                                          }
                                        />
                                      </td>
                                      <td className="py-2 px-2.5">
                                        <div className="font-mono font-bold text-slate-100 break-all">{file.name}</div>
                                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px]">
                                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-white/10">
                                            {file.currentSubfolderName}
                                          </span>
                                          {file.isArchived && (
                                            <span className="px-1.5 py-0.5 rounded bg-slate-700 text-amber-200 font-bold">
                                              Arsip
                                            </span>
                                          )}
                                          <span
                                            className={`font-semibold ${
                                              file.matchStatus === 'FOREIGN_PARCEL'
                                                ? 'text-amber-300'
                                                : file.matchStatus === 'MATCH_PRIMARY'
                                                ? 'text-emerald-300'
                                                : 'text-slate-400'
                                            }`}
                                          >
                                            {file.matchReason}
                                          </span>
                                        </div>
                                      </td>
                                      <td className="py-2 px-2.5 text-center">
                                        <button
                                          type="button"
                                          disabled={isProcessing}
                                          onClick={() => handleOpenRecoveryPreview(file)}
                                          className="px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/40 text-sky-200 border border-sky-400/30 inline-flex items-center gap-1 text-[10px] font-bold cursor-pointer"
                                          title="Intip isi file langsung dari Drive sebelum dipindahkan"
                                        >
                                          <Eye className="w-3 h-3" />
                                          <span>Intip</span>
                                        </button>
                                      </td>
                                      <td className="py-2 px-2.5">
                                        <select
                                          value={file.targetRecordKey}
                                          disabled={isProcessing}
                                          onChange={(e) => {
                                            const nextTarget = e.target.value;
                                            updateRecoveryFileItem(plan.folderId, file.fileId, {
                                              targetRecordKey: nextTarget,
                                              shouldMove: Boolean(nextTarget) && nextTarget !== plan.primaryRecordKey
                                            });
                                          }}
                                          className="w-full px-2 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] font-bold text-white"
                                        >
                                          <option value="">-- Pilih Bidang Tujuan --</option>
                                          {plan.candidateRecords.map(cand => {
                                            const cKey = getRecordUniqueKey(cand);
                                            const isPrim = cKey === plan.primaryRecordKey;
                                            return (
                                              <option key={cKey} value={cKey}>
                                                {isPrim ? '✓ [Utama] ' : '➔ '}
                                                No.{cand.NOBID} — {cand.NAMA || '(Tanpa Nama)'} ({cand.SPAN})
                                              </option>
                                            );
                                          })}
                                        </select>
                                        {primaryRec && file.targetRecordKey === plan.primaryRecordKey && (
                                          <div className="text-[10px] text-emerald-400/80 mt-0.5">
                                            Tetap di folder No.{primaryRec.NOBID}
                                          </div>
                                        )}
                                      </td>
                                      <td className="py-2 px-2.5">
                                        <select
                                          value={file.selectedSlot}
                                          disabled={isProcessing}
                                          onChange={(e) =>
                                            updateRecoveryFileItem(plan.folderId, file.fileId, {
                                              selectedSlot: e.target.value as RecoverySlotField
                                            })
                                          }
                                          className="w-full px-2 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] text-slate-200"
                                        >
                                          <option value="">(Pertahankan subfolder asal)</option>
                                          <option value="FORM_INVENT">4. Form Invent (PDF Formulir)</option>
                                          {REVERSE_DRIVE_SLOT_OPTIONS.map(opt => (
                                            <option key={String(opt.field)} value={String(opt.field)}>
                                              {opt.shortLabel} ({opt.subfolder.split('.')[0]})
                                            </option>
                                          ))}
                                        </select>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Progress Bar when processing */}
          {isProcessing && progressInfo && (
            <div className="p-4 bg-slate-950 border border-amber-500/40 rounded-2xl space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-amber-300 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-amber-400" />
                  {progressInfo.message}
                </span>
                <span className="text-slate-300 font-mono">
                  {progressInfo.total > 0 ? `${Math.round((progressInfo.current / progressInfo.total) * 100)}%` : ''}
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-200"
                  style={{
                    width: `${progressInfo.total > 0 ? Math.min(100, Math.round((progressInfo.current / progressInfo.total) * 100)) : 20}%`
                  }}
                />
              </div>
            </div>
          )}

          {/* Feedback Alert */}
          {feedback && (
            <div
              className={`p-4 rounded-2xl border text-xs font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : feedback.type === 'warning'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
              }`}
            >
              <div className="flex items-start gap-3">
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="leading-relaxed">{feedback.message}</div>
              </div>

              {/* If BROKEN_LINK items exist, offer 1-click Google Drive Full Scope Refresh */}
              {auditSummary.BROKEN_LINK > 0 && onRequestGoogleAuth && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleRefreshFullDriveScope}
                  className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shrink-0 flex items-center gap-1.5 cursor-pointer shadow-md"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>Perbarui Izin Akses Penuh Google Drive</span>
                </button>
              )}
            </div>
          )}

          {/* Tabel Daftar Bidang + Tombol Centang / Pilih Batch */}
          <div className="space-y-3">
            {/* Bar Kontrol Filter Status & Pilihan Centang Cepat */}
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 bg-slate-950/70 p-3 rounded-2xl border border-white/10">
              {/* Filter Kategori Status */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAuditFilter('ALL')}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                    auditFilter === 'ALL'
                      ? 'bg-white text-slate-950'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Semua ({auditSummary.total})
                </button>
                {auditItems && (
                  <>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('ISSUE_ONLY')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'ISSUE_ONLY'
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-900 text-amber-300 hover:bg-slate-800'
                      }`}
                    >
                      Perlu Tindakan ({auditSummary.issueTotal})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('WRONG_LOCATION')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'WRONG_LOCATION'
                          ? 'bg-indigo-400 text-slate-950'
                          : 'bg-slate-900 text-indigo-300 hover:bg-slate-800'
                      }`}
                    >
                      Salah Lokasi / Pindah ({auditSummary.WRONG_LOCATION})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('NAME_MISMATCH')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'NAME_MISMATCH'
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-900 text-amber-300 hover:bg-slate-800'
                      }`}
                    >
                      Nama Tidak Pas ({auditSummary.NAME_MISMATCH})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('DUPLICATE_FOLDERS')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'DUPLICATE_FOLDERS'
                          ? 'bg-purple-400 text-slate-950'
                          : 'bg-slate-900 text-purple-300 hover:bg-slate-800'
                      }`}
                    >
                      Duplikat Folder ({auditSummary.DUPLICATE_FOLDERS})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('MISSING_DB_LINK')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'MISSING_DB_LINK'
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-slate-900 text-sky-300 hover:bg-slate-800'
                      }`}
                    >
                      Belum Masuk DB ({auditSummary.MISSING_DB_LINK})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('MISSING_FOLDER')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'MISSING_FOLDER'
                          ? 'bg-slate-200 text-slate-950'
                          : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      Belum Ada Folder ({auditSummary.MISSING_FOLDER})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditFilter('SYNCED')}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        auditFilter === 'SYNCED'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-900 text-emerald-300 hover:bg-slate-800'
                      }`}
                    >
                      Sudah Sinkron ({auditSummary.SYNCED})
                    </button>
                  </>
                )}
              </div>

              {/* Tombol Centang Cepat & Pencarian */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleSelectAllFiltered}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
                  <span>Pilih Semua Tampil</span>
                </button>

                {auditItems && auditSummary.issueTotal > 0 && (
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleSelectActionableOnly}
                    className="px-2.5 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 rounded-xl text-[11px] font-bold cursor-pointer"
                  >
                    Pilih yang Perlu Tindakan ({auditSummary.issueTotal})
                  </button>
                )}

                {scopeStats.emptyCount > 0 && (
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleSelectEmptyDbOnly}
                    className="px-2.5 py-1.5 bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 rounded-xl text-[11px] font-bold cursor-pointer"
                  >
                    Pilih yang DB Kosong ({scopeStats.emptyCount})
                  </button>
                )}

                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleDeselectAllFiltered}
                  className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white rounded-xl text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Batal Pilih</span>
                </button>

                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama / nobid..."
                  className="px-3 py-1.5 bg-slate-900 border border-white/15 rounded-xl text-xs text-white focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            {/* Tabel Utama dengan Checkbox per Baris */}
            <div className="border border-white/10 rounded-2xl overflow-hidden bg-slate-950/50">
              <div className="max-h-[360px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-extrabold sticky top-0 z-10 border-b border-white/10">
                    <tr>
                      <th className="py-3 px-3 w-10 text-center">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          disabled={isProcessing || filteredDisplayItems.length === 0}
                          onChange={() => {
                            if (allFilteredSelected) {
                              handleDeselectAllFiltered();
                            } else {
                              handleSelectAllFiltered();
                            }
                          }}
                          className="rounded border-slate-600 text-amber-500 focus:ring-amber-500 cursor-pointer"
                          title="Centang / Batal Centang Semua"
                        />
                      </th>
                      <th className="py-3 px-3">Desa / Span / No</th>
                      <th className="py-3 px-3">Nama Pemilik (DB)</th>
                      <th className="py-3 px-3">Folder di Google Drive / ID di DB</th>
                      <th className="py-3 px-3">Target Standar (DESA_SPAN_NOBID_NAMA)</th>
                      <th className="py-3 px-3 text-center">Status</th>
                      <th className="py-3 px-3 text-right">Aksi Satuan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredDisplayItems.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400">
                          Tidak ada data bidang pada filter ini.
                        </td>
                      </tr>
                    ) : (
                      filteredDisplayItems.map((item, idx) => {
                        const rowKey = getRecordKey(item.record);
                        const isChecked = selectedCodes.has(rowKey);
                        return (
                          <tr
                            key={`${rowKey}_${idx}`}
                            onClick={() => {
                              if (!isProcessing) toggleRowSelection(item);
                            }}
                            className={`transition-colors cursor-pointer ${
                              isChecked ? 'bg-amber-500/[0.07] hover:bg-amber-500/[0.11]' : 'hover:bg-white/[0.02]'
                            }`}
                          >
                            <td
                              className="py-2.5 px-3 text-center"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={isProcessing}
                                onChange={() => toggleRowSelection(item)}
                                className="rounded border-slate-600 text-amber-500 focus:ring-amber-500 cursor-pointer"
                              />
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-200 whitespace-nowrap">
                              <div className="font-bold text-white">{item.desa}</div>
                              <div className="text-slate-400">
                                {item.span} · No. <span className="text-amber-300 font-bold">{item.nobid}</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-bold text-white">
                              {item.nama}
                            </td>
                            <td
                              className="py-2.5 px-3 font-mono text-[11px]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {item.currentDriveFolderId ? (
                                <div className="space-y-1">
                                    <a
                                      href={`https://drive.google.com/drive/folders/${item.currentDriveFolderId}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`inline-flex items-center gap-1.5 hover:underline ${
                                        item.status === 'WRONG_LOCATION'
                                          ? 'text-indigo-300 font-bold'
                                          : item.status === 'NAME_MISMATCH'
                                          ? 'text-amber-300 font-bold'
                                          : item.status === 'DUPLICATE_FOLDERS'
                                          ? 'text-purple-300 font-bold'
                                          : 'text-emerald-300'
                                      }`}
                                    >
                                      <span>{item.currentDriveFolderName}</span>
                                      <ExternalLink className="w-3 h-3 shrink-0" />
                                    </a>
                                    {item.status === 'WRONG_LOCATION' && (
                                      <div className="text-[10px] text-indigo-200/90 bg-indigo-500/15 border border-indigo-400/30 rounded-md px-2 py-0.5 inline-block">
                                        Drive: <span className="text-rose-300 font-bold">{item.actualParentDesaName || '?'} / {item.actualParentSpanName || '?'}</span>
                                        {' → '}
                                        Target: <span className="text-emerald-300 font-bold">{item.expectedDesaFolderName || `DESA ${item.desa}`} / {item.expectedSpanFolderName || `SPAN ${item.span}`}</span>
                                      </div>
                                    )}
                                    {item.duplicateFolderNames && item.duplicateFolderNames.length > 0 && (
                                      <div className="text-[10px] text-purple-300">
                                        + Duplikat: {item.duplicateFolderNames.join(', ')}
                                      </div>
                                    )}
                                </div>
                              ) : (
                                <span className="text-slate-500 italic">{item.currentDriveFolderName}</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-emerald-300 font-semibold">
                              <div className="flex items-center gap-1.5">
                                <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                                <span>{item.expectedFolderName}</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              {renderStatusBadge(item)}
                              {duplicateFolderIdSet.has(extractDriveFolderId(item.dbFolderValue || item.currentDriveFolderId || '')) && (
                                <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[9px] font-black">
                                  <KeyRound className="w-2.5 h-2.5" />
                                  ID Kembar di DB
                                </div>
                              )}
                            </td>
                            <td
                              className="py-2.5 px-3 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {auditItems && item.status === 'SYNCED' ? (
                                <span className="text-[11px] text-emerald-400 font-bold inline-flex items-center gap-1">
                                  <Check className="w-3.5 h-3.5" /> Sesuai
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isProcessing}
                                  onClick={() => handleExecuteWorkflowBatch(new Set<string>([rowKey]))}
                                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border ${
                                    item.status === 'WRONG_LOCATION'
                                      ? 'bg-indigo-500/25 hover:bg-indigo-500 text-indigo-200 hover:text-white border-indigo-400/50'
                                      : 'bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border-amber-500/40'
                                  }`}
                                >
                                  {item.status === 'WRONG_LOCATION'
                                    ? 'Pindah & Rename'
                                    : item.status === 'NAME_MISMATCH'
                                    ? 'Rename Folder'
                                    : item.status === 'DUPLICATE_FOLDERS'
                                    ? 'Gabung & Sinkron'
                                    : item.status === 'MISSING_DB_LINK'
                                    ? 'Tautkan ke DB'
                                    : 'Proses Workflow'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-950/90 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3 text-[11px] text-slate-400 shrink-0">
          <div>
            Format Standar Nama Folder Bidang: <code className="text-amber-300 font-mono">&lt;DESA&gt;_&lt;SPAN&gt;_&lt;NOBID&gt;_&lt;NAMA&gt;</code> (Contoh: <code className="text-emerald-300 font-mono">{scopedRecords[0] ? buildSanitizedParcelFolderName(scopedRecords[0]) : 'KEBRAON_T23_LLG1_1_PARTO'}</code>)
          </div>
          <button
            type="button"
            disabled={isProcessing}
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-xl transition-all cursor-pointer"
          >
            Tutup Panel
          </button>
        </div>

        {/* Lightbox Intip Berkas saat Recovery */}
        {recoveryPreviewFile && (
          <div
            className="fixed inset-0 z-[130] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4"
            onClick={() => setRecoveryPreviewFile(null)}
          >
            <div
              className="bg-slate-900 border border-white/15 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 bg-slate-950 border-b border-white/10 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-black text-white truncate">{recoveryPreviewFile.name}</div>
                  <div className="text-[10px] text-slate-400">{recoveryPreviewFile.currentSubfolderName}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setRecoveryPreviewZoom(z => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    title="Perkecil"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecoveryPreviewZoom(z => Math.min(3, Number((z + 0.25).toFixed(2))))}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    title="Perbesar"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecoveryPreviewRotate(r => (r + 90) % 360)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    title="Putar 90°"
                  >
                    <RotateCw className="w-4 h-4" />
                  </button>
                  <a
                    href={recoveryPreviewFile.webViewLink}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Buka di Drive</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setRecoveryPreviewFile(null)}
                    className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/40 text-rose-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-auto bg-slate-950/80 flex items-center justify-center p-4 min-h-[380px]">
                {isLoadingRecoveryPreview ? (
                  <div className="flex flex-col items-center gap-2 text-slate-300 text-xs">
                    <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
                    <span>Mengambil pratinjau berkas dari Google Drive...</span>
                  </div>
                ) : recoveryPreviewError ? (
                  <div className="text-center space-y-2 text-xs text-rose-300">
                    <FileText className="w-8 h-8 mx-auto text-rose-400" />
                    <p>{recoveryPreviewError}</p>
                  </div>
                ) : recoveryPreviewMedia?.isPdf || recoveryPreviewFile.mimeType.includes('pdf') ? (
                  <iframe
                    src={recoveryPreviewMedia?.imageUrl}
                    title={recoveryPreviewFile.name}
                    className="w-full h-[68vh] rounded-xl bg-white"
                  />
                ) : recoveryPreviewMedia?.imageUrl ? (
                  <img
                    src={recoveryPreviewMedia.imageUrl}
                    alt={recoveryPreviewFile.name}
                    style={{
                      transform: `scale(${recoveryPreviewZoom}) rotate(${recoveryPreviewRotate}deg)`,
                      transition: 'transform 0.15s ease'
                    }}
                    className="max-h-[68vh] object-contain rounded-lg shadow-xl"
                  />
                ) : (
                  <div className="text-xs text-slate-400">Pratinjau tidak tersedia, gunakan tombol Buka di Drive.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
