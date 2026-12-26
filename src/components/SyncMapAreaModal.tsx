import React, { useMemo, useState, useEffect, useRef } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  Search,
  CheckSquare,
  Square,
  Loader2,
  ArrowRight,
  Layers,
  Info,
  PlusCircle,
  UploadCloud,
  RefreshCw,
  ArrowLeft
} from 'lucide-react';
import {
  type LandRecord,
  createEmptyRecord,
  isBuildingSlotOccupied,
  isPlantSlotOccupied
} from '../types';
import { calculateGeometryArea } from '../lib/geoUtils';
import {
  DEFAULT_BANGKINANG_SUPABASE_TABLE,
  isBangkinangProjectName,
  fetchPostgisEditableColumns,
  syncPostgisCustomField,
  type PostgisEditableColumn
} from '../lib/supabaseGeoStorage';
import { getRecordUniqueKey } from '../lib/parcelManagement';

interface LoadedGeoJSONLayerLike {
  id?: string;
  name?: string;
  type?: 'bidang' | 'jalur' | 'tower';
  data?: any;
  source?: string;
  supabaseTable?: string | null;
  fieldMapping?: {
    code?: string;
    desa?: string;
    span?: string;
    nobid?: string;
    nama?: string;
  };
}

interface SyncMapAreaModalProps {
  isOpen: boolean;
  onClose: () => void;
  records: LandRecord[];
  loadedGeoJSONs?: LoadedGeoJSONLayerLike[];
  activeProjectName?: string;
  initialDesa?: string;
  onRefreshSupabaseGeo?: () => Promise<void>;
  onSaveUpdatedRecords: (updatedRecords: LandRecord[], logDetails: string) => Promise<void>;
}

type ModalMode = 'AREA_TO_DANOM' | 'INJECT_NEW_PARCELS' | 'INJECT_CUSTOM_TO_POSTGIS';
type MatchStatus = 'DIFF' | 'FORMAT_ONLY' | 'SAME' | 'UNMATCHED';
type AreaFilterTab = 'NEEDS_UPDATE' | 'SAME' | 'UNMATCHED' | 'ALL';
type PostgisSyncFilterTab = 'DIFF_VALUE' | 'SAME_VALUE' | 'ALL';

interface AreaSyncRow {
  record: LandRecord;
  recordKey: string;
  desa: string;
  span: string;
  nobid: string;
  nama: string;
  currentLuasRaw: string;
  currentLuasNum: number;
  isIntentionalZero: boolean;
  matchedFeatureCount: number;
  targetLuasStr: string | null;
  diffM2: number | null;
  status: MatchStatus;
}

interface InjectParcelCandidate {
  uid: string;
  postgisId: number | null;
  layerName: string;
  driven: string;
  desa: string;
  span: string;
  nobid: string;
  nama: string;
  namaAwal: string;
  namaFinal: string;
  kecamatan: string;
  kabupaten: string;
  btsUtara: string;
  btsTimur: string;
  btsSelatan: string;
  btsBarat: string;
  areaRaw: number;
  areaFormatted: string;
  hasValidIdentity: boolean;
}

interface PostgisCustomSyncRow {
  uid: string;
  postgisId: number;
  record: LandRecord;
  recordKey: string;
  desa: string;
  span: string;
  nobid: string;
  currentShpVal: string;
  composedNewVal: string;
  status: 'DIFF_VALUE' | 'SAME_VALUE';
}

interface DbFieldDefinition {
  key: string;
  label: string;
  shortLabel: string;
  group: 'Identitas' | 'Tanah & Batas' | 'Alas Hak' | 'Bangunan & Tanaman' | 'Status & QC';
  extract: (r: LandRecord) => string;
}

const DB_INJECTABLE_FIELDS: DbFieldDefinition[] = [
  // Identitas
  { key: 'NAMA', label: 'Nama Pemilik Update', shortLabel: 'Nama', group: 'Identitas', extract: r => String(r.NAMA || '').trim() },
  { key: 'NIK', label: 'NIK Pemilik', shortLabel: 'NIK', group: 'Identitas', extract: r => String(r.NIK || '').trim() },
  { key: 'TTL', label: 'Tempat/Tgl Lahir', shortLabel: 'TTL', group: 'Identitas', extract: r => String(r.TTL || '').trim() },
  { key: 'PEKERJAAN', label: 'Pekerjaan', shortLabel: 'Pekerjaan', group: 'Identitas', extract: r => String(r.PEKERJAAN || '').trim() },
  {
    key: 'ALAMAT_LENGKAP',
    label: 'Alamat KTP Lengkap',
    shortLabel: 'Alamat',
    group: 'Identitas',
    extract: r =>
      [r.ALAMAT_KTP_BARIS_1, r.ALAMAT_KTP_BARIS_2, r.ALAMAT_KTP_BARIS_3, r.ALAMAT_KTP_BARIS_4]
        .map(s => String(s || '').trim())
        .filter(s => s && s !== '-')
        .join(', ')
  },
  // Tanah & Batas
  { key: 'LUAS', label: 'Luas Tanah (m²)', shortLabel: 'Luas Tanah', group: 'Tanah & Batas', extract: r => String(r.LUAS || '').trim() },
  { key: 'PENUTUP_LAHAN', label: 'Penutup Lahan / Jenis Tanah', shortLabel: 'Penutup Lahan', group: 'Tanah & Batas', extract: r => String(r.PENUTUP_LAHAN || '').trim() },
  { key: 'STATUS_PENUTUP_LAHAN', label: 'Status Penutup Lahan', shortLabel: 'Status Tanah', group: 'Tanah & Batas', extract: r => String(r.STATUS_PENUTUP_LAHAN || '').trim() },
  { key: 'STATUS_KEPEMILIKAN', label: 'Status Kepemilikan', shortLabel: 'Kepemilikan', group: 'Tanah & Batas', extract: r => String(r.STATUS_KEPEMILIKAN || '').trim() },
  { key: 'KECAMATAN', label: 'Kecamatan', shortLabel: 'Kecamatan', group: 'Tanah & Batas', extract: r => String(r.KECAMATAN || '').trim() },
  { key: 'KABUPATEN', label: 'Kabupaten', shortLabel: 'Kabupaten', group: 'Tanah & Batas', extract: r => String(r.KABUPATEN || '').trim() },
  { key: 'BATAS_UTARA', label: 'Batas Utara', shortLabel: 'Utara', group: 'Tanah & Batas', extract: r => String(r.BATAS_UTARA || '').trim() },
  { key: 'BATAS_TIMUR', label: 'Batas Timur', shortLabel: 'Timur', group: 'Tanah & Batas', extract: r => String(r.BATAS_TIMUR || '').trim() },
  { key: 'BATAS_SELATAN', label: 'Batas Selatan', shortLabel: 'Selatan', group: 'Tanah & Batas', extract: r => String(r.BATAS_SELATAN || '').trim() },
  { key: 'BATAS_BARAT', label: 'Batas Barat', shortLabel: 'Barat', group: 'Tanah & Batas', extract: r => String(r.BATAS_BARAT || '').trim() },
  // Alas Hak
  { key: 'JENIS_ALAS_HAK', label: 'Jenis Alas Hak', shortLabel: 'Alas Hak', group: 'Alas Hak', extract: r => String(r.JENIS_ALAS_HAK || '').trim() },
  { key: 'NOMER_HAK', label: 'Nomor Alas Hak', shortLabel: 'No. Hak', group: 'Alas Hak', extract: r => String(r.NOMER_HAK || '').trim() },
  { key: 'NAMA_ALAS_HAK', label: 'Nama pada Alas Hak', shortLabel: 'Nama Alas Hak', group: 'Alas Hak', extract: r => String(r.NAMA_ALAS_HAK || '').trim() },
  { key: 'LUAS_YANG_ADA_PADA_ALAS_HAK', label: 'Luas pada Alas Hak', shortLabel: 'Luas Alas Hak', group: 'Alas Hak', extract: r => String(r.LUAS_YANG_ADA_PADA_ALAS_HAK || '').trim() },
  { key: 'JENIS_PERALIHAN_HAK', label: 'Peralihan Hak', shortLabel: 'Peralihan', group: 'Alas Hak', extract: r => String(r.JENIS_PERALIHAN_HAK || '').trim() },
  // Bangunan & Tanaman
  {
    key: 'RINGKASAN_BANGUNAN',
    label: 'Ringkasan Bangunan (Jenis & Luas)',
    shortLabel: 'Bangunan',
    group: 'Bangunan & Tanaman',
    extract: r =>
      (Array.isArray(r.buildings) ? r.buildings : [])
        .filter(isBuildingSlotOccupied)
        .map(b => `${(b.jenis || b.bentuk || 'Bangunan').trim()}${b.luas ? ` (${b.luas} m²)` : ''}`)
        .join(', ')
  },
  {
    key: 'TOTAL_LUAS_BANGUNAN',
    label: 'Total Luas Bangunan (m²)',
    shortLabel: 'Luas Bangunan',
    group: 'Bangunan & Tanaman',
    extract: r => {
      let tot = 0;
      (Array.isArray(r.buildings) ? r.buildings : []).forEach(b => {
        if (!isBuildingSlotOccupied(b)) return;
        const n = parseFloat(String(b.luas || '').replace(',', '.'));
        if (Number.isFinite(n) && n > 0) tot += n;
      });
      return tot > 0 ? tot.toFixed(2) : '';
    }
  },
  {
    key: 'RINGKASAN_TANAMAN',
    label: 'Ringkasan Tanaman (Jenis & Jumlah)',
    shortLabel: 'Tanaman',
    group: 'Bangunan & Tanaman',
    extract: r =>
      (Array.isArray(r.plants) ? r.plants : [])
        .filter(isPlantSlotOccupied)
        .map(p => {
          const sum =
            (parseInt(p.sudah_menghasilkan || '0', 10) || 0) +
            (parseInt(p.belum_menghasilkan || '0', 10) || 0) +
            (parseInt(p.besar || '0', 10) || 0) +
            (parseInt(p.sedang || '0', 10) || 0) +
            (parseInt(p.kecil || '0', 10) || 0);
          return `${(p.jenis || '').trim()} (${sum})`;
        })
        .join(', ')
  },
  // Status & QC
  { key: 'QC_STATUS', label: 'Status QC', shortLabel: 'QC', group: 'Status & QC', extract: r => String(r.QC_STATUS || '').trim() },
  { key: 'STATUS_KELENGKAPAN_BERKAS', label: 'Kelengkapan Berkas', shortLabel: 'Berkas', group: 'Status & QC', extract: r => String(r.STATUS_KELENGKAPAN_BERKAS || '').trim() },
  { key: 'PROGRES_PEMBERKASAN', label: 'Progres Pemberkasan', shortLabel: 'Progres', group: 'Status & QC', extract: r => String(r.PROGRES_PEMBERKASAN || '').trim() },
  { key: 'PROGRES_UPLOAD_TRABAS', label: 'Progres Upload Trabas', shortLabel: 'Trabas', group: 'Status & QC', extract: r => String(r.PROGRES_UPLOAD_TRABAS || '').trim() },
  { key: 'KETERANGAN', label: 'Keterangan', shortLabel: 'Ket', group: 'Status & QC', extract: r => String(r.KETERANGAN || '').trim() }
];

