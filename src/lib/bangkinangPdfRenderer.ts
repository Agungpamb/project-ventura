import { jsPDF } from 'jspdf';
import {
  type LandRecord,
  type InventoryFormPdfConfig,
  type CoordinateProjectionId,
  isBuildingSlotOccupied,
  isPlantSlotOccupied
} from '../types';
import { formatProjectedXYFormal } from './geoUtils';
import { renderCogAerialCanvas } from './cogDriveLayer';

export interface SpanParcelCalloutInfo {
  feat: any;
  span: string;
  persil: string;
  nama: string;
  luasTanah: string;
  luasBangunan: string;
  isActive: boolean;
}

export interface BangkinangMatchedGeoContext {
  polygonPoints: [number, number][];
  geojsonData: any;
  matchedFeat: any;
  rotationDeg: number;
  customMapping: any;
  candidateGeoJSONs: { id?: string; name?: string; type: 'bidang' | 'tower' | 'jalur'; data: any; fieldMapping?: any }[];
  spanFeatures?: any[];
  spanTowers?: Array<{ name: string; canonicalId: string; sortNum: number; lng: number; lat: number }>;
  spanParcelInfos?: SpanParcelCalloutInfo[];
}

export interface BangkinangRenderParams {
  doc: jsPDF;
  record: LandRecord;
  effectiveProjectTitle: string;
  pdfCfg: InventoryFormPdfConfig;
  projectionId: CoordinateProjectionId;
  logos: { danantara?: string; idsurvey?: string; surveyor?: string };
  customLeftLogo: { dataUrl: string; ratio: number } | null;
  customCenterLogo: { dataUrl: string; ratio: number } | null;
  customRightLogo: { dataUrl: string; ratio: number } | null;
  signatures: {
    tim1: string;
    tim2: string;
    pemilik: string;
    saksi1: string;
    saksi2: string;
    kades: string;
    capDesa: string;
  };
  photoBase64s: string[];
  geoContext: BangkinangMatchedGeoContext;
  aerialCog?: {
    fileId: string;
    epsgOverride?: string;
    googleApiKey?: string;
    accessToken?: string | null;
  } | null;
  strictAssetRender?: boolean;
  onAssetWarnings?: (warnings: string[]) => void;
}

const BLUE_HEADER: [number, number, number] = [180, 198, 231]; // #B4C6E7 matching owner's Word/Excel formal header
const BLACK: [number, number, number] = [0, 0, 0];

/**
 * Membersihkan karakter kontrol, zero-width space, fullwidth Unicode, & non-WinAnsi
 * agar jsPDF tidak pernah pindah ke mode UTF-16BE yang membuat spasi huruf melebar/keluar kotak.
 */
function sanitizePdfText(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .normalize('NFKC')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000\t\r\n]+/g, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u201A\u201B\u02BC\u2032\u0060\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/(^|\s)'+(?=[A-Za-z0-9])/g, '$1')
    .replace(/[^\x20-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toTitleCase(input?: string | null): string {
  const clean = sanitizePdfText(input);
  if (!clean) return '';
  return clean
    .toLowerCase()
    .split(/\s+/)
    .map(w => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

function formatIndonesianDate(rawDate?: string | null): string {
  const fallback = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  const s = String(rawDate || '').trim();
  if (!s) return fallback;

  // Handle ISO YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const dt = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    if (!isNaN(dt.getTime())) {
      return dt.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
    }
  }
  // Handle DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (dmyMatch) {
    const dt = new Date(Number(dmyMatch[3]), Number(dmyMatch[2]) - 1, Number(dmyMatch[1]));
    if (!isNaN(dt.getTime())) {
      return dt.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
    }
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  return s;
}

function formatLuasValue(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const num = parseFloat(s.replace(',', '.'));
  if (isNaN(num)) return s;
  // Format with up to 2 decimal digits if fractional, e.g. 889.93 or 354
  return Number.isInteger(num) ? String(num) : num.toFixed(2);
}

function vertexIndexToLetter(index: number): string {
  let n = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

function normalizeTowerLabelToken(raw: any): string | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (/\bgi\b/i.test(str)) return str.replace(/\s+/g, ' ').toUpperCase();
  const m = str.match(/^(?:(t(?:ower|wr|pk|apak)?|bp|tw|tiang|p(?:ole)?)[\.\-_\s]*)?0*(\d+)([a-zA-Z]?)$/i);
  if (m) {
    const prefix = (m[1] || '').toUpperCase();
    const numVal = parseInt(m[2], 10);
    const numStr = String(isNaN(numVal) ? 0 : numVal);
    const suffix = (m[3] || '').toUpperCase();
    if (prefix === 'BP') return `BP ${numStr}${suffix}`;
    if (prefix === 'TW') return `TW ${numStr}${suffix}`;
    return `T.${numStr}${suffix}`;
  }
  return null;
}

function extractTowerLabelForPdf(props: Record<string, any> | undefined, fieldMapping?: any): string {
  if (!props || typeof props !== 'object') return '';
  const candidates: string[] = [];
  const pushVal = (v: any) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (fieldMapping?.tower && props[fieldMapping.tower] !== undefined) {
    pushVal(props[fieldMapping.tower]);
  }

  const propKeys = Object.keys(props);
  // 1. Explicit tower attributes (NEVER match desa/village/kecamatan/luas/tapak!)
  const explicitKeys = [
    'towernumb', 'tower_numb', 'no_tower', 'tower_no', 'notower',
    'id_tower', 'nomor_tower', 'kode_tower', 'tower_id', 'no_twr', 'tower', 'twr'
  ];
  for (const k of explicitKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k);
    if (exact) pushVal(props[exact]);
  }
  for (const k of explicitKeys) {
    const partial = propKeys.find(
      pk => pk.toLowerCase().includes(k) && !/luas|tapak|jarak|tinggi|desa|village|kec|kab/i.test(pk)
    );
    if (partial) pushVal(props[partial]);
  }

  // 2. Exact secondary keys ONLY (never substring-match 'nama' against NAMA_DESA!)
  const secondaryKeys = ['nomer', 'nomor', 'no', 'kode', 'label', 'namobj', 'nama', 'name'];
  for (const k of secondaryKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k);
    if (exact) pushVal(props[exact]);
  }

  // Prefer the first candidate that parses as a real tower ID (BP 44, T.1, GI ...)
  for (const val of candidates) {
    const parsed = normalizeTowerLabelToken(val);
    if (parsed) return parsed;
  }

  // Fallback: scan remaining non-location properties for explicit tower pattern (e.g. "BP 44", "T.15")
  for (const pk of propKeys) {
    if (/desa|village|kelurahan|kec|kab|prov|span|luas|ket|note|owner|pemilik/i.test(pk)) continue;
    const val = props[pk];
    if (typeof val === 'string' && /^(?:bp|t(?:ower|wr)?|tw)[\.\-_\s]*\d+[a-z]?$/i.test(val.trim())) {
      const parsed = normalizeTowerLabelToken(val);
      if (parsed) return parsed;
    }
  }

  return candidates[0] || '';
}

function findPropFuzzy(props: Record<string, any> | undefined, candidates: string[]): string {
  if (!props) return '';
  const keys = Object.keys(props);
  for (const cand of candidates) {
    const hit = keys.find(k => k.toLowerCase() === cand.toLowerCase());
    if (hit && props[hit] !== undefined && props[hit] !== null && String(props[hit]).trim() !== '') {
      return String(props[hit]).trim();
    }
  }
  for (const cand of candidates) {
    const hit = keys.find(k => k.toLowerCase().includes(cand.toLowerCase()));
    if (hit && props[hit] !== undefined && props[hit] !== null && String(props[hit]).trim() !== '') {
      return String(props[hit]).trim();
    }
  }
  return '';
}

function loadTileImage(url: string, timeoutMs = 8000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    img.onload = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(img);
      }
    };
    img.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    };
    img.src = url;
  });
}

