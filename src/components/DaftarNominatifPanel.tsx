import React, { useState, useMemo, useEffect } from 'react';
import { 
  FileSpreadsheet, Printer, Download, Filter, Search, 
  FileText, Edit3, Layers, User, MapPin, CheckCircle2, 
  Clock, AlertCircle, Building2, Trees, RefreshCw, X, ChevronRight, Eye,
  ArrowRight, Zap, GitMerge, Scissors, CheckSquare, Square, ShieldAlert, Trash2, Briefcase, FolderSync, FolderInput, FileDown, Archive, Pin, Link2, Send, Check
} from 'lucide-react';
import { type LandRecord, type ProjectConfig, type InventoryFormPdfConfig, resolveInventoryTemplateStyle } from '../types';
import XLSX from 'xlsx-js-style';
import MergeParcelModal from './MergeParcelModal';
import SplitParcelModal from './SplitParcelModal';
import QuickParcelPickerModal from './QuickParcelPickerModal';
import DeleteParcelModal from './DeleteParcelModal';
import DriveFolderSyncModal from './DriveFolderSyncModal';
import ReverseDriveLinkModal from './ReverseDriveLinkModal';
import SyncMapAreaModal from './SyncMapAreaModal';
import InventoryFormExportModal from './InventoryFormExportModal';
import BatchInventoryExportModal from './BatchInventoryExportModal';
import { getRecordUniqueKey } from '../lib/parcelManagement';
import { resolveProjectTitleByDesa } from '../lib/projectTitleHelper';
import {
  subscribeFormInventPrintQueue,
  enqueueBatchFormInventPrintRequests,
  markFormInventPrintCompleted,
  type FormInventPrintJob
} from '../lib/printQueueStorage';
import {
  parseBangkinangOwnerIdentity,
  getBangkinangBuktiLines,
  getBangkinangBuildingLabel,
  getBangkinangPlantCounts,
  resolveBangkinangProvinsi,
  exportBangkinangNominatifExcel,
  exportBangkinangNominatifCSV
} from '../lib/bangkinangNominatifHelper';

interface DaftarNominatifPanelProps {
  records: LandRecord[];
  role?: 'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY' | 'GUEST' | null;
  operatorName?: string;
  activeProjectName?: string;
  projects?: ProjectConfig[];
  activeProjectId?: string;
  inventoryPdfConfig?: InventoryFormPdfConfig;
  loadedGeoJSONs?: any[];
  uploadsFolderId?: string;
  accessToken?: string | null;
  onRequestGoogleAuth?: () => Promise<string | null>;
  onRefreshSupabaseGeo?: () => Promise<void>;
  onSwitchProject?: (newId: string) => void;
  onNavigateToInput?: (record: LandRecord) => void;
  onUpdateRecord?: (updatedRecord: LandRecord) => Promise<void>;
  onBatchUpdateRecords?: (newRecords: LandRecord[], logDetails: string) => Promise<void>;
  onDeleteRecord?: (record: LandRecord, adjustNextParcels: boolean) => Promise<void>;
}