const SEPARATOR_PRESETS: Array<{ id: string; label: string; value: string }> = [
  { id: 'COMMA', label: 'Koma (, )', value: ', ' },
  { id: 'PIPE', label: 'Garis Tegak ( | )', value: ' | ' },
  { id: 'DASH', label: 'Strip ( - )', value: ' - ' },
  { id: 'SEMI', label: 'Titik Koma (; )', value: '; ' },
  { id: 'SLASH', label: 'Garis Miring ( / )', value: ' / ' },
  { id: 'NEWLINE', label: 'Baris Baru (Enter)', value: '\n' },
  { id: 'SPACE', label: 'Spasi ( )', value: ' ' },
  { id: 'CUSTOM', label: 'Ketik Sendiri (Custom)', value: 'CUSTOM' }
];

const PROTECTED_SHP_COLUMNS_LOWER = new Set([
  'id', 'gid', 'geom', 'the_geom', 'shape',
  'code', 'driven', 'nobid', 'nobiddc', 'nobiddis', 'nobidis',
  'desa', 'nama_desa', 'kel_desa', 'span', 'nama_span', 'no_span', 'span_no',
  'shape_area', 'shape_leng'
]);

function normalizeDesa(v: any): string {
  return String(v || '')
    .toUpperCase()
    .trim()
    .replace(/^(DESA|KELURAHAN|KEL\.?|DS\.?|DSA\.?)\s+/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

function isWithinEditDist1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function isSameDesaName(a: any, b: any): boolean {
  const na = normalizeDesa(a);
  const nb = normalizeDesa(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const pa = na.replace(/Y/g, 'I');
  const pb = nb.replace(/Y/g, 'I');
  if (pa === pb) return true;
  if (pa.length >= 7 && pb.length >= 7 && isWithinEditDist1(pa, pb)) return true;
  return false;
}

function normalizeNobid(v: any): string {
  return String(v || '')
    .trim()
    .toUpperCase()
    .replace(/^(NO\.?\s*|BIDANG\s*|PERSIL\s*|NO:\s*)/i, '')
    .replace(/^0+(?=\d)/, '')
    .trim();
}

function parseSpanEndpoints(rawSpan: any): string[] {
  const s = String(rawSpan || '').toUpperCase().trim();
  if (!s) return [];
  if (/\bGI\b/i.test(s)) {
    return [s.replace(/[^A-Z0-9]/g, '')];
  }
  const tokens: string[] = [];
  const regex = /(?:T|TWR|TOWER|BP|TW|KP|P)?[\s.\-_]*0*(\d+)([A-Z]?)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(s)) !== null) {
    const num = parseInt(m[1], 10);
    const suf = (m[2] || '').toUpperCase();
    if (!isNaN(num)) {
      tokens.push(`${num}${suf}`);
    }
  }
  return tokens;
}

function canonicalSpanForMatch(val: any): string {
  const s = String(val || '').trim();
  if (!s) return '';
  const eps = parseSpanEndpoints(s);
  if (eps.length >= 2) {
    return `${eps[0]}__${eps[eps.length - 1]}`;
  }
  return s.toUpperCase().replace(/[\s\-_.]/g, '').replace(/0+(\d+)/g, '$1');
}

function findPropInObj(props: any, keys: string[]): string {
  if (!props || typeof props !== 'object') return '';
  const propKeys = Object.keys(props);
  for (const k of keys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k.toLowerCase());
    if (exact && props[exact] !== undefined && props[exact] !== null && String(props[exact]).trim() !== '') {
      return String(props[exact]).trim();
    }
  }
  for (const k of keys) {
    const partial = propKeys.find(pk => pk.toLowerCase().includes(k.toLowerCase()));
    if (partial && props[partial] !== undefined && props[partial] !== null && String(props[partial]).trim() !== '') {
      return String(props[partial]).trim();
    }
  }
  return '';
}

function findPropExactCaseInsensitive(props: any, keys: string[]): string {
  if (!props || typeof props !== 'object') return '';
  const propKeys = Object.keys(props);
  for (const k of keys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k.toLowerCase());
    if (exact && props[exact] !== undefined && props[exact] !== null && String(props[exact]).trim() !== '') {
      return String(props[exact]).trim();
    }
  }
  return '';
}