function lngLatToWorldPx(lng: number, lat: number, zoom: number): { x: number; y: number } {
  const scale = 256 * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

/**
 * Renders the crisp "previous sketch style" (clean parcel boundaries, sky-blue highlighted active parcel,
 * royal-blue vertex points A/B/C/D, ROW/tower markers, and rotated Compass Rose U/S/T/B)
 * on top of the high-resolution Google Drive COG Drone Aerial Orthophoto basemap (with Esri satellite & vector fallback).
 */
async function renderCogSketchMapCanvas(
  record: LandRecord,
  geoContext: BangkinangMatchedGeoContext,
  aerialCog?: BangkinangRenderParams['aerialCog']
): Promise<{
  dataUrl: string | null;
  cogWanted: boolean;
  cogLoaded: boolean;
  esriLoaded: boolean;
}> {
  const {
    polygonPoints,
    geojsonData,
    matchedFeat,
    rotationDeg,
    customMapping,
    candidateGeoJSONs,
    spanFeatures,
    spanTowers,
    spanParcelInfos
  } = geoContext;
  const cogWanted = Boolean(aerialCog?.fileId);
  if (!polygonPoints || polygonPoints.length === 0) {
    return { dataUrl: null, cogWanted, cogLoaded: false, esriLoaded: false };
  }
  if (typeof document === 'undefined') {
    return { dataUrl: null, cogWanted, cogLoaded: false, esriLoaded: false };
  }

  const width = 1400;
  const height = 845;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: null, cogWanted, cogLoaded: false, esriLoaded: false };
  }

  // Collect full-span coordinates (all parcels in active span + both span tower endpoints + active parcel)
  const extractRingPts = (feat: any): [number, number][] => {
    const g = feat?.geometry;
    if (!g) return [];
    if (g.type === 'Polygon' && Array.isArray(g.coordinates?.[0])) return g.coordinates[0];
    if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates?.[0]?.[0])) return g.coordinates[0][0];
    return [];
  };

  const activeSpanList = Array.isArray(spanFeatures) && spanFeatures.length > 0
    ? spanFeatures
    : (matchedFeat ? [matchedFeat] : []);
  const activeSpanSet = new Set<any>(activeSpanList);

  const frameCoords: [number, number][] = [...polygonPoints];
  activeSpanList.forEach((f: any) => {
    extractRingPts(f).forEach((pt) => frameCoords.push([Number(pt[0]), Number(pt[1])]));
  });
  if (Array.isArray(spanTowers)) {
    spanTowers.forEach((tw) => {
      if (Number.isFinite(tw.lng) && Number.isFinite(tw.lat)) {
        frameCoords.push([tw.lng, tw.lat]);
      }
    });
  }

  // Compute initial geographic reference center for local ground-meter projection
  let refLng = 0;
  let refLat = 0;
  let validFrameCount = 0;
  frameCoords.forEach(([lng, lat]) => {
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      refLng += lng;
      refLat += lat;
      validFrameCount++;
    }
  });
  refLng /= Math.max(1, validFrameCount);
  refLat /= Math.max(1, validFrameCount);

  const rad = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const latRadRef = (refLat * Math.PI) / 180;
  const metersPerDegLat = 111320;
  const metersPerDegLng = 111320 * Math.cos(latRadRef);

  let minRX = Infinity, maxRX = -Infinity, minRY = Infinity, maxRY = -Infinity;
  frameCoords.forEach(([lng, lat]) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const mx = (lng - refLng) * metersPerDegLng;
    const my = -(lat - refLat) * metersPerDegLat;
    const rx = mx * cosR - my * sinR;
    const ry = mx * sinR + my * cosR;
    if (rx < minRX) minRX = rx;
    if (rx > maxRX) maxRX = rx;
    if (ry < minRY) minRY = ry;
    if (ry > maxRY) maxRY = ry;
  });

  // Position the 1-span horizontal strip at y = 37% of canvas height, leaving clean white space below for vertical callout boxes
  const stripCenterY = height * 0.37;
  const stripMaxH = height * 0.30;
  const midRX = (minRX + maxRX) / 2;
  const midRY = (minRY + maxRY) / 2;

  const spanW = Math.max(maxRX - minRX, 80);
  const spanH = Math.max(maxRY - minRY, 28);
  const desiredMetersW = spanW * 1.10;
  const desiredMetersH = Math.max(spanH * 1.25, 34);
  const metersPerPx = Math.max(desiredMetersW / (width - 28), desiredMetersH / stripMaxH, 0.12);

  // Shift camera center downward in screen-Y so midRY projects directly onto stripCenterY
  const camRX = midRX;
  const camRY = midRY + (height / 2 - stripCenterY) * metersPerPx;
  const centerMx = camRX * cosR + camRY * sinR;
  const centerMy = -camRX * sinR + camRY * cosR;
  const centerLng = refLng + centerMx / Math.max(1e-6, metersPerDegLng);
  const centerLat = refLat - centerMy / metersPerDegLat;

  const latRad = (centerLat * Math.PI) / 180;
  const exactZoom = Math.min(20.5, Math.max(13.5, Math.log2((156543.03392 * Math.cos(latRad)) / Math.max(metersPerPx, 0.08))));
  const tileZoom = Math.max(15, Math.min(18, Math.round(exactZoom)));
  const centerWorld = lngLatToWorldPx(centerLng, centerLat, tileZoom);
  const tileMetersPerPx = (156543.03392 * Math.cos(latRad)) / Math.pow(2, tileZoom);
  const zoomRatio = tileMetersPerPx / metersPerPx;

  const projectToCanvas = (lng: number, lat: number) => {
    const wp = lngLatToWorldPx(lng, lat, tileZoom);
    const dx = (wp.x - centerWorld.x) * zoomRatio;
    const dy = (wp.y - centerWorld.y) * zoomRatio;
    const rx = dx * cosR - dy * sinR;
    const ry = dx * sinR + dy * cosR;
    return { x: width / 2 + rx, y: height / 2 + ry };
  };

  // Compute tight horizontal aerial corridor band [stripTop, stripBot] matching the Riau formal Form Invent reference
  let spanMinCanvasY = Infinity;
  let spanMaxCanvasY = -Infinity;
  const trackStripY = (lng: number, lat: number) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const pt = projectToCanvas(lng, lat);
    if (pt.y < spanMinCanvasY) spanMinCanvasY = pt.y;
    if (pt.y > spanMaxCanvasY) spanMaxCanvasY = pt.y;
  };
  polygonPoints.forEach(([lng, lat]) => trackStripY(lng, lat));
  activeSpanList.forEach((f: any) => extractRingPts(f).forEach(([lng, lat]) => trackStripY(Number(lng), Number(lat))));
  if (Array.isArray(spanTowers)) {
    spanTowers.forEach((tw) => trackStripY(tw.lng, tw.lat));
  }
  if (!Number.isFinite(spanMinCanvasY) || !Number.isFinite(spanMaxCanvasY)) {
    spanMinCanvasY = stripCenterY - 64;
    spanMaxCanvasY = stripCenterY + 64;
  }

  const minStripTop = 78; // preserves top band for scale bar & compass rose
  const maxStripBot = Math.round(height * 0.54); // guarantees spacious lower paper zone (~388px) for vertical callout boxes
  let stripTop = Math.max(minStripTop, Math.floor(spanMinCanvasY - 26));
  let stripBot = Math.min(maxStripBot, Math.ceil(spanMaxCanvasY + 28));
  if (stripBot - stripTop < 164) {
    const midStrip = Math.max(minStripTop + 82, Math.min(maxStripBot - 82, (stripTop + stripBot) / 2));
    stripTop = Math.round(midStrip - 82);
    stripBot = Math.round(midStrip + 82);
  }

  // Fill clean pure white paper base everywhere
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Run COG Drone Orthophoto fetch + Esri Satellite fallback tiles IN PARALLEL!
  const cogPromise = aerialCog?.fileId
    ? renderCogAerialCanvas({
        fileId: aerialCog.fileId,
        accessToken: aerialCog.accessToken,
        googleApiKey: aerialCog.googleApiKey,
        epsgOverride: aerialCog.epsgOverride,
        centerLng,
        centerLat,
        metersPerPx,
        rotationDeg,
        width,
        height,
        timeoutMs: 30000
      })
    : Promise.resolve(null);

  const halfDiagWorldPx = (Math.hypot(width, height) / 2) / Math.max(zoomRatio, 0.01) + 256;
  const minTileX = Math.floor((centerWorld.x - halfDiagWorldPx) / 256);
  const maxTileX = Math.floor((centerWorld.x + halfDiagWorldPx) / 256);
  const minTileY = Math.floor((centerWorld.y - halfDiagWorldPx) / 256);
  const maxTileY = Math.floor((centerWorld.y + halfDiagWorldPx) / 256);

  const tileTasks: Array<{ tx: number; ty: number; promise: Promise<HTMLImageElement | null> }> = [];
  for (let tx = minTileX; tx <= maxTileX; tx++) {
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      if (tileTasks.length >= 25) break;
      const url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tileZoom}/${ty}/${tx}`;
      tileTasks.push({ tx, ty, promise: loadTileImage(url, 8000) });
    }
  }

  const [cogCanvas, loadedTiles] = await Promise.all([
    cogPromise,
    Promise.all(tileTasks.map(async (t) => ({ tx: t.tx, ty: t.ty, img: await t.promise })))
  ]);

  const hasEsriBg = loadedTiles.some(t => t.img !== null);
  const hasAerialBg = Boolean(cogCanvas) || hasEsriBg;

  const getPolyCentroid = (pts: { x: number; y: number }[]) => {
    const n = pts.length > 1 && pts[0].x === pts[pts.length - 1].x && pts[0].y === pts[pts.length - 1].y
      ? pts.length - 1
      : pts.length;
    if (n <= 0) return { x: 0, y: 0 };
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) {
      sx += pts[i].x;
      sy += pts[i].y;
    }
    return { x: sx / n, y: sy / n };
  };

  // Clip Layers 1..5 cleanly inside the horizontal corridor strip [stripTop, stripBot]
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stripTop, width, stripBot - stripTop);
  ctx.clip();

  // Layer 1: Esri Satellite base (covers edges outside the drone COG swath seamlessly)
  if (hasEsriBg) {
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(rad);
    ctx.scale(zoomRatio, zoomRatio);
    loadedTiles.forEach(({ tx, ty, img }) => {
      if (!img) return;
      ctx.drawImage(img, tx * 256 - centerWorld.x, ty * 256 - centerWorld.y, 256.6, 256.6);
    });
    ctx.restore();
  }

  // Layer 2: Razor-sharp Google Drive COG Drone Aerial Orthophoto right on top!
  if (cogCanvas) {
    ctx.drawImage(cogCanvas, 0, 0, width, height);
  }

  // Layer 3: Peta Bidang Tanah Style — Parcels in the active 1-span + subtle neighboring context
  const PBT_PALETTE = [
    { fillAerial: 'rgba(134, 239, 172, 0.14)', fillVector: 'rgba(183, 224, 123, 0.34)', strokeAerial: '#a7f3d0', strokeVector: '#4A90D9' },
    { fillAerial: 'rgba(147, 197, 253, 0.14)', fillVector: 'rgba(147, 197, 253, 0.34)', strokeAerial: '#bfdbfe', strokeVector: '#3B82F6' },
    { fillAerial: 'rgba(216, 180, 254, 0.14)', fillVector: 'rgba(216, 180, 254, 0.34)', strokeAerial: '#e9d5ff', strokeVector: '#6366F1' },
    { fillAerial: 'rgba(103, 232, 249, 0.14)', fillVector: 'rgba(252, 211, 77, 0.28)', strokeAerial: '#a5f3fc', strokeVector: '#0284C7' },
    { fillAerial: 'rgba(253, 164, 175, 0.14)', fillVector: 'rgba(249, 168, 212, 0.30)', strokeAerial: '#fecdd3', strokeVector: '#7C3AED' }
  ];

  const drawNumberCircleBadge = (
    cx: number,
    cy: number,
    label: string,
    highlighted: boolean
  ) => {
    if (!label) return;
    if (cx < 14 || cx > width - 14 || cy < stripTop + 8 || cy > stripBot - 8) return;
    const r = highlighted ? 14 : 11;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = highlighted ? '#dc2626' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = highlighted ? '#fef08a' : '#0f172a';
    ctx.lineWidth = highlighted ? 2.4 : 1.5;
    ctx.stroke();

    ctx.font = highlighted ? 'bold 13px sans-serif' : 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = highlighted ? '#ffffff' : '#0f172a';
    ctx.fillText(label, cx, cy + 0.5);
    ctx.restore();
  };

  if (geojsonData && Array.isArray(geojsonData.features)) {
    const neighborDrawList: Array<{ feat: any; cPts: { x: number; y: number }[]; inSpan: boolean; nobid: string }> = [];

    geojsonData.features.forEach((feat: any) => {
      if (feat === matchedFeat || !feat?.geometry) return;
      const ptsRaw = extractRingPts(feat);
      if (!ptsRaw.length) return;

      const cPts = ptsRaw.map(([lng, lat]) => projectToCanvas(Number(lng), Number(lat)));
      const inBounds = cPts.some(p => p.x >= -180 && p.x <= width + 180 && p.y >= stripTop - 120 && p.y <= stripBot + 120);
      if (!inBounds) return;

      const props = feat.properties || {};
      const fNobid =
        (customMapping?.nobid && props[customMapping.nobid] !== undefined
          ? String(props[customMapping.nobid])
          : '') ||
        findPropFuzzy(props, ['nobid', 'nobiddc', 'nobiddis', 'nobidis', 'no_bidang', 'no_bid', 'persil', 'nomor', 'nomer', 'nib']);

      neighborDrawList.push({
        feat,
        cPts,
        inSpan: activeSpanSet.has(feat),
        nobid: fNobid
      });
    });

    // Draw outside-span neighbors gently first, then active-span peer parcels on top
    neighborDrawList.sort((a, b) => Number(a.inSpan) - Number(b.inSpan));

    neighborDrawList.forEach(({ cPts, inSpan, nobid }, idx) => {
      ctx.beginPath();
      cPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();

      if (inSpan) {
        const palIdx = (parseInt(nobid.replace(/[^\d]/g, ''), 10) || idx) % PBT_PALETTE.length;
        const pal = PBT_PALETTE[palIdx];
        ctx.fillStyle = hasAerialBg ? pal.fillAerial : pal.fillVector;
        ctx.fill();
        ctx.strokeStyle = hasAerialBg ? pal.strokeAerial : pal.strokeVector;
        ctx.lineWidth = hasAerialBg ? 2.2 : 1.9;
        ctx.stroke();

        const c = getPolyCentroid(cPts);
        drawNumberCircleBadge(c.x, c.y, nobid, false);
      } else {
        ctx.fillStyle = hasAerialBg ? 'rgba(255, 255, 255, 0.03)' : 'rgba(241, 245, 249, 0.45)';
        ctx.fill();
        ctx.strokeStyle = hasAerialBg ? 'rgba(255, 255, 255, 0.40)' : '#94a3b8';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    });
  }

  // Layer 4: ROW Corridor / As Tower lines
  if (candidateGeoJSONs && candidateGeoJSONs.length > 0) {
    candidateGeoJSONs.forEach(cand => {
      if (cand.type === 'jalur' && cand.data?.features) {
        const isTapak = /tower|tapak|tiang/i.test(cand.name || '');
        cand.data.features.forEach((f: any) => {
          const g = f.geometry;
          if (!g?.coordinates) return;
          const lines: number[][][] =
            g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
          lines.forEach(line => {
            ctx.beginPath();
            line.forEach((pt, idx) => {
              const p = projectToCanvas(Number(pt[0]), Number(pt[1]));
              if (idx === 0) ctx.moveTo(p.x, p.y);
              else ctx.lineTo(p.x, p.y);
            });
            ctx.strokeStyle = hasAerialBg ? 'rgba(15, 23, 42, 0.55)' : '#cbd5e1';
            ctx.lineWidth = isTapak ? 3.8 : 3.2;
            ctx.stroke();

            ctx.strokeStyle = isTapak ? '#dc2626' : '#2563eb';
            ctx.lineWidth = isTapak ? 2.2 : 1.8;
            ctx.stroke();
          });
        });
      }
    });
  }

  // Layer 5: HIGHLIGHTED Active Called Parcel (Kontras Tinggi — Emas/Merah agar langsung terlihat di 1 Span)
  const activePts = polygonPoints.map(([lng, lat]) => projectToCanvas(lng, lat));
  ctx.beginPath();
  activePts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.fillStyle = hasAerialBg ? 'rgba(250, 204, 21, 0.42)' : 'rgba(253, 224, 71, 0.58)';
  ctx.fill();
  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = 4.2;
  ctx.stroke();
  ctx.strokeStyle = '#fef08a';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Highlighted circular NOBID badge inside the called parcel
  const ac = getPolyCentroid(activePts);
  const nobidText = String(record.NOBID || '-');
  drawNumberCircleBadge(ac.x, ac.y, nobidText, true);

  // Vertex points A, B, C, D... matching Page 3 Koordinat table
  const uniqueVerts = activePts.slice(0, Math.max(1, activePts.length - 1));
  if (uniqueVerts.length <= 24) {
    uniqueVerts.forEach((pt, idx) => {
      if (pt.x < 6 || pt.x > width - 6 || pt.y < stripTop + 4 || pt.y > stripBot - 4) return;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.0, 0, Math.PI * 2);
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const letter = vertexIndexToLetter(idx);
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = hasAerialBg ? 'rgba(15, 23, 42, 0.92)' : '#ffffff';
      ctx.strokeText(letter, pt.x + 6, pt.y - 4);
      ctx.fillStyle = hasAerialBg ? '#fef08a' : '#991b1b';
      ctx.fillText(letter, pt.x + 6, pt.y - 4);
    });
  }

  // Layer 6: Tapak Tower + crisp label right inside the strip
  const drawnTowerPositions: Array<{ x: number; y: number }> = [];
  const drawTowerSymbolAndBox = (px: number, py: number, label: string, drawCrossBox: boolean) => {
    if (px < -10 || px > width + 10 || py < stripTop - 25 || py > stripBot + 25) return;
    const clampedX = Math.max(36, Math.min(width - 36, px));
    const clampedY = Math.max(stripTop + 18, Math.min(stripBot - 28, py));

    if (drawCrossBox) {
      ctx.save();
      ctx.fillStyle = 'rgba(254, 226, 226, 0.85)';
      ctx.strokeStyle = '#db2777';
      ctx.lineWidth = 2.0;
      ctx.fillRect(clampedX - 9, clampedY - 9, 18, 18);
      ctx.strokeRect(clampedX - 9, clampedY - 9, 18, 18);
      ctx.beginPath();
      ctx.arc(clampedX, clampedY, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#db2777';
      ctx.fill();
      ctx.restore();
    }

    if (label) {
      ctx.save();
      ctx.font = 'bold 16px Arial, Helvetica, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      const labelY = Math.min(stripBot - 20, clampedY + 12);
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.strokeText(label, clampedX, labelY);
      ctx.fillStyle = '#0f172a';
      ctx.fillText(label, clampedX, labelY);
      ctx.restore();
    }
    drawnTowerPositions.push({ x: clampedX, y: clampedY });
  };

  const hasLineTapak = candidateGeoJSONs?.some(c => c.type === 'jalur' && /tower|tapak|tiang/i.test(c.name || '')) || false;

  if (Array.isArray(spanTowers) && spanTowers.length > 0) {
    spanTowers.forEach((tw) => {
      const p = projectToCanvas(tw.lng, tw.lat);
      drawTowerSymbolAndBox(p.x, p.y, tw.name, !hasLineTapak);
    });
  }

  if (candidateGeoJSONs && candidateGeoJSONs.length > 0) {
    candidateGeoJSONs.forEach(cand => {
      if (cand.type === 'tower' && cand.data?.features) {
        cand.data.features.forEach((f: any) => {
          const g = f.geometry;
          if (!g?.coordinates) return;
          let pLng = NaN, pLat = NaN;
          if (g.type === 'Point') {
            pLng = Number(g.coordinates[0]);
            pLat = Number(g.coordinates[1]);
          } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
            const pts = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0]?.[0];
            if (Array.isArray(pts) && pts.length > 0) {
              pLng = pts.reduce((acc: number, p: any) => acc + Number(p[0]), 0) / pts.length;
              pLat = pts.reduce((acc: number, p: any) => acc + Number(p[1]), 0) / pts.length;
            }
          }
          if (isNaN(pLng) || isNaN(pLat)) return;
          const p = projectToCanvas(pLng, pLat);
          if (p.x < 12 || p.x > width - 12 || p.y < stripTop - 15 || p.y > stripBot + 15) return;
          if (drawnTowerPositions.some(dp => Math.hypot(dp.x - p.x, dp.y - p.y) < 18)) return;
          const twName = extractTowerLabelForPdf(f.properties, cand.fieldMapping);
          drawTowerSymbolAndBox(p.x, p.y, twName, !hasLineTapak);
        });
      }
    });
  }

  // Release horizontal strip clip & draw crisp top/bottom borders of the strip
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, stripTop);
  ctx.lineTo(width, stripTop);
  ctx.moveTo(0, stripBot);
  ctx.lineTo(width, stripBot);
  ctx.stroke();
  ctx.restore();

  // Layer 7A: Riau Formal Callout Boxes + Leader Lines below the aerial strip
  type ResolvedCalloutItem = {
    anchorX: number;
    anchorY: number;
    span: string;
    persil: string;
    nama: string;
    luasTanah: string;
    luasBangunan: string;
    isActive: boolean;
  };
  const infoMap = new Map<any, SpanParcelCalloutInfo>();
  if (Array.isArray(spanParcelInfos)) {
    spanParcelInfos.forEach((info) => {
      if (info?.feat) infoMap.set(info.feat, info);
    });
  }

  const formatAreaFallback = (rawArea: any): string => {
    const num = parseFloat(String(rawArea ?? '').replace(/[^\d.,-]/g, '').replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) return '-';
    return `${Number.isInteger(num) ? String(num) : num.toFixed(2)}m²`;
  };

  const seenCalloutFeats = new Set<any>();
  const calloutItems: ResolvedCalloutItem[] = [];
  const sourceFeats = activeSpanList.length > 0 ? activeSpanList : (matchedFeat ? [matchedFeat] : [null]);

  sourceFeats.forEach((feat) => {
    if (feat && seenCalloutFeats.has(feat)) return;
    if (feat) seenCalloutFeats.add(feat);

    const isAct = Boolean(feat ? feat === matchedFeat : true);
    const info = feat ? infoMap.get(feat) : undefined;
    const ptsRaw = feat ? extractRingPts(feat) : [];
    const cPts = ptsRaw.length > 0
      ? ptsRaw.map(([lng, lat]) => projectToCanvas(Number(lng), Number(lat)))
      : activePts;
    const centroid = getPolyCentroid(cPts);
    if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y)) return;

    const props = feat?.properties || {};
    const badgeR = isAct ? 14 : 11;
    const clampedAnchorX = Math.max(16, Math.min(width - 16, centroid.x));
    const clampedAnchorY = Math.max(stripTop + 10, Math.min(stripBot - 6, centroid.y + badgeR));

    if (info) {
      calloutItems.push({
        anchorX: clampedAnchorX,
        anchorY: clampedAnchorY,
        span: sanitizePdfText(info.span) || '-',
        persil: sanitizePdfText(info.persil) || '-',
        nama: sanitizePdfText(info.nama) || '-',
        luasTanah: sanitizePdfText(info.luasTanah) || '-',
        luasBangunan: sanitizePdfText(info.luasBangunan),
        isActive: isAct || info.isActive
      });
    } else if (isAct) {
      let totalBldArea = 0;
      if (Array.isArray(record.buildings)) {
        record.buildings.forEach((b) => {
          if (!isBuildingSlotOccupied(b)) return;
          const s = String(b.luas || '').trim().toLowerCase();
          const mult = s.match(/^(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)$/);
          if (mult) {
            totalBldArea += parseFloat(mult[1].replace(',', '.')) * parseFloat(mult[2].replace(',', '.'));
          } else {
            const v = parseFloat(s.replace(/[^\d.,-]/g, '').replace(',', '.'));
            if (Number.isFinite(v) && v > 0) totalBldArea += v;
          }
        });
      }
      calloutItems.push({
        anchorX: clampedAnchorX,
        anchorY: clampedAnchorY,
        span: sanitizePdfText(record.SPAN) || '-',
        persil: sanitizePdfText(record.NOBID) || '-',
        nama: sanitizePdfText(record.NAMA).toUpperCase() || '-',
        luasTanah: formatAreaFallback(record.LUAS),
        luasBangunan: totalBldArea > 0
          ? `${Number.isInteger(totalBldArea) ? String(totalBldArea) : totalBldArea.toFixed(2)}m²`
          : '',
        isActive: true
      });
    } else {
      const fNobid =
        (customMapping?.nobid && props[customMapping.nobid] !== undefined
          ? String(props[customMapping.nobid])
          : '') ||
        findPropFuzzy(props, ['nobid', 'nobiddc', 'nobiddis', 'nobidis', 'no_bidang', 'no_bid', 'persil', 'nomor', 'nomer', 'nib']) ||
        '-';
      const fSpan =
        (customMapping?.span && props[customMapping.span] !== undefined
          ? String(props[customMapping.span])
          : '') ||
        findPropFuzzy(props, ['nama_span', 'span', 'no_span', 'section']) ||
        record.SPAN ||
        '-';
      const fNama =
        findPropFuzzy(props, ['namafinal', 'nama_final', 'namaawal', 'nama_awal', 'nama_pemilik', 'pemilik', 'nama']) ||
        '-';
      const fLuasRaw = findPropFuzzy(props, ['luas_tanah', 'shape_area', 'luas', 'area']);
      const fBldRaw = findPropFuzzy(props, ['luas_bangunan', 'luas_bang', 'luasbang']);
      const fBldNum = parseFloat(String(fBldRaw || '').replace(/[^\d.,-]/g, '').replace(',', '.'));

      calloutItems.push({
        anchorX: clampedAnchorX,
        anchorY: clampedAnchorY,
        span: sanitizePdfText(fSpan) || '-',
        persil: sanitizePdfText(fNobid) || '-',
        nama: sanitizePdfText(fNama).toUpperCase() || '-',
        luasTanah: formatAreaFallback(fLuasRaw),
        luasBangunan: Number.isFinite(fBldNum) && fBldNum > 0
          ? `${Number.isInteger(fBldNum) ? String(fBldNum) : fBldNum.toFixed(2)}m²`
          : '',
        isActive: false
      });
    }
  });

  if (calloutItems.length > 0) {
    // Sort left-to-right by projected centroid X along the horizontal span
    calloutItems.sort((a, b) => {
      if (Math.abs(a.anchorX - b.anchorX) > 2) return a.anchorX - b.anchorX;
      return a.persil.localeCompare(b.persil, undefined, { numeric: true, sensitivity: 'base' });
    });

    const itemCount = calloutItems.length;
    const sideMargin = 20;
    const usableW = width - sideMargin * 2;
    const minGap = itemCount > 10 ? 6 : 14;
    const boxW = Math.max(58, Math.min(90, Math.floor((usableW - minGap * Math.max(0, itemCount - 1)) / Math.max(1, itemCount))));
    const fontSize = boxW >= 82 ? 11.5 : boxW >= 70 ? 10.5 : 9;

    const minCenter = sideMargin + boxW / 2;
    const maxCenter = width - sideMargin - boxW / 2;
    const stepCenter = boxW + minGap;
    const boxCenters = calloutItems.map(it => Math.max(minCenter, Math.min(maxCenter, it.anchorX)));
    for (let i = 1; i < boxCenters.length; i++) {
      if (boxCenters[i] < boxCenters[i - 1] + stepCenter) {
        boxCenters[i] = boxCenters[i - 1] + stepCenter;
      }
    }
    if (boxCenters.length > 0 && boxCenters[boxCenters.length - 1] > maxCenter) {
      boxCenters[boxCenters.length - 1] = maxCenter;
      for (let i = boxCenters.length - 2; i >= 0; i--) {
        if (boxCenters[i] > boxCenters[i + 1] - stepCenter) {
          boxCenters[i] = boxCenters[i + 1] - stepCenter;
        }
      }
    }

    const boxTop = stripBot + 26;
    const elbowY = stripBot + 14;
    const maxAvailBoxH = height - 14 - boxTop;
    const boxH = Math.max(210, Math.min(315, maxAvailBoxH));

    calloutItems.forEach((item, idx) => {
      const cxBox = boxCenters[idx];
      const bx = cxBox - boxW / 2;

      // Crisp vertical (or orthographic elbow) leader line from parcel centroid down to callout box
      ctx.save();
      ctx.strokeStyle = item.isActive ? '#b91c1c' : '#1e293b';
      ctx.lineWidth = item.isActive ? 1.8 : 1.15;
      ctx.beginPath();
      ctx.moveTo(item.anchorX, item.anchorY);
      if (Math.abs(cxBox - item.anchorX) <= 2) {
        ctx.lineTo(cxBox, boxTop);
      } else {
        ctx.lineTo(item.anchorX, elbowY);
        ctx.lineTo(cxBox, elbowY);
        ctx.lineTo(cxBox, boxTop);
      }
      ctx.stroke();

      // Callout box background & frame
      ctx.fillStyle = item.isActive ? '#fefce8' : '#ffffff';
      ctx.fillRect(bx, boxTop, boxW, boxH);
      ctx.strokeStyle = item.isActive ? '#b91c1c' : '#1e293b';
      ctx.lineWidth = item.isActive ? 2.1 : 1.25;
      ctx.strokeRect(bx, boxTop, boxW, boxH);

      // Rotate +90 deg CW so text reads top-to-bottom vertically (SPAN rightmost, LUAS BANGUNAN leftmost)
      ctx.translate(bx + boxW / 2, boxTop);
      ctx.rotate(Math.PI / 2);

      const rows = [
        { label: 'SPAN', val: item.span },
        { label: 'PERSIL', val: item.persil },
        { label: 'NAMA', val: item.nama },
        { label: 'LUAS TANAH', val: item.luasTanah },
        { label: 'LUAS BANGUNAN', val: item.luasBangunan }
      ];
      const colStep = (boxW - 14) / rows.length;
      const padLeftLocal = 10;
      ctx.font = `600 ${fontSize}px Arial, Helvetica, sans-serif`;
      const colonX = padLeftLocal + ctx.measureText('LUAS BANGUNAN').width + 6;
      const valueX = colonX + 9;
      const maxValW = Math.max(40, boxH - valueX - 8);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0f172a';

      rows.forEach((row, rIdx) => {
        const yLocal = -((rows.length - 1) / 2 - rIdx) * colStep;
        ctx.font = `600 ${fontSize}px Arial, Helvetica, sans-serif`;
        ctx.fillText(row.label, padLeftLocal, yLocal);
        if (rIdx < 4 || row.val) {
          ctx.fillText(':', colonX, yLocal);
        }
        if (row.val) {
          let vFont = fontSize;
          ctx.font = `${item.isActive ? '700' : '600'} ${vFont}px Arial, Helvetica, sans-serif`;
          while (vFont > 8 && ctx.measureText(row.val).width > maxValW) {
            vFont -= 0.5;
            ctx.font = `${item.isActive ? '700' : '600'} ${vFont}px Arial, Helvetica, sans-serif`;
          }
          let drawVal = row.val;
          if (ctx.measureText(drawVal).width > maxValW) {
            while (drawVal.length > 3 && ctx.measureText(drawVal + '…').width > maxValW) {
              drawVal = drawVal.slice(0, -1);
            }
            drawVal += '…';
          }
          ctx.fillText(drawVal, valueX, yLocal);
        }
      });

      ctx.restore();
    });
  }

  // Layer 7B: Top-Left Highlight Badge & Scale Bar cleanly in top white zone (y < 76)
  ctx.save();
  const badgeText = `SPAN ${record.SPAN || '-'}  |  Bidang Disorot: No. ${nobidText}`;
  ctx.font = 'bold 13px sans-serif';
  const bWidth = Math.min(width - 420, ctx.measureText(badgeText).width + 38);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.4;
  ctx.fillRect(14, 14, bWidth, 26);
  ctx.strokeRect(14, 14, bWidth, 26);
  ctx.fillStyle = '#facc15';
  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = 1.8;
  ctx.fillRect(21, 19.5, 14, 14);
  ctx.strokeRect(21, 19.5, 14, 14);
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, 42, 27);
  ctx.restore();

  // Scale Bar positioned cleanly in top white margin below badge
  ctx.save();
  const scaleOptionsM = [20, 40, 50, 80, 100, 150, 200, 300, 400, 500, 800, 1000];
  const targetPx = 175;
  const approxM = targetPx * metersPerPx;
  const barMeters = scaleOptionsM.reduce((best, cand) =>
    Math.abs(cand - approxM) < Math.abs(best - approxM) ? cand : best
  , 100);
  const barPx = Math.max(65, Math.min(240, barMeters / metersPerPx));
  const sbX = 14;
  const sbY = 58;
  const segW = barPx / 4;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#0f172a' : '#ffffff';
    ctx.fillRect(sbX + i * segW, sbY + 2, segW, 6);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(sbX + i * segW, sbY + 2, segW, 6);
  }
  ctx.font = 'bold 10.5px sans-serif';
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('0', sbX, sbY);
  ctx.textAlign = 'center';
  ctx.fillText(String(Math.round(barMeters / 2)), sbX + barPx / 2, sbY);
  ctx.textAlign = 'left';
  ctx.fillText(`${barMeters} m`, sbX + barPx + 6, sbY + 8);
  ctx.restore();

  // Layer 7C: Top-Right rotated Compass Rose (U, S, T, B) inside top white margin
  const compX = width - 48;
  const compY = 40;
  ctx.save();
  ctx.beginPath();
  ctx.arc(compX, compY, 31, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const theta = rad;
  const rNeedle = 16;
  const rBase = 4.5;
  const perp = theta + Math.PI / 2;
  const ux = compX + Math.sin(theta) * rNeedle;
  const uy = compY - Math.cos(theta) * rNeedle;
  const sx = compX - Math.sin(theta) * rNeedle;
  const sy = compY + Math.cos(theta) * rNeedle;
  const w1x = compX + Math.sin(perp) * rBase;
  const w1y = compY - Math.cos(perp) * rBase;
  const w2x = compX - Math.sin(perp) * rBase;
  const w2y = compY + Math.cos(perp) * rBase;

  ctx.beginPath();
  ctx.moveTo(w1x, w1y);
  ctx.lineTo(w2x, w2y);
  ctx.lineTo(ux, uy);
  ctx.closePath();
  ctx.fillStyle = '#b91c1c';
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(w1x, w1y);
  ctx.lineTo(w2x, w2y);
  ctx.lineTo(sx, sy);
  ctx.closePath();
  ctx.fillStyle = '#64748b';
  ctx.fill();

  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0f172a';
  const lDist = 23.5;
  ctx.fillText('U', compX + Math.sin(theta) * lDist, compY - Math.cos(theta) * lDist);
  ctx.fillText('S', compX - Math.sin(theta) * lDist, compY + Math.cos(theta) * lDist);
  ctx.fillText('T', compX + Math.sin(perp) * lDist, compY - Math.cos(perp) * lDist);
  ctx.fillText('B', compX - Math.sin(perp) * lDist, compY + Math.cos(perp) * lDist);
  ctx.restore();

  try {
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.93),
      cogWanted,
      cogLoaded: Boolean(cogCanvas),
      esriLoaded: hasEsriBg
    };
  } catch (e) {
    console.warn('Canvas toDataURL failed for COG sketch map:', e);
    return {
      dataUrl: null,
      cogWanted,
      cogLoaded: Boolean(cogCanvas),
      esriLoaded: hasEsriBg
    };
  }
}

export async function renderBangkinangPetapahanPDF(params: BangkinangRenderParams): Promise<jsPDF> {
  const {
    doc,
    record,
    effectiveProjectTitle,
    pdfCfg,
    projectionId,
    logos,
    customLeftLogo,
    customCenterLogo,
    customRightLogo,
    signatures,
    photoBase64s,
    geoContext,
    aerialCog,
    strictAssetRender,
    onAssetWarnings
  } = params;

  const leftMargin = 24;
  const rightMargin = 186;
  const contentWidth = rightMargin - leftMargin; // 162mm
  const wideLeft = 15;
  const wideRight = 195;
  const wideWidth = wideRight - wideLeft; // 180mm

  const desaTitle = toTitleCase(record.DESA) || 'Desa';
  const displayDate = formatIndonesianDate(record.TANGGAL_PELAKSANAAN);
  const dateHeaderLine = `${desaTitle}, ${displayDate}`;
  const formattedLuas = formatLuasValue(record.LUAS);

  // Extract unique polygon vertices for Page 1 Row III.1 & Page 3 Koordinat table
  const uniquePolygonPts: [number, number][] =
    geoContext.polygonPoints && geoContext.polygonPoints.length > 1
      ? geoContext.polygonPoints.slice(0, geoContext.polygonPoints.length - 1)
      : geoContext.polygonPoints || [];

  // Default Bangkinang-Petapahan (Riau) uses AUTO_UTM (Zone 47N) unless explicitly overridden in project PDF config
  const effectiveProjId: CoordinateProjectionId = projectionId || 'AUTO_UTM';

  // Compute true polygon center point (area-weighted centroid, with vertex-average fallback) for Page 1 Row III.1
  let centerPointText = '-';
  if (uniquePolygonPts.length > 0) {
    let cx = 0;
    let cy = 0;
    if (uniquePolygonPts.length >= 3) {
      let signedArea2 = 0;
      let sumX = 0;
      let sumY = 0;
      const n = uniquePolygonPts.length;
      for (let i = 0; i < n; i++) {
        const [x0, y0] = uniquePolygonPts[i];
        const [x1, y1] = uniquePolygonPts[(i + 1) % n];
        const cross = x0 * y1 - x1 * y0;
        signedArea2 += cross;
        sumX += (x0 + x1) * cross;
        sumY += (y0 + y1) * cross;
      }
      if (Math.abs(signedArea2) > 1e-12) {
        cx = sumX / (3 * signedArea2);
        cy = sumY / (3 * signedArea2);
      } else {
        cx = uniquePolygonPts.reduce((acc, p) => acc + p[0], 0) / n;
        cy = uniquePolygonPts.reduce((acc, p) => acc + p[1], 0) / n;
      }
    } else {
      cx = uniquePolygonPts.reduce((acc, p) => acc + p[0], 0) / uniquePolygonPts.length;
      cy = uniquePolygonPts.reduce((acc, p) => acc + p[1], 0) / uniquePolygonPts.length;
    }
    centerPointText = formatProjectedXYFormal(cx, cy, effectiveProjId);
  }
  const firstCoordText = centerPointText;

  const drawFittedLogo = (
    logoObj: { dataUrl: string; ratio: number },
    boxX: number,
    boxY: number,
    maxW: number,
    maxH: number,
    align: 'left' | 'center' | 'right',
    alias: string
  ) => {
    let drawW = maxW;
    let drawH = drawW / Math.max(logoObj.ratio, 0.2);
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * logoObj.ratio;
    }
    const drawX =
      align === 'center'
        ? boxX + (maxW - drawW) / 2
        : align === 'right'
        ? boxX + (maxW - drawW)
        : boxX;
    const drawY = boxY + (maxH - drawH) / 2;
    const fmt = logoObj.dataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
    doc.addImage(logoObj.dataUrl, fmt, drawX, drawY, drawW, drawH, alias, 'FAST');
  };

  // Header on all 4 pages: 3 official logos (NO horizontal line under logos, NO footer) + right-aligned date
  const drawFormalTopHeader = () => {
    const isDefaultSI = (pdfCfg.vendorPreset || 'SURVEYOR_INDONESIA') === 'SURVEYOR_INDONESIA';

    // Left Logo (Danantara)
    if (customLeftLogo) {
      try { drawFittedLogo(customLeftLogo, 12, 6, 36, 13, 'left', 'bp_left_logo'); } catch {}
    } else if (isDefaultSI && logos.danantara) {
      try { doc.addImage(logos.danantara, 'PNG', 10, 6.5, 34, 10.5, 'bp_danantara', 'FAST'); } catch {}
    }

    // Center Logo (IDSurvey)
    if (customCenterLogo) {
      try { drawFittedLogo(customCenterLogo, 80, 6, 50, 13, 'center', 'bp_center_logo'); } catch {}
    } else if (isDefaultSI && logos.idsurvey) {
      try { doc.addImage(logos.idsurvey, 'PNG', 86, 6.5, 36, 11, 'bp_idsurvey', 'FAST'); } catch {}
    }

    // Right Logo (Surveyor Indonesia)
    if (customRightLogo) {
      try { drawFittedLogo(customRightLogo, 160, 6, 38, 13, 'right', 'bp_right_logo'); } catch {}
    } else if (isDefaultSI && logos.surveyor) {
      try { doc.addImage(logos.surveyor, 'PNG', 180, 6, 18, 13, 'bp_surveyor', 'FAST'); } catch {}
    }

    // Right-aligned date line
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(BLACK[0], BLACK[1], BLACK[2]);
    doc.text(dateHeaderLine, rightMargin, 26.5, { align: 'right' });
  };

  // Helper to draw clean bordered key-value table matching Page 1 Sections I, II, III
  const drawNumberedKVTable = (
    startY: number,
    rows: Array<{ num: string; label: string; value: string }>,
    colWidths: [number, number, number, number]
  ): number => {
    const [wNo, wLabel, wColon, wVal] = colWidths;
    let currY = startY;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.22);

    rows.forEach((row) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(0, 0, 0);

      const labelLines = doc.splitTextToSize(row.label, wLabel - 4);
      const valLines = doc.splitTextToSize(row.value || '', wVal - 4);
      const maxLines = Math.max(labelLines.length, valLines.length, 1);
      const rowH = Math.max(6.2, maxLines * 4.3 + 2.4);

      const x0 = leftMargin;
      const x1 = x0 + wNo;
      const x2 = x1 + wLabel;
      const x3 = x2 + wColon;

      doc.setFillColor(255, 255, 255);
      doc.rect(x0, currY, wNo, rowH, 'FD');
      doc.rect(x1, currY, wLabel, rowH, 'FD');
      doc.rect(x2, currY, wColon, rowH, 'FD');
      doc.rect(x3, currY, wVal, rowH, 'FD');

      const firstLineY = currY + 4.3;
      doc.text(row.num, x0 + 2.2, firstLineY);
      doc.text(labelLines, x1 + 2.0, firstLineY);
      doc.text(':', x2 + wColon / 2, firstLineY, { align: 'center' });
      // Center vertically if value has 1 line inside a multi-line label row (matching screenshot III.1)
      const valStartY =
        valLines.length === 1 && maxLines > 1
          ? currY + rowH / 2 + 1.2
          : firstLineY;
      doc.text(valLines, x3 + 2.2, valStartY);

      currY += rowH;
    });

    return currY;
  };

  // =========================================================================
  // PAGE 1: FORMULIR INVENTARISASI (SECTIONS I, II, III, IV)
  // =========================================================================
  drawFormalTopHeader();

  // Centered Title Block
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  const title1 = (pdfCfg.docTitleLine1 || 'FORMULIR INVENTARISASI').toUpperCase();
  const title2 = (pdfCfg.docTitleLine2 || 'PEMERIKSAAN RENCANA JALUR TRANSMISI TENAGA LISTRIK').toUpperCase();
  const title3 = effectiveProjectTitle.toUpperCase();

  doc.text(title1, 105, 34.5, { align: 'center' });
  doc.text(title2, 105, 39.2, { align: 'center' });
  const title3Lines = doc.splitTextToSize(title3, 174);
  doc.text(title3Lines, 105, 43.9, { align: 'center' });

  let y = 43.9 + title3Lines.length * 4.5 + 8;

  // I. DATA JARINGAN TRANSMISI
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.text('I. DATA JARINGAN TRANSMISI', leftMargin, y);
  y += 3;
  y = drawNumberedKVTable(
    y,
    [
      { num: '1.', label: 'Jaringan Transmisi', value: title3 },
      { num: '2.', label: 'Nomor Span', value: (record.SPAN || '-').trim() },
      { num: '3.', label: 'Nomor Bidang', value: (record.NOBID || '-').trim() }
    ],
    [9, 34, 5, contentWidth - 48]
  );

  y += 10;

  // II. DATA PIHAK YANG BERHAK
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.text('II. DATA PIHAK YANG BERHAK', leftMargin, y);
  y += 3;
  y = drawNumberedKVTable(
    y,
    [
      { num: '1.', label: 'Status kepemilikan', value: (record.STATUS_KEPEMILIKAN || 'PEMILIK DIKETAHUI').toUpperCase() },
      { num: '2.', label: 'Nama Pemilik:', value: (record.NAMA || '-').toUpperCase() },
      { num: '3.', label: 'Pekerjaan:', value: (record.PEKERJAAN || '-').toUpperCase() },
      { num: '4.', label: 'Nomor Identitas:', value: (record.NIK || '-').trim() }
    ],
    [9, 34, 5, contentWidth - 48]
  );

  y += 10;

  // III. DATA BIDANG TANAH
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.text('III. DATA BIDANG TANAH', leftMargin, y);
  y += 3;
  y = drawNumberedKVTable(
    y,
    [
      { num: '1.', label: 'Koordinat Universal\nTransverse Mercator', value: firstCoordText },
      { num: '2.', label: 'RT/RW-Desa/Kelurahan', value: (record.DESA || '-').toUpperCase() },
      { num: '3.', label: 'Kecamatan', value: (record.KECAMATAN || '-').toUpperCase() },
      { num: '4.', label: 'Kabupaten/Kota', value: (record.KABUPATEN || '-').toUpperCase() },
      { num: '5.', label: 'Jenis Bukti\nPenguasaan/Kepemilikan', value: (record.JENIS_ALAS_HAK || '-').toUpperCase() },
      { num: '6.', label: 'Penutup Lahan:', value: (record.PENUTUP_LAHAN || '-').toUpperCase() }
    ],
    [9, 44, 5, contentWidth - 58]
  );

  y += 10;

  // IV. DATA TANAH DAN BANGUNAN
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.text('IV. DATA TANAH DAN BANGUNAN', leftMargin, y);
  y += 3;

  const w4No = 10;
  const w4Uraian = 42;
  const w4Luas = 36;
  const w4Ket = contentWidth - w4No - w4Uraian - w4Luas;

  // Blue header row
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.22);
  doc.setFillColor(BLUE_HEADER[0], BLUE_HEADER[1], BLUE_HEADER[2]);
  doc.rect(leftMargin, y, w4No, 6.2, 'FD');
  doc.rect(leftMargin + w4No, y, w4Uraian, 6.2, 'FD');
  doc.rect(leftMargin + w4No + w4Uraian, y, w4Luas, 6.2, 'FD');
  doc.rect(leftMargin + w4No + w4Uraian + w4Luas, y, w4Ket, 6.2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(0, 0, 0);
  doc.text('No', leftMargin + w4No / 2, y + 4.3, { align: 'center' });
  doc.text('Uraian', leftMargin + w4No + w4Uraian / 2, y + 4.3, { align: 'center' });
  doc.text('Luas (m²)', leftMargin + w4No + w4Uraian + w4Luas / 2, y + 4.3, { align: 'center' });
  doc.text('Keterangan', leftMargin + w4No + w4Uraian + w4Luas + w4Ket / 2, y + 4.3, { align: 'center' });
  y += 6.2;

  const populatedBuildings = (record.buildings || []).filter(isBuildingSlotOccupied);
  const section4Rows: Array<{ no: string; uraian: string; luas: string; ket: string }> = [
    {
      no: '1.',
      uraian: 'Luas Tanah',
      luas: formattedLuas ? `${formattedLuas} M²` : '',
      ket: ''
    }
  ];

  if (populatedBuildings.length === 0) {
    section4Rows.push({ no: '2.', uraian: 'Luas Bangunan', luas: '', ket: '' });
  } else {
    populatedBuildings.forEach((b, idx) => {
      const bLuas = formatLuasValue(b.luas);
      const ketParts = [b.bentuk, b.jenis].map(s => String(s || '').trim()).filter(Boolean);
      section4Rows.push({
        no: `${idx + 2}.`,
        uraian: idx === 0 ? 'Luas Bangunan' : `Luas Bangunan ${idx + 1}`,
        luas: bLuas ? `${bLuas} M²` : '',
        ket: ketParts.join(' - ').toUpperCase()
      });
    });
  }
  section4Rows.push({ no: 'dst', uraian: '', luas: '', ket: '' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  section4Rows.forEach((r) => {
    const ketLines = doc.splitTextToSize(r.ket || '', w4Ket - 4);
    const rowH = Math.max(6.2, ketLines.length * 4.2 + 2.0);
    doc.setFillColor(255, 255, 255);
    doc.rect(leftMargin, y, w4No, rowH, 'FD');
    doc.rect(leftMargin + w4No, y, w4Uraian, rowH, 'FD');
    doc.rect(leftMargin + w4No + w4Uraian, y, w4Luas, rowH, 'FD');
    doc.rect(leftMargin + w4No + w4Uraian + w4Luas, y, w4Ket, rowH, 'FD');

    doc.text(r.no, leftMargin + w4No / 2, y + 4.3, { align: 'center' });
    doc.text(r.uraian, leftMargin + w4No + 2.2, y + 4.3);
    if (r.luas) {
      doc.text(r.luas, leftMargin + w4No + w4Uraian + w4Luas / 2, y + 4.3, { align: 'center' });
    }
    if (r.ket) {
      doc.text(ketLines, leftMargin + w4No + w4Uraian + w4Luas + 2.2, y + 4.3);
    }
    y += rowH;
  });

  // =========================================================================
  // PAGE 2: V. DATA TANAMAN + PERNYATAAN + TANDA TANGAN + KEPALA DESA
  // =========================================================================
  doc.addPage();
  drawFormalTopHeader();

  let y2 = 34.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(0, 0, 0);
  doc.text('V. DATA TANAMAN', wideLeft, y2);
  y2 += 3.5;

  // 7-column multi-tier table (sum = 180mm)
  const pCols = {
    no: 10,
    jenis: 64,
    prod: 18,
    tprod: 20,
    kecil: 20,
    sedang: 22,
    besar: 26
  };

  const drawPlantTableHeader = (startY: number): number => {
    const h1 = 5.5;
    const h2 = 5.5;
    const h3 = 9.0;
    const totalH = h1 + h2 + h3;

    const xNo = wideLeft;
    const xJenis = xNo + pCols.no;
    const xProd = xJenis + pCols.jenis;
    const xTProd = xProd + pCols.prod;
    const xKecil = xTProd + pCols.tprod;
    const xSedang = xKecil + pCols.kecil;
    const xBesar = xSedang + pCols.sedang;

    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.22);
    doc.setFillColor(BLUE_HEADER[0], BLUE_HEADER[1], BLUE_HEADER[2]);

    // Merged No. and Jenis Tanaman columns
    doc.rect(xNo, startY, pCols.no, totalH, 'FD');
    doc.rect(xJenis, startY, pCols.jenis, totalH, 'FD');

    // Tier 1: Jenis Tanaman spanning 5 count columns
    doc.rect(xProd, startY, pCols.prod + pCols.tprod + pCols.kecil + pCols.sedang + pCols.besar, h1, 'FD');

    // Tier 2: Tanaman Buah (2 cols) | Tanaman Keras (3 cols)
    doc.rect(xProd, startY + h1, pCols.prod + pCols.tprod, h2, 'FD');
    doc.rect(xKecil, startY + h1, pCols.kecil + pCols.sedang + pCols.besar, h2, 'FD');

    // Tier 3: Produktif | Tidak Produktif | Kecil | Sedang | Besar
    doc.rect(xProd, startY + h1 + h2, pCols.prod, h3, 'FD');
    doc.rect(xTProd, startY + h1 + h2, pCols.tprod, h3, 'FD');
    doc.rect(xKecil, startY + h1 + h2, pCols.kecil, h3, 'FD');
    doc.rect(xSedang, startY + h1 + h2, pCols.sedang, h3, 'FD');
    doc.rect(xBesar, startY + h1 + h2, pCols.besar, h3, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(0, 0, 0);
    doc.text('No.', xNo + pCols.no / 2, startY + totalH / 2 + 1, { align: 'center' });
    doc.text('Jenis Tanaman', xJenis + pCols.jenis / 2, startY + totalH / 2 + 1, { align: 'center' });
    doc.text('Jenis Tanaman', xProd + (pCols.prod + pCols.tprod + pCols.kecil + pCols.sedang + pCols.besar) / 2, startY + 3.9, { align: 'center' });
    doc.text('Tanaman Buah', xProd + (pCols.prod + pCols.tprod) / 2, startY + h1 + 3.9, { align: 'center' });
    doc.text('Tanaman Keras', xKecil + (pCols.kecil + pCols.sedang + pCols.besar) / 2, startY + h1 + 3.9, { align: 'center' });

    doc.setFontSize(8.3);
    doc.text('Produktif', xProd + pCols.prod / 2, startY + h1 + h2 + 4.3, { align: 'center' });
    doc.text(['Tidak', 'Produktif'], xTProd + pCols.tprod / 2, startY + h1 + h2 + 3.8, { align: 'center' });
    doc.text('Kecil', xKecil + pCols.kecil / 2, startY + h1 + h2 + 4.3, { align: 'center' });
    doc.text('Sedang', xSedang + pCols.sedang / 2, startY + h1 + h2 + 4.3, { align: 'center' });
    doc.text('Besar', xBesar + pCols.besar / 2, startY + h1 + h2 + 4.3, { align: 'center' });

    return startY + totalH;
  };

  y2 = drawPlantTableHeader(y2);

  const populatedPlants = (record.plants || []).filter(isPlantSlotOccupied);
  const cleanNum = (v?: string | null) => {
    const s = String(v || '').trim();
    if (!s || s === '0' || s === '-') return '';
    return s;
  };

  const plantRowsToDraw =
    populatedPlants.length > 0
      ? populatedPlants
      : [
          { jenis: '', sudah_menghasilkan: '', belum_menghasilkan: '', kecil: '', sedang: '', besar: '', keterangan: '' },
          { jenis: '', sudah_menghasilkan: '', belum_menghasilkan: '', kecil: '', sedang: '', besar: '', keterangan: '' }
        ];

  plantRowsToDraw.forEach((p, idx) => {
    const displayName = [String(p.jenis || '').trim(), String(p.keterangan || '').trim()]
      .filter(Boolean)
      .join('/')
      .toUpperCase();

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    const nameLines = doc.splitTextToSize(displayName, pCols.jenis - 3.5);
    const rowH = Math.max(5.8, nameLines.length * 4.0 + 1.8);

    // Paginate cleanly if plant list gets very long
    if (y2 + rowH > 265) {
      doc.addPage();
      drawFormalTopHeader();
      y2 = 34.5;
      y2 = drawPlantTableHeader(y2);
    }

    const xNo = wideLeft;
    const xJenis = xNo + pCols.no;
    const xProd = xJenis + pCols.jenis;
    const xTProd = xProd + pCols.prod;
    const xKecil = xTProd + pCols.tprod;
    const xSedang = xKecil + pCols.kecil;
    const xBesar = xSedang + pCols.sedang;

    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.22);
    doc.setFillColor(255, 255, 255);
    doc.rect(xNo, y2, pCols.no, rowH, 'FD');
    doc.rect(xJenis, y2, pCols.jenis, rowH, 'FD');
    doc.rect(xProd, y2, pCols.prod, rowH, 'FD');
    doc.rect(xTProd, y2, pCols.tprod, rowH, 'FD');
    doc.rect(xKecil, y2, pCols.kecil, rowH, 'FD');
    doc.rect(xSedang, y2, pCols.sedang, rowH, 'FD');
    doc.rect(xBesar, y2, pCols.besar, rowH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.text(`${idx + 1}.`, xNo + 2.2, y2 + 4.1);
    doc.setFont('helvetica', 'normal');
    if (displayName) doc.text(nameLines, xJenis + 2.0, y2 + 4.1);

    const vProd = cleanNum(p.sudah_menghasilkan);
    const vTProd = cleanNum(p.belum_menghasilkan);
    const vKecil = cleanNum(p.kecil);
    const vSedang = cleanNum(p.sedang);
    const vBesar = cleanNum(p.besar);

    if (vProd) doc.text(vProd, xProd + pCols.prod / 2, y2 + 4.1, { align: 'center' });
    if (vTProd) doc.text(vTProd, xTProd + pCols.tprod / 2, y2 + 4.1, { align: 'center' });
    if (vKecil) doc.text(vKecil, xKecil + pCols.kecil / 2, y2 + 4.1, { align: 'center' });
    if (vSedang) doc.text(vSedang, xSedang + pCols.sedang / 2, y2 + 4.1, { align: 'center' });
    if (vBesar) doc.text(vBesar, xBesar + pCols.besar / 2, y2 + 4.1, { align: 'center' });

    y2 += rowH;
  });

  // Check if signature + Kades block fits on current page (~110mm needed)
  if (y2 + 108 > 282) {
    doc.addPage();
    drawFormalTopHeader();
    y2 = 34;
  } else {
    y2 += 7;
  }

  // Statement paragraph
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(0, 0, 0);
  const statementText =
    'Yang bertanda tangan di bawah ini, menyatakan bahwa secara bersama-sama telah melakukan inventarisasi dengan hasil yang sesuai dengan di lapangan dan tidak akan mengubah hasil inventarisasi ini sampai proses Kompensasi selesai.';
  const stmtLines = doc.splitTextToSize(statementText, contentWidth);
  doc.text(stmtLines, leftMargin, y2);
  y2 += stmtLines.length * 4.5 + 6;

  // Signature Table (3 groups: Tim Inventarisasi | Pemilik [merged tall] | Para Saksi)
  const sCols = {
    timNama: 37,
    timTtd: 27,
    pemilik: 59,
    saksiNama: 32,
    saksiTtd: 25
  };
  const sX0 = wideLeft;
  const sX1 = sX0 + sCols.timNama;
  const sX2 = sX1 + sCols.timTtd;
  const sX3 = sX2 + sCols.pemilik;
  const sX4 = sX3 + sCols.saksiNama;

  const sh1 = 5.5;
  const sh2 = 9.0;
  const sigRowH = 22;

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.22);
  doc.setFillColor(BLUE_HEADER[0], BLUE_HEADER[1], BLUE_HEADER[2]);

  // Header tier 1 & 2
  doc.rect(sX0, y2, sCols.timNama + sCols.timTtd, sh1, 'FD');
  doc.rect(sX2, y2, sCols.pemilik, sh1 + sh2, 'FD'); // Merged Pemilik header
  doc.rect(sX3, y2, sCols.saksiNama + sCols.saksiTtd, sh1, 'FD');

  doc.rect(sX0, y2 + sh1, sCols.timNama, sh2, 'FD');
  doc.rect(sX1, y2 + sh1, sCols.timTtd, sh2, 'FD');
  doc.rect(sX3, y2 + sh1, sCols.saksiNama, sh2, 'FD');
  doc.rect(sX4, y2 + sh1, sCols.saksiTtd, sh2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(0, 0, 0);
  doc.text('Tim Inventarisasi', sX0 + (sCols.timNama + sCols.timTtd) / 2, y2 + 3.9, { align: 'center' });
  doc.text('Pemilik', sX2 + sCols.pemilik / 2, y2 + (sh1 + sh2) / 2 + 1, { align: 'center' });
  doc.text('Para Saksi', sX3 + (sCols.saksiNama + sCols.saksiTtd) / 2, y2 + 3.9, { align: 'center' });

  doc.setFontSize(8.5);
  doc.text('Nama dan Jabatan', sX0 + sCols.timNama / 2, y2 + sh1 + 4.8, { align: 'center' });
  doc.text(['Tanda', 'Tangan'], sX1 + sCols.timTtd / 2, y2 + sh1 + 3.8, { align: 'center' });
  doc.text('Nama', sX3 + sCols.saksiNama / 2, y2 + sh1 + 4.8, { align: 'center' });
  doc.text(['Tanda', 'Tangan'], sX4 + sCols.saksiTtd / 2, y2 + sh1 + 3.8, { align: 'center' });

  const bodyY = y2 + sh1 + sh2;

  // Body cells (2 rows on left & right, 1 tall merged center Pemilik cell!)
  doc.setFillColor(255, 255, 255);
  doc.rect(sX0, bodyY, sCols.timNama, sigRowH, 'FD');
  doc.rect(sX1, bodyY, sCols.timTtd, sigRowH, 'FD');
  doc.rect(sX0, bodyY + sigRowH, sCols.timNama, sigRowH, 'FD');
  doc.rect(sX1, bodyY + sigRowH, sCols.timTtd, sigRowH, 'FD');

  // Tall center Pemilik cell
  doc.rect(sX2, bodyY, sCols.pemilik, sigRowH * 2, 'FD');

  doc.rect(sX3, bodyY, sCols.saksiNama, sigRowH, 'FD');
  doc.rect(sX4, bodyY, sCols.saksiTtd, sigRowH, 'FD');
  doc.rect(sX3, bodyY + sigRowH, sCols.saksiNama, sigRowH, 'FD');
  doc.rect(sX4, bodyY + sigRowH, sCols.saksiTtd, sigRowH, 'FD');

  const drawSigSafe = (dataUrl: string, x: number, yPos: number, w: number, h: number) => {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) return;
    try {
      const fmt = dataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(dataUrl, fmt, x, yPos, w, h, undefined, 'FAST');
    } catch {}
  };

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(0, 0, 0);

  const drawLeftCellLines = (
    text: string,
    cellX: number,
    cellY: number,
    maxW: number,
    maxH: number
  ) => {
    const clean = sanitizePdfText(text);
    if (!clean) return;
    let fontSize = 8.6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(0, 0, 0);

    let lines: string[] = doc.splitTextToSize(clean, maxW);
    const fitsAll = (ls: string[], fSize: number) => {
      const lh = fSize * 0.44;
      const hOk = ls.length * lh <= maxH;
      const wOk = ls.every((l) => doc.getTextWidth(l) <= maxW + 0.2);
      return hOk && wOk;
    };

    while (fontSize > 6.4 && !fitsAll(lines, fontSize)) {
      fontSize = Math.max(6.4, Math.round((fontSize - 0.3) * 10) / 10);
      doc.setFontSize(fontSize);
      lines = doc.splitTextToSize(clean, maxW);
    }

    const lineH = Math.max(3.1, fontSize * 0.44);
    const maxLines = Math.max(1, Math.floor(maxH / lineH));
    lines.slice(0, maxLines).forEach((line, idx) => {
      let safeLine = line;
      while (safeLine.length > 1 && doc.getTextWidth(safeLine) > maxW + 0.2) {
        safeLine = safeLine.slice(0, -1);
      }
      doc.text(safeLine, cellX, cellY + idx * lineH, { align: 'left' });
    });
  };

  // Tim 1 & 2 names (rata kiri & aman di dalam kotak)
  const tim1Clean = sanitizePdfText(record.nama_tim_1);
  const tim2Clean = sanitizePdfText(record.nama_tim_2);
  drawLeftCellLines(tim1Clean ? `1. ${tim1Clean}` : '1.', sX0 + 2, bodyY + 4.5, sCols.timNama - 4, sigRowH - 6);
  drawLeftCellLines(tim2Clean ? `2. ${tim2Clean}` : '2.', sX0 + 2, bodyY + sigRowH + 4.5, sCols.timNama - 4, sigRowH - 6);

  // Saksi 1 & 2 names (rata kiri & aman di dalam kotak)
  const saksi1Clean = sanitizePdfText(record.NAMA_SAKSI_1);
  const saksi2Clean = sanitizePdfText(record.NAMA_SAKSI_2);
  drawLeftCellLines(saksi1Clean ? `1. ${saksi1Clean}` : '1.', sX3 + 2, bodyY + 4.5, sCols.saksiNama - 4, sigRowH - 6);
  drawLeftCellLines(saksi2Clean ? `2. ${saksi2Clean}` : '2.', sX3 + 2, bodyY + sigRowH + 4.5, sCols.saksiNama - 4, sigRowH - 6);

  // Dotted lines inside Tanda Tangan cells (Tim & Saksi)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.text('........................', sX1 + sCols.timTtd / 2, bodyY + sigRowH - 1.5, { align: 'center' });
  doc.text('........................', sX1 + sCols.timTtd / 2, bodyY + sigRowH * 2 - 1.5, { align: 'center' });
  doc.text('......................', sX4 + sCols.saksiTtd / 2, bodyY + sigRowH - 1.5, { align: 'center' });
  doc.text('......................', sX4 + sCols.saksiTtd / 2, bodyY + sigRowH * 2 - 1.5, { align: 'center' });

  // Pemilik / Penerima Kompensasi — RATA TENGAH di dalam kotak Pemilik
  const pemilikSanitized = sanitizePdfText(record.NAMA).toUpperCase();
  const pemilikRaw = pemilikSanitized && pemilikSanitized !== '-' ? pemilikSanitized : '';
  const pemilikCenterX = sX2 + sCols.pemilik / 2;
  let pemilikNameBlockH = 5.5;
  if (pemilikRaw) {
    const pemilikMaxW = sCols.pemilik - 8;
    let pFontSize = 8.8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(pFontSize);
    let pemilikLines: string[] = doc.splitTextToSize(pemilikRaw, pemilikMaxW);
    while (
      pFontSize > 6.6 &&
      (pemilikLines.length > 2 || pemilikLines.some((l) => doc.getTextWidth(l) > pemilikMaxW + 0.2))
    ) {
      pFontSize = Math.max(6.6, Math.round((pFontSize - 0.3) * 10) / 10);
      doc.setFontSize(pFontSize);
      pemilikLines = doc.splitTextToSize(pemilikRaw, pemilikMaxW);
    }
    if (pemilikLines.length > 3) {
      pemilikLines = pemilikLines.slice(0, 3);
    }
    const pLineH = pFontSize >= 8.0 ? 3.8 : 3.3;
    pemilikNameBlockH = pemilikLines.length * pLineH + 3.5;
    const firstLineY = bodyY + sigRowH * 2 - 2.2 - (pemilikLines.length - 1) * pLineH;
    pemilikLines.forEach((line, idx) => {
      doc.text(line, pemilikCenterX, firstLineY + idx * pLineH, { align: 'center' });
    });
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.text('........................', pemilikCenterX, bodyY + sigRowH * 2 - 1.5, { align: 'center' });
  }

  // Draw digital signatures if available
  drawSigSafe(signatures.tim1, sX1 + 2, bodyY + 2, sCols.timTtd - 4, sigRowH - 5.5);
  drawSigSafe(signatures.tim2, sX1 + 2, bodyY + sigRowH + 2, sCols.timTtd - 4, sigRowH - 5.5);
  drawSigSafe(signatures.pemilik, sX2 + 12, bodyY + 4, sCols.pemilik - 24, Math.max(12, sigRowH * 2 - pemilikNameBlockH - 6));
  drawSigSafe(signatures.saksi1, sX4 + 2, bodyY + 2, sCols.saksiTtd - 4, sigRowH - 5.5);
  drawSigSafe(signatures.saksi2, sX4 + 2, bodyY + sigRowH + 2, sCols.saksiTtd - 4, sigRowH - 5.5);

  // Mengetahui Kepala Desa centered block
  const kadesY = bodyY + sigRowH * 2 + 15;
  const kepalaTitle =
    String(record.STATUS_KEPALA || '').trim().toUpperCase() === 'LURAH'
      ? 'Lurah'
      : 'Kepala Desa';

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text(dateHeaderLine, 105, kadesY, { align: 'center' });
  doc.text('Mengetahui,', 105, kadesY + 6.5, { align: 'center' });
  doc.text(`${kepalaTitle} ${desaTitle}`, 105, kadesY + 13, { align: 'center' });

  if (signatures.capDesa) {
    drawSigSafe(signatures.capDesa, 82, kadesY + 15, 22, 22);
  }
  if (signatures.kades) {
    drawSigSafe(signatures.kades, 92, kadesY + 16, 28, 18);
  }
  const kadesClean = sanitizePdfText(record.NAMA_KADES).toUpperCase();
  if (kadesClean && kadesClean !== '-') {
    let kFont = 9.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(kFont);
    let kLines: string[] = doc.splitTextToSize(kadesClean, 72);
    while (kFont > 7.2 && kLines.length > 2) {
      kFont = Math.max(7.2, Math.round((kFont - 0.3) * 10) / 10);
      doc.setFontSize(kFont);
      kLines = doc.splitTextToSize(kadesClean, 72);
    }
    kLines.forEach((line, idx) => {
      doc.text(line, 105, kadesY + 38 + idx * 4.0, { align: 'center' });
    });
  }

  // =========================================================================
  // PAGE 3: SITUASI DAN DENAH BIDANG TANAH + KOORDINAT + BATAS-BATAS TANAH
  // =========================================================================
  doc.addPage();
  drawFormalTopHeader();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text('SITUASI DAN DENAH BIDANG TANAH UNTUK KOMPENSASI ROW', 105, 34, { align: 'center' });

  // Large Map Box
  const mapX = leftMargin;
  const mapY = 38.5;
  const mapW = contentWidth; // 162mm
  const mapH = 98;

  const mapResult = await renderCogSketchMapCanvas(record, geoContext, aerialCog);
  const mapDataUrl = mapResult.dataUrl;
  const cogWarnings: string[] = [];
  if (mapResult.cogWanted && !mapResult.cogLoaded) {
    cogWarnings.push('Citra Foto Udara COG gagal/lambat dimuat (timeout koneksi)');
  } else if (!mapDataUrl && geoContext.polygonPoints.length > 0) {
    cogWarnings.push('Denah sketsa bidang gagal dirender ke canvas');
  }
  if (cogWarnings.length > 0) {
    onAssetWarnings?.(cogWarnings);
    if (strictAssetRender && mapResult.cogWanted && !mapResult.cogLoaded) {
      throw new Error(
        'Citra Foto Udara COG gagal dimuat (sinyal lambat/terputus). Upload ke Drive dibatalkan otomatis agar PDF tidak bolong — gunakan "Ajukan Cetak ke Admin Kantor".'
      );
    }
  }
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  doc.setFillColor(255, 255, 255);
  doc.rect(mapX, mapY, mapW, mapH, 'FD');

  if (mapDataUrl) {
    try {
      doc.addImage(mapDataUrl, 'JPEG', mapX + 0.3, mapY + 0.3, mapW - 0.6, mapH - 0.6, 'bp_p3_map', 'FAST');
    } catch {}
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Denah situasi bidang tanah belum tersedia (GeoJSON belum cocok)', 105, mapY + mapH / 2, { align: 'center' });
  }
  // Crisp outer border over map
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  doc.rect(mapX, mapY, mapW, mapH, 'D');

  let y3 = mapY + mapH + 9;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(0, 0, 0);
  doc.text('SITUASI MENGGAMBARKAN KONDISI SEMPADAN DAN BIDANG TANAH', 105, y3, { align: 'center' });

  y3 += 8.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.text('Koordinat Bidang Tanah', leftMargin, y3);
  y3 += 3;

  // Build Coordinate Rows (Nama Pemilik, Luas Bidang, Koordinat A..D + blank row or all vertices up to 10)
  const coordRows: Array<{ label: string; value: string }> = [
    { label: 'Nama Pemilik', value: (record.NAMA || '-').toUpperCase() },
    { label: 'Luas Bidang', value: formattedLuas ? `${formattedLuas} M²` : '-' }
  ];

  const maxCoordRows = 10;
  if (uniquePolygonPts.length <= 4) {
    for (let i = 0; i < 4; i++) {
      const pt = uniquePolygonPts[i];
      coordRows.push({
        label: `Koordinat ${vertexIndexToLetter(i)}`,
        value: pt ? formatProjectedXYFormal(pt[0], pt[1], effectiveProjId) : ''
      });
    }
    coordRows.push({ label: 'Koordinat __________', value: '' });
  } else {
    const countToShow = Math.min(uniquePolygonPts.length, maxCoordRows);
    for (let i = 0; i < countToShow; i++) {
      const pt = uniquePolygonPts[i];
      coordRows.push({
        label: `Koordinat ${vertexIndexToLetter(i)}`,
        value: formatProjectedXYFormal(pt[0], pt[1], effectiveProjId)
      });
    }
  }

  const drawSimple3ColTable = (
    startY: number,
    rows: Array<{ label: string; value: string }>,
    rowH: number
  ): number => {
    const c1 = 48;
    const c2 = 5;
    const c3 = contentWidth - c1 - c2;
    let cy = startY;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.22);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(0, 0, 0);

    rows.forEach((r) => {
      doc.setFillColor(255, 255, 255);
      doc.rect(leftMargin, cy, c1, rowH, 'FD');
      doc.rect(leftMargin + c1, cy, c2, rowH, 'FD');
      doc.rect(leftMargin + c1 + c2, cy, c3, rowH, 'FD');

      const textY = cy + rowH * 0.68;
      doc.text(r.label, leftMargin + 2.2, textY);
      doc.text(':', leftMargin + c1 + c2 / 2, textY, { align: 'center' });
      doc.text(r.value || '', leftMargin + c1 + c2 + 2.2, textY);
      cy += rowH;
    });
    return cy;
  };

  const coordRowH = coordRows.length > 8 ? 5.2 : 5.8;
  y3 = drawSimple3ColTable(y3, coordRows, coordRowH);

  y3 += 9;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(0, 0, 0);
  doc.text('Batas-batas Tanah', leftMargin, y3);
  y3 += 3;

  drawSimple3ColTable(
    y3,
    [
      { label: 'Utara Berbatas Dengan', value: (record.BATAS_UTARA || '').toUpperCase() },
      { label: 'Selatan Berbatas Dengan', value: (record.BATAS_SELATAN || '').toUpperCase() },
      { label: 'Timur Berbatas Dengan', value: (record.BATAS_TIMUR || '').toUpperCase() },
      { label: 'Barat Berbatas Dengan', value: (record.BATAS_BARAT || '').toUpperCase() }
    ],
    5.8
  );

  // =========================================================================
  // PAGE 4: DOKUMENTASI SITUASI BIDANG TANAH (2x2 BORDERED TABLE, NO CAPTIONS)
  // =========================================================================
  doc.addPage();
  drawFormalTopHeader();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text('DOKUMENTASI SITUASI BIDANG TANAH', 105, 34, { align: 'center' });

  // Compact borderless metadata block matching Page 4 screenshot
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  const metaX = 27;
  const metaColonX = 56;
  const metaValX = 60;
  let metaY = 42;
  const metaRows = [
    { label: 'Nama Pemilik', value: (record.NAMA || '-').toUpperCase() },
    { label: 'Span', value: (record.SPAN || '-').trim() },
    { label: 'Persil', value: (record.NOBID || '-').trim() }
  ];
  metaRows.forEach((m) => {
    doc.text(m.label, metaX, metaY);
    doc.text(':', metaColonX, metaY);
    doc.text(m.value, metaValX, metaY);
    metaY += 4.7;
  });

  // 2x2 Bordered Table (exact Word 2x2 table look, zero captions, wide clean frame)
  const gridX = 12;
  const gridY = 60;
  const gridW = 186;
  const gridH = 136;
  const cellW = gridW / 2; // 93mm
  const cellH = gridH / 2; // 68mm
  const pad = 1.8;

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.25);

  for (let i = 0; i < 4; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const cx = gridX + col * cellW;
    const cy = gridY + row * cellH;

    doc.setFillColor(255, 255, 255);
    doc.rect(cx, cy, cellW, cellH, 'FD');

    const imgData = photoBase64s[i];
    if (imgData && imgData.startsWith('data:image/')) {
      try {
        doc.addImage(imgData, 'JPEG', cx + pad, cy + pad, cellW - pad * 2, cellH - pad * 2, undefined, 'FAST');
      } catch (err) {
        console.warn(`Gagal menempel Foto ${i + 1} di halaman 4:`, err);
      }
    } else {
      // Subtle clean placeholder when photo slot is still empty
      doc.setFillColor(248, 250, 252);
      doc.rect(cx + pad, cy + pad, cellW - pad * 2, cellH - pad * 2, 'F');
    }
  }

  return doc;
}
