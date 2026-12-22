import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  FileText, Upload, CheckCircle2, AlertCircle, ExternalLink, 
  Search, Loader2, FolderOpen, Info, ShieldAlert, MapPin, Check,
  FileDown, Cloud, PenTool, Trash2, Layers, FolderCheck, Image as ImageIcon,
  X, Archive, Zap, RefreshCw, Images, Eye, ZoomIn, ZoomOut, RotateCw, Send
} from 'lucide-react';
import { type LandRecord, type InventoryFormPdfConfig, resolveInventoryPhotoLayout, resolveInventoryTemplateStyle, computeQcAwalProgress } from '../types';
import { enqueueBackgroundPdfJob } from '../lib/backgroundPdfQueue';
import { getRecordUniqueKey } from '../lib/parcelManagement';
import {
  enqueueFormInventPrintRequest,
  markFormInventPrintCompleted
} from '../lib/printQueueStorage';
import { 
  findOrCreateFolder, 
  uploadFileToDrive, 
  getOrCreateParcelFolderHierarchy, 
  collectClaimedDriveFolderIds,
  getCategoryForDocType,
  buildSanitizedFileName,
  archiveReplacedParcelFiles,
  archiveSingleParcelDriveFile,
  compressPhotoFileForUpload,
  type ParcelSubfolderCategory,
  PARCEL_SUBFOLDERS,
  PARCEL_ARCHIVE_SUBFOLDER
} from '../lib/googleApi';
import { isHeicFile, normalizeHeicFileIfNeeded } from '../lib/heicConverter';
import { fetchDriveKtpPreview, prepareLocalKtpPreview, type DriveFilePreviewResult } from '../lib/ktpOcr';
import { generateInventoryPDF, getVendorPresetDefaults } from '../lib/pdfGenerator';
import { getCoordinateProjectionOption } from '../lib/geoUtils';
import { resolveProjectTitleByDesa } from '../lib/projectTitleHelper';

interface DocUploadProps {
  records: LandRecord[];
  allProjectRecords?: LandRecord[];
  accessToken: string;
  onUpdateRecord: (updatedRecord: LandRecord) => Promise<void>;
  uploadsFolderId?: string;
  activeProjectId?: string;
  activeProjectName?: string;
  inventoryPdfConfig?: InventoryFormPdfConfig;
  loadedGeoJSONs?: any[];
  preselectedRecordId?: string | null;
  /** Embedded inside FormInput Tab 1 (hides search sidebar & Form Invent PDF tab, binds directly to live form record) */
  embedded?: boolean;
  /** Live LandRecord from FormInput so upload immediately works & carries latest edits without saving twice */
  embeddedRecord?: LandRecord | null;
  /** Optional hook called right before batch upload (e.g. auto-save a newly created unsaved parcel first) */
  onBeforeUpload?: () => Promise<LandRecord | null>;
  requestedByName?: string;
}

type DocType = 
  | 'KTP' 
  | 'KK' 
  | 'Alas_Hak' 
  | 'Peralihan_Hak'
  | 'Jual_Beli'
  | 'Keterangan_Waris'
  | 'Kuasa_Waris'
  | 'Surat_Kuasa'
  | 'Ket_Beda_Nama'
  | 'Wakaf'
  | 'Klaim_Tanaman'
  | 'Klaim_Bangunan'
  | 'Dokumen_Lain'
  | 'Dokumentasi_Bidang'
  | 'Dokumentasi_Bidang_2'
  | 'Dokumentasi_Bidang_3'
  | 'Dokumentasi_Bidang_4'
  | 'Wajah_Pemilik'
  | 'TTD_PEMILIK'
  | 'TTD_SAKSI_1'
  | 'TTD_SAKSI_2'
  | 'TTD_TIM_1'
  | 'TTD_TIM_2'
  | 'TTD_KADES'
  | 'CAP_DESA';

interface DocTypeConfig {
  key: keyof LandRecord;
  label: string;
  description: string;
  docType: DocType;
  isSignature?: boolean;
}

interface StagedSlotFile {
  file: File;
  previewUrl: string | null;
  addedAt: number;
  convertedFromHeic?: boolean;
}

interface SlotUploadStatus {
  state: 'idle' | 'queued' | 'uploading' | 'done' | 'error';
  message?: string;
  archivedCount?: number;
}

