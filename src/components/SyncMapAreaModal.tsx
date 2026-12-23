import React, { useMemo, useState, useEffect } from 'react';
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
  RefreshCw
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
  syncPostgisNamaFinal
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

type ModalMode = 'AREA_TO_DANOM' | 'INJECT_NEW_PARCELS' | 'INJECT_NAMES_TO_POSTGIS';
type MatchStatus = 'DIFF' | 'FORMAT_ONLY' | 'SAME' | 'UNMATCHED';
type AreaFilterTab = 'NEEDS_UPDATE' | 'SAME' | 'UNMATCHED' | 'ALL';
type NameFilterTab = 'DIFF_NAME' | 'SAME_NAME' | 'ALL';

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

interface PostgisNameSyncRow {
  uid: string;
  postgisId: number;
  record: LandRecord;
  recordKey: string;
  desa: string;
  span: string;
  nobid: string;
  danomNama: string;
  postgisNamaAwal: string;
  postgisNamaFinal: string;
  status: 'DIFF_NAME' | 'SAME_NAME';
}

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

  let featNobid = cMapping?.nobid && props[cMapping.nobid] !== undefined ? String(props[cMapping.nobid] || '').trim() : '';
  if (!featNobid) featNobid = findPropInObj(props, ['nobid', 'nobiddc', 'nobiddis', 'nobidis', 'no_bidang', 'no_bid', 'no_persil', 'persil', 'nomorbidang', 'nomerbidang', 'nib', 'nomor', 'nomer']);
  if (!featNobid && compound?.nobid) featNobid = compound.nobid;

  return { rawCode, compound, featDesa, featSpan, featNobid };
}

