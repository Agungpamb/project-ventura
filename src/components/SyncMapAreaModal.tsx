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
  Info
} from 'lucide-react';
import { type LandRecord, isBuildingSlotOccupied, isPlantSlotOccupied } from '../types';
import { calculateGeometryArea } from '../lib/geoUtils';
import { isBangkinangProjectName } from '../lib/supabaseGeoStorage';
import { getRecordUniqueKey } from '../lib/parcelManagement';

interface LoadedGeoJSONLayerLike {
  id?: string;
  name?: string;
  type?: 'bidang' | 'jalur' | 'tower';
  data?: any;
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
  onSaveUpdatedRecords: (updatedRecords: LandRecord[], logDetails: string) => Promise<void>;
}

type MatchStatus = 'DIFF' | 'FORMAT_ONLY' | 'SAME' | 'UNMATCHED';
type FilterTab = 'NEEDS_UPDATE' | 'SAME' | 'UNMATCHED' | 'ALL';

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
  matchedLayerName: string;
  matchedFeatureCount: number;
  mapAreaRaw: number | null;
  targetLuasStr: string | null;
  diffM2: number | null;
  status: MatchStatus;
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
 * Menu khusus Admin: menyinkronkan kolom LUAS pada Daftar Nominatif agar mengacu langsung
 * pada hasil hitung geometri poligon peta (GeoJSON / PostGIS), hanya untuk bidang yang
 * sudah terdaftar di Nominatif (poligon peta yang belum masuk Nominatif diabaikan).
 */
