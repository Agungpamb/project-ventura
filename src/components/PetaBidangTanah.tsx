import React, { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { 
  Map as MapIcon, Layers, Compass, RotateCw, Printer, Search, 
  ChevronDown, Info, Shield, CheckCircle2, FileText, ArrowUp, Download, Image as ImageIcon, Loader2,
  Edit3, ExternalLink, Trash2, MapPin, Navigation, X, Link2, Eye, EyeOff, Crosshair, AlertCircle,
  Package, CheckSquare, Square
} from 'lucide-react';
import DeleteParcelModal from "./DeleteParcelModal";
import type { LandRecord } from '../types';
import { resolveProjectTitleByDesa } from '../lib/projectTitleHelper';
import { isBangkinangProjectName, classifyFeatureSymbology } from '../lib/supabaseGeoStorage';
import {
  CogDriveGridLayer,
  COG_CRS_OVERRIDE_OPTIONS,
  type CogLayerMetadata
} from '../lib/cogDriveLayer';
import {
  extractGoogleDriveFileId,
  getLocalAerialCogConfig,
  getLocalCustomDriveApiKey,
  saveAerialCogConfigToCloud,
  subscribeAerialCogConfig,
  type AerialCogConfig
} from '../lib/aerialCogStorage';

interface LoadedGeoJSON {
  id: string;
  name: string;
  type: 'bidang' | 'jalur' | 'tower';
  data: any;
  visible: boolean;
  isDefault?: boolean;
  fieldMapping?: {
    desa?: string;
    span?: string;
    nobid?: string;
    nama?: string;
    tower?: string;
    jalurName?: string;
    rotasi?: string;
  };
}

interface PetaBidangTanahProps {
  records: LandRecord[];
  loadedGeoJSONs: LoadedGeoJSON[];
  role?: string | null;
  activeProjectName?: string;
  activeProjectId?: string;
  accessToken?: string;
  userEmail?: string;
  isSyncingGeoJSON?: boolean;
  onSyncGeoJSON?: () => Promise<void>;
  onNavigateToInput?: (record: LandRecord) => void;
  onDeleteRecord?: (record: LandRecord, adjustNextParcels: boolean) => Promise<void>;
}

// Utility functions
const normalizeString = (str: any) => String(str || '').trim();
const normalizeClean = (str: any) => String(str || '').trim().toLowerCase();
const normalizeNoSpaces = (str: any) => normalizeClean(str).replace(/[\s\-_.,\/]/g, '');

const normalizeDesa = (val: any): string => {
  if (!val) return '';
  return String(val)
    .toLowerCase()
    .trim()
    .replace(/^(desa|kelurahan|kel|dsa)\.?\s+/i, '')
    .replace(/[^a-z0-9]/g, '');
};

const isWithinEditDist1 = (a: string, b: string): boolean => {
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
};

// Handles minor spelling variants between Daftar Nominatif and GeoJSON (e.g. LABOY JAYA <-> LABOI JAYA, PETAPAHAN <-> PATAPAHAN)
const isSameDesaName = (a: any, b: any): boolean => {
  const na = normalizeDesa(a);
  const nb = normalizeDesa(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const pa = na.replace(/y/g, 'i');
  const pb = nb.replace(/y/g, 'i');
  if (pa === pb) return true;
  if (pa.length >= 7 && pb.length >= 7 && isWithinEditDist1(pa, pb)) return true;
  return false;
};

const isValidDesaName = (val: any): boolean => {
  const norm = normalizeDesa(val);
  if (!norm || norm === 'null' || norm === 'undefined' || norm === 'kosong' || norm === 'none' || norm === 'na') {
    return false;
  }
  // Reject tower span patterns accidentally stored in CODE/DESA columns (e.g. "BP 10 - BP 10 A")
  if (parseSpanEndpoints(String(val || '')).length >= 2) {
    return false;
  }
  return true;
};

type LngLatRing = [number, number][];

interface Seg2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  ringIdx: number;
}

const extractOuterRingsFromGeometry = (geom: any): LngLatRing[] => {
  if (!geom?.coordinates) return [];
  const toRing = (coords: any[]): LngLatRing =>
    coords
      .filter((pt: any) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
      .map((pt: any) => [Number(pt[0]), Number(pt[1])] as [number, number]);

  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates[0])) {
    const r = toRing(geom.coordinates[0]);
    return r.length >= 3 ? [r] : [];
  }
  if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    const rings: LngLatRing[] = [];
    for (const poly of geom.coordinates) {
      if (Array.isArray(poly?.[0])) {
        const r = toRing(poly[0]);
        if (r.length >= 3) rings.push(r);
      }
    }
    return rings;
  }
  return [];
};

const computeRingBBox = (ring: LngLatRing) => {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
};

// Dissolve adjacent neighboring-village parcel polygons into clean hollow outer Koridor ROW boundary lines
// (strips interior shared borders between neighboring parcels and borders shared with the active village)
const buildDissolvedCorridorLines = (
  otherRings: LngLatRing[],
  activeRings: LngLatRing[]
): [number, number][][] => {
  if (otherRings.length === 0) return [];

  const EPS = 3e-6; // ~0.33 m snapping tolerance for GIS parcel edges (60x smaller than ROW width)

  const extractSegments = (rings: LngLatRing[]): Seg2D[] => {
    const segs: Seg2D[] = [];
    rings.forEach((ring, ringIdx) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) continue;
        segs.push({
          ax: a[0],
          ay: a[1],
          bx: b[0],
          by: b[1],
          minX: Math.min(a[0], b[0]),
          maxX: Math.max(a[0], b[0]),
          minY: Math.min(a[1], b[1]),
          maxY: Math.max(a[1], b[1]),
          ringIdx
        });
      }
    });
    return segs;
  };

  const allVertices: [number, number][] = [];
  for (const ring of otherRings) {
    for (const pt of ring) allVertices.push(pt);
  }
  for (const ring of activeRings) {
    for (const pt of ring) allVertices.push(pt);
  }

  const splitAtVertices = (segs: Seg2D[]): Seg2D[] => {
    const out: Seg2D[] = [];
    for (const s of segs) {
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len < 1e-9) continue;

      const cuts: { t: number; x: number; y: number }[] = [];
      for (let k = 0; k < allVertices.length; k++) {
        const vx = allVertices[k][0];
        const vy = allVertices[k][1];
        if (vx < s.minX - EPS || vx > s.maxX + EPS || vy < s.minY - EPS || vy > s.maxY + EPS) continue;
        const t = ((vx - s.ax) * dx + (vy - s.ay) * dy) / lenSq;
        if (t <= 0 || t >= 1) continue;
        const distA = t * len;
        const distB = (1 - t) * len;
        if (distA <= EPS || distB <= EPS) continue;
        const px = s.ax + t * dx;
        const py = s.ay + t * dy;
        if (Math.hypot(vx - px, vy - py) <= EPS) {
          cuts.push({ t, x: vx, y: vy });
        }
      }

      if (cuts.length === 0) {
        out.push(s);
        continue;
      }

      cuts.sort((c1, c2) => c1.t - c2.t);
      const pts: [number, number][] = [[s.ax, s.ay]];
      for (const c of cuts) {
        const last = pts[pts.length - 1];
        if (Math.hypot(c.x - last[0], c.y - last[1]) > EPS) {
          pts.push([c.x, c.y]);
        }
      }
      const last = pts[pts.length - 1];
      if (Math.hypot(s.bx - last[0], s.by - last[1]) > EPS) {
        pts.push([s.bx, s.by]);
      } else {
        pts[pts.length - 1] = [s.bx, s.by];
      }

      for (let p = 0; p < pts.length - 1; p++) {
        const [ax, ay] = pts[p];
        const [bx, by] = pts[p + 1];
        if (Math.hypot(bx - ax, by - ay) < 1e-9) continue;
        out.push({
          ax,
          ay,
          bx,
          by,
          minX: Math.min(ax, bx),
          maxX: Math.max(ax, bx),
          minY: Math.min(ay, by),
          maxY: Math.max(ay, by),
          ringIdx: s.ringIdx
        });
      }
    }
    return out;
  };

  const segmentsMatch = (s1: Seg2D, s2: Seg2D): boolean => {
    if (
      Math.abs(s1.minX - s2.minX) > EPS ||
      Math.abs(s1.maxX - s2.maxX) > EPS ||
      Math.abs(s1.minY - s2.minY) > EPS ||
      Math.abs(s1.maxY - s2.maxY) > EPS
    ) {
      return false;
    }
    const sameDir =
      Math.hypot(s1.ax - s2.ax, s1.ay - s2.ay) <= EPS &&
      Math.hypot(s1.bx - s2.bx, s1.by - s2.by) <= EPS;
    if (sameDir) return true;
    return (
      Math.hypot(s1.ax - s2.bx, s1.ay - s2.by) <= EPS &&
      Math.hypot(s1.bx - s2.ax, s1.by - s2.ay) <= EPS
    );
  };

  const pointNearSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number): boolean => {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-18) return Math.hypot(px - ax, py - ay) <= EPS;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= EPS;
  };

  const allRingsWithBBox = [
    ...otherRings.map(r => ({ ring: r, bbox: computeRingBBox(r) })),
    ...activeRings.map(r => ({ ring: r, bbox: computeRingBBox(r) }))
  ];

  const isStrictlyInsideAnyRing = (px: number, py: number): boolean => {
    for (const { ring, bbox } of allRingsWithBBox) {
      if (px < bbox.minX - EPS || px > bbox.maxX + EPS || py < bbox.minY - EPS || py > bbox.maxY + EPS) continue;
      let onBoundary = false;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (pointNearSegment(px, py, a[0], a[1], b[0], b[1])) {
          onBoundary = true;
          break;
        }
      }
      if (onBoundary) continue;

      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1];
        const xj = ring[j][0], yj = ring[j][1];
        const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (intersect) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  };

  const otherAtomic = splitAtVertices(extractSegments(otherRings));
  const activeAtomic = splitAtVertices(extractSegments(activeRings));

  const kept: [number, number][][] = [];
  for (let i = 0; i < otherAtomic.length; i++) {
    const s = otherAtomic[i];
    let isSharedInterior = false;
    for (let j = 0; j < otherAtomic.length; j++) {
      if (i === j) continue;
      if (segmentsMatch(s, otherAtomic[j])) {
        isSharedInterior = true;
        break;
      }
    }
    if (isSharedInterior) continue;

    let touchesActive = false;
    for (let k = 0; k < activeAtomic.length; k++) {
      if (segmentsMatch(s, activeAtomic[k])) {
        touchesActive = true;
        break;
      }
    }
    if (touchesActive) continue;

    const mx = (s.ax + s.bx) / 2;
    const my = (s.ay + s.by) / 2;
    if (isStrictlyInsideAnyRing(mx, my)) continue;

    kept.push([
      [s.ax, s.ay],
      [s.bx, s.by]
    ]);
  }

  return kept;
};

const normalizeSpan = (val: any): string => {
  if (!val) return '';
  let s = String(val).toLowerCase().trim();
  s = s.replace(/^span\s*/i, '');
  const m = s.match(/(?:(?:t(?:ower|wr|pk|apak)?|[a-z]{1,4})[\.\-_\s]*)?(\d+)([a-z]?)\s*(?:[-–—/]|s\/d|sampai|to)\s*(?:(?:t(?:ower|wr|pk|apak)?|[a-z]{1,4})[\.\-_\s]*)?(\d+)([a-z]?)/i);
  if (m) {
    const t1Num = m[1].replace(/^0+/, '') || '0';
    const t1Suffix = m[2] || '';
    let t2Num = m[3].replace(/^0+/, '') || '0';
    const t2Suffix = m[4] || '';
    if (t2Num.length < t1Num.length && /^\d+$/.test(t1Num) && /^\d+$/.test(t2Num)) {
      t2Num = t1Num.substring(0, t1Num.length - t2Num.length) + t2Num;
    }
    return `t${t1Num}${t1Suffix}t${t2Num}${t2Suffix}`;
  }
  return s.replace(/\b0+(\d+)/g, '$1').replace(/[^a-z0-9]/g, '');
};

// Exact reference PDF symbology palettes (550mm x 234mm ArcGIS sheet)
const PARCEL_TOP_HATCH_PALETTE = [
  { id: 'pbt-hatch-parcel-0', hatch: '#B7E07B', stroke: '#4A90D9' }, // pale lime/olive hatch + blue border (like Bidang 1)
  { id: 'pbt-hatch-parcel-1', hatch: '#93C5FD', stroke: '#3B82F6' }, // pale sky-blue hatch + blue border (like Bidang 2)
  { id: 'pbt-hatch-parcel-2', hatch: '#D8B4FE', stroke: '#6366F1' }, // pale lavender hatch + violet-blue border (like Bidang 3)
  { id: 'pbt-hatch-parcel-3', hatch: '#FCD34D', stroke: '#4A90D9' }, // pale yellow-peach hatch
  { id: 'pbt-hatch-parcel-4', hatch: '#6EE7B7', stroke: '#0284C7' }, // pale mint hatch
  { id: 'pbt-hatch-parcel-5', hatch: '#F9A8D4', stroke: '#7C3AED' }  // pale rose hatch
] as const;

const PARCEL_BOTTOM_STROKE_PALETTE = [
  '#86EFAC', // light green (like Bidang 1 on drone orthophoto)
  '#D8B4FE', // lavender purple (like Bidang 2)
  '#67E8F9', // bright cyan (like Bidang 3)
  '#FDE047', // bright yellow
  '#FDA4AF', // pastel coral-pink
  '#93C5FD'  // sky blue
] as const;

/**
 * Injects vector SVG <pattern> definitions into Leaflet's overlayPane <svg>
 * so Top Vector Map polygons render with true diagonal hatching & wavy water fills
 * identical to the reference ArcGIS 550mm x 234mm sheet.
 */
const ensureTopMapSvgHatchDefs = (map: L.Map | null) => {
  if (!map) return;
  const overlayPane = map.getPane('overlayPane');
  const svg = overlayPane?.querySelector('svg');
  if (!svg) return;
  if (svg.querySelector('#pbt-hatch-defs')) return;

  const svgNS = 'http://www.w3.org/2000/svg';
  const defs = document.createElementNS(svgNS, 'defs');
  defs.setAttribute('id', 'pbt-hatch-defs');

  const createDiagonalPattern = (id: string, strokeColor: string, spacing = 6, strokeWidth = 0.85, angle = 45) => {
    const pat = document.createElementNS(svgNS, 'pattern');
    pat.setAttribute('id', id);
    pat.setAttribute('width', String(spacing));
    pat.setAttribute('height', String(spacing));
    pat.setAttribute('patternUnits', 'userSpaceOnUse');
    pat.setAttribute('patternTransform', `rotate(${angle})`);

    const bg = document.createElementNS(svgNS, 'rect');
    bg.setAttribute('width', String(spacing));
    bg.setAttribute('height', String(spacing));
    bg.setAttribute('fill', '#ffffff');
    bg.setAttribute('fill-opacity', '0');
    pat.appendChild(bg);

    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', '0');
    line.setAttribute('y1', '0');
    line.setAttribute('x2', '0');
    line.setAttribute('y2', String(spacing));
    line.setAttribute('stroke', strokeColor);
    line.setAttribute('stroke-width', String(strokeWidth));
    pat.appendChild(line);

    return pat;
  };

  PARCEL_TOP_HATCH_PALETTE.forEach(p => {
    defs.appendChild(createDiagonalPattern(p.id, p.hatch, 6, 0.9, 45));
  });

  // Areal Jalan: red diagonal hatch
  defs.appendChild(createDiagonalPattern('pbt-hatch-jalan', '#ef4444', 5, 0.9, 45));

  // Areal Badan Air: blue wavy horizontal pattern
  const airPat = document.createElementNS(svgNS, 'pattern');
  airPat.setAttribute('id', 'pbt-hatch-air');
  airPat.setAttribute('width', '12');
  airPat.setAttribute('height', '6');
  airPat.setAttribute('patternUnits', 'userSpaceOnUse');
  const airBg = document.createElementNS(svgNS, 'rect');
  airBg.setAttribute('width', '12');
  airBg.setAttribute('height', '6');
  airBg.setAttribute('fill', '#f0f9ff');
  airPat.appendChild(airBg);
  const wave = document.createElementNS(svgNS, 'path');
  wave.setAttribute('d', 'M0 3 Q3 0.8 6 3 T12 3');
  wave.setAttribute('fill', 'none');
  wave.setAttribute('stroke', '#38bdf8');
  wave.setAttribute('stroke-width', '0.85');
  airPat.appendChild(wave);
  defs.appendChild(airPat);

  svg.insertBefore(defs, svg.firstChild);
};

const findPropCaseInsensitive = (props: any, keys: string[], allowSubstring = false): string => {
  if (!props || typeof props !== 'object') return '';
  const propKeys = Object.keys(props);
  for (const k of keys) {
    const kLower = k.toLowerCase();
    const match = propKeys.find(pk => pk.toLowerCase().trim() === kLower);
    if (match && props[match] !== undefined && props[match] !== null) {
      const val = String(props[match]).trim();
      if (val !== '') return val;
    }
  }
  if (allowSubstring) {
    for (const k of keys) {
      const kLower = k.toLowerCase();
      const match = propKeys.find(pk => pk.toLowerCase().trim().includes(kLower));
      if (match && props[match] !== undefined && props[match] !== null) {
        const val = String(props[match]).trim();
        if (val !== '') return val;
      }
    }
  }
  return '';
};

interface ParsedTowerToken {
  canonicalId: string;
  displayName: string;
  sortNum: number;
  suffix: string;
}

// Normalize any tower token e.g. "T.02", "T.2", "02", "2", "T.16A", "BP 53", "TOWER BP 53", "T.BP 53", "BP 53 (SUSP)", "GI Jelok"
const normalizeTowerToken = (raw: any): ParsedTowerToken | null => {
  if (raw === undefined || raw === null) return null;
  let str = String(raw).trim();
  if (!str) return null;

  // Strip trailing parenthetical annotations like "(SUSP)", "(AA)", "(TENSION)"
  str = str.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (!str) return null;

  // Check if Gardu Induk (GI)
  if (/\bgi\b/i.test(str)) {
    const cleanGi = str.replace(/\s+/g, ' ').trim();
    const upperGi = cleanGi.toUpperCase();
    const isStartGi = /jelok|awal|start/i.test(upperGi);
    return {
      canonicalId: 'GI_' + upperGi.replace(/[^A-Z0-9]/g, ''),
      displayName: cleanGi.toUpperCase(),
      sortNum: isStartGi ? 0 : 99999,
      suffix: ''
    };
  }

  // Strip leading generic tower words before a secondary prefix like "TOWER BP 53" or "T.BP 53" or "TWR BP-53"
  const stripped = str.replace(/^(?:tower|twr|tapak|tpk|tiang|t)[\.\-_\s]+(?=[a-zA-Z]{1,5}[\.\-_\s]*\d)/i, '').trim();

  // Match BP 53, BP.53, BP 10 A, T.40, T02, Tower 15A, PB 12, or plain number 40
  const m = stripped.match(/^(?:([a-zA-Z]{1,6})[\.\-_\s]*)?0*(\d+)\s*([a-zA-Z]?)$/i);
  if (m) {
    const rawPrefix = (m[1] || '').trim().toUpperCase();
    // Reject non-tower labels like "DESA 1", "BIDANG 3", "RT 2", "RW 1", "BLOK 4"
    if (rawPrefix && /^(DESA|KEL|BIDANG|PERSIL|LUAS|BLOK|RT|RW|NO|FID|ID|NOMOR|NOMER|JALAN|SUNGAI|SPAN)$/.test(rawPrefix)) {
      return null;
    }
    const numVal = parseInt(m[2], 10);
    const numStr = String(isNaN(numVal) ? 0 : numVal);
    const suffix = (m[3] || '').toUpperCase();
    const isGenericT = !rawPrefix || /^T(?:OWER|WR|PK|APAK|W)?$/i.test(rawPrefix);
    const displayName = isGenericT ? `T.${numStr}${suffix}` : `${rawPrefix} ${numStr}${suffix}`;
    return {
      canonicalId: `T.${numStr}${suffix}`,
      displayName,
      sortNum: numVal,
      suffix
    };
  }

  return null;
};

// Parse selectedSpan (or compound CODE like "LABOY JAYA_BP 45 - BP 46_1") into [Tower Kecil (Left), Tower Besar (Right)]
const parseSpanEndpoints = (spanStr: string): ParsedTowerToken[] => {
  if (!spanStr) return [];
  let target = String(spanStr).trim().replace(/^span\s+/i, '').trim();
  if (!target) return [];

  const primarySepRegex = /\s*(?:[-–—]|s\.?\s*\/?\s*d\.?|sampai|\bto\b|\bke\b)\s*/i;
  if (primarySepRegex.test(target)) {
    if (target.includes('_') || target.includes('/')) {
      const segments = target.split(/[\/_]+/).map(s => s.trim()).filter(Boolean);
      const spanSeg = segments.find(seg => primarySepRegex.test(seg));
      if (spanSeg) target = spanSeg;
    }
    const parts = target.split(primarySepRegex).map(p => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const t1 = normalizeTowerToken(parts[0]);
      let t2Raw = parts[1];
      // Support shorthand like "BP 45 - 46" or "T.10 - 1" where right side omits prefix
      const t2 = normalizeTowerToken(t2Raw);
      if (t1 && t2 && t1.canonicalId !== t2.canonicalId) {
        return [t1, t2].sort((a, b) => {
          if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
          return a.suffix.localeCompare(b.suffix);
        });
      }
    }
  }

  // Fallback for standalone 2-part span separated by "/" or "_" (e.g. "BP 45 / BP 46" or "BP45_BP46")
  const altParts = target.split(/\s*[\/_]\s*/).map(p => p.trim()).filter(Boolean);
  if (altParts.length === 2) {
    const t1 = normalizeTowerToken(altParts[0]);
    const t2 = normalizeTowerToken(altParts[1]);
    if (t1 && t2 && t1.canonicalId !== t2.canonicalId) {
      return [t1, t2].sort((a, b) => {
        if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
        return a.suffix.localeCompare(b.suffix);
      });
    }
  }

  return [];
};