const COMPRESS_PREF_KEY = 'ventura_doc_upload_auto_compress';
const MAX_PARALLEL_UPLOADS = 3;

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DocUpload({ 
  records, 
  allProjectRecords,
  accessToken, 
  onUpdateRecord, 
  uploadsFolderId,
  activeProjectId,
  activeProjectName,
  inventoryPdfConfig,
  loadedGeoJSONs,
  preselectedRecordId = null,
  embedded = false,
  embeddedRecord = null,
  onBeforeUpload,
  requestedByName
}: DocUploadProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(preselectedRecordId || null);
  const [isSavingPDFToDrive, setIsSavingPDFToDrive] = useState(false);
  const [activeCategoryTab, setActiveCategoryTab] = useState<ParcelSubfolderCategory>('1. Dokumentasi Lapangan dan Foto Warga');
  const [convertingHeicSlots, setConvertingHeicSlots] = useState<Record<string, boolean>>({});

  // Quick-Preview ("Intip Berkas") Lightbox state (supports both Drive links & staged local files, JPG/PNG/PDF)
  const [previewTarget, setPreviewTarget] = useState<{
    label: string;
    fileName?: string;
    driveUrl?: string;
    localFile?: File;
  } | null>(null);
  const [previewMedia, setPreviewMedia] = useState<DriveFilePreviewResult | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewRotate, setPreviewRotate] = useState(0);

  // Soft-Delete ("Hapus -> Pindah ke 5. Arsip + Hapus Link DB") confirmation state
  const [archiveTargetSlot, setArchiveTargetSlot] = useState<{
    slot: DocTypeConfig;
    linkValue: string;
  } | null>(null);
  const [isArchivingSlot, setIsArchivingSlot] = useState(false);

  // Revoke lightbox preview ObjectURL on unmount/change
  useEffect(() => {
    return () => {
      if (previewMedia?.shouldRevoke && previewMedia.imageUrl) {
        try { URL.revokeObjectURL(previewMedia.imageUrl); } catch {}
      }
    };
  }, [previewMedia]);

  useEffect(() => {
    if (preselectedRecordId) {
      setSelectedRecordId(preselectedRecordId);
    }
  }, [preselectedRecordId]);
  
  // Search state for cascading dropdowns
  const [searchMethod, setSearchMethod] = useState<'dropdown' | 'manual'>('dropdown');
  const [selectedDesa, setSelectedDesa] = useState('');
  const [selectedSpan, setSelectedSpan] = useState('');
  const [selectedNobid, setSelectedNobid] = useState('');

  // Reset child selectors when parent changes
  useEffect(() => {
    setSelectedSpan('');
    setSelectedNobid('');
  }, [selectedDesa]);

  useEffect(() => {
    setSelectedNobid('');
  }, [selectedSpan]);

  // Compute unique values for dropdowns
  const uniqueDesas = useMemo(() => {
    const desas = records.map(r => r.DESA?.trim()).filter(Boolean);
    return Array.from(new Set(desas)).sort();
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

  // Loading, staging, parallel upload & drag-drop states
  const [stagedFiles, setStagedFiles] = useState<Partial<Record<DocType, StagedSlotFile>>>({});
  const [slotStatuses, setSlotStatuses] = useState<Partial<Record<DocType, SlotUploadStatus>>>({});
  const [isBatchUploading, setIsBatchUploading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ total: number; completed: number; failed: number; archivedTotal: number }>({
    total: 0,
    completed: 0,
    failed: 0,
    archivedTotal: 0
  });
  const [dragOverSlot, setDragOverSlot] = useState<DocType | null>(null);
  const [dragOverPhotoBulk, setDragOverPhotoBulk] = useState(false);
  const [autoCompressPhotos, setAutoCompressPhotos] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(COMPRESS_PREF_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [isDownloadingPDF, setIsDownloadingPDF] = useState(false);
  const [isQueueingOfficePrint, setIsQueueingOfficePrint] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleRequestOfficePrint = async () => {
    if (!selectedRecord) return;
    if (!activeProjectId) {
      setStatusMessage({
        type: 'error',
        text: 'Project ID tidak tersedia untuk mengirim antrean cetak ke Admin kantor.'
      });
      return;
    }
    setIsQueueingOfficePrint(true);
    setStatusMessage(null);
    try {
      const recordKey = getRecordUniqueKey(selectedRecord);
      await enqueueFormInventPrintRequest({
        projectId: activeProjectId,
        recordKey,
        code: selectedRecord.CODE || recordKey,
        desa: selectedRecord.DESA || '-',
        span: selectedRecord.SPAN || '-',
        nobid: selectedRecord.NOBID || '-',
        nama: selectedRecord.NAMA || '-',
        requestedBy: requestedByName || 'Tim Lapangan'
      });
      setStatusMessage({
        type: 'success',
        text: `📤 Antrean cetak untuk Bidang No. ${selectedRecord.NOBID || '-'} (${selectedRecord.NAMA || selectedRecord.CODE}) berhasil dikirim ke Admin Kantor! Admin di kantor bisa langsung memproses & push PDF lengkap ke Drive.`
      });
    } catch (err: any) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Gagal mengirim antrean cetak ke Admin Kantor.'
      });
    } finally {
      setIsQueueingOfficePrint(false);
    }
  };
  const stagedFilesRef = useRef(stagedFiles);
  stagedFilesRef.current = stagedFiles;

  // Revoke any object URLs on unmount
  useEffect(() => {
    return () => {
      (Object.values(stagedFilesRef.current) as Array<StagedSlotFile | undefined>).forEach((item) => {
        if (item?.previewUrl) {
          try { URL.revokeObjectURL(item.previewUrl); } catch {}
        }
      });
    };
  }, []);

  const toggleAutoCompress = () => {
    setAutoCompressPhotos((prev) => {
      const next = !prev;
      try { localStorage.setItem(COMPRESS_PREF_KEY, String(next)); } catch {}
      return next;
    });
  };

  // Resolve per-project photo layout (Bangkinang-Petapahan uses 4 field photos + separate selfie = 5 photo slots)
  const photoLayout = useMemo(
    () => resolveInventoryPhotoLayout(inventoryPdfConfig, activeProjectName),
    [inventoryPdfConfig, activeProjectName]
  );
  const isFourPhotoMode = photoLayout.mode === 'FOUR_GRID_2X2';

  // Configuration for Category 1: Dokumentasi Lapangan dan Foto Warga
  const photoSlots = useMemo<DocTypeConfig[]>(() => [
    { key: 'LINK_DOKUMENTASI_BIDANG', label: 'Foto Kondisi Bidang Lahan 1', description: 'Foto/Gambar (JPG, JPEG, PNG) atau PDF kondisi fisik bidang tanah lokasi 1.', docType: 'Dokumentasi_Bidang' },
    { key: 'LINK_DOKUMENTASI_BIDANG_2', label: 'Foto Kondisi Bidang Lahan 2', description: 'Foto/Gambar (JPG, JPEG, PNG) atau PDF kondisi fisik bidang tanah lokasi 2.', docType: 'Dokumentasi_Bidang_2' },
    { key: 'LINK_DOKUMENTASI_BIDANG_3', label: 'Foto Kondisi Bidang Lahan 3', description: 'Foto/Gambar (JPG, JPEG, PNG) atau PDF kondisi fisik bidang tanah lokasi 3.', docType: 'Dokumentasi_Bidang_3' },
    ...(isFourPhotoMode
      ? [{ key: 'LINK_DOKUMENTASI_BIDANG_4' as keyof LandRecord, label: 'Foto Kondisi Bidang Lahan 4', description: 'Foto/Gambar (JPG, JPEG, PNG) atau PDF kondisi fisik bidang tanah lokasi 4 (Form Inventarisasi 2×2).', docType: 'Dokumentasi_Bidang_4' as DocType }]
      : []),
    { key: 'LINK_WAJAH_PEMILIK', label: 'Foto Wajah Pemilik / Patok', description: 'Foto/Gambar (JPG, JPEG, PNG) atau PDF wajah dari pemilik lahan / patok batas (terpisah dari 4 foto bidang).', docType: 'Wajah_Pemilik' }
  ], [isFourPhotoMode]);

  const signatureSlots: DocTypeConfig[] = [
    { key: 'TTD_PEMILIK', label: 'Tanda Tangan Pemilik / Pihak Berhak', description: 'Tanda tangan digital Warga / Ahli Waris Pihak Berhak (PNG Transparan).', docType: 'TTD_PEMILIK', isSignature: true },
    { key: 'TTD_SAKSI_1', label: 'Tanda Tangan Saksi 1', description: 'Tanda tangan digital Saksi Batas / Lingkungan 1 (PNG Transparan).', docType: 'TTD_SAKSI_1', isSignature: true },
    { key: 'TTD_SAKSI_2', label: 'Tanda Tangan Saksi 2', description: 'Tanda tangan digital Saksi Batas / Lingkungan 2 (PNG Transparan).', docType: 'TTD_SAKSI_2', isSignature: true },
    { key: 'TTD_TIM_1', label: 'Tanda Tangan Tim Pelaksana 1', description: 'Tanda tangan digital Petugas Satgas Lapangan 1 (PNG Transparan).', docType: 'TTD_TIM_1', isSignature: true },
    { key: 'TTD_TIM_2', label: 'Tanda Tangan Tim Pelaksana 2', description: 'Tanda tangan digital Petugas Satgas Lapangan 2 (PNG Transparan).', docType: 'TTD_TIM_2', isSignature: true },
    { key: 'TTD_KADES', label: 'Tanda Tangan Kepala Desa', description: 'Tanda tangan digital Pengesahan Kepala Desa / Lurah (PNG Transparan).', docType: 'TTD_KADES', isSignature: true },
    { key: 'CAP_DESA', label: 'Cap / Stempel Resmi Desa', description: 'Cap stempel basah pemerintahan desa setempat (PNG Transparan 1:1).', docType: 'CAP_DESA', isSignature: true }
  ];

  // Configuration for Category 2: Berkas (KTP, KK, Alas Hak, Dokumen Peralihan Hak, dsb.)
  const berkasSlots: DocTypeConfig[] = [
    { key: 'LINK_KTP', label: 'Scan KTP / Foto KTP', description: 'File PDF atau Gambar (JPG, JPEG, PNG) bukti identitas Kartu Tanda Penduduk.', docType: 'KTP' },
    { key: 'LINK_KK', label: 'Scan Kartu Keluarga (KK)', description: 'File PDF bukti hubungan keluarga / KK pemilik.', docType: 'KK' },
    { key: 'LINK_ALAS_HAK', label: 'Scan Alas Hak Lahan', description: 'File PDF Sertipikat, Letter C, Seporadik atau bukti kepemilikan hak.', docType: 'Alas_Hak' },
    { key: 'LINK_PERALIHAN_HAK', label: 'Scan Dokumen Peralihan Hak (Umum)', description: 'File PDF dokumen peralihan hak kepemilikan tanah.', docType: 'Peralihan_Hak' },
    { key: 'LINK_JUAL_BELI', label: 'Scan Akta Jual Beli / AJB', description: 'File PDF Akta Jual Beli (AJB) atau pelepasan hak.', docType: 'Jual_Beli' },
    { key: 'LINK_KETERANGAN_WARIS', label: 'Scan Surat Keterangan Waris', description: 'File PDF Surat Keterangan Waris yang sah dari kelurahan/kecamatan.', docType: 'Keterangan_Waris' },
    { key: 'LINK_KUASA_WARIS', label: 'Scan Surat Kuasa Waris', description: 'File PDF Surat Kuasa dari seluruh para ahli waris.', docType: 'Kuasa_Waris' },
    { key: 'LINK_SURAT_KUASA', label: 'Scan Surat Kuasa', description: 'File PDF Surat Kuasa penunjukkan pengurusan berkas.', docType: 'Surat_Kuasa' },
    { key: 'LINK_KET_BEDA_NAMA', label: 'Scan Keterangan Beda Nama', description: 'File PDF Surat Keterangan Beda Nama dari kepala desa.', docType: 'Ket_Beda_Nama' },
    { key: 'LINK_WAKAF', label: 'Scan Akta Wakaf', description: 'File PDF Akta Ikrar Wakaf atau dokumen pelepasan wakaf.', docType: 'Wakaf' },
    { key: 'LINK_KLAIM_TANAMAN', label: 'Scan Surat Klaim Tanaman', description: 'File PDF Surat Pernyataan / Klaim ganti rugi tanaman.', docType: 'Klaim_Tanaman' },
    { key: 'LINK_KLAIM_BANGUNAN', label: 'Scan Surat Klaim Bangunan', description: 'File PDF Surat Pernyataan / Klaim ganti rugi bangunan.', docType: 'Klaim_Bangunan' },
    { key: 'LINK_DOKUMEN_LAIN', label: 'Scan Dokumen Lain / Tambahan', description: 'File PDF dokumen pendukung lainnya yang dibutuhkan.', docType: 'Dokumen_Lain' }
  ];

  // Configuration for Category 3: Dokumen (Khusus TTD Digital dan Cap Resmi Desa)
  const dokumenSlots: DocTypeConfig[] = signatureSlots;

  const allSlots = useMemo<DocTypeConfig[]>(
    () => [...photoSlots, ...berkasSlots, ...dokumenSlots],
    [photoSlots]
  );

  const slotByDocType = useMemo(() => {
    const map = new Map<DocType, DocTypeConfig>();
    allSlots.forEach((s) => map.set(s.docType, s));
    return map;
  }, [allSlots]);

  // Selected Record details — in embedded mode bind directly to live form record (merged with live Drive folder / rowNumber)
  const selectedRecord = useMemo(() => {
    if (embedded && embeddedRecord) {
      const liveMatch = records.find(
        r =>
          (embeddedRecord.ID_UNIK && r.ID_UNIK === embeddedRecord.ID_UNIK) ||
          (embeddedRecord.CODE && r.CODE && r.CODE.trim().toUpperCase() === embeddedRecord.CODE.trim().toUpperCase())
      );
      if (liveMatch) {
        return {
          ...liveMatch,
          ...embeddedRecord,
          rowNumber: liveMatch.rowNumber || embeddedRecord.rowNumber,
          ID_UNIK: liveMatch.ID_UNIK || embeddedRecord.ID_UNIK,
          DRIVE_FOLDER_ID: embeddedRecord.DRIVE_FOLDER_ID || liveMatch.DRIVE_FOLDER_ID
        };
      }
      return embeddedRecord;
    }
    if (!selectedRecordId) return null;
    return (
      records.find(r => r.ID_UNIK === selectedRecordId) ||
      records.find(r => r.CODE && r.CODE.trim().toUpperCase() === selectedRecordId.trim().toUpperCase()) ||
      null
    );
  }, [embedded, embeddedRecord, records, selectedRecordId]);

  // Filtered list of records to select from
  const filteredRecords = useMemo(() => {
    if (searchMethod === 'manual') {
      const query = searchQuery.toLowerCase().trim();
      if (!query) return records;
      return records.filter(r =>
        r.CODE.toLowerCase().includes(query) ||
        r.NAMA.toLowerCase().includes(query)
      );
    } else {
      let list = records;
      if (selectedDesa) list = list.filter(r => r.DESA?.trim() === selectedDesa);
      if (selectedSpan) list = list.filter(r => r.SPAN?.trim() === selectedSpan);
      if (selectedNobid) list = list.filter(r => r.NOBID?.trim() === selectedNobid);
      return list;
    }
  }, [records, searchQuery, searchMethod, selectedDesa, selectedSpan, selectedNobid]);

  const clearAllStagedFiles = () => {
    (Object.values(stagedFilesRef.current) as Array<StagedSlotFile | undefined>).forEach((item) => {
      if (item?.previewUrl) {
        try { URL.revokeObjectURL(item.previewUrl); } catch {}
      }
    });
    setStagedFiles({});
    setSlotStatuses({});
    setBatchProgress({ total: 0, completed: 0, failed: 0, archivedTotal: 0 });
  };

  // Clear staging when switching selected parcel (by ID_UNIK or CODE)
  const activeParcelIdentity = selectedRecord?.ID_UNIK || selectedRecord?.CODE || selectedRecordId || null;
  const prevRecordIdRef = useRef<string | null>(activeParcelIdentity);
  useEffect(() => {
    if (prevRecordIdRef.current !== activeParcelIdentity) {
      prevRecordIdRef.current = activeParcelIdentity;
      clearAllStagedFiles();
    }
  }, [activeParcelIdentity]);

  const stagedEntries = useMemo(() => {
    return (Object.entries(stagedFiles) as Array<[DocType, StagedSlotFile | undefined]>)
      .filter((entry): entry is [DocType, StagedSlotFile] => Boolean(entry[1]))
      .sort((a, b) => a[1].addedAt - b[1].addedAt);
  }, [stagedFiles]);

  const stagedCount = stagedEntries.length;

  const stagedCountByCategory = useMemo(() => {
    const counts: Record<ParcelSubfolderCategory, number> = {
      '1. Dokumentasi Lapangan dan Foto Warga': 0,
      '2. Berkas': 0,
      '3. Dokumen': 0,
      '4. Form Invent': 0
    };
    for (const [docType] of stagedEntries) {
      const cat = getCategoryForDocType(docType);
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [stagedEntries]);

  const replacingExistingCount = useMemo(() => {
    if (!selectedRecord) return 0;
    let count = 0;
    for (const [docType] of stagedEntries) {
      const slot = slotByDocType.get(docType);
      if (slot) {
        const cur = selectedRecord[slot.key] as string | undefined;
        if (cur && String(cur).trim() !== '') count++;
      }
    }
    return count;
  }, [selectedRecord, stagedEntries, slotByDocType]);

  const validateFileForDocType = (file: File, docType: DocType): { ok: boolean; error?: string } => {
    const slot = slotByDocType.get(docType);
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const mime = (file.type || '').toLowerCase();

    if (slot?.isSignature) {
      const isImg = mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif'].includes(ext) || isHeicFile(file);
      if (!isImg) {
        return { ok: false, error: `Format ${slot.label} harus berupa gambar (PNG/JPG/HEIC).` };
      }
      return { ok: true };
    }

    const isImageOrPdf =
      docType === 'KTP' ||
      docType.startsWith('Dokumentasi_Bidang') ||
      docType === 'Wajah_Pemilik';

    if (isImageOrPdf) {
      const allowedMimes = [
        'application/pdf',
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/heic',
        'image/heif',
        'image/heic-sequence',
        'image/heif-sequence'
      ];
      const allowedExts = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];
      if (!allowedMimes.includes(mime) && !allowedExts.includes(ext) && !isHeicFile(file)) {
        return {
          ok: false,
          error: `Format ${docType.replace(/_/g, ' ')} harus berupa PDF atau Gambar (JPG, JPEG, PNG, HEIC iPhone).`
        };
      }
      return { ok: true };
    }

    if (mime !== 'application/pdf' && ext !== 'pdf') {
      return {
        ok: false,
        error: `Slot "${slot?.label || docType.replace(/_/g, ' ')}" hanya menerima file berformat PDF.`
      };
    }
    return { ok: true };
  };

  // Stage a single file into a slot (Opsi B: tampung dulu, tidak langsung upload; auto-convert iPhone HEIC -> JPG)
  const stageFileForSlot = async (docType: DocType, rawFile: File): Promise<boolean> => {
    if (!selectedRecord) {
      setStatusMessage({ type: 'error', text: 'Mohon pilih data lahan terlebih dahulu.' });
      return false;
    }
    if (isBatchUploading) {
      setStatusMessage({ type: 'error', text: 'Tunggu antrean upload saat ini selesai sebelum mengubah file.' });
      return false;
    }

    const check = validateFileForDocType(rawFile, docType);
    if (!check.ok) {
      setStatusMessage({ type: 'error', text: check.error || 'Format file tidak sesuai.' });
      return false;
    }

    let file = rawFile;
    let convertedFromHeic = false;

    if (isHeicFile(rawFile)) {
      setConvertingHeicSlots(prev => ({ ...prev, [docType]: true }));
      try {
        const res = await normalizeHeicFileIfNeeded(rawFile);
        file = res.file;
        convertedFromHeic = res.convertedFromHeic;
      } catch (convErr: any) {
        setStatusMessage({
          type: 'error',
          text: convErr?.message || `Gagal mengonversi foto iPhone HEIC "${rawFile.name}" ke JPG.`
        });
        return false;
      } finally {
        setConvertingHeicSlots(prev => {
          const next = { ...prev };
          delete next[docType];
          return next;
        });
      }
    }

    const isImg = file.type.startsWith('image/') || /\.(jpg|jpeg|png|webp)$/i.test(file.name);
    const previewUrl = isImg ? URL.createObjectURL(file) : null;

    setStagedFiles((prev) => {
      const existing = prev[docType];
      if (existing?.previewUrl) {
        try { URL.revokeObjectURL(existing.previewUrl); } catch {}
      }
      return {
        ...prev,
        [docType]: { file, previewUrl, addedAt: Date.now(), convertedFromHeic }
      };
    });
    setSlotStatuses((prev) => ({
      ...prev,
      [docType]: { state: 'idle' }
    }));
    setStatusMessage(
      convertedFromHeic
        ? {
            type: 'success',
            text: `Foto iPhone HEIC "${rawFile.name}" otomatis dikonversi ke JPG (${file.name}) agar tampil sempurna di Form Invent & browser!`
          }
        : null
    );
    return true;
  };

  const unstageSlot = (docType: DocType) => {
    if (isBatchUploading) return;
    setStagedFiles((prev) => {
      const existing = prev[docType];
      if (existing?.previewUrl) {
        try { URL.revokeObjectURL(existing.previewUrl); } catch {}
      }
      const next = { ...prev };
      delete next[docType];
      return next;
    });
    setSlotStatuses((prev) => {
      const next = { ...prev };
      delete next[docType];
      return next;
    });
  };

  // Bulk stage multiple photos into Tab 1 photo slots (supports iPhone HEIC auto-convert + Explorer multi-drag!)
  const handleBulkStagePhotos = async (fileList: FileList | File[]) => {
    if (!selectedRecord) {
      setStatusMessage({ type: 'error', text: 'Mohon pilih data lahan terlebih dahulu.' });
      return;
    }
    if (isBatchUploading) return;

    const files = Array.from(fileList);
    if (files.length === 0) return;

    // Order preference: unstaged & not-yet-uploaded first, then unstaged already-uploaded
    const currentStaged = stagedFilesRef.current;
    const emptySlots = photoSlots.filter(
      (s) => !currentStaged[s.docType] && !String(selectedRecord[s.key] || '').trim()
    );
    const uploadedUnstagedSlots = photoSlots.filter(
      (s) => !currentStaged[s.docType] && String(selectedRecord[s.key] || '').trim() !== ''
    );
    const fallbackAllSlots = photoSlots;

    const orderedTargets =
      emptySlots.length + uploadedUnstagedSlots.length > 0
        ? [...emptySlots, ...uploadedUnstagedSlots]
        : fallbackAllSlots;

    let added = 0;
    let heicConvertedCount = 0;
    const rejected: string[] = [];

    for (const file of files) {
      if (added >= orderedTargets.length) break;
      const targetSlot = orderedTargets[added];
      const check = validateFileForDocType(file, targetSlot.docType);
      if (!check.ok) {
        rejected.push(file.name);
        continue;
      }
      const wasHeic = isHeicFile(file);
      const ok = await stageFileForSlot(targetSlot.docType, file);
      if (ok) {
        added++;
        if (wasHeic) heicConvertedCount++;
      } else {
        rejected.push(file.name);
      }
    }

    const overflow = Math.max(0, files.length - rejected.length - added);
    const heicNote =
      heicConvertedCount > 0 ? ` (${heicConvertedCount} foto iPhone HEIC otomatis dikonversi ke JPG)` : '';
    if (rejected.length > 0) {
      setStatusMessage({
        type: 'error',
        text: `${added} foto masuk antrean${heicNote}. ${rejected.length} file dilewati karena format tidak valid (${rejected.slice(0, 2).join(', ')}).`
      });
    } else if (overflow > 0) {
      setStatusMessage({
        type: 'success',
        text: `${added} foto berhasil dimasukkan ke slot Foto Lapangan${heicNote} (maksimal ${photoSlots.length} slot foto; ${overflow} file berlebih tidak dimasukkan). Cek preview lalu klik "Upload Semua".`
      });
    } else if (added > 0) {
      setStatusMessage({
        type: 'success',
        text: `${added} foto masuk daftar siap upload${heicNote}! Periksa pratinjau tiap slot, lalu klik "Upload Semua Berkas".`
      });
    }
  };

  const handleSlotInputChange = (event: React.ChangeEvent<HTMLInputElement>, docType: DocType) => {
    const file = event.target.files?.[0];
    if (file) {
      void stageFileForSlot(docType, file);
    }
    event.target.value = '';
  };

  // Open Quick-Preview ("Intip Berkas") for either an uploaded Drive link or a staged local file
  const handleOpenSlotPreview = async (params: {
    label: string;
    fileName?: string;
    driveUrl?: string;
    localFile?: File;
  }) => {
    setPreviewTarget(params);
    setPreviewZoom(1);
    setPreviewRotate(0);
    setPreviewError(null);
    setPreviewMedia(prev => {
      if (prev?.shouldRevoke && prev.imageUrl) {
        try { URL.revokeObjectURL(prev.imageUrl); } catch {}
      }
      return null;
    });

    if (params.localFile) {
      setIsLoadingPreview(true);
      try {
        const res = await prepareLocalKtpPreview(params.localFile);
        setPreviewMedia(res);
      } catch (err: any) {
        setPreviewError(err?.message || 'Gagal membuka pratinjau file lokal.');
      } finally {
        setIsLoadingPreview(false);
      }
      return;
    }

    if (params.driveUrl) {
      if (params.driveUrl.startsWith('data:image/')) {
        setPreviewMedia({
          imageUrl: params.driveUrl,
          isPdf: false,
          mimeType: 'image/png',
          shouldRevoke: false
        });
        return;
      }
      if (!accessToken || accessToken === 'GUEST_BYPASS' || accessToken === 'null') {
        setPreviewError('Token Google Drive diperlukan untuk mengintip berkas langsung.');
        return;
      }
      setIsLoadingPreview(true);
      try {
        const res = await fetchDriveKtpPreview(params.driveUrl, accessToken);
        setPreviewMedia(res);
      } catch (err: any) {
        setPreviewError(err?.message || 'Gagal memuat pratinjau berkas dari Google Drive.');
      } finally {
        setIsLoadingPreview(false);
      }
    }
  };

  // Confirm Soft-Delete: Move file into sibling folder "5. Arsip" in Google Drive AND clear its link in Database
  const handleConfirmArchiveRemoveSlot = async () => {
    if (!archiveTargetSlot || !selectedRecord || isArchivingSlot) return;
    const { slot, linkValue } = archiveTargetSlot;
    setIsArchivingSlot(true);
    setStatusMessage(null);

    try {
      let archiveNote = '';
      if (
        accessToken &&
        accessToken !== 'GUEST_BYPASS' &&
        accessToken !== 'null' &&
        !linkValue.startsWith('data:image/')
      ) {
        const res = await archiveSingleParcelDriveFile({
          accessToken,
          fileUrl: linkValue,
          record: selectedRecord,
          uploadsFolderId
        });
        if (res.archived) {
          archiveNote = ` File dipindahkan ke folder ${PARCEL_ARCHIVE_SUBFOLDER} (${res.archivedName || 'diarsipkan'}).`;
        } else if (res.alreadyMissing) {
          archiveNote = ' File sudah tidak ada di Drive; link di database tetap dibersihkan.';
        }
      }

      const updatedRecord: LandRecord = {
        ...selectedRecord,
        [slot.key]: ''
      };
      const prog = computeQcAwalProgress(updatedRecord);
      updatedRecord.PROGRES_BERKAS_PERSEN = prog.percentLabel;
      updatedRecord.STATUS_KELENGKAPAN_BERKAS = prog.statusKelengkapan;

      await onUpdateRecord(updatedRecord);
      setSlotStatuses(prev => {
        const next = { ...prev };
        delete next[slot.docType];
        return next;
      });
      setArchiveTargetSlot(null);
      setStatusMessage({
        type: 'success',
        text: `Berkas "${slot.label}" berhasil dihapus dari slot & link database dikosongkan.${archiveNote}`
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || `Gagal memindahkan "${slot.label}" ke folder ${PARCEL_ARCHIVE_SUBFOLDER}.`
      });
    } finally {
      setIsArchivingSlot(false);
    }
  };

  // Batch Parallel Upload (3 concurrent) + Folder Cache + Auto-Compress + Auto-Archive ("5. Arsip") + Atomic DB Merge
  const handleUploadAllStaged = async () => {
    if (!selectedRecord) {
      setStatusMessage({ type: 'error', text: 'Mohon pilih data lahan terlebih dahulu.' });
      return;
    }

    const jobs = stagedEntries
      .map(([docType, staged]) => ({
        docType,
        staged,
        slot: slotByDocType.get(docType)
      }))
      .filter((j): j is { docType: DocType; staged: StagedSlotFile; slot: DocTypeConfig } => Boolean(j.slot));

    if (jobs.length === 0 || isBatchUploading) return;

    let targetRecord = selectedRecord;
    setIsBatchUploading(true);
    setStatusMessage(null);
    setBatchProgress({ total: jobs.length, completed: 0, failed: 0, archivedTotal: 0 });

    // Optional pre-upload hook (e.g. auto-save newly typed parcel before uploading so user never has to save twice!)
    if (onBeforeUpload) {
      try {
        const ensured = await onBeforeUpload();
        if (!ensured) {
          setIsBatchUploading(false);
          return;
        }
        targetRecord = ensured;
      } catch (preErr: any) {
        setIsBatchUploading(false);
        setStatusMessage({
          type: 'error',
          text: preErr?.message || 'Gagal menyiapkan data bidang sebelum upload. Pastikan Desa, Span, No. Bidang, dan Nama sudah terisi.'
        });
        return;
      }
    }

    // Mark all jobs as queued initially
    setSlotStatuses((prev) => {
      const next = { ...prev };
      jobs.forEach((j) => {
        next[j.docType] = { state: 'queued', message: 'Menunggu giliran...' };
      });
      return next;
    });

    const succeededPatches: Array<{
      docType: DocType;
      key: keyof LandRecord;
      webViewLink: string;
      parcelFolderId: string;
      archivedCount: number;
    }> = [];
    const failedMessages: string[] = [];

    try {
      // 1. Resolve root folder once (cached across the whole session)
      const mainFolderId =
        uploadsFolderId || (await findOrCreateFolder(accessToken, 'SIP_Berkas_Pertanahan_Desa'));

      // 2. Worker pool with concurrency = MAX_PARALLEL_UPLOADS (3 files at a time)
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < jobs.length) {
          const idx = cursor++;
          const job = jobs[idx];
          const { docType, staged, slot } = job;

          setSlotStatuses((prev) => ({
            ...prev,
            [docType]: { state: 'uploading', message: 'Mengunggah ke Drive...' }
          }));

          try {
            // Optional client-side photo compression (never touches PDFs or transparent signatures!)
            let fileToUpload = staged.file;
            if (autoCompressPhotos && !slot.isSignature && fileToUpload.type.startsWith('image/')) {
              fileToUpload = await compressPhotoFileForUpload(fileToUpload);
            }

            // Resolve hierarchical category folder (in-flight deduped + cached -> 0 duplicate folders!)
            const category = getCategoryForDocType(docType);
            const hierarchy = await getOrCreateParcelFolderHierarchy(
              accessToken,
              mainFolderId,
              targetRecord,
              category,
              { claimedFolderIds: collectClaimedDriveFolderIds(allProjectRecords || records, targetRecord) }
            );

            const finalDocTypeLabel =
              docType === 'Peralihan_Hak'
                ? `Peralihan_${(targetRecord.JENIS_PERALIHAN_HAK || 'HAK').replace(/[\s\/\\?%*:|"<>-]/g, '_')}`
                : docType;

            const uploadResult = await uploadFileToDrive(
              accessToken,
              fileToUpload,
              finalDocTypeLabel,
              targetRecord,
              hierarchy.targetFolderId
            );

            // Archive previous file(s) for this slot into sibling folder "5. Arsip" AFTER upload succeeds
            const previousUrl = targetRecord[slot.key] as string | undefined;
            const archiveRes = await archiveReplacedParcelFiles({
              accessToken,
              parcelFolderId: hierarchy.parcelFolderId,
              targetFolderId: hierarchy.targetFolderId,
              newFileId: uploadResult.fileId,
              docTypeTag: finalDocTypeLabel,
              previousFileUrl: previousUrl
            });

            succeededPatches.push({
              docType,
              key: slot.key,
              webViewLink: uploadResult.webViewLink,
              parcelFolderId: hierarchy.parcelFolderId,
              archivedCount: archiveRes.archivedCount
            });

            // Remove succeeded slot from staging & revoke preview URL
            setStagedFiles((prev) => {
              const cur = prev[docType];
              if (cur?.previewUrl) {
                try { URL.revokeObjectURL(cur.previewUrl); } catch {}
              }
              const next = { ...prev };
              delete next[docType];
              return next;
            });

            setSlotStatuses((prev) => ({
              ...prev,
              [docType]: {
                state: 'done',
                archivedCount: archiveRes.archivedCount,
                message:
                  archiveRes.archivedCount > 0
                    ? `Berhasil • ${archiveRes.archivedCount} file lama masuk ${PARCEL_ARCHIVE_SUBFOLDER}`
                    : 'Berhasil diunggah'
              }
            }));

            setBatchProgress((prev) => ({
              ...prev,
              completed: prev.completed + 1,
              archivedTotal: prev.archivedTotal + archiveRes.archivedCount
            }));
          } catch (err: any) {
            console.error(`Gagal upload slot ${docType}:`, err);
            const errText = err?.message || `Gagal mengunggah ${slot.label}`;
            failedMessages.push(`${slot.label}: ${errText}`);
            setSlotStatuses((prev) => ({
              ...prev,
              [docType]: { state: 'error', message: errText }
            }));
            setBatchProgress((prev) => ({
              ...prev,
              failed: prev.failed + 1
            }));
          }
        }
      };

      const workerCount = Math.min(MAX_PARALLEL_UPLOADS, jobs.length);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

      // 3. Atomic single batch save to parent state & Google Sheets/DB (zero overwrite race conditions!)
      if (succeededPatches.length > 0) {
        const updatedRecord: LandRecord = { ...targetRecord };
        let resolvedParcelFolderId = targetRecord.DRIVE_FOLDER_ID;
        for (const patch of succeededPatches) {
          (updatedRecord as any)[patch.key] = patch.webViewLink;
          if (patch.parcelFolderId) {
            resolvedParcelFolderId = patch.parcelFolderId;
          }
        }
        if (resolvedParcelFolderId) {
          updatedRecord.DRIVE_FOLDER_ID = resolvedParcelFolderId;
        }
        await onUpdateRecord(updatedRecord);
      }

      const totalArchived = succeededPatches.reduce((sum, p) => sum + p.archivedCount, 0);
      const archiveNote =
        totalArchived > 0
          ? ` (${totalArchived} file lama otomatis diarsipkan ke folder "${PARCEL_ARCHIVE_SUBFOLDER}")`
          : '';

      if (failedMessages.length === 0) {
        setStatusMessage({
          type: 'success',
          text: `Mantap! ${succeededPatches.length} berkas berhasil diunggah paralel ke Google Drive${archiveNote}.`
        });
      } else if (succeededPatches.length > 0) {
        setStatusMessage({
          type: 'error',
          text: `${succeededPatches.length} berkas berhasil disimpan${archiveNote}, namun ${failedMessages.length} berkas gagal. File yang gagal masih tersimpan di antrean — klik "Upload Semua" untuk mencoba lagi.`
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: `Gagal mengunggah ${failedMessages.length} berkas. Periksa koneksi & izin Google Drive, lalu klik "Upload Semua" untuk mencoba lagi.`
        });
      }
    } catch (err: any) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Gagal memulai proses upload batch. Pastikan izin Google Drive aktif.'
      });
    } finally {
      setIsBatchUploading(false);
    }
  };

  const handleDownloadPDFDirectly = async () => {
    if (!selectedRecord) return;
    if (resolveInventoryTemplateStyle(inventoryPdfConfig, activeProjectName) === 'BANGKINANG_PETAPAHAN') {
      enqueueBackgroundPdfJob({
        mode: 'download',
        record: selectedRecord,
        allRecords: allProjectRecords && allProjectRecords.length > 0 ? allProjectRecords : records,
        activeProjectId,
        activeProjectName,
        inventoryPdfConfig,
        loadedGeoJSONs,
        uploadsFolderId,
        accessToken,
        onUpdateRecord
      });
      setStatusMessage({
        type: 'success',
        text: `⏳ Form Inventarisasi (${selectedRecord.CODE}) dengan Citra COG sedang diproses di latar belakang (lihat pojok kanan bawah). Anda tetap bebas melanjutkan pekerjaan!`
      });
      return;
    }
    setIsDownloadingPDF(true);
    setStatusMessage(null);
    try {
      const assetWarnings: string[] = [];
      const docInstance = await generateInventoryPDF(
        selectedRecord,
        activeProjectName || "KOMPENSASI JALUR TRANSMISI",
        {
          pdfConfig: inventoryPdfConfig,
          projectId: activeProjectId,
          projectGeoJSONs: loadedGeoJSONs,
          allRecords: allProjectRecords && allProjectRecords.length > 0 ? allProjectRecords : records,
          accessToken,
          onAssetWarnings: (warns) => {
            assetWarnings.push(...warns);
          }
        }
      );
      const pdfFileName = buildSanitizedFileName('FORM_INVENT', selectedRecord, 'pdf');
      docInstance.save(pdfFileName);
      if (assetWarnings.length > 0) {
        setStatusMessage({
          type: 'error',
          text: `PDF (${pdfFileName}) berhasil diunduh, NAMUN sebagian gambar belum termuat (${assetWarnings.join(', ')}). Gunakan "Ajukan Cetak ke Admin Kantor" saat sinyal lemah!`
        });
      } else {
        setStatusMessage({
          type: 'success',
          text: `Formulir Inventarisasi (${pdfFileName}) berhasil diunduh!`
        });
      }
    } catch (err: any) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: `Gagal mengunduh PDF: ${err.message}`
      });
    } finally {
      setIsDownloadingPDF(false);
    }
  };

  const handleSavePDFToDrive = async () => {
    if (!selectedRecord) return;
    if (resolveInventoryTemplateStyle(inventoryPdfConfig, activeProjectName) === 'BANGKINANG_PETAPAHAN') {
      enqueueBackgroundPdfJob({
        mode: 'drive',
        record: selectedRecord,
        allRecords: allProjectRecords && allProjectRecords.length > 0 ? allProjectRecords : records,
        activeProjectId,
        activeProjectName,
        inventoryPdfConfig,
        loadedGeoJSONs,
        uploadsFolderId,
        accessToken,
        onUpdateRecord
      });
      setStatusMessage({
        type: 'success',
        text: `⏳ Penyimpanan Form Inventarisasi (${selectedRecord.CODE}) dengan Citra COG ke Google Drive sedang diproses di latar belakang (lihat pojok kanan bawah). Anda tetap bisa pindah bidang atau lanjut input!`
      });
      return;
    }
    setIsSavingPDFToDrive(true);
    setStatusMessage(null);
    try {
      // 1. Generate PDF blob (strict mode: gagalkan bila foto/COG gagal termuat agar PDF Drive tidak bolong)
      const docInstance = await generateInventoryPDF(
        selectedRecord,
        activeProjectName || "KOMPENSASI JALUR TRANSMISI",
        {
          pdfConfig: inventoryPdfConfig,
          projectId: activeProjectId,
          projectGeoJSONs: loadedGeoJSONs,
          allRecords: allProjectRecords && allProjectRecords.length > 0 ? allProjectRecords : records,
          accessToken,
          strictAssetRender: true
        }
      );
      const pdfBlob = docInstance.output('blob');
      const pdfFileName = buildSanitizedFileName('FORM_INVENT', selectedRecord, 'pdf');
      const pdfFile = new File([pdfBlob], pdfFileName, { type: 'application/pdf' });

      // 2. Resolve hierarchical folder in subfolder "4. Form Invent"
      const mainFolderId = uploadsFolderId || await findOrCreateFolder(accessToken, "SIP_Berkas_Pertanahan_Desa");
      const hierarchy = await getOrCreateParcelFolderHierarchy(
        accessToken,
        mainFolderId,
        selectedRecord,
        '4. Form Invent',
        { claimedFolderIds: collectClaimedDriveFolderIds(allProjectRecords || records, selectedRecord) }
      );

      // 3. Upload file to "4. Form Invent" subfolder with sanitized tag FORM_INVENT
      const uploadRes = await uploadFileToDrive(
        accessToken,
        pdfFile,
        "FORM_INVENT",
        selectedRecord,
        hierarchy.targetFolderId
      );

      // 3b. Archive any older Form Invent PDF(s) in "4. Form Invent" into sibling "5. Arsip"
      const archiveRes = await archiveReplacedParcelFiles({
        accessToken,
        parcelFolderId: hierarchy.parcelFolderId,
        targetFolderId: hierarchy.targetFolderId,
        newFileId: uploadRes.fileId,
        docTypeTag: 'FORM_INVENT'
      });

      // 4. Update parent records to ensure DRIVE_FOLDER_ID is saved
      const updatedRecord = { ...selectedRecord };
      updatedRecord.DRIVE_FOLDER_ID = hierarchy.parcelFolderId;
      await onUpdateRecord(updatedRecord);

      const archiveNote =
        archiveRes.archivedCount > 0
          ? ` (${archiveRes.archivedCount} Form Invent versi lama otomatis dipindahkan ke "${PARCEL_ARCHIVE_SUBFOLDER}")`
          : '';

      if (activeProjectId) {
        void markFormInventPrintCompleted(
          activeProjectId,
          [getRecordUniqueKey(selectedRecord)],
          requestedByName || 'Push PDF'
        ).catch(() => {});
      }

      setStatusMessage({
        type: 'success',
        text: `✨ Formulir Inventarisasi (${pdfFileName}) berhasil disimpan langsung ke Google Drive di folder: ${selectedRecord.DESA} ➔ ${selectedRecord.SPAN} ➔ 4. Form Invent!${archiveNote}`
      });
    } catch (err: any) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: err.message || 'Gagal menyimpan Formulir Inventarisasi ke Google Drive. Periksa izin akses Drive.'
      });
    } finally {
      setIsSavingPDFToDrive(false);
    }
  };

  // Render a document or signature slot (supports Click, Drag & Drop, Staging Preview, and Per-Slot Status)
  const renderSlot = (slot: DocTypeConfig) => {
    if (!selectedRecord) return null;
    const linkValue = selectedRecord[slot.key] as string;
    const isUploaded = !!linkValue && String(linkValue).trim() !== '';
    const slotDocType = slot.docType;
    const staged = stagedFiles[slotDocType];
    const slotStatus = slotStatuses[slotDocType];
    const isSlotUploading = slotStatus?.state === 'uploading';
    const isSlotQueued = slotStatus?.state === 'queued';
    const isSlotError = slotStatus?.state === 'error';
    const isSlotDone = slotStatus?.state === 'done';
    const isDragOver = dragOverSlot === slotDocType;

    const isImageAndPdf =
      slot.key === 'LINK_KTP' ||
      String(slot.key).startsWith('LINK_DOKUMENTASI_BIDANG') ||
      slot.key === 'LINK_WAJAH_PEMILIK' ||
      slot.isSignature;

    const acceptTypes = slot.isSignature
      ? 'image/*,.heic,.heif'
      : isImageAndPdf
      ? 'application/pdf,image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif,.heic,.heif'
      : 'application/pdf';
    const isConvertingHeic = Boolean(convertingHeicSlots[slotDocType]);

    const pickLabel = slot.isSignature
      ? 'Pilih Foto / TTD'
      : isImageAndPdf
      ? 'Pilih File'
      : 'Pilih PDF';

    const cardBorderClass = isDragOver
      ? 'border-2 border-dashed border-amber-500 bg-amber-50/90 dark:bg-amber-500/15 ring-2 ring-amber-400/40'
      : isSlotError
      ? 'border-rose-400 dark:border-rose-500/50 bg-rose-50/50 dark:bg-rose-950/20'
      : staged
      ? 'border-sky-400 dark:border-sky-500/50 bg-sky-50/50 dark:bg-sky-950/20'
      : isSlotDone
      ? 'border-emerald-400/80 dark:border-emerald-500/40 bg-emerald-50/30 dark:bg-emerald-950/15'
      : 'border-slate-200 dark:border-white/5 bg-white dark:bg-slate-900/45';

    return (
      <div
        key={slot.key}
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isBatchUploading) setDragOverSlot(slotDocType);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isBatchUploading && dragOverSlot !== slotDocType) setDragOverSlot(slotDocType);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDragOverSlot((cur) => (cur === slotDocType ? null : cur));
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOverSlot(null);
          if (isBatchUploading) return;
          const droppedFile = e.dataTransfer?.files?.[0];
          if (droppedFile) {
            void stageFileForSlot(slotDocType, droppedFile);
          }
        }}
        className={`p-4 rounded-xl border shadow-xs flex flex-col gap-3 transition-all ${cardBorderClass}`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 max-w-md min-w-0">
            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-200 tracking-tight flex flex-wrap items-center gap-1.5">
              <span>{slot.label}</span>
              {isConvertingHeic && (
                <span className="text-[10px] font-bold text-indigo-800 bg-indigo-100 dark:text-indigo-300 dark:bg-indigo-500/15 px-2 py-0.5 rounded-full border border-indigo-300 dark:border-indigo-500/35 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Konversi HEIC → JPG...
                </span>
              )}
              {isUploaded && !staged && !isConvertingHeic && (
                <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-500/20 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  Tersedia
                </span>
              )}
              {staged && !isSlotUploading && !isSlotQueued && !isSlotError && (
                <span className="text-[10px] font-extrabold text-sky-800 bg-sky-100 dark:text-sky-300 dark:bg-sky-500/15 px-2 py-0.5 rounded-full border border-sky-300 dark:border-sky-500/35 flex items-center gap-1">
                  <Upload className="w-3 h-3" />
                  {isUploaded ? 'Siap Ganti' : 'Siap Upload'}
                </span>
              )}
              {isSlotQueued && (
                <span className="text-[10px] font-bold text-amber-800 bg-amber-100 dark:text-amber-300 dark:bg-amber-500/15 px-2 py-0.5 rounded-full border border-amber-300 dark:border-amber-500/30">
                  Menunggu...
                </span>
              )}
              {isSlotUploading && (
                <span className="text-[10px] font-bold text-amber-800 bg-amber-100 dark:text-amber-300 dark:bg-amber-500/15 px-2 py-0.5 rounded-full border border-amber-300 dark:border-amber-500/30 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Mengunggah...
                </span>
              )}
              {isSlotDone && !staged && (
                <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-500/15 px-2 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-500/30">
                  {slotStatus.archivedCount && slotStatus.archivedCount > 0
                    ? `Terkirim · ${slotStatus.archivedCount} diarsipkan`
                    : 'Baru Terkirim ✓'}
                </span>
              )}
              {isSlotError && (
                <span className="text-[10px] font-bold text-rose-800 bg-rose-100 dark:text-rose-300 dark:bg-rose-500/15 px-2 py-0.5 rounded-full border border-rose-300 dark:border-rose-500/30 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  Gagal (Tersimpan di Antrean)
                </span>
              )}
            </h4>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              {isDragOver
                ? `Lepaskan file di sini untuk mengisi slot "${slot.label}"...`
                : slot.description}
            </p>
          </div>

          <div className="shrink-0 self-end sm:self-auto flex flex-wrap items-center gap-1.5">
            {isUploaded && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void handleOpenSlotPreview({
                      label: slot.label,
                      driveUrl: linkValue
                    })
                  }
                  className="px-2.5 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-800 border-sky-300 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 dark:border-sky-500/35 text-xs font-bold rounded-lg border flex items-center gap-1 transition-colors shadow-xs cursor-pointer"
                  title="Intip isi berkas langsung dari Google Drive untuk cross-check"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Intip</span>
                </button>
                <a
                  href={linkValue}
                  target="_blank"
                  referrerPolicy="no-referrer"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 dark:border-white/10 text-xs font-semibold rounded-lg border flex items-center gap-1 transition-colors shadow-xs"
                  title="Buka berkas di tab baru Google Drive"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                  <span className="hidden md:inline">Buka</span>
                </a>
                <button
                  type="button"
                  disabled={isBatchUploading || isArchivingSlot}
                  onClick={() => setArchiveTargetSlot({ slot, linkValue })}
                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-300 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 dark:text-rose-300 dark:border-rose-500/35 text-xs font-bold rounded-lg border flex items-center gap-1 transition-colors shadow-xs cursor-pointer disabled:opacity-40"
                  title={`Salah upload? Pindahkan berkas ini ke folder ${PARCEL_ARCHIVE_SUBFOLDER} (tidak dihapus permanen) dan kosongkan link di database`}
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Arsipkan</span>
                </button>
              </>
            )}

            <label
              className={`px-3.5 py-1.5 text-xs font-bold rounded-xl flex items-center gap-1.5 border shadow-xs transition-all ${
                isBatchUploading
                  ? 'bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-950 dark:text-slate-500 dark:border-white/5 cursor-not-allowed'
                  : isUploaded || staged
                  ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-300 dark:border-amber-500/30 cursor-pointer'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950 border-amber-500 glow-amber cursor-pointer'
              }`}
              title="Klik untuk pilih file, atau tarik (drag & drop) file dari Windows Explorer ke kartu ini"
            >
              {isSlotUploading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Mengunggah...
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  {staged ? 'Ganti Pilihan' : isUploaded ? 'Ganti File' : pickLabel}
                </>
              )}
              <input
                type="file"
                accept={acceptTypes}
                onChange={(e) => handleSlotInputChange(e, slotDocType)}
                className="hidden"
                disabled={isBatchUploading}
              />
            </label>
          </div>
        </div>

        {/* Staged file preview box (Opsi B: review filename & thumbnail before pressing "Upload Semua") */}
        {staged && (
          <div className="p-2.5 rounded-lg bg-sky-500/10 border border-sky-500/35 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {staged.previewUrl ? (
                <div className="w-11 h-11 rounded-md overflow-hidden border border-sky-400/40 bg-slate-950/10 shrink-0 flex items-center justify-center">
                  <img
                    src={staged.previewUrl}
                    alt={staged.file.name}
                    className="w-full h-full object-cover"
                  />
                </div>
              ) : (
                <div className="w-11 h-11 rounded-md border border-sky-400/40 bg-sky-500/15 text-sky-700 dark:text-sky-300 shrink-0 flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold text-slate-900 dark:text-white truncate" title={staged.file.name}>
                  {staged.file.name}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-600 dark:text-slate-300 mt-0.5">
                  <span className="font-mono font-bold">{formatFileSize(staged.file.size)}</span>
                  {staged.convertedFromHeic && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300 font-bold">
                      HEIC → JPG ✓
                    </span>
                  )}
                  {autoCompressPhotos && !slot.isSignature && staged.file.type.startsWith('image/') && staged.file.size >= 450 * 1024 && (
                    <span className="text-emerald-700 dark:text-emerald-300 font-semibold">• Akan dikompres otomatis</span>
                  )}
                  {isUploaded && (
                    <span className="inline-flex items-center gap-0.5 text-amber-800 dark:text-amber-300 font-bold">
                      <Archive className="w-3 h-3" />
                      File lama otomatis ke {PARCEL_ARCHIVE_SUBFOLDER}
                    </span>
                  )}
                </div>
                {isSlotError && slotStatus?.message && (
                  <p className="text-[10px] text-rose-700 dark:text-rose-300 font-semibold mt-0.5">
                    Error: {slotStatus.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void handleOpenSlotPreview({
                    label: `${slot.label} (Antrean Lokal)`,
                    fileName: staged.file.name,
                    localFile: staged.file
                  })
                }
                className="px-2 py-1 rounded-lg bg-white/90 hover:bg-sky-100 dark:bg-slate-800 dark:hover:bg-sky-500/20 text-sky-800 dark:text-sky-300 border border-sky-300 dark:border-sky-500/35 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                title="Intip file sebelum diunggah"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Intip</span>
              </button>
              {!isBatchUploading && (
                <button
                  type="button"
                  onClick={() => unstageSlot(slotDocType)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                  title="Hapus file ini dari antrean sebelum diunggah"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Mini preview for already uploaded images & signatures */}
        {isUploaded && !staged && (linkValue.startsWith('data:image/') || isImageAndPdf) && (
          <div className="pt-2 border-t border-slate-200 dark:border-white/5 flex items-center gap-3">
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Pratinjau Drive:</span>
            <div className="h-10 px-2 py-1 bg-slate-100 dark:bg-white/10 rounded-md border border-slate-200 dark:border-white/10 flex items-center">
              <img
                src={linkValue}
                alt={slot.label}
                className="max-h-full max-w-xs object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
            </div>
          </div>
        )}
      </div>
    );
  };

  const visibleCategoryTabs = useMemo(
    () =>
      embedded
        ? PARCEL_SUBFOLDERS.filter((c) => c !== '4. Form Invent')
        : PARCEL_SUBFOLDERS,
    [embedded]
  );

  return (
    <div className={embedded ? 'w-full' : 'grid grid-cols-1 lg:grid-cols-12 gap-6'} id="sip_doc_upload">
      {/* Left panel: List of land records to select (hidden when preselected or embedded inside FormInput) */}
      {!preselectedRecordId && !embedded && (
        <div className="lg:col-span-4 glass-card p-5 rounded-2xl shadow-xl flex flex-col h-[640px]">
          <div>
            <h2 className="text-md font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-1.5">
              <FolderOpen className="w-5 h-5 text-amber-500 dark:text-amber-400" />
              Daftar Berkas Lahan
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Pilih salah satu bidang tanah untuk melengkapi berkas lampiran terstruktur.</p>
          </div>

          {/* Search Method Toggle Tabs */}
          <div className="flex gap-1.5 border-b border-slate-200 dark:border-white/5 pb-2 mt-4">
            <button
              type="button"
              onClick={() => setSearchMethod('dropdown')}
              className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all flex items-center justify-center gap-1 cursor-pointer ${
                searchMethod === 'dropdown'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-950 border border-slate-200 dark:bg-white/5 dark:text-slate-400 dark:border-transparent dark:hover:bg-white/10 dark:hover:text-white'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" />
              Dropdown
            </button>
            <button
              type="button"
              onClick={() => setSearchMethod('manual')}
              className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all flex items-center justify-center gap-1 cursor-pointer ${
                searchMethod === 'manual'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-950 border border-slate-200 dark:bg-white/5 dark:text-slate-400 dark:border-transparent dark:hover:bg-white/10 dark:hover:text-white'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              Manual
            </button>
          </div>

          {/* Search Input / Cascading Dropdowns */}
          <div className="space-y-2 mt-3 mb-4">
            {searchMethod === 'dropdown' ? (
              <div className="space-y-2.5">
                <div>
                  <select
                    value={selectedDesa}
                    onChange={(e) => setSelectedDesa(e.target.value)}
                    className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-white/10 rounded-xl text-[11px] text-slate-900 dark:text-slate-200 font-semibold focus:outline-none focus:border-amber-500 cursor-pointer shadow-xs"
                  >
                    <option value="">-- 1. Pilih Desa --</option>
                    {uniqueDesas.map(desa => (
                      <option key={desa} value={desa}>{desa}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <select
                    value={selectedSpan}
                    onChange={(e) => setSelectedSpan(e.target.value)}
                    disabled={!selectedDesa}
                    className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-white/10 rounded-xl text-[11px] text-slate-900 dark:text-slate-200 font-semibold focus:outline-none focus:border-amber-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
                  >
                    <option value="">{selectedDesa ? '-- 2. Pilih Span --' : '-- 2. Pilih Desa Dulu --'}</option>
                    {uniqueSpansForDesa.map(span => (
                      <option key={span} value={span}>{span}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <select
                    value={selectedNobid}
                    onChange={(e) => setSelectedNobid(e.target.value)}
                    disabled={!selectedSpan}
                    className="w-full px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-white/10 rounded-xl text-[11px] text-slate-900 dark:text-slate-200 font-semibold focus:outline-none focus:border-amber-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
                  >
                    <option value="">{selectedSpan ? '-- 3. Pilih No. Bidang --' : '-- 3. Pilih Span Dulu --'}</option>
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
                    className="w-full py-1 bg-slate-100 hover:bg-rose-100 hover:text-rose-700 dark:bg-white/5 dark:hover:bg-rose-500/10 dark:hover:text-rose-300 text-[10px] font-bold text-slate-600 dark:text-slate-400 rounded-lg border border-slate-200 dark:border-white/5 transition-all cursor-pointer"
                  >
                    Bersihkan Filter Dropdown
                  </button>
                )}
              </div>
            ) : (
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                  <Search className="w-4 h-4" />
                </span>
                <input 
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari CODE atau Nama Pemilik..."
                  className="w-full pl-9 pr-3 py-2.5 bg-white dark:bg-slate-900/50 border border-slate-300 dark:border-white/10 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-amber-500 text-slate-900 dark:text-white placeholder-slate-400 animate-fadeIn shadow-xs"
                />
              </div>
            )}
          </div>

          {/* List scroll */}
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
            {filteredRecords.length === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-500 dark:text-slate-400 text-xs italic">
                Tidak ada data pertanahan ditemukan
              </div>
            ) : (
              filteredRecords.map((r, idx) => {
                const isSelected = r.ID_UNIK === selectedRecordId;
                const docCount = [
                  r.LINK_KTP, r.LINK_KK, r.LINK_ALAS_HAK, r.LINK_PERALIHAN_HAK,
                  r.LINK_JUAL_BELI, r.LINK_KETERANGAN_WARIS, r.LINK_KUASA_WARIS,
                  r.LINK_SURAT_KUASA, r.LINK_KET_BEDA_NAMA, r.LINK_WAKAF,
                  r.LINK_KLAIM_TANAMAN, r.LINK_KLAIM_BANGUNAN, r.LINK_DOKUMEN_LAIN,
                  r.LINK_DOKUMENTASI_BIDANG, r.LINK_DOKUMENTASI_BIDANG_2, r.LINK_DOKUMENTASI_BIDANG_3, r.LINK_DOKUMENTASI_BIDANG_4, r.LINK_WAJAH_PEMILIK,
                  r.TTD_PEMILIK, r.TTD_SAKSI_1, r.TTD_SAKSI_2, r.TTD_TIM_1, r.TTD_TIM_2, r.TTD_KADES, r.CAP_DESA
                ].filter(Boolean).length;
                
                return (
                  <button
                    key={`${r.ID_UNIK || r.CODE || 'row'}-${idx}`}
                    onClick={() => {
                      if (r.ID_UNIK === selectedRecordId) return;
                      if (isBatchUploading) {
                        setStatusMessage({ type: 'error', text: 'Tunggu proses upload selesai sebelum berpindah ke bidang lain.' });
                        return;
                      }
                      if (stagedCount > 0) {
                        const ok = window.confirm(
                          `Masih ada ${stagedCount} berkas di antrean yang belum diunggah untuk bidang ini. Pindah bidang dan batalkan antrean?`
                        );
                        if (!ok) return;
                      }
                      clearAllStagedFiles();
                      setSelectedRecordId(r.ID_UNIK);
                      setStatusMessage(null);
                    }}
                    className={`w-full text-left p-3 rounded-xl border text-xs transition-all flex justify-between items-center cursor-pointer ${
                      isSelected 
                        ? 'bg-amber-100 border-amber-400 dark:bg-amber-500/15 dark:border-amber-500/30 ring-1 ring-amber-400/40 text-slate-950 dark:text-white shadow-xs' 
                        : 'bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-800 dark:bg-white/5 dark:border-white/5 dark:hover:bg-white/10 dark:text-slate-300'
                    }`}
                  >
                    <div className="space-y-1 truncate pr-2">
                      <p className={`font-bold font-mono truncate ${isSelected ? 'text-amber-800 dark:text-amber-200' : 'text-slate-800 dark:text-slate-300'}`}>{r.CODE}</p>
                      <p className={`truncate font-semibold ${isSelected ? 'text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400'}`}>{r.NAMA}</p>
                    </div>
                    <span className={`px-2 py-1 rounded-md text-[10px] font-bold shrink-0 ${
                      docCount > 0 
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/20' 
                        : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-white/5'
                    }`}>
                      {docCount} Berkas
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Right panel: Active upload view with Category Folders */}
      <div className={`${
        embedded
          ? 'w-full bg-slate-50/70 dark:bg-slate-900/40 border border-slate-200 dark:border-white/10 p-5 rounded-2xl space-y-5'
          : `${preselectedRecordId ? 'lg:col-span-12' : 'lg:col-span-8'} glass-card p-6 rounded-2xl shadow-xl flex flex-col justify-between min-h-[640px]`
      }`}>
        {selectedRecord ? (
          <div className="space-y-5 flex-1 flex flex-col justify-between">
            <div className="space-y-4">
              {/* Header Info */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-extrabold text-amber-800 bg-amber-100 border-amber-300 dark:text-amber-300 dark:bg-amber-500/15 dark:border-amber-500/25 px-2.5 py-1 rounded-md font-mono border">
                      {selectedRecord.CODE}
                    </span>
                    <span className="text-[10px] font-semibold text-slate-700 bg-slate-100 border border-slate-200 dark:text-slate-400 dark:bg-white/5 dark:border-transparent px-2 py-0.5 rounded">
                      Desa {selectedRecord.DESA} · Span {selectedRecord.SPAN} · No. {selectedRecord.NOBID}
                    </span>
                  </div>
                  <h3 className="text-lg font-extrabold text-slate-900 dark:text-white font-sans mt-2">{selectedRecord.NAMA}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    NIK {selectedRecord.NIK || '-'} · Alas Hak: {selectedRecord.JENIS_ALAS_HAK} ({selectedRecord.NOMER_HAK || 'Tanpa Nomor'})
                  </p>
                </div>

                {selectedRecord.DRIVE_FOLDER_ID && (
                  <a
                    href={selectedRecord.DRIVE_FOLDER_ID.trim().startsWith('http') ? selectedRecord.DRIVE_FOLDER_ID.trim() : `https://drive.google.com/drive/folders/${selectedRecord.DRIVE_FOLDER_ID.trim()}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer border border-amber-400/30 shrink-0 self-start sm:self-center"
                    title="Buka Folder Google Drive Bidang ini (berisi 4 subfolder)"
                  >
                    <FolderOpen className="w-4 h-4 text-emerald-950" />
                    Buka Folder Drive Bidang
                    <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                  </a>
                )}
              </div>

              {/* Status Banner */}
              {statusMessage && (
                <div className={`p-4 rounded-xl text-xs font-semibold flex items-center gap-2.5 border ${
                  statusMessage.type === 'success' 
                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/20' 
                    : 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/20'
                }`}>
                  <ShieldAlert className="w-5 h-5 shrink-0" />
                  <p>{statusMessage.text}</p>
                </div>
              )}

              {/* Hierarchical Folder Structure Indicator */}
              <div className="p-3.5 bg-slate-100 dark:bg-gradient-to-r dark:from-slate-950 dark:to-slate-900 rounded-xl border border-slate-300 dark:border-white/10 text-xs text-slate-700 dark:text-slate-300 space-y-1.5">
                <div className="flex items-center gap-2 text-amber-800 dark:text-amber-400 font-bold text-[11px] uppercase tracking-wider">
                  <FolderCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Struktur Folder Google Drive Otomatis Per Bidang:</span>
                </div>
                <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 pl-6 space-y-0.5">
                  <p className="text-slate-800 dark:text-slate-300">📁 <strong className="text-slate-950 dark:text-white">{activeProjectName || 'PROJECT'}</strong> ➔ 📁 <strong className="text-amber-800 dark:text-amber-300">DESA {selectedRecord.DESA || 'DESA'}</strong> ➔ 📁 <strong className="text-sky-700 dark:text-sky-300">SPAN {selectedRecord.SPAN || 'SPAN'}</strong> ➔ 📁 <strong className="text-emerald-700 dark:text-emerald-300">{selectedRecord.CODE}_{selectedRecord.NAMA || 'PEMILIK'}</strong></p>
                  <p className="text-slate-500 dark:text-slate-400 text-[10px]">└── 📁 1. Dokumentasi Lapangan dan Foto Warga | 📁 2. Berkas | 📁 3. Dokumen | 📁 4. Form Invent | 📁 {PARCEL_ARCHIVE_SUBFOLDER} <span className="italic">(otomatis jika ada file diganti)</span></p>
                </div>
              </div>

              {/* Staging & Parallel Upload Action Bar (Opsi B: Pilih/Drag-Drop dulu -> 1 klik Upload Semua) */}
              <div className={`p-3.5 rounded-xl border transition-all space-y-2.5 ${
                stagedCount > 0 || isBatchUploading
                  ? 'bg-sky-500/10 border-sky-500/45 shadow-sm'
                  : 'bg-slate-100/80 dark:bg-slate-900/50 border-slate-200 dark:border-white/10'
              }`}>
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                      <Zap className="w-4 h-4 text-amber-500" />
                      {isBatchUploading
                        ? `Mengunggah Paralel (${batchProgress.completed}/${batchProgress.total} selesai)...`
                        : stagedCount > 0
                        ? `${stagedCount} Berkas Siap Diunggah`
                        : 'Mode Kumpul & Upload Paralel (Drag & Drop Aktif)'}
                    </span>
                    {replacingExistingCount > 0 && !isBatchUploading && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                        <Archive className="w-3 h-3" />
                        {replacingExistingCount} file lama → {PARCEL_ARCHIVE_SUBFOLDER}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Auto-Compress Toggle */}
                    <button
                      type="button"
                      onClick={toggleAutoCompress}
                      disabled={isBatchUploading}
                      className={`px-2.5 py-1.5 rounded-lg border text-[10px] font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 ${
                        autoCompressPhotos
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-800 dark:text-emerald-300'
                          : 'bg-slate-200/70 dark:bg-slate-800 border-slate-300 dark:border-white/10 text-slate-600 dark:text-slate-400'
                      }`}
                      title="Otomatis memperkecil foto >450KB menjadi ~300KB agar upload jauh lebih cepat. File PDF & TTD transparan tetap asli."
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>Kompres Foto: {autoCompressPhotos ? 'ON' : 'OFF'}</span>
                    </button>

                    {stagedCount > 0 && !isBatchUploading && (
                      <button
                        type="button"
                        onClick={clearAllStagedFiles}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-200/80 hover:bg-rose-100 text-slate-700 hover:text-rose-700 dark:bg-white/5 dark:hover:bg-rose-500/15 dark:text-slate-300 dark:hover:text-rose-300 border border-slate-300 dark:border-white/10 text-[10px] font-bold cursor-pointer transition-colors"
                      >
                        Bersihkan
                      </button>
                    )}

                    {stagedCount > 0 && (
                      <button
                        type="button"
                        onClick={handleUploadAllStaged}
                        disabled={isBatchUploading}
                        className={`px-4 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 border shadow-md transition-all cursor-pointer ${
                          isBatchUploading
                            ? 'bg-slate-300 dark:bg-slate-800 text-slate-500 border-slate-300 dark:border-white/10 cursor-not-allowed'
                            : 'bg-emerald-600 hover:bg-emerald-500 text-white-keep border-emerald-500 glow-emerald active:scale-98'
                        }`}
                      >
                        {isBatchUploading ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Mengunggah...
                          </>
                        ) : (Object.values(slotStatuses) as Array<SlotUploadStatus | undefined>).some((s) => s?.state === 'error') ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5" />
                            Coba Lagi / Upload ({stagedCount})
                          </>
                        ) : (
                          <>
                            <Cloud className="w-4 h-4" />
                            Upload Semua ({stagedCount} Berkas)
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Staged pills overview across all tabs */}
                {stagedCount > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {stagedEntries.map(([docType, item]) => {
                      const slot = slotByDocType.get(docType);
                      const st = slotStatuses[docType];
                      const cat = getCategoryForDocType(docType);
                      return (
                        <button
                          key={docType}
                          type="button"
                          onClick={() => setActiveCategoryTab(cat)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer transition-colors ${
                            st?.state === 'error'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-700 dark:text-rose-300'
                              : st?.state === 'uploading'
                              ? 'bg-amber-500/20 border-amber-500/45 text-amber-800 dark:text-amber-300'
                              : 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-500/25'
                          }`}
                          title={`${slot?.label || docType}: ${item.file.name} (${formatFileSize(item.file.size)})`}
                        >
                          {st?.state === 'uploading' && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                          <span>{slot?.label || docType.replace(/_/g, ' ')}</span>
                          <span className="opacity-70 font-mono">({formatFileSize(item.file.size)})</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Live Batch Progress Bar */}
                {isBatchUploading && batchProgress.total > 0 && (
                  <div className="space-y-1 pt-0.5">
                    <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-300"
                        style={{
                          width: `${Math.min(100, Math.round(((batchProgress.completed + batchProgress.failed) / batchProgress.total) * 100))}%`
                        }}
                      />
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-300 font-semibold">
                      Memproses hingga {MAX_PARALLEL_UPLOADS} file sekaligus · Selesai: {batchProgress.completed}/{batchProgress.total}
                      {batchProgress.failed > 0 ? ` · Gagal: ${batchProgress.failed}` : ''}
                      {batchProgress.archivedTotal > 0 ? ` · Diarsipkan: ${batchProgress.archivedTotal}` : ''}
                    </p>
                  </div>
                )}

                {stagedCount === 0 && !isBatchUploading && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Tips: Tarik (drag &amp; drop) file dari Windows Explorer langsung ke kartu slot di bawah (atau klik tombol <strong>Pilih File</strong>) untuk beberapa slot sekaligus — cek pratinjau dulu, lalu tekan <strong>Upload Semua</strong>. File lama yang diganti otomatis diarsipkan ke folder <strong>{PARCEL_ARCHIVE_SUBFOLDER}</strong>.
                  </p>
                )}
              </div>

              {/* Category Navigation Tabs (3 Upload Folders in embedded mode, 4 in standalone mode) */}
              <div className={`grid gap-2 border-b border-slate-200 dark:border-white/10 pb-3 ${
                embedded ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'
              }`}>
                {visibleCategoryTabs.map((category) => {
                  const isActive = activeCategoryTab === category;
                  const catStaged = stagedCountByCategory[category] || 0;
                  const shortLabel = category === '1. Dokumentasi Lapangan dan Foto Warga' ? '1. Foto Lapangan'
                    : category === '2. Berkas' ? '2. Berkas'
                    : category === '3. Dokumen' ? '3. Dokumen (TTD & Cap)'
                    : '4. Form Invent (PDF)';

                  return (
                    <button
                      key={category}
                      type="button"
                      onClick={() => setActiveCategoryTab(category)}
                      className={`p-2.5 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                        isActive
                          ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-md shadow-amber-500/20'
                          : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200 hover:text-slate-950 dark:bg-slate-950/40 dark:text-slate-400 dark:border-white/5 dark:hover:bg-white/5 dark:hover:text-white'
                      }`}
                    >
                      <span className="text-[11px]">{shortLabel}</span>
                      {catStaged > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[9px] font-black leading-none ${
                            isActive
                              ? 'bg-slate-950 text-amber-300'
                              : 'bg-sky-600 text-white-keep'
                          }`}
                        >
                          {catStaged}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Category 1: Dokumentasi Lapangan dan Foto Warga */}
              {activeCategoryTab === '1. Dokumentasi Lapangan dan Foto Warga' && (
                <div className="space-y-4 animate-fadeIn max-h-[460px] overflow-y-auto pr-2 scrollbar-thin">
                  <div className="border-b border-slate-200 dark:border-white/5 pb-1">
                    <span className="text-xs font-extrabold text-amber-800 dark:text-amber-300 uppercase tracking-wider">Subfolder: 1. Dokumentasi Lapangan dan Foto Warga</span>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">Menyimpan foto dokumentasi kondisi fisik bidang lahan (stempel GPS / raw) dan foto wajah pemilik / patok.</p>
                  </div>

                  {/* Quick Multi-Photo Picker / Dropzone (works great on Laptop Explorer AND Mobile Gallery) */}
                  <div
                    onDragEnter={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!isBatchUploading) setDragOverPhotoBulk(true);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!isBatchUploading && !dragOverPhotoBulk) setDragOverPhotoBulk(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverPhotoBulk(false);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverPhotoBulk(false);
                      if (!isBatchUploading && e.dataTransfer?.files?.length) {
                        handleBulkStagePhotos(e.dataTransfer.files);
                      }
                    }}
                    className={`p-3.5 rounded-xl border-2 border-dashed transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      dragOverPhotoBulk
                        ? 'border-amber-500 bg-amber-500/15'
                        : 'border-sky-500/35 bg-sky-500/5 hover:border-sky-500/60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-700 dark:text-sky-300 shrink-0">
                        <Images className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                          Pilih / Drag Banyak Foto Sekaligus (1–{photoSlots.length} Foto)
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400">
                          Otomatis mengisi slot Foto 1 → 2 → 3 → Wajah Pemilik yang masih kosong. Mendukung <strong>JPG, PNG, WebP, &amp; HEIC iPhone</strong> (HEIC otomatis dikonversi ke JPG).
                        </p>
                      </div>
                    </div>
                    <label
                      className={`px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 shrink-0 border transition-all ${
                        isBatchUploading
                          ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 border-slate-300 dark:border-white/10 cursor-not-allowed'
                          : 'bg-sky-600 hover:bg-sky-500 text-white-keep border-sky-500 shadow-sm cursor-pointer'
                      }`}
                    >
                      <Images className="w-3.5 h-3.5" />
                      <span>Pilih Banyak Foto</span>
                      <input
                        type="file"
                        multiple
                        accept="image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf"
                        onChange={(e) => {
                          if (e.target.files?.length) {
                            void handleBulkStagePhotos(e.target.files);
                          }
                          e.target.value = '';
                        }}
                        className="hidden"
                        disabled={isBatchUploading}
                      />
                    </label>
                  </div>

                  {photoSlots.map(renderSlot)}
                </div>
              )}

              {/* Category 2: Berkas */}
              {activeCategoryTab === '2. Berkas' && (
                <div className="space-y-3 animate-fadeIn max-h-[460px] overflow-y-auto pr-2 scrollbar-thin">
                  <div className="border-b border-slate-200 dark:border-white/5 pb-1 mb-2">
                    <span className="text-xs font-extrabold text-amber-800 dark:text-amber-300 uppercase tracking-wider">
                      {embedded
                        ? 'Subfolder: 2. Berkas (KK, Alas Hak, Surat Kuasa, Waris, dsb.)'
                        : 'Subfolder: 2. Berkas (KTP, KK, Alas Hak, Surat Kuasa, Waris, dsb.)'}
                    </span>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {embedded
                        ? 'Menyimpan KK, sertipikat/alas hak, serta dokumen peralihan hak (untuk unggah KTP & OCR, gunakan panel Upload KTP di bagian paling atas Tab 1).'
                        : 'Menyimpan seluruh dokumen identitas kependudukan, sertipikat/alas hak, serta dokumen peralihan hak.'}
                    </p>
                  </div>
                  {(embedded ? berkasSlots.filter(s => s.docType !== 'KTP') : berkasSlots).map(renderSlot)}
                </div>
              )}

              {/* Category 3: Dokumen (Khusus TTD & Cap Desa) */}
              {activeCategoryTab === '3. Dokumen' && (
                <div className="space-y-4 animate-fadeIn max-h-[460px] overflow-y-auto pr-2 scrollbar-thin">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-200 dark:border-white/5 pb-2 gap-2">
                    <div>
                      <span className="text-xs font-extrabold text-amber-800 dark:text-amber-300 uppercase tracking-wider">Subfolder: 3. Dokumen (7 Tanda Tangan & Cap Desa Resmi)</span>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">Tanda tangan ditangkap digital, dicrop ketat (*tightly cropped*), dan diekspor berformat PNG transparan.</p>
                    </div>
                    <span className="text-[9px] font-bold text-amber-800 bg-amber-100 border border-amber-300 dark:text-amber-400 dark:bg-amber-500/10 dark:border-amber-500/20 px-2 py-0.5 rounded self-start sm:self-auto">
                      Matriks 3 × 2 Presisi Android
                    </span>
                  </div>
                  {dokumenSlots.map(renderSlot)}
                </div>
              )}

              {/* Category 4: Form Invent — hidden in embedded mode (Form Invent done via Daftar Nominatif) */}
              {!embedded && activeCategoryTab === '4. Form Invent' && (
                <div className="space-y-5 animate-fadeIn">
                  <div className="p-5 rounded-2xl border border-amber-300 dark:border-amber-500/30 bg-gradient-to-br from-amber-50 via-white to-amber-50/40 dark:from-amber-500/10 dark:via-slate-900/60 dark:to-slate-900/80 space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="p-3 rounded-xl bg-amber-500/20 text-amber-400 mt-0.5">
                        <FileText className="w-6 h-6 text-amber-300" />
                      </div>
                      <div className="space-y-1">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight flex flex-wrap items-center gap-2">
                          Formulir Inventarisasi Resmi (Hasil Generate PDF)
                          <span className="text-[9px] font-extrabold text-amber-800 bg-amber-100 border border-amber-300 dark:text-amber-400 dark:bg-amber-500/10 px-2 py-0.5 rounded dark:border-amber-500/20">
                            Subfolder: 4. Form Invent
                          </span>
                          <span className="text-[9px] font-extrabold text-sky-800 bg-sky-100 border border-sky-300 dark:text-sky-300 dark:bg-sky-500/10 px-2 py-0.5 rounded dark:border-sky-500/25">
                            Kop: {inventoryPdfConfig?.headerCompanyName || getVendorPresetDefaults(inventoryPdfConfig?.vendorPreset).headerCompanyName} • Proyeksi: {getCoordinateProjectionOption(inventoryPdfConfig?.coordinateProjection).shortName}
                          </span>
                          {(() => {
                            const autoTitle = resolveProjectTitleByDesa(activeProjectName, selectedRecord?.DESA, activeProjectId);
                            if (!autoTitle.isAutoSplit) return null;
                            return (
                              <span className="text-[9px] font-extrabold text-emerald-800 bg-emerald-100 border border-emerald-300 dark:text-emerald-300 dark:bg-emerald-500/15 px-2 py-0.5 rounded dark:border-emerald-500/30">
                                Auto-Judul ({autoTitle.matchedDesaRule}): {autoTitle.title}
                              </span>
                            );
                          })()}
                        </h4>
                        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                          Menghasilkan dokumen resmi 4 halaman A4 lengkap dengan identitas pihak berhak, data lahan, rincian bangunan, 30 tanaman produktif, denah sketsa bidang tanah, foto situasi, dan <strong>7 tanda tangan & cap desa resmi</strong> yang telah diinput.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <button
                        type="button"
                        onClick={handleDownloadPDFDirectly}
                        disabled={isDownloadingPDF || isSavingPDFToDrive}
                        className={`px-4 py-2.5 text-xs font-bold rounded-xl border flex items-center gap-2 transition-all cursor-pointer shadow-md active:scale-95 ${
                          isDownloadingPDF
                            ? 'bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-950 dark:text-slate-500 dark:border-white/5 cursor-not-allowed'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 dark:border-white/20'
                        }`}
                      >
                        {isDownloadingPDF ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-amber-600 dark:text-amber-400" />
                            Memproses PDF...
                          </>
                        ) : (
                          <>
                            <FileDown className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                            Unduh File PDF Ke Komputer / HP
                          </>
                        )}
                      </button>
                      
                      <button
                        type="button"
                        onClick={handleSavePDFToDrive}
                        disabled={isSavingPDFToDrive}
                        className={`px-5 py-2.5 text-xs font-bold rounded-xl flex items-center gap-2 border transition-all cursor-pointer shadow-md active:scale-95 ${
                          isSavingPDFToDrive
                            ? 'bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-950 dark:text-slate-500 dark:border-white/5 cursor-not-allowed'
                            : 'bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold border-amber-500/40 glow-amber'
                        }`}
                      >
                        {isSavingPDFToDrive ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-amber-600 dark:text-amber-400" />
                            Menyimpan ke Subfolder Drive...
                          </>
                        ) : (
                          <>
                            <Cloud className="w-4 h-4 text-emerald-950" />
                            Upload Langsung ke Google Drive (Subfolder 4)
                          </>
                        )}
                      </button>

                      {activeProjectId && (
                        <button
                          type="button"
                          onClick={handleRequestOfficePrint}
                          disabled={isQueueingOfficePrint || isSavingPDFToDrive || isDownloadingPDF}
                          className={`px-4 py-2.5 text-xs font-bold rounded-xl flex items-center gap-2 border transition-all cursor-pointer shadow-md active:scale-95 ${
                            isQueueingOfficePrint
                              ? 'bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-950 dark:text-slate-500 dark:border-white/5 cursor-not-allowed'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400/40'
                          }`}
                          title="Kirim antrean cetak ringan ke Admin kantor (tanpa unduh foto/COG di HP lapangan)"
                        >
                          {isQueueingOfficePrint ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Mengirim Antrean...
                            </>
                          ) : (
                            <>
                              <Send className="w-4 h-4" />
                              Ajukan Cetak ke Admin Kantor
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-slate-100 dark:bg-white/5 border border-slate-300 dark:border-white/5 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                    <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      💡 Informasi Penyimpanan:
                    </span>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
                      Ketika Anda menekan tombol <strong>"Upload Langsung ke Google Drive"</strong>, sistem secara otomatis meletakkan file PDF tersebut ke dalam subfolder <code>4. Form Invent</code> di dalam folder bidang ini di Google Drive, sehingga rapi dan siap dicetak kapan saja.
                    </p>
                  </div>
                </div>
              )}
            </div>

            <p className="text-[10px] text-slate-500 dark:text-slate-400 text-center mt-6">
              * Seluruh berkas otomatis dikelompokkan: <strong>[DESA] ➔ [SPAN] ➔ [KODE BIDANG]</strong> dengan 4 subfolder rapi di Google Drive.
            </p>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-4">
            <div className="p-4 rounded-full bg-slate-100 dark:bg-white/5 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-white/5 shadow-inner">
              <FileText className="w-12 h-12 text-slate-400 dark:text-slate-500" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Belum Ada Berkas Lahan Terpilih</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                Silakan pilih salah satu berkas bidang tanah di daftar sebelah kiri untuk mengunggah dokumen dan tanda tangan ke dalam 4 subfolder Drive yang rapi.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* LIGHTBOX MODAL: INTIP BERKAS LANGSUNG (JPG / PNG / PDF) */}
      {previewTarget && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn"
          onClick={() => setPreviewTarget(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-white/15 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-slate-900 text-white-keep flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-extrabold truncate">{previewTarget.label}</p>
                <p className="text-[10px] text-slate-300 truncate">
                  {previewTarget.fileName ||
                    (selectedRecord ? `${selectedRecord.DESA} · ${selectedRecord.SPAN} · No.${selectedRecord.NOBID}` : 'Google Drive Preview')}
                </p>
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
                {previewTarget.driveUrl && !previewTarget.driveUrl.startsWith('data:') && (
                  <a
                    href={previewTarget.driveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Drive</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewTarget(null)}
                  className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                  title="Tutup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-[340px] max-h-[75vh] overflow-auto bg-slate-950 flex items-center justify-center p-4">
              {isLoadingPreview ? (
                <div className="flex flex-col items-center gap-2 text-slate-300">
                  <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
                  <span className="text-xs font-semibold">Memuat pratinjau berkas...</span>
                </div>
              ) : previewError ? (
                <div className="text-center space-y-2.5 max-w-sm">
                  <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
                  <p className="text-xs text-rose-200 leading-relaxed">{previewError}</p>
                  {previewTarget.driveUrl && !previewTarget.driveUrl.startsWith('data:') && (
                    <a
                      href={previewTarget.driveUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white-keep text-xs font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka Langsung di Google Drive</span>
                    </a>
                  )}
                </div>
              ) : previewMedia?.imageUrl ? (
                <div
                  style={{ width: `${Math.round(previewZoom * 100)}%`, minWidth: '100%' }}
                  className="flex justify-center"
                >
                  <img
                    src={previewMedia.imageUrl}
                    alt={previewTarget.label}
                    style={{ transform: `rotate(${previewRotate}deg)` }}
                    className="max-h-[68vh] w-auto object-contain rounded-lg transition-transform duration-200"
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* MODAL KONFIRMASI ARSIPKAN / HAPUS BERKAS DARI SLOT */}
      {archiveTargetSlot && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn"
          onClick={() => !isArchivingSlot && setArchiveTargetSlot(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-white/15 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-gradient-to-r from-rose-600 to-amber-600 text-white-keep flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Archive className="w-5 h-5 shrink-0" />
                <h3 className="text-sm font-extrabold">Arsipkan &amp; Lepas Berkas dari Slot?</h3>
              </div>
              <button
                type="button"
                disabled={isArchivingSlot}
                onClick={() => setArchiveTargetSlot(null)}
                className="p-1 rounded-lg hover:bg-white/15 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-slate-800 dark:text-slate-200 leading-relaxed space-y-1.5">
                <p>
                  Berkas <strong>{archiveTargetSlot.slot.label}</strong> akan:
                </p>
                <ul className="list-disc pl-5 space-y-1 text-[11px]">
                  <li>
                    <strong>Dipindahkan ke folder <code className="font-mono font-bold">{PARCEL_ARCHIVE_SUBFOLDER}</code></strong> di Google Drive (file tetap aman, <em>tidak dihapus permanen</em>).
                  </li>
                  <li>
                    <strong>Link berkas dikosongkan dari Database</strong> (Google Sheets &amp; Cloud Cache) dan progres berkas otomatis dihitung ulang.
                  </li>
                </ul>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isArchivingSlot}
                  onClick={() => setArchiveTargetSlot(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/15 text-slate-800 dark:text-slate-200 text-xs font-bold cursor-pointer disabled:opacity-40"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isArchivingSlot}
                  onClick={() => void handleConfirmArchiveRemoveSlot()}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white-keep text-xs font-extrabold inline-flex items-center gap-1.5 shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isArchivingSlot ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Archive className="w-3.5 h-3.5" />
                  )}
                  <span>{isArchivingSlot ? 'Memindahkan ke 5. Arsip...' : 'Ya, Pindahkan ke Arsip'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
