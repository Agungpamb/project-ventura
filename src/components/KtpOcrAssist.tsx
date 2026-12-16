import React, { useRef, useState } from 'react';
import {
  ScanLine,
  Upload,
  Eye,
  EyeOff,
  RotateCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ExternalLink,
  X,
  Sparkles,
  FileText,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  CreditCard,
  ShieldCheck,
  Archive
} from 'lucide-react';
import type { KtpOcrProgress, KtpOcrResult } from '../lib/ktpOcr';

export interface KtpUploadState {
  state: 'idle' | 'uploading' | 'done' | 'pending_parcel' | 'error';
  message?: string;
  archivedCount?: number;
}

export interface PendingKtpChoice {
  file: File;
  previewUrl: string;
  isPdf: boolean;
}

interface KtpTopUploadBarProps {
  existingLinkKtp?: string;
  hasParcelIdentity: boolean;
  isLocked: boolean;
  hasAccessToken: boolean;
  isSidePanelOpen: boolean;
  isOcrRunning: boolean;
  ocrProgress: KtpOcrProgress | null;
  ocrResult: KtpOcrResult | null;
  uploadState: KtpUploadState;
  hasPendingLocalFile: boolean;
  onFileSelected: (file: File) => void;
  onToggleSidePanel: () => void;
  onUploadPendingToDrive: () => void;
  onArchiveRemoveKtp?: () => void;
  isArchivingKtp?: boolean;
}

/**
 * Compact, optional (sunnah) Upload KTP & OCR Quick-Start card placed at the top of FormInput Tab 1.
 * Allows drag-and-drop / file selection of KTP (JPG/PNG/PDF) or one-click streaming preview of an existing Drive KTP.
 */