function parseCompoundDriven(raw: string): { desa: string; span: string; nobid: string } | null {
  const s = String(raw || '').trim();
  if (!s || (!s.includes('_') && !s.includes('/'))) return null;
  const parts = s.split(/[\/_]+/).map(p => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const spanIdx = parts.findIndex(p => parseSpanEndpoints(p).length >= 2);
  if (spanIdx > 0 && spanIdx < parts.length - 1) {
    return {
      desa: parts.slice(0, spanIdx).join(' '),
      span: parts[spanIdx],
      nobid: parts[parts.length - 1]
    };
  }
  return null;
}

function extractFeatureMatchFields(props: any, cMapping?: LoadedGeoJSONLayerLike['fieldMapping']) {
  const rawCode = cMapping?.code && props[cMapping.code] !== undefined
    ? String(props[cMapping.code] || '').trim()
    : findPropInObj(props, ['driven', 'code', 'kode', 'id_unik', 'kode_bidang', 'ngene', 'key', 'id_bidang']);
  const compound = parseCompoundDriven(rawCode);

  let featDesa = cMapping?.desa && props[cMapping.desa] !== undefined ? String(props[cMapping.desa] || '').trim() : '';
  if (!featDesa) featDesa = findPropInObj(props, ['desa', 'nama_desa', 'kel_desa', 'desa_kel', 'village', 'kelurahan', 'distrik', 'ds']);
  if (!featDesa && compound?.desa) featDesa = compound.desa;

  let featSpan = cMapping?.span && props[cMapping.span] !== undefined ? String(props[cMapping.span] || '').trim() : '';
  if (!featSpan) featSpan = findPropInObj(props, ['nama_span', 'span', 'no_span', 'span_tower', 'section', 'segmen', 'ruas']);
  if (!featSpan && compound?.span) featSpan = compound.span;

  const mappedNobidKey = cMapping?.nobid ? String(cMapping.nobid).trim() : '';
  let featNobid = mappedNobidKey && !/^nobiddc$/i.test(mappedNobidKey) && props[mappedNobidKey] !== undefined
    ? String(props[mappedNobidKey] || '').trim()
    : '';
  if (!featNobid) featNobid = findPropInObj(props, ['nobiddis', 'nobidis', 'nobid', 'nobiddc', 'no_bidang', 'no_bid', 'no_persil', 'persil', 'nomorbidang', 'nomerbidang', 'nib', 'nomor', 'nomer']);
  if (!featNobid && compound?.nobid) featNobid = compound.nobid;

  return { rawCode, compound, featDesa, featSpan, featNobid };
}

/**
 * Menu khusus Admin untuk sinkronisasi 2 arah antara Peta (GeoJSON / Supabase PostGIS) & Database Daftar Nominatif:
 * 1) Inject Bidang Baru (Peta -> Danom, wajib dicentang, auto-calculate luas)
 * 2) Suntik Data Database -> Kolom Custom SHP PostGIS (pilih field SHP non-kunci + gabung >1 kolom DB + pemisah bebas)
 * 3) Luas Peta -> Danom (update LUAS record yang sudah ada sesuai geometri poligon)
 */
export default function SyncMapAreaModal({
  isOpen,
  onClose,
  records,
  loadedGeoJSONs = [],
  activeProjectName,
  initialDesa,
  onRefreshSupabaseGeo,
  onSaveUpdatedRecords
}: SyncMapAreaModalProps) {
  const isBangkinang = isBangkinangProjectName(activeProjectName);
  const [modalMode, setModalMode] = useState<ModalMode>('INJECT_NEW_PARCELS');
  const [useTwoDecimals, setUseTwoDecimals] = useState<boolean>(true);
  const [desaFilter, setDesaFilter] = useState<string>(initialDesa || '__ALL__');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [areaTab, setAreaTab] = useState<AreaFilterTab>('NEEDS_UPDATE');
  const [postgisTab, setPostgisTab] = useState<PostgisSyncFilterTab>('DIFF_VALUE');
  const [onlyNamedAndDesaCandidates, setOnlyNamedAndDesaCandidates] = useState<boolean>(true);

  // Mode 2 (Custom SHP PostGIS Injector) states
  const [editablePostgisCols, setEditablePostgisCols] = useState<PostgisEditableColumn[]>([]);
  const [targetShpColumn, setTargetShpColumn] = useState<string>('namafinal');
  const [selectedDbFieldKeys, setSelectedDbFieldKeys] = useState<string[]>(['NAMA']);
  const [separatorPresetId, setSeparatorPresetId] = useState<string>('PIPE');
  const [customSeparator, setCustomSeparator] = useState<string>(' | ');
  const [includeFieldLabels, setIncludeFieldLabels] = useState<boolean>(false);
  const [skipEmptyComposed, setSkipEmptyComposed] = useState<boolean>(true);

  const [selectedAreaKeys, setSelectedAreaKeys] = useState<Set<string>>(new Set());
  const [selectedInjectUids, setSelectedInjectUids] = useState<Set<string>>(new Set());
  const [selectedPostgisUids, setSelectedPostgisUids] = useState<Set<string>>(new Set());

  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [isRefreshingGeo, setIsRefreshingGeo] = useState<boolean>(false);
  const [resultFeedback, setResultFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const prevOpenRef = useRef<boolean>(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (!isOpen) return;
    setDesaFilter(initialDesa || '__ALL__');
    setSearchQuery('');
    setAreaTab('NEEDS_UPDATE');
    setPostgisTab('DIFF_VALUE');
    setResultFeedback(null);
    setUseTwoDecimals(true);
    setSelectedInjectUids(new Set());

    // Selalu tarik data PostGIS live terbaru setiap modal baru dibuka agar tidak memakai cache lama
    if (!wasOpen && onRefreshSupabaseGeo) {
      setIsRefreshingGeo(true);
      onRefreshSupabaseGeo()
        .catch(() => {})
        .finally(() => setIsRefreshingGeo(false));
    }
  }, [isOpen, initialDesa, onRefreshSupabaseGeo]);

  const bidangLayers = useMemo(() => {
    return (Array.isArray(loadedGeoJSONs) ? loadedGeoJSONs : []).filter(
      (l) => (l.type === 'bidang' || !l.type) && Array.isArray(l.data?.features) && l.data.features.length > 0
    );
  }, [loadedGeoJSONs]);

  const supabaseBidangLayer = useMemo(() => {
    return bidangLayers.find((l) => l.source === 'supabase' && l.supabaseTable) || null;
  }, [bidangLayers]);

  const activeSupabaseTable = useMemo(() => {
    if (supabaseBidangLayer?.supabaseTable) return supabaseBidangLayer.supabaseTable;
    if (isBangkinang) return DEFAULT_BANGKINANG_SUPABASE_TABLE;
    return null;
  }, [supabaseBidangLayer, isBangkinang]);

  // Fetch exact editable PostGIS column metadata (falls back to properties keys if RPC unavailable)
  useEffect(() => {
    if (!isOpen || !activeSupabaseTable) {
      setEditablePostgisCols([]);
      return;
    }
    let cancelled = false;
    fetchPostgisEditableColumns({ tableName: activeSupabaseTable })
      .then((cols) => {
        if (cancelled) return;
        if (cols.length > 0) {
          setEditablePostgisCols(cols);
          if (!cols.some(c => c.column_name === targetShpColumn)) {
            const pref = cols.find(c => c.column_name === 'namafinal') || cols[0];
            if (pref) setTargetShpColumn(pref.column_name);
          }
        }
      })
      .catch(() => {
        // Fallback derives from layer feature properties below
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeSupabaseTable]);

  // Fallback column options from loaded PostGIS/GeoJSON feature properties
  const availableTargetColumns = useMemo<PostgisEditableColumn[]>(() => {
    if (editablePostgisCols.length > 0) return editablePostgisCols;
    const sampleLayer = supabaseBidangLayer || bidangLayers[0];
    const sampleProps = sampleLayer?.data?.features?.[0]?.properties;
    if (!sampleProps || typeof sampleProps !== 'object') {
      return [{ column_name: 'namafinal', data_type: 'character varying', is_numeric: false }];
    }
    return Object.keys(sampleProps)
      .filter(k => !PROTECTED_SHP_COLUMNS_LOWER.has(k.toLowerCase()))
      .map(k => ({
        column_name: k,
        data_type: typeof sampleProps[k] === 'number' ? 'double precision' : 'character varying',
        is_numeric: ['luas', 'field', 'rotate', 'urut', 'x', 'y'].includes(k.toLowerCase())
      }));
  }, [editablePostgisCols, supabaseBidangLayer, bidangLayers]);

  const activeTargetColMeta = useMemo(
    () => availableTargetColumns.find(c => c.column_name === targetShpColumn) || null,
    [availableTargetColumns, targetShpColumn]
  );

  const effectiveSeparator = useMemo(() => {
    const preset = SEPARATOR_PRESETS.find(p => p.id === separatorPresetId);
    if (!preset || preset.value === 'CUSTOM') return customSeparator;
    return preset.value;
  }, [separatorPresetId, customSeparator]);

  const desaOptions = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => {
      const d = String(r.DESA || '').trim().toUpperCase();
      if (d) set.add(d);
    });
    bidangLayers.forEach((layer) => {
      (layer.data.features as any[]).forEach((f) => {
        const fields = extractFeatureMatchFields(f?.properties || {}, layer.fieldMapping);
        const d = String(fields.featDesa || '').trim().toUpperCase();
        if (d) set.add(d);
      });
    });
    return Array.from(set).sort();
  }, [records, bidangLayers]);

  // Index every polygon feature across bidang layers once
  const indexedLayers = useMemo(() => {
    return bidangLayers.map((layer, layerIdx) => {
      const featuresMeta = (layer.data.features as any[])
        .map((f, fIdx) => {
          const gType = f?.geometry?.type;
          if (gType !== 'Polygon' && gType !== 'MultiPolygon' && gType !== 'GeometryCollection') return null;
          const area = calculateGeometryArea(f);
          if (!Number.isFinite(area) || area <= 0) return null;
          const props = f.properties || {};
          const fields = extractFeatureMatchFields(props, layer.fieldMapping);
          const rawId = props.id ?? props.gid ?? f.id;
          const numericId = rawId !== undefined && rawId !== null && /^\d+$/.test(String(rawId).trim())
            ? parseInt(String(rawId).trim(), 10)
            : null;
          return {
            uid: `${layer.id || layerIdx}_${fIdx}`,
            postgisId: numericId,
            isSupabase: layer.source === 'supabase' || Boolean(layer.supabaseTable),
            layerName: layer.name || 'Layer Peta Bidang',
            props,
            area,
            rawCode: fields.rawCode,
            rawCodeUpper: fields.rawCode.toUpperCase(),
            compound: fields.compound,
            desa: fields.featDesa,
            span: fields.featSpan,
            spanCanon: canonicalSpanForMatch(fields.featSpan),
            nobid: fields.featNobid,
            nobidNorm: normalizeNobid(fields.featNobid)
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return { layerName: layer.name || 'Layer Peta Bidang', features: featuresMeta };
    });
  }, [bidangLayers]);

  const doesRecordMatchFeature = (rec: LandRecord, fm: (typeof indexedLayers)[0]['features'][0]): boolean => {
    const recCodeUpper = String(rec.CODE || '').trim().toUpperCase();
    const recCodeComp = parseCompoundDriven(recCodeUpper);
    const recDesa = String(recCodeComp?.desa || rec.DESA || '').trim();
    const recSpanCanon = canonicalSpanForMatch(recCodeComp?.span || rec.SPAN || '');
    const recNobidNorm = normalizeNobid(recCodeComp?.nobid || rec.NOBID || '');

    if (recCodeUpper && fm.rawCodeUpper) {
      if (fm.rawCodeUpper === recCodeUpper) return true;
      if (fm.compound && recDesa && recSpanCanon && recNobidNorm) {
        if (
          isSameDesaName(fm.compound.desa, recDesa) &&
          canonicalSpanForMatch(fm.compound.span) === recSpanCanon &&
          normalizeNobid(fm.compound.nobid) === recNobidNorm
        ) {
          return true;
        }
      }
    }

    if (recNobidNorm && recSpanCanon && recDesa) {
      return (
        fm.nobidNorm === recNobidNorm &&
        fm.spanCanon === recSpanCanon &&
        isSameDesaName(fm.desa, recDesa)
      );
    }
    return false;
  };

  // Helper to compose custom string from selected DB fields + separator
  const composeRecordValue = useMemo(() => {
    const fieldDefs = selectedDbFieldKeys
      .map(k => DB_INJECTABLE_FIELDS.find(f => f.key === k))
      .filter((d): d is DbFieldDefinition => Boolean(d));

    return (rec: LandRecord): string => {
      if (fieldDefs.length === 0) return '';
      const parts: string[] = [];
      fieldDefs.forEach((def) => {
        const raw = def.extract(rec);
        if (!raw || raw === '-') return;
        parts.push(includeFieldLabels ? `${def.shortLabel}: ${raw}` : raw);
      });
      return parts.join(effectiveSeparator);
    };
  }, [selectedDbFieldKeys, effectiveSeparator, includeFieldLabels]);

  const { areaRows, unmatchedFeatures, postgisSyncRows } = useMemo(() => {
    const usedFeatureUids = new Set<string>();
    const postgisMatchesByFeatureUid = new Map<string, { rec: LandRecord; recKey: string }>();

    const computedAreaRows: AreaSyncRow[] = records.map((rec) => {
      const recKey = getRecordUniqueKey(rec);
      const recCodeUpper = String(rec.CODE || '').trim().toUpperCase();
      const recCodeComp = parseCompoundDriven(recCodeUpper);
      const recDesa = String(recCodeComp?.desa || rec.DESA || '').trim();
      const recSpanCanon = canonicalSpanForMatch(recCodeComp?.span || rec.SPAN || '');
      const recNobidNorm = normalizeNobid(recCodeComp?.nobid || rec.NOBID || '');

      let matchedFeatures: Array<(typeof indexedLayers)[0]['features'][0]> = [];

      for (const layer of indexedLayers) {
        const pass1 = recCodeUpper
          ? layer.features.filter((fm) => {
              if (!fm.rawCodeUpper) return false;
              if (fm.rawCodeUpper === recCodeUpper) return true;
              if (fm.compound && recDesa && recSpanCanon && recNobidNorm) {
                return (
                  isSameDesaName(fm.compound.desa, recDesa) &&
                  canonicalSpanForMatch(fm.compound.span) === recSpanCanon &&
                  normalizeNobid(fm.compound.nobid) === recNobidNorm
                );
              }
              return false;
            })
          : [];

        if (pass1.length > 0) {
          matchedFeatures = pass1;
          break;
        }

        if (recNobidNorm && recSpanCanon && recDesa) {
          const pass2 = layer.features.filter((fm) =>
            fm.nobidNorm === recNobidNorm &&
            fm.spanCanon === recSpanCanon &&
            isSameDesaName(fm.desa, recDesa)
          );
          if (pass2.length > 0) {
            matchedFeatures = pass2;
            break;
          }
        }
      }

      matchedFeatures.forEach((m) => {
        usedFeatureUids.add(m.uid);
        if (!postgisMatchesByFeatureUid.has(m.uid)) {
          postgisMatchesByFeatureUid.set(m.uid, { rec, recKey });
        }
      });

      const currentLuasRaw = String(rec.LUAS || '').trim();
      const parsedCur = parseFloat(currentLuasRaw.replace(',', '.'));
      const currentLuasNum = Number.isFinite(parsedCur) ? parsedCur : 0;

      const hasOccupiedAsset =
        (Array.isArray(rec.plants) && rec.plants.some(isPlantSlotOccupied)) ||
        (Array.isArray(rec.buildings) && rec.buildings.some(isBuildingSlotOccupied));
      const isIntentionalZero = currentLuasRaw === '0' && hasOccupiedAsset;

      if (matchedFeatures.length === 0) {
        return {
          record: rec,
          recordKey: recKey,
          desa: String(rec.DESA || '-'),
          span: String(rec.SPAN || '-'),
          nobid: String(rec.NOBID || '-'),
          nama: String(rec.NAMA || '-'),
          currentLuasRaw,
          currentLuasNum,
          isIntentionalZero,
          matchedFeatureCount: 0,
          targetLuasStr: null,
          diffM2: null,
          status: 'UNMATCHED'
        };
      }

      const sumArea = matchedFeatures.reduce((acc, m) => acc + m.area, 0);
      const roundedTarget = useTwoDecimals ? Math.round(sumArea * 100) / 100 : Math.round(sumArea);
      const targetLuasStr = useTwoDecimals ? roundedTarget.toFixed(2) : String(roundedTarget);
      const diffM2 = Math.round((roundedTarget - currentLuasNum) * 100) / 100;

      let status: MatchStatus = 'SAME';
      if (!currentLuasRaw || !Number.isFinite(parsedCur) || Math.abs(diffM2) >= (useTwoDecimals ? 0.005 : 0.5)) {
        status = 'DIFF';
      } else if (currentLuasRaw !== targetLuasStr) {
        status = 'FORMAT_ONLY';
      }

      return {
        record: rec,
        recordKey: recKey,
        desa: String(rec.DESA || '-'),
        span: String(rec.SPAN || '-'),
        nobid: String(rec.NOBID || '-'),
        nama: String(rec.NAMA || '-'),
        currentLuasRaw,
        currentLuasNum,
        isIntentionalZero,
        matchedFeatureCount: matchedFeatures.length,
        targetLuasStr,
        diffM2,
        status
      };
    });

    // Mode 1: Inject New Parcels
    const injectCandidates: InjectParcelCandidate[] = [];
    const seenCandidateKeys = new Set<string>();

    indexedLayers.forEach((layer) => {
      layer.features.forEach((fm) => {
        if (usedFeatureUids.has(fm.uid)) return;
        const hitsAnyRecord = records.some((r) => doesRecordMatchFeature(r, fm));
        if (hitsAnyRecord) return;

        const cleanDesa = String(fm.desa || '').trim().toUpperCase();
        const cleanSpan = String(fm.span || '').trim().toUpperCase();
        const cleanNobid = String(fm.nobid || '').trim();
        const cleanRawCode = fm.rawCode ? fm.rawCode.trim().toUpperCase() : '';
        const drivenCode = cleanRawCode && !cleanRawCode.startsWith('_')
          ? cleanRawCode
          : (cleanDesa && cleanSpan && cleanNobid ? `${cleanDesa}_${cleanSpan}_${cleanNobid}` : cleanRawCode);

        const dedupKey = cleanDesa && cleanSpan && cleanNobid
          ? `${normalizeDesa(cleanDesa)}|${canonicalSpanForMatch(cleanSpan)}|${normalizeNobid(cleanNobid)}`
          : drivenCode || fm.uid;
        if (seenCandidateKeys.has(dedupKey)) return;
        seenCandidateKeys.add(dedupKey);

        const props = fm.props || {};
        const namaAwal = findPropExactCaseInsensitive(props, ['namaawal', 'nama_awal']);
        const namaFinal = findPropExactCaseInsensitive(props, ['namafinal', 'nama_final']);
        const namaFallback = findPropExactCaseInsensitive(props, ['nama', 'nama_pemilik', 'pemilik']);
        const resolvedNama = (namaFinal || namaAwal || namaFallback || '').trim().toUpperCase();

        const areaRounded = useTwoDecimals ? Math.round(fm.area * 100) / 100 : Math.round(fm.area);
        const areaFormatted = useTwoDecimals ? areaRounded.toFixed(2) : String(areaRounded);

        injectCandidates.push({
          uid: fm.uid,
          postgisId: fm.postgisId,
          layerName: fm.layerName,
          driven: drivenCode,
          desa: cleanDesa,
          span: cleanSpan,
          nobid: cleanNobid,
          nama: resolvedNama,
          namaAwal: namaAwal.toUpperCase(),
          namaFinal: namaFinal.toUpperCase(),
          kecamatan: findPropExactCaseInsensitive(props, ['kecamatan', 'kec']).toUpperCase(),
          kabupaten: findPropExactCaseInsensitive(props, ['kabupaten', 'kab']).toUpperCase(),
          btsUtara: findPropExactCaseInsensitive(props, ['bts_utara', 'batas_utara', 'utara']),
          btsTimur: findPropExactCaseInsensitive(props, ['bts_timur', 'batas_timur', 'timur']),
          btsSelatan: findPropExactCaseInsensitive(props, ['bts_selatn', 'bts_selatan', 'batas_selatan', 'selatan']),
          btsBarat: findPropExactCaseInsensitive(props, ['bts_barat', 'batas_barat', 'barat']),
          areaRaw: fm.area,
          areaFormatted,
          hasValidIdentity: Boolean(cleanDesa && cleanSpan && cleanNobid)
        });
      });
    });

    // Mode 2: Custom Multi-Column Sync -> PostGIS Target Column
    const computedCustomRows: PostgisCustomSyncRow[] = [];
    const seenPostgisIds = new Set<number>();

    indexedLayers.forEach((layer) => {
      layer.features.forEach((fm) => {
        if (fm.postgisId === null) return;
        if (supabaseBidangLayer && !fm.isSupabase) return;
        const match = postgisMatchesByFeatureUid.get(fm.uid);
        if (!match) return;
        if (seenPostgisIds.has(fm.postgisId)) return;

        const composedNewVal = composeRecordValue(match.rec).trim();
        if (skipEmptyComposed && !composedNewVal) return;

        seenPostgisIds.add(fm.postgisId);
        const rawCur = findPropExactCaseInsensitive(fm.props, [targetShpColumn]);
        const currentShpVal = rawCur ? String(rawCur).trim() : '';
        const isSame = currentShpVal.toUpperCase() === composedNewVal.toUpperCase();

        computedCustomRows.push({
          uid: fm.uid,
          postgisId: fm.postgisId,
          record: match.rec,
          recordKey: match.recKey,
          desa: String(match.rec.DESA || fm.desa || '-'),
          span: String(match.rec.SPAN || fm.span || '-'),
          nobid: String(match.rec.NOBID || fm.nobid || '-'),
          currentShpVal,
          composedNewVal,
          status: isSame ? 'SAME_VALUE' : 'DIFF_VALUE'
        });
      });
    });

    return {
      areaRows: computedAreaRows,
      unmatchedFeatures: injectCandidates,
      postgisSyncRows: computedCustomRows
    };
  }, [records, indexedLayers, useTwoDecimals, supabaseBidangLayer, targetShpColumn, composeRecordValue, skipEmptyComposed]);

  // Scoped Mode 3 (Area) rows
  const scopedAreaRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return areaRows.filter((r) => {
      if (desaFilter !== '__ALL__' && !isSameDesaName(r.desa, desaFilter)) return false;
      if (q) {
        const hay = `${r.desa} ${r.span} ${r.nobid} ${r.nama} ${r.record.CODE}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [areaRows, desaFilter, searchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    const autoKeys = scopedAreaRows
      .filter((r) => (r.status === 'DIFF' || r.status === 'FORMAT_ONLY') && !r.isIntentionalZero)
      .map((r) => r.recordKey);
    setSelectedAreaKeys(new Set(autoKeys));
  }, [isOpen, desaFilter, useTwoDecimals, scopedAreaRows.length]);

  const areaCounts = useMemo(() => {
    let needsUpdate = 0, same = 0, unmatched = 0;
    scopedAreaRows.forEach((r) => {
      if (r.status === 'DIFF' || r.status === 'FORMAT_ONLY') needsUpdate++;
      else if (r.status === 'SAME') same++;
      else unmatched++;
    });
    return { total: scopedAreaRows.length, needsUpdate, same, unmatched };
  }, [scopedAreaRows]);

  const visibleAreaRows = useMemo(() => {
    if (areaTab === 'NEEDS_UPDATE') return scopedAreaRows.filter(r => r.status === 'DIFF' || r.status === 'FORMAT_ONLY');
    if (areaTab === 'SAME') return scopedAreaRows.filter(r => r.status === 'SAME');
    if (areaTab === 'UNMATCHED') return scopedAreaRows.filter(r => r.status === 'UNMATCHED');
    return scopedAreaRows;
  }, [scopedAreaRows, areaTab]);

  // Scoped Mode 1 (Inject new parcels) rows
  const scopedInjectRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unmatchedFeatures
      .filter((c) => {
        if (onlyNamedAndDesaCandidates && !c.hasValidIdentity) return false;
        if (desaFilter !== '__ALL__' && !isSameDesaName(c.desa, desaFilter)) return false;
        if (q) {
          const hay = `${c.desa} ${c.span} ${c.nobid} ${c.nama} ${c.driven}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dc = a.desa.localeCompare(b.desa, 'id-ID');
        if (dc !== 0) return dc;
        const sc = a.span.localeCompare(b.span, undefined, { numeric: true, sensitivity: 'base' });
        if (sc !== 0) return sc;
        return a.nobid.localeCompare(b.nobid, undefined, { numeric: true, sensitivity: 'base' });
      });
  }, [unmatchedFeatures, onlyNamedAndDesaCandidates, desaFilter, searchQuery]);

  // Scoped Mode 2 (PostGIS custom field sync) rows
  const scopedPostgisRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return postgisSyncRows
      .filter((r) => {
        if (desaFilter !== '__ALL__' && !isSameDesaName(r.desa, desaFilter)) return false;
        if (q) {
          const hay = `${r.desa} ${r.span} ${r.nobid} ${r.currentShpVal} ${r.composedNewVal}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dc = a.desa.localeCompare(b.desa, 'id-ID');
        if (dc !== 0) return dc;
        const sc = a.span.localeCompare(b.span, undefined, { numeric: true, sensitivity: 'base' });
        if (sc !== 0) return sc;
        return a.nobid.localeCompare(b.nobid, undefined, { numeric: true, sensitivity: 'base' });
      });
  }, [postgisSyncRows, desaFilter, searchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedPostgisUids(new Set(scopedPostgisRows.filter(r => r.status === 'DIFF_VALUE').map(r => r.uid)));
  }, [isOpen, desaFilter, targetShpColumn, selectedDbFieldKeys, effectiveSeparator, includeFieldLabels, scopedPostgisRows.length]);

  const postgisCounts = useMemo(() => {
    let diff = 0, same = 0;
    scopedPostgisRows.forEach((r) => {
      if (r.status === 'DIFF_VALUE') diff++;
      else same++;
    });
    return { diff, same, total: scopedPostgisRows.length };
  }, [scopedPostgisRows]);

  const visiblePostgisRows = useMemo(() => {
    if (postgisTab === 'DIFF_VALUE') return scopedPostgisRows.filter(r => r.status === 'DIFF_VALUE');
    if (postgisTab === 'SAME_VALUE') return scopedPostgisRows.filter(r => r.status === 'SAME_VALUE');
    return scopedPostgisRows;
  }, [scopedPostgisRows, postgisTab]);

  if (!isOpen) return null;

  const selectableAreaVisible = visibleAreaRows.filter(r => r.targetLuasStr !== null && (r.status === 'DIFF' || r.status === 'FORMAT_ONLY'));
  const selectedAreaCount = areaRows.filter(r => selectedAreaKeys.has(r.recordKey) && r.targetLuasStr !== null).length;

  const selectableInjectVisible = scopedInjectRows.filter(c => c.hasValidIdentity);
  const selectedInjectCount = unmatchedFeatures.filter(c => selectedInjectUids.has(c.uid) && c.hasValidIdentity).length;

  const selectablePostgisVisible = visiblePostgisRows;
  const selectedPostgisCount = postgisSyncRows.filter(r => selectedPostgisUids.has(r.uid)).length;

  const toggleDbField = (key: string) => {
    setSelectedDbFieldKeys((prev) =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  const moveDbField = (idx: number, dir: -1 | 1) => {
    setSelectedDbFieldKeys((prev) => {
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  };

  const handleRefreshGeo = async () => {
    if (!onRefreshSupabaseGeo || isRefreshingGeo) return;
    setIsRefreshingGeo(true);
    setResultFeedback(null);
    try {
      await onRefreshSupabaseGeo();
      setResultFeedback({
        type: 'success',
        text: 'Layer peta live dari Supabase PostGIS berhasil diperbarui.'
      });
    } catch (err: any) {
      setResultFeedback({
        type: 'error',
        text: err?.message || 'Gagal menyegarkan layer peta dari Supabase.'
      });
    } finally {
      setIsRefreshingGeo(false);
    }
  };

  const handleApplyAreaSync = async () => {
    if (isApplying || selectedAreaCount === 0) return;
    const updateMap = new Map<string, string>();
    areaRows.forEach((r) => {
      if (selectedAreaKeys.has(r.recordKey) && r.targetLuasStr !== null) {
        updateMap.set(r.recordKey, r.targetLuasStr);
      }
    });
    if (updateMap.size === 0) return;

    const scopeLabel = desaFilter === '__ALL__' ? 'Semua Desa' : `Desa ${desaFilter}`;
    if (!window.confirm(
      `Terapkan penyesuaian LUAS dari geometri peta untuk ${updateMap.size} bidang (${scopeLabel}) ke Database & Google Spreadsheet?`
    )) {
      return;
    }

    setIsApplying(true);
    setResultFeedback(null);
    try {
      const nextRecords = records.map((rec) => {
        const key = getRecordUniqueKey(rec);
        const nextLuas = updateMap.get(key);
        if (nextLuas === undefined) return rec;
        return { ...rec, LUAS: nextLuas, _lastModified: Date.now() };
      });
      await onSaveUpdatedRecords(
        nextRecords,
        `Sync Luas Peta -> Danom (${updateMap.size} bidang, ${scopeLabel}, ${useTwoDecimals ? '2 desimal' : 'bulat'})`
      );
      setResultFeedback({
        type: 'success',
        text: `Berhasil menyesuaikan luas ${updateMap.size} bidang sesuai geometri peta!`
      });
    } catch (err: any) {
      setResultFeedback({ type: 'error', text: err?.message || 'Gagal menerapkan penyesuaian luas.' });
    } finally {
      setIsApplying(false);
    }
  };

  const handleApplyInjectNewParcels = async () => {
    if (isApplying || selectedInjectCount === 0) return;
    const chosen = unmatchedFeatures.filter(c => selectedInjectUids.has(c.uid) && c.hasValidIdentity);
    if (chosen.length === 0) return;

    if (!window.confirm(
      `Inject ${chosen.length} bidang baru dari peta ke Database Daftar Nominatif & Google Spreadsheet?\n\nLuas tanah terhitung otomatis (${useTwoDecimals ? '2 desimal' : 'bulat'}) dan kolom DESA, SPAN, NOBID, DRIVEN, serta NAMA AWAL akan langsung terisi.`
    )) {
      return;
    }

    setIsApplying(true);
    setResultFeedback(null);
    try {
      const existingKeys = new Set(records.map(r => getRecordUniqueKey(r)));
      const newRecords: LandRecord[] = [];
      chosen.forEach((c) => {
        const base = createEmptyRecord();
        const code = c.driven || `${c.desa}_${c.span}_${c.nobid}`;
        const built: LandRecord = {
          ...base,
          CODE: code,
          DESA: c.desa,
          SPAN: c.span,
          NOBID: c.nobid,
          LUAS: c.areaFormatted,
          NAMA: c.nama,
          KECAMATAN: c.kecamatan,
          KABUPATEN: c.kabupaten,
          BATAS_UTARA: c.btsUtara,
          BATAS_TIMUR: c.btsTimur,
          BATAS_SELATAN: c.btsSelatan,
          BATAS_BARAT: c.btsBarat,
          QC_STATUS: 'PENDING',
          AJUKAN_QC: 'BELUM',
          _lastModified: Date.now()
        };
        const recKey = getRecordUniqueKey(built);
        if (!existingKeys.has(recKey)) {
          existingKeys.add(recKey);
          newRecords.push(built);
        }
      });

      if (newRecords.length === 0) {
        throw new Error('Seluruh bidang terpilih ternyata sudah terdaftar di database.');
      }

      const combined = [...records, ...newRecords];
      await onSaveUpdatedRecords(
        combined,
        `Inject ${newRecords.length} Bidang Baru dari Peta PostGIS -> Danom`
      );
      setSelectedInjectUids(new Set());
      setResultFeedback({
        type: 'success',
        text: `Berhasil meng-inject ${newRecords.length} bidang baru (Nama Awal, Desa, Span, No.Bid, DRIVEN & Luas otomatis) ke Database & Google Sheets!`
      });
    } catch (err: any) {
      setResultFeedback({ type: 'error', text: err?.message || 'Gagal inject bidang baru ke database.' });
    } finally {
      setIsApplying(false);
    }
  };

  const handleApplyCustomToPostgis = async () => {
    if (isApplying || selectedPostgisCount === 0 || !activeSupabaseTable || !targetShpColumn) return;
    if (selectedDbFieldKeys.length === 0) {
      setResultFeedback({ type: 'error', text: 'Pilih minimal 1 kolom database sumber terlebih dahulu.' });
      return;
    }

    const chosen = postgisSyncRows.filter(r => selectedPostgisUids.has(r.uid));
    if (chosen.length === 0) return;

    if (activeTargetColMeta?.is_numeric && selectedDbFieldKeys.length > 1) {
      setResultFeedback({
        type: 'error',
        text: `Kolom SHP "${targetShpColumn}" bertipe angka (${activeTargetColMeta.data_type}), jadi hanya bisa menerima 1 kolom nilai numerik (bukan gabungan multi-kolom teks). Pilih kolom teks seperti "ket", "namafinal", "jenisbang", atau "Ket_Batas".`
      });
      return;
    }

    if (!window.confirm(
      `Suntikkan data (${selectedDbFieldKeys.join(' + ')}) ke kolom SHP "${targetShpColumn}" pada ${chosen.length} baris di Supabase PostGIS "${activeSupabaseTable}"?`
    )) {
      return;
    }

    setIsApplying(true);
    setResultFeedback(null);
    try {
      const updates = chosen.map((r) => ({
        id: r.postgisId,
        val: r.composedNewVal
      }));
      const res = await syncPostgisCustomField({
        tableName: activeSupabaseTable,
        targetColumn: targetShpColumn,
        updates
      });
      if (onRefreshSupabaseGeo) {
        await onRefreshSupabaseGeo();
      }
      setResultFeedback({
        type: 'success',
        text: `Berhasil menyuntikkan ${res.updated_count} baris ke kolom SHP "${res.target_column || targetShpColumn}" pada tabel "${activeSupabaseTable}" di Supabase PostGIS!`
      });
    } catch (err: any) {
      setResultFeedback({ type: 'error', text: err?.message || `Gagal menyuntikkan data ke kolom "${targetShpColumn}" PostGIS.` });
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-6xl max-h-[92vh] bg-slate-900 border border-white/15 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-950 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shrink-0">
              <Layers className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-black text-white truncate">
                Sinkronisasi 2 Arah: Peta PostGIS ↔ Database Nominatif (Admin)
              </h3>
              <p className="text-xs text-slate-400 truncate">
                Inject bidang hasil pemotongan baru ke DB web, suntik data custom (multi-kolom + pemisah) ke kolom SHP PostGIS, &amp; samakan luas dari peta.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onRefreshSupabaseGeo && (
              <button
                type="button"
                onClick={handleRefreshGeo}
                disabled={isRefreshingGeo || isApplying}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 border border-sky-500/30 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-40"
                title="Tarik ulang data terbaru langsung dari PostgreSQL / Supabase PostGIS"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingGeo ? 'animate-spin' : ''}`} />
                <span>{isRefreshingGeo ? 'Menarik Peta...' : 'Refresh Peta Live'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-40"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 3-Mode Top Tabs */}
        <div className="px-4 pt-3 bg-slate-950/70 border-b border-white/10 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => { setModalMode('INJECT_NEW_PARCELS'); setResultFeedback(null); }}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-black flex items-center gap-2 border-b-2 transition cursor-pointer ${
              modalMode === 'INJECT_NEW_PARCELS'
                ? 'bg-slate-900 text-emerald-400 border-emerald-400'
                : 'text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <PlusCircle className="w-4 h-4" />
            <span>1. Inject Bidang Baru (Peta → DB Web)</span>
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-mono">
              {unmatchedFeatures.filter(c => c.hasValidIdentity).length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => { setModalMode('INJECT_CUSTOM_TO_POSTGIS'); setResultFeedback(null); }}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-black flex items-center gap-2 border-b-2 transition cursor-pointer ${
              modalMode === 'INJECT_CUSTOM_TO_POSTGIS'
                ? 'bg-slate-900 text-sky-400 border-sky-400'
                : 'text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <UploadCloud className="w-4 h-4" />
            <span>2. Suntik Data Custom ke SHP PostGIS</span>
            <span className="px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-300 text-[10px] font-mono">
              {postgisSyncRows.filter(r => r.status === 'DIFF_VALUE').length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => { setModalMode('AREA_TO_DANOM'); setResultFeedback(null); }}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-black flex items-center gap-2 border-b-2 transition cursor-pointer ${
              modalMode === 'AREA_TO_DANOM'
                ? 'bg-slate-900 text-amber-400 border-amber-400'
                : 'text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <Layers className="w-4 h-4" />
            <span>3. Sesuaikan Luas Danom ← Peta</span>
            <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-mono">
              {areaRows.filter(r => r.status === 'DIFF' || r.status === 'FORMAT_ONLY').length}
            </span>
          </button>
        </div>

        {/* Filter & Controls Bar */}
        <div className="p-4 bg-slate-900/90 border-b border-white/10 space-y-3 overflow-y-auto max-h-[42vh]">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={desaFilter}
              onChange={(e) => setDesaFilter(e.target.value)}
              className="px-3 py-1.5 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
            >
              <option value="__ALL__">Semua Desa ({desaOptions.length} Desa)</option>
              {desaOptions.map((d) => (
                <option key={d} value={d}>Desa {d}</option>
              ))}
            </select>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari Desa, Span, No. Bidang, Nama, DRIVEN..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-white/15 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            {modalMode !== 'INJECT_CUSTOM_TO_POSTGIS' && (
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border border-white/15 text-xs text-slate-200 font-semibold cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useTwoDecimals}
                  onChange={(e) => setUseTwoDecimals(e.target.checked)}
                  className="accent-emerald-500 rounded cursor-pointer"
                />
                <span>2 Digit Desimal (.00)</span>
              </label>
            )}

            {modalMode === 'INJECT_NEW_PARCELS' && (
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border border-white/15 text-xs text-slate-200 font-semibold cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyNamedAndDesaCandidates}
                  onChange={(e) => setOnlyNamedAndDesaCandidates(e.target.checked)}
                  className="accent-emerald-500 rounded cursor-pointer"
                />
                <span>Hanya yang Lengkap Desa/Span/NoBid</span>
              </label>
            )}
          </div>

          {/* Mode 2: Custom SHP Column + Multi-Column DB Field Picker + Separator Builder */}
          {modalMode === 'INJECT_CUSTOM_TO_POSTGIS' && (
            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-sky-500/25 space-y-3">
              {/* Row A: Target SHP Column, Quick Preset, Separator, Options */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-[10px] font-extrabold text-sky-300 uppercase tracking-wider mb-1">
                    1. Kolom Tujuan di SHP PostGIS (Non-Kunci)
                  </label>
                  <select
                    value={targetShpColumn}
                    onChange={(e) => setTargetShpColumn(e.target.value)}
                    className="w-full px-3 py-1.5 bg-slate-900 border border-sky-500/40 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-sky-400"
                  >
                    {availableTargetColumns.map((col) => (
                      <option key={col.column_name} value={col.column_name}>
                        {col.column_name} {col.is_numeric ? '[Angka]' : '[Teks]'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-extrabold text-sky-300 uppercase tracking-wider mb-1">
                    2. Pemisah Antar Kolom (Separator)
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      value={separatorPresetId}
                      onChange={(e) => setSeparatorPresetId(e.target.value)}
                      className="flex-1 px-3 py-1.5 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-sky-400"
                    >
                      {SEPARATOR_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                    {separatorPresetId === 'CUSTOM' && (
                      <input
                        type="text"
                        value={customSeparator}
                        onChange={(e) => setCustomSeparator(e.target.value)}
                        placeholder="mis.  • "
                        className="w-24 px-2.5 py-1.5 bg-slate-900 border border-sky-500/40 rounded-xl text-xs font-mono text-white focus:outline-none"
                      />
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTargetShpColumn('namafinal');
                      setSelectedDbFieldKeys(['NAMA']);
                      setIncludeFieldLabels(false);
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-[11px] font-bold cursor-pointer"
                    title="Preset cepat isi kolom namafinal dengan NAMA pemilik terbaru"
                  >
                    Preset: namafinal ← NAMA
                  </button>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/10 text-[11px] text-slate-200 font-semibold cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeFieldLabels}
                      onChange={(e) => setIncludeFieldLabels(e.target.checked)}
                      className="accent-sky-500 cursor-pointer"
                    />
                    <span>Pakai Label Kolom</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/10 text-[11px] text-slate-200 font-semibold cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={skipEmptyComposed}
                      onChange={(e) => setSkipEmptyComposed(e.target.checked)}
                      className="accent-sky-500 cursor-pointer"
                    />
                    <span>Lewati Jika Kosong</span>
                  </label>
                </div>
              </div>

              {/* Row B: Ordered Active DB Fields */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">
                  <span>3. Kolom Database Sumber ({selectedDbFieldKeys.length} Dipilih — Klik Chip di Bawah untuk Tambah/Hapus)</span>
                  {selectedDbFieldKeys.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDbFieldKeys([])}
                      className="text-rose-400 hover:text-rose-300 underline cursor-pointer"
                    >
                      Kosongkan Pilihan
                    </button>
                  )}
                </div>

                {selectedDbFieldKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-slate-900/90 border border-sky-500/25">
                    {selectedDbFieldKeys.map((k, idx) => {
                      const def = DB_INJECTABLE_FIELDS.find(f => f.key === k);
                      if (!def) return null;
                      return (
                        <div
                          key={k}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-200 text-[11px] font-bold"
                        >
                          <span className="text-[10px] font-mono text-amber-300">{idx + 1}.</span>
                          <span>{def.shortLabel}</span>
                          {idx > 0 && (
                            <button
                              type="button"
                              onClick={() => moveDbField(idx, -1)}
                              className="p-0.5 hover:text-white cursor-pointer"
                              title="Geser ke kiri"
                            >
                              <ArrowLeft className="w-3 h-3" />
                            </button>
                          )}
                          {idx < selectedDbFieldKeys.length - 1 && (
                            <button
                              type="button"
                              onClick={() => moveDbField(idx, 1)}
                              className="p-0.5 hover:text-white cursor-pointer"
                              title="Geser ke kanan"
                            >
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleDbField(k)}
                            className="p-0.5 text-rose-300 hover:text-rose-200 cursor-pointer"
                            title="Hapus kolom ini"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Selectable Field Pool */}
                <div className="flex flex-wrap gap-1.5">
                  {DB_INJECTABLE_FIELDS.map((def) => {
                    const active = selectedDbFieldKeys.includes(def.key);
                    return (
                      <button
                        key={def.key}
                        type="button"
                        onClick={() => toggleDbField(def.key)}
                        className={`px-2 py-1 rounded-lg text-[10.5px] font-semibold border transition cursor-pointer ${
                          active
                            ? 'bg-sky-500 text-slate-950 border-sky-300 font-black'
                            : 'bg-slate-900 text-slate-300 border-white/10 hover:border-sky-400/50 hover:text-white'
                        }`}
                      >
                        {active ? '✓ ' : '+ '}
                        {def.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Filter tabs for PostGIS sync rows */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPostgisTab('DIFF_VALUE')}
                    className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                      postgisTab === 'DIFF_VALUE'
                        ? 'bg-sky-500 text-slate-950 border-sky-400'
                        : 'bg-slate-900 text-sky-300 border-sky-500/25 hover:bg-slate-800'
                    }`}
                  >
                    Siap Suntik / Berbeda ({postgisCounts.diff})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPostgisTab('SAME_VALUE')}
                    className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                      postgisTab === 'SAME_VALUE'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                        : 'bg-slate-900 text-emerald-300 border-emerald-500/25 hover:bg-slate-800'
                    }`}
                  >
                    Sudah Sama ({postgisCounts.same})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPostgisTab('ALL')}
                    className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                      postgisTab === 'ALL'
                        ? 'bg-white text-slate-950 border-white'
                        : 'bg-slate-900 text-slate-300 border-white/15 hover:bg-slate-800'
                    }`}
                  >
                    Semua ({postgisCounts.total})
                  </button>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-white/10 text-slate-300 font-mono">
                  Tabel: <strong className="text-sky-300">{activeSupabaseTable || 'Tidak terhubung'}</strong>
                </span>
              </div>
            </div>
          )}

          {/* Mode 3 Sub-tabs */}
          {modalMode === 'AREA_TO_DANOM' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAreaTab('NEEDS_UPDATE')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    areaTab === 'NEEDS_UPDATE'
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-950 text-amber-300 border-amber-500/25 hover:bg-slate-800'
                  }`}
                >
                  Perlu Disesuaikan ({areaCounts.needsUpdate})
                </button>
                <button
                  type="button"
                  onClick={() => setAreaTab('SAME')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    areaTab === 'SAME'
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-950 text-emerald-300 border-emerald-500/25 hover:bg-slate-800'
                  }`}
                >
                  Sudah Sama ({areaCounts.same})
                </button>
                <button
                  type="button"
                  onClick={() => setAreaTab('UNMATCHED')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    areaTab === 'UNMATCHED'
                      ? 'bg-rose-500 text-white border-rose-400'
                      : 'bg-slate-950 text-rose-300 border-rose-500/25 hover:bg-slate-800'
                  }`}
                >
                  Belum Ada di Peta ({areaCounts.unmatched})
                </button>
                <button
                  type="button"
                  onClick={() => setAreaTab('ALL')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    areaTab === 'ALL'
                      ? 'bg-sky-500 text-slate-950 border-sky-400'
                      : 'bg-slate-950 text-slate-300 border-white/15 hover:bg-slate-800'
                  }`}
                >
                  Semua ({areaCounts.total})
                </button>
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/10 border border-sky-500/25 text-sky-300 font-medium">
                <Info className="w-3.5 h-3.5 shrink-0" />
                <span>Poligon baru di peta dapat di-inject di Tab 1</span>
              </div>
            </div>
          )}

          {/* Mode 1 Sub-header */}
          {modalMode === 'INJECT_NEW_PARCELS' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 font-medium">
                <Info className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Menampilkan <strong>{scopedInjectRows.length}</strong> poligon peta yang belum masuk Database Web. <strong>Centang manual</strong> bidang yang ingin di-inject (luas terhitung otomatis).
                </span>
              </div>
              {selectableInjectVisible.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = new Set(selectedInjectUids);
                    const allChecked = selectableInjectVisible.every(c => next.has(c.uid));
                    if (allChecked) selectableInjectVisible.forEach(c => next.delete(c.uid));
                    else selectableInjectVisible.forEach(c => next.add(c.uid));
                    setSelectedInjectUids(next);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 font-bold cursor-pointer"
                >
                  {selectableInjectVisible.every(c => selectedInjectUids.has(c.uid))
                    ? 'Batal Centang Semua'
                    : `Centang Semua Tampil (${selectableInjectVisible.length})`}
                </button>
              )}
            </div>
          )}

          {bidangLayers.length === 0 && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>Belum ada layer GeoJSON / PostGIS tipe bidang yang termuat. Klik "Refresh Peta Live" atau pastikan koneksi Supabase / Drive GeoJSON aktif.</span>
            </div>
          )}

          {resultFeedback && (
            <div
              className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                resultFeedback.type === 'success'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
              }`}
            >
              {resultFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{resultFeedback.text}</span>
            </div>
          )}
        </div>

        {/* Table Body per Active Mode */}
        <div className="flex-1 overflow-auto p-3 bg-slate-950/60">
          {modalMode === 'INJECT_NEW_PARCELS' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-900 text-slate-300 text-[10px] uppercase tracking-wider z-10 border-b border-white/15">
                <tr>
                  <th className="py-2 px-2.5 w-10 text-center">Pilih</th>
                  <th className="py-2 px-2">Desa / Span / No. Bid</th>
                  <th className="py-2 px-2">Kode DRIVEN</th>
                  <th className="py-2 px-2">Nama Awal / Peta</th>
                  <th className="py-2 px-2 text-right">Luas Auto-Calculate</th>
                  <th className="py-2 px-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {scopedInjectRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500 text-xs">
                      Semua poligon beridentitas lengkap pada filter ini sudah masuk Database Nominatif.
                    </td>
                  </tr>
                ) : (
                  scopedInjectRows.map((cand) => {
                    const isChecked = selectedInjectUids.has(cand.uid);
                    return (
                      <tr
                        key={cand.uid}
                        onClick={() => {
                          if (!cand.hasValidIdentity) return;
                          setSelectedInjectUids((prev) => {
                            const next = new Set(prev);
                            if (next.has(cand.uid)) next.delete(cand.uid);
                            else next.add(cand.uid);
                            return next;
                          });
                        }}
                        className={`transition-colors ${
                          cand.hasValidIdentity ? 'cursor-pointer hover:bg-white/5' : 'opacity-60'
                        } ${isChecked ? 'bg-emerald-950/30' : ''}`}
                      >
                        <td className="py-2 px-2.5 text-center">
                          {cand.hasValidIdentity ? (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}}
                              className="accent-emerald-500 cursor-pointer"
                            />
                          ) : (
                            <span className="text-slate-600">-</span>
                          )}
                        </td>
                        <td className="py-2 px-2 font-mono">
                          <div className="font-bold text-white">No. {cand.nobid || '-'}</div>
                          <div className="text-[10px] text-slate-400">
                            {cand.desa || '(Tanpa Desa)'} &bull; {cand.span || '(Tanpa Span)'}
                          </div>
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] text-amber-300">
                          {cand.driven || '-'}
                        </td>
                        <td className="py-2 px-2">
                          <div className="font-semibold text-slate-100">
                            {cand.nama || <span className="text-slate-500 italic">Nama Awal Kosong</span>}
                          </div>
                          {cand.namaFinal && cand.namaAwal && cand.namaFinal !== cand.namaAwal && (
                            <div className="text-[10px] text-slate-400">Awal: {cand.namaAwal}</div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-emerald-400">
                          {cand.areaFormatted} m²
                        </td>
                        <td className="py-2 px-2 text-right">
                          {cand.hasValidIdentity ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                              Siap Inject
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                              Identitas Belum Lengkap
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {modalMode === 'INJECT_CUSTOM_TO_POSTGIS' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-900 text-slate-300 text-[10px] uppercase tracking-wider z-10 border-b border-white/15">
                <tr>
                  <th className="py-2 px-2.5 w-10 text-center">
                    {selectablePostgisVisible.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const keys = selectablePostgisVisible.map(r => r.uid);
                          const allSel = keys.every(k => selectedPostgisUids.has(k));
                          setSelectedPostgisUids((prev) => {
                            const next = new Set(prev);
                            if (allSel) keys.forEach(k => next.delete(k));
                            else keys.forEach(k => next.add(k));
                            return next;
                          });
                        }}
                        className="text-sky-400 hover:text-sky-300 cursor-pointer inline-flex items-center justify-center"
                      >
                        {selectablePostgisVisible.every(r => selectedPostgisUids.has(r.uid)) ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </th>
                  <th className="py-2 px-2">ID / Desa / Span / No.</th>
                  <th className="py-2 px-2">Nilai SHP (<span className="text-amber-300">{targetShpColumn}</span>) Saat Ini</th>
                  <th className="py-2 px-2 text-center w-8"></th>
                  <th className="py-2 px-2">Hasil Gabungan Data DB → <span className="text-sky-300">{targetShpColumn}</span></th>
                  <th className="py-2 px-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visiblePostgisRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500 text-xs">
                      {selectedDbFieldKeys.length === 0
                        ? 'Pilih minimal 1 kolom database sumber di panel atas.'
                        : 'Tidak ada baris PostGIS yang cocok pada filter ini.'}
                    </td>
                  </tr>
                ) : (
                  visiblePostgisRows.map((row) => {
                    const isChecked = selectedPostgisUids.has(row.uid);
                    return (
                      <tr
                        key={row.uid}
                        onClick={() => {
                          setSelectedPostgisUids((prev) => {
                            const next = new Set(prev);
                            if (next.has(row.uid)) next.delete(row.uid);
                            else next.add(row.uid);
                            return next;
                          });
                        }}
                        className={`cursor-pointer hover:bg-white/5 transition-colors ${isChecked ? 'bg-sky-950/25' : ''}`}
                      >
                        <td className="py-2 px-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {}}
                            className="accent-sky-500 cursor-pointer"
                          />
                        </td>
                        <td className="py-2 px-2 font-mono whitespace-nowrap">
                          <div className="font-bold text-white">No. {row.nobid} <span className="text-[10px] text-slate-400">(PG #{row.postgisId})</span></div>
                          <div className="text-[10px] text-slate-400">{row.desa} &bull; {row.span}</div>
                        </td>
                        <td className="py-2 px-2 text-slate-300 max-w-[260px] whitespace-pre-wrap break-words">
                          {row.currentShpVal || <span className="text-slate-500 italic">Kosong</span>}
                        </td>
                        <td className="py-2 px-2 text-center text-slate-500">
                          <ArrowRight className="w-3.5 h-3.5 inline" />
                        </td>
                        <td className="py-2 px-2 font-semibold text-sky-300 max-w-[340px] whitespace-pre-wrap break-words">
                          {row.composedNewVal || <span className="text-slate-500 italic">Kosong (Akan di-NULL-kan)</span>}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap">
                          {row.status === 'DIFF_VALUE' ? (
                            <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-bold">
                              Siap Suntik
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                              Sudah Sama
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {modalMode === 'AREA_TO_DANOM' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-900 text-slate-300 text-[10px] uppercase tracking-wider z-10 border-b border-white/15">
                <tr>
                  <th className="py-2 px-2.5 w-10 text-center">
                    {selectableAreaVisible.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const keys = selectableAreaVisible.map(r => r.recordKey);
                          const allSel = keys.every(k => selectedAreaKeys.has(k));
                          setSelectedAreaKeys((prev) => {
                            const next = new Set(prev);
                            if (allSel) keys.forEach(k => next.delete(k));
                            else keys.forEach(k => next.add(k));
                            return next;
                          });
                        }}
                        className="text-emerald-400 hover:text-emerald-300 cursor-pointer inline-flex items-center justify-center"
                      >
                        {selectableAreaVisible.every(r => selectedAreaKeys.has(r.recordKey)) ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </th>
                  <th className="py-2 px-2">Desa / Span / No.</th>
                  <th className="py-2 px-2">Nama Pemilik</th>
                  <th className="py-2 px-2 text-right">Luas Danom Saat Ini</th>
                  <th className="py-2 px-2 text-center w-8"></th>
                  <th className="py-2 px-2 text-right">Luas Geometri Peta</th>
                  <th className="py-2 px-2 text-right">Selisih / Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visibleAreaRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500 text-xs">
                      Tidak ada data bidang pada filter ini.
                    </td>
                  </tr>
                ) : (
                  visibleAreaRows.map((row) => {
                    const canSelect = row.targetLuasStr !== null && (row.status === 'DIFF' || row.status === 'FORMAT_ONLY');
                    const isChecked = selectedAreaKeys.has(row.recordKey);
                    return (
                      <tr
                        key={row.recordKey}
                        onClick={() => {
                          if (!canSelect) return;
                          setSelectedAreaKeys((prev) => {
                            const next = new Set(prev);
                            if (next.has(row.recordKey)) next.delete(row.recordKey);
                            else next.add(row.recordKey);
                            return next;
                          });
                        }}
                        className={`transition-colors ${
                          canSelect ? 'cursor-pointer hover:bg-white/5' : 'opacity-75'
                        } ${isChecked ? 'bg-emerald-950/25' : ''}`}
                      >
                        <td className="py-2 px-2.5 text-center">
                          {canSelect ? (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}}
                              className="accent-emerald-500 cursor-pointer"
                            />
                          ) : (
                            <span className="text-slate-600">-</span>
                          )}
                        </td>
                        <td className="py-2 px-2 font-mono">
                          <div className="font-bold text-white flex items-center gap-1.5">
                            <span>No. {row.nobid}</span>
                            {row.matchedFeatureCount > 1 && (
                              <span className="px-1 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[9px]">
                                {row.matchedFeatureCount} poligon
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {row.desa} &bull; {row.span}
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <div className="font-semibold text-slate-200 max-w-[220px] truncate">{row.nama}</div>
                          {row.isIntentionalZero && (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[9px] font-bold">
                              Tanpa Tanah (Luas 0) — Unchecked Default
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-300">
                          {row.currentLuasRaw ? `${row.currentLuasRaw} m²` : <span className="text-slate-500 italic">Kosong</span>}
                        </td>
                        <td className="py-2 px-2 text-center text-slate-500">
                          <ArrowRight className="w-3.5 h-3.5 inline" />
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-emerald-400">
                          {row.targetLuasStr ? `${row.targetLuasStr} m²` : <span className="text-rose-400 font-normal">Tidak ditemukan</span>}
                        </td>
                        <td className="py-2 px-2 text-right font-mono">
                          {row.status === 'SAME' && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                              Sudah Sama
                            </span>
                          )}
                          {row.status === 'FORMAT_ONLY' && (
                            <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-bold">
                              Seragamkan (.00)
                            </span>
                          )}
                          {row.status === 'DIFF' && row.diffM2 !== null && (
                            <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-bold">
                              {row.diffM2 >= 0 ? '+' : ''}{row.diffM2.toFixed(2)} m²
                            </span>
                          )}
                          {row.status === 'UNMATCHED' && (
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                              Dilewati
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-950 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-400 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
            {modalMode === 'INJECT_NEW_PARCELS' && (
              <span>
                <strong className="text-white">{selectedInjectCount}</strong> bidang baru dicentang untuk di-inject ke Database Web.
              </span>
            )}
            {modalMode === 'INJECT_CUSTOM_TO_POSTGIS' && (
              <span>
                <strong className="text-white">{selectedPostgisCount}</strong> baris siap disuntik ke kolom <code className="text-sky-300">{targetShpColumn}</code> PostGIS.
              </span>
            )}
            {modalMode === 'AREA_TO_DANOM' && (
              <span>
                <strong className="text-white">{selectedAreaCount}</strong> bidang dipilih untuk disamakan luasnya dengan peta.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-white/10 transition cursor-pointer disabled:opacity-40"
            >
              Tutup
            </button>

            {modalMode === 'INJECT_NEW_PARCELS' && (
              <button
                type="button"
                onClick={handleApplyInjectNewParcels}
                disabled={isApplying || selectedInjectCount === 0}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-black shadow-lg shadow-emerald-500/20 flex items-center gap-2 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isApplying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Meng-inject ke Database &amp; Sheets...</span>
                  </>
                ) : (
                  <>
                    <PlusCircle className="w-4 h-4" />
                    <span>Inject {selectedInjectCount} Bidang Baru ke DB</span>
                  </>
                )}
              </button>
            )}

            {modalMode === 'INJECT_CUSTOM_TO_POSTGIS' && (
              <button
                type="button"
                onClick={handleApplyCustomToPostgis}
                disabled={isApplying || selectedPostgisCount === 0 || !activeSupabaseTable || selectedDbFieldKeys.length === 0}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-slate-950 text-xs font-black shadow-lg shadow-sky-500/20 flex items-center gap-2 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isApplying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Menyuntik ke PostGIS...</span>
                  </>
                ) : (
                  <>
                    <UploadCloud className="w-4 h-4" />
                    <span>Suntik {selectedPostgisCount} Baris ke "{targetShpColumn}"</span>
                  </>
                )}
              </button>
            )}

            {modalMode === 'AREA_TO_DANOM' && (
              <button
                type="button"
                onClick={handleApplyAreaSync}
                disabled={isApplying || selectedAreaCount === 0}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 text-xs font-black shadow-lg shadow-amber-500/20 flex items-center gap-2 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isApplying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Menyimpan ke Database &amp; Sheets...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Terapkan Penyesuaian Luas ({selectedAreaCount} Bidang)</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
