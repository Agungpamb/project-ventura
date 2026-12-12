import React, { useState, useMemo, useEffect } from 'react';
import {
  CheckCircle, XCircle, AlertCircle, FileText, ExternalLink,
  Search, ShieldCheck, UserCheck, Eye, MapPin,
  Home, Sprout, Save, X, Info, Loader2, GitCompare, Briefcase, GitMerge, AlertTriangle,
  Edit3, RotateCcw, Sparkles, FolderCheck, UploadCloud, Inbox, RefreshCw
} from 'lucide-react';
import {
  type LandRecord,
  type ProjectConfig,
  QC_JENIS_ALAS_HAK_OPTIONS,
  QC_PERALIHAN_HAK_OPTIONS,
  computeQcAwalProgress,
  resolveInventoryPhotoLayout
} from '../types';
import { analyzeRecordPlantRepetition, consolidateRepeatedPlantsInRecord } from '../lib/parcelManagement';

interface QCPanelProps {
  records: LandRecord[];
  adminEmail: string;
  assignedDesas?: string[];
  initialInspectRecord?: LandRecord | null;
  onClearInitialInspectRecord?: () => void;
  onSaveQC: (record: LandRecord) => Promise<void>;
  onNavigateToSanding?: () => void;
  onNavigateToSandingEsdm?: () => void;
  onNavigateToPlantQC?: () => void;
  onNavigateToInput?: (record: LandRecord) => void;
  projects?: ProjectConfig[];
  activeProjectId?: string;
  activeProjectName?: string;
  onSwitchProject?: (newId: string) => void;
}

type QcFilterTab = 'QUEUE' | 'REVISION' | 'APPROVED_READY' | 'TRABAS_DONE' | 'ALL';

const LEGACY_ALAS_HAK_OPTIONS = [
  'SERTIPIKAT HAK MILIK',
  'SERTIPIKAT HAK GUNA BANGUNAN',
  'SERTIPIKAT HAK GUNA USAHA',
  'SERTIPIKAT HAK PAKAI',
  'SERTIPIKAT HAK WAKAF',
  'LETTER C',
  'SEPORADIK'
];

const LEGACY_PERALIHAN_OPTIONS = [
  'JUAL-BELI',
  'KETERANGAN WARIS',
  'KUASA WARIS',
  'SURAT KUASA',
  'KET. BEDA NAMA',
  'SURAT KLAIM TANAMAN',
  'SURAT KLAIM BANGUNAN'
];