const extractDesaFromProps = (props: any, layer?: LoadedGeoJSON): string => {
  if (!props || typeof props !== 'object') return '';
  if (layer?.fieldMapping?.desa && props[layer.fieldMapping.desa] !== undefined && props[layer.fieldMapping.desa] !== null) {
    const mapped = String(props[layer.fieldMapping.desa]).trim();
    if (mapped) return mapped;
  }

  const direct = findPropCaseInsensitive(props, [
    'desa', 'nama_desa', 'desa_kel', 'kel_desa', 'kelurahan', 'village', 'wadmkd', 'namobj_desa', 'ds'
  ]);
  if (direct) return direct;

  // Substring match for keys containing desa/kelurahan/village (excluding batas/status/luas/kades/ttd/cap)
  const propKeys = Object.keys(props);
  const subKey = propKeys.find(pk => {
    const low = pk.toLowerCase().trim();
    return (low.includes('desa') || low.includes('kelurahan') || low.includes('village')) &&
      !/batas|status|luas|kades|ttd|cap|link|kode|id/.test(low);
  });
  if (subKey && props[subKey] !== undefined && props[subKey] !== null) {
    const val = String(props[subKey]).trim();
    if (val) return val;
  }

  // Fallback: compound code like "LABOY JAYA_BP 45 - BP 46_1"
  const driven = findPropCaseInsensitive(props, ['driven', 'code', 'id_unik', 'kode', 'ngene', 'key']);
  if (driven && driven.includes('_')) {
    const parts = driven.split('_').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2 && !/^\d+$/.test(parts[0]) && parseSpanEndpoints(parts[0]).length === 0) {
      return parts[0];
    }
  }
  return '';
};

const extractSpanFromProps = (props: any, layer?: LoadedGeoJSON): string => {
  if (!props || typeof props !== 'object') return '';
  const candidates: string[] = [];
  const pushVal = (v: any) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (layer?.fieldMapping?.span) pushVal(props[layer.fieldMapping.span]);

  const propKeys = Object.keys(props);
  const directKeys = ['span', 'no_span', 'span_tower', 'section', 'segmen', 'ruas', 'row', 'koridor', 'corridor'];
  for (const k of directKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase().trim() === k);
    if (exact) pushVal(props[exact]);
  }
  for (const k of directKeys) {
    const partial = propKeys.find(pk => pk.toLowerCase().trim().includes(k) && !/luas|panjang|jarak|ket/.test(pk.toLowerCase()));
    if (partial) pushVal(props[partial]);
  }

  // 1. Prefer any direct span candidate that parses into 2 valid tower endpoints
  for (const c of candidates) {
    const eps = parseSpanEndpoints(c);
    if (eps.length >= 2) {
      return `${eps[0].displayName} - ${eps[eps.length - 1].displayName}`;
    }
  }

  // 2. Check compound fields (driven, code, id_unik, kode, ngene, jalur, tower) for an embedded 2-endpoint span
  const compoundKeys = ['driven', 'code', 'id_unik', 'kode', 'ngene', 'key', 'jalur', 'tower'];
  for (const k of compoundKeys) {
    const matchKey = propKeys.find(pk => pk.toLowerCase().trim() === k || pk.toLowerCase().trim().includes(k));
    if (!matchKey) continue;
    const raw = String(props[matchKey] || '').trim();
    if (!raw) continue;
    const directEps = parseSpanEndpoints(raw);
    if (directEps.length >= 2) {
      return `${directEps[0].displayName} - ${directEps[directEps.length - 1].displayName}`;
    }
    const m = raw.match(/((?:[A-Za-z]{1,6}[\.\s]*)?\d+[A-Za-z]?\s*(?:[-–—]|s\.?d\.?|to|ke)\s*(?:[A-Za-z]{1,6}[\.\s]*)?\d+[A-Za-z]?)/i);
    if (m?.[1]) {
      const embEps = parseSpanEndpoints(m[1]);
      if (embEps.length >= 2) {
        return `${embEps[0].displayName} - ${embEps[embEps.length - 1].displayName}`;
      }
    }
  }

  // 3. Fallback: return first direct non-empty span candidate if any (avoiding long corridor names like "SUTT 150 KV...")
  const nonCorridor = candidates.find(c => !/^sutt\b|^sutet\b|^kompensasi\b/i.test(c));
  return nonCorridor || '';
};

const extractNobidFromProps = (props: any, layer?: LoadedGeoJSON): string => {
  if (!props || typeof props !== 'object') return '';
  if (layer?.fieldMapping?.nobid && !/^nobiddc$/i.test(layer.fieldMapping.nobid) && props[layer.fieldMapping.nobid] !== undefined && props[layer.fieldMapping.nobid] !== null) {
    const mapped = String(props[layer.fieldMapping.nobid]).trim();
    if (mapped) return mapped;
  }
  const direct = findPropCaseInsensitive(props, [
    'nobiddis', 'nobidis', 'nobid', 'nobiddc', 'no_bidang', 'no_persil', 'no_bid', 'nomorbidang', 'nomerbidang', 'nib', 'nomor', 'nomer'
  ]);
  if (direct) return direct;

  const driven = findPropCaseInsensitive(props, ['driven', 'code', 'id_unik', 'kode']);
  if (driven && driven.includes('_')) {
    const parts = driven.split('_').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 3) return parts[parts.length - 1];
  }
  return '';
};

const extractTowerCandidates = (props: any, layer?: LoadedGeoJSON): string[] => {
  if (!props || typeof props !== 'object') return [];
  const candidates: string[] = [];
  const pushVal = (v: any) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (layer?.fieldMapping?.tower) {
    pushVal(props[layer.fieldMapping.tower]);
  }

  const propKeys = Object.keys(props);
  const explicitKeys = [
    'towernumb', 'tower_numb', 'no_tower', 'tower_no', 'notower', 'id_tower',
    'nomor_tower', 'kode_tower', 'tower_id', 'tower_name', 'nama_tower',
    'no_twr', 'kode_twr', 'tower', 'twr'
  ];
  for (const k of explicitKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase().trim() === k);
    if (exact) pushVal(props[exact]);
  }
  for (const k of explicitKeys) {
    const partial = propKeys.find(
      pk => pk.toLowerCase().trim().includes(k) && !/luas|tapak|jarak|tinggi|desa|kec|kab|span/i.test(pk)
    );
    if (partial) pushVal(props[partial]);
  }

  const secondaryKeys = [
    'label', 'titik', 'point', 'namobj', 'name', 'nama', 'kode', 'code', 'keterangan', 'remark'
  ];
  for (const k of secondaryKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase().trim() === k);
    if (exact) pushVal(props[exact]);
  }

  return candidates;
};

// Extracts the SINGLE primary tower identity of a feature (never falls through to row-index NO/NOMOR when an explicit tower name already parsed!)
const extractPrimaryTowerToken = (
  props: any,
  layer?: LoadedGeoJSON,
  allowNumericFallback = false
): ParsedTowerToken | null => {
  if (!props || typeof props !== 'object') return null;

  // 1. Mapped column or explicit/label keys (in strict priority order)
  const primaryCandidates = extractTowerCandidates(props, layer);
  for (const rawVal of primaryCandidates) {
    const tok = normalizeTowerToken(rawVal);
    if (tok) return tok;
  }

  // 2. Last-resort numeric index keys ONLY for genuine tower layers with no explicit name/label
  if (allowNumericFallback) {
    const propKeys = Object.keys(props);
    for (const k of ['nomer', 'nomor', 'no']) {
      const exact = propKeys.find(pk => pk.toLowerCase().trim() === k);
      if (exact && props[exact] !== undefined && props[exact] !== null) {
        const tok = normalizeTowerToken(props[exact]);
        if (tok) return tok;
      }
    }
  }

  return null;
};

const getFeatureCentroidLngLat = (geom: any): { lng: number; lat: number } | null => {
  if (!geom?.coordinates) return null;
  let sumLng = 0;
  let sumLat = 0;
  let count = 0;
  const walk = (c: any) => {
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') {
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        sumLng += lng;
        sumLat += lat;
        count++;
      }
    } else if (Array.isArray(c)) {
      for (let i = 0; i < c.length; i++) walk(c[i]);
    }
  };
  walk(geom.coordinates);
  return count > 0 ? { lng: sumLng / count, lat: sumLat / count } : null;
};

const extractSampleVertices = (geom: any, maxPoints = 60): Array<{ lat: number; lng: number }> => {
  const pts: Array<{ lat: number; lng: number }> = [];
  if (!geom?.coordinates) return pts;
  const walk = (c: any) => {
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') {
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        pts.push({ lat, lng });
      }
    } else if (Array.isArray(c)) {
      for (let i = 0; i < c.length; i++) walk(c[i]);
    }
  };
  walk(geom.coordinates);
  if (pts.length <= maxPoints) return pts;
  const step = Math.ceil(pts.length / maxPoints);
  const sampled: Array<{ lat: number; lng: number }> = [];
  for (let i = 0; i < pts.length; i += step) sampled.push(pts[i]);
  return sampled;
};