export default function DaftarNominatifPanel({
  records,
  role,
  operatorName,
  activeProjectName = 'SUTT 150 KV JELOK - SANGGRAHAN',
  projects,
  activeProjectId,
  inventoryPdfConfig,
  loadedGeoJSONs,
  uploadsFolderId,
  accessToken,
  onRequestGoogleAuth,
  onRefreshSupabaseGeo,
  onSwitchProject,
  onNavigateToInput,
  onUpdateRecord,
  onBatchUpdateRecords,
  onDeleteRecord
}: DaftarNominatifPanelProps) {
  // Table Container Height Mode for "Scroll dalam scroll" (Compact, Normal, Full)
  const [tableHeightMode, setTableHeightMode] = useState<'compact' | 'standard' | 'tall'>('standard');

  // Freeze Columns Mode (Kolom 1 [PILIH] s/d Kolom IDENTITAS PEMILIK tetap diam saat scroll horizontal)
  const [freezeColumns, setFreezeColumns] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('nominatif_freeze_columns_v1');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleFreezeColumns = () => {
    setFreezeColumns(prev => {
      const next = !prev;
      try {
        localStorage.setItem('nominatif_freeze_columns_v1', String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Dedicated format khusus jalur Petapahan - Bangkinang (tidak mempengaruhi jalur lain)
  const isBangkinangNominatif = useMemo(
    () => resolveInventoryTemplateStyle(inventoryPdfConfig, activeProjectName) === 'BANGKINANG_PETAPAHAN',
    [inventoryPdfConfig, activeProjectName]
  );

  // Format angka luasan Bangkinang: selalu tampilkan 2 digit setelah koma (mis. 486.00 atau 486.14)
  const formatBangkinangLuas = (raw?: string | number | null): string => {
    const s = String(raw ?? '').trim();
    if (!s) return '0.00';
    const num = parseFloat(s.replace(',', '.'));
    return Number.isFinite(num) ? num.toFixed(2) : s;
  };

  // Exact pixel geometry for frozen columns (PILIH -> NO -> SPAN -> NO BIDANG -> PIHAK -> IDENTITAS PEMILIK)
  const FREEZE_COLS = {
    pilih: { width: 48, left: 0 },
    no: { width: 44, left: 48 },
    span: { width: 104, left: 92 },
    nobid: { width: 76, left: 196 },
    pihak: { width: 136, left: 272 },
    identitas: { width: 230, left: 408 }
  } as const;

  const FREEZE_COLS_BK = {
    pilih: { width: 48, left: 0 },
    no: { width: 44, left: 48 },
    span: { width: 112, left: 92 },
    nobid: { width: 72, left: 204 },
    identitas: { width: 320, left: 276 }
  } as const;

  const getFreezeStyle = (col: { width: number; left: number }): React.CSSProperties | undefined => {
    if (!freezeColumns) return undefined;
    return {
      position: 'sticky',
      left: `${col.left}px`,
      width: `${col.width}px`,
      minWidth: `${col.width}px`,
      maxWidth: `${col.width}px`,
      boxSizing: 'border-box'
    };
  };

  // Filters - Default desa is empty, user must pick a desa first to prevent browser lag!
  const [selectedDesa, setSelectedDesa] = useState<string>('');
  const [selectedSpan, setSelectedSpan] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [desaSearch, setDesaSearch] = useState<string>('');
  const [selectedRecordDetail, setSelectedRecordDetail] = useState<LandRecord | null>(null);

  // Reset filters ONLY when active project changes (never on records mutation so Desa/Span view stays open!)
  useEffect(() => {
    setSelectedDesa('');
    setSelectedSpan('');
    setSelectedRecordCodes(new Set());
  }, [activeProjectId, activeProjectName]);

  // Selection state for Merge / Split
  const [selectedRecordCodes, setSelectedRecordCodes] = useState<Set<string>>(new Set());
  const [isMergeModalOpen, setIsMergeModalOpen] = useState<boolean>(false);
  const [isSplitModalOpen, setIsSplitModalOpen] = useState<boolean>(false);
  const [isQuickPickerOpen, setIsQuickPickerOpen] = useState<boolean>(false);
  const [quickPickerMode, setQuickPickerMode] = useState<'MERGE' | 'SPLIT'>('MERGE');
  const [mergePair, setMergePair] = useState<[LandRecord, LandRecord] | null>(null);
  const [splitTarget, setSplitTarget] = useState<LandRecord | null>(null);
  const [recordToDelete, setRecordToDelete] = useState<LandRecord | null>(null);
  const [recordForFormPdf, setRecordForFormPdf] = useState<LandRecord | null>(null);
  const [isBatchFormModalOpen, setIsBatchFormModalOpen] = useState<boolean>(false);
  const [isDriveSyncModalOpen, setIsDriveSyncModalOpen] = useState<boolean>(false);
  const [isReverseSyncModalOpen, setIsReverseSyncModalOpen] = useState<boolean>(false);
  const [isSyncMapAreaModalOpen, setIsSyncMapAreaModalOpen] = useState<boolean>(false);
  const [driveSyncInitialSelectedCodes, setDriveSyncInitialSelectedCodes] = useState<string[] | undefined>(undefined);
  const [driveSyncOpenMovePanel, setDriveSyncOpenMovePanel] = useState<boolean>(false);

  // Antrean Cetak Form Invent dari Lapangan -> Admin Kantor (Firestore live sync)
  const [printQueueJobs, setPrintQueueJobs] = useState<FormInventPrintJob[]>([]);
  const [onlyPendingPrintQueue, setOnlyPendingPrintQueue] = useState<boolean>(false);
  const [isBatchQueueingPrint, setIsBatchQueueingPrint] = useState<boolean>(false);
  const [queueFeedbackMsg, setQueueFeedbackMsg] = useState<string | null>(null);

  useEffect(() => {
    setOnlyPendingPrintQueue(false);
    setQueueFeedbackMsg(null);
    if (!activeProjectId) {
      setPrintQueueJobs([]);
      return;
    }
    const unsub = subscribeFormInventPrintQueue(activeProjectId, (jobs) => {
      setPrintQueueJobs(jobs);
    });
    return () => unsub();
  }, [activeProjectId]);

  const pendingPrintJobs = useMemo(
    () => printQueueJobs.filter((j) => j.status === 'PENDING'),
    [printQueueJobs]
  );

  const pendingPrintKeySet = useMemo(
    () => new Set(pendingPrintJobs.map((j) => j.recordKey)),
    [pendingPrintJobs]
  );

  const pendingQueuedRecordsCount = useMemo(
    () => records.filter((r) => pendingPrintKeySet.has(getRecordUniqueKey(r))).length,
    [records, pendingPrintKeySet]
  );

  // Toggle selection for a record (supports unlimited multi-select for Batch Form Invent, while Merge/Split still use 2/1)
  const toggleSelectRecord = (record: LandRecord) => {
    const key = getRecordUniqueKey(record);
    setSelectedRecordCodes(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleQuickMergeClick = (record: LandRecord) => {
    const key = getRecordUniqueKey(record);
    if (selectedRecordCodes.size === 0) {
      setSelectedRecordCodes(new Set([key]));
    } else if (selectedRecordCodes.size === 1) {
      const existingKey = Array.from(selectedRecordCodes)[0];
      if (existingKey === key) {
        setSelectedRecordCodes(new Set());
        return;
      }
      const existingRec = records.find(r => getRecordUniqueKey(r) === existingKey);
      if (existingRec) {
        const desaA = (existingRec.DESA || '').trim().toUpperCase();
        const desaB = (record.DESA || '').trim().toUpperCase();
        const spanA = (existingRec.SPAN || '').trim().toUpperCase();
        const spanB = (record.SPAN || '').trim().toUpperCase();
        if (desaA !== desaB || spanA !== spanB) {
          setSelectedRecordCodes(new Set([key]));
          return;
        }
        setMergePair([existingRec, record]);
        setIsMergeModalOpen(true);
      }
    } else {
      setSelectedRecordCodes(new Set([key]));
    }
  };

  // Extract unique Desas
  const availableDesas = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (r.DESA && r.DESA.trim()) {
        set.add(r.DESA.trim().toUpperCase());
      }
    });
    return Array.from(set).sort();
  }, [records]);

  // Statistics per Desa to display on the Village Selector Cards & Dropdown
  const desaStats = useMemo(() => {
    const map = new Map<string, { count: number; totalLuas: number; spans: Set<string>; kecamatan: string; kabupaten: string }>();
    records.forEach(r => {
      const desa = (r.DESA || '').trim().toUpperCase();
      if (!desa) return;
      const existing = map.get(desa) || { count: 0, totalLuas: 0, spans: new Set<string>(), kecamatan: '', kabupaten: '' };
      existing.count += 1;
      const luas = parseFloat((r.LUAS || '0').toString().replace(',', '.')) || 0;
      existing.totalLuas += luas;
      if (r.SPAN && r.SPAN.trim()) existing.spans.add(r.SPAN.trim());
      if (r.KECAMATAN && !existing.kecamatan) existing.kecamatan = r.KECAMATAN.trim().toUpperCase();
      if (r.KABUPATEN && !existing.kabupaten) existing.kabupaten = r.KABUPATEN.trim().toUpperCase();
      map.set(desa, existing);
    });
    return map;
  }, [records]);

  // Extract Spans for selected Desa (or all Spans)
  const availableSpans = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      if (r.SPAN && r.SPAN.trim()) {
        if (!selectedDesa || selectedDesa === '__ALL__' || (r.DESA && r.DESA.trim().toUpperCase() === selectedDesa)) {
          set.add(r.SPAN.trim());
        }
      }
    });
    return Array.from(set).sort((a, b) => {
      const numA = parseInt(a.replace(/\D/g, '')) || 0;
      const numB = parseInt(b.replace(/\D/g, '')) || 0;
      if (numA !== numB) return numA - numB;
      return a.localeCompare(b);
    });
  }, [records, selectedDesa]);

  // Filtered Records - Only load when Desa is selected to avoid rendering thousands of rows & causing lag!
  const filteredRecords = useMemo(() => {
    if (!selectedDesa) return []; // User requested: require selecting a desa first!

    return records.filter(r => {
      // Filter Desa
      if (selectedDesa !== '__ALL__') {
        if (!r.DESA || r.DESA.trim().toUpperCase() !== selectedDesa) return false;
      }

      // Filter khusus Antrean Cetak Lapangan yang sedang PENDING
      if (onlyPendingPrintQueue) {
        if (!pendingPrintKeySet.has(getRecordUniqueKey(r))) return false;
      }

      // Filter Span
      if (selectedSpan) {
        if (!r.SPAN || r.SPAN.trim() !== selectedSpan) return false;
      }

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const fullAlamat = [
          r.ALAMAT_KTP_BARIS_1,
          r.ALAMAT_KTP_BARIS_2,
          r.ALAMAT_KTP_BARIS_3,
          r.ALAMAT_KTP_BARIS_4
        ].filter(Boolean).join(' ').toLowerCase();

        const plantMatch = (r.plants || []).some(
          p =>
            (p.jenis || '').toLowerCase().includes(q) ||
            (p.keterangan || '').toLowerCase().includes(q)
        );

        const match = 
          (r.NAMA || '').toLowerCase().includes(q) ||
          (r.NIK || '').toLowerCase().includes(q) ||
          (r.NOBID || '').toLowerCase().includes(q) ||
          (r.SPAN || '').toLowerCase().includes(q) ||
          (r.DESA || '').toLowerCase().includes(q) ||
          (r.NOMER_HAK || '').toLowerCase().includes(q) ||
          (r.PENUTUP_LAHAN || '').toLowerCase().includes(q) ||
          (r.KETERANGAN || '').toLowerCase().includes(q) ||
          fullAlamat.includes(q) ||
          plantMatch;

        if (!match) return false;
      }

      return true;
    }).sort((a, b) => {
      // Sort deterministically: Desa -> Span (numeric) -> NoBid numeric
      const desaCmp = (a.DESA || '').trim().localeCompare((b.DESA || '').trim(), undefined, { sensitivity: 'base' });
      if (desaCmp !== 0) return desaCmp;
      const spanCmp = (a.SPAN || '').trim().localeCompare((b.SPAN || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
      if (spanCmp !== 0) return spanCmp;
      const numA = parseInt((a.NOBID || '0').replace(/[^\d]/g, ''), 10) || 0;
      const numB = parseInt((b.NOBID || '0').replace(/[^\d]/g, ''), 10) || 0;
      if (numA !== numB) return numA - numB;
      return (a.NOBID || '').localeCompare(b.NOBID || '', undefined, { numeric: true });
    });
  }, [records, selectedDesa, selectedSpan, searchQuery, onlyPendingPrintQueue, pendingPrintKeySet]);

  // Selected LandRecord list ordered cleanly for Batch Form Invent export
  const selectedRecordsList = useMemo(() => {
    if (selectedRecordCodes.size === 0) return [];
    return records
      .filter(r => selectedRecordCodes.has(getRecordUniqueKey(r)))
      .sort((a, b) => {
        if (a.DESA !== b.DESA) return (a.DESA || '').localeCompare(b.DESA || '');
        if (a.SPAN !== b.SPAN) return (a.SPAN || '').localeCompare(b.SPAN || '');
        const numA = parseInt(a.NOBID || '0') || 0;
        const numB = parseInt(b.NOBID || '0') || 0;
        return numA - numB;
      });
  }, [records, selectedRecordCodes]);

  const allFilteredSelected = useMemo(() => {
    if (filteredRecords.length === 0) return false;
    return filteredRecords.every(r => selectedRecordCodes.has(getRecordUniqueKey(r)));
  }, [filteredRecords, selectedRecordCodes]);

  const toggleSelectAllFiltered = () => {
    if (filteredRecords.length === 0) return;
    setSelectedRecordCodes(prev => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredRecords.forEach(r => next.delete(getRecordUniqueKey(r)));
      } else {
        filteredRecords.forEach(r => next.add(getRecordUniqueKey(r)));
      }
      return next;
    });
  };

  // Aggregate Info for Location Header
  const activeKecamatan = useMemo(() => {
    if (selectedDesa && selectedDesa !== '__ALL__') {
      const stat = desaStats.get(selectedDesa);
      if (stat?.kecamatan) return stat.kecamatan;
    }
    const rec = filteredRecords.find(r => r.KECAMATAN);
    return rec ? rec.KECAMATAN.toUpperCase() : '..........';
  }, [filteredRecords, selectedDesa, desaStats]);

  const activeKabupaten = useMemo(() => {
    if (selectedDesa && selectedDesa !== '__ALL__') {
      const stat = desaStats.get(selectedDesa);
      if (stat?.kabupaten) return stat.kabupaten;
    }
    const rec = filteredRecords.find(r => r.KABUPATEN);
    return rec ? rec.KABUPATEN.toUpperCase() : '..........';
  }, [filteredRecords, selectedDesa, desaStats]);

  const activeProvinsi = useMemo(
    () => resolveBangkinangProvinsi(filteredRecords.length > 0 ? filteredRecords : records, activeKabupaten),
    [filteredRecords, records, activeKabupaten]
  );

  // Summary Totals
  const totalLuas = useMemo(() => {
    return filteredRecords.reduce((acc, r) => {
      const val = parseFloat((r.LUAS || '0').toString().replace(',', '.')) || 0;
      return acc + val;
    }, 0);
  }, [filteredRecords]);

  // Helper functions to get non-empty plants and buildings
  const getActivePlants = (record: LandRecord) => {
    if (!record.plants || !Array.isArray(record.plants)) return [];
    return record.plants.filter(p => {
      const hasName = Boolean(p.jenis && p.jenis.trim() !== '');
      const hasKet = Boolean(p.keterangan && p.keterangan.trim() !== '' && p.keterangan.trim() !== '-');
      const sudah = parseInt(p.sudah_menghasilkan || '0') || 0;
      const belum = parseInt(p.belum_menghasilkan || '0') || 0;
      const kecil = parseInt(p.kecil || '0') || 0;
      const sedang = parseInt(p.sedang || '0') || 0;
      const besar = parseInt(p.besar || '0') || 0;
      const total = sudah + belum + kecil + sedang + besar;
      return hasName || hasKet || total > 0;
    });
  };

  const getActiveBuildings = (record: LandRecord) => {
    if (!record.buildings || !Array.isArray(record.buildings)) return [];
    return record.buildings.filter(b => {
      const hasLuas = Boolean(b.luas && b.luas.trim() !== '');
      const hasBentuk = Boolean(b.bentuk && b.bentuk.trim() !== '');
      const hasJenis = Boolean(b.jenis && b.jenis.trim() !== '');
      return hasLuas || hasBentuk || hasJenis;
    });
  };

  // Helper function to calculate plant counts per record
  const getPlantTotals = (record: LandRecord) => {
    let jenisList: string[] = [];
    let sudahMengrasilkan = 0;
    let belumMengrasilkan = 0;
    let kecil = 0;
    let sedang = 0;
    let besar = 0;

    if (record.plants && Array.isArray(record.plants)) {
      record.plants.forEach(p => {
        if (p.jenis && p.jenis.trim()) {
          jenisList.push(p.jenis.trim());
        }
        sudahMengrasilkan += parseInt(p.sudah_menghasilkan || '0') || 0;
        belumMengrasilkan += parseInt(p.belum_menghasilkan || '0') || 0;
        kecil += parseInt(p.kecil || '0') || 0;
        sedang += parseInt(p.sedang || '0') || 0;
        besar += parseInt(p.besar || '0') || 0;
      });
    }

    return {
      jenisStr: Array.from(new Set(jenisList)).join(', ') || '-',
      sudahMengrasilkan,
      belumMengrasilkan,
      kecil,
      sedang,
      besar,
      totalTanaman: sudahMengrasilkan + belumMengrasilkan + kecil + sedang + besar
    };
  };

  // Helper function to format building details per record
  const getBuildingDetails = (record: LandRecord) => {
    let bentukList: string[] = [];
    let jenisList: string[] = [];

    if (record.buildings && Array.isArray(record.buildings)) {
      record.buildings.forEach(b => {
        if (b.bentuk && b.bentuk.trim()) bentukList.push(b.bentuk.trim());
        if (b.jenis && b.jenis.trim()) jenisList.push(b.jenis.trim());
      });
    }

    return {
      bentukStr: Array.from(new Set(bentukList)).join(', ') || '-',
      jenisStr: Array.from(new Set(jenisList)).join(', ') || '-',
      count: record.buildings ? record.buildings.length : 0
    };
  };

  // Helper: Format fixed, labeled IDENTITAS PEMILIK lines in exact deterministic order
  // so missing fields never shift subsequent fields out of order in Excel/CSV/Web.
  const getIdentitasLines = (record: LandRecord): string[] => {
    const cleanSingleLine = (val?: string): string => {
      const s = String(val ?? '')
        .replace(/\s*\r?\n+\s*/g, ' ')
        .trim();
      return s && s !== '-' ? s : '-';
    };

    const fixedFields: Array<{ label: string; value: string }> = [
      { label: 'Nama', value: cleanSingleLine(record.NAMA) },
      { label: 'NIK', value: cleanSingleLine(record.NIK) },
      { label: 'TTL', value: cleanSingleLine(record.TTL) },
      { label: 'Jenis Kelamin', value: cleanSingleLine(record.JENIS_KELAMIN) },
      { label: 'Alamat', value: cleanSingleLine(record.ALAMAT_KTP_BARIS_1) },
      { label: 'Desa/Kel', value: cleanSingleLine(record.ALAMAT_KTP_BARIS_2) },
      { label: 'Kecamatan', value: cleanSingleLine(record.ALAMAT_KTP_BARIS_3) },
      { label: 'Kab/Kota', value: cleanSingleLine(record.ALAMAT_KTP_BARIS_4) },
      { label: 'Pekerjaan', value: cleanSingleLine(record.PEKERJAAN) }
    ];

    return fixedFields.map(item => `${item.label} : ${item.value}`);
  };

  // Helper: Pisahkan setiap baris data BUKTI PENGUASAAN / KEPEMILIKAN agar 1 baris = 1 sel
  const getBuktiPenguasaanLines = (record: LandRecord): string[] => {
    const luasHakRaw = (record.LUAS_YANG_ADA_PADA_ALAS_HAK || '').toString().trim();
    const luasHakFormatted =
      luasHakRaw && luasHakRaw !== '-' && luasHakRaw !== '0'
        ? (/m²|m2/i.test(luasHakRaw) ? luasHakRaw : `${luasHakRaw} M²`)
        : '';

    const rawItems = [
      record.JENIS_ALAS_HAK || 'LAINNYA',
      record.NOMER_HAK,
      record.NAMA_ALAS_HAK,
      luasHakFormatted,
      record.KETERANGAN_ALAS_HAK
    ];
    const lines: string[] = [];
    rawItems.forEach(item => {
      if (!item) return;
      String(item)
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(s => s !== '' && s !== '-')
        .forEach(s => lines.push(s));
    });
    return lines.length > 0 ? lines : ['-'];
  };

  // Helper: Dapatkan daftar record yang akan diekspor (sesuai Desa/Filter atau seluruh Desa jika belum memilih Desa)
  const getRecordsForExport = (): LandRecord[] => {
    if (selectedDesa) {
      return filteredRecords;
    }
    return [...records].sort((a, b) => {
      const desaCmp = (a.DESA || '').trim().localeCompare((b.DESA || '').trim(), undefined, { sensitivity: 'base' });
      if (desaCmp !== 0) return desaCmp;
      const spanCmp = (a.SPAN || '').trim().localeCompare((b.SPAN || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
      if (spanCmp !== 0) return spanCmp;
      const numA = parseInt((a.NOBID || '0').replace(/[^\d]/g, ''), 10) || 0;
      const numB = parseInt((b.NOBID || '0').replace(/[^\d]/g, ''), 10) || 0;
      if (numA !== numB) return numA - numB;
      return (a.NOBID || '').localeCompare(b.NOBID || '', undefined, { numeric: true });
    });
  };

  // Export ke Excel (.xlsx) dengan struktur persis Daftar Nominatif, garis tegas per bidang, & 1 baris kosong antar bidang
  const handleExportExcel = () => {
    const targetRecords = getRecordsForExport();
    if (targetRecords.length === 0) {
      alert('Belum ada data nominatif yang dapat diekspor.');
      return;
    }

    const exportDesaLabel =
      !selectedDesa || selectedDesa === '__ALL__' ? 'SEMUA DESA' : selectedDesa;

    if (isBangkinangNominatif) {
      const resolvedExportTitle = resolveProjectTitleByDesa(
        activeProjectName,
        selectedDesa === '__ALL__' ? '' : selectedDesa,
        activeProjectId
      );
      exportBangkinangNominatifExcel({
        targetRecords,
        projectTitle: resolvedExportTitle.title || (activeProjectName || '').toUpperCase(),
        exportDesaLabel,
        activeKecamatan,
        activeKabupaten,
        activeProvinsi,
        selectedSpan,
        getActivePlants,
        getActiveBuildings
      });
      return;
    }

    // Bangun Array-of-Arrays (AOA) untuk Worksheet Excel
    const aoa: (string | number)[][] = [];
    const merges: XLSX.Range[] = [];
    const parcelBlocks: { startRow: number; endRow: number }[] = [];
    const spacerRows = new Set<number>();

    // Baris 0, 1, 2: KOP / Judul Daftar Nominatif (Merge kolom 0 s/d 24)
    aoa.push(['DAFTAR NOMINATIF INVENTARISASI TANAH, BANGUNAN, DAN/ATAU TANAMAN', ...Array(24).fill('')]);
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 24 } });

    const resolvedExportTitle = resolveProjectTitleByDesa(
      activeProjectName,
      selectedDesa === '__ALL__' ? '' : selectedDesa,
      activeProjectId
    );
    aoa.push([resolvedExportTitle.title || (activeProjectName || '').toUpperCase(), ...Array(24).fill('')]);
    merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 24 } });

    const locationSubtitle = `KABUPATEN: ${activeKabupaten}   |   KECAMATAN: ${activeKecamatan}   |   DESA: ${exportDesaLabel}${
      selectedSpan ? `   |   SPAN: ${selectedSpan}` : ''
    }`;
    aoa.push([locationSubtitle, ...Array(24).fill('')]);
    merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: 24 } });

    // Baris 3: Baris kosong pemisah KOP dengan Tabel
    aoa.push(Array(25).fill(''));
    spacerRows.add(3);

    // Baris 4: HEADER BARIS 1 (Kelompok Utama persis Daftar Nominatif)
    aoa.push([
      'NO',
      'SPAN',
      'NO BIDANG',
      'PIHAK YANG BERHAK ATAS TANAH',
      'IDENTITAS PEMILIK',
      'BUKTI PENGUASAAN / KEPEMILIKAN',
      'TANAH',
      '',
      '',
      'BANGUNAN',
      '',
      '',
      'TANAMAN',
      '',
      '',
      '',
      '',
      '',
      '',
      'PERALIHAN HAK',
      'PROGRES',
      'KONFIRMASI BPN',
      'UPLOAD TRABAS',
      'KEKURANGAN BERKAS',
      'KETERANGAN'
    ]);

    // Baris 5: HEADER BARIS 2 (Sub-Header Tanah, Bangunan, Tanaman)
    aoa.push([
      '',
      '',
      '',
      '',
      '',
      '',
      'PENUTUP LAHAN',
      'STATUS',
      'LUAS (M²)',
      'LUAS (M²)',
      'BENTUK',
      'JENIS',
      'JENIS TANAMAN',
      'BELUM MGH.',
      'SUDAH MGH.',
      'KECIL',
      'SEDANG',
      'BESAR',
      'KET. TANAMAN',
      '',
      '',
      '',
      '',
      '',
      ''
    ]);

    const singleValueCols = [0, 1, 2, 3, 6, 7, 8, 19, 20, 21, 22, 23, 24];
    const singleValueColsSet = new Set<number>(singleValueCols);

    // Merge vertikal untuk kolom tunggal pada Header (Baris 4 s/d 5)
    [0, 1, 2, 3, 4, 5, 19, 20, 21, 22, 23, 24].forEach(colIdx => {
      merges.push({ s: { r: 4, c: colIdx }, e: { r: 5, c: colIdx } });
    });
    // Merge horizontal untuk grup TANAH (6..8), BANGUNAN (9..11), TANAMAN (12..18)
    merges.push({ s: { r: 4, c: 6 }, e: { r: 4, c: 8 } });
    merges.push({ s: { r: 4, c: 9 }, e: { r: 4, c: 11 } });
    merges.push({ s: { r: 4, c: 12 }, e: { r: 4, c: 18 } });

    let currentRowIndex = 6;

    // Loop setiap bidang: 1 bidang dirender menjadi beberapa baris (subRowsCount) + 1 baris kosong antar bidang
    targetRecords.forEach((r, idx) => {
      const identitasLines = getIdentitasLines(r);
      const buktiLines = getBuktiPenguasaanLines(r);
      const activePlants = getActivePlants(r);
      const activeBuildings = getActiveBuildings(r);
      const plantsList = activePlants.length > 0 ? activePlants : null;
      const buildingsList = activeBuildings.length > 0 ? activeBuildings : null;

      const subRowsCount = Math.max(
        1,
        identitasLines.length,
        buktiLines.length,
        plantsList?.length || 0,
        buildingsList?.length || 0
      );

      const startParcelRow = currentRowIndex;
      const endParcelRow = startParcelRow + subRowsCount - 1;
      parcelBlocks.push({ startRow: startParcelRow, endRow: endParcelRow });

      const luasTanahNum = parseFloat((r.LUAS || '0').toString().replace(',', '.'));
      const luasTanahVal: string | number = !isNaN(luasTanahNum) ? luasTanahNum : (r.LUAS || 0);

      for (let sIdx = 0; sIdx < subRowsCount; sIdx++) {
        const isFirstSub = sIdx === 0;
        const currentPlant = plantsList ? plantsList[sIdx] : null;
        const currentBuilding = buildingsList ? buildingsList[sIdx] : null;

        const valBelum = currentPlant ? parseInt(currentPlant.belum_menghasilkan || '0') || 0 : 0;
        const valSudah = currentPlant ? parseInt(currentPlant.sudah_menghasilkan || '0') || 0 : 0;
        const valKecil = currentPlant ? parseInt(currentPlant.kecil || '0') || 0 : 0;
        const valSedang = currentPlant ? parseInt(currentPlant.sedang || '0') || 0 : 0;
        const valBesar = currentPlant ? parseInt(currentPlant.besar || '0') || 0 : 0;

        const bLuasRaw = currentBuilding?.luas ? String(currentBuilding.luas).trim() : '';
        const bLuasNum = bLuasRaw ? parseFloat(bLuasRaw.replace(',', '.')) : NaN;
        const bLuasCell: string | number = bLuasRaw
          ? (!isNaN(bLuasNum) ? bLuasNum : bLuasRaw)
          : (isFirstSub && !buildingsList ? '-' : '');

        const progresDisplay =
          (r.PROGRES_PEMBERKASAN && r.PROGRES_PEMBERKASAN.trim() && r.PROGRES_PEMBERKASAN.trim() !== '-')
            ? (r.PROGRES_BERKAS_PERSEN ? `${r.PROGRES_PEMBERKASAN} (${r.PROGRES_BERKAS_PERSEN})` : r.PROGRES_PEMBERKASAN)
            : r.PROGRES_BERKAS_PERSEN
            ? `${r.STATUS_KELENGKAPAN_BERKAS || 'PROGRES'} (${r.PROGRES_BERKAS_PERSEN})`
            : 'SELESAI';

        const spanDisplayCell =
          exportDesaLabel === 'SEMUA DESA' && r.DESA
            ? `${r.DESA}\n${r.SPAN || '-'}`
            : (r.SPAN || '-');

        aoa.push([
          isFirstSub ? idx + 1 : '',
          isFirstSub ? spanDisplayCell : '',
          isFirstSub ? (r.NOBID || '-') : '',
          isFirstSub ? (r.STATUS_KEPEMILIKAN || 'PEMILIK DIKETAHUI') : '',
          // IDENTITAS PEMILIK: Dipisah 1 item per baris sel dengan urutan & label baku
          identitasLines[sIdx] || '',
          // BUKTI PENGUASAAN / KEPEMILIKAN: Dipisah 1 item per baris sel
          buktiLines[sIdx] || '',
          isFirstSub ? (r.PENUTUP_LAHAN || '-') : '',
          isFirstSub ? (r.STATUS_PENUTUP_LAHAN || r.STATUS_KEPEMILIKAN || 'TANAH MASYARAKAT') : '',
          isFirstSub ? luasTanahVal : '',
          // BANGUNAN: 1 item per baris
          bLuasCell,
          currentBuilding?.bentuk || (isFirstSub && !buildingsList ? '-' : ''),
          currentBuilding?.jenis || (isFirstSub && !buildingsList ? '-' : ''),
          // TANAMAN: 1 item per baris
          currentPlant?.jenis || (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valBelum > 0 ? valBelum : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valSudah > 0 ? valSudah : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valKecil > 0 ? valKecil : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valSedang > 0 ? valSedang : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valBesar > 0 ? valBesar : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (currentPlant.keterangan?.trim() || '-') : (isFirstSub && !plantsList ? '-' : ''),
          isFirstSub ? (r.JENIS_PERALIHAN_HAK || 'SESUAI') : '',
          isFirstSub ? progresDisplay : '',
          isFirstSub ? (r.KONFIRMASI_BPN || 'TIDAK') : '',
          isFirstSub ? (r.PROGRES_UPLOAD_TRABAS || 'SUDAH') : '',
          isFirstSub ? (r.KEKURANGAN_BERKAS || '-') : '',
          isFirstSub ? (r.KETERANGAN || '-') : ''
        ]);

        currentRowIndex++;
      }

      // Merge vertikal hanya untuk kolom atribut tunggal per bidang (sedangkan Identitas, Bukti, Bangunan, Tanaman TIDAK di-merge agar 1 baris = 1 sel)
      if (subRowsCount > 1) {
        singleValueCols.forEach(colIdx => {
          merges.push({
            s: { r: startParcelRow, c: colIdx },
            e: { r: endParcelRow, c: colIdx }
          });
        });
      }

      // Tambah 1 Baris Kosong sebagai pemisah tegas antar bidang
      if (idx < targetRecords.length - 1) {
        aoa.push(Array(25).fill(''));
        spacerRows.add(currentRowIndex);
        currentRowIndex++;
      }
    });

    const worksheet = XLSX.utils.aoa_to_sheet(aoa);
    worksheet['!merges'] = merges;

    // Styling Border & Font untuk KOP, Header, dan Garis Tegas per Bidang
    const borderMediumBlack = { style: 'medium', color: { rgb: '000000' } };
    const borderThinDark = { style: 'thin', color: { rgb: '475569' } };
    const borderThinSubtle = { style: 'thin', color: { rgb: 'CBD5E1' } };

    // 1. Style KOP (Baris 0..2)
    for (let r = 0; r <= 2; r++) {
      const cellRef = XLSX.utils.encode_cell({ r, c: 0 });
      if (worksheet[cellRef]) {
        worksheet[cellRef].s = {
          font: {
            name: 'Arial',
            sz: r === 0 ? 12 : r === 1 ? 11 : 9.5,
            bold: true,
            color: { rgb: '0F172A' }
          },
          alignment: { horizontal: 'center', vertical: 'center' }
        };
      }
    }

    // 2. Style Header Tabel (Baris 4 & 5)
    for (let r = 4; r <= 5; r++) {
      for (let c = 0; c < 25; c++) {
        const cellRef = XLSX.utils.encode_cell({ r, c });
        if (!worksheet[cellRef]) {
          worksheet[cellRef] = { t: 's', v: '' };
        }
        worksheet[cellRef].s = {
          font: { name: 'Arial', sz: 9, bold: true, color: { rgb: 'FFFFFF' } },
          fill: { fgColor: { rgb: r === 4 ? '0F172A' : '1E293B' } },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border: {
            top: r === 4 ? borderMediumBlack : borderThinDark,
            bottom: r === 5 ? borderMediumBlack : borderThinDark,
            left: c === 0 ? borderMediumBlack : borderThinDark,
            right: c === 24 ? borderMediumBlack : borderThinDark
          }
        };
      }
    }

    // 3. Style Setiap Blok Bidang dengan Garis Tegas (Medium Black Border) mengelilingi tiap bidang
    const centerCols = new Set([0, 1, 2, 3, 13, 14, 15, 16, 17, 19, 20, 21, 22]);
    const rightCols = new Set([8, 9]);
    const groupLeftCols = new Set([0, 4, 5, 6, 9, 12, 19]);

    parcelBlocks.forEach(({ startRow, endRow }) => {
      for (let r = startRow; r <= endRow; r++) {
        const isFirstRowOfParcel = r === startRow;
        const isLastRowOfParcel = r === endRow;

        for (let c = 0; c < 25; c++) {
          const cellRef = XLSX.utils.encode_cell({ r, c });
          if (!worksheet[cellRef]) {
            worksheet[cellRef] = { t: 's', v: '' };
          }

          const isSingleMergedCol = singleValueColsSet.has(c);

          // Garis atas & bawah: TEGAS (medium black) pada batas awal & akhir bidang, tipis di sub-baris dalam bidang
          const topBorder = isFirstRowOfParcel
            ? borderMediumBlack
            : isSingleMergedCol
            ? undefined
            : borderThinSubtle;

          const bottomBorder = isLastRowOfParcel
            ? borderMediumBlack
            : isSingleMergedCol
            ? undefined
            : borderThinSubtle;

          const leftBorder =
            c === 0 || groupLeftCols.has(c) ? borderMediumBlack : borderThinDark;
          const rightBorder =
            c === 24 || groupLeftCols.has(c + 1) ? borderMediumBlack : borderThinDark;

          const isBoldRow =
            (c === 4 && isFirstRowOfParcel) ||
            (c === 5 && isFirstRowOfParcel) ||
            c === 2 ||
            c === 8;

          worksheet[cellRef].s = {
            font: {
              name: 'Arial',
              sz: 9,
              bold: isBoldRow,
              color: { rgb: '0F172A' }
            },
            alignment: {
              horizontal: centerCols.has(c)
                ? 'center'
                : rightCols.has(c)
                ? 'right'
                : 'left',
              vertical: isSingleMergedCol ? 'top' : 'center',
              wrapText: true
            },
            border: {
              ...(topBorder ? { top: topBorder } : {}),
              ...(bottomBorder ? { bottom: bottomBorder } : {}),
              left: leftBorder,
              right: rightBorder
            }
          };
        }
      }
    });

    // Atur lebar kolom agar rapi dan proporsional saat dibuka di Excel
    const colWidths = [
      6,  // NO
      18, // SPAN (+ Desa bila Semua Desa)
      11, // NO BIDANG
      24, // PIHAK YANG BERHAK ATAS TANAH
      42, // IDENTITAS PEMILIK (1 baris label : nilai per sel)
      30, // BUKTI PENGUASAAN / KEPEMILIKAN (1 baris per sel)
      18, // TANAH: PENUTUP LAHAN
      20, // TANAH: STATUS
      13, // TANAH: LUAS (M²)
      13, // BANGUNAN: LUAS (M²)
      16, // BANGUNAN: BENTUK
      18, // BANGUNAN: JENIS
      22, // TANAMAN: JENIS TANAMAN
      12, // TANAMAN: BELUM MGH.
      12, // TANAMAN: SUDAH MGH.
      10, // TANAMAN: KECIL
      10, // TANAMAN: SEDANG
      10, // TANAMAN: BESAR
      24, // TANAMAN: KET. TANAMAN
      16, // PERALIHAN HAK
      20, // PROGRES
      15, // KONFIRMASI BPN
      15, // UPLOAD TRABAS
      26, // KEKURANGAN BERKAS
      32  // KETERANGAN
    ];
    worksheet['!cols'] = colWidths.map(wch => ({ wch }));

    // Kunci tinggi tiap baris secara proporsional agar teks panjang yang ter-wrap tidak terpotong
    worksheet['!rows'] = aoa.map((rowArr, rIdx) => {
      if (rIdx <= 2) return { hpt: 20 };
      if (spacerRows.has(rIdx)) return { hpt: 14 };
      if (rIdx === 4 || rIdx === 5) return { hpt: 24 };
      let maxLines = 1;
      rowArr.forEach((cellVal, cIdx) => {
        const s = String(cellVal ?? '');
        if (!s) return;
        const colW = Math.max(6, (colWidths[cIdx] || 15) - 2);
        const lines = s.split(/\r?\n/);
        let totalWrapped = 0;
        for (const ln of lines) {
          totalWrapped += Math.max(1, Math.ceil(ln.length / colW));
        }
        if (totalWrapped > maxLines) maxLines = totalWrapped;
      });
      return { hpt: Math.max(19, maxLines * 14 + 4) };
    });

    const workbook = XLSX.utils.book_new();
    const safeSheetName = (exportDesaLabel || 'DAFTAR_NOMINATIF').slice(0, 31).replace(/[\\/?*[\]:]/g, '_');
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName);

    const downloadDesaName =
      !selectedDesa || selectedDesa === '__ALL__'
        ? 'Semua_Desa'
        : selectedDesa.replace(/\s+/g, '_');
    const fileName = `Daftar_Nominatif_${downloadDesaName}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(workbook, fileName);
  };

  // Export to CSV (Mengikuti struktur per-baris yang sama dengan Daftar Nominatif + 1 baris kosong antar bidang)
  const handleExportCSV = () => {
    const targetRecords = getRecordsForExport();
    if (targetRecords.length === 0) {
      alert('Belum ada data nominatif yang dapat diekspor.');
      return;
    }

    if (isBangkinangNominatif) {
      const exportDesaLabel =
        !selectedDesa || selectedDesa === '__ALL__' ? 'SEMUA DESA' : selectedDesa;
      const resolvedExportTitle = resolveProjectTitleByDesa(
        activeProjectName,
        selectedDesa === '__ALL__' ? '' : selectedDesa,
        activeProjectId
      );
      exportBangkinangNominatifCSV({
        targetRecords,
        projectTitle: resolvedExportTitle.title || (activeProjectName || '').toUpperCase(),
        exportDesaLabel,
        activeKecamatan,
        activeKabupaten,
        activeProvinsi,
        selectedSpan,
        getActivePlants,
        getActiveBuildings
      });
      return;
    }

    const headers = [
      'NO',
      'SPAN',
      'NO BIDANG',
      'PIHAK YANG BERHAK ATAS TANAH',
      'IDENTITAS PEMILIK',
      'BUKTI PENGUASAAN / KEPEMILIKAN',
      'TANAH - PENUTUP LAHAN',
      'TANAH - STATUS',
      'TANAH - LUAS (M2)',
      'BANGUNAN - LUAS (M2)',
      'BANGUNAN - BENTUK',
      'BANGUNAN - JENIS',
      'TANAMAN - JENIS TANAMAN',
      'TANAMAN - BELUM MGH.',
      'TANAMAN - SUDAH MGH.',
      'TANAMAN - KECIL',
      'TANAMAN - SEDANG',
      'TANAMAN - BESAR',
      'TANAMAN - KETERANGAN',
      'PERALIHAN HAK',
      'PROGRES',
      'KONFIRMASI BPN',
      'UPLOAD TRABAS',
      'KEKURANGAN BERKAS',
      'KETERANGAN'
    ];

    const csvEscape = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csvRows = [headers.map(csvEscape).join(',')];

    targetRecords.forEach((r, idx) => {
      const identitasLines = getIdentitasLines(r);
      const buktiLines = getBuktiPenguasaanLines(r);
      const activePlants = getActivePlants(r);
      const activeBuildings = getActiveBuildings(r);
      const plantsList = activePlants.length > 0 ? activePlants : null;
      const buildingsList = activeBuildings.length > 0 ? activeBuildings : null;
      const subRowsCount = Math.max(
        1,
        identitasLines.length,
        buktiLines.length,
        plantsList?.length || 0,
        buildingsList?.length || 0
      );

      for (let sIdx = 0; sIdx < subRowsCount; sIdx++) {
        const isFirstSub = sIdx === 0;
        const currentPlant = plantsList ? plantsList[sIdx] : null;
        const currentBuilding = buildingsList ? buildingsList[sIdx] : null;

        const valBelum = currentPlant ? parseInt(currentPlant.belum_menghasilkan || '0') || 0 : 0;
        const valSudah = currentPlant ? parseInt(currentPlant.sudah_menghasilkan || '0') || 0 : 0;
        const valKecil = currentPlant ? parseInt(currentPlant.kecil || '0') || 0 : 0;
        const valSedang = currentPlant ? parseInt(currentPlant.sedang || '0') || 0 : 0;
        const valBesar = currentPlant ? parseInt(currentPlant.besar || '0') || 0 : 0;

        const row = [
          isFirstSub ? idx + 1 : '',
          isFirstSub ? (r.SPAN || '') : '',
          isFirstSub ? (r.NOBID || '') : '',
          isFirstSub ? (r.STATUS_KEPEMILIKAN || 'PEMILIK DIKETAHUI') : '',
          identitasLines[sIdx] || '',
          buktiLines[sIdx] || '',
          isFirstSub ? (r.PENUTUP_LAHAN || '') : '',
          isFirstSub ? (r.STATUS_PENUTUP_LAHAN || r.STATUS_KEPEMILIKAN || 'TANAH MASYARAKAT') : '',
          isFirstSub ? (r.LUAS || '0') : '',
          currentBuilding?.luas || (isFirstSub && !buildingsList ? '-' : ''),
          currentBuilding?.bentuk || (isFirstSub && !buildingsList ? '-' : ''),
          currentBuilding?.jenis || (isFirstSub && !buildingsList ? '-' : ''),
          currentPlant?.jenis || (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valBelum > 0 ? valBelum : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valSudah > 0 ? valSudah : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valKecil > 0 ? valKecil : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valSedang > 0 ? valSedang : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (valBesar > 0 ? valBesar : '-') : (isFirstSub && !plantsList ? '-' : ''),
          currentPlant ? (currentPlant.keterangan?.trim() || '-') : (isFirstSub && !plantsList ? '-' : ''),
          isFirstSub ? (r.JENIS_PERALIHAN_HAK || 'SESUAI') : '',
          isFirstSub ? (r.PROGRES_PEMBERKASAN || 'SELESAI') : '',
          isFirstSub ? (r.KONFIRMASI_BPN || 'TIDAK') : '',
          isFirstSub ? (r.PROGRES_UPLOAD_TRABAS || 'SUDAH') : '',
          isFirstSub ? (r.KEKURANGAN_BERKAS || '') : '',
          isFirstSub ? (r.KETERANGAN || '') : ''
        ];
        csvRows.push(row.map(csvEscape).join(','));
      }

      // Tambah 1 baris kosong antar bidang
      if (idx < targetRecords.length - 1) {
        csvRows.push(Array(25).fill('').map(csvEscape).join(','));
      }
    });

    const csvString = csvRows.join('\n');
    const blob = new Blob(['\uFEFF' + csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const downloadDesaName =
      !selectedDesa || selectedDesa === '__ALL__' ? 'Semua_Desa' : selectedDesa;
    link.setAttribute('download', `Daftar_Nominatif_${downloadDesaName}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Print view trigger
  const handlePrint = () => {
    if (!selectedDesa) {
      alert('Silakan pilih Desa terlebih dahulu sebelum mencetak Daftar Nominatif.');
      return;
    }
    window.print();
  };

  return (
    <div className="space-y-6 animate-fadeIn pb-12">
      {/* Printable Area Styling */}
      <style>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #printable-nominatif, #printable-nominatif * {
            visibility: visible;
          }
          #printable-nominatif {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            background: white !important;
            color: black !important;
            padding: 10px;
          }
          .no-print {
            display: none !important;
          }
          table {
            font-size: 8px !important;
            border-collapse: collapse !important;
            width: 100% !important;
          }
          th, td {
            border: 1px solid #000 !important;
            padding: 2px 4px !important;
            color: black !important;
          }
          th {
            background-color: #f0f0f0 !important;
          }
          .bk-header-cell {
            background-color: #A9D08E !important;
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .bk-span-sep, .bk-span-sep td {
            background-color: #00B0F0 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
        ${isBangkinangNominatif ? '@page { size: landscape; margin: 8mm; }' : ''}
      `}</style>

      {/* Header Panel (Screen Only) */}
      <div className="glass-card p-6 rounded-3xl border border-white/10 shadow-xl space-y-4 no-print">
        {/* Jalur Transmisi Selector */}
        {projects && projects.length > 0 && onSwitchProject && (
          <div className="p-3 bg-emerald-500/10 border border-emerald-500/25 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-inner">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center border border-emerald-500/30 shrink-0">
                <Briefcase className="w-4 h-4" />
              </div>
              <div>
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-400 block font-mono">JALUR TRANSMISI AKTIF:</span>
                <span className="text-xs font-black text-white font-sans">{activeProjectName || 'Pilih Jalur'}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-auto">
              <label htmlFor="nominatif_jalur_select" className="text-[10px] font-bold text-slate-400 uppercase shrink-0">Ganti Jalur:</label>
              <select
                id="nominatif_jalur_select"
                value={activeProjectId}
                onChange={(e) => onSwitchProject(e.target.value)}
                className="px-3 py-1.5 bg-slate-900 border border-emerald-500/40 hover:border-emerald-400 text-emerald-200 rounded-xl text-xs font-bold focus:outline-none focus:ring-1 focus:ring-emerald-500 cursor-pointer max-w-[280px] sm:max-w-[360px] truncate shadow-inner"
                title="Pilih Jalur Transmisi"
              >
                {projects.map(p => (
                  <option key={p.id} value={p.id} className="bg-slate-950 text-white font-semibold">
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="space-y-3.5 min-w-0">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl border border-emerald-500/20 shrink-0">
                <FileSpreadsheet className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <span className="text-[10px] font-extrabold text-emerald-400 uppercase tracking-widest block font-mono">
                  DOKUMEN RESMI INVENTARISASI ROW
                </span>
                <h1 className="text-lg md:text-xl font-black text-white tracking-tight font-sans break-words">
                  Daftar Nominatif Ground Inventory (1 Bidang = 1 Baris)
                </h1>
              </div>
            </div>
            <p className="text-xs text-slate-400 max-w-4xl font-sans leading-relaxed">
              Menampilkan rincian nominatif lengkap tanah, identitas pemilik, alas hak, penutup lahan, data bangunan, serta daftar tanaman secara komprehensif per bidang lahan.
            </p>
          </div>

          {/* Top Action Buttons - Rapi, responsif multi-baris agar tidak terpotong di layar laptop */}
          <div className="p-2.5 rounded-2xl bg-slate-950/55 border border-white/10 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 min-w-0">
            {/* Grup Kiri: Alat Admin & Mutasi Bidang */}
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {/* Tombol Khusus Admin: Generate Folder Inject, Pindah Folder, & Cek Sinkronisasi Folder Drive */}
              {role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => {
                    setDriveSyncInitialSelectedCodes(undefined);
                    setDriveSyncOpenMovePanel(false);
                    setIsDriveSyncModalOpen(true);
                  }}
                  className="px-3 py-1.5 bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 text-xs font-black rounded-xl transition-all shadow-md shadow-amber-500/20 border border-amber-300/40 flex items-center gap-1.5 cursor-pointer"
                  title="Khusus Admin: Buat otomatis folder Drive, pindahkan folder antar Desa/Span, & cek kesesuaian nama folder Drive dengan Database"
                >
                  <FolderSync className="w-3.5 h-3.5 text-slate-950 shrink-0" />
                  <span>Otomatisasi &amp; Cek Folder Drive</span>
                  {records.filter(r => !(r.DRIVE_FOLDER_ID || '').trim()).length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-slate-950 text-amber-300 text-[10px] font-black leading-none">
                      {records.filter(r => !(r.DRIVE_FOLDER_ID || '').trim()).length} Kosong
                    </span>
                  )}
                </button>
              )}

              {/* Tombol Khusus Admin: Reverse Workflow Tarik & Petakan Link File Drive -> Database */}
              {role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => setIsReverseSyncModalOpen(true)}
                  className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 text-white-keep text-xs font-black rounded-xl transition-all shadow-md shadow-sky-600/20 border border-sky-400/35 flex items-center gap-1.5 cursor-pointer"
                  title="Khusus Admin: Scan file yang diunggah langsung ke folder Google Drive tapi belum nempel di database, auto-rekomendasi kategori, rapikan/rename, dan tempelkan linknya ke database"
                >
                  <Link2 className="w-3.5 h-3.5 text-white-keep shrink-0" />
                  <span>Reverse Sync Link Drive</span>
                </button>
              )}

              {/* Tombol Khusus Admin: Sinkronisasi 2 Arah Peta PostGIS <-> Danom */}
              {role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => setIsSyncMapAreaModalOpen(true)}
                  className="px-3 py-1.5 bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 text-white-keep text-xs font-black rounded-xl transition-all shadow-md shadow-teal-600/20 border border-teal-400/35 flex items-center gap-1.5 cursor-pointer"
                  title="Khusus Admin: Inject bidang baru dari peta PostGIS, suntik kolom custom/namafinal ke SHP PostGIS, & samakan luas dari peta"
                >
                  <Layers className="w-3.5 h-3.5 text-white-keep shrink-0" />
                  <span>Sinkron Peta ↔ Danom</span>
                </button>
              )}

              {/* Tombol Gabung Bidang (Merge) */}
              <button
                onClick={() => {
                  if (selectedRecordCodes.size === 2) {
                    const keys = Array.from(selectedRecordCodes);
                    const recA = records.find(r => getRecordUniqueKey(r) === keys[0]);
                    const recB = records.find(r => getRecordUniqueKey(r) === keys[1]);
                    if (recA && recB) {
                      const desaA = (recA.DESA || '').trim().toUpperCase();
                      const desaB = (recB.DESA || '').trim().toUpperCase();
                      const spanA = (recA.SPAN || '').trim().toUpperCase();
                      const spanB = (recB.SPAN || '').trim().toUpperCase();
                      if (desaA === desaB && spanA === spanB) {
                        setMergePair([recA, recB]);
                        setIsMergeModalOpen(true);
                        return;
                      }
                    }
                  }
                  setQuickPickerMode('MERGE');
                  setIsQuickPickerOpen(true);
                }}
                className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold rounded-xl transition-all shadow-md shadow-emerald-700/20 border border-emerald-500/30 flex items-center gap-1.5 cursor-pointer"
                title="Gabung 2 Bidang Tanah dan sesuaikan nomor urut n-1"
              >
                <GitMerge className="w-3.5 h-3.5 shrink-0" />
                <span>Gabung Bidang</span>
                {selectedRecordCodes.size === 2 && (
                  <span className="w-4 h-4 rounded-full bg-white text-emerald-800 text-[10px] font-black flex items-center justify-center leading-none">
                    2
                  </span>
                )}
              </button>

              {/* Tombol Pecah Bidang (Split) */}
              <button
                onClick={() => {
                  if (selectedRecordCodes.size === 1) {
                    const key = Array.from(selectedRecordCodes)[0];
                    const rec = records.find(r => getRecordUniqueKey(r) === key);
                    if (rec) {
                      setSplitTarget(rec);
                      setIsSplitModalOpen(true);
                      return;
                    }
                  }
                  setQuickPickerMode('SPLIT');
                  setIsQuickPickerOpen(true);
                }}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl transition-all shadow-md shadow-amber-600/20 border border-amber-500/30 flex items-center gap-1.5 cursor-pointer"
                title="Pecah 1 Bidang Tanah menjadi nomor-nomor berurutan"
              >
                <Scissors className="w-3.5 h-3.5 shrink-0" />
                <span>Pecah Bidang</span>
                {selectedRecordCodes.size === 1 && (
                  <span className="w-4 h-4 rounded-full bg-white text-amber-800 text-[10px] font-black flex items-center justify-center leading-none">
                    1
                  </span>
                )}
              </button>
            </div>

            {/* Grup Kanan: Cetak & Ekspor */}
            <div className="flex flex-wrap items-center gap-2 min-w-0 xl:justify-end">
              <button
                onClick={handlePrint}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl transition-all shadow-md border border-white/10 flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>Cetak / PDF</span>
              </button>
              <button
                onClick={handleExportExcel}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition-all shadow-md shadow-emerald-600/20 border border-emerald-400/30 flex items-center gap-1.5 cursor-pointer"
                title="Download Daftar Nominatif dalam bentuk Excel (.xlsx) dengan pemisahan baris per sel"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-white shrink-0" />
                <span>Download Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selectedRecordCodes.size === 0) {
                    alert('Centang minimal 1 bidang pada kolom PILIH di tabel terlebih dahulu untuk melakukan Download ZIP atau Push Batch Form Invent.');
                    return;
                  }
                  setIsBatchFormModalOpen(true);
                }}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition-all shadow-md border flex items-center gap-1.5 cursor-pointer ${
                  selectedRecordCodes.size > 0
                    ? 'bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white border-sky-400/40 shadow-sky-600/25'
                    : 'bg-slate-800 hover:bg-slate-700 text-sky-300 border-sky-500/30'
                }`}
                title="Download batch Form Invent (.zip) atau Push batch ke folder Google Drive masing-masing bidang yang dicentang"
              >
                <Archive className="w-3.5 h-3.5 shrink-0" />
                <span>Batch Form Invent</span>
                {selectedRecordCodes.size > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-white text-sky-900 text-[10px] font-black leading-none">
                    {selectedRecordCodes.size}
                  </span>
                )}
              </button>
              <button
                onClick={handleExportCSV}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl transition-all shadow-md border border-white/10 flex items-center gap-1.5 cursor-pointer"
                title="Download format CSV"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>CSV</span>
              </button>
            </div>
          </div>
        </div>

        {/* Quick Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
          {/* Filter Desa */}
          <div>
            <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-1 font-mono flex items-center justify-between">
              <span>1. PILIH DESA <span className="text-emerald-400">*</span></span>
              {selectedDesa && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDesa('');
                    setSelectedSpan('');
                  }}
                  className="text-amber-400 hover:text-amber-300 text-[10px] font-mono normal-case underline cursor-pointer"
                >
                  Ganti Desa
                </button>
              )}
            </label>
            <select
              value={selectedDesa}
              onChange={(e) => {
                setSelectedDesa(e.target.value);
                setSelectedSpan('');
              }}
              className={`w-full px-3 py-2 bg-slate-900 border rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-emerald-500 transition-all ${
                !selectedDesa 
                  ? 'border-amber-500/50 text-amber-200 bg-amber-950/20 shadow-sm shadow-amber-500/10' 
                  : 'border-emerald-500/40 text-emerald-300'
              }`}
            >
              <option value="">-- Silakan Pilih Desa Terlebih Dahulu --</option>
              {availableDesas.map(d => {
                const stat = desaStats.get(d);
                return (
                  <option key={d} value={d}>
                    {d} {stat ? `(${stat.count} Bidang)` : ''}
                  </option>
                );
              })}
              <option value="__ALL__">-- Tampilkan Semua Desa (Dapat Menyebabkan Lag) --</option>
            </select>
          </div>

          {/* Filter Span */}
          <div>
            <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-1 font-mono">
              2. FILTER SPAN DI DESA
            </label>
            <select
              value={selectedSpan}
              disabled={!selectedDesa}
              onChange={(e) => setSelectedSpan(e.target.value)}
              className={`w-full px-3 py-2 bg-slate-900 border rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-emerald-500 ${
                !selectedDesa 
                  ? 'border-white/5 text-slate-600 cursor-not-allowed bg-slate-950/40' 
                  : 'border-white/10 text-white'
              }`}
            >
              <option value="">Semua Span ({availableSpans.length} Span)</option>
              {availableSpans.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          {/* Search Bar */}
          <div>
            <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-1 font-mono">
              3. PENCARIAN CEPAT
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                disabled={!selectedDesa}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={selectedDesa ? "Cari Nama, NIK, No Bidang, NIB..." : "Pilih desa terlebih dahulu..."}
                className={`w-full pl-9 pr-3 py-2 bg-slate-900 border rounded-xl text-xs font-medium focus:outline-none focus:ring-1 focus:ring-emerald-500 ${
                  !selectedDesa 
                    ? 'border-white/5 text-slate-600 placeholder-slate-600 cursor-not-allowed bg-slate-950/40' 
                    : 'border-white/10 text-white placeholder-slate-500'
                }`}
              />
            </div>
          </div>
        </div>

        {/* Filter Summary Badge */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/5 text-xs">
          <div className="flex items-center gap-2">
            {!selectedDesa ? (
              <span className="px-2.5 py-1 bg-amber-500/10 text-amber-300 border border-amber-500/20 rounded-lg text-[11px] font-bold flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                Status: Silakan Pilih Desa Terlebih Dahulu ({availableDesas.length} Desa Tersedia)
              </span>
            ) : (
              <>
                <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 rounded-lg text-[11px] font-bold">
                  Desa: {selectedDesa === '__ALL__' ? 'Semua Desa' : selectedDesa}
                </span>
                <span className="px-2.5 py-1 bg-sky-500/10 text-sky-300 border border-sky-500/20 rounded-lg text-[11px] font-bold">
                  Total Bidang: {filteredRecords.length}
                </span>
                <span className="px-2.5 py-1 bg-purple-500/10 text-purple-300 border border-purple-500/20 rounded-lg text-[11px] font-bold">
                  Total Luas: {isBangkinangNominatif
                    ? totalLuas.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                    : Math.round(totalLuas * 100) / 100} m²
                </span>
              </>
            )}
          </div>

          {(selectedDesa || selectedSpan || searchQuery || onlyPendingPrintQueue) && (
            <button
              onClick={() => {
                setSelectedDesa('');
                setSelectedSpan('');
                setSearchQuery('');
                setOnlyPendingPrintQueue(false);
              }}
              className="text-slate-400 hover:text-white text-xs underline cursor-pointer"
            >
              Ganti / Reset Filter Desa
            </button>
          )}
        </div>

        {/* Antrean Cetak Form Invent dari Tim Lapangan -> Admin Kantor */}
        {(pendingPrintJobs.length > 0 || queueFeedbackMsg) && (
          <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-950/70 via-slate-900 to-sky-950/60 border border-emerald-500/35 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[11px] font-black">
                  <Send className="w-3 h-3" />
                  ANTREAN CETAK LAPANGAN: {pendingPrintJobs.length} BIDANG
                </span>
                {pendingPrintJobs.slice(0, 3).map((j) => (
                  <span
                    key={j.id}
                    className="px-2 py-0.5 rounded bg-slate-950/80 border border-white/10 text-[10px] font-mono text-slate-300"
                    title={`Diminta oleh ${j.requestedBy} pada ${j.requestedAt ? new Date(j.requestedAt).toLocaleString('id-ID') : '-'}`}
                  >
                    {j.desa} • {j.span} • No.{j.nobid} ({j.requestedBy})
                  </span>
                ))}
                {pendingPrintJobs.length > 3 && (
                  <span className="text-[10px] text-slate-400 font-mono">
                    +{pendingPrintJobs.length - 3} lainnya
                  </span>
                )}
              </div>
              {queueFeedbackMsg ? (
                <p className="text-[11px] text-emerald-300 font-semibold">{queueFeedbackMsg}</p>
              ) : (
                <p className="text-[11px] text-slate-400">
                  Tim lapangan mengajukan cetak Form Invent (agar Admin kantor memproses foto + citra COG penuh lewat Wi-Fi stabil tanpa PDF bolong).
                </p>
              )}
            </div>

            {pendingPrintJobs.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (onlyPendingPrintQueue) {
                      setOnlyPendingPrintQueue(false);
                    } else {
                      if (!selectedDesa) setSelectedDesa('__ALL__');
                      setSelectedSpan('');
                      setOnlyPendingPrintQueue(true);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                    onlyPendingPrintQueue
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-white/15'
                  }`}
                >
                  {onlyPendingPrintQueue ? 'Tampilkan Semua Baris' : `Filter Antrean (${pendingQueuedRecordsCount})`}
                </button>

                <button
                  type="button"
                  disabled={pendingQueuedRecordsCount === 0}
                  onClick={() => {
                    const matchedKeys = records
                      .filter((r) => pendingPrintKeySet.has(getRecordUniqueKey(r)))
                      .map((r) => getRecordUniqueKey(r));
                    if (matchedKeys.length === 0) return;
                    setSelectedRecordCodes(new Set(matchedKeys));
                    setIsBatchFormModalOpen(true);
                  }}
                  className="px-3.5 py-1.5 bg-gradient-to-r from-emerald-500 to-sky-500 hover:from-emerald-400 hover:to-sky-400 text-slate-950 text-xs font-black rounded-xl transition shadow-md cursor-pointer flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
                  title="Centang seluruh bidang dalam antrean & langsung buka Batch Form Invent (Download ZIP / Push Drive)"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Proses Batch Antrean ({pendingQueuedRecordsCount})</span>
                </button>

                {role === 'ADMIN' && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!activeProjectId) return;
                      if (!window.confirm(`Tandai seluruh ${pendingPrintJobs.length} antrean cetak sebagai SELESAI (sudah dicetak/di-push)?`)) return;
                      await markFormInventPrintCompleted(
                        activeProjectId,
                        pendingPrintJobs.map((j) => j.recordKey),
                        operatorName || 'Admin Kantor'
                      );
                      setOnlyPendingPrintQueue(false);
                      setQueueFeedbackMsg('Seluruh antrean cetak ditandai selesai.');
                    }}
                    className="px-2.5 py-1.5 bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[11px] font-bold rounded-xl border border-white/10 transition cursor-pointer flex items-center gap-1"
                    title="Kosongkan daftar antrean yang sudah selesai dicetak manual"
                  >
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Tandai Selesai</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* MAIN DAFTAR NOMINATIF SHEET CONTAINER */}
      <div id="printable-nominatif" className="glass-card rounded-2xl border border-white/10 shadow-2xl overflow-hidden">
        {/* OFFICIAL SPREADSHEET TITLE HEADER */}
        {isBangkinangNominatif ? (
          <div className="p-5 bg-slate-950 border-b border-white/10 space-y-3">
            <div className="text-center space-y-0.5">
              <h2 className="text-sm md:text-base font-black text-white tracking-wide uppercase font-sans">
                DAFTAR REKAP IDENTIFIKASI DAN INVENTARISASI RIGHT OF WAY
              </h2>
              <h3 className="text-xs md:text-sm font-extrabold text-emerald-400 font-sans tracking-wide uppercase">
                {resolveProjectTitleByDesa(
                  activeProjectName,
                  selectedDesa === '__ALL__' ? '' : selectedDesa,
                  activeProjectId
                ).title || activeProjectName.toUpperCase()}
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-1 text-xs font-semibold text-slate-200 max-w-6xl mx-auto pt-1">
              <div className="space-y-0.5">
                <div className="grid grid-cols-[120px_10px_1fr]">
                  <span className="text-slate-400">Kelurahan / Desa</span>
                  <span className="text-slate-400">:</span>
                  <span className="font-bold text-white uppercase">
                    {selectedDesa === '__ALL__' ? 'SEMUA DESA' : (selectedDesa || 'BELUM DIPILIH')}
                    {selectedSpan ? ` (SPAN: ${selectedSpan})` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-[120px_10px_1fr]">
                  <span className="text-slate-400">Kecamatan</span>
                  <span className="text-slate-400">:</span>
                  <span className="font-bold text-white uppercase">{activeKecamatan}</span>
                </div>
              </div>
              <div className="space-y-0.5 sm:justify-self-end sm:min-w-[280px]">
                <div className="grid grid-cols-[95px_10px_1fr]">
                  <span className="text-slate-400">Kabupaten</span>
                  <span className="text-slate-400">:</span>
                  <span className="font-bold text-white uppercase">{activeKabupaten}</span>
                </div>
                <div className="grid grid-cols-[95px_10px_1fr]">
                  <span className="text-slate-400">Provinsi</span>
                  <span className="text-slate-400">:</span>
                  <span className="font-bold text-white uppercase">{activeProvinsi}</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6 bg-slate-950 border-b border-white/10 text-center space-y-1">
            <h2 className="text-base md:text-lg font-black text-white tracking-wide uppercase font-sans">
              DAFTAR NOMINATIF INVENTARISASI TANAH, BANGUNAN, DAN/ATAU TANAMAN
            </h2>
            <h3 className="text-xs md:text-sm font-bold text-emerald-400 font-mono tracking-wider">
              {resolveProjectTitleByDesa(
                activeProjectName,
                selectedDesa === '__ALL__' ? '' : selectedDesa,
                activeProjectId
              ).title || activeProjectName.toUpperCase()}
            </h3>
            <p className="text-xs text-slate-300 font-semibold pt-1 font-mono">
              KABUPATEN: <strong className="text-white underline">{activeKabupaten}</strong> &nbsp; | &nbsp; 
              KECAMATAN: <strong className="text-white underline">{activeKecamatan}</strong> &nbsp; | &nbsp; 
              DESA: <strong className="text-emerald-300 underline">{selectedDesa === '__ALL__' ? 'SEMUA DESA' : (selectedDesa || 'BELUM DIPILIH')}</strong>
              {selectedSpan && (
                <span> &nbsp; | &nbsp; SPAN: <strong className="text-sky-300 underline">{selectedSpan}</strong></span>
              )}
            </p>
          </div>
        )}

        {/* VILLAGE SELECTOR (IF NO DESA CHOSEN) OR SCROLLABLE TABLE */}
        {!selectedDesa ? (
          <div className="p-8 md:p-12 bg-slate-950/70 border-t border-white/5 space-y-6">
            {/* Guide & Prompt Header */}
            <div className="text-center max-w-2xl mx-auto space-y-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-emerald-500/10 border border-emerald-500/20 rounded-full text-emerald-400 text-xs font-semibold">
                <Zap className="w-3.5 h-3.5 text-emerald-400" />
                Mode Cepat &amp; Bebas Lag (Per-Desa)
              </div>
              <h3 className="text-xl md:text-2xl font-black text-white tracking-tight">
                Pilih Desa untuk Membuka Daftar Nominatif
              </h3>
              <p className="text-xs md:text-sm text-slate-400 leading-relaxed">
                Untuk menjaga performa aplikasi tetap cepat dan lancar tanpa lag, data nominatif ditampilkan per wilayah desa. Silakan pilih salah satu desa di bawah ini:
              </p>
            </div>

            {/* Quick Search for Villages */}
            {availableDesas.length > 6 && (
              <div className="max-w-md mx-auto">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={desaSearch}
                    onChange={(e) => setDesaSearch(e.target.value)}
                    placeholder="Cari nama desa..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 font-medium"
                  />
                </div>
              </div>
            )}

            {/* Village Grid Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 pt-2">
              {availableDesas
                .filter(d => !desaSearch.trim() || d.toLowerCase().includes(desaSearch.toLowerCase().trim()))
                .map(desa => {
                  const stat = desaStats.get(desa);
                  return (
                    <div
                      key={desa}
                      onClick={() => {
                        setSelectedDesa(desa);
                        setSelectedSpan('');
                      }}
                      className="group relative p-4 bg-slate-900/80 hover:bg-slate-800/90 border border-white/10 hover:border-emerald-500/50 rounded-2xl transition-all duration-200 cursor-pointer shadow-lg hover:shadow-emerald-500/10 hover:-translate-y-0.5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <span className="text-[10px] font-bold text-slate-400 font-mono tracking-wider block">
                            DESA
                          </span>
                          <h4 className="text-sm font-black text-white group-hover:text-emerald-400 transition-colors">
                            {desa}
                          </h4>
                          {stat?.kecamatan && (
                            <p className="text-[11px] text-slate-400">
                              Kec. {stat.kecamatan}
                            </p>
                          )}
                        </div>
                        <div className="p-2 bg-emerald-500/10 text-emerald-400 rounded-xl border border-emerald-500/20 group-hover:scale-110 transition-transform">
                          <MapPin className="w-4 h-4" />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5 text-[11px]">
                        <div>
                          <span className="text-slate-500 block text-[10px]">Total Bidang</span>
                          <span className="font-bold text-white font-mono">{stat?.count || 0} Bidang</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block text-[10px]">Total Luas</span>
                          <span className="font-bold text-slate-200 font-mono">
                            {isBangkinangNominatif
                              ? (stat?.totalLuas || 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                              : Math.round(stat?.totalLuas || 0).toLocaleString('id-ID')} m²
                          </span>
                        </div>
                      </div>

                      <div className="pt-2 flex items-center justify-between text-xs text-emerald-400 font-semibold group-hover:text-emerald-300">
                        <span>Buka Data Nominatif</span>
                        <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                      </div>
                    </div>
                  );
                })}
            </div>

            {/* Option to load all if explicitly desired */}
            <div className="text-center pt-4 border-t border-white/5">
              <button
                type="button"
                onClick={() => setSelectedDesa('__ALL__')}
                className="text-xs text-slate-400 hover:text-slate-200 transition-colors underline cursor-pointer"
              >
                Atau klik di sini untuk menampilkan seluruh desa sekaligus ({records.length} total bidang) — Dapat menyebabkan lag
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            {/* Scroll within Scroll Control Bar & Freeze Columns Toggle */}
            <div className="px-4 py-2 bg-slate-900/90 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs no-print">
              <div className="flex items-center gap-2 text-slate-400">
                <span className="text-[11px] font-bold text-slate-300">Tampilan Tabel:</span>
                <span className="text-[10px] text-slate-400 font-mono">
                  {freezeColumns
                    ? 'Kolom 1 s/d Identitas Pemilik dibekukan saat geser ke kanan'
                    : 'Scroll bebas vertikal & horizontal di dalam tabel'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={toggleFreezeColumns}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                    freezeColumns
                      ? 'bg-sky-600/25 text-sky-200 border-sky-400/50 hover:bg-sky-600/35 shadow-sm shadow-sky-500/20'
                      : 'bg-slate-950/80 text-slate-400 border-white/10 hover:text-white'
                  }`}
                  title="Bekukan kolom PILIH, NO, SPAN, NO BIDANG, PIHAK BERHAK, hingga IDENTITAS PEMILIK saat scroll ke kanan"
                >
                  <Pin className={`w-3.5 h-3.5 ${freezeColumns ? 'text-sky-300' : 'text-slate-500'}`} />
                  <span>Freeze Kolom (1–Identitas): {freezeColumns ? 'ON' : 'OFF'}</span>
                </button>

                <div className="flex items-center gap-1.5 bg-slate-950/80 p-1 rounded-xl border border-white/10">
                  <button
                    type="button"
                    onClick={() => setTableHeightMode('compact')}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                      tableHeightMode === 'compact'
                        ? 'bg-emerald-500 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title="Tinggi Ringkas (400px)"
                  >
                    Ringkas (400px)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTableHeightMode('standard')}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                      tableHeightMode === 'standard'
                        ? 'bg-emerald-500 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title="Tinggi Standar (580px)"
                  >
                    Standar (580px)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTableHeightMode('tall')}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                      tableHeightMode === 'tall'
                        ? 'bg-emerald-500 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title="Layar Penuh"
                  >
                    Layar Penuh
                  </button>
                </div>
              </div>
            </div>

            <style>{`
              @media print {
                .nominatif-freeze-cell {
                  position: static !important;
                  left: auto !important;
                  box-shadow: none !important;
                }
              }
            `}</style>

            {/* SCROLLABLE TABLE */}
            <div className={`table-scroll-container overflow-auto border-t-0 border border-white/10 rounded-b-2xl scrollbar-thin scrollbar-thumb-slate-700 bg-slate-950/80 shadow-2xl ${
              tableHeightMode === 'compact'
                ? 'max-h-[400px]'
                : tableHeightMode === 'standard'
                ? 'max-h-[580px]'
                : 'max-h-[calc(100vh-220px)]'
            }`}>
            {isBangkinangNominatif ? (
              <table className={`w-full text-left text-xs min-w-[1920px] ${freezeColumns ? 'border-separate border-spacing-0' : 'border-collapse'}`}>
                <thead className="sticky top-0 z-20 shadow-lg">
                  {/* HEADER ROW 1 */}
                  <tr className="text-[10px] font-bold text-center font-sans">
                    <th
                      rowSpan={3}
                      style={getFreezeStyle(FREEZE_COLS_BK.pilih)}
                      className={`bk-header-cell py-2 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-12 text-center no-print bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950 ${
                        freezeColumns ? 'nominatif-freeze-cell z-30' : ''
                      }`}
                    >
                      <button
                        type="button"
                        onClick={toggleSelectAllFiltered}
                        className="inline-flex flex-col items-center justify-center gap-0.5 text-emerald-50 [html.light_&]:!text-slate-950 hover:opacity-80 transition cursor-pointer"
                        title={allFilteredSelected ? 'Batalkan centang semua bidang di daftar ini' : `Centang semua ${filteredRecords.length} bidang di daftar ini`}
                      >
                        {allFilteredSelected ? (
                          <CheckSquare className="w-4 h-4 text-emerald-300 [html.light_&]:!text-emerald-900" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                        <span className="text-[8px] leading-none">PILIH</span>
                      </button>
                    </th>
                    <th
                      rowSpan={3}
                      style={getFreezeStyle(FREEZE_COLS_BK.no)}
                      className={`bk-header-cell py-2 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-11 bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950 ${
                        freezeColumns ? 'nominatif-freeze-cell z-30' : ''
                      }`}
                    >
                      No
                    </th>
                    <th
                      rowSpan={3}
                      style={getFreezeStyle(FREEZE_COLS_BK.span)}
                      className={`bk-header-cell py-2 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[110px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950 ${
                        freezeColumns ? 'nominatif-freeze-cell z-30' : ''
                      }`}
                    >
                      Lokasi Tanah pada Span Tower
                    </th>
                    <th
                      rowSpan={3}
                      style={getFreezeStyle(FREEZE_COLS_BK.nobid)}
                      className={`bk-header-cell py-2 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[72px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950 ${
                        freezeColumns ? 'nominatif-freeze-cell z-30' : ''
                      }`}
                    >
                      Nomor Bidang
                    </th>
                    <th
                      rowSpan={3}
                      style={getFreezeStyle(FREEZE_COLS_BK.identitas)}
                      className={`bk-header-cell py-2 px-3 border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[310px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950 ${
                        freezeColumns
                          ? 'nominatif-freeze-cell z-30 border-r-2 border-r-sky-400/60 [html.light_&]:!border-r-slate-900 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.45)]'
                          : 'border-r border-slate-500/50 [html.light_&]:!border-slate-900'
                      }`}
                    >
                      Nama Anggota Masyarakat Calon Penerimaan Pembayaran Kompensasi
                    </th>
                    {/* Rincian Tanah */}
                    <th
                      colSpan={3}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Rincian Tanah
                    </th>
                    {/* Bangunan */}
                    <th
                      rowSpan={3}
                      className="bk-header-cell py-2 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[130px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Jenis Bangunan
                    </th>
                    <th
                      rowSpan={3}
                      className="bk-header-cell py-2 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[86px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Luas Bangunan (m2)
                    </th>
                    {/* Rincian Tanaman */}
                    <th
                      colSpan={7}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Rincian Tanaman
                    </th>
                    {/* Tanda Tangan */}
                    <th
                      rowSpan={3}
                      className="bk-header-cell py-2 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[110px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Tanda Tangan
                    </th>
                    {/* AKSI (Dipertahankan di kolom kanan) */}
                    <th
                      rowSpan={3}
                      className="py-2 px-2 border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[165px] no-print bg-slate-900 text-slate-200 [html.light_&]:!bg-slate-200 [html.light_&]:!text-slate-900 font-mono uppercase"
                    >
                      AKSI
                    </th>
                  </tr>

                  {/* HEADER ROW 2 */}
                  <tr className="text-[10px] font-bold text-center font-sans">
                    <th
                      rowSpan={2}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[92px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Jenis Tanah
                    </th>
                    <th
                      rowSpan={2}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[86px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Luas Tanah (m2)
                    </th>
                    <th
                      rowSpan={2}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[180px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Jenis Bukti Kepemilikan
                    </th>
                    <th
                      rowSpan={2}
                      className="bk-header-cell py-1.5 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 min-w-[140px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Jenis Tanaman
                    </th>
                    <th
                      colSpan={6}
                      className="bk-header-cell py-1 px-2 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950"
                    >
                      Jumlah Berdasarkan Kategori Tanaman
                    </th>
                  </tr>

                  {/* HEADER ROW 3 */}
                  <tr className="text-[9.5px] font-bold text-center font-sans">
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[68px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Produktif
                    </th>
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[84px] leading-tight bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Tidak Produktif
                    </th>
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[56px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Besar
                    </th>
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[58px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Sedang
                    </th>
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[52px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Kecil
                    </th>
                    <th className="bk-header-cell py-1.5 px-1.5 border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 w-[60px] bg-[#2f4b26] text-emerald-50 [html.light_&]:!bg-[#A9D08E] [html.light_&]:!text-slate-950">
                      Jumlah
                    </th>
                  </tr>
                </thead>

                <tbody className="font-sans">
                  {filteredRecords.length === 0 ? (
                    <tr>
                      <td colSpan={19} className="py-12 text-center text-slate-400 space-y-2">
                        <FileSpreadsheet className="w-8 h-8 text-slate-600 mx-auto" />
                        <p className="text-sm font-semibold text-slate-300">Belum ada data nominatif yang sesuai filter</p>
                        <p className="text-xs text-slate-500">Silakan ubah filter Desa/Span atau masukkan data bidang baru melalui menu Input Lahan.</p>
                      </td>
                    </tr>
                  ) : (
                    filteredRecords.flatMap((r, idx) => {
                      const idRows = parseBangkinangOwnerIdentity(r);
                      const buktiLines = getBangkinangBuktiLines(r);
                      const activePlants = getActivePlants(r);
                      const activeBuildings = getActiveBuildings(r);
                      const activeRows = Math.max(activePlants.length, activeBuildings.length);
                      const dataSubRows = Math.max(1, activeRows);
                      const hasExtraSpacerRow = activeRows > 0 && activeRows < 8;
                      const totalParcelRows = dataSubRows + (hasExtraSpacerRow ? 1 : 0) + 1; // +optional auto spacer +1 thin "Jumlah" row

                      let totalPlantsParcel = 0;
                      activePlants.forEach(p => {
                        totalPlantsParcel += getBangkinangPlantCounts(p).jumlah;
                      });

                      const isRowSelected = selectedRecordCodes.has(getRecordUniqueKey(r));
                      const frozenBgClass = isRowSelected
                        ? 'bg-[#08241d] [html.light_&]:bg-emerald-50'
                        : 'bg-slate-950 [html.light_&]:bg-white';
                      const frozenCellClass = freezeColumns
                        ? `nominatif-freeze-cell z-10 ${frozenBgClass}`
                        : '';

                      const parcelRows: React.ReactNode[] = [];

                      for (let sIdx = 0; sIdx < dataSubRows; sIdx++) {
                        const isFirstSub = sIdx === 0;
                        const currentBuilding = activeBuildings[sIdx] || null;
                        const currentPlant = activePlants[sIdx] || null;
                        const pCounts = currentPlant ? getBangkinangPlantCounts(currentPlant) : null;

                        parcelRows.push(
                          <tr
                            key={`bk-nom-${idx}-sub-${sIdx}`}
                            style={hasExtraSpacerRow ? { height: '18px' } : undefined}
                            className={`text-[11px] hover:bg-white/5 [html.light_&]:hover:bg-slate-50 transition-colors ${
                              isRowSelected ? 'bg-emerald-950/20 [html.light_&]:bg-emerald-50/70' : ''
                            }`}
                          >
                            {isFirstSub && (
                              <>
                                {/* PILIH */}
                                <td
                                  rowSpan={totalParcelRows}
                                  style={getFreezeStyle(FREEZE_COLS_BK.pilih)}
                                  className={`py-2 px-1.5 text-center border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 align-top no-print ${frozenCellClass}`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => toggleSelectRecord(r)}
                                    className={`p-1 rounded-md transition-all cursor-pointer inline-flex items-center justify-center ${
                                      isRowSelected
                                        ? 'text-emerald-300 bg-emerald-500/20 ring-1 ring-emerald-500/50 scale-105'
                                        : 'text-slate-500 hover:text-slate-200 hover:bg-white/5'
                                    }`}
                                    title={
                                      isRowSelected
                                        ? 'Batalkan pilihan bidang ini'
                                        : 'Pilih bidang ini untuk Batch Form Invent, digabung, atau dipecah'
                                    }
                                  >
                                    {isRowSelected ? (
                                      <CheckSquare className="w-4 h-4 text-emerald-400" />
                                    ) : (
                                      <Square className="w-4 h-4" />
                                    )}
                                  </button>
                                </td>

                                {/* No */}
                                <td
                                  rowSpan={totalParcelRows}
                                  style={getFreezeStyle(FREEZE_COLS_BK.no)}
                                  className={`py-2 px-1.5 text-center border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 font-mono text-slate-200 [html.light_&]:!text-slate-950 font-semibold align-top ${frozenCellClass}`}
                                >
                                  {idx + 1}
                                </td>

                                {/* Lokasi Tanah pada Span Tower */}
                                <td
                                  rowSpan={totalParcelRows}
                                  style={getFreezeStyle(FREEZE_COLS_BK.span)}
                                  className={`py-2 px-2 text-center border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 font-mono font-bold text-sky-300 [html.light_&]:!text-slate-950 align-top break-words ${frozenCellClass}`}
                                >
                                  {r.SPAN || '-'}
                                </td>

                                {/* Nomor Bidang */}
                                <td
                                  rowSpan={totalParcelRows}
                                  style={getFreezeStyle(FREEZE_COLS_BK.nobid)}
                                  className={`py-2 px-1.5 text-center border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 align-top ${frozenCellClass}`}
                                >
                                  <div className="flex flex-col items-center gap-1">
                                    <span className="font-mono font-bold text-white [html.light_&]:!text-slate-950">
                                      {r.NOBID || '-'}
                                    </span>
                                    {r.KETERANGAN?.includes('Penggabungan Bidang') && (
                                      <span className="px-1 py-0.5 rounded text-[8px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 whitespace-nowrap no-print" title={r.KETERANGAN}>
                                        GABUNG
                                      </span>
                                    )}
                                    {r.KETERANGAN?.includes('pecahan') && (
                                      <span className="px-1 py-0.5 rounded text-[8px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 whitespace-nowrap no-print" title={r.KETERANGAN}>
                                        PECAH
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* Nama Anggota Masyarakat Calon Penerimaan Pembayaran Kompensasi */}
                                <td
                                  rowSpan={totalParcelRows}
                                  style={getFreezeStyle(FREEZE_COLS_BK.identitas)}
                                  className={`py-2 px-2.5 border-b border-slate-500/40 [html.light_&]:!border-slate-900 align-top ${
                                    freezeColumns
                                      ? `${frozenCellClass} border-r-2 border-r-sky-400/60 [html.light_&]:!border-r-slate-900 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.45)]`
                                      : 'border-r border-slate-500/40 [html.light_&]:!border-slate-900'
                                  }`}
                                >
                                  <div className="space-y-0.5 leading-snug text-[10.5px]">
                                    {idRows.map((item, iIdx) => (
                                      <div key={iIdx} className="grid grid-cols-[106px_10px_1fr] items-start">
                                        <span className="text-slate-400 [html.light_&]:!text-slate-700 font-medium whitespace-nowrap select-text">
                                          {item.label}
                                        </span>
                                        <span
                                          aria-hidden="true"
                                          className="text-slate-500 [html.light_&]:!text-slate-700 text-center select-none before:content-[':']"
                                        />
                                        <span className={`break-words select-text ${
                                          iIdx === 0
                                            ? 'font-bold text-white [html.light_&]:!text-slate-950'
                                            : 'text-slate-200 [html.light_&]:!text-slate-900 font-medium'
                                        }`}>
                                          {item.value}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </td>

                                {/* Rincian Tanah: Jenis Tanah */}
                                <td
                                  rowSpan={totalParcelRows}
                                  className="py-2 px-2 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-semibold text-slate-200 [html.light_&]:!text-slate-950 uppercase align-top"
                                >
                                  {r.PENUTUP_LAHAN || '-'}
                                </td>

                                {/* Rincian Tanah: Luas Tanah (m2) */}
                                <td
                                  rowSpan={totalParcelRows}
                                  className="py-2 px-2 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-bold text-emerald-400 [html.light_&]:!text-slate-950 align-top"
                                >
                                  {formatBangkinangLuas(r.LUAS)}
                                </td>

                                {/* Rincian Tanah: Jenis Bukti Kepemilikan */}
                                <td
                                  rowSpan={totalParcelRows}
                                  className="py-2 px-2 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 text-center align-top select-text"
                                >
                                  <div className="space-y-1 leading-snug">
                                    {buktiLines.map((line, bIdx) => (
                                      <div
                                        key={bIdx}
                                        className={
                                          bIdx === 0
                                            ? 'font-bold text-amber-300 [html.light_&]:!text-slate-950 text-[11px] break-words'
                                            : bIdx === 1
                                            ? 'text-[10.5px] text-slate-200 [html.light_&]:!text-slate-900 font-mono font-semibold break-words'
                                            : 'text-[10.5px] text-slate-300 [html.light_&]:!text-slate-800 font-medium break-words'
                                        }
                                      >
                                        {line}
                                      </div>
                                    ))}
                                  </div>
                                </td>
                              </>
                            )}

                            {/* Jenis Bangunan */}
                            <td className="py-0.5 px-2 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-slate-200 [html.light_&]:!text-slate-950 align-top uppercase leading-tight">
                              {currentBuilding ? getBangkinangBuildingLabel(currentBuilding) : '\u00A0'}
                            </td>

                            {/* Luas Bangunan (m2) */}
                            <td className="py-0.5 px-2 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono text-sky-300 [html.light_&]:!text-slate-950 align-top leading-tight">
                              {currentBuilding?.luas
                                ? (/^-?\d+(?:[.,]\d+)?$/.test(String(currentBuilding.luas).trim())
                                    ? formatBangkinangLuas(currentBuilding.luas)
                                    : currentBuilding.luas)
                                : ''}
                            </td>

                            {/* Rincian Tanaman: Jenis Tanaman */}
                            <td className="py-0.5 px-2 border-r border-slate-500/40 [html.light_&]:!border-slate-900 uppercase font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {currentPlant?.jenis ? currentPlant.jenis.toUpperCase() : ''}
                            </td>

                            {/* Produktif */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.produktif > 0 ? pCounts.produktif : ''}
                            </td>

                            {/* Tidak Produktif */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.tidakProduktif > 0 ? pCounts.tidakProduktif : ''}
                            </td>

                            {/* Besar */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.besar > 0 ? pCounts.besar : ''}
                            </td>

                            {/* Sedang */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.sedang > 0 ? pCounts.sedang : ''}
                            </td>

                            {/* Kecil */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-white [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.kecil > 0 ? pCounts.kecil : ''}
                            </td>

                            {/* Jumlah (baris tanaman) */}
                            <td className="py-0.5 px-1.5 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-center font-mono font-semibold text-emerald-300 [html.light_&]:!text-slate-950 align-top leading-tight">
                              {pCounts && pCounts.jumlah > 0 ? pCounts.jumlah : ''}
                            </td>

                            {isFirstSub && (
                              <>
                                {/* Tanda Tangan */}
                                <td
                                  rowSpan={totalParcelRows}
                                  className="py-2 px-2 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900 align-bottom text-center text-[10px] text-slate-600"
                                />

                                {/* AKSI (Semua menu edit/shortcut di kolom kanan dipertahankan) */}
                                <td
                                  rowSpan={totalParcelRows}
                                  className="py-2.5 px-2 border-b border-slate-500/40 [html.light_&]:!border-slate-900 text-center no-print align-top"
                                >
                                  <div className="flex items-center justify-center gap-1 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => setRecordForFormPdf(r)}
                                      className="px-2 py-1.5 bg-sky-500/20 hover:bg-sky-500 text-sky-300 hover:text-slate-950 font-extrabold rounded-lg transition-all cursor-pointer border border-sky-500/35 flex items-center gap-1 text-[10px]"
                                      title={`Cetak / Ekspor Form Inventarisasi PDF untuk Bidang No. ${r.NOBID} (${r.NAMA || '-'})`}
                                    >
                                      <FileDown className="w-3.5 h-3.5" />
                                      <span>Form</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSplitTarget(r);
                                        setIsSplitModalOpen(true);
                                      }}
                                      className="p-1.5 bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white rounded-lg transition-all cursor-pointer border border-amber-500/30"
                                      title={`Pecah Bidang No. ${r.NOBID} (Split)`}
                                    >
                                      <Scissors className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleQuickMergeClick(r)}
                                      className={`p-1.5 rounded-lg transition-all cursor-pointer border ${
                                        isRowSelected
                                          ? 'bg-emerald-600 text-white border-emerald-400 ring-2 ring-emerald-500/50'
                                          : 'bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border-emerald-500/30'
                                      }`}
                                      title={
                                        isRowSelected
                                          ? `Bidang No. ${r.NOBID} sedang dipilih. Klik bidang lain untuk digabung.`
                                          : `Pilih Bidang No. ${r.NOBID} untuk digabung`
                                      }
                                    >
                                      <GitMerge className="w-3.5 h-3.5" />
                                    </button>
                                    {onNavigateToInput && (
                                      <button
                                        onClick={() => onNavigateToInput(r)}
                                        className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg transition-all cursor-pointer border border-white/10"
                                        title="Edit Data Bidang Ini"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    <button
                                      onClick={() => setSelectedRecordDetail(r)}
                                      className="p-1.5 bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 font-bold rounded-lg transition-all cursor-pointer border border-amber-500/30"
                                      title="Lihat Detil Modal"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    {role === 'ADMIN' && (
                                      <button
                                        type="button"
                                        onClick={() => setRecordToDelete(r)}
                                        className="p-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded-lg transition-all cursor-pointer border border-rose-500/30"
                                        title={`Hapus Bidang No. ${r.NOBID} (Khusus Admin)`}
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      }

                      // Auto-height spacer row to absorb leftover vertical space from rowSpan Identity cell
                      // so the "Jumlah" row below ALWAYS stays uniformly compact (font height + 2px).
                      if (hasExtraSpacerRow) {
                        parcelRows.push(
                          <tr
                            key={`bk-nom-${idx}-spacer`}
                            className={isRowSelected ? 'bg-emerald-950/20 [html.light_&]:bg-emerald-50/70' : ''}
                          >
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900 text-[1px] select-none">&nbsp;</td>
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                            <td className="p-0 border-r border-slate-500/40 [html.light_&]:!border-slate-900" />
                          </tr>
                        );
                      }

                      // Bottom summary row ("Jumlah") inside Rincian Tanaman — locked uniform compact height (~font + 2px)
                      parcelRows.push(
                        <tr
                          key={`bk-nom-${idx}-jumlah`}
                          style={{ height: '14px' }}
                          className={`text-[10.5px] leading-[12px] ${
                            isRowSelected ? 'bg-emerald-950/20 [html.light_&]:bg-emerald-50/70' : ''
                          }`}
                        >
                          <td
                            style={{ height: '14px' }}
                            className="p-0 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900"
                          />
                          <td
                            style={{ height: '14px' }}
                            className="p-0 border-r border-b border-slate-500/40 [html.light_&]:!border-slate-900"
                          />
                          <td
                            colSpan={6}
                            style={{ height: '14px' }}
                            className="py-[1px] px-2 border-t border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 text-center font-bold leading-[12px] text-slate-200 [html.light_&]:!text-slate-950 bg-slate-900/40 [html.light_&]:!bg-slate-50"
                          >
                            Jumlah
                          </td>
                          <td
                            style={{ height: '14px' }}
                            className="py-[1px] px-1.5 border-t border-r border-b border-slate-500/50 [html.light_&]:!border-slate-900 text-center font-mono font-bold leading-[12px] text-emerald-300 [html.light_&]:!text-slate-950 bg-slate-900/40 [html.light_&]:!bg-slate-50"
                          >
                            {totalPlantsParcel}
                          </td>
                        </tr>
                      );

                      // Cyan-blue horizontal divider bar (#00B0F0) whenever Span changes
                      const nextRec = filteredRecords[idx + 1];
                      if (
                        nextRec &&
                        (nextRec.SPAN || '').trim().toUpperCase() !== (r.SPAN || '').trim().toUpperCase()
                      ) {
                        parcelRows.push(
                          <tr key={`bk-span-sep-${idx}`} className="bk-span-sep bg-[#00B0F0] h-2.5">
                            <td colSpan={19} className="p-0 h-2.5 bg-[#00B0F0] border-y border-slate-900" />
                          </tr>
                        );
                      }

                      return parcelRows;
                    })
                  )}
                </tbody>
              </table>
            ) : (
            <table className={`w-full text-left text-xs min-w-[2200px] ${freezeColumns ? 'border-separate border-spacing-0' : 'border-collapse'}`}>
            <thead className="sticky top-0 z-20 bg-slate-900 border-b border-white/10 shadow-lg">
              {/* HEADER ROW 1 */}
              <tr className="bg-slate-900 border-b border-white/10 text-[10px] font-black uppercase text-slate-300 text-center font-mono tracking-wider">
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.pilih)}
                  className={`py-2.5 px-2 border-r border-b border-white/10 w-12 text-center no-print ${
                    freezeColumns ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={toggleSelectAllFiltered}
                    className="inline-flex flex-col items-center justify-center gap-0.5 text-slate-300 hover:text-emerald-300 transition cursor-pointer"
                    title={allFilteredSelected ? 'Batalkan centang semua bidang di daftar ini' : `Centang semua ${filteredRecords.length} bidang di daftar ini`}
                  >
                    {allFilteredSelected ? (
                      <CheckSquare className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Square className="w-4 h-4" />
                    )}
                    <span className="text-[8px] leading-none">PILIH</span>
                  </button>
                </th>
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.no)}
                  className={`py-2.5 px-2 border-r border-b border-white/10 w-10 ${
                    freezeColumns ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100' : ''
                  }`}
                >
                  NO
                </th>
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.span)}
                  className={`py-2.5 px-2 border-r border-b border-white/10 min-w-[100px] ${
                    freezeColumns ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100' : ''
                  }`}
                >
                  SPAN
                </th>
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.nobid)}
                  className={`py-2.5 px-2 border-r border-b border-white/10 w-14 ${
                    freezeColumns ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100' : ''
                  }`}
                >
                  NO BIDANG
                </th>
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.pihak)}
                  className={`py-2.5 px-2 border-r border-b border-white/10 min-w-[120px] ${
                    freezeColumns ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100' : ''
                  }`}
                >
                  PIHAK YANG BERHAK ATAS TANAH
                </th>
                <th
                  rowSpan={2}
                  style={getFreezeStyle(FREEZE_COLS.identitas)}
                  className={`py-2.5 px-3 border-b border-white/10 min-w-[220px] ${
                    freezeColumns
                      ? 'nominatif-freeze-cell z-30 bg-slate-900 [html.light_&]:bg-slate-100 border-r-2 border-r-sky-500/50 [html.light_&]:border-r-slate-400 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.45)]'
                      : 'border-r border-white/10'
                  }`}
                >
                  IDENTITAS PEMILIK
                </th>
                <th rowSpan={2} className="py-2.5 px-3 border-r border-white/10 min-w-[200px]">BUKTI PENGUASAAN / KEPEMILIKAN</th>
                
                {/* TANAH GROUP */}
                <th colSpan={3} className="py-1 px-2 border-r border-white/10 bg-emerald-950/40 text-emerald-300">TANAH</th>
                
                {/* BANGUNAN GROUP */}
                <th colSpan={3} className="py-1 px-2 border-r border-white/10 bg-sky-950/40 text-sky-300">BANGUNAN</th>
                
                {/* TANAMAN GROUP */}
                <th colSpan={7} className="py-1 px-2 border-r border-white/10 bg-amber-950/40 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-200">TANAMAN</th>

                <th rowSpan={2} className="py-2.5 px-2 border-r border-white/10 min-w-[90px]">PERALIHAN HAK</th>
                <th rowSpan={2} className="py-2.5 px-2 border-r border-white/10 min-w-[90px]">PROGRES</th>
                <th rowSpan={2} className="py-2.5 px-2 border-r border-white/10 min-w-[90px]">KONFIRMASI BPN</th>
                <th rowSpan={2} className="py-2.5 px-2 border-r border-white/10 min-w-[90px]">UPLOAD TRABAS</th>
                <th rowSpan={2} className="py-2.5 px-2 border-r border-white/10 min-w-[120px]">KEKURANGAN BERKAS</th>
                <th rowSpan={2} className="py-2.5 px-3 border-r border-white/10 min-w-[160px]">KETERANGAN</th>
                <th rowSpan={2} className="py-2.5 px-2 min-w-[165px] no-print">AKSI</th>
              </tr>

              {/* HEADER ROW 2 (SUB-HEADERS) */}
              <tr className="bg-slate-900/95 border-b border-white/10 text-[9px] font-black uppercase text-slate-400 text-center font-mono">
                {/* TANAH */}
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[110px] bg-emerald-950/20">PENUTUP LAHAN</th>
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[110px] bg-emerald-950/20">STATUS</th>
                <th className="py-1.5 px-2 border-r border-white/10 w-20 bg-emerald-950/20">LUAS (M²)</th>

                {/* BANGUNAN */}
                <th className="py-1.5 px-2 border-r border-white/10 w-20 bg-sky-950/20">LUAS (M²)</th>
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[100px] bg-sky-950/20">BENTUK</th>
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[100px] bg-sky-950/20">JENIS</th>

                {/* TANAMAN */}
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[130px] bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">JENIS TANAMAN</th>
                <th className="py-1.5 px-1 border-r border-white/10 w-16 bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">BELUM MGH.</th>
                <th className="py-1.5 px-1 border-r border-white/10 w-16 bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">SUDAH MGH.</th>
                <th className="py-1.5 px-1 border-r border-white/10 w-12 bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">KECIL</th>
                <th className="py-1.5 px-1 border-r border-white/10 w-12 bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">SEDANG</th>
                <th className="py-1.5 px-1 border-r border-white/10 w-12 bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">BESAR</th>
                <th className="py-1.5 px-2 border-r border-white/10 min-w-[140px] bg-amber-950/20 text-white [html.light_&]:!text-slate-900 [html.light_&]:!bg-slate-100">KET. TANAMAN</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-white/5 font-sans">
              {filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={27} className="py-12 text-center text-slate-400 space-y-2">
                    <FileSpreadsheet className="w-8 h-8 text-slate-600 mx-auto" />
                    <p className="text-sm font-semibold text-slate-300">Belum ada data nominatif yang sesuai filter</p>
                    <p className="text-xs text-slate-500">Silakan ubah filter Desa/Span atau masukkan data bidang baru melalui menu Input Lahan.</p>
                  </td>
                </tr>
              ) : (
                filteredRecords.flatMap((r, idx) => {
                  const identitasLines = getIdentitasLines(r);
                  const buktiLines = getBuktiPenguasaanLines(r);
                  const activePlants = getActivePlants(r);
                  const activeBuildings = getActiveBuildings(r);
                  const plantsList = activePlants.length > 0 ? activePlants : null;
                  const buildingsList = activeBuildings.length > 0 ? activeBuildings : null;
                  const subRowsCount = Math.max(
                    1,
                    plantsList?.length || 0,
                    buildingsList?.length || 0
                  );

                  const subRows = [];

                  for (let sIdx = 0; sIdx < subRowsCount; sIdx++) {
                    const isFirstSub = sIdx === 0;
                    const currentPlant = plantsList ? plantsList[sIdx] : null;
                    const currentBuilding = buildingsList ? buildingsList[sIdx] : null;
                    const valBelum = currentPlant ? (parseInt(currentPlant.belum_menghasilkan || '0') || 0) : 0;
                    const valSudah = currentPlant ? (parseInt(currentPlant.sudah_menghasilkan || '0') || 0) : 0;
                    const valKecil = currentPlant ? (parseInt(currentPlant.kecil || '0') || 0) : 0;
                    const valSedang = currentPlant ? (parseInt(currentPlant.sedang || '0') || 0) : 0;
                    const valBesar = currentPlant ? (parseInt(currentPlant.besar || '0') || 0) : 0;

                    subRows.push(
                      <tr 
                        key={`nom-rec-${idx}-sub-${sIdx}`} 
                        className={`hover:bg-white/5 transition-all text-xs ${!isFirstSub ? 'bg-slate-900/30' : ''} ${
                          isFirstSub ? 'border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900' : ''
                        } ${
                          sIdx === subRowsCount - 1
                            ? 'border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900'
                            : 'border-b border-white/10'
                        } ${
                          selectedRecordCodes.has(getRecordUniqueKey(r)) ? 'bg-emerald-950/20' : ''
                        }`}
                      >
                        {/* MAIN PARCEL COLUMNS (RowSpan for first sub-row) */}
                        {isFirstSub && (() => {
                          const isRowSelected = selectedRecordCodes.has(getRecordUniqueKey(r));
                          const frozenBgClass = isRowSelected
                            ? 'bg-[#08241d] [html.light_&]:bg-emerald-50'
                            : 'bg-slate-950 [html.light_&]:bg-white';
                          const frozenCellClass = freezeColumns
                            ? `nominatif-freeze-cell z-10 ${frozenBgClass}`
                            : '';

                          return (
                          <>
                            {/* CHECKBOX PILIH UNTUK BATCH FORM INVENT & MUTASI (PECAH / GABUNG) */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.pilih)}
                              className={`py-2.5 px-2 text-center border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 align-top no-print ${frozenCellClass}`}
                            >
                              <button
                                type="button"
                                onClick={() => toggleSelectRecord(r)}
                                className={`p-1 rounded-md transition-all cursor-pointer inline-flex items-center justify-center ${
                                  isRowSelected
                                    ? 'text-emerald-300 bg-emerald-500/20 ring-1 ring-emerald-500/50 scale-105'
                                    : 'text-slate-600 hover:text-slate-300 hover:bg-white/5'
                                }`}
                                title={
                                  isRowSelected
                                    ? 'Batalkan pilihan bidang ini'
                                    : 'Pilih bidang ini untuk Batch Form Invent, digabung, atau dipecah'
                                }
                              >
                                {isRowSelected ? (
                                  <CheckSquare className="w-4 h-4 text-emerald-400" />
                                ) : (
                                  <Square className="w-4 h-4" />
                                )}
                              </button>
                            </td>

                            {/* NO */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.no)}
                              className={`py-2.5 px-2 text-center border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-mono text-slate-300 font-bold align-top ${frozenCellClass}`}
                            >
                              {idx + 1}
                            </td>

                            {/* SPAN */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.span)}
                              className={`py-2.5 px-2 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-mono font-bold text-sky-300 text-center align-top break-words ${frozenCellClass}`}
                            >
                              {r.SPAN || '-'}
                            </td>

                            {/* NO BIDANG DENGAN BADGE MUTASI */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.nobid)}
                              className={`py-2.5 px-2 text-center border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 align-top ${frozenCellClass}`}
                            >
                              <div className="flex flex-col items-center gap-1">
                                <span className="px-1.5 py-0.5 bg-slate-900 border border-white/10 rounded font-mono font-bold text-white">
                                  {r.NOBID || '-'}
                                </span>
                                {r.KETERANGAN?.includes('Penggabungan Bidang') && (
                                  <span className="px-1.5 py-0.5 rounded text-[8px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 whitespace-nowrap" title={r.KETERANGAN}>
                                    GABUNG
                                  </span>
                                )}
                                {r.KETERANGAN?.includes('pecahan') && (
                                  <span className="px-1.5 py-0.5 rounded text-[8px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 whitespace-nowrap" title={r.KETERANGAN}>
                                    PECAH
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* PIHAK YANG BERHAK ATAS TANAH */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.pihak)}
                              className={`py-2.5 px-2 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-bold text-slate-200 text-center text-[11px] align-top ${frozenCellClass}`}
                            >
                              <span className={`px-2 py-1 rounded text-[10px] font-mono block break-words ${
                                (r.STATUS_KEPEMILIKAN || '').includes('TKD') || (r.STATUS_KEPEMILIKAN || '').includes('PEMDES')
                                  ? 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
                                  : 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                              }`}>
                                {r.STATUS_KEPEMILIKAN || 'PEMILIK DIKETAHUI'}
                              </span>
                            </td>

                            {/* IDENTITAS PEMILIK: Dalam 1 kontainer <td rowSpan> agar saat diblok/copy di web tidak menyeleksi kolom sebelah */}
                            <td
                              rowSpan={subRowsCount}
                              style={getFreezeStyle(FREEZE_COLS.identitas)}
                              className={`p-0 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 align-top uppercase select-text ${
                                freezeColumns
                                  ? `${frozenCellClass} border-r-2 border-r-sky-500/50 [html.light_&]:border-r-slate-400 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.45)]`
                                  : 'border-r border-white/10'
                              }`}
                            >
                              <div className="divide-y divide-white/10">
                                {identitasLines.map((line, lIdx) => (
                                  <div
                                    key={lIdx}
                                    className={`py-1.5 px-3 break-words ${
                                      lIdx === 0
                                        ? 'font-bold text-white text-xs'
                                        : 'text-[11px] text-slate-300 font-medium'
                                    }`}
                                  >
                                    {line}
                                  </div>
                                ))}
                              </div>
                            </td>

                            {/* BUKTI PENGUASAAN / KEPEMILIKAN: Dalam 1 kontainer <td rowSpan> agar saat diblok/copy di web tidak menyeleksi kolom sebelah */}
                            <td rowSpan={subRowsCount} className="p-0 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 align-top select-text">
                              <div className="divide-y divide-white/10">
                                {buktiLines.map((line, lIdx) => (
                                  <div
                                    key={lIdx}
                                    className={`py-1.5 px-3 ${
                                      lIdx === 0
                                        ? 'text-[10px] font-extrabold uppercase text-amber-400 font-mono'
                                        : lIdx === 1
                                        ? 'text-xs font-mono font-bold text-white'
                                        : 'text-[11px] text-slate-300 font-medium'
                                    }`}
                                  >
                                    {line}
                                  </div>
                                ))}
                              </div>
                            </td>

                            {/* TANAH: PENUTUP LAHAN */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-semibold text-slate-200 uppercase align-top">
                              {r.PENUTUP_LAHAN || '-'}
                            </td>

                            {/* TANAH: STATUS */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-mono text-[10px] text-slate-300 uppercase align-top">
                              {r.STATUS_PENUTUP_LAHAN || r.STATUS_KEPEMILIKAN || 'TANAH MASYARAKAT'}
                            </td>

                            {/* TANAH: LUAS (M2) */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-t-2 border-t-slate-400/70 [html.light_&]:!border-t-slate-900 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-mono font-black text-emerald-400 text-right align-top">
                              {r.LUAS ? `${r.LUAS} M²` : '0 M²'}
                            </td>
                          </>
                          );
                        })()}

                        {/* BANGUNAN: LUAS (M2) */}
                        <td className="py-2 px-2 border-r border-white/10 font-mono font-bold text-sky-300 text-right align-middle">
                          {currentBuilding?.luas ? `${currentBuilding.luas} M²` : '-'}
                        </td>

                        {/* BANGUNAN: BENTUK */}
                        <td className="py-2 px-2 border-r border-white/10 text-slate-300 align-middle">
                          {currentBuilding?.bentuk || '-'}
                        </td>

                        {/* BANGUNAN: JENIS */}
                        <td className="py-2 px-2 border-r border-white/10 text-slate-300 align-middle">
                          {currentBuilding?.jenis || '-'}
                        </td>

                        {/* TANAMAN: JENIS TANAMAN */}
                        <td className={`py-2 px-2 border-r border-white/10 uppercase text-[11px] align-middle ${
                          currentPlant?.jenis 
                            ? 'text-white [html.light_&]:!text-slate-900 font-bold' 
                            : 'text-slate-500 [html.light_&]:!text-slate-400 font-normal'
                        }`}>
                          {currentPlant?.jenis || '-'}
                        </td>

                        {/* TANAMAN: BELUM MENGHASILKAN */}
                        <td className={`py-2 px-1 border-r border-white/10 text-center font-mono align-middle ${
                          valBelum > 0 
                            ? 'font-bold text-white [html.light_&]:!text-slate-900' 
                            : 'font-normal text-slate-500 [html.light_&]:!text-slate-400'
                        }`}>
                          {valBelum > 0 ? valBelum : '-'}
                        </td>

                        {/* TANAMAN: SUDAH MENGHASILKAN */}
                        <td className={`py-2 px-1 border-r border-white/10 text-center font-mono align-middle ${
                          valSudah > 0 
                            ? 'font-bold text-white [html.light_&]:!text-slate-900' 
                            : 'font-normal text-slate-500 [html.light_&]:!text-slate-400'
                        }`}>
                          {valSudah > 0 ? valSudah : '-'}
                        </td>

                        {/* TANAMAN KERAS: KECIL */}
                        <td className={`py-2 px-1 border-r border-white/10 text-center font-mono align-middle ${
                          valKecil > 0 
                            ? 'font-bold text-white [html.light_&]:!text-slate-900' 
                            : 'font-normal text-slate-500 [html.light_&]:!text-slate-400'
                        }`}>
                          {valKecil > 0 ? valKecil : '-'}
                        </td>

                        {/* TANAMAN KERAS: SEDANG */}
                        <td className={`py-2 px-1 border-r border-white/10 text-center font-mono align-middle ${
                          valSedang > 0 
                            ? 'font-bold text-white [html.light_&]:!text-slate-900' 
                            : 'font-normal text-slate-500 [html.light_&]:!text-slate-400'
                        }`}>
                          {valSedang > 0 ? valSedang : '-'}
                        </td>

                        {/* TANAMAN KERAS: BESAR */}
                        <td className={`py-2 px-1 border-r border-white/10 text-center font-mono align-middle ${
                          valBesar > 0 
                            ? 'font-bold text-white [html.light_&]:!text-slate-900' 
                            : 'font-normal text-slate-500 [html.light_&]:!text-slate-400'
                        }`}>
                          {valBesar > 0 ? valBesar : '-'}
                        </td>

                        {/* TANAMAN: KETERANGAN TANAMAN */}
                        <td className={`py-2 px-2 border-r border-white/10 text-[11px] align-middle ${
                          currentPlant?.keterangan && currentPlant.keterangan.trim() !== '' && currentPlant.keterangan.trim() !== '-'
                            ? 'text-amber-200 [html.light_&]:!text-slate-900 font-medium'
                            : 'text-slate-500 [html.light_&]:!text-slate-400 font-normal text-center'
                        }`}>
                          {currentPlant?.keterangan && currentPlant.keterangan.trim() !== '' ? currentPlant.keterangan : '-'}
                        </td>

                        {/* TRAILING PARCEL COLUMNS (RowSpan for first sub-row) */}
                        {isFirstSub && (
                          <>
                            {/* PERALIHAN HAK */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-center align-top">
                              <span className="px-2 py-0.5 bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[10px] font-bold rounded">
                                {r.JENIS_PERALIHAN_HAK || 'SESUAI'}
                              </span>
                            </td>

                            {/* PROGRES */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-center align-top">
                              <span className="px-2 py-0.5 bg-sky-500/10 text-sky-300 border border-sky-500/20 text-[10px] font-bold rounded">
                                {r.PROGRES_PEMBERKASAN || 'SELESAI'}
                              </span>
                            </td>

                            {/* KONFIRMASI BPN */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-center font-mono text-[10px] text-slate-300 align-top">
                              {r.KONFIRMASI_BPN || 'TIDAK'}
                            </td>

                            {/* UPLOAD TRABAS */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-center align-top">
                              <span className="px-2 py-0.5 bg-emerald-600 text-white font-bold text-[10px] rounded shadow-sm">
                                {r.PROGRES_UPLOAD_TRABAS || 'SUDAH'}
                              </span>
                            </td>

                            {/* KEKURANGAN BERKAS */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-slate-400 text-[10px] align-top">
                              {r.KEKURANGAN_BERKAS || '-'}
                            </td>

                            {/* KETERANGAN */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-3 border-r border-white/10 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 font-mono text-[10px] text-slate-300 align-top">
                              {r.KETERANGAN || '-'}
                            </td>

                            {/* AKSI */}
                            <td rowSpan={subRowsCount} className="py-2.5 px-2 border-b-2 border-b-slate-400/70 [html.light_&]:!border-b-slate-900 text-center no-print align-top">
                              <div className="flex items-center justify-center gap-1 flex-wrap">
                                {/* Tombol Cetak / Ekspor Form Inventarisasi PDF langsung */}
                                <button
                                  type="button"
                                  onClick={() => setRecordForFormPdf(r)}
                                  className="px-2 py-1.5 bg-sky-500/20 hover:bg-sky-500 text-sky-300 hover:text-slate-950 font-extrabold rounded-lg transition-all cursor-pointer border border-sky-500/35 flex items-center gap-1 text-[10px]"
                                  title={`Cetak / Ekspor Form Inventarisasi PDF untuk Bidang No. ${r.NOBID} (${r.NAMA || '-'})`}
                                >
                                  <FileDown className="w-3.5 h-3.5" />
                                  <span>Form</span>
                                </button>

                                {/* Tombol Pecah Bidang (Split) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSplitTarget(r);
                                    setIsSplitModalOpen(true);
                                  }}
                                  className="p-1.5 bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white rounded-lg transition-all cursor-pointer border border-amber-500/30"
                                  title={`Pecah Bidang No. ${r.NOBID} (Split)`}
                                >
                                  <Scissors className="w-3.5 h-3.5" />
                                </button>

                                {/* Tombol Gabung Bidang (Merge) */}
                                <button
                                  type="button"
                                  onClick={() => handleQuickMergeClick(r)}
                                  className={`p-1.5 rounded-lg transition-all cursor-pointer border ${
                                    selectedRecordCodes.has(getRecordUniqueKey(r))
                                      ? 'bg-emerald-600 text-white border-emerald-400 ring-2 ring-emerald-500/50'
                                      : 'bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border-emerald-500/30'
                                  }`}
                                  title={
                                    selectedRecordCodes.has(getRecordUniqueKey(r))
                                      ? `Bidang No. ${r.NOBID} sedang dipilih. Klik bidang lain untuk digabung.`
                                      : `Pilih Bidang No. ${r.NOBID} untuk digabung`
                                  }
                                >
                                  <GitMerge className="w-3.5 h-3.5" />
                                </button>

                                {onNavigateToInput && (
                                  <button
                                    onClick={() => onNavigateToInput(r)}
                                    className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg transition-all cursor-pointer border border-white/10"
                                    title="Edit Data Bidang Ini"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  onClick={() => setSelectedRecordDetail(r)}
                                  className="p-1.5 bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 font-bold rounded-lg transition-all cursor-pointer border border-amber-500/30"
                                  title="Lihat Detil Modal"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                {/* Tombol Hapus Bidang (Khusus Admin) */}
                                {role === 'ADMIN' && (
                                  <button
                                    type="button"
                                    onClick={() => setRecordToDelete(r)}
                                    className="p-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded-lg transition-all cursor-pointer border border-rose-500/30"
                                    title={`Hapus Bidang No. ${r.NOBID} (Khusus Admin)`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  }

                  // 1 Baris Kosong sebagai pemisah tegas antar bidang
                  if (idx < filteredRecords.length - 1) {
                    subRows.push(
                      <tr key={`nom-rec-${idx}-sep`} className="bg-slate-950 h-6">
                        <td colSpan={27} className="py-2.5 px-0 bg-slate-950 border-none" />
                      </tr>
                    );
                  }

                  return subRows;
                })
              )}
            </tbody>
          </table>
            )}
        </div>
      </div>
      )}
      </div>

      {/* MODAL DETIL NOMINATIF INDIVIDUAL */}
      {selectedRecordDetail && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto no-print">
          <div className="glass-card max-w-2xl w-full rounded-3xl border border-white/15 shadow-2xl overflow-hidden my-8 animate-scaleUp">
            <div className="p-5 bg-slate-950 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-500/10 text-emerald-400 rounded-xl border border-emerald-500/20">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    Detil Nominatif — Bidang No. {selectedRecordDetail.NOBID || '-'}
                  </h3>
                  <p className="text-xs text-slate-400 font-mono">
                    Desa {selectedRecordDetail.DESA} • Span {selectedRecordDetail.SPAN}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setSelectedRecordDetail(null)}
                className="p-2 text-slate-400 hover:text-white hover:bg-white/10 rounded-xl transition-all cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto scrollbar-thin text-xs">
              <div className="p-4 bg-slate-900/90 rounded-2xl border border-white/10 space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 font-mono block">
                  IDENTITAS PEMILIK
                </span>
                <div className="grid grid-cols-2 gap-2 text-slate-300">
                  <div>Nama: <strong className="text-white">{selectedRecordDetail.NAMA}</strong></div>
                  <div>NIK: <strong className="text-white font-mono">{selectedRecordDetail.NIK}</strong></div>
                  <div>TTL: <span className="text-slate-200">{selectedRecordDetail.TTL}</span></div>
                  <div>Pekerjaan: <span className="text-slate-200">{selectedRecordDetail.PEKERJAAN}</span></div>
                </div>
              </div>

              <div className="p-4 bg-slate-900/90 rounded-2xl border border-white/10 space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-sky-400 font-mono block">
                  BUKTI ALAS HAK & TANAH
                </span>
                <div className="grid grid-cols-2 gap-2 text-slate-300">
                  <div>Jenis Alas Hak: <strong className="text-white">{selectedRecordDetail.JENIS_ALAS_HAK}</strong></div>
                  <div>No. Hak: <strong className="text-white font-mono">{selectedRecordDetail.NOMER_HAK}</strong></div>
                  <div>Penutup Lahan: <span className="text-emerald-300 font-bold">{selectedRecordDetail.PENUTUP_LAHAN}</span></div>
                  <div>Luas Lahan: <strong className="text-emerald-400 font-mono">{selectedRecordDetail.LUAS} M²</strong></div>
                </div>
              </div>

              <div className="p-4 bg-slate-900/90 rounded-2xl border border-white/10 space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-white [html.light_&]:!text-slate-900 font-mono block">
                  INVENTARISASI BANGUNAN & TANAMAN
                </span>
                <div className="space-y-2 text-slate-300">
                  <div>Bangunan: <span className="text-white [html.light_&]:!text-slate-900 font-semibold">{getBuildingDetails(selectedRecordDetail).bentukStr}</span></div>
                  <div>Daftar Tanaman: <span className="text-white [html.light_&]:!text-slate-900 font-semibold">{getPlantTotals(selectedRecordDetail).jenisStr}</span></div>
                  <div>Total Tanaman: <strong className="text-white [html.light_&]:!text-slate-900 font-mono font-bold">{getPlantTotals(selectedRecordDetail).totalTanaman} Batang/Pohon</strong></div>
                  {getActivePlants(selectedRecordDetail).length > 0 && (
                    <div className="pt-2 border-t border-white/10 space-y-1.5">
                      <span className="text-[10px] font-bold text-amber-300 uppercase block font-mono">Rincian Tanaman & Keterangan:</span>
                      <div className="grid grid-cols-1 gap-1.5 max-h-40 overflow-y-auto pr-1">
                        {getActivePlants(selectedRecordDetail).map((p, pIdx) => {
                          const cnt =
                            (parseInt(p.belum_menghasilkan || '0') || 0) +
                            (parseInt(p.sudah_menghasilkan || '0') || 0) +
                            (parseInt(p.kecil || '0') || 0) +
                            (parseInt(p.sedang || '0') || 0) +
                            (parseInt(p.besar || '0') || 0);
                          return (
                            <div key={pIdx} className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              <span className="font-bold text-white uppercase">{p.jenis || `Tanaman #${pIdx + 1}`} <span className="text-emerald-400 font-mono">({cnt} phn)</span></span>
                              <span className="text-amber-300 font-mono text-[10px]">
                                Ket: {p.keterangan && p.keterangan.trim() !== '' ? p.keterangan : '-'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-950 border-t border-white/10 flex items-center justify-between">
              <span className="text-[10px] text-slate-500 font-mono">Kode Record: {selectedRecordDetail.CODE}</span>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    const rec = selectedRecordDetail;
                    setSelectedRecordDetail(null);
                    setRecordForFormPdf(rec);
                  }}
                  className="px-3 py-1.5 bg-sky-500/20 hover:bg-sky-500 text-sky-300 hover:text-slate-950 text-xs font-extrabold rounded-xl transition-all border border-sky-500/35 flex items-center gap-1.5 cursor-pointer"
                  title="Cetak / Ekspor Formulir Inventarisasi PDF untuk bidang ini"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Form Invent (PDF)</span>
                </button>
                {role === 'ADMIN' && (
                  <button
                    type="button"
                    onClick={() => {
                      const rec = selectedRecordDetail;
                      setSelectedRecordDetail(null);
                      setRecordToDelete(rec);
                    }}
                    className="px-3 py-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white text-xs font-bold rounded-xl transition-all border border-rose-500/30 flex items-center gap-1.5 cursor-pointer"
                    title="Hapus data bidang ini secara permanen"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Bidang</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedRecordDetail(null)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl transition-all cursor-pointer"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FLOATING ACTION BANNER UNTUK BATCH FORM INVENT, PECAH & GABUNG BIDANG */}
      {selectedRecordCodes.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 border border-sky-500/40 shadow-2xl backdrop-blur-xl px-5 py-3 rounded-2xl flex flex-wrap sm:flex-nowrap items-center gap-3 sm:gap-4 text-xs animate-fadeIn max-w-3xl w-11/12 sm:w-auto no-print">
          <div className="flex items-center gap-2 text-white min-w-0">
            <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-500/30 shrink-0">
              {selectedRecordCodes.size}
            </span>
            <div className="min-w-0">
              <div className="font-bold flex items-center gap-1.5 flex-wrap">
                <span>{selectedRecordCodes.size} Bidang Dipilih</span>
                <span className="text-slate-400 font-mono text-[11px] truncate max-w-[200px]">
                  ({(() => {
                    const nobids = selectedRecordsList.map(r => r.NOBID).filter(Boolean);
                    const preview = nobids.slice(0, 4).map(n => `No. ${n}`).join(', ');
                    return nobids.length > 4 ? `${preview} +${nobids.length - 4} lainnya` : preview;
                  })()})
                </span>
              </div>
              <p className="text-[10px] text-slate-400">
                {selectedRecordCodes.size === 1
                  ? 'Bisa langsung Batch Form Invent, pecah bidang, atau centang bidang lainnya.'
                  : selectedRecordCodes.size === 2
                  ? 'Siap untuk Batch Form Invent (.zip / Drive) atau digabung jadi 1 nomor induk.'
                  : 'Siap untuk Download Batch Form Invent (.zip) atau Push ke folder Drive masing-masing.'}
              </p>
            </div>
          </div>

          <div className="h-6 w-px bg-white/10 shrink-0 hidden sm:block" />

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => setIsBatchFormModalOpen(true)}
              className="px-3.5 py-1.5 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-sky-600/25 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Batch Form Invent ({selectedRecordCodes.size})</span>
            </button>
            {activeProjectId && (
              <button
                type="button"
                disabled={isBatchQueueingPrint}
                onClick={async () => {
                  if (!activeProjectId || selectedRecordsList.length === 0) return;
                  setIsBatchQueueingPrint(true);
                  setQueueFeedbackMsg(null);
                  try {
                    const sent = await enqueueBatchFormInventPrintRequests(
                      activeProjectId,
                      selectedRecordsList.map((r) => ({
                        recordKey: getRecordUniqueKey(r),
                        code: r.CODE || getRecordUniqueKey(r),
                        desa: r.DESA || '-',
                        span: r.SPAN || '-',
                        nobid: r.NOBID || '-',
                        nama: r.NAMA || '-'
                      })),
                      operatorName || (role === 'ADMIN' ? 'Admin' : 'Tim Lapangan')
                    );
                    setQueueFeedbackMsg(`📤 ${sent} bidang berhasil diajukan ke Antrean Cetak Admin Kantor.`);
                  } catch (e: any) {
                    alert(e?.message || 'Gagal mengirim antrean cetak batch.');
                  } finally {
                    setIsBatchQueueingPrint(false);
                  }
                }}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-emerald-600/25 cursor-pointer disabled:opacity-45"
                title="Ajukan cetak seluruh bidang terpilih ke Admin kantor (hemat kuota & anti-PDF bolong saat sinyal lapangan lemah)"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isBatchQueueingPrint ? 'Mengirim...' : `Ajukan Cetak Admin (${selectedRecordCodes.size})`}</span>
              </button>
            )}
            {role === 'ADMIN' && selectedRecordCodes.size >= 1 && (
              <button
                type="button"
                onClick={() => {
                  setDriveSyncInitialSelectedCodes(Array.from(selectedRecordCodes));
                  setDriveSyncOpenMovePanel(true);
                  setIsDriveSyncModalOpen(true);
                }}
                className="px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-indigo-600/25 cursor-pointer"
                title="Khusus Admin: Pindahkan folder Google Drive bidang terpilih ke Desa/Span lain (ID Folder & seluruh file tetap aman)"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span>Pindah Folder ({selectedRecordCodes.size})</span>
              </button>
            )}
            {selectedRecordCodes.size === 1 && (
              <button
                type="button"
                onClick={() => {
                  const key = Array.from(selectedRecordCodes)[0];
                  const rec = records.find(r => getRecordUniqueKey(r) === key);
                  if (rec) {
                    setSplitTarget(rec);
                    setIsSplitModalOpen(true);
                  }
                }}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-amber-600/20 cursor-pointer"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>Pecah Bidang Ini</span>
              </button>
            )}

            {role === 'ADMIN' && selectedRecordCodes.size === 1 && (
              <button
                type="button"
                onClick={() => {
                  const key = Array.from(selectedRecordCodes)[0];
                  const rec = records.find(r => getRecordUniqueKey(r) === key);
                  if (rec) setRecordToDelete(rec);
                }}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-rose-600/20 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Hapus Bidang</span>
              </button>
            )}

            {selectedRecordCodes.size === 2 && (
              <button
                type="button"
                onClick={() => {
                  const keys = Array.from(selectedRecordCodes);
                  const recA = records.find(r => getRecordUniqueKey(r) === keys[0]);
                  const recB = records.find(r => getRecordUniqueKey(r) === keys[1]);
                  if (recA && recB) {
                    const desaA = (recA.DESA || '').trim().toUpperCase();
                    const desaB = (recB.DESA || '').trim().toUpperCase();
                    const spanA = (recA.SPAN || '').trim().toUpperCase();
                    const spanB = (recB.SPAN || '').trim().toUpperCase();
                    if (desaA !== desaB || spanA !== spanB) {
                      setQuickPickerMode('MERGE');
                      setIsQuickPickerOpen(true);
                      return;
                    }
                    setMergePair([recA, recB]);
                    setIsMergeModalOpen(true);
                  }
                }}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-emerald-600/20 cursor-pointer"
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>Gabung 2 Bidang Ini</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedRecordCodes(new Set())}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 text-xs cursor-pointer"
              title="Batalkan pilihan"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* MODAL GABUNG BIDANG (MERGE) */}
      {isMergeModalOpen && mergePair && (
        <MergeParcelModal
          isOpen={isMergeModalOpen}
          onClose={() => {
            setIsMergeModalOpen(false);
            setMergePair(null);
          }}
          recordA={mergePair[0]}
          recordB={mergePair[1]}
          allRecords={records}
          onConfirmMerge={async (updatedRecords, logMsg) => {
            if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(updatedRecords, logMsg);
            }
            setSelectedRecordCodes(new Set());
            setIsMergeModalOpen(false);
            setMergePair(null);
          }}
        />
      )}

      {/* MODAL PECAH BIDANG (SPLIT) */}
      {isSplitModalOpen && splitTarget && (
        <SplitParcelModal
          isOpen={isSplitModalOpen}
          onClose={() => {
            setIsSplitModalOpen(false);
            setSplitTarget(null);
          }}
          targetRecord={splitTarget}
          allRecords={records}
          uploadsFolderId={
            uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.folderId ||
            ''
          }
          accessToken={accessToken || null}
          onRequestGoogleAuth={onRequestGoogleAuth}
          onConfirmSplit={async (updatedRecords, logMsg) => {
            if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(updatedRecords, logMsg);
            }
            setSelectedRecordCodes(new Set());
            setIsSplitModalOpen(false);
            setSplitTarget(null);
          }}
        />
      )}

      {/* MODAL QUICK PICKER (DARI TOMBOL HEADER) */}
      {isQuickPickerOpen && (
        <QuickParcelPickerModal
          isOpen={isQuickPickerOpen}
          onClose={() => setIsQuickPickerOpen(false)}
          mode={quickPickerMode}
          allRecords={records}
          initialDesa={selectedDesa !== '__ALL__' ? selectedDesa : ''}
          initialSpan={selectedSpan !== '__ALL__' ? selectedSpan : ''}
          onSelectForMerge={(recA, recB) => {
            setMergePair([recA, recB]);
            setIsMergeModalOpen(true);
          }}
          onSelectForSplit={(target) => {
            setSplitTarget(target);
            setIsSplitModalOpen(true);
          }}
        />
      )}

      {/* MODAL HAPUS BIDANG (KHUSUS ADMIN) */}
      {recordToDelete && (
        <DeleteParcelModal
          isOpen={!!recordToDelete}
          onClose={() => setRecordToDelete(null)}
          targetRecord={recordToDelete}
          allRecords={records}
          onConfirmDelete={async (updatedRecords, logMsg, adjustNextParcels) => {
            const target = recordToDelete;
            if (onDeleteRecord) {
              await onDeleteRecord(target, adjustNextParcels);
            } else if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(updatedRecords, logMsg);
            }
            setSelectedRecordCodes(prev => {
              const next = new Set(prev);
              next.delete(target.CODE);
              return next;
            });
            setRecordToDelete(null);
          }}
        />
      )}

      {/* MODAL POP-UP CETAK / EKSPOR FORM INVENTARISASI PDF (DOWNLOAD / PUSH DRIVE + LOCK PROSES) */}
      <InventoryFormExportModal
        record={recordForFormPdf}
        allRecords={records}
        onClose={() => setRecordForFormPdf(null)}
        activeProjectId={activeProjectId}
        activeProjectName={activeProjectName}
        inventoryPdfConfig={inventoryPdfConfig}
        loadedGeoJSONs={loadedGeoJSONs}
        uploadsFolderId={
          uploadsFolderId ||
          projects?.find(p => p.id === activeProjectId)?.uploadsFolderId ||
          projects?.find(p => p.id === activeProjectId)?.folderId ||
          ''
        }
        accessToken={accessToken || null}
        role={role}
        requestedByName={operatorName}
        onRequestGoogleAuth={onRequestGoogleAuth}
        onUpdateRecord={onUpdateRecord}
      />

      {/* MODAL BATCH EKSPOR FORM INVENTARISASI (.ZIP / PUSH DRIVE PER FOLDER BIDANG) */}
      <BatchInventoryExportModal
        isOpen={isBatchFormModalOpen}
        records={selectedRecordsList}
        allRecords={records}
        onClose={() => setIsBatchFormModalOpen(false)}
        onRemoveRecord={(keyToRemove) => {
          setSelectedRecordCodes(prev => {
            const next = new Set(prev);
            next.delete(keyToRemove);
            if (next.size === 0) setIsBatchFormModalOpen(false);
            return next;
          });
        }}
        activeProjectId={activeProjectId}
        activeProjectName={activeProjectName}
        inventoryPdfConfig={inventoryPdfConfig}
        loadedGeoJSONs={loadedGeoJSONs}
        uploadsFolderId={
          uploadsFolderId ||
          projects?.find(p => p.id === activeProjectId)?.uploadsFolderId ||
          projects?.find(p => p.id === activeProjectId)?.folderId ||
          ''
        }
        accessToken={accessToken || null}
        role={role}
        completedByName={operatorName}
        onRequestGoogleAuth={onRequestGoogleAuth}
        onUpdateRecord={onUpdateRecord}
        onBatchDriveSuccess={(completedKeys) => {
          if (completedKeys.length > 0) {
            setQueueFeedbackMsg(
              `✅ ${completedKeys.length} Form Invent selesai di-push ke Drive dan otomatis ditandai SELESAI di antrean.`
            );
          }
        }}
      />

      {/* MODAL OTOMATISASI, PINDAH FOLDER, & SINKRONISASI FOLDER GOOGLE DRIVE (KHUSUS ADMIN) */}
      {role === 'ADMIN' && isDriveSyncModalOpen && (
        <DriveFolderSyncModal
          isOpen={isDriveSyncModalOpen}
          onClose={() => {
            setIsDriveSyncModalOpen(false);
            setDriveSyncInitialSelectedCodes(undefined);
            setDriveSyncOpenMovePanel(false);
          }}
          records={records}
          activeProjectName={activeProjectName}
          uploadsFolderId={
            uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.folderId ||
            ''
          }
          accessToken={accessToken || null}
          initialDesa={selectedDesa && selectedDesa !== '__ALL__' ? selectedDesa : ''}
          initialSpan={selectedSpan && selectedSpan !== '__ALL__' ? selectedSpan : ''}
          initialSelectedCodes={driveSyncInitialSelectedCodes}
          initialOpenMovePanel={driveSyncOpenMovePanel}
          onRequestGoogleAuth={onRequestGoogleAuth}
          onSaveUpdatedRecords={async (newRecords, logSummary) => {
            if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(newRecords, logSummary);
            }
          }}
        />
      )}
      {/* MODAL REVERSE WORKFLOW: TARIK & PETAKAN LINK FILE GOOGLE DRIVE -> DATABASE (KHUSUS ADMIN) */}
      {role === 'ADMIN' && isReverseSyncModalOpen && (
        <ReverseDriveLinkModal
          isOpen={isReverseSyncModalOpen}
          onClose={() => setIsReverseSyncModalOpen(false)}
          records={records}
          activeProjectName={activeProjectName}
          uploadsFolderId={
            uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.uploadsFolderId ||
            projects?.find(p => p.id === activeProjectId)?.folderId ||
            ''
          }
          accessToken={accessToken || null}
          initialDesa={selectedDesa && selectedDesa !== '__ALL__' ? selectedDesa : ''}
          initialSpan={selectedSpan && selectedSpan !== '__ALL__' ? selectedSpan : ''}
          onRequestGoogleAuth={onRequestGoogleAuth}
          onSaveUpdatedRecords={async (newRecords, logSummary) => {
            if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(newRecords, logSummary);
            }
          }}
        />
      )}

      {/* MODAL SINKRONISASI 2 ARAH PETA POSTGIS <-> DANOM (KHUSUS ADMIN) */}
      {role === 'ADMIN' && isSyncMapAreaModalOpen && (
        <SyncMapAreaModal
          isOpen={isSyncMapAreaModalOpen}
          onClose={() => setIsSyncMapAreaModalOpen(false)}
          records={records}
          loadedGeoJSONs={loadedGeoJSONs}
          activeProjectName={activeProjectName}
          initialDesa={selectedDesa && selectedDesa !== '__ALL__' ? selectedDesa : '__ALL__'}
          onRefreshSupabaseGeo={onRefreshSupabaseGeo}
          onSaveUpdatedRecords={async (newRecords, logSummary) => {
            if (onBatchUpdateRecords) {
              await onBatchUpdateRecords(newRecords, logSummary);
            }
          }}
        />
      )}
    </div>
  );
}