export const KtpTopUploadBar: React.FC<KtpTopUploadBarProps> = ({
  existingLinkKtp,
  hasParcelIdentity,
  isLocked,
  hasAccessToken,
  isSidePanelOpen,
  isOcrRunning,
  ocrProgress,
  ocrResult,
  uploadState,
  hasPendingLocalFile,
  onFileSelected,
  onToggleSidePanel,
  onUploadPendingToDrive,
  onArchiveRemoveKtp,
  isArchivingKtp = false
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const validateAndEmit = (file: File | undefined | null) => {
    if (!file || isLocked) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const mime = (file.type || '').toLowerCase();
    const ok =
      mime.startsWith('image/') ||
      mime === 'application/pdf' ||
      ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'pdf'].includes(ext);
    if (!ok) {
      alert('Format file KTP harus berupa gambar (JPG, JPEG, PNG, WebP, HEIC iPhone) atau PDF.');
      return;
    }
    onFileSelected(file);
  };

  return (
    <div
      onDragOver={(e) => {
        if (isLocked) return;
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (isLocked) return;
        const f = e.dataTransfer?.files?.[0];
        validateAndEmit(f);
      }}
      className={`rounded-2xl border transition-all p-4 ${
        isDragging
          ? 'border-amber-500 bg-amber-50/90 dark:bg-amber-500/15 ring-2 ring-amber-400/50'
          : 'border-sky-200 dark:border-sky-500/30 bg-gradient-to-r from-sky-50/90 via-white to-amber-50/70 dark:from-sky-950/40 dark:via-slate-900/80 dark:to-amber-950/30'
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf"
        className="hidden"
        onChange={(e) => {
          validateAndEmit(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <CreditCard className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white tracking-tight">
                Upload KTP &amp; Bantu Isi Otomatis (OCR)
              </h3>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-200/90 text-slate-700 dark:bg-white/10 dark:text-slate-300">
                Opsional
              </span>
              {existingLinkKtp && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/35">
                  <CheckCircle2 className="w-3 h-3" />
                  KTP Tersimpan di Drive
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
              Pilih atau <strong>drag &amp; drop</strong> foto/PDF KTP di sini untuk memilih <strong>isi otomatis (OCR Tesseract)</strong> atau <strong>hanya upload</strong>. Foto KTP dapat ditampilkan di samping kanan form agar mudah dikoreksi.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isLocked && (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={isOcrRunning}
              className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white-keep text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-95 disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{existingLinkKtp ? 'Ganti / Scan KTP Baru' : 'Pilih / Drop File KTP'}</span>
            </button>
          )}

          {(existingLinkKtp || hasPendingLocalFile) && (
            <button
              type="button"
              onClick={onToggleSidePanel}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 border transition-all cursor-pointer active:scale-95 ${
                isSidePanelOpen
                  ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 border-amber-500 shadow-sm'
                  : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-white dark:border-white/15'
              }`}
              title="Tampilkan foto KTP langsung dari Google Drive di samping kanan form untuk koreksi data"
            >
              {isSidePanelOpen ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{isSidePanelOpen ? 'Tutup Preview KTP' : 'Tampilkan KTP di Kanan'}</span>
            </button>
          )}

          {existingLinkKtp && (
            <a
              href={existingLinkKtp}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="px-2.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 dark:bg-white/5 dark:hover:bg-white/10 dark:text-slate-200 dark:border-white/15 text-xs font-bold inline-flex items-center gap-1"
              title="Buka file KTP di tab Google Drive"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Drive</span>
            </a>
          )}

          {existingLinkKtp && !isLocked && onArchiveRemoveKtp && (
            <button
              type="button"
              disabled={isArchivingKtp || isOcrRunning}
              onClick={onArchiveRemoveKtp}
              className="px-2.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-300 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 dark:text-rose-300 dark:border-rose-500/35 text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title="Salah upload KTP? Pindahkan ke folder 5. Arsip (tidak dihapus permanen) dan kosongkan link KTP di database"
            >
              {isArchivingKtp ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
              <span>{isArchivingKtp ? 'Mengarsipkan...' : 'Arsipkan'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Status Strip: Upload progress + OCR progress */}
      {(isOcrRunning || uploadState.state !== 'idle' || ocrResult) && (
        <div className="mt-3 pt-2.5 border-t border-slate-200/80 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2.5">
            {isOcrRunning && (
              <span className="inline-flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300 bg-amber-100 dark:bg-amber-500/20 px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-500/35">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {ocrProgress?.status || 'Menjalankan OCR KTP...'} ({ocrProgress?.progress ?? 0}%)
                </span>
              </span>
            )}

            {!isOcrRunning && ocrResult && (
              <span className="inline-flex items-center gap-1.5 font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-500/15 px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-500/30">
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  OCR selesai ({(ocrResult.durationMs / 1000).toFixed(1)} dtk · {ocrResult.detectedFieldCount} kolom terdeteksi
                  {ocrResult.nikVerified ? ' · NIK 16 digit valid ✓' : ''}) — silakan cek &amp; koreksi dengan preview di kanan.
                </span>
              </span>
            )}

            {uploadState.state === 'uploading' && (
              <span className="inline-flex items-center gap-1.5 font-bold text-sky-800 dark:text-sky-300 bg-sky-100 dark:bg-sky-500/15 px-2.5 py-1 rounded-lg border border-sky-300 dark:border-sky-500/30">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{uploadState.message || 'Mengunggah KTP ke Google Drive...'}</span>
              </span>
            )}

            {uploadState.state === 'done' && (
              <span className="inline-flex items-center gap-1.5 font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-500/30">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{uploadState.message || 'File KTP tersimpan di Google Drive.'}</span>
              </span>
            )}

            {uploadState.state === 'pending_parcel' && (
              <div className="inline-flex flex-wrap items-center gap-2 font-semibold text-amber-900 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/15 px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-500/30">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {hasParcelIdentity && hasAccessToken
                    ? 'File KTP siap diunggah ke Google Drive.'
                    : 'Lengkapi Desa, Span, dan No. Bidang dulu untuk mengunggah KTP ke Drive.'}
                </span>
                {hasParcelIdentity && hasAccessToken && !isLocked && (
                  <button
                    type="button"
                    onClick={onUploadPendingToDrive}
                    className="px-2 py-0.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white-keep text-[10px] font-extrabold cursor-pointer"
                  >
                    Unggah KTP ke Drive Sekarang
                  </button>
                )}
              </div>
            )}

            {uploadState.state === 'error' && (
              <div className="inline-flex flex-wrap items-center gap-2 font-bold text-rose-800 dark:text-rose-300 bg-rose-100 dark:bg-rose-500/15 px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-500/30">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{uploadState.message || 'Gagal mengunggah KTP ke Google Drive.'}</span>
                {hasPendingLocalFile && hasParcelIdentity && hasAccessToken && !isLocked && (
                  <button
                    type="button"
                    onClick={onUploadPendingToDrive}
                    className="px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white-keep text-[10px] font-extrabold cursor-pointer"
                  >
                    Coba Ulang Upload
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

interface KtpOcrChoiceModalProps {
  pending: PendingKtpChoice | null;
  rotationDeg: number;
  overwriteExisting: boolean;
  onRotate: (delta: number) => void;
  onToggleOverwrite: (val: boolean) => void;
  onChooseOcr: () => void;
  onChooseUploadOnly: () => void;
  onCancel: () => void;
}

/**
 * Immediate confirmation dialog when a KTP file is picked/dropped:
 * asks the user whether to proceed with automatic OCR filling OR upload only (manual input).
 */
export const KtpOcrChoiceModal: React.FC<KtpOcrChoiceModalProps> = ({
  pending,
  rotationDeg,
  overwriteExisting,
  onRotate,
  onToggleOverwrite,
  onChooseOcr,
  onChooseUploadOnly,
  onCancel
}) => {
  if (!pending) return null;

  return (
    <div className="fixed inset-0 z-[120] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn">
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/15 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-sky-600 to-indigo-600 text-white-keep flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ScanLine className="w-5 h-5 shrink-0" />
            <div>
              <h3 className="text-sm font-extrabold tracking-tight">
                Lanjut Isi Otomatis (OCR) atau Hanya Upload?
              </h3>
              <p className="text-[11px] text-sky-100 truncate max-w-[340px]">
                File: {pending.file.name} {pending.isPdf ? '(PDF Halaman 1)' : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
            title="Batal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Quick Thumbnail Preview + Rotate before OCR */}
          <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-slate-950 p-3 flex flex-col items-center gap-2">
            <div className="w-full h-48 flex items-center justify-center overflow-hidden rounded-lg bg-slate-200/70 dark:bg-slate-900">
              <img
                src={pending.previewUrl}
                alt="Preview KTP"
                style={{ transform: `rotate(${rotationDeg}deg)` }}
                className="max-h-44 max-w-full object-contain transition-transform duration-200 select-none"
              />
            </div>
            <div className="w-full flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
              <span>Pastikan posisi KTP tegak (mendatar) agar OCR lebih akurat:</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onRotate(-90)}
                  className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 hover:bg-slate-50 dark:hover:bg-slate-700 font-bold inline-flex items-center gap-1 cursor-pointer text-slate-800 dark:text-white"
                  title="Putar 90° kiri"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>-90°</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRotate(90)}
                  className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 hover:bg-slate-50 dark:hover:bg-slate-700 font-bold inline-flex items-center gap-1 cursor-pointer text-slate-800 dark:text-white"
                  title="Putar 90° kanan"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>+90°</span>
                </button>
              </div>
            </div>
          </div>

          {/* Overwrite toggle */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={overwriteExisting}
              onChange={(e) => onToggleOverwrite(e.target.checked)}
              className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
            />
            <span className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
              <strong>Timpa kolom identitas yang sudah terisi</strong>
              <span className="block text-[11px] text-slate-600 dark:text-slate-400">
                Jika tidak dicentang, OCR hanya akan mengisi kolom yang masih kosong (aman untuk data lama).
              </span>
            </span>
          </label>

          {/* Info */}
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            Jika memilih <strong>Isi Otomatis (OCR)</strong>, proses berjalan lokal di browser (~2–5 detik) sembari file diunggah ke Google Drive, lalu foto KTP langsung tampil di <strong>samping kanan formulir</strong> untuk memudahkan koreksi.
          </p>

          {/* Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={onChooseOcr}
              className="px-4 py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white-keep font-extrabold text-xs flex items-center justify-center gap-2 shadow-md cursor-pointer active:scale-[0.98] transition-all"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Ya, Upload &amp; Isi Otomatis (OCR)</span>
            </button>

            <button
              type="button"
              onClick={onChooseUploadOnly}
              className="px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 dark:bg-white/10 dark:hover:bg-white/15 text-white-keep font-bold text-xs flex items-center justify-center gap-2 border border-slate-700 dark:border-white/15 cursor-pointer active:scale-[0.98] transition-all"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>Hanya Upload (Input Manual)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface KtpSidePreviewPanelProps {
  imageUrl: string | null;
  sourceLabel: string;
  isPdf: boolean;
  isLoadingDrive: boolean;
  driveError: string | null;
  driveLink?: string;
  rotationDeg: number;
  isOcrRunning: boolean;
  ocrProgress: KtpOcrProgress | null;
  ocrResult: KtpOcrResult | null;
  ocrError: string | null;
  ocrFilledFields: string[];
  isLocked: boolean;
  onRotate: (delta: number) => void;
  onRunOcrAgain: (overwrite: boolean) => void;
  onRetryDriveStream: () => void;
  onClose: () => void;
}

/**
 * Sticky right-side KTP reference panel displayed alongside Owner Identity inputs
 * so surveyors can verify and correct Tesseract OCR results side-by-side without switching tabs.
 */
export const KtpSidePreviewPanel: React.FC<KtpSidePreviewPanelProps> = ({
  imageUrl,
  sourceLabel,
  isPdf,
  isLoadingDrive,
  driveError,
  driveLink,
  rotationDeg,
  isOcrRunning,
  ocrProgress,
  ocrResult,
  ocrError,
  ocrFilledFields,
  isLocked,
  onRotate,
  onRunOcrAgain,
  onRetryDriveStream,
  onClose
}) => {
  const [zoom, setZoom] = useState(1);
  const [showRawText, setShowRawText] = useState(false);

  return (
    <div className="lg:sticky lg:top-4 rounded-2xl border-2 border-sky-300 dark:border-sky-500/40 bg-white dark:bg-slate-900 shadow-xl overflow-hidden flex flex-col">
      {/* Panel Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-sky-600 to-indigo-600 text-white-keep flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <CreditCard className="w-4 h-4 shrink-0" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider truncate">
              Referensi KTP (Koreksi OCR)
            </h4>
          </div>
          <p className="text-[10px] text-sky-100 truncate mt-0.5">
            {sourceLabel} {isPdf ? '· PDF' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg hover:bg-white/15 transition-colors cursor-pointer shrink-0"
          title="Tutup Panel Preview KTP"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Viewer Controls Toolbar */}
      <div className="px-3 py-2 bg-slate-100 dark:bg-slate-950/80 border-b border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom(z => Math.max(1, Number((z - 0.25).toFixed(2))))}
            disabled={zoom <= 1}
            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 text-slate-800 dark:text-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            title="Perkecil"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono font-extrabold text-slate-900 dark:text-white px-1.5 min-w-[42px] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom(z => Math.min(2.75, Number((z + 0.25).toFixed(2))))}
            disabled={zoom >= 2.75}
            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 text-slate-800 dark:text-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            title="Perbesar"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onRotate(-90)}
            className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 text-slate-800 dark:text-white hover:bg-slate-50 font-bold inline-flex items-center gap-1 cursor-pointer"
            title="Putar 90° kiri"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onRotate(90)}
            className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 text-slate-800 dark:text-white hover:bg-slate-50 font-bold inline-flex items-center gap-1 cursor-pointer"
            title="Putar 90° kanan"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
          {driveLink && (
            <a
              href={driveLink}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-white/15 text-sky-700 dark:text-sky-300 hover:bg-sky-50 cursor-pointer"
              title="Buka penuh di Google Drive"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Image Viewport (scrollable when zoomed) */}
      <div className="relative bg-slate-900/95 min-h-[240px] max-h-[380px] overflow-auto flex items-center justify-center p-2">
        {isLoadingDrive ? (
          <div className="flex flex-col items-center gap-2 text-slate-300 py-10">
            <Loader2 className="w-7 h-7 animate-spin text-sky-400" />
            <span className="text-xs font-semibold">Streaming KTP dari Google Drive...</span>
          </div>
        ) : driveError ? (
          <div className="p-4 text-center space-y-2.5 max-w-xs">
            <AlertCircle className="w-7 h-7 text-rose-400 mx-auto" />
            <p className="text-xs text-rose-200 leading-relaxed">{driveError}</p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={onRetryDriveStream}
                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white-keep text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Coba Muat Ulang</span>
              </button>
              {driveLink && (
                <a
                  href={driveLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white-keep text-xs font-bold inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Buka Drive</span>
                </a>
              )}
            </div>
          </div>
        ) : imageUrl ? (
          <div
            className="flex items-center justify-center transition-all"
            style={{
              width: `${Math.round(zoom * 100)}%`,
              minWidth: '100%'
            }}
          >
            <img
              src={imageUrl}
              alt="Preview KTP Pemilik"
              style={{
                transform: `rotate(${rotationDeg}deg)`,
                transformOrigin: 'center center'
              }}
              className="w-full h-auto max-h-[350px] object-contain rounded-lg transition-transform duration-200 select-none"
            />
          </div>
        ) : (
          <div className="text-center text-slate-400 py-10 px-4 text-xs">
            Belum ada file KTP untuk ditampilkan.
          </div>
        )}
      </div>

      {/* OCR Status & Re-Scan Controls */}
      <div className="p-3.5 space-y-2.5 bg-slate-50 dark:bg-slate-900/90 border-t border-slate-200 dark:border-white/10 text-xs">
        {isOcrRunning && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-amber-800 dark:text-amber-300">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {ocrProgress?.status || 'Membaca KTP...'}
              </span>
              <span className="font-mono">{ocrProgress?.progress ?? 0}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all duration-300"
                style={{ width: `${Math.max(5, ocrProgress?.progress ?? 5)}%` }}
              />
            </div>
          </div>
        )}

        {ocrError && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-200 text-[11px] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{ocrError}</span>
          </div>
        )}

        {!isOcrRunning && ocrResult && (
          <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-extrabold text-emerald-900 dark:text-emerald-300">
              <span className="flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                Hasil OCR Tesseract ({ocrResult.confidence}% keyakinan)
              </span>
              <span className="font-mono text-[10px] opacity-80">
                {(ocrResult.durationMs / 1000).toFixed(1)}s
              </span>
            </div>
            {ocrFilledFields.length > 0 ? (
              <p className="text-[11px] text-emerald-800 dark:text-emerald-200 leading-relaxed">
                Kolom diisi otomatis: <strong>{ocrFilledFields.join(', ')}</strong>. Silakan cocokkan dengan foto KTP di atas.
              </p>
            ) : (
              <p className="text-[11px] text-amber-900 dark:text-amber-300 font-medium leading-relaxed">
                Tidak ada kolom baru yang diisi (kolom mungkin sudah terisi atau posisi foto KTP masih miring). Coba putar 90° lalu klik <strong>Scan Ulang</strong> atau <strong>Timpa Semua</strong>.
              </p>
            )}
          </div>
        )}

        {!isLocked && imageUrl && !isOcrRunning && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onRunOcrAgain(false)}
              className="flex-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white-keep text-[11px] font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
              title="Jalankan OCR pada posisi rotasi saat ini (hanya isi kolom yang masih kosong)"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span>{ocrResult ? 'Scan Ulang (Kolom Kosong)' : 'Jalankan OCR KTP Ini'}</span>
            </button>
            <button
              type="button"
              onClick={() => onRunOcrAgain(true)}
              className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 border border-amber-600 text-[11px] font-extrabold cursor-pointer shadow-xs"
              title="Scan ulang dan timpa semua kolom identitas dengan hasil OCR baru"
            >
              Timpa Semua
            </button>
          </div>
        )}

        {/* Raw OCR text drawer for easy manual copy-paste if a word wasn't auto-mapped */}
        {ocrResult?.rawText && (
          <div className="border-t border-slate-200 dark:border-white/10 pt-2">
            <button
              type="button"
              onClick={() => setShowRawText(v => !v)}
              className="w-full flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                <FileText className="w-3.5 h-3.5" />
                Lihat Teks Mentah OCR (Bisa Copy-Paste)
              </span>
              {showRawText ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showRawText && (
              <pre className="mt-2 p-2.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-[10px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap max-h-40 overflow-y-auto select-text">
                {ocrResult.rawText}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