export default function QCPanel({
  records,
  adminEmail,
  assignedDesas,
  initialInspectRecord,
  onClearInitialInspectRecord,
  onSaveQC,
  onNavigateToSanding,
  onNavigateToSandingEsdm,
  onNavigateToPlantQC,
  onNavigateToInput,
  projects,
  activeProjectId,
  activeProjectName,
  onSwitchProject
}: QCPanelProps) {
  const [filterTab, setFilterTab] = useState<QcFilterTab>('QUEUE');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRecord, setSelectedRecord] = useState<LandRecord | null>(null);

  // Search state for cascading dropdowns
  const [searchMethod, setSearchMethod] = useState<'dropdown' | 'manual'>('dropdown');
  const [selectedDesa, setSelectedDesa] = useState('');
  const [selectedSpan, setSelectedSpan] = useState('');
  const [selectedNobid, setSelectedNobid] = useState('');
  const [tableHeightMode, setTableHeightMode] = useState<'compact' | 'standard' | 'tall'>('standard');

  // Reset child selectors when parent changes
  useEffect(() => {
    setSelectedSpan('');
    setSelectedNobid('');
  }, [selectedDesa]);

  useEffect(() => {
    setSelectedNobid('');
  }, [selectedSpan]);

  // Reset cascading selectors when active project changes
  useEffect(() => {
    setSelectedDesa('');
    setSelectedSpan('');
    setSelectedNobid('');
    setSearchQuery('');
  }, [activeProjectId, activeProjectName]);

  // Compute unique values for dropdowns
  const uniqueDesas = useMemo(() => {
    const desas = records.map(r => r.DESA?.trim()).filter(Boolean);
    return Array.from(new Set(desas)).sort();
  }, [records]);

  const plantRepetitionTotalCount = useMemo(() => {
    return records.filter(r => analyzeRecordPlantRepetition(r, true).repetitionGroups.length > 0).length;
  }, [records]);

  const uniqueSpansForDesa = useMemo(() => {
    if (!selectedDesa) return [];
    const spans = records
      .filter(r => r.DESA?.trim() === selectedDesa)
      .map(r => r.SPAN?.trim())
      .filter(Boolean);
    return Array.from(new Set(spans)).sort();
  }, [records, selectedDesa]);

  const uniqueNobidsForDesaAndSpan = useMemo(() => {
    if (!selectedDesa || !selectedSpan) return [];
    const nobids = records
      .filter(r => r.DESA?.trim() === selectedDesa && r.SPAN?.trim() === selectedSpan)
      .map(r => r.NOBID?.trim())
      .filter(Boolean);
    return Array.from(new Set(nobids)).sort();
  }, [records, selectedDesa, selectedSpan]);

  // Workflow queue counters
  const workflowCounts = useMemo(() => {
    let queue = 0;
    let revision = 0;
    let approvedReady = 0;
    let trabasDone = 0;
    for (const r of records) {
      const ajukan = String(r.AJUKAN_QC || '').trim().toUpperCase();
      const status = r.QC_STATUS || 'PENDING';
      const trabas = String(r.PROGRES_UPLOAD_TRABAS || '').trim().toUpperCase();
      if (ajukan === 'IYA' && status === 'PENDING') queue++;
      if (status === 'REJECTED' || status === 'REVOKED') revision++;
      if (status === 'APPROVED' && trabas !== 'SUDAH') approvedReady++;
      if (status === 'APPROVED' && trabas === 'SUDAH') trabasDone++;
    }
    return { queue, revision, approvedReady, trabasDone, all: records.length };
  }, [records]);

  // QC Awal Modal Form local states
  const [jenisAlasHak, setJenisAlasHak] = useState('');
  const [jenisPeralihanHak, setJenisPeralihanHak] = useState('');
  const [konfirmasiBpn, setKonfirmasiBpn] = useState('');
  const [konsinyasi, setKonsinyasi] = useState('');
  const [berkasFasum, setBerkasFasum] = useState<'-' | 'BELUM' | 'SUDAH'>('-');
  const [uploadTrabas, setUploadTrabas] = useState<'BELUM' | 'SUDAH'>('BELUM');

  const [cekKtp, setCekKtp] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekKk, setCekKk] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekAlasHak, setCekAlasHak] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekDokPendukung, setCekDokPendukung] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekSelfi, setCekSelfi] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekPhotoInv, setCekPhotoInv] = useState<'BELUM' | 'SUDAH'>('BELUM');
  const [cekFormInv, setCekFormInv] = useState<'BELUM' | 'SUDAH'>('BELUM');

  const [qcNotes, setQcNotes] = useState('');
  const [kekuranganBerkas, setKekuranganBerkas] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filter records
  const filteredRecords = useMemo(() => {
    return records.filter(r => {
      const ajukan = String(r.AJUKAN_QC || '').trim().toUpperCase();
      const status = r.QC_STATUS || 'PENDING';
      const trabas = String(r.PROGRES_UPLOAD_TRABAS || '').trim().toUpperCase();

      if (filterTab === 'QUEUE' && !(ajukan === 'IYA' && status === 'PENDING')) return false;
      if (filterTab === 'REVISION' && !(status === 'REJECTED' || status === 'REVOKED')) return false;
      if (filterTab === 'APPROVED_READY' && !(status === 'APPROVED' && trabas !== 'SUDAH')) return false;
      if (filterTab === 'TRABAS_DONE' && !(status === 'APPROVED' && trabas === 'SUDAH')) return false;

      if (searchMethod === 'manual') {
        const query = searchQuery.toLowerCase().trim();
        if (!query) return true;
        return (
          (r.CODE || '').toLowerCase().includes(query) ||
          (r.NAMA || '').toLowerCase().includes(query) ||
          (r.DESA || '').toLowerCase().includes(query) ||
          Boolean(r.NIK && r.NIK.includes(query))
        );
      } else {
        if (selectedDesa && r.DESA?.trim() !== selectedDesa) return false;
        if (selectedSpan && r.SPAN?.trim() !== selectedSpan) return false;
        if (selectedNobid && r.NOBID?.trim() !== selectedNobid) return false;
        return true;
      }
    });
  }, [records, filterTab, searchMethod, searchQuery, selectedDesa, selectedSpan, selectedNobid]);

  // Open inspection details modal and initialize QC Awal checklist from record (with auto-detection)
  const handleInspect = (record: LandRecord) => {
    const computed = computeQcAwalProgress(record);
    setSelectedRecord(record);
    setJenisAlasHak(record.JENIS_ALAS_HAK || '');
    setJenisPeralihanHak(record.JENIS_PERALIHAN_HAK || 'BELUM TERDATA');
    setKonfirmasiBpn(record.KONFIRMASI_BPN || '');
    setKonsinyasi(record.KONSINYASI || (computed.isKonsinyasi ? 'IYA' : ''));
    setBerkasFasum(computed.berkasFasum);
    setUploadTrabas(String(record.PROGRES_UPLOAD_TRABAS || '').trim().toUpperCase() === 'SUDAH' ? 'SUDAH' : 'BELUM');

    setCekKtp(computed.cekKtp);
    setCekKk(computed.cekKk);
    setCekAlasHak(computed.cekAlasHak);
    setCekDokPendukung(computed.cekDokumenPendukung);
    setCekSelfi(computed.cekSelfi);
    setCekPhotoInv(computed.cekPhotoInventarisasi);
    setCekFormInv(computed.cekFormInventarisasi);

    setQcNotes(record.QC_NOTES || '');
    setKekuranganBerkas(record.KEKURANGAN_BERKAS || '');
    setActionMessage(null);
  };

  const handleCloseModal = () => {
    setSelectedRecord(null);
    setActionMessage(null);
  };

  // Auto-open inspection modal when jumped from QC notification bell
  useEffect(() => {
    if (initialInspectRecord) {
      setFilterTab('QUEUE');
      handleInspect(initialInspectRecord);
      onClearInitialInspectRecord?.();
    }
  }, [initialInspectRecord]);

  // Auto-detect checklist items from Google Drive links (keeping Form Inventarisasi strictly manual!)
  const handleAutoDetectFromLinks = () => {
    if (!selectedRecord) return;
    const autoRec: Partial<LandRecord> = {
      ...selectedRecord,
      JENIS_PERALIHAN_HAK: jenisPeralihanHak,
      BERKAS_FASUM: berkasFasum,
      KONSINYASI: konsinyasi,
      CEK_KTP: '',
      CEK_KK: '',
      CEK_ALAS_HAK: '',
      CEK_DOKUMEN_PENDUKUNG: '',
      CEK_SELFI: '',
      CEK_PHOTO_INVENTARISASI: '',
      CEK_FORM_INVENTARISASI: cekFormInv // Form Inventarisasi stays strictly manual
    };
    const detected = computeQcAwalProgress(autoRec);
    setCekKtp(detected.cekKtp);
    setCekKk(detected.cekKk);
    setCekAlasHak(detected.cekAlasHak);
    setCekDokPendukung(detected.cekDokumenPendukung);
    setCekSelfi(detected.cekSelfi);
    setCekPhotoInv(detected.cekPhotoInventarisasi);
    setActionMessage({
      type: 'success',
      text: 'Checklist KTP, KK, Alas Hak, Dokumen Pendukung, Selfi, dan Photo Inventarisasi berhasil dideteksi otomatis dari tautan Google Drive. Form Inventarisasi tetap diverifikasi manual.'
    });
  };

  // Live preview of QC Awal progress inside the open modal
  const liveModalProgress = useMemo(() => {
    if (!selectedRecord) return null;
    const previewRecord: Partial<LandRecord> = {
      ...selectedRecord,
      JENIS_ALAS_HAK: jenisAlasHak,
      JENIS_PERALIHAN_HAK: jenisPeralihanHak,
      KONFIRMASI_BPN: konfirmasiBpn,
      KONSINYASI: konsinyasi,
      BERKAS_FASUM: berkasFasum,
      CEK_KTP: cekKtp,
      CEK_KK: cekKk,
      CEK_ALAS_HAK: cekAlasHak,
      CEK_DOKUMEN_PENDUKUNG: cekDokPendukung,
      CEK_SELFI: cekSelfi,
      CEK_PHOTO_INVENTARISASI: cekPhotoInv,
      CEK_FORM_INVENTARISASI: cekFormInv
    };
    return computeQcAwalProgress(previewRecord);
  }, [
    selectedRecord,
    jenisAlasHak,
    jenisPeralihanHak,
    konfirmasiBpn,
    konsinyasi,
    berkasFasum,
    cekKtp,
    cekKk,
    cekAlasHak,
    cekDokPendukung,
    cekSelfi,
    cekPhotoInv,
    cekFormInv
  ]);

  // Unified save handler for Draft, Approve, Reject (Revision), or Revoke Approval
  const handleQcAction = async (mode: 'DRAFT' | 'APPROVE' | 'REJECT' | 'REVOKE') => {
    if (!selectedRecord || !liveModalProgress) return;

    const isKonsinyasiActive =
      String(konsinyasi || '').trim().toUpperCase() === 'IYA' ||
      String(jenisPeralihanHak || '').trim().toUpperCase() === 'KONSINYASI';

    if (mode === 'APPROVE') {
      if (liveModalProgress.percent < 100 && selectedRecord.QC_STATUS !== 'APPROVED') {
        const missingList = liveModalProgress.missingLabels.join(', ');
        const ok = window.confirm(
          `Progres checklist saat ini masih ${liveModalProgress.percentLabel} (belum lengkap: ${missingList}).\n\n` +
            `Apakah Anda tetap ingin menyetujui (APPROVE) bidang ini? (Misalnya karena Konsinyasi atau kebijakan khusus).\n\n` +
            `Jika di-Approve, progres berkas otomatis dihitung 100,0% (LENGKAP) dan Upload Trabas akan dibuka untuk Tim Input.`
        );
        if (!ok) return;
      }
    }

    if (mode === 'REJECT') {
      const autoMissing = liveModalProgress.missingLabels.join(', ');
      if (!qcNotes.trim() && !kekuranganBerkas.trim() && !autoMissing) {
        setActionMessage({
          type: 'error',
          text: 'Mohon isi Catatan QC / Alasan Revisi atau Kekurangan Berkas agar Tim Input tahu bagian mana yang harus diperbaiki.'
        });
        return;
      }
    }

    if (mode === 'REVOKE') {
      if (!qcNotes.trim()) {
        setActionMessage({
          type: 'error',
          text: 'Mohon tuliskan alasan pembatalan Approval pada kolom Catatan QC agar notifikasi ke Tim Input jelas.'
        });
        return;
      }
      const ok = window.confirm(
        `Batalkan status APPROVED untuk bidang ${selectedRecord.CODE} (${selectedRecord.NAMA})?\n\n` +
          `Bidang akan dibuka kembali untuk diedit Tim Input, Upload Trabas dikunci kembali ke BELUM, dan notifikasi "Approval Dibatalkan QC" akan muncul di akun Tim Input.`
      );
      if (!ok) return;
    }

    setIsSaving(true);
    setActionMessage(null);

    try {
      const today = new Date().toISOString().split('T')[0];

      const nextQcStatus: LandRecord['QC_STATUS'] =
        mode === 'APPROVE'
          ? 'APPROVED'
          : mode === 'REJECT'
          ? 'REJECTED'
          : mode === 'REVOKE'
          ? 'REVOKED'
          : (selectedRecord.QC_STATUS || 'PENDING');

      const autoMissingStr = liveModalProgress.missingLabels.join(', ');
      const finalKekurangan =
        mode === 'APPROVE'
          ? kekuranganBerkas.trim()
          : (kekuranganBerkas.trim() || (mode === 'REJECT' ? autoMissingStr : ''));

      // Progress & Status Kelengkapan: if APPROVED => always 100,0% (LENGKAP)
      const finalProgressPercent =
        nextQcStatus === 'APPROVED' ? '100,0%' : liveModalProgress.percentLabel;
      const finalStatusKelengkapan =
        nextQcStatus === 'APPROVED' ? 'LENGKAP' : liveModalProgress.statusKelengkapan;

      // Keep legacy PROGRES_PEMBERKASAN synchronized for Dashboard & Resume Project
      const finalProgresPemberkasan = isKonsinyasiActive
        ? 'KONSINYASI'
        : nextQcStatus === 'APPROVED' || finalStatusKelengkapan === 'LENGKAP'
        ? 'SELESAI'
        : 'BELUM SELESAI';

      // Upload Trabas locks back to BELUM if REJECTED or REVOKED
      const finalUploadTrabas =
        mode === 'REJECT' || mode === 'REVOKE' ? 'BELUM' : uploadTrabas;

      // Effective Dokumen Pendukung (auto SUDAH if Peralihan SESUAI)
      const effectiveDokPendukung =
        String(jenisPeralihanHak || '').trim().toUpperCase() === 'SESUAI' ? 'SUDAH' : cekDokPendukung;

      const updatedRecord: LandRecord = {
        ...selectedRecord,
        JENIS_ALAS_HAK: jenisAlasHak,
        JENIS_PERALIHAN_HAK: jenisPeralihanHak,
        KONFIRMASI_BPN: konfirmasiBpn,
        KONSINYASI: konsinyasi || (isKonsinyasiActive ? 'IYA' : 'TIDAK'),
        BERKAS_FASUM: berkasFasum,
        CEK_KTP: cekKtp,
        CEK_KK: cekKk,
        CEK_ALAS_HAK: cekAlasHak,
        CEK_DOKUMEN_PENDUKUNG: effectiveDokPendukung,
        CEK_SELFI: cekSelfi,
        CEK_PHOTO_INVENTARISASI: cekPhotoInv,
        CEK_FORM_INVENTARISASI: cekFormInv,
        STATUS_KELENGKAPAN_BERKAS: finalStatusKelengkapan,
        PROGRES_BERKAS_PERSEN: finalProgressPercent,
        PROGRES_PEMBERKASAN: finalProgresPemberkasan,
        PROGRES_UPLOAD_TRABAS: finalUploadTrabas,
        QC_STATUS: nextQcStatus,
        QC_NOTES: qcNotes.trim(),
        KEKURANGAN_BERKAS: finalKekurangan,
        QC_BY: adminEmail || 'Tim QC',
        QC_DATE: today
      };

      await onSaveQC(updatedRecord);
      setSelectedRecord(updatedRecord);
      setKekuranganBerkas(finalKekurangan);
      setUploadTrabas(finalUploadTrabas);

      const successText =
        mode === 'APPROVE'
          ? `✅ Bidang ${updatedRecord.CODE} berhasil di-APPROVE (Progres 100,0% LENGKAP)! Notifikasi Siap Upload Trabas telah diteruskan ke Tim Input.`
          : mode === 'REJECT'
          ? `↩️ Bidang ${updatedRecord.CODE} dikembalikan untuk REVISI. Notifikasi & catatan perbaikan telah dikirim ke Tim Input.`
          : mode === 'REVOKE'
          ? `⚠️ Status Approve untuk ${updatedRecord.CODE} berhasil DIBATALKAN. Bidang dibuka kembali & notifikasi pembatalan telah dikirim ke Tim Input.`
          : `💾 Draft checklist QC Awal untuk ${updatedRecord.CODE} berhasil disimpan.`;

      setActionMessage({ type: 'success', text: successText });

      if (mode !== 'DRAFT') {
        setTimeout(() => {
          handleCloseModal();
        }, 1400);
      }
    } catch (err: any) {
      console.error(err);
      setActionMessage({
        type: 'error',
        text: `Gagal menyimpan QC: ${err?.message || 'Error tidak diketahui'}`
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Build dropdown options preserving legacy & custom values
  const alasHakOptions = useMemo(() => {
    const base = [...QC_JENIS_ALAS_HAK_OPTIONS, ...LEGACY_ALAS_HAK_OPTIONS];
    if (jenisAlasHak && !base.includes(jenisAlasHak.toUpperCase())) {
      base.unshift(jenisAlasHak);
    }
    return Array.from(new Set(base));
  }, [jenisAlasHak]);

  const peralihanOptions = useMemo(() => {
    const base = [...QC_PERALIHAN_HAK_OPTIONS, ...LEGACY_PERALIHAN_OPTIONS];
    if (jenisPeralihanHak && !base.includes(jenisPeralihanHak.toUpperCase())) {
      base.unshift(jenisPeralihanHak);
    }
    return Array.from(new Set(base));
  }, [jenisPeralihanHak]);

  const hasPhotoInvLinks = Boolean(
    selectedRecord?.LINK_DOKUMENTASI_BIDANG ||
      selectedRecord?.LINK_DOKUMENTASI_BIDANG_2 ||
      selectedRecord?.LINK_DOKUMENTASI_BIDANG_3 ||
      selectedRecord?.LINK_DOKUMENTASI_BIDANG_4
  );
  const activeProjectConfig = projects?.find(p => p.id === activeProjectId);
  const isFourPhotoProject = resolveInventoryPhotoLayout(
    activeProjectConfig?.inventoryPdfConfig,
    activeProjectName || activeProjectConfig?.name
  ).mode === 'FOUR_GRID_2X2';
  const hasDokPendukungLinks = Boolean(
    selectedRecord?.LINK_PERALIHAN_HAK ||
      selectedRecord?.LINK_JUAL_BELI ||
      selectedRecord?.LINK_KETERANGAN_WARIS ||
      selectedRecord?.LINK_KUASA_WARIS ||
      selectedRecord?.LINK_SURAT_KUASA ||
      selectedRecord?.LINK_KET_BEDA_NAMA ||
      selectedRecord?.LINK_WAKAF ||
      selectedRecord?.LINK_KLAIM_TANAMAN ||
      selectedRecord?.LINK_KLAIM_BANGUNAN ||
      selectedRecord?.LINK_DOKUMEN_LAIN
  );

  return (
    <div className="space-y-6" id="sip_qc_panel">
      {/* Header and Project Selector */}
      <div className="glass-card p-6 rounded-2xl shadow-xl space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight flex flex-wrap items-center gap-2 font-sans">
              <ShieldCheck className="w-6 h-6 text-amber-400" />
              <span>Verifikasi &amp; Quality Control (QC Awal)</span>
              {assignedDesas && assignedDesas.length > 0 && (
                <span className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/35">
                  Wilayah Tugas QC: {assignedDesas.join(', ')}
                </span>
              )}
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Secara default menampilkan <strong>Antrean Masuk QC</strong> (bidang yang sudah diajukan Tim Input dan siap di-QC). Klik tab lain untuk melihat riwayat Revisi, Lolos QC, atau Semua Data.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {projects && projects.length > 0 && onSwitchProject && (
              <div className="flex items-center gap-2 bg-slate-900 border border-amber-500/40 px-3 py-1.5 rounded-xl shadow-inner">
                <Briefcase className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-[10px] font-extrabold text-amber-400 uppercase tracking-wider shrink-0 font-mono">JALUR:</span>
                <select
                  id="qc_panel_jalur_select"
                  value={activeProjectId}
                  onChange={(e) => onSwitchProject(e.target.value)}
                  className="bg-transparent text-xs font-black text-white focus:outline-none cursor-pointer max-w-[200px] sm:max-w-[260px] truncate"
                  title="Pilih Jalur Transmisi untuk diverifikasi"
                >
                  {projects.map(p => (
                    <option key={p.id} value={p.id} className="bg-slate-950 text-white font-semibold">
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {onNavigateToSanding && (
              <button
                onClick={onNavigateToSanding}
                className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-xl transition-all shadow-md shadow-amber-600/20 flex items-center gap-1.5 cursor-pointer border border-amber-400/30"
              >
                <GitCompare className="w-4 h-4" />
                Menu 3.1: Sanding Peta
              </button>
            )}

            {onNavigateToSandingEsdm && (
              <button
                onClick={onNavigateToSandingEsdm}
                className="px-3.5 py-1.5 bg-emerald-600/90 hover:bg-emerald-500 text-white-keep text-xs font-bold rounded-xl transition-all shadow-md shadow-emerald-600/20 flex items-center gap-1.5 cursor-pointer border border-emerald-400/30"
              >
                <FileText className="w-4 h-4" />
                Menu 3.2: Sanding ESDM
              </button>
            )}

            {onNavigateToPlantQC && (
              <button
                onClick={onNavigateToPlantQC}
                className="px-3.5 py-1.5 bg-purple-600/90 hover:bg-purple-500 text-white-keep text-xs font-bold rounded-xl transition-all shadow-md shadow-purple-600/20 flex items-center gap-1.5 cursor-pointer border border-purple-400/30"
                title="Cek ada tidaknya repetisi / duplikasi jenis tanaman per bidang"
              >
                <Sprout className="w-4 h-4" />
                <span>Menu 3.3: QC Tanaman</span>
                {plantRepetitionTotalCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">
                    {plantRepetitionTotalCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Workflow Queue Filter Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-white/10">
          {(
            [
              {
                id: 'QUEUE' as QcFilterTab,
                label: 'Antrean Masuk QC',
                count: workflowCounts.queue,
                activeCls: 'bg-amber-500 text-slate-950 border-amber-400',
                badgeCls: 'bg-slate-950/20 text-slate-950'
              },
              {
                id: 'REVISION' as QcFilterTab,
                label: 'Dikembalikan / Batal Approve',
                count: workflowCounts.revision,
                activeCls: 'bg-rose-600 text-white-keep border-rose-500',
                badgeCls: 'bg-black/25 text-white-keep'
              },
              {
                id: 'APPROVED_READY' as QcFilterTab,
                label: 'Lolos QC (Siap Trabas)',
                count: workflowCounts.approvedReady,
                activeCls: 'bg-emerald-600 text-white-keep border-emerald-500',
                badgeCls: 'bg-black/25 text-white-keep'
              },
              {
                id: 'TRABAS_DONE' as QcFilterTab,
                label: 'Selesai Trabas',
                count: workflowCounts.trabasDone,
                activeCls: 'bg-sky-600 text-white-keep border-sky-500',
                badgeCls: 'bg-black/25 text-white-keep'
              },
              {
                id: 'ALL' as QcFilterTab,
                label: 'Semua Data',
                count: workflowCounts.all,
                activeCls: 'bg-white/15 text-amber-300 border-amber-500/40',
                badgeCls: 'bg-white/10 text-amber-300'
              }
            ]
          ).map(tab => {
            const isActive = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-2 cursor-pointer ${
                  isActive
                    ? `${tab.activeCls} shadow-md`
                    : 'bg-slate-900/50 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    isActive ? tab.badgeCls : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search and Table Grid */}
      <div className="glass-card rounded-2xl shadow-xl overflow-hidden">
        {/* Search Header */}
        <div className="p-5 border-b border-white/10 bg-white/5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex gap-1.5 bg-slate-950 p-1 rounded-xl border border-white/5 self-start">
              <button
                type="button"
                onClick={() => setSearchMethod('dropdown')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  searchMethod === 'dropdown'
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-md shadow-amber-600/10'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                Dropdown Bertingkat
              </button>
              <button
                type="button"
                onClick={() => setSearchMethod('manual')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  searchMethod === 'manual'
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-md shadow-amber-600/10'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
                Pencarian Manual
              </button>
            </div>

            <span className="text-xs text-slate-400 font-semibold italic">
              Menampilkan {filteredRecords.length} dari {records.length} total data
            </span>
          </div>

          {searchMethod === 'dropdown' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 md:grid-cols-4 gap-3 items-end animate-fadeIn">
              <div className="space-y-1">
                <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">1. Desa</span>
                <select
                  value={selectedDesa}
                  onChange={(e) => setSelectedDesa(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="">-- Pilih Desa --</option>
                  {uniqueDesas.map(desa => (
                    <option key={desa} value={desa}>{desa}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">2. Span</span>
                <select
                  value={selectedSpan}
                  onChange={(e) => setSelectedSpan(e.target.value)}
                  disabled={!selectedDesa}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <option value="">{selectedDesa ? '-- Pilih Span --' : '-- Pilih Desa Dulu --'}</option>
                  {uniqueSpansForDesa.map(span => (
                    <option key={span} value={span}>{span}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <span className="text-[10px] font-extrabold text-amber-300 uppercase tracking-wider block">3. No. Bidang</span>
                <select
                  value={selectedNobid}
                  onChange={(e) => setSelectedNobid(e.target.value)}
                  disabled={!selectedSpan}
                  className="w-full px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <option value="">{selectedSpan ? '-- Pilih No. Bidang --' : '-- Pilih Span Dulu --'}</option>
                  {uniqueNobidsForDesaAndSpan.map(nobid => (
                    <option key={nobid} value={nobid}>{nobid}</option>
                  ))}
                </select>
              </div>

              {(selectedDesa || selectedSpan || selectedNobid) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDesa('');
                    setSelectedSpan('');
                    setSelectedNobid('');
                  }}
                  className="h-9 px-4 bg-white/5 hover:bg-rose-500/10 hover:text-rose-300 text-xs font-bold text-slate-400 rounded-xl border border-white/5 transition-all cursor-pointer flex items-center justify-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  Reset Filter
                </button>
              )}
            </div>
          ) : (
            <div className="relative max-w-sm w-full animate-fadeIn">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Search className="w-4 h-4" />
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari CODE, NAMA, DESA, atau NIK..."
                className="w-full pl-9 pr-3 py-2.5 bg-slate-900/50 border border-white/10 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-amber-500 text-white"
              />
            </div>
          )}
        </div>

        {/* Scroll Control and Desktop Table View */}
        <div className="flex flex-col border border-white/10 rounded-2xl overflow-hidden shadow-2xl">
          <div className="px-4 py-2 bg-slate-900/90 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-400">
              <span className="text-[11px] font-bold text-slate-300">Tampilan Scroll:</span>
              <span className="text-[10px] text-slate-400 font-mono">
                Scroll mandiri vertikal &amp; horizontal
              </span>
            </div>
            <div className="flex items-center gap-1.5 bg-slate-950/80 p-1 rounded-xl border border-white/10">
              {(['compact', 'standard', 'tall'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTableHeightMode(mode)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                    tableHeightMode === mode
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode === 'compact' ? 'Ringkas (380px)' : mode === 'standard' ? 'Standar (550px)' : 'Layar Penuh'}
                </button>
              ))}
            </div>
          </div>

          <div className={`table-scroll-container overflow-auto scrollbar-thin bg-slate-950/80 ${
            tableHeightMode === 'compact'
              ? 'max-h-[380px]'
              : tableHeightMode === 'standard'
              ? 'max-h-[550px]'
              : 'max-h-[calc(100vh-250px)]'
          }`}>
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-white/10 shadow-md">
                <tr className="border-b border-white/10 bg-white/5 text-slate-300 text-[10px] font-extrabold uppercase tracking-wider">
                  <th className="px-5 py-4">CODE Pengenal</th>
                  <th className="px-5 py-4">Nama Pemilik &amp; Legalitas</th>
                  <th className="px-5 py-4">Desa / Bidang</th>
                  <th className="px-5 py-4">Progres QC Awal</th>
                  <th className="px-5 py-4">Status &amp; Trabas</th>
                  <th className="px-5 py-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-xs text-slate-300">
                {filteredRecords.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-slate-400 bg-white/5 space-y-2">
                      <p className="italic">
                        {filterTab === 'QUEUE'
                          ? 'Belum ada bidang baru yang diajukan untuk QC saat ini.'
                          : 'Tidak ada data lahan yang sesuai dengan kriteria filter.'}
                      </p>
                      {filterTab === 'QUEUE' && records.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setFilterTab('ALL')}
                          className="mt-2 px-3.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 text-xs font-bold cursor-pointer transition-all"
                        >
                          Lihat Semua Data ({records.length} Bidang)
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredRecords.map((r, idx) => {
                    const prog = computeQcAwalProgress(r);
                    const isSubmitted = String(r.AJUKAN_QC || '').trim().toUpperCase() === 'IYA';
                    const isResubmission = isSubmitted && (!r.QC_STATUS || r.QC_STATUS === 'PENDING') && Boolean(r.QC_DATE || r.QC_BY);
                    const isTrabasDone = String(r.PROGRES_UPLOAD_TRABAS || '').trim().toUpperCase() === 'SUDAH';
                    const plantRepCount = analyzeRecordPlantRepetition(r, true).repetitionGroups.length;
                    return (
                      <tr key={`${r.ID_UNIK || r.CODE || 'row'}-${idx}`} className="hover:bg-white/5 transition-colors">
                        <td className="px-5 py-3.5 align-top">
                          <span className="font-mono font-bold text-amber-300 block">{r.CODE}</span>
                          {isResubmission && (
                            <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-500/15 text-sky-300 border border-sky-500/35">
                              <RefreshCw className="w-2.5 h-2.5" />
                              Revisi Masuk Lagi
                            </span>
                          )}
                          {isSubmitted && (!r.QC_STATUS || r.QC_STATUS === 'PENDING') && !isResubmission && (
                            <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                              <Inbox className="w-2.5 h-2.5" />
                              Diajukan QC
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <p className="font-bold text-white">{r.NAMA || '-'}</p>
                          <p className="text-[10px] text-slate-400 font-mono">NIK: {r.NIK || '-'}</p>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {r.JENIS_ALAS_HAK && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-white/5 text-slate-300 border border-white/10">
                                {r.JENIS_ALAS_HAK}
                              </span>
                            )}
                            {r.JENIS_PERALIHAN_HAK && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/10 text-amber-300 border border-amber-500/25">
                                {r.JENIS_PERALIHAN_HAK}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <p className="font-semibold text-slate-200">{r.DESA} · {r.SPAN}</p>
                          <p className="text-[10px] text-slate-400">No. Bidang {r.NOBID} · Luas: {r.LUAS || '0'} m²</p>
                          {r.DIAJUKAN_OLEH && (
                            <p className="text-[10px] text-slate-400 mt-0.5">Pengaju: {r.DIAJUKAN_OLEH}</p>
                          )}
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <div className="space-y-1 min-w-[140px]">
                            <div className="flex items-center justify-between text-[11px] font-bold">
                              <span className={prog.statusKelengkapan === 'LENGKAP' ? 'text-emerald-300' : 'text-amber-300'}>
                                {prog.percentLabel}
                              </span>
                              <span className="text-[10px] text-slate-400">
                                {prog.completedCount}/{prog.totalRequiredCount} item
                              </span>
                            </div>
                            <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  prog.statusKelengkapan === 'LENGKAP' ? 'bg-emerald-500' : 'bg-amber-500'
                                }`}
                                style={{ width: `${Math.min(100, prog.percent)}%` }}
                              />
                            </div>
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {prog.isFasum && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                  FASUM
                                </span>
                              )}
                              {prog.isKonsinyasi && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-purple-500/15 text-purple-300 border border-purple-500/30">
                                  KONSINYASI
                                </span>
                              )}
                              {!prog.isFolderingSynced && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30" title="Folder Drive belum tersinkron">
                                  Folder?
                                </span>
                              )}
                              {plantRepCount > 0 && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                  <AlertTriangle className="w-2.5 h-2.5" />
                                  Tanaman ({plantRepCount})
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <div className="flex flex-col items-start gap-1">
                            {r.QC_STATUS === 'APPROVED' ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-500/15 text-emerald-300 text-[10px] font-bold rounded-full border border-emerald-500/30">
                                <CheckCircle className="w-3 h-3" />
                                Approved
                              </span>
                            ) : r.QC_STATUS === 'REJECTED' ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-rose-500/15 text-rose-300 text-[10px] font-bold rounded-full border border-rose-500/30">
                                <XCircle className="w-3 h-3" />
                                Revisi QC
                              </span>
                            ) : r.QC_STATUS === 'REVOKED' ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-500/15 text-amber-300 text-[10px] font-bold rounded-full border border-amber-500/35">
                                <RotateCcw className="w-3 h-3" />
                                Batal Approve
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-slate-900 text-slate-300 text-[10px] font-bold rounded-full border border-white/10">
                                <AlertCircle className="w-3 h-3 text-amber-400" />
                                {isSubmitted ? 'Antrean QC' : 'Draft / Pending'}
                              </span>
                            )}
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                              isTrabasDone
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                : 'bg-white/5 text-slate-400 border-white/10'
                            }`}>
                              <UploadCloud className="w-3 h-3" />
                              Trabas: {isTrabasDone ? 'SUDAH' : 'BELUM'}
                            </span>
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-right align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleInspect(r)}
                              className="px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 rounded-lg border border-amber-500/30 transition-all inline-flex items-center gap-1 font-bold cursor-pointer"
                              title="Buka Lembar Inspeksi & Checklist QC Awal"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Periksa QC
                            </button>
                            {onNavigateToInput && (
                              <button
                                type="button"
                                onClick={() => onNavigateToInput(r)}
                                className="px-2.5 py-1.5 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 rounded-lg border border-sky-500/30 transition-all inline-flex items-center gap-1 font-bold cursor-pointer"
                                title="Buka bidang ini di Form Input untuk mengedit data lahan lengkap"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                Edit Lahan
                              </button>
                            )}
                          </div>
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

      {/* INSPECTION & QC AWAL DETAILED MODAL */}
      {selectedRecord && liveModalProgress && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 z-50 overflow-y-auto animate-fadeIn">
          <div className="glass-card rounded-3xl border border-white/10 max-w-5xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-slideUp">
            {/* Modal Header */}
            <div className="bg-slate-900/80 text-white px-6 py-4 flex flex-wrap justify-between items-center gap-3 shrink-0 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <UserCheck className="w-5 h-5 text-amber-400 shrink-0" />
                <div>
                  <h3 className="text-base font-extrabold text-white flex flex-wrap items-center gap-2">
                    <span>Inspeksi Lahan &amp; Lembar QC Awal</span>
                    <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                      selectedRecord.QC_STATUS === 'APPROVED'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : selectedRecord.QC_STATUS === 'REJECTED'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                        : selectedRecord.QC_STATUS === 'REVOKED'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : 'bg-white/10 text-slate-300 border-white/15'
                    }`}>
                      {selectedRecord.QC_STATUS || 'PENDING'}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 font-mono mt-0.5">
                    {selectedRecord.CODE} · {selectedRecord.NAMA || '-'} · Desa {selectedRecord.DESA}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {onNavigateToInput && (
                  <button
                    type="button"
                    onClick={() => {
                      const rec = selectedRecord;
                      handleCloseModal();
                      onNavigateToInput(rec);
                    }}
                    className="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-500 text-white-keep rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-sm"
                    title="Buka di Form Input untuk mengedit luas, batas, bangunan, tanaman, atau unggah berkas"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Data Lahan Lengkap</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Scroll Content */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 scrollbar-thin">
              {/* Action feedback */}
              {actionMessage && (
                <div className={`p-3.5 rounded-xl border text-xs font-semibold ${
                  actionMessage.type === 'success'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                }`}>
                  {actionMessage.text}
                </div>
              )}

              {/* Pengajuan QC Info from Tim Input */}
              {(selectedRecord.AJUKAN_QC === 'IYA' || selectedRecord.CATATAN_PENGINPUT || selectedRecord.DIAJUKAN_OLEH) && (
                <div className="p-3.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="font-extrabold text-sky-300 flex items-center gap-1.5">
                      <Inbox className="w-4 h-4" />
                      <span>
                        Info Pengajuan Tim Input (Lanjut QC: {selectedRecord.AJUKAN_QC || 'BELUM'})
                        {selectedRecord.AJUKAN_QC === 'IYA' && (!selectedRecord.QC_STATUS || selectedRecord.QC_STATUS === 'PENDING') && selectedRecord.QC_DATE && (
                          <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px]">
                            Revisi Masuk Lagi
                          </span>
                        )}
                      </span>
                    </p>
                    <p className="text-slate-300">
                      Diajukan oleh: <strong className="text-white">{selectedRecord.DIAJUKAN_OLEH || '-'}</strong> · Tanggal: <strong className="text-white">{selectedRecord.TGL_AJUKAN_QC || '-'}</strong>
                    </p>
                    {selectedRecord.CATATAN_PENGINPUT && (
                      <p className="text-slate-200">
                        Catatan Penginput: <strong className="text-amber-300">{selectedRecord.CATATAN_PENGINPUT}</strong>
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* SECTION A: FULL LEMBAR CHECKLIST QC AWAL */}
              <div className="p-5 rounded-2xl border border-amber-500/30 bg-amber-500/5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div>
                    <h4 className="text-sm font-extrabold text-white uppercase tracking-wider flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      Lembar Checklist &amp; Legalitas QC Awal
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Nama Inventarisasi: <strong className="text-white">{selectedRecord.NAMA || '-'}</strong>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                      liveModalProgress.isFolderingSynced
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    }`}>
                      <FolderCheck className="w-3.5 h-3.5" />
                      {liveModalProgress.isFolderingSynced
                        ? 'Foldering: Tersinkron Drive'
                        : 'Warning Foldering: Belum Ter-folder'}
                    </span>
                    <button
                      type="button"
                      onClick={handleAutoDetectFromLinks}
                      className="px-3 py-1.5 bg-white/10 hover:bg-white/15 text-amber-300 rounded-lg text-[11px] font-bold border border-white/15 flex items-center gap-1.5 cursor-pointer"
                      title="Deteksi ulang status SUDAH/BELUM otomatis dari tautan Google Drive"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Auto-Deteksi dari Link Drive
                    </button>
                  </div>
                </div>

                {/* Legalitas & Status Dropdowns */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Jenis Alas Hak</label>
                    <select
                      value={jenisAlasHak}
                      onChange={(e) => setJenisAlasHak(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="" className="bg-slate-950">-- Pilih Jenis Alas Hak --</option>
                      {alasHakOptions.map(opt => (
                        <option key={opt} value={opt} className="bg-slate-950">{opt}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Peralihan Hak</label>
                    <select
                      value={jenisPeralihanHak}
                      onChange={(e) => {
                        const val = e.target.value;
                        setJenisPeralihanHak(val);
                        if (val.toUpperCase() === 'SESUAI') {
                          setCekDokPendukung('SUDAH');
                        }
                        if (val.toUpperCase() === 'KONSINYASI') {
                          setKonsinyasi('IYA');
                        }
                      }}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="" className="bg-slate-950">-- Pilih Peralihan Hak --</option>
                      {peralihanOptions.map(opt => (
                        <option key={opt} value={opt} className="bg-slate-950">{opt}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Cek BPN</label>
                    <select
                      value={konfirmasiBpn}
                      onChange={(e) => setKonfirmasiBpn(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="" className="bg-slate-950">-- Belum Dipilih --</option>
                      <option value="IYA" className="bg-slate-950">IYA</option>
                      <option value="TIDAK" className="bg-slate-950">TIDAK</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Berkas Fasum</label>
                    <select
                      value={berkasFasum}
                      onChange={(e) => setBerkasFasum(e.target.value as '-' | 'BELUM' | 'SUDAH')}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="-" className="bg-slate-950">- (Bukan Fasum / Warga Biasa)</option>
                      <option value="BELUM" className="bg-slate-950">BELUM (Mode Fasum — Belum Lengkap)</option>
                      <option value="SUDAH" className="bg-slate-950">SUDAH (Mode Fasum — Surat Keterangan Ada)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Konsinyasi</label>
                    <select
                      value={konsinyasi}
                      onChange={(e) => setKonsinyasi(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="" className="bg-slate-950">-- Belum Dipilih --</option>
                      <option value="TIDAK" className="bg-slate-950">TIDAK</option>
                      <option value="IYA" className="bg-slate-950">IYA</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-300 uppercase mb-1">Upload Trabas</label>
                    <select
                      value={uploadTrabas}
                      onChange={(e) => setUploadTrabas(e.target.value as 'BELUM' | 'SUDAH')}
                      className="w-full px-3 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="BELUM" className="bg-slate-950">BELUM</option>
                      <option value="SUDAH" className="bg-slate-950">SUDAH</option>
                    </select>
                  </div>
                </div>

                {/* Mode Information Banner */}
                {liveModalProgress.isFasum && (
                  <div className="p-3 rounded-xl bg-sky-500/15 border border-sky-500/35 text-xs text-sky-300">
                    <strong>Mode Berkas FASUM Aktif:</strong> Penilaian progres hanya menghitung <strong>3 item wajib</strong> (Berkas Fasum / Surat Keterangan, Photo Inventarisasi, dan Form Inventarisasi). KTP, KK, Alas Hak, Dokumen Pendukung, dan Selfi tidak diwajibkan.
                  </div>
                )}
                {liveModalProgress.isKonsinyasi && (
                  <div className="p-3 rounded-xl bg-purple-500/15 border border-purple-500/35 text-xs text-purple-300">
                    <strong>Mode Konsinyasi Aktif:</strong> Jika berkas hanya melampirkan surat desa &amp; surat BPN (tanpa KTP/KK), Tim QC tetap dapat klik <strong>Approve / Lolos QC</strong> dan progres otomatis dianggap <strong>100,0% (LENGKAP)</strong>.
                  </div>
                )}

                {/* 7 Checklist Items (Full unabbreviated labels!) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    {
                      label: 'KTP',
                      val: cekKtp,
                      setter: setCekKtp,
                      hasLink: Boolean(selectedRecord.LINK_KTP),
                      optionalInFasum: true,
                      note: ''
                    },
                    {
                      label: 'KK',
                      val: cekKk,
                      setter: setCekKk,
                      hasLink: Boolean(selectedRecord.LINK_KK),
                      optionalInFasum: true,
                      note: ''
                    },
                    {
                      label: 'Alas Hak',
                      val: cekAlasHak,
                      setter: setCekAlasHak,
                      hasLink: Boolean(selectedRecord.LINK_ALAS_HAK),
                      optionalInFasum: true,
                      note: ''
                    },
                    {
                      label: 'Dokumen Pendukung',
                      val: liveModalProgress.isPeralihanSesuai ? 'SUDAH' : cekDokPendukung,
                      setter: setCekDokPendukung,
                      hasLink: hasDokPendukungLinks,
                      optionalInFasum: true,
                      disabled: liveModalProgress.isPeralihanSesuai,
                      note: liveModalProgress.isPeralihanSesuai ? 'Auto SUDAH (Peralihan SESUAI)' : ''
                    },
                    {
                      label: 'Selfi',
                      val: cekSelfi,
                      setter: setCekSelfi,
                      hasLink: Boolean(selectedRecord.LINK_WAJAH_PEMILIK),
                      optionalInFasum: true,
                      note: ''
                    },
                    {
                      label: 'Photo Inventarisasi',
                      val: cekPhotoInv,
                      setter: setCekPhotoInv,
                      hasLink: hasPhotoInvLinks,
                      optionalInFasum: false,
                      note: 'Auto dari link foto, bisa ubah manual'
                    },
                    {
                      label: 'Form Inventarisasi',
                      val: cekFormInv,
                      setter: setCekFormInv,
                      hasLink: null,
                      optionalInFasum: false,
                      note: 'Manual QC (semua TTD lengkap)'
                    }
                  ].map((item, i) => {
                    const dimmed = liveModalProgress.isFasum && item.optionalInFasum;
                    return (
                      <div
                        key={i}
                        className={`p-3 rounded-xl border space-y-1.5 ${
                          dimmed
                            ? 'bg-slate-900/30 border-white/5 opacity-55'
                            : item.val === 'SUDAH'
                            ? 'bg-emerald-500/10 border-emerald-500/30'
                            : 'bg-slate-900/70 border-white/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-extrabold text-white">{item.label}</span>
                          {dimmed ? (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-white/10 text-slate-400">
                              Opsional Fasum
                            </span>
                          ) : item.hasLink !== null ? (
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                              item.hasLink
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}>
                              {item.hasLink ? 'Link Ada' : 'No Link'}
                            </span>
                          ) : (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                              Manual QC
                            </span>
                          )}
                        </div>
                        <select
                          value={item.val}
                          disabled={item.disabled}
                          onChange={(e) => item.setter(e.target.value as 'BELUM' | 'SUDAH')}
                          className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/15 rounded-lg text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer disabled:opacity-70"
                        >
                          <option value="BELUM" className="bg-slate-950">BELUM</option>
                          <option value="SUDAH" className="bg-slate-950">SUDAH</option>
                        </select>
                        {item.note && (
                          <p className="text-[9px] text-slate-400 leading-tight">{item.note}</p>
                        )}
                      </div>
                    );
                  })}

                  {/* Summary Progress Tile */}
                  <div className="p-3 rounded-xl border border-amber-500/35 bg-slate-950/80 flex flex-col justify-between space-y-2">
                    <div>
                      <span className="text-[10px] font-extrabold text-amber-300 uppercase block">
                        Progres &amp; Status Berkas
                      </span>
                      <div className="flex items-baseline justify-between mt-1">
                        <span className="text-xl font-black text-white">{liveModalProgress.percentLabel}</span>
                        <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                          liveModalProgress.statusKelengkapan === 'LENGKAP'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                        }`}>
                          {liveModalProgress.statusKelengkapan}
                        </span>
                      </div>
                    </div>
                    <div>
                      <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            liveModalProgress.statusKelengkapan === 'LENGKAP' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          style={{ width: `${Math.min(100, liveModalProgress.percent)}%` }}
                        />
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1">
                        {liveModalProgress.completedCount}/{liveModalProgress.totalRequiredCount} item wajib terpenuhi
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION B: EXISTING LAND DETAILS & DRIVE DOCUMENTS */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* 1. Lahan & Owner */}
                <div className="p-4 rounded-2xl border border-white/5 space-y-3 bg-white/5 shadow-inner">
                  <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5 border-b border-white/10 pb-2">
                    <MapPin className="w-4 h-4 text-amber-400" />
                    Detail Bidang &amp; Identitas Pemilik
                  </h4>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <p className="text-slate-400 font-medium">Nama Inventarisasi:</p>
                    <p className="font-bold text-white text-right">{selectedRecord.NAMA || '-'}</p>

                    <p className="text-slate-400 font-medium">NIK Lahan:</p>
                    <p className="font-mono text-slate-300 text-right">{selectedRecord.NIK || '-'}</p>

                    <p className="text-slate-400 font-medium">TTL / Kelamin:</p>
                    <p className="text-slate-300 text-right">
                      {selectedRecord.TTL || '-'} / {selectedRecord.JENIS_KELAMIN || '-'}
                    </p>

                    <p className="text-slate-400 font-medium">Desa / SPAN / No. Bid:</p>
                    <p className="text-slate-300 text-right">
                      {selectedRecord.DESA} / {selectedRecord.SPAN} / {selectedRecord.NOBID}
                    </p>

                    <p className="text-slate-400 font-medium">Luas Terdaftar:</p>
                    <p className="font-bold text-amber-300 text-right">{selectedRecord.LUAS || '0'} m²</p>

                    <p className="text-slate-400 font-medium">Nomor Hak / Nama:</p>
                    <p className="text-slate-300 text-right">
                      {selectedRecord.NOMER_HAK || '-'} / {selectedRecord.NAMA_ALAS_HAK || '-'}
                    </p>

                    <p className="text-slate-400 font-medium">Kades / Saksi:</p>
                    <p className="text-slate-300 text-right">
                      {selectedRecord.NAMA_KADES || '-'} / {selectedRecord.NAMA_SAKSI_1 || '-'}
                    </p>
                  </div>

                  {/* Populated Buildings */}
                  <div className="pt-2 border-t border-white/10">
                    <span className="font-bold text-slate-300 text-[11px] block mb-1">
                      <Home className="w-3.5 h-3.5 inline mr-1 text-amber-400" />
                      Bangunan Terdata:
                    </span>
                    {selectedRecord.buildings?.filter(b => b.luas || b.bentuk || b.jenis).length === 0 ? (
                      <p className="text-[11px] text-slate-400 italic">Tidak ada bangunan terdata</p>
                    ) : (
                      <div className="max-h-[100px] overflow-y-auto space-y-1 pr-1">
                        {selectedRecord.buildings?.map((b, idx) => {
                          if (!b.luas && !b.bentuk && !b.jenis) return null;
                          return (
                            <div key={idx} className="bg-slate-900 px-2 py-1 rounded-lg border border-white/5 text-[10px] flex justify-between text-slate-300">
                              <span className="font-bold text-slate-300">Bangunan #{idx + 1} ({b.jenis || '-'})</span>
                              <span className="text-slate-400 font-mono">{b.bentuk || '-'} · {b.luas || '0'} m²</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* 2. Tinjau Dokumen Drive */}
                <div className="p-4 rounded-2xl border border-white/5 space-y-3 bg-white/5 shadow-inner">
                  <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5 border-b border-white/10 pb-2">
                    <FileText className="w-4 h-4 text-amber-400" />
                    Tinjau Dokumen Google Drive
                  </h4>
                  <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1 scrollbar-thin">
                    {[
                      { label: 'KTP', link: selectedRecord.LINK_KTP },
                      { label: 'Kartu Keluarga (KK)', link: selectedRecord.LINK_KK },
                      { label: 'Alas Hak Lahan', link: selectedRecord.LINK_ALAS_HAK },
                      { label: 'Selfi / Wajah Pemilik', link: selectedRecord.LINK_WAJAH_PEMILIK },
                      { label: 'Photo Inventarisasi 1', link: selectedRecord.LINK_DOKUMENTASI_BIDANG },
                      { label: 'Photo Inventarisasi 2', link: selectedRecord.LINK_DOKUMENTASI_BIDANG_2 },
                      { label: 'Photo Inventarisasi 3', link: selectedRecord.LINK_DOKUMENTASI_BIDANG_3 },
                      ...(isFourPhotoProject || selectedRecord.LINK_DOKUMENTASI_BIDANG_4
                        ? [{ label: 'Photo Inventarisasi 4', link: selectedRecord.LINK_DOKUMENTASI_BIDANG_4 }]
                        : []),
                      ...(selectedRecord.LINK_PERALIHAN_HAK ? [{ label: 'Peralihan (Arsip)', link: selectedRecord.LINK_PERALIHAN_HAK }] : []),
                      { label: 'Jual-Beli / AJB', link: selectedRecord.LINK_JUAL_BELI },
                      { label: 'Keterangan Waris', link: selectedRecord.LINK_KETERANGAN_WARIS },
                      { label: 'Kuasa Waris', link: selectedRecord.LINK_KUASA_WARIS },
                      { label: 'Surat Kuasa', link: selectedRecord.LINK_SURAT_KUASA },
                      { label: 'Keterangan Beda Nama', link: selectedRecord.LINK_KET_BEDA_NAMA },
                      { label: 'Akta Wakaf', link: selectedRecord.LINK_WAKAF },
                      { label: 'Klaim Tanaman', link: selectedRecord.LINK_KLAIM_TANAMAN },
                      { label: 'Klaim Bangunan', link: selectedRecord.LINK_KLAIM_BANGUNAN },
                      { label: 'Dokumen Lain / Surat Keterangan', link: selectedRecord.LINK_DOKUMEN_LAIN }
                    ].map((doc, idx) => (
                      <div key={idx} className="flex items-center justify-between text-xs bg-slate-900 p-1.5 rounded-lg border border-white/5 text-slate-300">
                        <span className="font-semibold text-slate-300 text-[11px] truncate pr-2">{doc.label}</span>
                        {doc.link ? (
                          <a
                            href={doc.link}
                            target="_blank"
                            referrerPolicy="no-referrer"
                            rel="noopener noreferrer"
                            className="px-2 py-1 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-[10px] font-bold rounded-md flex items-center gap-1 shrink-0 transition-colors"
                          >
                            Buka File
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-[10px] text-slate-500 font-medium bg-slate-950 border border-white/5 px-2 py-1 rounded-md">Belum Ada</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* 3. Plants List */}
                <div className="p-4 rounded-2xl border border-white/5 space-y-3 bg-white/5 md:col-span-2 shadow-inner">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                    <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <Sprout className="w-4 h-4 text-amber-400" />
                      Pohon &amp; Tanaman Produktif Terdata
                    </h4>
                    {analyzeRecordPlantRepetition(selectedRecord, true).repetitionGroups.length > 0 && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={async () => {
                          setIsSaving(true);
                          try {
                            const { updatedRecord, mergedSlotsCount } = consolidateRepeatedPlantsInRecord(selectedRecord, true);
                            await onSaveQC(updatedRecord);
                            setSelectedRecord(updatedRecord);
                            setActionMessage({
                              type: 'success',
                              text: `Berhasil menggabungkan ${mergedSlotsCount} slot tanaman yang berulang (Auto-Sum) pada bidang ini!`
                            });
                          } catch (err: any) {
                            setActionMessage({
                              type: 'error',
                              text: `Gagal menggabungkan tanaman: ${err?.message || 'Error'}`
                            });
                          } finally {
                            setIsSaving(false);
                          }
                        }}
                        className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] rounded-lg flex items-center gap-1.5 cursor-pointer shadow-sm"
                      >
                        <GitMerge className="w-3.5 h-3.5" />
                        <span>Gabungkan {analyzeRecordPlantRepetition(selectedRecord, true).duplicateSlotCount} Slot Tanaman Berulang</span>
                      </button>
                    )}
                  </div>

                  {selectedRecord.plants?.filter(p => p.jenis).length === 0 ? (
                    <p className="text-xs text-slate-400 italic py-1 text-center">Tidak ada tanaman terdata di atas lahan ini</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                      {selectedRecord.plants?.map((p, idx) => {
                        if (!p.jenis) return null;
                        const sm = parseInt(p.sudah_menghasilkan) || 0;
                        const bm = parseInt(p.belum_menghasilkan) || 0;
                        const total = sm + bm;
                        return (
                          <div key={idx} className="bg-slate-900 p-2.5 rounded-xl border border-white/5 text-[11px] space-y-1 text-slate-300">
                            <div className="flex justify-between items-center border-b border-white/5 pb-1">
                              <span className="font-bold text-white truncate">{p.jenis}</span>
                              <span className="font-extrabold text-amber-300 font-mono">{total} Pohon</span>
                            </div>
                            <div className="grid grid-cols-2 gap-1 text-[10px] text-slate-400">
                              <p>Mghasilkan: <strong className="text-white">{sm}</strong></p>
                              <p>Blm Hasil: <strong className="text-white">{bm}</strong></p>
                              <p className="col-span-2 text-[9px] text-slate-500">
                                Ukuran: K({p.kecil || 0}) S({p.sedang || 0}) B({p.besar || 0})
                              </p>
                              {p.keterangan && p.keterangan.trim() !== '' && (
                                <p className="col-span-2 text-[10px] text-amber-300 border-t border-white/5 pt-1 mt-0.5">
                                  Ket: {p.keterangan}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Assessment Footer Form */}
            <div className="bg-slate-900/80 p-5 border-t border-white/10 shrink-0 space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[10px] font-bold text-slate-300 uppercase">Kekurangan Berkas</label>
                    {liveModalProgress.missingLabels.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setKekuranganBerkas(liveModalProgress.missingLabels.join(', '))}
                        className="text-[10px] font-bold text-amber-300 hover:underline cursor-pointer"
                      >
                        Isi otomatis dari item BELUM ({liveModalProgress.missingLabels.length})
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={kekuranganBerkas}
                    onChange={(e) => setKekuranganBerkas(e.target.value)}
                    placeholder="Contoh: Form Inventarisasi belum TTD Kades, KTP buram..."
                    className="w-full px-3.5 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-300 uppercase mb-1">
                    Catatan QC / Pesan Revisi / Alasan Batal Approve
                  </label>
                  <input
                    type="text"
                    value={qcNotes}
                    onChange={(e) => setQcNotes(e.target.value)}
                    placeholder="Pesan yang akan tampil di notifikasi Tim Input..."
                    className="w-full px-3.5 py-2 bg-slate-950 border border-white/15 rounded-xl text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <Info className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Verifikator: <strong className="text-slate-200">{adminEmail || 'Tim QC'}</strong></span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => handleQcAction('DRAFT')}
                    className="px-3.5 py-2 bg-white/10 hover:bg-white/15 text-slate-200 rounded-xl text-xs font-bold border border-white/15 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    <span>Simpan Draft QC</span>
                  </button>

                  {selectedRecord.QC_STATUS === 'APPROVED' && (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => handleQcAction('REVOKE')}
                      className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                      title="Batalkan status Approve agar Tim Input bisa mengedit lagi & terima notifikasi"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Batalkan Approve</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => handleQcAction('REJECT')}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white-keep rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Kembalikan untuk Revisi</span>
                  </button>

                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => handleQcAction('APPROVE')}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white-keep rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    <CheckCircle className="w-3.5 h-3.5" />
                    <span>Approve / Lolos QC</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