export default function SyncMapAreaModal({
  isOpen,
  onClose,
  records,
  loadedGeoJSONs = [],
  activeProjectName,
  initialDesa,
  onSaveUpdatedRecords
}: SyncMapAreaModalProps) {
  const isBangkinangDefault = isBangkinangProjectName(activeProjectName);
  const [useTwoDecimals, setUseTwoDecimals] = useState<boolean>(isBangkinangDefault || true);
  const [desaFilter, setDesaFilter] = useState<string>(initialDesa || '__ALL__');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeTab, setActiveTab] = useState<FilterTab>('NEEDS_UPDATE');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [resultFeedback, setResultFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDesaFilter(initialDesa || '__ALL__');
    setSearchQuery('');
    setActiveTab('NEEDS_UPDATE');
    setResultFeedback(null);
    setUseTwoDecimals(true);
  }, [isOpen, initialDesa]);

  const desaOptions = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => {
      const d = String(r.DESA || '').trim().toUpperCase();
      if (d) set.add(d);
    });
    return Array.from(set).sort();
  }, [records]);

  const bidangLayers = useMemo(() => {
    return (Array.isArray(loadedGeoJSONs) ? loadedGeoJSONs : []).filter(
      (l) => (l.type === 'bidang' || !l.type) && Array.isArray(l.data?.features) && l.data.features.length > 0
    );
  }, [loadedGeoJSONs]);

  // Precompute geometry area & match fields per feature across bidang layers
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
          return {
            uid: `${layer.id || layerIdx}_${fIdx}`,
            layerName: layer.name || 'Layer Peta Bidang',
            area,
            rawCodeUpper: fields.rawCode.toUpperCase(),
            compound: fields.compound,
            desa: fields.featDesa,
            spanCanon: canonicalSpanForMatch(fields.featSpan),
            nobidNorm: normalizeNobid(fields.featNobid)
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return { layerName: layer.name || 'Layer Peta Bidang', features: featuresMeta };
    });
  }, [bidangLayers]);

  const { rows, ignoredMapFeaturesCount } = useMemo(() => {
    const usedFeatureUids = new Set<string>();
    const totalMapFeatures = indexedLayers.reduce((sum, l) => sum + l.features.length, 0);

    const computedRows: AreaSyncRow[] = records.map((rec) => {
      const recKey = getRecordUniqueKey(rec);
      const recCodeUpper = String(rec.CODE || '').trim().toUpperCase();
      const recCodeComp = parseCompoundDriven(recCodeUpper);
      const recDesa = String(recCodeComp?.desa || rec.DESA || '').trim();
      const recSpanCanon = canonicalSpanForMatch(recCodeComp?.span || rec.SPAN || '');
      const recNobidNorm = normalizeNobid(recCodeComp?.nobid || rec.NOBID || '');

      let matchedLayerName = '';
      let matchedFeatures: Array<{ uid: string; area: number }> = [];

      // Match against the first layer containing matching polygon(s) so duplicate layers never double-count
      for (const layer of indexedLayers) {
        // Pass 1: exact CODE / DRIVEN match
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
          matchedLayerName = layer.layerName;
          matchedFeatures = pass1.map(p => ({ uid: p.uid, area: p.area }));
          break;
        }

        // Pass 2: DESA + canonical SPAN + NOBID
        if (recNobidNorm && recSpanCanon && recDesa) {
          const pass2 = layer.features.filter((fm) =>
            fm.nobidNorm === recNobidNorm &&
            fm.spanCanon === recSpanCanon &&
            isSameDesaName(fm.desa, recDesa)
          );
          if (pass2.length > 0) {
            matchedLayerName = layer.layerName;
            matchedFeatures = pass2.map(p => ({ uid: p.uid, area: p.area }));
            break;
          }
        }
      }

      matchedFeatures.forEach(m => usedFeatureUids.add(m.uid));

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
          matchedLayerName: '',
          matchedFeatureCount: 0,
          mapAreaRaw: null,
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
        matchedLayerName,
        matchedFeatureCount: matchedFeatures.length,
        mapAreaRaw: sumArea,
        targetLuasStr,
        diffM2,
        status
      };
    });

    return {
      rows: computedRows,
      ignoredMapFeaturesCount: Math.max(0, totalMapFeatures - usedFeatureUids.size)
    };
  }, [records, indexedLayers, useTwoDecimals]);

  // Scoped rows by Desa + Search
  const scopedRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (desaFilter !== '__ALL__' && !isSameDesaName(r.desa, desaFilter)) return false;
      if (q) {
        const hay = `${r.desa} ${r.span} ${r.nobid} ${r.nama} ${r.record.CODE}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, desaFilter, searchQuery]);

  // Auto-select all mismatched non-zero-asset rows when scope/decimal toggle changes
  useEffect(() => {
    if (!isOpen) return;
    const autoKeys = scopedRows
      .filter((r) => (r.status === 'DIFF' || r.status === 'FORMAT_ONLY') && !r.isIntentionalZero)
      .map((r) => r.recordKey);
    setSelectedKeys(new Set(autoKeys));
  }, [isOpen, desaFilter, useTwoDecimals, scopedRows.length]);

  const counts = useMemo(() => {
    let needsUpdate = 0;
    let same = 0;
    let unmatched = 0;
    scopedRows.forEach((r) => {
      if (r.status === 'DIFF' || r.status === 'FORMAT_ONLY') needsUpdate++;
      else if (r.status === 'SAME') same++;
      else unmatched++;
    });
    return { total: scopedRows.length, needsUpdate, same, unmatched };
  }, [scopedRows]);

  const visibleRows = useMemo(() => {
    if (activeTab === 'NEEDS_UPDATE') return scopedRows.filter(r => r.status === 'DIFF' || r.status === 'FORMAT_ONLY');
    if (activeTab === 'SAME') return scopedRows.filter(r => r.status === 'SAME');
    if (activeTab === 'UNMATCHED') return scopedRows.filter(r => r.status === 'UNMATCHED');
    return scopedRows;
  }, [scopedRows, activeTab]);

  const selectableVisibleRows = useMemo(
    () => visibleRows.filter(r => r.targetLuasStr !== null && (r.status === 'DIFF' || r.status === 'FORMAT_ONLY')),
    [visibleRows]
  );

  const selectedReadyCount = useMemo(
    () => rows.filter(r => selectedKeys.has(r.recordKey) && r.targetLuasStr !== null).length,
    [rows, selectedKeys]
  );

  if (!isOpen) return null;

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    const visibleKeys = selectableVisibleRows.map(r => r.recordKey);
    const allSelected = visibleKeys.length > 0 && visibleKeys.every(k => selectedKeys.has(k));
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        visibleKeys.forEach(k => next.delete(k));
      } else {
        visibleKeys.forEach(k => next.add(k));
      }
      return next;
    });
  };

  const handleApply = async () => {
    if (isApplying || selectedReadyCount === 0) return;
    const updateMap = new Map<string, string>();
    rows.forEach((r) => {
      if (selectedKeys.has(r.recordKey) && r.targetLuasStr !== null) {
        updateMap.set(r.recordKey, r.targetLuasStr);
      }
    });
    if (updateMap.size === 0) return;

    const scopeLabel = desaFilter === '__ALL__' ? 'Semua Desa' : `Desa ${desaFilter}`;
    if (!window.confirm(
      `Terapkan penyesuaian LUAS dari geometri peta untuk ${updateMap.size} bidang (${scopeLabel}) ke Database & Google Spreadsheet?\n\nBidang peta yang belum masuk Daftar Nominatif tidak akan ditambahkan.`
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
        return {
          ...rec,
          LUAS: nextLuas,
          _lastModified: Date.now()
        };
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
      setResultFeedback({
        type: 'error',
        text: err?.message || 'Gagal menerapkan penyesuaian luas ke database.'
      });
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-5xl max-h-[90vh] bg-slate-900 border border-white/15 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-950 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shrink-0">
              <Layers className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-black text-white truncate">
                Sesuaikan Luas Daftar Nominatif dari Peta (Khusus Admin)
              </h3>
              <p className="text-xs text-slate-400 truncate">
                Menyamakan nilai LUAS bidang di Daftar Nominatif mengacu langsung pada luas poligon peta ({bidangLayers.length} layer bidang aktif).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter & Info Bar */}
        <div className="p-4 bg-slate-900/90 border-b border-white/10 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={desaFilter}
              onChange={(e) => setDesaFilter(e.target.value)}
              className="px-3 py-1.5 bg-slate-950 border border-white/15 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
            >
              <option value="__ALL__">Semua Desa ({records.length} Bidang)</option>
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
                placeholder="Cari No. Bidang, Span, Pemilik..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-white/15 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border border-white/15 text-xs text-slate-200 font-semibold cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useTwoDecimals}
                onChange={(e) => setUseTwoDecimals(e.target.checked)}
                className="accent-emerald-500 rounded cursor-pointer"
              />
              <span>2 Digit Setelah Koma (.00)</span>
            </label>
          </div>

          {/* Summary & Ignored Map Polygons Notice */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('NEEDS_UPDATE')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                  activeTab === 'NEEDS_UPDATE'
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-950 text-amber-300 border-amber-500/25 hover:bg-slate-800'
                }`}
              >
                Perlu Disesuaikan ({counts.needsUpdate})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('SAME')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                  activeTab === 'SAME'
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-950 text-emerald-300 border-emerald-500/25 hover:bg-slate-800'
                }`}
              >
                Sudah Sama ({counts.same})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('UNMATCHED')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                  activeTab === 'UNMATCHED'
                    ? 'bg-rose-500 text-white border-rose-400'
                    : 'bg-slate-950 text-rose-300 border-rose-500/25 hover:bg-slate-800'
                }`}
              >
                Belum Ada di Peta ({counts.unmatched})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('ALL')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                  activeTab === 'ALL'
                    ? 'bg-sky-500 text-slate-950 border-sky-400'
                    : 'bg-slate-950 text-slate-300 border-white/15 hover:bg-slate-800'
                }`}
              >
                Semua ({counts.total})
              </button>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/10 border border-sky-500/25 text-sky-300 font-medium">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>{ignoredMapFeaturesCount} poligon peta belum masuk Danom (diabaikan)</span>
            </div>
          </div>

          {bidangLayers.length === 0 && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>Belum ada layer GeoJSON / PostGIS tipe bidang yang termuat di proyek ini. Buka Peta Bidang / Peta Spasial atau pastikan koneksi Supabase / Drive GeoJSON aktif.</span>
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

        {/* Comparison Table */}
        <div className="flex-1 overflow-auto p-3 bg-slate-950/60">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-900 text-slate-300 text-[10px] uppercase tracking-wider z-10 border-b border-white/15">
              <tr>
                <th className="py-2 px-2.5 w-10 text-center">
                  {selectableVisibleRows.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSelectAllVisible}
                      className="text-emerald-400 hover:text-emerald-300 cursor-pointer inline-flex items-center justify-center"
                      title="Pilih / Batal Pilih semua baris berbeda di tab ini"
                    >
                      {selectableVisibleRows.every(r => selectedKeys.has(r.recordKey)) ? (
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
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 text-xs">
                    Tidak ada data bidang pada filter ini.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  const canSelect = row.targetLuasStr !== null && (row.status === 'DIFF' || row.status === 'FORMAT_ONLY');
                  const isChecked = selectedKeys.has(row.recordKey);
                  return (
                    <tr
                      key={row.recordKey}
                      onClick={() => canSelect && toggleKey(row.recordKey)}
                      className={`transition-colors ${
                        canSelect ? 'cursor-pointer hover:bg-white/5' : 'opacity-75'
                      } ${isChecked ? 'bg-emerald-950/25' : ''}`}
                    >
                      <td className="py-2 px-2.5 text-center">
                        {canSelect ? (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleKey(row.recordKey)}
                            onClick={(e) => e.stopPropagation()}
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
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-950 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-400 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong className="text-white">{selectedReadyCount}</strong> bidang dipilih untuk disamakan dengan peta.
            </span>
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
            <button
              type="button"
              onClick={handleApply}
              disabled={isApplying || selectedReadyCount === 0}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-black shadow-lg shadow-emerald-500/20 flex items-center gap-2 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isApplying ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Menyimpan ke Database &amp; Sheets...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Terapkan Penyesuaian Luas ({selectedReadyCount} Bidang)</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