export default function PetaBidangTanah({
  records,
  loadedGeoJSONs,
  role,
  activeProjectName,
  activeProjectId,
  accessToken,
  userEmail,
  isSyncingGeoJSON = false,
  onSyncGeoJSON,
  onNavigateToInput,
  onDeleteRecord
}: PetaBidangTanahProps) {
  // Map Container Refs
  const topMapContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomMapContainerRef = useRef<HTMLDivElement | null>(null);
  const topMapRef = useRef<L.Map | null>(null);
  const bottomMapRef = useRef<L.Map | null>(null);
  const cogLayerRef = useRef<CogDriveGridLayer | null>(null);

  // Aerial Photo COG (Google Drive Streaming) State — scoped per activeProjectId
  const cogProjectKey = activeProjectId || activeProjectName || 'default';
  const [cogConfig, setCogConfig] = useState<AerialCogConfig | null>(() => getLocalAerialCogConfig(cogProjectKey));
  const [cogPanelOpen, setCogPanelOpen] = useState<boolean>(false);
  const [cogUrlInput, setCogUrlInput] = useState<string>(() => getLocalAerialCogConfig(cogProjectKey)?.driveUrl || '');
  const [cogEpsgInput, setCogEpsgInput] = useState<string>(() => getLocalAerialCogConfig(cogProjectKey)?.epsgOverride || '');
  const [cogOpacity, setCogOpacity] = useState<number>(() => getLocalAerialCogConfig(cogProjectKey)?.opacity ?? 1);
  const [cogEnabled, setCogEnabled] = useState<boolean>(() => getLocalAerialCogConfig(cogProjectKey)?.enabled ?? true);
  const [cogSaving, setCogSaving] = useState<boolean>(false);
  const [cogStatusMsg, setCogStatusMsg] = useState<string | null>(null);
  const [cogMeta, setCogMeta] = useState<CogLayerMetadata | null>(null);
  const [cogError, setCogError] = useState<string | null>(null);
  const [cogActiveTiles, setCogActiveTiles] = useState<number>(0);
  const cogActiveTilesRef = useRef<number>(0);
  cogActiveTilesRef.current = cogActiveTiles;
  const [customDriveApiKey, setCustomDriveApiKey] = useState<string>(() => getLocalCustomDriveApiKey());
  const isGuestRole = (role || '').toLowerCase() === 'tamu' || (role || '').toLowerCase() === 'guest';

  // Sync state flag to prevent infinite loops during drag/zoom sync
  const isSyncingRef = useRef(false);

  // State for Custom Rotation Offset, Dynamic Scale & PNG Exporting
  const [recordToDelete, setRecordToDelete] = useState<LandRecord | null>(null);
  const [selectedDesa, setSelectedDesa] = useState<string>('');
  const [selectedSpan, setSelectedSpan] = useState<string>('');
  const resolvedProjectTitle = useMemo(
    () => resolveProjectTitleByDesa(activeProjectName, selectedDesa, activeProjectId),
    [activeProjectName, selectedDesa, activeProjectId]
  );
  const [rotasiOffset, setRotasiOffset] = useState<number>(0); // Custom +/- rotation adjustment (UserRotationOffset)
  const [projectionCorrection, setProjectionCorrection] = useState<number>(0); // Optional projection correction offset
  const [scaleDenominator, setScaleDenominator] = useState<number>(700);
  const [currentScaleText, setCurrentScaleText] = useState<string>('1:700');
  const [isExportingPNG, setIsExportingPNG] = useState<boolean>(false);
  const [isExportingPDF, setIsExportingPDF] = useState<boolean>(false);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [batchScopeMode, setBatchScopeMode] = useState<'PER_DESA' | 'CUSTOM_SPANS'>('PER_DESA');
  const [batchFormat, setBatchFormat] = useState<'PDF_ZIP' | 'COMBINED_PDF' | 'PNG_ZIP' | 'BOTH_ZIP'>('PDF_ZIP');
  const [batchSelectedDesas, setBatchSelectedDesas] = useState<Set<string>>(new Set());
  const [batchSelectedSpanKeys, setBatchSelectedSpanKeys] = useState<Set<string>>(new Set());
  const [batchDesaFilter, setBatchDesaFilter] = useState<string>('ALL');
  const [batchSearchQuery, setBatchSearchQuery] = useState<string>('');
  const [isBatchRunning, setIsBatchRunning] = useState<boolean>(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; label: string } | null>(null);
  const [batchStatusMsg, setBatchStatusMsg] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const batchCancelRef = useRef<boolean>(false);
  const [fitSpanTrigger, setFitSpanTrigger] = useState<number>(0);
  const [renderMatchStats, setRenderMatchStats] = useState<{
    matchedSpanCount: number;
    matchedDesaCount: number;
    totalFeatures: number;
    cameraTier: 'span' | 'desa' | 'any_span' | 'all_geojson' | 'cog' | 'none';
  }>({ matchedSpanCount: 0, matchedDesaCount: 0, totalFeatures: 0, cameraTier: 'none' });

  // Selected polygon / feature for navigation to Google Maps & details
  const [selectedFeature, setSelectedFeature] = useState<{
    props: any;
    coordinates?: { lat: number; lng: number } | null;
    record?: LandRecord | null;
    displayLabel?: string;
    towerLabel?: string;
    isTower?: boolean;
  } | null>(null);

  // Link URL to open Google Maps with precise pin in a new tab
  const googleMapsUrl = useMemo(() => {
    if (!selectedFeature) return null;
    if (selectedFeature.coordinates?.lat && selectedFeature.coordinates?.lng) {
      return `https://www.google.com/maps?q=${selectedFeature.coordinates.lat},${selectedFeature.coordinates.lng}&z=19`;
    }
    if (selectedFeature.record) {
      const q = [
        selectedFeature.record.DESA ? `Desa ${selectedFeature.record.DESA}` : '',
        selectedFeature.record.KECAMATAN ? `Kecamatan ${selectedFeature.record.KECAMATAN}` : '',
        'Indonesia'
      ].filter(Boolean).join(', ');
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
    }
    const desa = selectedFeature.props?.DESA || selectedFeature.props?.Desa || selectedFeature.props?.desa;
    if (desa) {
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`Desa ${desa}, Indonesia`)}`;
    }
    return null;
  }, [selectedFeature]);

  // Extract distinct Desa list strictly from Daftar Nominatif (records) when available,
  // falling back to GeoJSON bidang layers only when records is empty (avoids messy GeoJSON codes/typos in dropdown)
  const desaOptions = useMemo(() => {
    const recordDesaMap = new Map<string, string>();
    records.forEach(r => {
      if (r.DESA && r.DESA.trim() && isValidDesaName(r.DESA)) {
        const clean = r.DESA.trim().toUpperCase();
        const key = normalizeDesa(clean);
        if (key && !recordDesaMap.has(key)) {
          recordDesaMap.set(key, clean);
        }
      }
    });
    if (recordDesaMap.size > 0) {
      return Array.from(recordDesaMap.values()).sort((a, b) => a.localeCompare(b, 'id-ID'));
    }

    const geoSet = new Set<string>();
    loadedGeoJSONs.forEach(layer => {
      if (!layer.data?.features || layer.type !== 'bidang') return;
      layer.data.features.forEach((f: any) => {
        const props = f.properties || {};
        const d = extractDesaFromProps(props, layer);
        if (d && isValidDesaName(d)) geoSet.add(d.trim().toUpperCase());
      });
    });
    return Array.from(geoSet).sort((a, b) => a.localeCompare(b, 'id-ID'));
  }, [records, loadedGeoJSONs]);

  // Keep selectedDesa valid when desaOptions updates
  useEffect(() => {
    if (desaOptions.length > 0 && (!selectedDesa || !desaOptions.includes(selectedDesa))) {
      setSelectedDesa(desaOptions[0]);
    }
  }, [desaOptions, selectedDesa]);

  // Extract available Spans for selected Desa (prioritizing Daftar Nominatif records)
  const spanOptions = useMemo(() => {
    if (!selectedDesa) return [];
    const recordSpanMap = new Map<string, string>();

    records.forEach(r => {
      if (isSameDesaName(r.DESA, selectedDesa) && r.SPAN && r.SPAN.trim()) {
        const clean = r.SPAN.trim().toUpperCase();
        const key = normalizeSpan(clean) || clean;
        if (!recordSpanMap.has(key)) {
          recordSpanMap.set(key, clean);
        }
      }
    });

    if (recordSpanMap.size > 0) {
      return Array.from(recordSpanMap.values()).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      );
    }

    const geoSet = new Set<string>();
    loadedGeoJSONs.forEach(layer => {
      if (!layer.data?.features || layer.type !== 'bidang') return;
      layer.data.features.forEach((f: any) => {
        const props = f.properties || {};
        const d = extractDesaFromProps(props, layer);
        if (isSameDesaName(d, selectedDesa)) {
          const s = extractSpanFromProps(props, layer);
          if (s && String(s).trim()) geoSet.add(String(s).trim().toUpperCase());
        }
      });
    });

    return Array.from(geoSet).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [records, loadedGeoJSONs, selectedDesa]);

  // Set default Span when span options update
  useEffect(() => {
    if (spanOptions.length > 0) {
      if (!selectedSpan || !spanOptions.includes(selectedSpan)) {
        setSelectedSpan(spanOptions[0]);
      }
    } else {
      setSelectedSpan('');
    }
  }, [spanOptions]);

  // Composite Desa_Span Code
  const desaSpanCode = useMemo(() => {
    if (!selectedDesa || !selectedSpan) return 'DESA_SPAN';
    return `${selectedDesa.replace(/\s+/g, '_')}_${selectedSpan.replace(/\s+/g, '_')}`;
  }, [selectedDesa, selectedSpan]);

  // Filter Spreadsheet Records matching selected Desa + Span
  const filteredRecords = useMemo(() => {
    if (!selectedDesa || !selectedSpan) return [];
    const normSelSpan = normalizeSpan(selectedSpan);

    return records.filter(r => {
      const matchDesa = isSameDesaName(r.DESA, selectedDesa);
      const matchSpan = normalizeSpan(r.SPAN) === normSelSpan;
      return matchDesa && matchSpan;
    }).sort((a, b) => (Number(a.NOBID) || 0) - (Number(b.NOBID) || 0));
  }, [records, selectedDesa, selectedSpan]);

  // Total Area Calculation
  // Total Area Calculation
  const totalLuas = useMemo(() => {
    return filteredRecords.reduce((sum, r) => sum + (Number(r.LUAS) || 0), 0);
  }, [filteredRecords]);

  // ============================================================================
  // GEODETIC CONVERSION: WGS 1984 (Lat/Lng) -> UTM (Easting X, Northing Y) & Web Mercator
  // ============================================================================
  const wgs84ToUtm = (lat: number, lng: number): { x: number; y: number; zone: number; hemisphere: 'N' | 'S'; convergenceDeg: number } => {
    const a = 6378137.0; // WGS84 semi-major axis (m)
    const f = 1 / 298.257223563; // WGS84 flattening
    const k0 = 0.9996;
    const eSq = 2 * f - f * f;
    const ePrimeSq = eSq / (1 - eSq);

    const zone = Math.floor((lng + 180) / 6) + 1;
    const lonOrigin = (zone - 1) * 6 - 180 + 3; // Central meridian of UTM zone
    const latRad = (lat * Math.PI) / 180;
    const lonRad = (lng * Math.PI) / 180;
    const lonOriginRad = (lonOrigin * Math.PI) / 180;
    const dLon = lonRad - lonOriginRad;

    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const tanLat = Math.tan(latRad);

    const N = a / Math.sqrt(1 - eSq * sinLat * sinLat);
    const T = tanLat * tanLat;
    const C = ePrimeSq * cosLat * cosLat;
    const A = cosLat * dLon;

    const e4 = eSq * eSq;
    const e6 = e4 * eSq;
    const M =
      a *
      ((1 - eSq / 4 - (3 * e4) / 64 - (5 * e6) / 256) * latRad -
        ((3 * eSq) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * latRad) +
        ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * latRad) -
        ((35 * e6) / 3072) * Math.sin(6 * latRad));

    const easting =
      500000.0 +
      k0 *
        N *
        (A +
          ((1 - T + C) * Math.pow(A, 3)) / 6 +
          ((5 - 18 * T + T * T + 72 * C - 58 * ePrimeSq) * Math.pow(A, 5)) / 120);

    let northing =
      k0 *
      (M +
        N *
          tanLat *
          ((A * A) / 2 +
            ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
            ((61 - 58 * T + T * T + 600 * C - 330 * ePrimeSq) * Math.pow(A, 6)) / 720));

    const hemisphere: 'N' | 'S' = lat < 0 ? 'S' : 'N';
    if (lat < 0) {
      northing += 10000000.0;
    }

    // Meridian convergence angle (gamma) in degrees
    const convergenceRad = Math.atan(Math.tan(dLon) * sinLat);
    const convergenceDeg = (convergenceRad * 180) / Math.PI;

    return { x: easting, y: northing, zone, hemisphere, convergenceDeg };
  };

  const wgs84ToWebMercator = (lat: number, lng: number): { x: number; y: number } => {
    const R = 6378137.0;
    const x = (lng * Math.PI * R) / 180.0;
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const latRad = (clampedLat * Math.PI) / 180.0;
    const y = R * Math.log(Math.tan(Math.PI / 4 + latRad / 2));
    return { x, y };
  };

  // Build normalized CODE / ID_UNIK lookup for records in the currently active Desa + Span
  const filteredRecordCodeSet = useMemo(() => {
    const set = new Set<string>();
    filteredRecords.forEach(r => {
      const c1 = normalizeNoSpaces(r.CODE);
      const c2 = normalizeNoSpaces(r.ID_UNIK);
      if (c1) set.add(c1);
      if (c2) set.add(c2);
    });
    return set;
  }, [filteredRecords]);

  // Build ordered consecutive tower segments from all loaded tower features so parcels without a SPAN column
  // can still be matched geometrically to the active span (identical to ParcelInputPreviewMap)
  const orderedTowerSegments = useMemo(() => {
    const byId = new Map<
      string,
      { canonicalId: string; displayName: string; sortNum: number; suffix: string; merc: { x: number; y: number } }
    >();

    loadedGeoJSONs.forEach(layer => {
      if (!layer?.data?.features) return;
      const layerNameLower = (layer.name || '').toLowerCase();
      const isLineTapakTower = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layerNameLower);
      if (isLineTapakTower) return;
      const isTowerLayer =
        layer.type === 'tower' ||
        /tower|tapak|tiang|titik|tw/i.test(layerNameLower) ||
        /tower|tapak|tw/i.test(layer.id || '');
      if (!isTowerLayer || (layer.type === 'bidang' && !isTowerLayer)) return;

      layer.data.features.forEach((f: any) => {
        const gType = f?.geometry?.type || '';
        if (gType === 'LineString' || gType === 'MultiLineString') return;
        const center = getFeatureCentroidLngLat(f.geometry);
        if (!center) return;
        const tok = extractPrimaryTowerToken(f.properties || {}, layer, layer.type !== 'bidang');
        if (tok && !byId.has(tok.canonicalId)) {
          byId.set(tok.canonicalId, {
            ...tok,
            merc: wgs84ToWebMercator(center.lat, center.lng)
          });
        }
      });
    });

    const sorted = Array.from(byId.values()).sort((a, b) => {
      if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
      return a.suffix.localeCompare(b.suffix);
    });

    const segments: Array<{
      p1: { x: number; y: number };
      p2: { x: number; y: number };
      lenM: number;
      normSpanKey: string;
    }> = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const lenM = Math.hypot(b.merc.x - a.merc.x, b.merc.y - a.merc.y);
      if (lenM < 15 || lenM > 5000) continue;
      segments.push({
        p1: a.merc,
        p2: b.merc,
        lenM,
        normSpanKey: normalizeSpan(`${a.displayName} - ${b.displayName}`)
      });
    }
    return segments;
  }, [loadedGeoJSONs]);

  const inferNormSpanFromGeometry = (geom: any): string => {
    if (orderedTowerSegments.length === 0) return '';
    const center = getFeatureCentroidLngLat(geom);
    if (!center) return '';
    const m = wgs84ToWebMercator(center.lat, center.lng);
    let best: { score: number; normSpanKey: string } | null = null;
    for (const seg of orderedTowerSegments) {
      const dx = seg.p2.x - seg.p1.x;
      const dy = seg.p2.y - seg.p1.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1) continue;
      const tRaw = ((m.x - seg.p1.x) * dx + (m.y - seg.p1.y) * dy) / lenSq;
      if (tRaw < -0.15 || tRaw > 1.15) continue;
      const t = Math.max(0, Math.min(1, tRaw));
      const perpDistM = Math.hypot(m.x - (seg.p1.x + t * dx), m.y - (seg.p1.y + t * dy));
      if (perpDistM > 350) continue;
      const overshootPenalty =
        tRaw < 0 ? Math.abs(tRaw) * seg.lenM * 2 : tRaw > 1 ? (tRaw - 1) * seg.lenM * 2 : 0;
      const score = perpDistM + overshootPenalty;
      if (!best || score < best.score) {
        best = { score, normSpanKey: seg.normSpanKey };
      }
    }
    return best?.normSpanKey || '';
  };

  // Base GeoJSON Rotation detection from GeoJSON features in selected Desa/Span
  // Note: ArcGIS Data Driven Pages "ROTATE" attribute is Counter-Clockwise (CCW),
  // whereas CSS transform rotate() is Clockwise (CW) -> CSS Angle = (360 - ROTATE) % 360
  const baseGeojsonRotasi = useMemo(() => {
    if (!selectedDesa) return 0;
    const normSelSpan = normalizeSpan(selectedSpan);

    for (const layer of loadedGeoJSONs) {
      if (!layer.data?.features) continue;
      for (const f of layer.data.features) {
        const props = f.properties || {};
        const d = extractDesaFromProps(props, layer);
        const s = extractSpanFromProps(props, layer);
        const normS = normalizeSpan(s) || inferNormSpanFromGeometry(f.geometry);

        if (isSameDesaName(d, selectedDesa) && (!normSelSpan || normS === normSelSpan)) {
          const rotKey = layer.fieldMapping?.rotasi
            ? props[layer.fieldMapping.rotasi]
            : findPropCaseInsensitive(props, ['rotasi', 'rotate', 'rotation', 'angle', 'sudut']);
          const rotNum = Number(rotKey);
          if (!isNaN(rotNum) && rotNum !== 0) {
            return ((360 - (rotNum % 360)) + 360) % 360;
          }
        }
      }
    }
    return 0;
  }, [loadedGeoJSONs, selectedDesa, selectedSpan, orderedTowerSegments]);

  // Helper to extract clean Tower Name e.g. "T.70", "T.11A", "BP 53"
  const featPropsTower = (props: any, layer?: LoadedGeoJSON) => {
    if (!props) return 'Tower';
    const tok = extractPrimaryTowerToken(props, layer, layer?.type !== 'bidang');
    if (tok) return tok.displayName;
    const candidates = extractTowerCandidates(props, layer);
    return candidates[0] || 'Tower';
  };

  // Extract Tower Coordinates (WGS84 Lng/Lat + UTM Easting X / Northing Y) strictly for towers in current active span,
  // OR automatically synthesize from As Tower (jalur) WGS84 LineString if tower points are not in a separate layer!
  const towerPoints = useMemo(() => {
    const list: { name: string; canonicalId: string; sortNum: number; lng: number; lat: number; utmX: number; utmY: number; utmZone: string }[] = [];
    if (!selectedSpan) return list;

    const targetEndpoints = parseSpanEndpoints(selectedSpan);
    const targetIds = new Set(targetEndpoints.map(e => e.canonicalId));

    const getFeatureCoords = (feat: any): { lng: number; lat: number } | null => {
      if (!feat.geometry) return null;
      const geomType = feat.geometry.type;
      const coords = feat.geometry.coordinates;

      if (geomType === 'Point' && Array.isArray(coords) && coords.length >= 2) {
        return { lng: Number(coords[0]), lat: Number(coords[1]) };
      }
      if ((geomType === 'Polygon' || geomType === 'MultiPolygon') && Array.isArray(coords)) {
        return getFeatureCentroidLngLat(feat.geometry);
      }
      return null;
    };

    const foundTowersMap = new Map<string, typeof list[0]>();

    loadedGeoJSONs.forEach(layer => {
      if (!layer.data?.features) return;
      const layerNameLower = (layer.name || '').toLowerCase();
      const isLineTapakTower = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layerNameLower);
      const isTowerLayer =
        layer.type === 'tower' ||
        (!isLineTapakTower && (/tower|tapak|tiang|titik|tw/i.test(layerNameLower) || /tower|tapak|tw/i.test(layer.id || '')));
      // Do not extract point towers from parcel (bidang) polygons
      if (layer.type === 'bidang' && !isTowerLayer) return;

      layer.data.features.forEach((f: any) => {
        const props = f.properties || {};
        const coords = getFeatureCoords(f);
        if (!coords || isNaN(coords.lat) || isNaN(coords.lng)) return;

        // Strictly resolve the feature's primary tower identity so sequential row-index fields (NO=55 on BP 51)
        // NEVER impersonate another tower number (T.55)
        const tok = extractPrimaryTowerToken(props, layer, isTowerLayer && layer.type !== 'bidang');
        if (!tok) return;

        if (targetIds.has(tok.canonicalId) && !foundTowersMap.has(tok.canonicalId)) {
          const utmCalc = wgs84ToUtm(coords.lat, coords.lng);
          const propX = Number(findPropCaseInsensitive(props, ['x', 'easting', 'utm_x']));
          const propY = Number(findPropCaseInsensitive(props, ['y', 'northing', 'utm_y']));
          // Use property X/Y if valid UTM meters (supports equatorial North e.g. Riau Y ~ 51,000 m as well as Southern Hemisphere Y > 1,000,000 m)
          const hasValidUtmProps = !isNaN(propX) && !isNaN(propY) && propX > 100000 && propX < 900000 && propY > 1000;

          foundTowersMap.set(tok.canonicalId, {
            name: tok.displayName,
            canonicalId: tok.canonicalId,
            sortNum: tok.sortNum,
            lng: coords.lng,
            lat: coords.lat,
            utmX: hasValidUtmProps ? propX : utmCalc.x,
            utmY: hasValidUtmProps ? propY : utmCalc.y,
            utmZone: `${utmCalc.zone}${utmCalc.hemisphere}`
          });
        }
      });
    });

    // If Tower layer didn't have both towers, try extracting the exact span vertices from the As Tower (jalur) WGS84 LineString!
    if (foundTowersMap.size < 2 && targetEndpoints.length === 2) {
      const [epSmall, epLarge] = targetEndpoints;
      // Collect active span parcel points to locate the exact segment on As Tower (jalur)
      const normSelSpan = normalizeSpan(selectedSpan);
      const spanBidangPts: { lng: number; lat: number }[] = [];

      loadedGeoJSONs.forEach(layer => {
        if (!layer.data?.features || layer.type !== 'bidang') return;
        layer.data.features.forEach((f: any) => {
          const props = f.properties || {};
          const s = extractSpanFromProps(props, layer);
          const d = extractDesaFromProps(props, layer);
          const normS = normalizeSpan(s) || inferNormSpanFromGeometry(f.geometry);
          const featCodeNorm = normalizeNoSpaces(findPropCaseInsensitive(props, ['code', 'id_unik', 'driven', 'kode']));
          const matchesCode = Boolean(featCodeNorm && filteredRecordCodeSet.has(featCodeNorm));
          if (matchesCode || (normS === normSelSpan && (!selectedDesa || isSameDesaName(d, selectedDesa)))) {
            const collect = (c: any) => {
              if (typeof c?.[0] === 'number' && typeof c?.[1] === 'number') {
                spanBidangPts.push({ lng: Number(c[0]), lat: Number(c[1]) });
              } else if (Array.isArray(c)) {
                c.forEach(collect);
              }
            };
            collect(f.geometry?.coordinates);
          }
        });
      });

      if (spanBidangPts.length > 0) {
        const centroidLng = spanBidangPts.reduce((acc, p) => acc + p.lng, 0) / spanBidangPts.length;
        const centroidLat = spanBidangPts.reduce((acc, p) => acc + p.lat, 0) / spanBidangPts.length;
        const cosLat = Math.cos((centroidLat * Math.PI) / 180);

        let bestSeg: { p1: { lng: number; lat: number }; p2: { lng: number; lat: number }; distSq: number } | null = null;

        loadedGeoJSONs.forEach(layer => {
          if (!layer.data?.features) return;
          // Skip Line Tapak Tower (☒) layers so diagonal cross strokes are never mistaken for corridor bearing
          const isTapakLine = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layer.name || '');
          const isJalur = (layer.type === 'jalur' && !isTapakLine) || (/jalur|as_tower|astower|koridor/i.test(layer.name || '') && !isTapakLine);
          if (!isJalur) return;

          layer.data.features.forEach((f: any) => {
            const geom = f.geometry;
            if (!geom?.coordinates) return;
            const lines: number[][][] =
              geom.type === 'LineString'
                ? [geom.coordinates]
                : geom.type === 'MultiLineString'
                ? geom.coordinates
                : [];

            lines.forEach(lineCoords => {
              for (let i = 0; i < lineCoords.length - 1; i++) {
                const a = lineCoords[i];
                const b = lineCoords[i + 1];
                if (!a || !b || a.length < 2 || b.length < 2) continue;
                const dx = Number(b[0]) - Number(a[0]);
                const dy = Number(b[1]) - Number(a[1]);
                const lenSq = dx * dx + dy * dy;
                if (lenSq < 1e-12) continue;
                const t = Math.max(0, Math.min(1, ((centroidLng - Number(a[0])) * dx + (centroidLat - Number(a[1])) * dy) / lenSq));
                const projLng = Number(a[0]) + t * dx;
                const projLat = Number(a[1]) + t * dy;
                const dSq = Math.pow(centroidLng - projLng, 2) + Math.pow(centroidLat - projLat, 2);

                if (!bestSeg || dSq < bestSeg.distSq) {
                  bestSeg = {
                    p1: { lng: Number(a[0]), lat: Number(a[1]) },
                    p2: { lng: Number(b[0]), lat: Number(b[1]) },
                    distSq: dSq
                  };
                }
              }
            });
          });
        });

        if (bestSeg) {
          const seg = bestSeg as { p1: { lng: number; lat: number }; p2: { lng: number; lat: number }; distSq: number };
          const segLenM = Math.hypot((seg.p2.lng - seg.p1.lng) * 111412.84 * cosLat, (seg.p2.lat - seg.p1.lat) * 111132.92);
          const distCenterM = Math.sqrt(seg.distSq) * 111320;
          // Guard: only treat line vertices as single-span towers if segment length is realistic (25..1200 m) and nearby
          if (segLenM >= 25 && segLenM <= 1200 && distCenterM <= 1200) {
            let ptSmall = seg.p1;
            let ptLarge = seg.p2;
            const knownSmall = foundTowersMap.get(epSmall.canonicalId);
            const knownLarge = foundTowersMap.get(epLarge.canonicalId);
            if (knownSmall) {
              const d1 = Math.hypot(seg.p1.lng - knownSmall.lng, seg.p1.lat - knownSmall.lat);
              const d2 = Math.hypot(seg.p2.lng - knownSmall.lng, seg.p2.lat - knownSmall.lat);
              if (d2 < d1) {
                ptSmall = seg.p2;
                ptLarge = seg.p1;
              }
            } else if (knownLarge) {
              const d1 = Math.hypot(seg.p1.lng - knownLarge.lng, seg.p1.lat - knownLarge.lat);
              const d2 = Math.hypot(seg.p2.lng - knownLarge.lng, seg.p2.lat - knownLarge.lat);
              if (d1 < d2) {
                ptSmall = seg.p2;
                ptLarge = seg.p1;
              }
            }

            const utm1 = wgs84ToUtm(ptSmall.lat, ptSmall.lng);
            const utm2 = wgs84ToUtm(ptLarge.lat, ptLarge.lng);
            if (!foundTowersMap.has(epSmall.canonicalId)) {
              foundTowersMap.set(epSmall.canonicalId, {
                name: epSmall.displayName,
                canonicalId: epSmall.canonicalId,
                sortNum: epSmall.sortNum,
                lng: ptSmall.lng,
                lat: ptSmall.lat,
                utmX: utm1.x,
                utmY: utm1.y,
                utmZone: `${utm1.zone}${utm1.hemisphere}`
              });
            }
            if (!foundTowersMap.has(epLarge.canonicalId)) {
              foundTowersMap.set(epLarge.canonicalId, {
                name: epLarge.displayName,
                canonicalId: epLarge.canonicalId,
                sortNum: epLarge.sortNum,
                lng: ptLarge.lng,
                lat: ptLarge.lat,
                utmX: utm2.x,
                utmY: utm2.y,
                utmZone: `${utm2.zone}${utm2.hemisphere}`
              });
            }
          }
        }
      }
    }

    // Sort strictly by tower number so index 0 is ALWAYS Tower Kecil (Left) and index 1 is ALWAYS Tower Besar (Right)
    const result = Array.from(foundTowersMap.values());
    result.sort((a, b) => {
      if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    return result;
  }, [loadedGeoJSONs, selectedSpan, selectedDesa, orderedTowerSegments, filteredRecordCodeSet]);

  // ============================================================================
  // AUTOMATIC HORIZONTAL SPAN SLOPE CALCULATION (TOWER KECIL DI KIRI -> TOWER BESAR DI KANAN)
  // ============================================================================
  const spanSlopeDetails = useMemo(() => {
    // 1. Primary Source: Tower Kecil (t1) -> Tower Besar (t2) from Tower / As Tower WGS84 coordinates
    if (towerPoints && towerPoints.length >= 2) {
      const t1 = towerPoints[0]; // Tower Kecil (Wajib di Kiri)
      const t2 = towerPoints[towerPoints.length - 1]; // Tower Besar (Wajib di Kanan)

      // Web Mercator vector (for exact horizontal alignment on Leaflet EPSG:3857 canvas)
      const merc1 = wgs84ToWebMercator(t1.lat, t1.lng);
      const merc2 = wgs84ToWebMercator(t2.lat, t2.lng);
      const dMercX = merc2.x - merc1.x;
      const dMercY = merc2.y - merc1.y;

      // UTM metric vector (for engineering report, distance, and ArcGIS Data Driven Pages ROTATE)
      const dUtmX = t2.utmX - t1.utmX;
      const dUtmY = t2.utmY - t1.utmY;
      const spanDistanceMeters = Math.hypot(dUtmX, dUtmY);

      if (Math.abs(dMercX) > 1e-6 || Math.abs(dMercY) > 1e-6) {
        // On Leaflet screen: +X is East, +Y_screen is South (-dMercY).
        // Rotating container clockwise by atan2(dMercY, dMercX) puts vector (t1 -> t2) at 0° (pointing right: t1 Left, t2 Right).
        const webClockwiseDeg = ((Math.atan2(dMercY, dMercX) * 180) / Math.PI + 360) % 360;
        const utmClockwiseDeg = ((Math.atan2(dUtmY, dUtmX) * 180) / Math.PI + 360) % 360;
        const arcgisRotateCcwDeg = ((360 - utmClockwiseDeg) + 360) % 360;
        // True North Azimuth (0° = North, 90° = East, 180° = South, 270° = West)
        const azimuthDeg = ((Math.atan2(dUtmX, dUtmY) * 180) / Math.PI + 360) % 360;

        return {
          source: 'AS_TOWER_WGS84' as const,
          t1,
          t2,
          fromName: t1.name || 'Tower Kiri',
          toName: t2.name || 'Tower Kanan',
          utmZoneLabel: t1.utmZone || '49S',
          dX: dUtmX,
          dY: dUtmY,
          distanceMeters: spanDistanceMeters,
          dUtmX,
          dUtmY,
          spanDistanceMeters,
          webClockwiseDeg,
          utmClockwiseDeg,
          arcgisRotateCcwDeg,
          azimuthDeg
        };
      }
    }

    // 2. Fallback: Principal Axis of current span's parcels (bidang) in WGS84
    const normSelSpan = normalizeSpan(selectedSpan);
    const normSelDesa = normalizeDesa(selectedDesa);
    const spanPts: { lng: number; lat: number; mercX: number; mercY: number }[] = [];

    loadedGeoJSONs.forEach(layer => {
      if (!layer?.data?.features) return;
      layer.data.features.forEach((f: any) => {
        const props = f.properties || {};
        const s = extractSpanFromProps(props, layer);
        const d = extractDesaFromProps(props, layer);
        const normS = normalizeSpan(s) || inferNormSpanFromGeometry(f.geometry);
        const featCodeNorm = normalizeNoSpaces(findPropCaseInsensitive(props, ['code', 'id_unik', 'driven', 'kode']));
        const matchesCode = Boolean(featCodeNorm && filteredRecordCodeSet.has(featCodeNorm));
        if (matchesCode || (normSelSpan && normS === normSelSpan && (!selectedDesa || isSameDesaName(d, selectedDesa)))) {
          const collect = (c: any) => {
            if (typeof c?.[0] === 'number' && typeof c?.[1] === 'number') {
              const lng = Number(c[0]);
              const lat = Number(c[1]);
              const m = wgs84ToWebMercator(lat, lng);
              spanPts.push({ lng, lat, mercX: m.x, mercY: m.y });
            } else if (Array.isArray(c)) {
              c.forEach(collect);
            }
          };
          collect(f.geometry?.coordinates);
        }
      });
    });

    if (spanPts.length >= 2) {
      let maxDistSq = -1;
      let p1 = spanPts[0];
      let p2 = spanPts[1];
      const step = Math.max(1, Math.floor(spanPts.length / 100));
      for (let i = 0; i < spanPts.length; i += step) {
        for (let j = i + 1; j < spanPts.length; j += step) {
          const dx = spanPts[j].mercX - spanPts[i].mercX;
          const dy = spanPts[j].mercY - spanPts[i].mercY;
          const dSq = dx * dx + dy * dy;
          if (dSq > maxDistSq) {
            maxDistSq = dSq;
            p1 = spanPts[i];
            p2 = spanPts[j];
          }
        }
      }

      // If baseGeojsonRotasi exists from ArcGIS ROTATE field, align p1->p2 direction with it
      let webClockwiseDeg = ((Math.atan2(p2.mercY - p1.mercY, p2.mercX - p1.mercX) * 180) / Math.PI + 360) % 360;
      if (baseGeojsonRotasi !== 0) {
        const diff = Math.abs((((webClockwiseDeg - baseGeojsonRotasi) % 360) + 540) % 360 - 180);
        if (diff > 90) {
          webClockwiseDeg = (webClockwiseDeg + 180) % 360;
        }
      }

      const u1 = wgs84ToUtm(p1.lat, p1.lng);
      const u2 = wgs84ToUtm(p2.lat, p2.lng);
      const eps = parseSpanEndpoints(selectedSpan);
      const dUtmX = u2.x - u1.x;
      const dUtmY = u2.y - u1.y;
      const spanDistanceMeters = Math.hypot(dUtmX, dUtmY);
      return {
        source: 'SPAN_POLYGON_AXIS' as const,
        t1: null,
        t2: null,
        fromName: eps[0]?.displayName || 'Ujung Kiri',
        toName: eps[1]?.displayName || 'Ujung Kanan',
        utmZoneLabel: `${u1.zone}${u1.hemisphere}`,
        dX: dUtmX,
        dY: dUtmY,
        distanceMeters: spanDistanceMeters,
        dUtmX,
        dUtmY,
        spanDistanceMeters,
        webClockwiseDeg,
        utmClockwiseDeg: webClockwiseDeg,
        arcgisRotateCcwDeg: ((360 - webClockwiseDeg) + 360) % 360,
        azimuthDeg: ((90 - webClockwiseDeg) % 360 + 360) % 360
      };
    }

    return null;
  }, [towerPoints, loadedGeoJSONs, selectedSpan, selectedDesa, baseGeojsonRotasi, orderedTowerSegments, filteredRecordCodeSet]);

  const towerCalculatedRotasi = useMemo(() => {
    return spanSlopeDetails ? spanSlopeDetails.webClockwiseDeg : null;
  }, [spanSlopeDetails]);

  // Combined Base Rotation: Prefer WGS84 As Tower / Tapak Tower bearing calculation, else fall back to GeoJSON attribute rotation
  const computedBaseRotasi = useMemo(() => {
    if (towerCalculatedRotasi !== null) {
      return towerCalculatedRotasi;
    }
    return baseGeojsonRotasi;
  }, [towerCalculatedRotasi, baseGeojsonRotasi]);

  // Formula: FinalRotation = BaseRotation (Line Bearing / GeoJSON) + UserRotationOffset + ProjectionCorrection
  const effectiveRotationAngle = useMemo(() => {
    return ((computedBaseRotasi + rotasiOffset + projectionCorrection) % 360 + 360) % 360;
  }, [computedBaseRotasi, rotasiOffset, projectionCorrection]);

  // Helper to extract building rows for a record
  const getRecordBuildings = (r: any): { bentuk: string; luas: string }[] => {
    const result: { bentuk: string; luas: string }[] = [];

    if (Array.isArray(r.buildings)) {
      r.buildings.forEach((b: any) => {
        if (!b) return;
        const btk = (b.bentuk || b.jenis || b.BENTUK_BANGUNAN || b.BENTUK || '').trim();
        const ls = (b.luas || b.LUAS_BANGUNAN || b.LUAS || '').trim();
        if (btk || ls) {
          const cleanBtk = btk ? (btk.toUpperCase().startsWith('BANGUNAN') ? btk.toUpperCase() : `BANGUNAN (${btk.toUpperCase()})`) : 'BANGUNAN';
          result.push({ bentuk: cleanBtk, luas: ls });
        }
      });
    }

    if (result.length === 0) {
      for (let i = 1; i <= 8; i++) {
        const btk = (r[`BENTUK BANGUNAN ${i}`] || r[`BENTUK_BANGUNAN_${i}`] || r[`JENIS BANGUNAN ${i}`] || '').trim();
        const ls = (r[`LUAS BANGUNAN ${i}`] || r[`LUAS_BANGUNAN_${i}`] || '').trim();
        if (btk || ls) {
          const cleanBtk = btk ? (btk.toUpperCase().startsWith('BANGUNAN') ? btk.toUpperCase() : `BANGUNAN (${btk.toUpperCase()})`) : 'BANGUNAN';
          result.push({ bentuk: cleanBtk, luas: ls });
        }
      }
    }

    if (result.length === 0) {
      const btk = (r.BENTUK_BANGUNAN || r.BANGUNAN || r.BENTUK || r['BENTUK BANGUNAN'] || '').trim();
      const ls = (r.LUAS_BANGUNAN || r.LUAS_BANG || r['LUAS BANGUNAN'] || '').trim();
      if (btk || ls) {
        const cleanBtk = btk ? (btk.toUpperCase().startsWith('BANGUNAN') ? btk.toUpperCase() : `BANGUNAN (${btk.toUpperCase()})`) : 'BANGUNAN';
        result.push({ bentuk: cleanBtk, luas: ls });
      }
    }

    return result;
  };

  // Initialize & Synchronize Leaflet Map instances
  useEffect(() => {
    if (!topMapContainerRef.current || !bottomMapContainerRef.current) return;

    // Destroy previous map instances if existing
    if (topMapRef.current) {
      topMapRef.current.remove();
      topMapRef.current = null;
    }
    if (bottomMapRef.current) {
      bottomMapRef.current.remove();
      bottomMapRef.current = null;
    }

    // Default center (Kebondalem / Banyusari)
    const initialCenter: L.LatLngExpression = [-7.284, 110.355];
    const initialZoom = 17;

    // 1. Initialize Top Map (Pure White Vector CAD Sket matching 550mm x 234mm reference sheet)
    const topSvgRenderer = L.svg({ padding: 0.6 });
    const topMap = L.map(topMapContainerRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      zoomSnap: 0.1,
      zoomDelta: 0.25,
      zoomControl: true,
      attributionControl: false,
      scrollWheelZoom: false,
      renderer: topSvgRenderer
    });

    topMapRef.current = topMap;

    // 2. Initialize Bottom Map (Drone COG / Satellite Basemap)
    const bottomMap = L.map(bottomMapContainerRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      zoomSnap: 0.1,
      zoomDelta: 0.25,
      zoomControl: true,
      attributionControl: false,
      scrollWheelZoom: false
    });

    // Bottom Basemap: Satellite imagery (Esri World Imagery supports CORS for crisp PNG/PDF export; COG Drone overrides on top when configured)
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxNativeZoom: 18,
      maxZoom: 21,
      crossOrigin: 'anonymous'
    }).addTo(bottomMap);

    bottomMapRef.current = bottomMap;

    // 3. Map Sync Handler (Top -> Bottom)
    const syncTopToBottom = () => {
      if (isSyncingRef.current || !bottomMapRef.current || !(bottomMapRef.current as any)._mapPane) return;
      isSyncingRef.current = true;
      try {
        bottomMapRef.current.setView(topMap.getCenter(), topMap.getZoom(), { animate: false });
      } catch (e) {}
      isSyncingRef.current = false;
    };

    // 4. Map Sync Handler (Bottom -> Top)
    const syncBottomToTop = () => {
      if (isSyncingRef.current || !topMapRef.current || !(topMapRef.current as any)._mapPane) return;
      isSyncingRef.current = true;
      try {
        topMapRef.current.setView(bottomMap.getCenter(), bottomMap.getZoom(), { animate: false });
      } catch (e) {}
      isSyncingRef.current = false;
    };

    topMap.on('move', syncTopToBottom);
    bottomMap.on('move', syncBottomToTop);

    // Dynamic Scale Calculation calibrated strictly to the 526mm inner map frame width on the 550mm x 234mm sheet
    const updateMapScale = () => {
      if (!topMapRef.current || !(topMapRef.current as any)._mapPane) return;
      try {
        const zoom = topMapRef.current.getZoom();
        const center = topMapRef.current.getCenter();
        const latRad = (center.lat * Math.PI) / 180;
        const metersPerPixel = (156543.03392 * Math.cos(latRad)) / Math.pow(2, zoom);
        const visibleViewport = topMapContainerRef.current?.parentElement?.parentElement;
        const visibleWidthPx = visibleViewport?.clientWidth || 1200;
        const visibleGroundWidthMeters = metersPerPixel * visibleWidthPx;
        // Inner map frame width on the 550mm sheet is 526mm = 0.526m
        const rawScale = visibleGroundWidthMeters / 0.526;

        let roundedScale = 700;
        if (rawScale < 350) roundedScale = Math.max(100, Math.round(rawScale / 25) * 25);
        else if (rawScale <= 1200) roundedScale = Math.round(rawScale / 50) * 50;
        else roundedScale = Math.round(rawScale / 100) * 100;

        setScaleDenominator(roundedScale);
        setCurrentScaleText(`1:${roundedScale}`);
        ensureTopMapSvgHatchDefs(topMapRef.current);
      } catch (e) {}
    };

    topMap.on('zoomend', updateMapScale);
    topMap.on('moveend', updateMapScale);
    updateMapScale();

    return () => {
      topMap.off('move', syncTopToBottom);
      bottomMap.off('move', syncBottomToTop);
      topMap.off('zoomend', updateMapScale);
      topMap.off('moveend', updateMapScale);
      try {
        topMap.stop();
        topMap.remove();
      } catch (e) {}
      try {
        bottomMap.stop();
        bottomMap.remove();
      } catch (e) {}
      topMapRef.current = null;
      bottomMapRef.current = null;
    };
  }, []);

  // Subscribe to per-project Aerial COG Drive config in Firestore (synced across all Google accounts)
  useEffect(() => {
    const localInit = getLocalAerialCogConfig(cogProjectKey);
    setCogConfig(localInit);
    setCogUrlInput(localInit?.driveUrl || '');
    setCogEpsgInput(localInit?.epsgOverride || '');
    setCogOpacity(localInit?.opacity ?? 1);
    setCogEnabled(localInit?.enabled ?? true);
    setCogMeta(null);
    setCogError(null);
    setCogStatusMsg(null);

    const unsubscribe = subscribeAerialCogConfig(cogProjectKey, (cloudCfg, cloudApiKey) => {
      setCustomDriveApiKey(cloudApiKey || '');
      setCogConfig(cloudCfg);
      if (cloudCfg) {
        setCogUrlInput(cloudCfg.driveUrl || '');
        setCogEpsgInput(cloudCfg.epsgOverride || '');
        setCogOpacity(cloudCfg.opacity ?? 1);
        setCogEnabled(cloudCfg.enabled ?? true);
      } else {
        setCogMeta(null);
      }
    });

    return () => {
      unsubscribe();
    };
  }, [cogProjectKey]);

  // Attach / Update Google Drive COG Streaming Layer on Bottom Map (Citra Satelit / Drone)
  useEffect(() => {
    const bottomMap = bottomMapRef.current;
    if (!bottomMap || !(bottomMap as any)._mapPane) return;

    // Clean up previous COG layer if any
    if (cogLayerRef.current) {
      try {
        bottomMap.removeLayer(cogLayerRef.current);
      } catch {
        // ignore
      }
      cogLayerRef.current = null;
    }

    setCogActiveTiles(0);
    setCogError(null);

    if (!cogConfig?.fileId || !cogEnabled) {
      return;
    }

    let cancelled = false;
    const layer = new CogDriveGridLayer({
      fileId: cogConfig.fileId,
      accessToken,
      googleApiKey: customDriveApiKey,
      epsgOverride: cogConfig.epsgOverride || '',
      opacity: cogOpacity,
      zIndex: 200,
      onMetadataLoaded: (meta) => {
        if (!cancelled) {
          setCogMeta(meta);
          setCogError(null);
        }
      },
      onError: (msg) => {
        if (!cancelled) {
          setCogError(msg);
        }
      },
      onTileActivity: (count) => {
        if (!cancelled) {
          setCogActiveTiles(count);
        }
      }
    });

    layer.addTo(bottomMap);
    cogLayerRef.current = layer;

    // Trigger metadata read eagerly so user immediately sees CRS, file size & bounds
    layer.initMetadata().catch(() => {
      // error already reported via onError callback
    });

    return () => {
      cancelled = true;
      if (cogLayerRef.current === layer) {
        try {
          bottomMap.removeLayer(layer);
        } catch {
          // ignore
        }
        cogLayerRef.current = null;
      }
    };
  }, [cogConfig?.fileId, cogConfig?.epsgOverride, cogEnabled, accessToken, customDriveApiKey]);

  // Smooth opacity updates without re-fetching any COG tiles from Google Drive
  useEffect(() => {
    if (cogLayerRef.current) {
      cogLayerRef.current.setOpacity(cogOpacity);
    }
  }, [cogOpacity]);

  const handleSaveCogLink = async () => {
    const trimmedUrl = cogUrlInput.trim();
    if (!trimmedUrl) {
      setCogError('Silakan tempel link Google Drive file Foto Udara (.tif COG) terlebih dahulu.');
      return;
    }
    const fileId = extractGoogleDriveFileId(trimmedUrl);
    if (!fileId) {
      setCogError('Format link Google Drive tidak dikenali. Contoh: https://drive.google.com/file/d/FILE_ID/view?usp=sharing');
      return;
    }

    setCogSaving(true);
    setCogError(null);
    setCogStatusMsg(null);
    try {
      const nextCfg: AerialCogConfig = {
        driveUrl: trimmedUrl,
        fileId,
        enabled: true,
        opacity: cogOpacity,
        epsgOverride: cogEpsgInput,
        updatedAt: Date.now(),
        updatedBy: userEmail || ''
      };
      await saveAerialCogConfigToCloud(cogProjectKey, nextCfg);
      setCogConfig(nextCfg);
      setCogEnabled(true);
      setCogStatusMsg('Link Foto Udara COG berhasil dipasang & disinkronkan untuk jalur ini!');
    } catch (err: any) {
      setCogError(`Gagal menyimpan konfigurasi COG: ${err?.message || err}`);
    } finally {
      setCogSaving(false);
    }
  };

  const handleRemoveCogLink = async () => {
    setCogSaving(true);
    setCogError(null);
    setCogStatusMsg(null);
    try {
      await saveAerialCogConfigToCloud(cogProjectKey, null);
      setCogConfig(null);
      setCogUrlInput('');
      setCogEpsgInput('');
      setCogMeta(null);
      setCogStatusMsg('Layer Foto Udara COG untuk jalur ini telah dihapus.');
    } catch (err: any) {
      setCogError(`Gagal menghapus link COG: ${err?.message || err}`);
    } finally {
      setCogSaving(false);
    }
  };

  const handleToggleCogEnabled = async () => {
    const nextEnabled = !cogEnabled;
    setCogEnabled(nextEnabled);
    // Guests toggle visibility locally for their own viewport without overwriting shared config
    if (cogConfig && !isGuestRole) {
      try {
        await saveAerialCogConfigToCloud(cogProjectKey, {
          ...cogConfig,
          enabled: nextEnabled,
          opacity: cogOpacity,
          updatedAt: Date.now(),
          updatedBy: userEmail || cogConfig.updatedBy || ''
        });
      } catch {
        // local state already updated
      }
    }
  };

  const handleZoomToCog = () => {
    if (!cogMeta?.boundsLatLng || !cogMeta.boundsLatLng.isValid()) return;
    const bottomMap = bottomMapRef.current;
    if (bottomMap && (bottomMap as any)._mapPane) {
      bottomMap.fitBounds(cogMeta.boundsLatLng, { animate: true, padding: [24, 24], maxZoom: 18 });
    }
  };

  const formatFileSize = (bytes?: number) => {
    if (!bytes || !Number.isFinite(bytes)) return '';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024).toFixed(0)} KB`;
  };

  // Render Features & Layers on Both Maps
  useEffect(() => {
    const topMap = topMapRef.current;
    const bottomMap = bottomMapRef.current;
    if (!topMap || !bottomMap || !selectedDesa) return;

    const normSelDesa = normalizeDesa(selectedDesa);
    const normSelSpan = normalizeSpan(selectedSpan);

    // Group for layer removal
    const topLayerGroup = L.layerGroup().addTo(topMap);
    const bottomLayerGroup = L.layerGroup().addTo(bottomMap);

    const spanBidangBounds: L.LatLngBounds[] = [];
    const spanOtherBounds: L.LatLngBounds[] = [];
    const spanBidangVertices: Array<{ lat: number; lng: number }> = [];
    const spanOtherVertices: Array<{ lat: number; lng: number }> = [];
    const desaVertices: Array<{ lat: number; lng: number }> = [];
    const anySpanVertices: Array<{ lat: number; lng: number }> = [];
    const allLoadedVertices: Array<{ lat: number; lng: number }> = [];
    const activeBidangRings: LngLatRing[] = [];
    const otherDesaBidangRings: LngLatRing[] = [];
    const otherDesaCorridorEntries: Array<{ ring: LngLatRing; desaNorm: string; desaLabel: string }> = [];
    const foregroundStrokeLayers: Array<L.GeoJSON> = [];

    let parcelColorSeq = 0;
    let totalFeaturesCount = 0;
    let matchedSpanCount = 0;
    let matchedDesaCount = 0;

    // Iterate through loaded GeoJSON layers
    loadedGeoJSONs.forEach(layer => {
      if (!layer.data?.features) return;

      const layerNameLower = (layer.name || '').toLowerCase();
      const isLineTapakTower = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layerNameLower);
      const isTowerLayer = layer.type === 'tower' || (!isLineTapakTower && (/tower|tapak|tw/i.test(layerNameLower) || /tower|tapak|tw/i.test(layer.id || '')));
      const isJalurLayer = layer.type === 'jalur';
      const isBatasDesaLayer = /batas[\s_-]?desa|admin[\s_-]?desa|boundary/i.test(layerNameLower);
      const isBuildingLayer = /bangunan|building|rumah/i.test(layerNameLower);

      layer.data.features.forEach((feature: any) => {
        if (!feature || !feature.geometry) return;
        totalFeaturesCount++;

        const props = feature.properties || {};
        const featDesa = extractDesaFromProps(props, layer);
        const featSpan = extractSpanFromProps(props, layer);
        const featNobid = extractNobidFromProps(props, layer);
        const featCodeNorm = normalizeNoSpaces(findPropCaseInsensitive(props, ['code', 'id_unik', 'driven', 'kode']));
        const matchesFilteredCode = Boolean(featCodeNorm && filteredRecordCodeSet.has(featCodeNorm));

        const normFeatSpan = isJalurLayer
          ? ''
          : normalizeSpan(featSpan) || (!isTowerLayer ? inferNormSpanFromGeometry(feature.geometry) : '');
        const isSameSpan = Boolean(!isJalurLayer && (matchesFilteredCode || (normSelSpan && normFeatSpan === normSelSpan)));
        const isSameDesa = Boolean(
          matchesFilteredCode ||
          !selectedDesa ||
          isSameDesaName(featDesa, selectedDesa) ||
          (!normalizeDesa(featDesa) && isSameSpan)
        );
        const isPointGeom = feature.geometry?.type === 'Point' || feature.geometry?.type === 'MultiPoint';
        const isFeatureTower = isTowerLayer || (
          layer.type !== 'bidang' &&
          !isJalurLayer &&
          (
            isPointGeom ||
            Boolean(
              findPropCaseInsensitive(props, [
                'towernumb', 'tower_numb', 'tower', 'no_tower', 'id_tower', 'nomor_tower',
                'no_tapak', 'tapak', 'tapaktower', 'tapak_tower', 'id_tapak', 'tower_no'
              ]) ||
              (props.type && String(props.type).toLowerCase().includes('tower')) ||
              (props.layer && String(props.layer).toLowerCase().includes('tower')) ||
              (props.layer && String(props.layer).toLowerCase().includes('tapak'))
            )
          )
        );

        // Track actual geometry vertices for fallback so the camera NEVER stays stranded in Central Java
        if (allLoadedVertices.length < 800) {
          const c = getFeatureCentroidLngLat(feature.geometry);
          if (c && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180) {
            allLoadedVertices.push(c);
            if (isSameSpan) anySpanVertices.push(c);
          }
        }

        // Collect neighboring-village parcel polygons (non-null DESA !== selectedDesa) to render empty Koridor ROW lines
        const isOtherDesaBidang =
          Boolean(selectedDesa) &&
          isValidDesaName(featDesa) &&
          !isSameDesaName(featDesa, selectedDesa) &&
          !matchesFilteredCode &&
          !isJalurLayer &&
          !isFeatureTower &&
          !isBatasDesaLayer &&
          !isBuildingLayer &&
          (feature.geometry?.type === 'Polygon' || feature.geometry?.type === 'MultiPolygon');

        if (isOtherDesaBidang) {
          const rings = extractOuterRingsFromGeometry(feature.geometry);
          const cleanDesaLabel = String(featDesa || '')
            .replace(/^(desa|kelurahan|kel|dsa)\.?\s+/i, '')
            .trim()
            .toUpperCase();
          const dNorm = normalizeDesa(featDesa);
          rings.forEach(r => {
            otherDesaBidangRings.push(r);
            if (dNorm && cleanDesaLabel) {
              otherDesaCorridorEntries.push({ ring: r, desaNorm: dNorm, desaLabel: cleanDesaLabel });
            }
          });
          return;
        }

        // Render all features in selectedDesa (plus continuous jalur/towers/batas desa across the span frame)
        if (isSameDesa || isSameSpan || isJalurLayer || isFeatureTower || isBatasDesaLayer || isBuildingLayer) {
          if (
            isSameDesa &&
            !isJalurLayer &&
            !isFeatureTower &&
            !isBatasDesaLayer &&
            !isBuildingLayer &&
            (feature.geometry?.type === 'Polygon' || feature.geometry?.type === 'MultiPolygon')
          ) {
            const rings = extractOuterRingsFromGeometry(feature.geometry);
            rings.forEach(r => activeBidangRings.push(r));
          }
          const isHighlighted = isSameSpan || isJalurLayer || isFeatureTower;

          // Feature classification matching reference PDF Legend (strictly from symbology/class/name fields, never desa/DRIVEN)
          const { isRoad, isWater, isBatasDesa, isBuilding1, isBuilding2 } = classifyFeatureSymbology(props, {
            isTowerOrJalur: isFeatureTower || isJalurLayer,
            isBatasDesaLayer,
            isBuildingLayer
          });

          // Clean number string (strip 'No. ', 'No ', 'Bidang ', etc.)
          const cleanNum = featNobid ? String(featNobid).trim().replace(/^(no\.\s*|no\s+|bidang\s+|no:\s*)/i, '').trim() : '';
          const parsedNum = parseInt(cleanNum, 10);
          const paletteIdx = Number.isFinite(parsedNum) && parsedNum > 0
            ? (parsedNum - 1) % PARCEL_TOP_HATCH_PALETTE.length
            : (parcelColorSeq++) % PARCEL_TOP_HATCH_PALETTE.length;
          const topHatchEntry = PARCEL_TOP_HATCH_PALETTE[paletteIdx];
          const bottomStrokeColor = PARCEL_BOTTOM_STROKE_PALETTE[paletteIdx];

          let topStyle: L.PathOptions;
          let bottomStyle: L.PathOptions;

          if (isBatasDesa) {
            topStyle = {
              color: '#000000',
              weight: 1.3,
              dashArray: '10, 3, 2, 3, 2, 3',
              fillOpacity: 0
            };
            bottomStyle = {
              color: '#f8fafc',
              weight: 1.5,
              dashArray: '10, 3, 2, 3, 2, 3',
              fillOpacity: 0
            };
          } else if (isBuilding2) {
            topStyle = {
              color: '#581c87',
              weight: 1.1,
              fillColor: '#9333ea',
              fillOpacity: 0.92
            };
            bottomStyle = {
              color: '#d8b4fe',
              weight: 1.4,
              fillColor: '#9333ea',
              fillOpacity: 0.55
            };
          } else if (isBuilding1) {
            topStyle = {
              color: '#5c4814',
              weight: 1.1,
              fillColor: '#8f7226',
              fillOpacity: 0.92
            };
            bottomStyle = {
              color: '#fde68a',
              weight: 1.4,
              fillColor: '#8f7226',
              fillOpacity: 0.55
            };
          } else if (isRoad) {
            topStyle = {
              color: '#dc2626',
              weight: 1.1,
              fillColor: 'url(#pbt-hatch-jalan)',
              fillOpacity: 1
            };
            bottomStyle = {
              color: '#f87171',
              weight: 1.8,
              fillOpacity: 0
            };
          } else if (isWater) {
            topStyle = {
              color: '#0284c7',
              weight: 1.1,
              fillColor: 'url(#pbt-hatch-air)',
              fillOpacity: 1
            };
            bottomStyle = {
              color: '#38bdf8',
              weight: 1.8,
              fillOpacity: 0
            };
          } else if (isLineTapakTower) {
            // Crisp solid red lines for CAD Line Tapak Tower (kotak + silang X)
            topStyle = {
              color: '#dc2626',
              weight: 1.4,
              opacity: 1,
              fillOpacity: 0
            };
            bottomStyle = {
              color: '#ef4444',
              weight: 1.6,
              opacity: 1,
              fillOpacity: 0
            };
          } else if (isFeatureTower) {
            topStyle = {
              color: '#dc2626',
              weight: 1.4,
              fillColor: '#ffffff',
              fillOpacity: 0
            };
            bottomStyle = {
              color: '#ef4444',
              weight: 1.6,
              fillOpacity: 0
            };
          } else if (isJalurLayer) {
            // Koridor ROW: crisp thin black border/lines on Top Map, light crisp lines on Bottom Map
            topStyle = {
              color: '#111827',
              weight: 1.1,
              opacity: 0.95,
              fillOpacity: 0
            };
            bottomStyle = {
              color: '#e2e8f0',
              weight: 1.1,
              opacity: 0.85,
              fillOpacity: 0
            };
          } else {
            // Areal Bidang Tanah: Diagonal pastel SVG hatch on pure-white Top Map; HOLLOW bright pastel outline on Drone Bottom Map
            topStyle = {
              color: topHatchEntry.stroke,
              weight: isHighlighted ? 1.15 : 0.85,
              opacity: isHighlighted ? 0.95 : 0.65,
              fillColor: `url(#${topHatchEntry.id})`,
              fillOpacity: isHighlighted ? 1 : 0.55
            };
            bottomStyle = {
              color: bottomStrokeColor,
              weight: isHighlighted ? 1.85 : 1.1,
              opacity: isHighlighted ? 0.98 : 0.65,
              fillOpacity: 0
            };
          }

          // Determine label for feature (number for plot, name for road/river)
          let displayLabel = cleanNum;
          if (!displayLabel) {
            const otherLabel = findPropCaseInsensitive(props, ['nama', 'name', 'ket', 'deskripsi', 'jalan', 'sungai', 'objek', 'obyek', 'tipe']);
            if (otherLabel) displayLabel = String(otherLabel).trim();
          }
          if (!displayLabel && isRoad) displayLabel = 'JALAN';
          if (!displayLabel && isWater) displayLabel = 'SUNGAI';

          const towerLabel = featPropsTower(feature.properties, layer);

          // Pure text tower label (no background/border wrapper box so Tapak Tower geometry underneath remains unobstructed)
          const buildTowerMarkerHtml = (isBottomMap = false) => `
              <div class="relative flex items-center justify-center pointer-events-none" style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;">
                <span style="${
                  isBottomMap
                    ? 'color: #ffffff; text-shadow: -1px -1px 0 rgba(0,0,0,0.95), 1px -1px 0 rgba(0,0,0,0.95), -1px 1px 0 rgba(0,0,0,0.95), 1px 1px 0 rgba(0,0,0,0.95), 0 1px 3px rgba(0,0,0,0.9);'
                    : 'color: #0f172a; text-shadow: -1px -1px 0 rgba(255,255,255,0.92), 1px -1px 0 rgba(255,255,255,0.92), -1px 1px 0 rgba(255,255,255,0.92), 1px 1px 0 rgba(255,255,255,0.92);'
                }" class="font-extrabold text-[9.5px] whitespace-nowrap leading-none tracking-tight">
                  ${towerLabel}
                </span>
              </div>
            `;

          // Render on Top & Bottom Maps (wrapped in try/catch so one malformed geometry never aborts the span render)
          let topGeoLayer: L.GeoJSON | null = null;
          let bottomGeoLayer: L.GeoJSON | null = null;
          try {
            topGeoLayer = L.geoJSON(feature, {
              style: () => topStyle,
              pointToLayer: (feat, latlng) => {
                if (isFeatureTower) {
                  const icon = L.divIcon({
                    className: 'custom-tower-marker-top',
                    html: buildTowerMarkerHtml(false),
                    iconSize: [48, 16],
                    iconAnchor: [24, 8]
                  });
                  return L.marker(latlng, { icon });
                }
                return L.circleMarker(latlng, { radius: 3, color: '#2563eb' });
              },
              onEachFeature: (feat, l) => {
                if (isLineTapakTower || isJalurLayer || isBatasDesa) {
                  // No redundant label on corridor/tapak line segments
                } else if (isFeatureTower) {
                  if (feat.geometry?.type !== 'Point' && feat.geometry?.type !== 'LineString' && feat.geometry?.type !== 'MultiLineString') {
                    const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap; color: #0f172a; text-shadow: -1px -1px 0 rgba(255,255,255,0.92), 1px -1px 0 rgba(255,255,255,0.92), -1px 1px 0 rgba(255,255,255,0.92), 1px 1px 0 rgba(255,255,255,0.92);" class="font-extrabold text-[9.5px] leading-none tracking-tight pointer-events-none">${towerLabel}</div>`;
                    l.bindTooltip(labelHtml, { permanent: true, direction: 'center', className: 'map-tower-tooltip' });
                  }
                } else if (displayLabel && !isBuilding1 && !isBuilding2) {
                  const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap;">${displayLabel}</div>`;
                  l.bindTooltip(labelHtml, { permanent: true, direction: 'center', className: 'map-nobid-tooltip-top' });
                }

                // Interactive click selection to inspect and navigate to Google Maps
                l.on('click', (e: any) => {
                  if (e.originalEvent) {
                    e.originalEvent.stopPropagation();
                  }
                  let coords: { lat: number; lng: number } | null = null;
                  if (e.latlng) {
                    coords = { lat: e.latlng.lat, lng: e.latlng.lng };
                  } else if ((l as any).getLatLng) {
                    const ll = (l as any).getLatLng();
                    coords = { lat: ll.lat, lng: ll.lng };
                  } else if ((l as any).getBounds) {
                    const b = (l as any).getBounds();
                    if (b && b.isValid()) {
                      const c = b.getCenter();
                      coords = { lat: c.lat, lng: c.lng };
                    }
                  }

                  let matchedRecord: LandRecord | null = null;
                  if (featNobid) {
                    matchedRecord = records.find(r =>
                      (normalizeClean(r.NOBID) === normalizeClean(featNobid) || r.NOBID === featNobid) &&
                      (!selectedDesa || normalizeClean(r.DESA) === normalizeClean(selectedDesa))
                    ) || records.find(r => normalizeClean(r.NOBID) === normalizeClean(featNobid)) || null;
                  }

                  setSelectedFeature({
                    props: feat.properties || {},
                    coordinates: coords,
                    record: matchedRecord,
                    displayLabel,
                    towerLabel,
                    isTower: isFeatureTower
                  });
                });
              }
            }).addTo(topLayerGroup);

            // Render on Bottom Map
            bottomGeoLayer = L.geoJSON(feature, {
              style: () => bottomStyle,
              pointToLayer: (feat, latlng) => {
                if (isFeatureTower) {
                  const icon = L.divIcon({
                    className: 'custom-tower-marker-bottom',
                    html: buildTowerMarkerHtml(true),
                    iconSize: [48, 16],
                    iconAnchor: [24, 8]
                  });
                  return L.marker(latlng, { icon });
                }
                return L.circleMarker(latlng, { radius: 3, color: '#38bdf8' });
              },
              onEachFeature: (feat, l) => {
                if (isLineTapakTower || isJalurLayer || isBatasDesa) {
                  // Label comes cleanly from the Point As Tower layer
                } else if (isFeatureTower) {
                  if (feat.geometry?.type !== 'Point' && feat.geometry?.type !== 'LineString' && feat.geometry?.type !== 'MultiLineString') {
                    const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap; color: #ffffff; text-shadow: -1px -1px 0 rgba(0,0,0,0.95), 1px -1px 0 rgba(0,0,0,0.95), -1px 1px 0 rgba(0,0,0,0.95), 1px 1px 0 rgba(0,0,0,0.95), 0 1px 3px rgba(0,0,0,0.9);" class="font-extrabold text-[9.5px] leading-none tracking-tight pointer-events-none">${towerLabel}</div>`;
                    l.bindTooltip(labelHtml, { permanent: true, direction: 'center', className: 'map-tower-tooltip' });
                  }
                } else if (displayLabel && !isBuilding1 && !isBuilding2) {
                  const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap;">${displayLabel}</div>`;
                  l.bindTooltip(labelHtml, { permanent: true, direction: 'center', className: 'map-nobid-tooltip-bottom' });
                }

                // Interactive click selection to inspect and navigate to Google Maps
                l.on('click', (e: any) => {
                  if (e.originalEvent) {
                    e.originalEvent.stopPropagation();
                  }
                  let coords: { lat: number; lng: number } | null = null;
                  if (e.latlng) {
                    coords = { lat: e.latlng.lat, lng: e.latlng.lng };
                  } else if ((l as any).getLatLng) {
                    const ll = (l as any).getLatLng();
                    coords = { lat: ll.lat, lng: ll.lng };
                  } else if ((l as any).getBounds) {
                    const b = (l as any).getBounds();
                    if (b && b.isValid()) {
                      const c = b.getCenter();
                      coords = { lat: c.lat, lng: c.lng };
                    }
                  }

                  let matchedRecord: LandRecord | null = null;
                  if (featNobid) {
                    matchedRecord = records.find(r =>
                      (normalizeClean(r.NOBID) === normalizeClean(featNobid) || r.NOBID === featNobid) &&
                      (!selectedDesa || normalizeClean(r.DESA) === normalizeClean(selectedDesa))
                    ) || records.find(r => normalizeClean(r.NOBID) === normalizeClean(featNobid)) || null;
                  }

                  setSelectedFeature({
                    props: feat.properties || {},
                    coordinates: coords,
                    record: matchedRecord,
                    displayLabel,
                    towerLabel,
                    isTower: isFeatureTower
                  });
                });
              }
            }).addTo(bottomLayerGroup);
          } catch (featErr) {
            console.warn('Melewati fitur GeoJSON bermasalah di Peta Bidang Tanah:', featErr);
          }

          if (isJalurLayer || isLineTapakTower || isBatasDesa) {
            if (topGeoLayer) foregroundStrokeLayers.push(topGeoLayer);
            if (bottomGeoLayer) foregroundStrokeLayers.push(bottomGeoLayer);
          }

          // Collect actual vertices (instead of unrotated bbox corners) & bounds for tight rotated span fitting
          const featBounds = topGeoLayer ? topGeoLayer.getBounds() : null;
          if (featBounds && featBounds.isValid()) {
            if (isSameDesa && !isJalurLayer && !isFeatureTower) {
              matchedDesaCount++;
              if (desaVertices.length < 1500) {
                desaVertices.push(...extractSampleVertices(feature.geometry, 24));
              }
            }
            if (isSameSpan) {
              matchedSpanCount++;
              const verts = extractSampleVertices(feature.geometry, 60);
              if (layer.type === 'bidang') {
                spanBidangBounds.push(featBounds);
                spanBidangVertices.push(...verts);
              } else {
                spanOtherBounds.push(featBounds);
                spanOtherVertices.push(...verts);
              }
            }
          }
        }
      });
    });

    // Render empty Koridor ROW outer lines for neighboring (non-active) villages that exist in GeoJSON
    // (Leaves space null/blank when neighboring village has no geometry or null DESA)
    if (otherDesaBidangRings.length > 0) {
      let refMinLng = Infinity, refMaxLng = -Infinity, refMinLat = Infinity, refMaxLat = -Infinity;
      const expandRef = (lat: number, lng: number) => {
        if (lng < refMinLng) refMinLng = lng;
        if (lng > refMaxLng) refMaxLng = lng;
        if (lat < refMinLat) refMinLat = lat;
        if (lat > refMaxLat) refMaxLat = lat;
      };
      (spanBidangBounds.length > 0 ? spanBidangBounds : spanOtherBounds).forEach(b => {
        if (b.isValid()) {
          expandRef(b.getSouth(), b.getWest());
          expandRef(b.getNorth(), b.getEast());
        }
      });
      towerPoints.forEach(tw => {
        if (Number.isFinite(tw.lat) && Number.isFinite(tw.lng)) {
          expandRef(tw.lat, tw.lng);
        }
      });

      const hasRefBox = Number.isFinite(refMinLng) && Number.isFinite(refMaxLng);
      const PAD_DEG = 0.04; // ~4.4 km radius around active span
      const ringNearRef = (ring: LngLatRing) => {
        if (!hasRefBox) return true;
        const bb = computeRingBBox(ring);
        return !(
          bb.maxX < refMinLng - PAD_DEG ||
          bb.minX > refMaxLng + PAD_DEG ||
          bb.maxY < refMinLat - PAD_DEG ||
          bb.minY > refMaxLat + PAD_DEG
        );
      };

      const nearbyOtherRings = otherDesaBidangRings.filter(ringNearRef);
      const nearbyActiveRings = activeBidangRings.filter(ringNearRef);

      try {
        const corridorLines =
          nearbyOtherRings.length > 0 && nearbyOtherRings.length <= 140
            ? buildDissolvedCorridorLines(nearbyOtherRings, nearbyActiveRings)
            : nearbyOtherRings.map(ring => (ring.length > 2 ? [...ring, ring[0]] : ring));

        if (corridorLines.length > 0) {
          const corridorGeoJson: any = {
            type: 'Feature',
            properties: { kind: 'koridor_row_other_desa' },
            geometry: {
              type: 'MultiLineString',
              coordinates: corridorLines
            }
          };

          const topCorridorLayer = L.geoJSON(corridorGeoJson, {
            interactive: false,
            style: () => ({
              color: '#111827',
              weight: 1.1,
              opacity: 0.95
            })
          }).addTo(topLayerGroup);
          if (typeof (topCorridorLayer as any).bringToBack === 'function') {
            (topCorridorLayer as any).bringToBack();
          }

          const bottomCorridorLayer = L.geoJSON(corridorGeoJson, {
            interactive: false,
            style: () => ({
              color: '#e2e8f0',
              weight: 1.25,
              opacity: 0.9
            })
          }).addTo(bottomLayerGroup);
          if (typeof (bottomCorridorLayer as any).bringToBack === 'function') {
            (bottomCorridorLayer as any).bringToBack();
          }
        }

        // Render subtle upright village name labels inside inactive-village ROW corridor segments
        // Anchored tightly to the active span's midpoint so labels never drift outside the zoomed map viewport
        const nearbyCorridorEntries = otherDesaCorridorEntries.filter(e => ringNearRef(e.ring));
        if (nearbyCorridorEntries.length > 0) {
          const LABEL_PAD_DEG = 0.015;
          const byOtherDesa = new Map<string, { label: string; ringCentroids: Array<{ lat: number; lng: number }> }>();
          const spanCenterLat = hasRefBox ? (refMinLat + refMaxLat) / 2 : 0;
          const spanCenterLng = hasRefBox ? (refMinLng + refMaxLng) / 2 : 0;

          nearbyCorridorEntries.forEach(entry => {
            const bb = computeRingBBox(entry.ring);
            if (hasRefBox) {
              const withinLabelView = !(
                bb.maxX < refMinLng - LABEL_PAD_DEG ||
                bb.minX > refMaxLng + LABEL_PAD_DEG ||
                bb.maxY < refMinLat - LABEL_PAD_DEG ||
                bb.minY > refMaxLat + LABEL_PAD_DEG
              );
              if (!withinLabelView) return;
            }
            const c = { lat: (bb.minY + bb.maxY) / 2, lng: (bb.minX + bb.maxX) / 2 };
            const bucket = byOtherDesa.get(entry.desaNorm) || { label: entry.desaLabel, ringCentroids: [] };
            bucket.ringCentroids.push(c);
            byOtherDesa.set(entry.desaNorm, bucket);
          });

          byOtherDesa.forEach(group => {
            if (group.ringCentroids.length === 0) return;

            // Anchor inside the inactive Desa corridor ring closest to the active span midpoint (guarantees visibility inside the frame)
            let anchor = group.ringCentroids[0];
            if (hasRefBox) {
              let bestDist = Infinity;
              for (const pt of group.ringCentroids) {
                const d2 = (pt.lat - spanCenterLat) ** 2 + (pt.lng - spanCenterLng) ** 2;
                if (d2 < bestDist) {
                  bestDist = d2;
                  anchor = pt;
                }
              }
            }

            const buildDesaCorridorLabelHtml = (isBottomMap: boolean) => `
              <div class="relative flex items-center justify-center pointer-events-none" style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;">
                <span style="${
                  isBottomMap
                    ? 'color: #f8fafc; text-shadow: -1px -1px 0 rgba(0,0,0,0.95), 1px -1px 0 rgba(0,0,0,0.95), -1px 1px 0 rgba(0,0,0,0.95), 1px 1px 0 rgba(0,0,0,0.95);'
                    : 'color: #334155; text-shadow: -1px -1px 0 rgba(255,255,255,0.95), 1px -1px 0 rgba(255,255,255,0.95), -1px 1px 0 rgba(255,255,255,0.95), 1px 1px 0 rgba(255,255,255,0.95);'
                }" class="font-bold italic text-[8px] whitespace-nowrap leading-none tracking-wider uppercase opacity-90">
                  DESA ${group.label}
                </span>
              </div>
            `;

            L.marker([anchor.lat, anchor.lng], {
              interactive: false,
              icon: L.divIcon({
                className: 'custom-corridor-desa-label-top',
                html: buildDesaCorridorLabelHtml(false),
                iconSize: [140, 14],
                iconAnchor: [70, 7]
              })
            }).addTo(topLayerGroup);

            L.marker([anchor.lat, anchor.lng], {
              interactive: false,
              icon: L.divIcon({
                className: 'custom-corridor-desa-label-bottom',
                html: buildDesaCorridorLabelHtml(true),
                iconSize: [140, 14],
                iconAnchor: [70, 7]
              })
            }).addTo(bottomLayerGroup);
          });
        }
      } catch (corridorErr) {
        console.warn('Koridor ROW desa sebelah dilewati karena error geometri:', corridorErr);
      }
    }

    // Ensure Koridor ROW, Tapak Tower line geometry, and Batas Desa strokes sit cleanly above parcel fills
    foregroundStrokeLayers.forEach(fgLayer => {
      try {
        if (typeof (fgLayer as any).bringToFront === 'function') {
          (fgLayer as any).bringToFront();
        }
      } catch {}
    });

    // Inject SVG diagonal hatch & wavy water pattern definitions into Top Map's SVG container
    ensureTopMapSvgHatchDefs(topMap);

    // Fit camera view tightly to the rotated span (almost 1 full span per map face, capped at max scale 1:2000)
    // using actual polygon vertices instead of unrotated axis-aligned bounding box corners
    let cameraTier: 'span' | 'desa' | 'any_span' | 'all_geojson' | 'cog' | 'none' = 'none';
    const samplePoints: Array<{ lat: number; lng: number }> = [];

    if (spanBidangVertices.length > 0) {
      samplePoints.push(...spanBidangVertices);
      cameraTier = 'span';
    } else if (spanOtherVertices.length > 0) {
      samplePoints.push(...spanOtherVertices);
      cameraTier = 'span';
    } else if (towerPoints.length > 0) {
      cameraTier = 'span';
    } else if (desaVertices.length > 0) {
      samplePoints.push(...desaVertices);
      cameraTier = 'desa';
    } else if (anySpanVertices.length > 0) {
      samplePoints.push(...anySpanVertices);
      cameraTier = 'any_span';
    } else if (allLoadedVertices.length > 0) {
      samplePoints.push(...allLoadedVertices);
      cameraTier = 'all_geojson';
    } else if (cogMeta?.boundsLatLng?.isValid()) {
      const b = cogMeta.boundsLatLng;
      const sw = b.getSouthWest();
      const ne = b.getNorthEast();
      samplePoints.push({ lat: sw.lat, lng: sw.lng }, { lat: ne.lat, lng: ne.lng });
      cameraTier = 'cog';
    }

    // Include active span endpoint towers ONLY if within 2.5 km of parcel cluster (prevents stray outliers from zooming out)
    const parcelRefLat = samplePoints.length > 0 ? samplePoints.reduce((s, p) => s + p.lat, 0) / samplePoints.length : null;
    const parcelRefLng = samplePoints.length > 0 ? samplePoints.reduce((s, p) => s + p.lng, 0) / samplePoints.length : null;
    const parcelCosLat = parcelRefLat !== null ? Math.cos((parcelRefLat * Math.PI) / 180) : 1;

    towerPoints.forEach(tw => {
      if (!Number.isFinite(tw.lat) || !Number.isFinite(tw.lng)) return;
      if (parcelRefLat !== null && parcelRefLng !== null && (spanBidangVertices.length > 0 || spanOtherVertices.length > 0)) {
        const distM = Math.hypot((tw.lng - parcelRefLng) * 111412.84 * parcelCosLat, (tw.lat - parcelRefLat) * 111132.92);
        if (distM > 2500) return;
      }
      samplePoints.push({ lat: tw.lat, lng: tw.lng });
    });

    setRenderMatchStats({
      matchedSpanCount,
      matchedDesaCount,
      totalFeatures: totalFeaturesCount,
      cameraTier
    });

    let rafId = 0;
    if (samplePoints.length > 0) {
      const refLat = samplePoints.reduce((acc, p) => acc + p.lat, 0) / samplePoints.length;
      const refLng = samplePoints.reduce((acc, p) => acc + p.lng, 0) / samplePoints.length;
      const cosLat = Math.cos((refLat * Math.PI) / 180);
      const metersPerDegLat = 111132.92;
      const metersPerDegLng = 111412.84 * cosLat;
      const rad = (effectiveRotationAngle * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);

      let minScreenX = Infinity;
      let maxScreenX = -Infinity;
      let minScreenY = Infinity;
      let maxScreenY = -Infinity;

      samplePoints.forEach(p => {
        const dE = (p.lng - refLng) * metersPerDegLng;
        const dN = (p.lat - refLat) * metersPerDegLat;
        // Rotated screen coordinates in meters (+X right, +Y down)
        const sx = dE * cosA + dN * sinA;
        const sy = dE * sinA - dN * cosA;
        if (sx < minScreenX) minScreenX = sx;
        if (sx > maxScreenX) maxScreenX = sx;
        if (sy < minScreenY) minScreenY = sy;
        if (sy > maxScreenY) maxScreenY = sy;
      });

      const midScreenX = (minScreenX + maxScreenX) / 2;
      const midScreenY = (minScreenY + maxScreenY) / 2;
      const midDE = midScreenX * cosA + midScreenY * sinA;
      const midDN = midScreenX * sinA - midScreenY * cosA;
      const centerLat = refLat + midDN / metersPerDegLat;
      const centerLng = refLng + midDE / metersPerDegLng;

      const spanWidthMeters = Math.max(maxScreenX - minScreenX, 60);
      const spanHeightMeters = Math.max(maxScreenY - minScreenY, 24);

      const applyView = () => {
        const visibleViewport = topMapContainerRef.current?.parentElement?.parentElement;
        const visibleWidthPx = Math.max(visibleViewport?.clientWidth || 1180, 600);
        const visibleHeightPx = Math.max(visibleViewport?.clientHeight || 115, 70);

        const reqMetersPerPx = Math.max(
          spanWidthMeters / (visibleWidthPx * 0.90),
          spanHeightMeters / (visibleHeightPx * 0.82)
        );
        const rawZoom = Math.log2((156543.03392 * cosLat) / reqMetersPerPx);

        // Enforce maximum scale rule <= 1:2000 on span sheets (never zoomed out to 1:2300 / 1:4400)
        const maxMetersPerPxFor2000 = (1950 * 0.526) / visibleWidthPx;
        const minZoomForScale2000 = Math.log2((156543.03392 * cosLat) / maxMetersPerPxFor2000);
        const minAllowedZoom =
          cameraTier === 'span'
            ? Math.max(14.5, Math.ceil(minZoomForScale2000 * 10) / 10)
            : 11;
        const idealZoom = Math.max(minAllowedZoom, Math.min(19.5, Math.floor(rawZoom * 10) / 10));

        if ((topMap as any)._mapPane) {
          topMap.invalidateSize();
          topMap.setView([centerLat, centerLng], idealZoom, { animate: false });
          ensureTopMapSvgHatchDefs(topMap);
        }
        if ((bottomMap as any)._mapPane) {
          bottomMap.invalidateSize();
          bottomMap.setView([centerLat, centerLng], idealZoom, { animate: false });
        }
      };
      applyView();
      rafId = requestAnimationFrame(applyView);
    } else {
      if ((topMap as any)._mapPane) topMap.invalidateSize();
      if ((bottomMap as any)._mapPane) bottomMap.invalidateSize();
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      topLayerGroup.clearLayers();
      bottomLayerGroup.clearLayers();
      try {
        if ((topMap as any)._mapPane && topMap.hasLayer(topLayerGroup)) topMap.removeLayer(topLayerGroup);
      } catch {}
      try {
        if ((bottomMap as any)._mapPane && bottomMap.hasLayer(bottomLayerGroup)) bottomMap.removeLayer(bottomLayerGroup);
      } catch {}
    };
  }, [loadedGeoJSONs, selectedDesa, selectedSpan, effectiveRotationAngle, towerPoints, orderedTowerSegments, filteredRecordCodeSet, cogMeta?.boundsLatLng, fitSpanTrigger]);

  // Invalidate map size when rotation changes to ensure tiles fill oversized canvas
  useEffect(() => {
    if (topMapRef.current && (topMapRef.current as any)._mapPane) topMapRef.current.invalidateSize();
    if (bottomMapRef.current && (bottomMapRef.current as any)._mapPane) bottomMapRef.current.invalidateSize();
  }, [effectiveRotationAngle]);

  // Scale bar specification mathematically calibrated to 550mm x 234mm sheet (middle box ~163mm wide)
  const scaleBarSpec = useMemo(() => {
    const denom = Math.max(100, scaleDenominator || 700);
    // At 1:700, 104m on paper = 104 / 700 * 1000 = 148.57mm (~91% of 163mm middle box), matching PDF ticks: 0, 13, 26, 52, 78, 104
    const targetMeters = 0.1486 * denom;
    const step8 = Math.max(1, Math.round(targetMeters / 8));
    const maxMeters = step8 * 8;
    const barMmOnPaper = (maxMeters / denom) * 1000;
    // Middle box width on 526mm inner frame is ~31% = 163mm; clamp neatly inside 72%..92% of box width
    const widthPct = Math.max(68, Math.min(92, (barMmOnPaper / 163) * 100));
    return {
      t0: 0,
      t1: step8,
      t2: step8 * 2,
      t3: step8 * 4,
      t4: step8 * 6,
      t5: maxMeters,
      widthPct
    };
  }, [scaleDenominator]);

  // Flatten parcel + building rows for the bottom-left compact table (auto-flows into multiple columns if > 11 rows)
  const isBangkinang = isBangkinangProjectName(activeProjectName);
  const parcelTableBlocks = useMemo(() => {
    const allRows: {
      key: string;
      noBidang: string;
      pihak: string;
      obyek: string;
      luasInt: string;
      record: LandRecord;
      isBuilding: boolean;
    }[] = [];

    filteredRecords.forEach((r, i) => {
      const parentNoBid = r.NOBID || String(i + 1);
      const rawLuas = parseFloat(String(r.LUAS || '0').replace(',', '.'));
      const luasFormatted = Number.isFinite(rawLuas) && rawLuas > 0
        ? (isBangkinang ? rawLuas.toFixed(2) : String(Math.round(rawLuas)))
        : '';
      const rawPenutup = (r.PENUTUP_LAHAN || '').trim();
      const penutupDisplay = rawPenutup && rawPenutup !== '-' ? rawPenutup.toUpperCase() : '';
      allRows.push({
        key: r.ID_UNIK || `parent-${i}`,
        noBidang: parentNoBid,
        pihak: (r.NAMA || '').trim().toUpperCase(),
        obyek: penutupDisplay,
        luasInt: luasFormatted,
        record: r,
        isBuilding: false
      });

      const buildings = getRecordBuildings(r);
      buildings.forEach((b, bIdx) => {
        const letter = String.fromCharCode(97 + bIdx);
        const rawBLuasStr = String(b.luas || '').trim();
        const isPureNum = /^-?\d+(?:[.,]\d+)?$/.test(rawBLuasStr);
        const rawBLuas = isPureNum ? parseFloat(rawBLuasStr.replace(',', '.')) : NaN;
        const bLuasFormatted = Number.isFinite(rawBLuas) && rawBLuas > 0
          ? (isBangkinang ? rawBLuas.toFixed(2) : String(Math.round(rawBLuas)))
          : rawBLuasStr;
        allRows.push({
          key: `${r.ID_UNIK || i}-bld-${bIdx}`,
          noBidang: `${parentNoBid}${letter}`,
          pihak: '',
          obyek: b.bentuk,
          luasInt: bLuasFormatted,
          record: r,
          isBuilding: true
        });
      });
    });

    if (allRows.length === 0) return [allRows];
    // Pack into balanced columns based on estimated wrapped line count so multi-line rows never overflow Band 4 height
    const MAX_VISUAL_LINES_PER_COL = 12;
    const blocks: typeof allRows[] = [];
    let currentCol: typeof allRows = [];
    let currentLineLoad = 0;

    for (const row of allRows) {
      const pihakLines = Math.max(1, Math.ceil((row.pihak.length || 1) / 17));
      const obyekLines = Math.max(1, Math.ceil((row.obyek.length || 1) / 12));
      const estLines = Math.max(pihakLines, obyekLines);

      if (currentCol.length > 0 && currentLineLoad + estLines > MAX_VISUAL_LINES_PER_COL) {
        blocks.push(currentCol);
        currentCol = [];
        currentLineLoad = 0;
      }
      currentCol.push(row);
      currentLineLoad += estLines;
    }
    if (currentCol.length > 0) {
      blocks.push(currentCol);
    }
    return blocks;
  }, [filteredRecords, isBangkinang]);

  // All available (Desa, Span) combinations across project for Batch Export
  const allBatchSpanPairs = useMemo(() => {
    const map = new Map<string, { key: string; desa: string; span: string; parcelCount: number }>();
    records.forEach(r => {
      if (!r.DESA || !r.DESA.trim() || !isValidDesaName(r.DESA)) return;
      if (!r.SPAN || !r.SPAN.trim()) return;
      const desa = r.DESA.trim().toUpperCase();
      const span = r.SPAN.trim().toUpperCase();
      const normKey = `${normalizeDesa(desa)}|||${normalizeSpan(span) || span}`;
      const existing = map.get(normKey);
      if (existing) {
        existing.parcelCount += 1;
      } else {
        map.set(normKey, { key: `${desa}|||${span}`, desa, span, parcelCount: 1 });
      }
    });

    if (map.size === 0) {
      loadedGeoJSONs.forEach(layer => {
        if (!layer.data?.features || layer.type !== 'bidang') return;
        layer.data.features.forEach((f: any) => {
          const props = f.properties || {};
          const d = extractDesaFromProps(props, layer);
          const s = extractSpanFromProps(props, layer);
          if (d && s && isValidDesaName(d)) {
            const desa = d.trim().toUpperCase();
            const span = s.trim().toUpperCase();
            const normKey = `${normalizeDesa(desa)}|||${normalizeSpan(span) || span}`;
            const existing = map.get(normKey);
            if (existing) {
              existing.parcelCount += 1;
            } else {
              map.set(normKey, { key: `${desa}|||${span}`, desa, span, parcelCount: 1 });
            }
          }
        });
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      const dc = a.desa.localeCompare(b.desa, 'id-ID');
      if (dc !== 0) return dc;
      return a.span.localeCompare(b.span, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [records, loadedGeoJSONs]);

  const openBatchExportModal = () => {
    setBatchStatusMsg(null);
    if (selectedDesa) {
      setBatchSelectedDesas(new Set([selectedDesa]));
      const activeDesaPairs = allBatchSpanPairs
        .filter(p => isSameDesaName(p.desa, selectedDesa))
        .map(p => p.key);
      setBatchSelectedSpanKeys(new Set(activeDesaPairs));
      setBatchDesaFilter(selectedDesa);
    } else if (desaOptions.length > 0) {
      setBatchSelectedDesas(new Set([desaOptions[0]]));
      setBatchSelectedSpanKeys(new Set());
      setBatchDesaFilter('ALL');
    }
    setIsBatchModalOpen(true);
  };

  const batchTargetsToExport = useMemo(() => {
    if (batchScopeMode === 'PER_DESA') {
      return allBatchSpanPairs.filter(p => batchSelectedDesas.has(p.desa));
    }
    return allBatchSpanPairs.filter(p => batchSelectedSpanKeys.has(p.key));
  }, [allBatchSpanPairs, batchScopeMode, batchSelectedDesas, batchSelectedSpanKeys]);

  const filteredBatchSpanOptions = useMemo(() => {
    const q = batchSearchQuery.trim().toLowerCase();
    return allBatchSpanPairs.filter(p => {
      if (batchDesaFilter !== 'ALL' && p.desa !== batchDesaFilter) return false;
      if (q && !p.desa.toLowerCase().includes(q) && !p.span.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allBatchSpanPairs, batchDesaFilter, batchSearchQuery]);

  // Quick rotation offset controls
  const handleQuickRotate = (delta: number) => {
    setRotasiOffset(prev => (prev + delta + 360) % 360);
  };

  const handlePrint = () => {
    window.print();
  };

  // Capture #printable-map-span-layout cleanly at exact 550mm x 234mm aspect ratio (hiding Leaflet zoom buttons)
  const captureExactSheetDataUrl = async (targetWidthPx: number): Promise<string> => {
    const elem = document.getElementById('printable-map-span-layout');
    if (!elem) throw new Error('Elemen layout peta tidak ditemukan.');

    // Re-ensure SVG hatch defs & crisp paint before capture
    ensureTopMapSvgHatchDefs(topMapRef.current);
    await new Promise(r => setTimeout(r, 260));

    const rect = elem.getBoundingClientRect();
    const scaleRatio = Math.max(2, targetWidthPx / Math.max(rect.width, 1));

    const rawPng = await toPng(elem, {
      pixelRatio: Math.min(scaleRatio, 3.2),
      backgroundColor: '#ffffff',
      cacheBust: true,
      filter: (node: HTMLElement) => {
        if (!node || !node.classList) return true;
        if (node.classList.contains('leaflet-control-container')) return false;
        if (node.classList.contains('no-export')) return false;
        return true;
      }
    });

    // Normalize output canvas to exact 550 : 234 aspect ratio (e.g. 3248 x 1382 px @ 150 DPI)
    const exactW = targetWidthPx;
    const exactH = Math.round((targetWidthPx * 234) / 550);
    return await new Promise<string>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = exactW;
        canvas.height = exactH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawPng);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, exactW, exactH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, exactW, exactH);
        resolve(canvas.toDataURL('image/png', 1.0));
      };
      img.onerror = () => reject(new Error('Gagal memproses gambar hasil tangkapan peta.'));
      img.src = rawPng;
    });
  };

  // Export exact 550 mm x 234 mm PDF (MediaBox 1559.06 x 663.31 pt — identical to reference ArcGIS PDF!)
  const handleExportPDF = async () => {
    setIsExportingPDF(true);
    try {
      const sheetPng = await captureExactSheetDataUrl(3248);
      const pdf = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: [550, 234],
        compress: true
      });
      pdf.addImage(sheetPng, 'PNG', 0, 0, 550, 234, undefined, 'FAST');
      const fileName = `PETA_BIDANG_${selectedDesa || 'DESA'}_${selectedSpan || 'SPAN'}_550x234mm.pdf`.replace(/\s+/g, '_');
      pdf.save(fileName);
    } catch (error) {
      console.error('Failed to export 550x234mm PDF layout:', error);
      alert('Gagal mengunduh PDF 550×234 mm. Silakan coba lagi.');
    } finally {
      setIsExportingPDF(false);
    }
  };

  // Batch Export Peta Bidang (Per Desa or Selected Spans -> ZIP of PDF/PNG or Single Combined Multi-Page PDF)
  const handleRunBatchExport = async () => {
    if (batchTargetsToExport.length === 0) {
      setBatchStatusMsg({
        type: 'warning',
        text: 'Pilih minimal 1 Desa atau 1 Span untuk diekspor.'
      });
      return;
    }

    const origDesa = selectedDesa;
    const origSpan = selectedSpan;
    batchCancelRef.current = false;
    setIsBatchRunning(true);
    setBatchStatusMsg(null);

    const waitMs = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const waitForSettledSpanCapture = async () => {
      // Allow React state -> Leaflet layer effect -> RAF camera fit -> tile paint to run cleanly
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await waitMs(480);

      // Wait briefly if COG / Satellite tiles are actively loading (capped safely so batch never hangs)
      const deadline = Date.now() + 3600;
      while (cogActiveTilesRef.current > 0 && Date.now() < deadline && !batchCancelRef.current) {
        await waitMs(160);
      }
      await waitMs(280);
    };

    try {
      const zip = batchFormat !== 'COMBINED_PDF' ? new JSZip() : null;
      const combinedPdf =
        batchFormat === 'COMBINED_PDF'
          ? new jsPDF({ orientation: 'landscape', unit: 'mm', format: [550, 234], compress: true })
          : null;

      let exportedCount = 0;

      for (let i = 0; i < batchTargetsToExport.length; i++) {
        if (batchCancelRef.current) break;
        const target = batchTargetsToExport[i];
        setBatchProgress({
          current: i + 1,
          total: batchTargetsToExport.length,
          label: `Merender Desa ${target.desa} · Span ${target.span} (${i + 1}/${batchTargetsToExport.length})...`
        });

        setSelectedDesa(target.desa);
        setSelectedSpan(target.span);
        await waitForSettledSpanCapture();
        if (batchCancelRef.current) break;

        const sheetPng = await captureExactSheetDataUrl(3248);
        const safeDesa = target.desa.replace(/[^A-Za-z0-9_-]+/g, '_');
        const safeSpan = target.span.replace(/[^A-Za-z0-9_-]+/g, '_');
        const baseName = `PETA_BIDANG_${safeDesa}_${safeSpan}_550x234mm`;

        if (combinedPdf) {
          if (exportedCount > 0) {
            combinedPdf.addPage([550, 234], 'landscape');
          }
          combinedPdf.addImage(sheetPng, 'PNG', 0, 0, 550, 234, undefined, 'FAST');
        }

        if (zip) {
          const folderRef = zip.folder(safeDesa) || zip;
          if (batchFormat === 'PDF_ZIP' || batchFormat === 'BOTH_ZIP') {
            const singlePdf = new jsPDF({
              orientation: 'landscape',
              unit: 'mm',
              format: [550, 234],
              compress: true
            });
            singlePdf.addImage(sheetPng, 'PNG', 0, 0, 550, 234, undefined, 'FAST');
            const pdfBlob = singlePdf.output('blob');
            folderRef.file(`${baseName}.pdf`, pdfBlob);
          }
          if (batchFormat === 'PNG_ZIP' || batchFormat === 'BOTH_ZIP') {
            const base64Data = sheetPng.split(',')[1] || '';
            folderRef.file(`${baseName}.png`, base64Data, { base64: true });
          }
        }

        exportedCount++;
      }

      if (batchCancelRef.current) {
        setBatchStatusMsg({
          type: 'warning',
          text: `Ekspor batch dibatalkan setelah memproses ${exportedCount} dari ${batchTargetsToExport.length} span.`
        });
        return;
      }

      const scopeTag =
        batchScopeMode === 'PER_DESA' && batchSelectedDesas.size === 1
          ? String(Array.from(batchSelectedDesas)[0] || 'DESA').replace(/[^A-Za-z0-9_-]+/g, '_')
          : `${exportedCount}_SPAN`;

      if (combinedPdf) {
        setBatchProgress({
          current: exportedCount,
          total: exportedCount,
          label: `Menyusun file PDF gabungan (${exportedCount} halaman)...`
        });
        combinedPdf.save(`PETA_BIDANG_BATCH_${scopeTag}_550x234mm.pdf`);
      } else if (zip) {
        setBatchProgress({
          current: exportedCount,
          total: exportedCount,
          label: `Mengemas ${exportedCount} peta ke dalam arsip ZIP...`
        });
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(zipBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `PETA_BIDANG_BATCH_${scopeTag}.zip`;
        a.click();
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch {}
        }, 3000);
      }

      setBatchStatusMsg({
        type: 'success',
        text: `Berhasil mengekspor ${exportedCount} lembar Peta Bidang (550×234 mm)!`
      });
    } catch (err: any) {
      console.error('Batch export Peta Bidang error:', err);
      setBatchStatusMsg({
        type: 'error',
        text: err?.message || 'Gagal menjalankan ekspor batch Peta Bidang.'
      });
    } finally {
      if (origDesa) setSelectedDesa(origDesa);
      if (origSpan) setSelectedSpan(origSpan);
      setIsBatchRunning(false);
      setBatchProgress(null);
      batchCancelRef.current = false;
    }
  };

  // Export exact 550 mm x 234 mm PNG (3248 x 1382 px @ 150 DPI)
  const handleExportPNG = async () => {
    setIsExportingPNG(true);
    try {
      const dataUrl = await captureExactSheetDataUrl(3248);
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `PETA_BIDANG_${selectedDesa || 'DESA'}_${selectedSpan || 'SPAN'}_550x234mm.png`.replace(/\s+/g, '_');
      link.click();
    } catch (error) {
      console.error('Failed to export PNG layout:', error);
      alert('Gagal mengunduh layout PNG. Silakan coba lagi.');
    } finally {
      setIsExportingPNG(false);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn pb-12">
      {/* CSS Styles for Tooltips & Exact 550mm x 234mm Printable Layout */}
      <style>{`
        .map-nobid-tooltip-top,
        .map-nobid-tooltip-bottom {
          background-color: #ffffff !important;
          border: 1px solid #334155 !important;
          color: #0f172a !important;
          font-weight: 700 !important;
          font-size: 8px !important;
          line-height: 1 !important;
          min-width: 15px !important;
          height: 15px !important;
          padding: 0 3px !important;
          border-radius: 9999px !important;
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          box-shadow: 0 0.5px 2px rgba(0,0,0,0.22) !important;
        }
        .map-nobid-tooltip-top::before,
        .map-nobid-tooltip-bottom::before,
        .map-tower-tooltip::before {
          display: none !important;
        }
        .map-tower-tooltip {
          background: transparent !important;
          border: none !important;
          box-shadow: none !important;
          padding: 0 !important;
        }
        .custom-tower-marker-top,
        .custom-tower-marker-bottom,
        .custom-tower-marker,
        .leaflet-div-icon.custom-tower-marker-top,
        .leaflet-div-icon.custom-tower-marker-bottom {
          background: transparent !important;
          border: none !important;
          box-shadow: none !important;
        }
        #pbt-top-map-root .leaflet-container,
        #pbt-top-map-root {
          background: #ffffff !important;
        }
        @page {
          size: 550mm 234mm;
          margin: 0;
        }
        @media print {
          body * {
            visibility: hidden;
          }
          #printable-map-span-layout, #printable-map-span-layout * {
            visibility: visible;
          }
          #printable-map-span-layout {
            position: fixed !important;
            left: 0 !important;
            top: 0 !important;
            width: 550mm !important;
            height: 234mm !important;
            min-width: 550mm !important;
            margin: 0 !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #printable-map-span-layout .leaflet-control-container {
            display: none !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Header & Controls Bar */}
      <div className="no-print bg-slate-900/90 backdrop-blur border border-white/10 rounded-2xl p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full text-[11px] font-bold">
                1.3. Peta Bidang Tanah
              </span>
              <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full text-[11px] font-bold">
                2 Muka Peta (Vektor & Citra Satelit)
              </span>
            </div>
            <h1 className="text-xl font-black text-white tracking-tight mt-1 flex items-center gap-2">
              <Layers className="w-5 h-5 text-amber-400" />
              PETA BIDANG TANAH PER SPAN & DESA
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Visualisasi 2 muka peta (Sketsa biasa & Citra Satelit/Drone) berbasis kode kombinasi <span className="font-mono text-amber-300 font-bold">DESA_SPAN</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFitSpanTrigger(prev => prev + 1)}
              className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 text-xs font-bold rounded-xl transition flex items-center gap-1.5 shadow cursor-pointer"
              title="Paskan tampilan & zoom kedua peta tepat ke Span aktif saat ini"
            >
              <Crosshair className="w-4 h-4" />
              <span>Zoom per Span</span>
            </button>
            <button
              onClick={() => setCogPanelOpen(prev => !prev)}
              className={`px-3.5 py-2.5 text-xs font-bold rounded-xl transition flex items-center gap-2 shadow cursor-pointer border ${
                cogConfig?.fileId && cogEnabled
                  ? 'bg-sky-600/90 hover:bg-sky-500 text-white border-sky-400/50'
                  : 'bg-slate-800 hover:bg-slate-700 text-sky-300 border-sky-500/40'
              }`}
              title="Pasang atau atur Foto Udara / Drone (.tif COG) dari Google Drive"
            >
              <ImageIcon className="w-4 h-4" />
              <span>Foto Udara (COG)</span>
              {cogConfig?.fileId && (
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${cogEnabled ? 'bg-emerald-400/20 text-emerald-200' : 'bg-slate-900/60 text-slate-400'}`}>
                  {cogEnabled ? 'ON' : 'OFF'}
                </span>
              )}
              {cogActiveTiles > 0 && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-200" />
              )}
            </button>
            <button
              onClick={handleExportPDF}
              disabled={isExportingPDF || isExportingPNG}
              className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition flex items-center gap-2 shadow-lg cursor-pointer"
              title="Unduh file PDF dengan ukuran presisi 550 mm × 234 mm persis seperti standar layout ArcGIS"
            >
              {isExportingPDF ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Menyusun PDF 550×234mm...
                </>
              ) : (
                <>
                  <FileText className="w-4 h-4" />
                  Unduh PDF (550×234 mm)
                </>
              )}
            </button>
            <button
              onClick={handleExportPNG}
              disabled={isExportingPNG || isExportingPDF || isBatchRunning}
              className="px-3.5 py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition flex items-center gap-2 shadow cursor-pointer"
              title="Unduh gambar PNG beresolusi tinggi dengan rasio presisi 550 mm × 234 mm"
            >
              {isExportingPNG ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Mengunduh PNG...
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  Unduh PNG
                </>
              )}
            </button>
            <button
              type="button"
              onClick={openBatchExportModal}
              disabled={isExportingPDF || isExportingPNG || isBatchRunning || allBatchSpanPairs.length === 0}
              className="px-3.5 py-2.5 bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition flex items-center gap-2 shadow-lg cursor-pointer"
              title="Ekspor banyak Peta Bidang sekaligus per Desa atau Span-Span tertentu (ZIP / PDF Gabungan)"
            >
              <Package className="w-4 h-4" />
              <span>Ekspor Batch</span>
            </button>
            <button
              onClick={handlePrint}
              className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl transition flex items-center gap-2 shadow cursor-pointer border border-slate-700"
              title="Cetak langsung via browser (ukuran halaman 550 mm × 234 mm)"
            >
              <Printer className="w-4 h-4" />
              Cetak
            </button>
          </div>
        </div>

        {/* Filters & Rotation Adjustment Bar */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-white/10">
          {/* Desa Filter */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Pilih Desa / Kelurahan:
            </label>
            <select
              value={selectedDesa}
              onChange={(e) => setSelectedDesa(e.target.value)}
              className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-amber-500"
            >
              {desaOptions.map(d => (
                <option key={d} value={d}>Desa {d}</option>
              ))}
            </select>
          </div>

          {/* Span Filter */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Pilih Span Transmission Line:
            </label>
            <select
              value={selectedSpan}
              onChange={(e) => setSelectedSpan(e.target.value)}
              className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-amber-500"
            >
              {spanOptions.map(s => (
                <option key={s} value={s}>Span {s}</option>
              ))}
            </select>
          </div>

          {/* Identification Code Badge */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Kode Identifikasi Span & Desa:
            </label>
            <div className="w-full bg-amber-950/40 border border-amber-500/30 rounded-xl px-3 py-2 text-xs font-mono font-bold text-amber-300 truncate flex items-center justify-between">
              <span>📍 {desaSpanCode}</span>
              <span className="text-[10px] bg-amber-500/20 px-1.5 py-0.5 rounded text-amber-200">AUTO</span>
            </div>
          </div>

          {/* Rotation Management / Custom Adjustment */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1 flex items-center justify-between">
              <span>Rotasi Horizontal (Tower Kecil Kiri → Besar Kanan):</span>
              <span className="text-emerald-400 font-mono text-[10px]">
                {effectiveRotationAngle.toFixed(2)}°
              </span>
            </label>
            <div className="flex items-center gap-1 flex-wrap">
              <button
                onClick={() => handleQuickRotate(-90)}
                className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded-lg border border-slate-700"
                title="Putar -90 Derajat"
              >
                -90°
              </button>
              <button
                onClick={() => handleQuickRotate(-15)}
                className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded-lg border border-slate-700"
                title="Putar -15 Derajat"
              >
                -15°
              </button>
              <div className="flex items-center gap-1">
                <span className="text-[9px] text-slate-400 font-medium">Offset:</span>
                <input
                  type="number"
                  value={rotasiOffset}
                  onChange={(e) => setRotasiOffset(Number(e.target.value) || 0)}
                  className="w-14 bg-slate-800 border border-slate-700 rounded-lg px-1.5 py-1 text-xs text-center font-bold text-white focus:outline-none focus:border-amber-500"
                  placeholder="Offset"
                />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[9px] text-slate-400 font-medium" title="Koreksi Proyeksi UTM/WGS84">Koreksi:</span>
                <input
                  type="number"
                  step="0.1"
                  value={projectionCorrection}
                  onChange={(e) => setProjectionCorrection(Number(e.target.value) || 0)}
                  className="w-14 bg-slate-800 border border-slate-700 rounded-lg px-1.5 py-1 text-xs text-center font-bold text-amber-300 focus:outline-none focus:border-amber-500"
                  placeholder="Koreksi"
                />
              </div>
              <button
                onClick={() => handleQuickRotate(15)}
                className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded-lg border border-slate-700"
                title="Putar +15 Derajat"
              >
                +15°
              </button>
              <button
                onClick={() => handleQuickRotate(90)}
                className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded-lg border border-slate-700"
                title="Putar +90 Derajat"
              >
                +90°
              </button>
            </div>
          </div>
        </div>

        {/* Diagnostic Banner when GeoJSON layers are still loading or missing for this project */}
        {(isSyncingGeoJSON || loadedGeoJSONs.length === 0) && (
          <div className="pt-2 border-t border-white/10">
            <div
              className={`rounded-xl px-4 py-3 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                isSyncingGeoJSON
                  ? 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {isSyncingGeoJSON ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5 text-sky-300" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                )}
                <div>
                  <p className="font-extrabold">
                    {isSyncingGeoJSON
                      ? 'Sedang memuat & menyinkronkan layer GeoJSON dari Google Drive...'
                      : 'Layer Peta GeoJSON untuk jalur ini belum termuat (0 layer aktif).'}
                  </p>
                  <p className="text-[11px] opacity-85 mt-0.5">
                    {isSyncingGeoJSON
                      ? 'Mohon tunggu sebentar, peta bidang & koordinat tower akan otomatis tampil begitu sinkronisasi selesai.'
                      : 'Poligon bidang & titik tower diambil dari GeoJSON jalur ini. Klik tombol di kanan untuk menarik ulang dari folder GeoJSON Google Drive (atau pastikan Folder GeoJSON sudah diatur di Pengaturan Proyek).'}
                  </p>
                </div>
              </div>
              {onSyncGeoJSON && !isSyncingGeoJSON && (
                <button
                  type="button"
                  onClick={() => void onSyncGeoJSON()}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer shadow-sm"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Muat / Sync GeoJSON dari Drive</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Diagnostic Banner when GeoJSON layers are loaded, yet 0 features/towers matched the active Desa & Span */}
        {!isSyncingGeoJSON && loadedGeoJSONs.length > 0 && selectedDesa && selectedSpan && renderMatchStats.matchedSpanCount === 0 && towerPoints.length === 0 && (
          <div className="pt-2 border-t border-white/10">
            <div className="rounded-xl px-4 py-3 border bg-amber-500/15 border-amber-500/40 text-amber-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                <div className="min-w-0">
                  <p className="font-extrabold">
                    GeoJSON termuat ({loadedGeoJSONs.length} layer, {renderMatchStats.totalFeatures} fitur), namun belum ada poligon/tower yang cocok dengan <span className="font-mono text-amber-300">{selectedDesa} / {selectedSpan}</span>.
                  </p>
                  <p className="text-[11px] opacity-90 mt-0.5 break-words">
                    Layer aktif:{' '}
                    {loadedGeoJSONs
                      .map((l) => {
                        const cnt = Array.isArray(l.data?.features) ? l.data.features.length : 0;
                        const sampleProps = l.data?.features?.[0]?.properties;
                        const sampleKeys = sampleProps ? Object.keys(sampleProps).slice(0, 6).join(', ') : '-';
                        return `${l.name || l.id} [${l.type}, ${cnt} fitur; kolom: ${sampleKeys}]`;
                      })
                      .join(' · ')}
                  </p>
                </div>
              </div>
              {onSyncGeoJSON && (
                <button
                  type="button"
                  onClick={() => void onSyncGeoJSON()}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer shadow-sm"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Sync Ulang GeoJSON</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Kalkulasi Kemiringan Span Otomatis (Konversi WGS 1984 -> Proyeksi Meter UTM & Web Mercator) */}
        {spanSlopeDetails && (
          <div className="pt-2 border-t border-white/10">
            <div className="bg-slate-950/70 border border-emerald-500/30 rounded-xl px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold text-[10px]">
                  KALKULASI KEMIRINGAN AS TOWER (WGS 1984 → UTM {spanSlopeDetails.utmZoneLabel || '49S'})
                </span>
                <span className="text-slate-300 font-semibold">
                  Kiri (Kecil): <strong className="text-amber-300 font-mono">{spanSlopeDetails.fromName}</strong>
                  {' '}→{' '}
                  Kanan (Besar): <strong className="text-amber-300 font-mono">{spanSlopeDetails.toName}</strong>
                </span>
                <span className="text-slate-400 font-mono text-[10px]">
                  (ΔX = {Number(spanSlopeDetails.dX || 0) >= 0 ? `+${Number(spanSlopeDetails.dX || 0).toFixed(2)}` : Number(spanSlopeDetails.dX || 0).toFixed(2)} m, ΔY = {Number(spanSlopeDetails.dY || 0) >= 0 ? `+${Number(spanSlopeDetails.dY || 0).toFixed(2)}` : Number(spanSlopeDetails.dY || 0).toFixed(2)} m, Jarak = {Number(spanSlopeDetails.distanceMeters || 0).toFixed(2)} m)
                </span>
              </div>
              <div className="flex items-center gap-3 flex-wrap font-mono text-[10px]">
                <span className="bg-slate-900 border border-slate-700 px-2 py-0.5 rounded text-sky-300" title="Sudut rotasi searah jarum jam pada Web Peta agar As Tower lurus horizontal (0°)">
                  Rotasi Web (CW): <strong>{Number(spanSlopeDetails.webClockwiseDeg || 0).toFixed(2)}°</strong>
                </span>
                <span className="bg-slate-900 border border-slate-700 px-2 py-0.5 rounded text-amber-300" title="Sudut ROTATE untuk Data Driven Pages ArcGIS / QGIS (berlawanan jarum jam)">
                  ROTATE GIS/ArcGIS (CCW): <strong>{Number(spanSlopeDetails.arcgisRotateCcwDeg || 0).toFixed(2)}°</strong>
                </span>
                <span className="bg-slate-900 border border-slate-700 px-2 py-0.5 rounded text-emerald-300" title="Azimuth Kompas dari Tower Kecil ke Tower Besar">
                  Azimuth: <strong>{Number(spanSlopeDetails.azimuthDeg || 0).toFixed(2)}°</strong>
                </span>
              </div>
            </div>
          </div>
        )}

        {cogError && !cogPanelOpen && (
          <div className="pt-2 border-t border-white/10">
            <div className="text-[11px] text-rose-200 bg-rose-950/60 border border-rose-500/40 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <span>
                  <b>Foto Udara (COG) tidak termuat:</b> {cogError}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCogPanelOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-[10px] font-bold text-rose-200 shrink-0 cursor-pointer"
              >
                Detail COG
              </button>
            </div>
          </div>
        )}

        {/* Panel Foto Udara / Drone (COG Google Drive Streaming) */}
        {cogPanelOpen && (
          <div className="pt-3 border-t border-white/10 space-y-3">
            <div className="bg-slate-950/80 border border-sky-500/30 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-black text-sky-300 flex items-center gap-2">
                    <Link2 className="w-4 h-4 text-sky-400" />
                    FOTO UDARA / DRONE (COG GOOGLE DRIVE) — KHUSUS JALUR INI
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Tempel link Google Drive file <span className="font-mono text-sky-200">.tif (COG / WebP / UTM)</span>. Streaming langsung via HTTP Range Request (tidak mendownload utuh &amp; <strong className="text-emerald-300">0 MB kuota Firebase</strong>).
                  </p>
                </div>
                <button
                  onClick={() => setCogPanelOpen(false)}
                  className="self-start sm:self-center p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
                  title="Tutup panel"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {!isGuestRole ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-end">
                  <div className="lg:col-span-6">
                    <label className="text-[10px] font-bold text-slate-300 block mb-1">
                      Link Google Drive File COG (.tif) atau File ID:
                    </label>
                    <input
                      type="text"
                      value={cogUrlInput}
                      onChange={(e) => setCogUrlInput(e.target.value)}
                      placeholder="https://drive.google.com/file/d/1AbC.../view?usp=sharing"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-sky-400 font-mono"
                    />
                  </div>

                  <div className="lg:col-span-3">
                    <label className="text-[10px] font-bold text-slate-300 block mb-1">
                      Proyeksi / Zona UTM File COG:
                    </label>
                    <select
                      value={cogEpsgInput}
                      onChange={(e) => setCogEpsgInput(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-sky-400"
                    >
                      {COG_CRS_OVERRIDE_OPTIONS.map((opt) => (
                        <option key={opt.value || 'auto'} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="lg:col-span-3 flex items-center gap-2">
                    <button
                      onClick={handleSaveCogLink}
                      disabled={cogSaving}
                      className="flex-1 px-3.5 py-2 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition flex items-center justify-center gap-1.5 shadow cursor-pointer"
                    >
                      {cogSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>Pasang &amp; Simpan</span>
                    </button>
                    {cogConfig?.fileId && (
                      <button
                        onClick={handleRemoveCogLink}
                        disabled={cogSaving}
                        className="px-2.5 py-2 bg-rose-950/70 hover:bg-rose-900/80 text-rose-300 border border-rose-500/30 text-xs font-bold rounded-xl transition cursor-pointer"
                        title="Hapus link Foto Udara COG jalur ini"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ) : !cogConfig?.fileId ? (
                <div className="text-xs text-slate-400 bg-slate-900/70 border border-white/10 rounded-xl px-3.5 py-2.5">
                  Foto Udara (COG) untuk jalur ini belum dikonfigurasi oleh Admin.
                </div>
              ) : null}

              {/* Active Layer Controls (ON/OFF, Opacity, Zoom, Metadata) */}
              {cogConfig?.fileId && (
                <div className="pt-2.5 border-t border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      onClick={handleToggleCogEnabled}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                        cogEnabled
                          ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-600/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white'
                      }`}
                    >
                      {cogEnabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      <span>{cogEnabled ? 'Layer Foto Udara: AKTIF' : 'Layer Foto Udara: MATI'}</span>
                    </button>

                    <div className="flex items-center gap-2 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1">
                      <span className="text-[10px] font-bold text-slate-400">Opasitas:</span>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        step={5}
                        value={Math.round(cogOpacity * 100)}
                        onChange={(e) => setCogOpacity(Number(e.target.value) / 100)}
                        className="w-24 accent-sky-400 cursor-pointer"
                      />
                      <span className="text-[10px] font-mono font-bold text-sky-300 w-8 text-right">
                        {Math.round(cogOpacity * 100)}%
                      </span>
                    </div>

                    {cogMeta?.boundsLatLng?.isValid() && (
                      <button
                        onClick={handleZoomToCog}
                        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                        <span>Zoom ke Foto Udara</span>
                      </button>
                    )}
                  </div>

                  {/* Live COG Metadata Badge */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    {cogActiveTiles > 0 && (
                      <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Streaming {cogActiveTiles} tile...
                      </span>
                    )}
                    {cogMeta && (
                      <>
                        {cogMeta.fileName && (
                          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700 max-w-[200px] truncate" title={cogMeta.fileName}>
                            {cogMeta.fileName}
                            {cogMeta.fileSizeBytes ? ` (${formatFileSize(cogMeta.fileSizeBytes)})` : ''}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          {cogMeta.crsLabel}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                          {cogMeta.compressionName} · {cogMeta.overviewCount} Overviews
                        </span>
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          {cogMeta.authMode === 'API_KEY' ? 'Mode Tamu · API Key' : 'Google OAuth'}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Status / Error Banner */}
              {cogStatusMsg && !cogError && (
                <div className="text-[11px] text-emerald-300 bg-emerald-950/50 border border-emerald-500/30 rounded-lg px-3 py-2 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{cogStatusMsg}</span>
                </div>
              )}
              {cogError && (
                <div className="text-[11px] text-rose-200 bg-rose-950/60 border border-rose-500/40 rounded-lg px-3 py-2 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{cogError}</span>
                </div>
              )}

              <p className="text-[10px] text-slate-500">
                Tips: Agar <strong>Tamu (tanpa login Google)</strong> ikut melihat foto udara, pastikan file di Google Drive diset <strong className="text-slate-300">Siapa saja yang memiliki link → Pelihat (Viewer)</strong>. Admin juga bisa mengelola &amp; menguji link COG per jalur di menu <strong>5. Manajemen Proyek → Manajemen GeoJSON &amp; Foto Udara (COG)</strong>.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Floating Quick Action Card (Screen-Only, outside the 550mm x 234mm export sheet) */}
      {selectedFeature && (
        <div className="no-print p-3.5 bg-slate-900 text-white rounded-xl border-2 border-emerald-500 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fadeIn">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2 bg-emerald-500/20 text-emerald-400 rounded-lg shrink-0 mt-0.5">
              <MapPin className="w-5 h-5 animate-pulse" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-black text-amber-400 font-mono bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/30">
                  {selectedFeature.isTower ? `Tower ${selectedFeature.towerLabel}` : (selectedFeature.displayLabel ? `Bidang ${selectedFeature.displayLabel}` : (selectedFeature.record?.NOBID ? `Bidang No. ${selectedFeature.record.NOBID}` : 'Bidang Terpilih'))}
                </span>
                <span className="text-xs font-extrabold text-white truncate">
                  {selectedFeature.record?.NAMA || selectedFeature.props?.NAMA || selectedFeature.props?.PEMILIK || 'Informasi Geometri Bidang'}
                </span>
                {selectedFeature.record?.LUAS && (
                  <span className="text-[10px] text-slate-300 bg-slate-800 px-1.5 py-0.5 rounded">
                    Luas: {isBangkinang
                      ? (parseFloat(String(selectedFeature.record.LUAS).replace(',', '.')) || 0).toFixed(2)
                      : Math.round(parseFloat(String(selectedFeature.record.LUAS).replace(',', '.')) || 0)} m²
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-3 flex-wrap">
                <span>Desa {selectedFeature.record?.DESA || selectedDesa || '-'} &bull; Span {selectedFeature.record?.SPAN || selectedSpan || '-'}</span>
                {selectedFeature.coordinates && (
                  <span className="font-mono text-emerald-400 font-semibold">
                    📍 {selectedFeature.coordinates.lat.toFixed(6)}, {selectedFeature.coordinates.lng.toFixed(6)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {googleMapsUrl && (
              <a
                href={googleMapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-2 px-3.5 rounded-xl shadow-md shadow-emerald-600/30 transition-all cursor-pointer active:scale-95 text-center"
                title="Buka titik bidang ini di Google Maps (Buka Tab Baru)"
              >
                <Navigation className="w-3.5 h-3.5 shrink-0" />
                <span>Buka di Google Maps</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-80" />
              </a>
            )}
            {selectedFeature.record && onNavigateToInput && role !== 'GUEST' && (
              <button
                onClick={() => onNavigateToInput(selectedFeature.record!)}
                className="flex items-center gap-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs py-2 px-3 rounded-xl transition-all cursor-pointer"
                title="Edit Data Bidang Ini"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>
            )}
            {selectedFeature.record && role === 'ADMIN' && (
              <button
                type="button"
                onClick={() => setRecordToDelete(selectedFeature.record!)}
                className="flex items-center gap-1 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs py-2 px-3 rounded-xl transition-all cursor-pointer"
                title="Hapus bidang ini (Khusus Admin)"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Hapus</span>
              </button>
            )}
            <button
              onClick={() => setSelectedFeature(null)}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              title="Tutup Info"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* EXACT 550 mm × 234 mm PRINTABLE & EXPORTABLE ARCGIS LAYOUT SHEET */}
      <div className="overflow-x-auto pb-2 scrollbar-thin">
        <div
          id="printable-map-span-layout"
          className="bg-white text-black shadow-2xl mx-auto flex flex-col select-none"
          style={{
            width: '100%',
            minWidth: '1180px',
            aspectRatio: '550 / 234',
            padding: '1.1% 2.18% 0.6% 2.18%',
            fontFamily: 'Arial, Helvetica, sans-serif'
          }}
        >
          {/* INNER NEATLINE OUTER FRAME (526 mm × 219 mm proportional box) */}
          <div className="flex-1 min-h-0 border-[2px] border-black bg-white flex flex-col overflow-hidden">

            {/* BAND 1: MUKA PETA 1 — SKETSA VEKTOR PUTIH (23% height) */}
            <div
              id="pbt-top-map-root"
              className="relative w-full h-[23%] shrink-0 overflow-hidden flex items-center justify-center bg-white border-b border-black"
            >
              <div
                className="w-[155%] h-[1600%] shrink-0 transition-transform duration-300 origin-center flex items-center justify-center bg-white"
                style={{ transform: `rotate(${effectiveRotationAngle}deg)` }}
              >
                <div ref={topMapContainerRef} className="w-full h-full z-0 bg-white" />
              </div>
            </div>

            {/* WHITE GUTTER BETWEEN TOP VECTOR MAP & MIDDLE DRONE/SATELLITE MAP */}
            <div className="h-[2.3%] shrink-0 bg-white" />

            {/* BAND 2: MUKA PETA 2 — FOTO CITRA DRONE / SATELIT (23% height) */}
            <div className="relative w-full h-[23%] shrink-0 overflow-hidden flex items-center justify-center bg-slate-900 border-y border-black">
              <div
                className="w-[155%] h-[1600%] shrink-0 transition-transform duration-300 origin-center flex items-center justify-center"
                style={{ transform: `rotate(${effectiveRotationAngle}deg)` }}
              >
                <div ref={bottomMapContainerRef} className="w-full h-full z-0" />
              </div>
            </div>

            {/* WHITE GUTTER BETWEEN MIDDLE MAP & CARTOGRAPHIC INFO BAR */}
            <div className="h-[1.6%] shrink-0 bg-white" />

            {/* BAND 3: UNIFIED CARTOGRAPHIC INFO BAR (LEGENDA | UTARA & SKALA | KOORDINAT TOWER) */}
            <div className="h-[13.8%] shrink-0 border-y border-black grid grid-cols-[40.5%_30.5%_29%] bg-white text-black">

              {/* COL 1: LEGENDA */}
              <div className="border-r border-black px-2.5 py-1 flex items-center gap-2 overflow-hidden">
                <div className="self-start pt-0.5 text-[9.5px] font-semibold tracking-tight whitespace-nowrap shrink-0">
                  LEGENDA :
                </div>
                <div className="flex-1 grid grid-cols-3 gap-x-2 gap-y-1 text-[8.5px] leading-tight items-center">
                  {/* Row 1 */}
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 18 14" className="w-[18px] h-[14px] shrink-0">
                      <rect x="2.5" y="1" width="13" height="12" fill="#ffffff" stroke="#dc2626" strokeWidth="1" />
                      <line x1="2.5" y1="1" x2="15.5" y2="13" stroke="#dc2626" strokeWidth="0.9" />
                      <line x1="15.5" y1="1" x2="2.5" y2="13" stroke="#dc2626" strokeWidth="0.9" />
                      <rect x="7.5" y="5.5" width="3" height="3" fill="#ffffff" stroke="#dc2626" strokeWidth="0.7" />
                    </svg>
                    <span className="truncate">Tapak Tower</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <defs>
                        <pattern id="leg-bidang" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                          <line x1="0" y1="0" x2="0" y2="4" stroke="#334155" strokeWidth="0.9" />
                        </pattern>
                      </defs>
                      <rect x="0.8" y="0.8" width="22.4" height="10.4" fill="url(#leg-bidang)" stroke="#334155" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Areal Bidang Tanah</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <rect x="0.8" y="0.8" width="22.4" height="10.4" fill="#8f7226" stroke="#5c4814" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Bangunan Lantai 1</span>
                  </div>

                  {/* Row 2 */}
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <rect x="0.8" y="1.5" width="22.4" height="9" fill="#ffffff" stroke="#111827" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Koridor ROW</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <defs>
                        <pattern id="leg-air" width="8" height="4" patternUnits="userSpaceOnUse">
                          <path d="M0 2 Q2 0.5 4 2 T8 2" fill="none" stroke="#38bdf8" strokeWidth="0.8" />
                        </pattern>
                      </defs>
                      <rect x="0.8" y="0.8" width="22.4" height="10.4" fill="url(#leg-air)" stroke="#0284c7" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Areal Badan Air</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <rect x="0.8" y="0.8" width="22.4" height="10.4" fill="#9333ea" stroke="#581c87" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Bangunan Lantai 2</span>
                  </div>

                  {/* Row 3 */}
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <line x1="0" y1="6" x2="24" y2="6" stroke="#111827" strokeWidth="1" strokeDasharray="5,2,1.2,2,1.2,2" />
                    </svg>
                    <span className="truncate">Batas Desa</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <svg viewBox="0 0 24 12" className="w-[22px] h-[11px] shrink-0">
                      <defs>
                        <pattern id="leg-jalan" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                          <line x1="0" y1="0" x2="0" y2="4" stroke="#ef4444" strokeWidth="0.9" />
                        </pattern>
                      </defs>
                      <rect x="0.8" y="0.8" width="22.4" height="10.4" fill="url(#leg-jalan)" stroke="#dc2626" strokeWidth="0.85" />
                    </svg>
                    <span className="truncate">Areal Jalan</span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-[15px] h-[15px] rounded-full border border-slate-800 bg-white text-[8px] font-bold flex items-center justify-center shrink-0 mx-[3.5px]">
                      1
                    </span>
                    <span className="truncate">Nomor Bidang</span>
                  </div>
                </div>
              </div>

              {/* COL 2: NORTH ARROW + SKALA + GRAPHIC SCALE BAR */}
              <div className="border-r border-black flex flex-col justify-between bg-white">
                {/* Top Sub-Row: Rotated North Arrow (Left) | Skala Text (Right) */}
                <div className="grid grid-cols-[44%_56%] flex-1 min-h-0 border-b border-black">
                  <div className="flex items-center justify-center py-0.5">
                    <div
                      className="flex items-center justify-center transition-transform duration-300"
                      style={{ transform: `rotate(${effectiveRotationAngle}deg)` }}
                      title={`Arah Utara (Rotasi Web: ${effectiveRotationAngle.toFixed(1)}°)`}
                    >
                      <svg viewBox="0 0 36 44" className="w-6 h-7">
                        <text
                          x="18"
                          y="10"
                          textAnchor="middle"
                          fontSize="10.5"
                          fontStyle="italic"
                          fontWeight="700"
                          fill="#000000"
                          fontFamily="Georgia, serif"
                        >
                          N
                        </text>
                        <polygon points="18,12 12.5,35 18,30.5" fill="#000000" />
                        <polygon points="18,12 23.5,35 18,30.5" fill="#ffffff" stroke="#000000" strokeWidth="1.2" strokeLinejoin="round" />
                      </svg>
                    </div>
                  </div>
                  <div className="border-l border-black flex items-center justify-center px-2">
                    <span className="text-[11px] font-semibold tracking-tight text-black">
                      Skala: {currentScaleText}
                    </span>
                  </div>
                </div>

                {/* Bottom Sub-Row: Classic Alternating Cartographic Scale Bar */}
                <div className="px-2.5 pb-1 pt-0.5">
                  <div className="flex items-end gap-1">
                    <div style={{ width: `${scaleBarSpec.widthPct}%` }} className="shrink-0">
                      {/* Tick labels */}
                      <div className="relative h-3 text-[8.5px] font-medium text-black leading-none">
                        <span className="absolute left-0">{scaleBarSpec.t0}</span>
                        <span className="absolute left-[12.5%] -translate-x-1/2">{scaleBarSpec.t1}</span>
                        <span className="absolute left-[25%] -translate-x-1/2">{scaleBarSpec.t2}</span>
                        <span className="absolute left-[50%] -translate-x-1/2">{scaleBarSpec.t3}</span>
                        <span className="absolute left-[75%] -translate-x-1/2">{scaleBarSpec.t4}</span>
                        <span className="absolute right-0 translate-x-1/2">{scaleBarSpec.t5}</span>
                      </div>
                      {/* Classic 2-row alternating black & white bar */}
                      <div className="border border-black h-[7px] w-full flex flex-col overflow-hidden">
                        <div className="flex-1 flex w-full">
                          <div className="w-[12.5%] bg-white border-r border-black" />
                          <div className="w-[12.5%] bg-black border-r border-black" />
                          <div className="w-[25%] bg-white border-r border-black" />
                          <div className="w-[25%] bg-black border-r border-black" />
                          <div className="w-[25%] bg-white" />
                        </div>
                        <div className="flex-1 flex w-full border-t border-black">
                          <div className="w-[12.5%] bg-black border-r border-black" />
                          <div className="w-[12.5%] bg-white border-r border-black" />
                          <div className="w-[25%] bg-black border-r border-black" />
                          <div className="w-[25%] bg-white border-r border-black" />
                          <div className="w-[25%] bg-black" />
                        </div>
                      </div>
                    </div>
                    <span className="text-[8.5px] font-medium text-black leading-none pb-[1px] pl-1 shrink-0">
                      Meter
                    </span>
                  </div>
                </div>
              </div>

              {/* COL 3: TOWER COORDINATES TABLE (TOWER | X | Y) */}
              <div className="bg-white overflow-hidden">
                <table className="w-full h-full border-collapse text-center text-[10px] text-black">
                  <thead>
                    <tr className="border-b border-black font-semibold">
                      <th className="py-1 px-1.5 border-r border-black w-[24%]">TOWER</th>
                      <th className="py-1 px-1.5 border-r border-black w-[38%]">X</th>
                      <th className="py-1 px-1.5 w-[38%]">Y</th>
                    </tr>
                  </thead>
                  <tbody>
                    {towerPoints.length > 0 ? (
                      towerPoints.slice(0, 3).map((tw, idx) => (
                        <tr key={idx} className={idx < Math.min(towerPoints.length, 3) - 1 ? 'border-b border-black' : ''}>
                          <td className="py-0.5 px-1.5 border-r border-black font-semibold whitespace-nowrap">
                            {tw.name}
                          </td>
                          <td className="py-0.5 px-1.5 border-r border-black font-normal tabular-nums">
                            {Number(Number(tw.utmX ?? tw.lng ?? 0).toFixed(3))}
                          </td>
                          <td className="py-0.5 px-1.5 font-normal tabular-nums">
                            {Number(Number(tw.utmY ?? tw.lat ?? 0).toFixed(3))}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={3} className="py-2 text-[9px] text-slate-500 italic">
                          Koordinat tower belum ditemukan
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* BAND 4: BOTTOM OPEN SHEET AREA WITH TOP-LEFT COMPACT PARCEL TABLE */}
            <div className="flex-1 min-h-0 bg-white overflow-y-auto overflow-x-hidden print:overflow-visible flex items-start gap-2">
              {parcelTableBlocks.map((blockRows, blockIdx) => (
                <table
                  key={blockIdx}
                  className={`border-collapse table-fixed text-[7.5px] leading-[1.12] text-black shrink-0 ${blockIdx > 0 ? 'border-l border-black' : ''}`}
                  style={{ width: '24%', minWidth: '256px' }}
                >
                  <thead>
                    <tr className="border-b border-black font-bold text-center leading-tight bg-white">
                      <th className="py-1 px-1 border-r border-black w-[32px]">
                        NO.<br />BIDANG
                      </th>
                      <th className="py-1 px-1.5 border-r border-black w-[106px]">
                        PIHAK YANG BERHAK
                      </th>
                      <th className="py-1 px-1 border-r border-black w-[76px]">
                        OBYEK
                      </th>
                      <th className="py-1 px-1 border-r border-black w-[42px] whitespace-nowrap">
                        LUAS (M2)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {blockRows.length > 0 ? (
                      blockRows.map(row => (
                        <tr
                          key={row.key}
                          onClick={() => onNavigateToInput && onNavigateToInput(row.record)}
                          className="border-b border-black hover:bg-amber-50/80 transition-colors cursor-pointer align-top"
                          title={`Klik untuk membuka/edit Bidang No. ${row.noBidang} (${row.record.NAMA || '-'})`}
                        >
                          <td className="py-[2px] px-1 border-r border-black text-center font-normal align-top">
                            {row.noBidang}
                          </td>
                          <td className="py-[2px] px-1.5 border-r border-black text-left uppercase font-normal whitespace-normal break-words align-top">
                            {row.pihak}
                          </td>
                          <td className="py-[2px] px-1 border-r border-black text-left uppercase font-normal whitespace-normal break-words align-top">
                            {row.obyek}
                          </td>
                          <td className="py-[2px] px-1 border-r border-black text-right font-normal tabular-nums align-top whitespace-nowrap">
                            {row.luasInt}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr className="border-b border-black">
                        <td colSpan={4} className="py-2 px-2 border-r border-black text-center text-slate-400 italic text-[8px]">
                          Belum ada bidang untuk {desaSpanCode}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ))}
            </div>
          </div>

          {/* BOTTOM-RIGHT VILLAGE STAMP OUTSIDE NEATLINE (matching "BUKIT PAYUNG" in reference PDF) */}
          <div className="pt-[2px] text-right text-[8.5px] font-medium tracking-wide text-slate-700 uppercase leading-none">
            {selectedDesa || '-'}
          </div>
        </div>
      </div>

      {/* Modal Ekspor Batch Peta Bidang (Per Desa atau Span-Span Tertentu) */}
      {isBatchModalOpen && (
        <div
          className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 no-print"
          onClick={() => !isBatchRunning && setIsBatchModalOpen(false)}
        >
          <div
            className="bg-slate-900 border border-white/15 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-5 py-4 bg-gradient-to-r from-indigo-950/80 to-slate-900 border-b border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300 shrink-0">
                  <Package className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white">Ekspor Batch Peta Bidang Tanah (550×234 mm)</h3>
                  <p className="text-[11px] text-slate-300">
                    Pilih ekspor otomatis seluruh Span pada <strong>Per Desa</strong> atau centang <strong>Span-Span Tertentu</strong>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isBatchRunning}
                onClick={() => setIsBatchModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs text-slate-200">
              {batchStatusMsg && (
                <div
                  className={`p-3 rounded-xl border flex items-center gap-2 text-xs font-semibold ${
                    batchStatusMsg.type === 'success'
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                      : batchStatusMsg.type === 'warning'
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                      : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{batchStatusMsg.text}</span>
                </div>
              )}

              {/* Mode Scope & Output Format */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3 space-y-2">
                  <div className="text-[10px] font-black text-indigo-300 uppercase tracking-wider">1. Mode Pemilihan Cakupan</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isBatchRunning}
                      onClick={() => setBatchScopeMode('PER_DESA')}
                      className={`py-2 px-3 rounded-lg border font-bold text-xs cursor-pointer transition ${
                        batchScopeMode === 'PER_DESA'
                          ? 'bg-indigo-500 text-white border-indigo-300'
                          : 'bg-slate-900 text-slate-300 border-white/10 hover:border-white/25'
                      }`}
                    >
                      Per Desa ({desaOptions.length})
                    </button>
                    <button
                      type="button"
                      disabled={isBatchRunning}
                      onClick={() => setBatchScopeMode('CUSTOM_SPANS')}
                      className={`py-2 px-3 rounded-lg border font-bold text-xs cursor-pointer transition ${
                        batchScopeMode === 'CUSTOM_SPANS'
                          ? 'bg-emerald-600 text-white border-emerald-400'
                          : 'bg-slate-900 text-slate-300 border-white/10 hover:border-white/25'
                      }`}
                    >
                      Span Tertentu ({allBatchSpanPairs.length})
                    </button>
                  </div>
                </div>

                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3 space-y-2">
                  <div className="text-[10px] font-black text-amber-300 uppercase tracking-wider">2. Format Hasil Unduhan</div>
                  <select
                    value={batchFormat}
                    disabled={isBatchRunning}
                    onChange={(e) => setBatchFormat(e.target.value as any)}
                    className="w-full px-3 py-2 bg-slate-900 border border-white/15 rounded-lg text-xs font-bold text-white"
                  >
                    <option value="PDF_ZIP">ZIP — Berisi File PDF per Span (550×234 mm)</option>
                    <option value="COMBINED_PDF">1 File PDF Gabungan Multi-Halaman (550×234 mm)</option>
                    <option value="PNG_ZIP">ZIP — Berisi Gambar PNG Resolusi Tinggi per Span</option>
                    <option value="BOTH_ZIP">ZIP — File PDF + PNG Lengkap per Span</option>
                  </select>
                </div>
              </div>

              {/* Scope Picker Area */}
              {batchScopeMode === 'PER_DESA' ? (
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-200">Pilih Desa yang akan diekspor seluruh Span-nya:</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBatchRunning}
                        onClick={() => setBatchSelectedDesas(new Set(desaOptions))}
                        className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        Pilih Semua Desa
                      </button>
                      <button
                        type="button"
                        disabled={isBatchRunning}
                        onClick={() => setBatchSelectedDesas(new Set())}
                        className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                    {desaOptions.map(desa => {
                      const spansInDesa = allBatchSpanPairs.filter(p => p.desa === desa);
                      const checked = batchSelectedDesas.has(desa);
                      return (
                        <button
                          key={desa}
                          type="button"
                          disabled={isBatchRunning}
                          onClick={() => {
                            setBatchSelectedDesas(prev => {
                              const next = new Set(prev);
                              if (next.has(desa)) next.delete(desa);
                              else next.add(desa);
                              return next;
                            });
                          }}
                          className={`p-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                            checked
                              ? 'bg-indigo-500/20 border-indigo-400 text-white'
                              : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-indigo-300 shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-500 shrink-0" />
                            )}
                            <span className="font-bold truncate">DESA {desa}</span>
                          </div>
                          <span className="px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-mono text-amber-300 shrink-0">
                            {spansInDesa.length} Span
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="bg-slate-950/70 border border-white/10 rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={batchDesaFilter}
                      disabled={isBatchRunning}
                      onChange={(e) => setBatchDesaFilter(e.target.value)}
                      className="px-2.5 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] font-bold text-white"
                    >
                      <option value="ALL">Semua Desa ({allBatchSpanPairs.length} Span)</option>
                      {desaOptions.map(d => (
                        <option key={d} value={d}>Desa {d}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={batchSearchQuery}
                      disabled={isBatchRunning}
                      onChange={(e) => setBatchSearchQuery(e.target.value)}
                      placeholder="Cari span atau desa..."
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 bg-slate-900 border border-white/15 rounded-lg text-[11px] text-white placeholder:text-slate-500"
                    />
                    <button
                      type="button"
                      disabled={isBatchRunning}
                      onClick={() => {
                        setBatchSelectedSpanKeys(prev => {
                          const next = new Set(prev);
                          filteredBatchSpanOptions.forEach(p => next.add(p.key));
                          return next;
                        });
                      }}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-[11px] font-bold cursor-pointer"
                    >
                      Centang Terlihat ({filteredBatchSpanOptions.length})
                    </button>
                    <button
                      type="button"
                      disabled={isBatchRunning}
                      onClick={() => setBatchSelectedSpanKeys(new Set())}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-[11px] font-bold cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                    {filteredBatchSpanOptions.map(item => {
                      const checked = batchSelectedSpanKeys.has(item.key);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={isBatchRunning}
                          onClick={() => {
                            setBatchSelectedSpanKeys(prev => {
                              const next = new Set(prev);
                              if (next.has(item.key)) next.delete(item.key);
                              else next.add(item.key);
                              return next;
                            });
                          }}
                          className={`p-2 rounded-xl border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                            checked
                              ? 'bg-emerald-500/20 border-emerald-400 text-white'
                              : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-emerald-300 shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-500 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="font-mono font-bold text-[11px] truncate">{item.span}</div>
                              <div className="text-[10px] text-slate-400 truncate">Desa {item.desa}</div>
                            </div>
                          </div>
                          <span className="px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-mono text-sky-300 shrink-0">
                            {item.parcelCount} bid
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Live Batch Progress */}
              {isBatchRunning && batchProgress && (
                <div className="p-3.5 bg-slate-950 border border-indigo-400/40 rounded-xl space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-indigo-200 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                      {batchProgress.label}
                    </span>
                    <span className="font-mono text-amber-300">
                      {Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-200"
                      style={{
                        width: `${Math.min(100, Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100))}%`
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 bg-slate-950/90 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-slate-400">
                Total akan diekspor: <strong className="text-amber-300 font-mono">{batchTargetsToExport.length} Span</strong> (Layout 550×234 mm)
              </div>
              <div className="flex items-center gap-2">
                {isBatchRunning ? (
                  <button
                    type="button"
                    onClick={() => {
                      batchCancelRef.current = true;
                    }}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Batalkan Proses
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsBatchModalOpen(false)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Tutup
                  </button>
                )}
                <button
                  type="button"
                  disabled={isBatchRunning || batchTargetsToExport.length === 0}
                  onClick={handleRunBatchExport}
                  className="px-5 py-2 bg-gradient-to-r from-indigo-500 to-emerald-500 hover:from-indigo-400 hover:to-emerald-400 disabled:opacity-45 text-white font-black text-xs rounded-xl shadow-lg flex items-center gap-2 cursor-pointer"
                >
                  {isBatchRunning ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Memproses Batch...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>Mulai Ekspor ({batchTargetsToExport.length} Peta)</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Hapus Bidang untuk Admin */}
      {recordToDelete && (
        <DeleteParcelModal
          isOpen={!!recordToDelete}
          onClose={() => setRecordToDelete(null)}
          targetRecord={recordToDelete}
          allRecords={records}
          onConfirmDelete={async (_updatedRecords, _logMsg, adjustNextParcels) => {
            const target = recordToDelete;
            if (onDeleteRecord) {
              await onDeleteRecord(target, adjustNextParcels);
            }
            setRecordToDelete(null);
          }}
        />
      )}
    </div>
  );
}
