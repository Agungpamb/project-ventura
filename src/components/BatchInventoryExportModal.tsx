import React, { useState, useRef, useEffect, useMemo } from 'react';
import JSZip from 'jszip';
import {
  X,
  FileDown,
  Cloud,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  FileText,
  Lock,
  Archive,
  StopCircle,
  RotateCcw,
  FolderTree,
  Trash2
} from 'lucide-react';
import { type LandRecord, type InventoryFormPdfConfig } from '../types';
import { generateInventoryPDF, getVendorPresetDefaults } from '../lib/pdfGenerator';
import { getCoordinateProjectionOption } from '../lib/geoUtils';
import { getRecordUniqueKey } from '../lib/parcelManagement';
import { markFormInventPrintCompleted } from '../lib/printQueueStorage';
import {
  buildSanitizedFileName,
  findOrCreateFolder,
  getOrCreateParcelFolderHierarchy,
  collectClaimedDriveFolderIds,
  uploadFileToDrive,
  archiveReplacedParcelFiles,
  PARCEL_ARCHIVE_SUBFOLDER
} from '../lib/googleApi';

interface BatchInventoryExportModalProps {
  isOpen: boolean;
  records: LandRecord[];
  allRecords?: LandRecord[];
  onClose: () => void;
  onRemoveRecord?: (recordKey: string) => void;
  activeProjectId?: string;
  activeProjectName?: string;
  inventoryPdfConfig?: InventoryFormPdfConfig;
  loadedGeoJSONs?: any[];
  uploadsFolderId?: string;
  accessToken?: string | null;
  role?: 'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY' | 'GUEST' | null;
  completedByName?: string;
  onRequestGoogleAuth?: () => Promise<string | null>;
  onUpdateRecord?: (updatedRecord: LandRecord) => Promise<void>;
  onBatchDriveSuccess?: (completedRecordKeys: string[]) => void;
}

type ItemStatus = 'pending' | 'processing' | 'success' | 'error' | 'skipped';

interface ItemProgressState {
  status: ItemStatus;
  message?: string;
  fileName?: string;
  driveFileUrl?: string;
  driveFolderUrl?: string;
}

