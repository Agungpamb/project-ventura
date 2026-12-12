import React, { useEffect, useState } from 'react';
import {
  Loader2,
  CheckCircle2,
  AlertCircle,
  FileDown,
  ExternalLink,
  X,
  ChevronDown,
  ChevronUp,
  Cloud,
  Sparkles
} from 'lucide-react';
import {
  subscribeBackgroundPdfJobs,
  dismissBackgroundPdfJob,
  clearCompletedBackgroundPdfJobs,
  type BackgroundPdfJob
} from '../lib/backgroundPdfQueue';

export default function BackgroundPdfToast() {
  const [jobs, setJobs] = useState<BackgroundPdfJob[]>([]);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    return subscribeBackgroundPdfJobs(setJobs);
  }, []);

  if (jobs.length === 0) return null;

  const activeCount = jobs.filter(j => j.status === 'queued' || j.status === 'running').length;
  const completedCount = jobs.filter(j => j.status === 'success' || j.status === 'error').length;

  return (
    <div
      className="fixed bottom-4 right-4 z-[80] w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl overflow-hidden animate-fadeIn"
      aria-live="polite"
    >
      {/* Header */}
      <div className="px-4 py-2.5 bg-slate-950/90 border-b border-white/10 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setCollapsed(prev => !prev)}
          className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
        >
          {activeCount > 0 ? (
            <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
          ) : (
            <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <div className="min-w-0">
            <p className="text-xs font-extrabold text-white truncate">
              {activeCount > 0
                ? `Proses PDF Latar Belakang (${activeCount} aktif)`
                : `PDF Latar Belakang Selesai (${completedCount})`}
            </p>
            <p className="text-[10px] text-slate-400 truncate">
              Anda tetap bebas bekerja sambil PDF &amp; Citra COG diproses
            </p>
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {completedCount > 0 && activeCount === 0 && (
            <button
              type="button"
              onClick={clearCompletedBackgroundPdfJobs}
              className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[10px] font-bold text-slate-300 cursor-pointer"
              title="Bersihkan semua riwayat"
            >
              Tutup Semua
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(prev => !prev)}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 cursor-pointer"
            title={collapsed ? 'Tampilkan detail' : 'Lipat'}
          >
            {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Job List */}
      {!collapsed && (
        <div className="max-h-72 overflow-y-auto p-3 space-y-2 scrollbar-thin">
          {jobs.map((job) => (
            <div
              key={job.id}
              className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                job.status === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/35'
                  : job.status === 'error'
                  ? 'bg-rose-500/10 border-rose-500/35'
                  : 'bg-amber-500/10 border-amber-500/30'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {job.status === 'running' || job.status === 'queued' ? (
                      <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                    ) : job.status === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    )}
                    <span className="font-mono text-[11px] font-extrabold text-amber-300 truncate">
                      {job.recordCode}
                    </span>
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-white/10 text-slate-300 shrink-0">
                      {job.mode === 'drive' ? 'Drive' : 'Unduh'}
                    </span>
                  </div>
                  <p className="text-[11px] font-bold text-white truncate mt-0.5">
                    {job.recordName}
                  </p>
                </div>

                {(job.status === 'success' || job.status === 'error') && (
                  <button
                    type="button"
                    onClick={() => dismissBackgroundPdfJob(job.id)}
                    className="p-0.5 text-slate-400 hover:text-white rounded cursor-pointer shrink-0"
                    title="Hapus notifikasi ini"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <p
                className={`text-[10px] leading-snug ${
                  job.status === 'error'
                    ? 'text-rose-300 font-semibold'
                    : job.status === 'success'
                    ? 'text-emerald-300 font-semibold'
                    : 'text-slate-300'
                }`}
              >
                {job.status === 'error' ? job.errorText || job.stepText : job.stepText}
              </p>

              {job.note && (
                <p className="text-[10px] text-slate-400 leading-snug">{job.note}</p>
              )}

              {job.status === 'success' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {job.blobUrl && (
                    <a
                      href={job.blobUrl}
                      download={job.fileName}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white-keep text-[10px] font-bold transition-all"
                    >
                      <FileDown className="w-3 h-3" />
                      Unduh PDF
                    </a>
                  )}
                  {job.driveFileUrl && (
                    <a
                      href={job.driveFileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white-keep text-[10px] font-bold transition-all"
                    >
                      <Cloud className="w-3 h-3" />
                      Buka di Drive
                      <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