/**
 * Menu khusus Admin untuk sinkronisasi 2 arah antara Peta (GeoJSON / Supabase PostGIS) & Database Daftar Nominatif:
 * 1) Luas Peta -> Danom (update LUAS record yang sudah ada sesuai geometri poligon)
 * 2) Inject Bidang Baru (Peta -> Danom, wajib dicentang, auto-calculate luas)
 * 3) Suntik Nama Update (Danom -> PostGIS kolom namafinal)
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
  const [nameTab, setNameTab] = useState<NameFilterTab>('DIFF_NAME');
  const [onlyNamedAndDesaCandidates, setOnlyNamedAndDesaCandidates] = useState<boolean>(true);

  const [selectedAreaKeys, setSelectedAreaKeys] = useState<Set<string>>(new Set());
  const [selectedInjectUids, setSelectedInjectUids] = useState<Set<string>>(new Set());
  const [selectedNameUids, setSelectedNameUids] = useState<Set<string>>(new Set());

  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [isRefreshingGeo, setIsRefreshingGeo] = useState<boolean>(false);
  const [resultFeedback, setResultFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDesaFilter(initialDesa || '__ALL__');
    setSearchQuery('');
    setAreaTab('NEEDS_UPDATE');
    setNameTab('DIFF_NAME');
    setResultFeedback(null);
    setUseTwoDecimals(true);
    setSelectedInjectUids(new Set());
  }, [isOpen, initialDesa]);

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

  // Check if a LandRecord matches a feature meta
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

  // Compute Area Sync rows + Unmatched map features (candidates for Injection!) + PostGIS Name Sync rows
  const { areaRows, unmatchedFeatures, nameSyncRows } = useMemo(() => {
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

    // Mode 2: Any polygon feature in primary layer(s) not matched by any existing record
    const injectCandidates: InjectParcelCandidate[] = [];
    const seenCandidateKeys = new Set<string>();

    indexedLayers.forEach((layer) => {
      layer.features.forEach((fm) => {
        if (usedFeatureUids.has(fm.uid)) return;
        // Double check against records directly in case another layer claimed the record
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

    // Mode 3: Matched PostGIS rows with integer `id` vs Danom `record.NAMA`
    const computedNameRows: PostgisNameSyncRow[] = [];
    const seenPostgisIds = new Set<number>();

    indexedLayers.forEach((layer) => {
      layer.features.forEach((fm) => {
        if (fm.postgisId === null) return;
        if (supabaseBidangLayer && !fm.isSupabase) return;
        const match = postgisMatchesByFeatureUid.get(fm.uid);
        if (!match) return;
        if (seenPostgisIds.has(fm.postgisId)) return;

        const danomNama = String(match.rec.NAMA || '').trim().toUpperCase();
        if (!danomNama || danomNama === '-') return;

        seenPostgisIds.add(fm.postgisId);
        const pgNamaAwal = findPropExactCaseInsensitive(fm.props, ['namaawal', 'nama_awal']).toUpperCase();
        const pgNamaFinal = findPropExactCaseInsensitive(fm.props, ['namafinal', 'nama_final']).toUpperCase();
        const isSame = danomNama === pgNamaFinal;

        computedNameRows.push({
          uid: fm.uid,
          postgisId: fm.postgisId,
          record: match.rec,
          recordKey: match.recKey,
          desa: String(match.rec.DESA || fm.desa || '-'),
          span: String(match.rec.SPAN || fm.span || '-'),
          nobid: String(match.rec.NOBID || fm.nobid || '-'),
          danomNama,
          postgisNamaAwal: pgNamaAwal,
          postgisNamaFinal: pgNamaFinal,
          status: isSame ? 'SAME_NAME' : 'DIFF_NAME'
        });
      });
    });

    return {
      areaRows: computedAreaRows,
      unmatchedFeatures: injectCandidates,
      nameSyncRows: computedNameRows
    };
  }, [records, indexedLayers, useTwoDecimals, supabaseBidangLayer]);

  // Scoped Mode 1 rows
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

  // Auto-select mismatched non-zero-asset rows in Mode 1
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

  // Scoped Mode 2 rows (Inject new parcels)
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

  // Scoped Mode 3 rows (Name sync to PostGIS)
  const scopedNameRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return nameSyncRows
      .filter((r) => {
        if (desaFilter !== '__ALL__' && !isSameDesaName(r.desa, desaFilter)) return false;
        if (q) {
          const hay = `${r.desa} ${r.span} ${r.nobid} ${r.danomNama} ${r.postgisNamaFinal} ${r.postgisNamaAwal}`.toLowerCase();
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
  }, [nameSyncRows, desaFilter, searchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedNameUids(new Set(scopedNameRows.filter(r => r.status === 'DIFF_NAME').map(r => r.uid)));
  }, [isOpen, desaFilter, scopedNameRows.length]);

  const nameCounts = useMemo(() => {
    let diff = 0, same = 0;
    scopedNameRows.forEach((r) => {
      if (r.status === 'DIFF_NAME') diff++;
      else same++;
    });
    return { diff, same, total: scopedNameRows.length };
  }, [scopedNameRows]);

  const visibleNameRows = useMemo(() => {
    if (nameTab === 'DIFF_NAME') return scopedNameRows.filter(r => r.status === 'DIFF_NAME');
    if (nameTab === 'SAME_NAME') return scopedNameRows.filter(r => r.status === 'SAME_NAME');
    return scopedNameRows;
  }, [scopedNameRows, nameTab]);

  if (!isOpen) return null;

  const selectableAreaVisible = visibleAreaRows.filter(r => r.targetLuasStr !== null && (r.status === 'DIFF' || r.status === 'FORMAT_ONLY'));
  const selectedAreaCount = areaRows.filter(r => selectedAreaKeys.has(r.recordKey) && r.targetLuasStr !== null).length;

  const selectableInjectVisible = scopedInjectRows.filter(c => c.hasValidIdentity);
  const selectedInjectCount = unmatchedFeatures.filter(c => selectedInjectUids.has(c.uid) && c.hasValidIdentity).length;

  const selectableNameVisible = visibleNameRows;
  const selectedNameCount = nameSyncRows.filter(r => selectedNameUids.has(r.uid)).length;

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

  // Mode 1 Apply: Area Map -> Danom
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

  // Mode 2 Apply: Inject New Map Parcels -> Danom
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
        text: `Berhasil meng-inject ${newRecords.length} bidang baru (lengkap dengan Nama Awal, Desa, Span, No.Bid, DRIVEN & Luas otomatis) ke Database & Google Sheets!`
      });
    } catch (err: any) {
      setResultFeedback({ type: 'error', text: err?.message || 'Gagal inject bidang baru ke database.' });
    } finally {
      setIsApplying(false);
    }
  };

  // Mode 3 Apply: Inject Danom NAMA -> PostGIS `namafinal`
  const handleApplyNameToPostgis = async () => {
    if (isApplying || selectedNameCount === 0 || !activeSupabaseTable) return;
    const chosen = nameSyncRows.filter(r => selectedNameUids.has(r.uid));
    if (chosen.length === 0) return;

    if (!window.confirm(
      `Suntikkan ${chosen.length} nama pemilik terbaru dari Database Web ke kolom "namafinal" pada tabel Supabase PostGIS "${activeSupabaseTable}"?`
    )) {
      return;
    }

    setIsApplying(true);
    setResultFeedback(null);
    try {
      const updates = chosen.map((r) => ({
        id: r.postgisId,
        namafinal: r.danomNama
      }));
      const res = await syncPostgisNamaFinal({
        tableName: activeSupabaseTable,
        updates
      });
      if (onRefreshSupabaseGeo) {
        await onRefreshSupabaseGeo();
      }
      setResultFeedback({
        type: 'success',
        text: `Berhasil menyuntikkan ${res.updated_count} nama update ke kolom "namafinal" tabel "${activeSupabaseTable}" di Supabase PostGIS!`
      });
    } catch (err: any) {
      setResultFeedback({ type: 'error', text: err?.message || 'Gagal menyuntikkan namafinal ke Supabase PostGIS.' });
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
                Sesuaikan luas dari peta, inject bidang hasil pemotongan baru ke DB web, &amp; suntik nama update ke PostGIS <code className="text-emerald-300">namafinal</code>.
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
            onClick={() => { setModalMode('INJECT_NAMES_TO_POSTGIS'); setResultFeedback(null); }}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-black flex items-center gap-2 border-b-2 transition cursor-pointer ${
              modalMode === 'INJECT_NAMES_TO_POSTGIS'
                ? 'bg-slate-900 text-sky-400 border-sky-400'
                : 'text-slate-400 hover:text-slate-200 border-transparent'
            }`}
          >
            <UploadCloud className="w-4 h-4" />
            <span>2. Suntik Nama Update (DB Web → PostGIS namafinal)</span>
            <span className="px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-300 text-[10px] font-mono">
              {nameSyncRows.filter(r => r.status === 'DIFF_NAME').length}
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
        <div className="p-4 bg-slate-900/90 border-b border-white/10 space-y-3">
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

            {modalMode !== 'INJECT_NAMES_TO_POSTGIS' && (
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

          {/* Sub-tabs / Mode-specific summary */}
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

          {modalMode === 'INJECT_NEW_PARCELS' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 font-medium">
                <Info className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Menampilkan <strong>{scopedInjectRows.length}</strong> poligon peta yang belum masuk Database Web. <strong>Centang manual</strong> bidang yang ingin di-inject (luas terhitung otomatis).
                </span>
              </div>
              {selectableInjectVisible.length > 0 && (
                <div className="flex items-center gap-2">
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
                </div>
              )}
            </div>
          )}

          {modalMode === 'INJECT_NAMES_TO_POSTGIS' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setNameTab('DIFF_NAME')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    nameTab === 'DIFF_NAME'
                      ? 'bg-sky-500 text-slate-950 border-sky-400'
                      : 'bg-slate-950 text-sky-300 border-sky-500/25 hover:bg-slate-800'
                  }`}
                >
                  Nama Berbeda / Kosong di namafinal ({nameCounts.diff})
                </button>
                <button
                  type="button"
                  onClick={() => setNameTab('SAME_NAME')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    nameTab === 'SAME_NAME'
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-950 text-emerald-300 border-emerald-500/25 hover:bg-slate-800'
                  }`}
                >
                  Sudah Sama ({nameCounts.same})
                </button>
                <button
                  type="button"
                  onClick={() => setNameTab('ALL')}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                    nameTab === 'ALL'
                      ? 'bg-white text-slate-950 border-white'
                      : 'bg-slate-950 text-slate-300 border-white/15 hover:bg-slate-800'
                  }`}
                >
                  Semua ({nameCounts.total})
                </button>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-white/10 text-slate-300 font-mono">
                Target PostGIS: <strong className="text-sky-300">{activeSupabaseTable || 'Tidak terhubung'}</strong>
              </span>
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

          {modalMode === 'INJECT_NAMES_TO_POSTGIS' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-900 text-slate-300 text-[10px] uppercase tracking-wider z-10 border-b border-white/15">
                <tr>
                  <th className="py-2 px-2.5 w-10 text-center">
                    {selectableNameVisible.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const keys = selectableNameVisible.map(r => r.uid);
                          const allSel = keys.every(k => selectedNameUids.has(k));
                          setSelectedNameUids((prev) => {
                            const next = new Set(prev);
                            if (allSel) keys.forEach(k => next.delete(k));
                            else keys.forEach(k => next.add(k));
                            return next;
                          });
                        }}
                        className="text-sky-400 hover:text-sky-300 cursor-pointer inline-flex items-center justify-center"
                      >
                        {selectableNameVisible.every(r => selectedNameUids.has(r.uid)) ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </th>
                  <th className="py-2 px-2">ID / Desa / Span / No.</th>
                  <th className="py-2 px-2">Nama Awal (Peta)</th>
                  <th className="py-2 px-2">Nama Final PostGIS Saat Ini</th>
                  <th className="py-2 px-2 text-center w-8"></th>
                  <th className="py-2 px-2">Nama Update (DB Web) → namafinal</th>
                  <th className="py-2 px-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visibleNameRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500 text-xs">
                      Tidak ada baris PostGIS yang cocok pada filter ini (pastikan layer PostGIS live Supabase aktif).
                    </td>
                  </tr>
                ) : (
                  visibleNameRows.map((row) => {
                    const isChecked = selectedNameUids.has(row.uid);
                    return (
                      <tr
                        key={row.uid}
                        onClick={() => {
                          setSelectedNameUids((prev) => {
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
                        <td className="py-2 px-2 font-mono">
                          <div className="font-bold text-white">No. {row.nobid} <span className="text-[10px] text-slate-400">(PG #{row.postgisId})</span></div>
                          <div className="text-[10px] text-slate-400">{row.desa} &bull; {row.span}</div>
                        </td>
                        <td className="py-2 px-2 text-slate-400 text-[11px]">
                          {row.postgisNamaAwal || '-'}
                        </td>
                        <td className="py-2 px-2 text-slate-300">
                          {row.postgisNamaFinal || <span className="text-slate-500 italic">Kosong</span>}
                        </td>
                        <td className="py-2 px-2 text-center text-slate-500">
                          <ArrowRight className="w-3.5 h-3.5 inline" />
                        </td>
                        <td className="py-2 px-2 font-bold text-sky-300">
                          {row.danomNama}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {row.status === 'DIFF_NAME' ? (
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
            {modalMode === 'INJECT_NAMES_TO_POSTGIS' && (
              <span>
                <strong className="text-white">{selectedNameCount}</strong> nama update dipilih untuk disuntik ke PostGIS <code className="text-sky-300">namafinal</code>.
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

            {modalMode === 'INJECT_NAMES_TO_POSTGIS' && (
              <button
                type="button"
                onClick={handleApplyNameToPostgis}
                disabled={isApplying || selectedNameCount === 0 || !activeSupabaseTable}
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
                    <span>Suntik {selectedNameCount} Nama ke namafinal PostGIS</span>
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