const sanitizeFolderPart = (raw: string, fallback: string): string => {
  const clean = (raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return clean || fallback;
};

export default function BatchInventoryExportModal({
  isOpen,
  records,
  allRecords,
  onClose,
  onRemoveRecord,
  activeProjectId,
  activeProjectName,
  inventoryPdfConfig,
  loadedGeoJSONs,
  uploadsFolderId,
  accessToken,
  role,
  completedByName,
  onRequestGoogleAuth,
  onUpdateRecord,
  onBatchDriveSuccess
}: BatchInventoryExportModalProps) {
  const [busyMode, setBusyMode] = useState<'idle' | 'zip' | 'drive'>('idle');
  const [groupZipBySubfolder, setGroupZipBySubfolder] = useState<boolean>(true);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [totalInRun, setTotalInRun] = useState<number>(0);
  const [stepLabel, setStepLabel] = useState<string>('');
  const [itemStates, setItemStates] = useState<Record<string, ItemProgressState>>({});
  const [summaryBanner, setSummaryBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const processingLockRef = useRef<boolean>(false);
  const cancelRequestedRef = useRef<boolean>(false);

  // Reset run status whenever modal opens fresh
  useEffect(() => {
    if (isOpen) {
      setBusyMode('idle');
      setCurrentIndex(0);
      setTotalInRun(0);
      setStepLabel('');
      setSummaryBanner(null);
      setItemStates({});
      processingLockRef.current = false;
      cancelRequestedRef.current = false;
    }
  }, [isOpen]);

  const distinctDesas = useMemo(() => {
    const s = new Set<string>();
    records.forEach((r) => {
      if (r.DESA && r.DESA.trim()) s.add(r.DESA.trim().toUpperCase());
    });
    return Array.from(s);
  }, [records]);

  const failedRecords = useMemo(() => {
    return records.filter((r) => itemStates[getRecordUniqueKey(r)]?.status === 'error');
  }, [records, itemStates]);

  if (!isOpen) return null;

  const isBusy = busyMode !== 'idle';
  const kopName =
    inventoryPdfConfig?.headerCompanyName ||
    getVendorPresetDefaults(inventoryPdfConfig?.vendorPreset).headerCompanyName ||
    'PT SURVEYOR INDONESIA';
  const projOpt = getCoordinateProjectionOption(inventoryPdfConfig?.coordinateProjection);
  const progressPct = totalInRun > 0 ? Math.min(100, Math.round((currentIndex / totalInRun) * 100)) : 0;

  const handleSafeClose = () => {
    if (processingLockRef.current || isBusy) return;
    onClose();
  };

  const handleRequestCancel = () => {
    cancelRequestedRef.current = true;
    setStepLabel('Menghentikan proses setelah bidang yang sedang diproses selesai...');
  };

  const buildZipFilename = (count: number) => {
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const scope =
      distinctDesas.length === 1
        ? sanitizeFolderPart(distinctDesas[0], 'DESA')
        : sanitizeFolderPart(activeProjectName || 'PROYEK', 'PROYEK').slice(0, 28);
    return `BATCH_FORM_INVENT_${scope}_${count}BIDANG_${today}.zip`;
  };

  // =========================================================================
  // 1. BATCH DOWNLOAD AS SINGLE .ZIP FILE (CLIENT-SIDE, 0 MB FIREBASE QUOTA)
  // =========================================================================
  const runBatchZip = async (targetRecords: LandRecord[]) => {
    if (processingLockRef.current || isBusy || targetRecords.length === 0) return;
    processingLockRef.current = true;
    cancelRequestedRef.current = false;
    setBusyMode('zip');
    setSummaryBanner(null);
    setTotalInRun(targetRecords.length);
    setCurrentIndex(0);

    const initialMap: Record<string, ItemProgressState> = {};
    targetRecords.forEach((r) => {
      initialMap[getRecordUniqueKey(r)] = { status: 'pending' };
    });
    setItemStates((prev) => ({ ...prev, ...initialMap }));

    const zip = new JSZip();
    const usedZipPaths = new Set<string>();
    let successCount = 0;
    let errorCount = 0;
    let assetWarnCount = 0;
    let cancelled = false;

    try {
      for (let i = 0; i < targetRecords.length; i++) {
        if (cancelRequestedRef.current) {
          cancelled = true;
          for (let j = i; j < targetRecords.length; j++) {
            const skipKey = getRecordUniqueKey(targetRecords[j]);
            setItemStates((prev) => ({
              ...prev,
              [skipKey]: { status: 'skipped', message: 'Dibatalkan' }
            }));
          }
          break;
        }

        const rec = targetRecords[i];
        const key = getRecordUniqueKey(rec);
        const baseFileName = buildSanitizedFileName('FORM_INVENT', rec, 'pdf');

        setCurrentIndex(i + 1);
        setStepLabel(
          `[${i + 1}/${targetRecords.length}] Menyusun PDF 4 halaman: No. ${rec.NOBID || '-'} (${rec.NAMA || rec.CODE || '-'})...`
        );
        setItemStates((prev) => ({
          ...prev,
          [key]: { status: 'processing', fileName: baseFileName, message: 'Menyusun PDF...' }
        }));

        try {
          const itemWarnings: string[] = [];
          const docInstance = await generateInventoryPDF(
            rec,
            activeProjectName || 'KOMPENSASI JALUR TRANSMISI',
            {
              pdfConfig: inventoryPdfConfig,
              projectId: activeProjectId,
              projectGeoJSONs: loadedGeoJSONs,
              allRecords,
              accessToken,
              onAssetWarnings: (warns) => {
                itemWarnings.push(...warns);
              }
            }
          );

          const pdfBlob = docInstance.output('blob');
          const prefixPath = groupZipBySubfolder
            ? `${sanitizeFolderPart(rec.DESA, 'TANPA_DESA')}/${sanitizeFolderPart(rec.SPAN, 'TANPA_SPAN')}/`
            : '';

          // Ensure unique entry path inside the ZIP archive
          let zipPath = `${prefixPath}${baseFileName}`;
          let dupIdx = 2;
          while (usedZipPaths.has(zipPath.toLowerCase())) {
            const dot = baseFileName.lastIndexOf('.');
            const uniqueName =
              dot > 0
                ? `${baseFileName.slice(0, dot)}_${dupIdx}${baseFileName.slice(dot)}`
                : `${baseFileName}_${dupIdx}`;
            zipPath = `${prefixPath}${uniqueName}`;
            dupIdx++;
          }
          usedZipPaths.add(zipPath.toLowerCase());

          zip.file(zipPath, pdfBlob);
          successCount++;
          if (itemWarnings.length > 0) assetWarnCount++;
          setItemStates((prev) => ({
            ...prev,
            [key]: {
              status: 'success',
              fileName: baseFileName,
              message:
                itemWarnings.length > 0
                  ? `Masuk ZIP (aset parsial: ${itemWarnings.length})`
                  : 'Masuk arsip ZIP'
            }
          }));
        } catch (itemErr: any) {
          errorCount++;
          console.error(`Gagal generate PDF batch untuk ${rec.CODE || rec.NOBID}:`, itemErr);
          setItemStates((prev) => ({
            ...prev,
            [key]: {
              status: 'error',
              fileName: baseFileName,
              message: itemErr?.message || 'Gagal generate PDF'
            }
          }));
        }

        // Yield briefly to keep progress UI smooth & responsive
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      if (successCount > 0) {
        setStepLabel(`Mengemas ${successCount} berkas PDF ke dalam file .zip...`);
        const zipBlob = await zip.generateAsync({
          type: 'blob',
          compression: 'DEFLATE',
          compressionOptions: { level: 6 }
        });

        const zipFileName = buildZipFilename(successCount);
        const url = URL.createObjectURL(zipBlob);
        const link = document.createElement('a');
        link.href = url;
        link.download = zipFileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 5000);

        if (cancelled) {
          setSummaryBanner({
            type: 'warning',
            text: `Proses dihentikan. ${successCount} PDF yang sudah selesai tetap berhasil diunduh dalam "${zipFileName}".`
          });
        } else if (errorCount > 0) {
          setSummaryBanner({
            type: 'warning',
            text: `Selesai dengan catatan: ${successCount} PDF berhasil diunduh ke "${zipFileName}", ${errorCount} bidang gagal. Anda bisa coba ulang khusus bidang yang gagal.`
          });
        } else if (assetWarnCount > 0) {
          setSummaryBanner({
            type: 'warning',
            text: `ZIP "${zipFileName}" terunduh (${successCount} PDF), namun ${assetWarnCount} bidang mengalami foto/COG lambat dimuat karena koneksi. Untuk Push ke Drive tanpa bolong, gunakan akun Admin dengan Wi-Fi stabil.`
          });
        } else {
          setSummaryBanner({
            type: 'success',
            text: `Mantap! Seluruh ${successCount} Formulir Inventarisasi berhasil dikemas & diunduh sebagai "${zipFileName}".`
          });
        }
      } else {
        setSummaryBanner({
          type: 'error',
          text: cancelled
            ? 'Proses dibatalkan sebelum ada PDF yang selesai dibuat.'
            : 'Tidak ada PDF yang berhasil dibuat. Periksa rincian error pada daftar di bawah.'
        });
      }
    } catch (err: any) {
      setSummaryBanner({
        type: 'error',
        text: `Gagal mengemas file ZIP: ${err?.message || err}`
      });
    } finally {
      processingLockRef.current = false;
      cancelRequestedRef.current = false;
      setBusyMode('idle');
      setStepLabel('');
    }
  };

  // =========================================================================
  // 2. BATCH PUSH TO GOOGLE DRIVE (INTO EACH PARCEL'S OWN "4. Form Invent")
  // =========================================================================
  const runBatchPushToDrive = async (targetRecords: LandRecord[]) => {
    if (processingLockRef.current || isBusy || targetRecords.length === 0) return;
    processingLockRef.current = true;
    cancelRequestedRef.current = false;
    setBusyMode('drive');
    setSummaryBanner(null);
    setTotalInRun(targetRecords.length);
    setCurrentIndex(0);

    const initialMap: Record<string, ItemProgressState> = {};
    targetRecords.forEach((r) => {
      initialMap[getRecordUniqueKey(r)] = { status: 'pending' };
    });
    setItemStates((prev) => ({ ...prev, ...initialMap }));

    let successCount = 0;
    let errorCount = 0;
    let cancelled = false;
    const pushedSuccessKeys: string[] = [];

    try {
      // 1. Acquire/verify OAuth token ONCE upfront
      let validToken =
        accessToken && accessToken !== 'GUEST_BYPASS' && accessToken !== 'null'
          ? accessToken
          : null;

      if (!validToken && onRequestGoogleAuth) {
        setStepLabel('Meminta izin koneksi Google Drive...');
        validToken = await onRequestGoogleAuth();
      }

      if (!validToken || validToken === 'GUEST_BYPASS' || validToken === 'null') {
        throw new Error(
          'Koneksi Google Drive belum aktif. Silakan hubungkan akun Google terlebih dahulu untuk Push Batch ke Drive.'
        );
      }

      // 2. Resolve root uploads folder ONCE upfront
      setStepLabel('Menyiapkan folder induk Google Drive proyek...');
      const mainFolderId =
        uploadsFolderId && uploadsFolderId !== 'guest_bypass'
          ? uploadsFolderId
          : await findOrCreateFolder(validToken, 'SIP_Berkas_Pertanahan_Desa');

      // 3. Process each checked parcel sequentially into its OWN folder hierarchy
      for (let i = 0; i < targetRecords.length; i++) {
        if (cancelRequestedRef.current) {
          cancelled = true;
          for (let j = i; j < targetRecords.length; j++) {
            const skipKey = getRecordUniqueKey(targetRecords[j]);
            setItemStates((prev) => ({
              ...prev,
              [skipKey]: { status: 'skipped', message: 'Dibatalkan' }
            }));
          }
          break;
        }

        const rec = targetRecords[i];
        const key = getRecordUniqueKey(rec);
        const pdfFileName = buildSanitizedFileName('FORM_INVENT', rec, 'pdf');

        setCurrentIndex(i + 1);
        setStepLabel(
          `[${i + 1}/${targetRecords.length}] Generate & Upload ke folder masing-masing: No. ${rec.NOBID || '-'} (${rec.NAMA || rec.CODE || '-'})...`
        );
        setItemStates((prev) => ({
          ...prev,
          [key]: { status: 'processing', fileName: pdfFileName, message: 'Generate PDF...' }
        }));

        try {
          const docInstance = await generateInventoryPDF(
            rec,
            activeProjectName || 'KOMPENSASI JALUR TRANSMISI',
            {
              pdfConfig: inventoryPdfConfig,
              projectId: activeProjectId,
              projectGeoJSONs: loadedGeoJSONs,
              allRecords,
              accessToken: validToken,
              strictAssetRender: true
            }
          );
          const pdfBlob = docInstance.output('blob');
          const pdfFile = new File([pdfBlob], pdfFileName, { type: 'application/pdf' });

          setItemStates((prev) => ({
            ...prev,
            [key]: { status: 'processing', fileName: pdfFileName, message: 'Menyiapkan folder bidang...' }
          }));

          const hierarchy = await getOrCreateParcelFolderHierarchy(
            validToken,
            mainFolderId,
            rec,
            '4. Form Invent',
            { claimedFolderIds: collectClaimedDriveFolderIds(records, rec) }
          );

          setItemStates((prev) => ({
            ...prev,
            [key]: { status: 'processing', fileName: pdfFileName, message: 'Mengunggah ke Drive...' }
          }));

          const uploadRes = await uploadFileToDrive(
            validToken,
            pdfFile,
            'FORM_INVENT',
            rec,
            hierarchy.targetFolderId
          );

          // Archive any older Form Invent PDF into sibling "5. Arsip"
          const archiveRes = await archiveReplacedParcelFiles({
            accessToken: validToken,
            parcelFolderId: hierarchy.parcelFolderId,
            targetFolderId: hierarchy.targetFolderId,
            newFileId: uploadRes.fileId,
            docTypeTag: 'FORM_INVENT'
          });

          // Persist DRIVE_FOLDER_ID if newly created / missing
          if (onUpdateRecord && hierarchy.parcelFolderId && rec.DRIVE_FOLDER_ID !== hierarchy.parcelFolderId) {
            try {
              await onUpdateRecord({
                ...rec,
                DRIVE_FOLDER_ID: hierarchy.parcelFolderId
              });
            } catch (syncErr) {
              console.warn(`PDF ${pdfFileName} terunggah, namun update DRIVE_FOLDER_ID gagal:`, syncErr);
            }
          }

          successCount++;
          pushedSuccessKeys.push(key);
          setItemStates((prev) => ({
            ...prev,
            [key]: {
              status: 'success',
              fileName: pdfFileName,
              message:
                archiveRes.archivedCount > 0
                  ? `Tersimpan di "4. Form Invent" (${archiveRes.archivedCount} lama → ${PARCEL_ARCHIVE_SUBFOLDER})`
                  : 'Tersimpan di "4. Form Invent"',
              driveFileUrl: uploadRes?.webViewLink || undefined,
              driveFolderUrl: hierarchy.targetFolderId
                ? `https://drive.google.com/drive/folders/${hierarchy.targetFolderId}`
                : undefined
            }
          }));
        } catch (itemErr: any) {
          errorCount++;
          console.error(`Gagal push Form Invent batch untuk ${rec.CODE || rec.NOBID}:`, itemErr);
          setItemStates((prev) => ({
            ...prev,
            [key]: {
              status: 'error',
              fileName: pdfFileName,
              message: itemErr?.message || 'Gagal unggah ke Drive'
            }
          }));
        }

        await new Promise((resolve) => setTimeout(resolve, 60));
      }

      if (pushedSuccessKeys.length > 0 && activeProjectId) {
        try {
          await markFormInventPrintCompleted(
            activeProjectId,
            pushedSuccessKeys,
            completedByName || 'Admin Kantor'
          );
          onBatchDriveSuccess?.(pushedSuccessKeys);
        } catch (queueErr) {
          console.warn('Gagal update status antrean cetak ke COMPLETED:', queueErr);
        }
      }

      if (cancelled) {
        setSummaryBanner({
          type: 'warning',
          text: `Proses dihentikan. ${successCount} berkas sudah masuk ke folder Google Drive masing-masing, ${errorCount} gagal.`
        });
      } else if (errorCount > 0) {
        setSummaryBanner({
          type: 'warning',
          text: `Push Batch selesai dengan catatan: ${successCount} berhasil masuk ke folder masing-masing, ${errorCount} gagal. Klik "Coba Ulang Yang Gagal" untuk mengulang.`
        });
      } else {
        setSummaryBanner({
          type: 'success',
          text: `Mantap! Seluruh ${successCount} Formulir Inventarisasi berhasil di-push ke subfolder "4. Form Invent" pada folder Google Drive masing-masing bidang.`
        });
      }
    } catch (err: any) {
      setSummaryBanner({
        type: 'error',
        text: err?.message || 'Gagal menjalankan Push Batch ke Google Drive.'
      });
    } finally {
      processingLockRef.current = false;
      cancelRequestedRef.current = false;
      setBusyMode('idle');
      setStepLabel('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto no-print"
      onClick={handleSafeClose}
    >
      <div
        className="w-full max-w-2xl bg-slate-900 border border-white/15 rounded-3xl shadow-2xl overflow-hidden animate-scaleUp my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-slate-950 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
              <Archive className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-white truncate">
                Batch Ekspor Formulir Inventarisasi ({records.length} Bidang)
              </h3>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Download 1 File .ZIP atau Push ke Folder Google Drive Masing-Masing
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            disabled={isBusy}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
            title={isBusy ? 'Menunggu proses batch selesai...' : 'Tutup'}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Config Info Bar */}
          <div className="p-3 bg-slate-950/80 border border-white/10 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-bold">
                {records.length} Bidang Dicentang
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-white/10 text-slate-300 font-mono">
                Kop: {kopName}
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-white/10 text-slate-300 font-mono">
                {projOpt.shortName}
              </span>
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={groupZipBySubfolder}
                disabled={isBusy}
                onChange={(e) => setGroupZipBySubfolder(e.target.checked)}
                className="accent-sky-400 rounded cursor-pointer"
              />
              <FolderTree className="w-3.5 h-3.5 text-amber-400" />
              <span>Subfolder DESA/SPAN di ZIP</span>
            </label>
          </div>

          {/* Progress Bar when Busy */}
          {isBusy && (
            <div className="p-4 bg-sky-950/50 border border-sky-500/40 rounded-2xl space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sky-200 text-xs font-bold min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0 text-sky-400" />
                  <span className="truncate">{stepLabel || 'Memproses batch PDF...'}</span>
                </div>
                <span className="text-xs font-mono font-black text-sky-300 shrink-0">
                  {currentIndex}/{totalInRun} ({progressPct}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-950 rounded-full overflow-hidden border border-white/10">
                <div
                  className="h-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                <span className="flex items-center gap-1">
                  <Lock className="w-3 h-3 text-amber-400" />
                  Tombol dikunci otomatis selama proses agar tidak terklik ganda.
                </span>
                <button
                  type="button"
                  onClick={handleRequestCancel}
                  className="px-2.5 py-1 bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/40 rounded-lg font-bold flex items-center gap-1 cursor-pointer transition"
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  <span>Hentikan</span>
                </button>
              </div>
            </div>
          )}

          {/* Summary Feedback Banner */}
          {summaryBanner && (
            <div
              className={`p-3.5 rounded-2xl border text-xs flex items-start gap-2.5 ${
                summaryBanner.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                  : summaryBanner.type === 'warning'
                  ? 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                  : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
              }`}
            >
              {summaryBanner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 space-y-2">
                <p className="font-semibold leading-relaxed">{summaryBanner.text}</p>
                {!isBusy && failedRecords.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void runBatchZip(failedRecords)}
                      className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer border border-white/10"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Ulang ZIP yang Gagal ({failedRecords.length})</span>
                    </button>
                    {role !== 'GUEST' && (
                      <button
                        type="button"
                        onClick={() => void runBatchPushToDrive(failedRecords)}
                        className="px-2.5 py-1 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Ulang Push Drive yang Gagal ({failedRecords.length})</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Action Buttons Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Option 1: Download Batch .ZIP */}
            <button
              type="button"
              disabled={isBusy || records.length === 0}
              onClick={() => void runBatchZip(records)}
              className="p-4 rounded-2xl bg-gradient-to-br from-emerald-600/20 to-emerald-900/20 hover:from-emerald-600/30 hover:to-emerald-900/30 border border-emerald-500/40 text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed group"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 flex items-center justify-center group-hover:scale-105 transition">
                  {busyMode === 'zip' ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <FileDown className="w-5 h-5" />
                  )}
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                  1 FILE .ZIP
                </span>
              </div>
              <div className="text-sm font-black text-white">Download Batch (.zip)</div>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">
                Generate seluruh {records.length} PDF 4 halaman &amp; unduh sekaligus dalam 1 arsip ZIP ke perangkat Anda.
              </p>
            </button>

            {/* Option 2: Push Batch ke Folder Drive Masing-Masing */}
            <button
              type="button"
              disabled={isBusy || records.length === 0 || role === 'GUEST'}
              onClick={() => void runBatchPushToDrive(records)}
              className="p-4 rounded-2xl bg-gradient-to-br from-sky-600/20 to-indigo-900/20 hover:from-sky-600/30 hover:to-indigo-900/30 border border-sky-500/40 text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed group"
              title={
                role === 'GUEST'
                  ? 'Mode Tamu hanya dapat mengunduh ZIP ke perangkat'
                  : 'Generate & unggah setiap PDF ke subfolder 4. Form Invent pada folder bidang masing-masing di Google Drive'
              }
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-500/30 text-sky-300 flex items-center justify-center group-hover:scale-105 transition">
                  {busyMode === 'drive' ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <Cloud className="w-5 h-5" />
                  )}
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-sky-500/20 text-sky-300">
                  PER FOLDER BIDANG
                </span>
              </div>
              <div className="text-sm font-black text-white">Push Batch ke Google Drive</div>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">
                {role === 'GUEST'
                  ? 'Login akun Google terlebih dahulu untuk mengunggah ke Google Drive.'
                  : 'Unggah otomatis setiap PDF ke subfolder "4. Form Invent" di folder masing-masing bidang.'}
              </p>
            </button>
          </div>

          {/* Scrollable List of Selected Parcels & Per-Item Status */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-amber-400" />
                Daftar Bidang yang Akan Diproses ({records.length})
              </span>
              <span className="text-[10px] text-slate-500 font-mono">
                0 MB kuota Firebase
              </span>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-2xl border border-white/10 bg-slate-950/70 divide-y divide-white/5">
              {records.map((rec, idx) => {
                const key = getRecordUniqueKey(rec);
                const st = itemStates[key];
                return (
                  <div
                    key={key}
                    className={`px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                      st?.status === 'processing'
                        ? 'bg-sky-500/10'
                        : st?.status === 'success'
                        ? 'bg-emerald-500/5'
                        : st?.status === 'error'
                        ? 'bg-rose-500/10'
                        : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-[10px] font-mono text-slate-500 w-6 text-right shrink-0">
                        {idx + 1}.
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-amber-300 text-[11px]">
                            No. {rec.NOBID || '-'}
                          </span>
                          <span className="font-bold text-white truncate max-w-[200px]">
                            {rec.NAMA || '-'}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            ({rec.DESA || '-'} · {rec.SPAN || '-'})
                          </span>
                        </div>
                        {st?.message && (
                          <div
                            className={`text-[10px] mt-0.5 truncate ${
                              st.status === 'error'
                                ? 'text-rose-300'
                                : st.status === 'success'
                                ? 'text-emerald-300'
                                : 'text-sky-300'
                            }`}
                          >
                            {st.message}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {st?.status === 'processing' && (
                        <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                      )}
                      {st?.status === 'success' && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      )}
                      {st?.status === 'error' && (
                        <AlertCircle className="w-4 h-4 text-rose-400" />
                      )}
                      {st?.driveFolderUrl && (
                        <a
                          href={st.driveFolderUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-1.5 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/30 text-sky-300 text-[10px] font-bold flex items-center gap-1 border border-sky-500/30"
                          title="Buka folder 4. Form Invent bidang ini di Google Drive"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Folder</span>
                        </a>
                      )}
                      {!isBusy && onRemoveRecord && (
                        <button
                          type="button"
                          onClick={() => onRemoveRecord(key)}
                          className="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                          title="Keluarkan dari daftar batch"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-slate-950 border-t border-white/10 flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>
            Estimasi ~1–2 detik per bidang (termasuk sketsa bidang &amp; 3 foto dokumentasi).
          </span>
          <button
            type="button"
            onClick={handleSafeClose}
            disabled={isBusy}
            className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-xl transition cursor-pointer disabled:opacity-40"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
