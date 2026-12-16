/**
 * Modular Indonesian e-KTP OCR Engine & Google Drive Streaming Helper.
 *
 * Currently runs 100% locally in the browser using Tesseract.js with:
 *  - Blue-background e-KTP suppression (Red-channel weighted grayscale + contrast stretch)
 *  - User-controlled 90° rotation before recognition
 *  - PDF first-page rasterization via pdfjs-dist (supports JPG, PNG, WebP, and PDF KTPs)
 *  - Indonesian e-KTP structured field parser + Dukcapil 16-digit NIK -> DOB/Gender cross-verification
 *
 * Designed modularly (`engine: 'tesseract' | 'gemini'`) so a future Gemini/OpenRouter endpoint
 * can be plugged in without changing UI components.
 */

import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { isHeicFile, normalizeHeicFileIfNeeded } from './heicConverter';

// Ensure pdf.js worker is initialized for PDF KTP previews & OCR
if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
}

export type KtpOcrEngine = 'tesseract' | 'gemini';

export interface KtpParsedFields {
  NIK: string;
  NAMA: string;
  TTL: string;
  JENIS_KELAMIN: '' | 'Laki-laki' | 'Perempuan';
  PEKERJAAN: string;
  ALAMAT_KTP_BARIS_1: string; // Alamat + RT/RW
  ALAMAT_KTP_BARIS_2: string; // Desa / Kelurahan
  ALAMAT_KTP_BARIS_3: string; // Kecamatan
  ALAMAT_KTP_BARIS_4: string; // Kabupaten & Provinsi
}

export interface KtpOcrResult {
  engine: KtpOcrEngine;
  fields: KtpParsedFields;
  rawText: string;
  confidence: number; // 0..100
  durationMs: number;
  detectedFieldCount: number;
  nikVerified: boolean;
}

export interface KtpOcrProgress {
  status: string;
  progress: number; // 0..100
}

export interface DriveFilePreviewResult {
  imageUrl: string; // Object URL or Data URL ready for <img> & OCR
  isPdf: boolean;
  mimeType: string;
  shouldRevoke: boolean;
}

/**
 * Daftar 88 Jenis Pekerjaan Baku Resmi Dukcapil / Kemendagri (e-KTP Indonesia).
 */
export const DUKCAPIL_PEKERJAAN_LIST: readonly string[] = [
  'BELUM/TIDAK BEKERJA',
  'MENGURUS RUMAH TANGGA',
  'PELAJAR/MAHASISWA',
  'PENSIUNAN',
  'PEGAWAI NEGERI SIPIL',
  'TENTARA NASIONAL INDONESIA',
  'KEPOLISIAN RI',
  'PERDAGANGAN',
  'PETANI/PEKEBUN',
  'PETERNAK',
  'NELAYAN/PERIKANAN',
  'INDUSTRI',
  'KONSTRUKSI',
  'TRANSPORTASI',
  'KARYAWAN SWASTA',
  'KARYAWAN BUMN',
  'KARYAWAN BUMD',
  'KARYAWAN HONORER',
  'BURUH HARIAN LEPAS',
  'BURUH TANI/PERKEBUNAN',
  'BURUH NELAYAN/PERIKANAN',
  'BURUH PETERNAKAN',
  'PEMBANTU RUMAH TANGGA',
  'TUKANG CUKUR',
  'TUKANG LISTRIK',
  'TUKANG BATU',
  'TUKANG KAYU',
  'TUKANG SOL SEPATU',
  'TUKANG LAS/PANDAI BESI',
  'TUKANG JAHIT',
  'TUKANG GIGI',
  'PENATA RIAS',
  'PENATA BUSANA',
  'PENATA RAMBUT',
  'MEKANIK',
  'SENIMAN',
  'TABIB',
  'PARAJI',
  'PERANCANG BUSANA',
  'PENTERJEMAH',
  'IMAM MASJID',
  'PENDETA',
  'PASTOR',
  'WARTAWAN',
  'USTADZ/MUBALIGH',
  'JURU MASAK',
  'PROMOTOR ACARA',
  'ANGGOTA DPR-RI',
  'ANGGOTA DPD',
  'ANGGOTA BPK',
  'PRESIDEN',
  'WAKIL PRESIDEN',
  'ANGGOTA MAHKAMAH KONSTITUSI',
  'ANGGOTA KABINET/KEMENTERIAN',
  'DUTA BESAR',
  'GUBERNUR',
  'WAKIL GUBERNUR',
  'BUPATI',
  'WAKIL BUPATI',
  'WALIKOTA',
  'WAKIL WALIKOTA',
  'ANGGOTA DPRD PROVINSI',
  'ANGGOTA DPRD KABUPATEN/KOTA',
  'DOSEN',
  'GURU',
  'PILOT',
  'PENGACARA',
  'NOTARIS',
  'ARSITEK',
  'AKUNTAN',
  'KONSULTAN',
  'DOKTER',
  'BIDAN',
  'PERAWAT',
  'APOTEKER',
  'PSIKIATER/PSIKOLOG',
  'PENYIAR TELEVISI',
  'PENYIAR RADIO',
  'PELAUT',
  'PENELITI',
  'SOPIR',
  'PIALANG',
  'PARANORMAL',
  'PEDAGANG',
  'PERANGKAT DESA',
  'KEPALA DESA',
  'BIARAWATI',
  'WIRASWASTA',
  'LAINNYA'
] as const;

const INDONESIAN_PROVINCES: readonly string[] = [
  'ACEH', 'SUMATERA UTARA', 'SUMATERA BARAT', 'RIAU', 'KEPULAUAN RIAU', 'JAMBI',
  'SUMATERA SELATAN', 'KEPULAUAN BANGKA BELITUNG', 'BENGKULU', 'LAMPUNG',
  'DKI JAKARTA', 'JAWA BARAT', 'BANTEN', 'JAWA TENGAH', 'DI YOGYAKARTA', 'JAWA TIMUR',
  'BALI', 'NUSA TENGGARA BARAT', 'NUSA TENGGARA TIMUR',
  'KALIMANTAN BARAT', 'KALIMANTAN TENGAH', 'KALIMANTAN SELATAN', 'KALIMANTAN TIMUR', 'KALIMANTAN UTARA',
  'SULAWESI UTARA', 'GORONTALO', 'SULAWESI TENGAH', 'SULAWESI BARAT', 'SULAWESI SELATAN', 'SULAWESI TENGGARA',
  'MALUKU', 'MALUKU UTARA', 'PAPUA', 'PAPUA BARAT', 'PAPUA SELATAN', 'PAPUA TENGAH', 'PAPUA PEGUNUNGAN', 'PAPUA BARAT DAYA'
];

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

/**
 * Snap noisy OCR occupation text to the closest official Dukcapil e-KTP occupation name
 * (e.g. "KARYAWAN SVASTA" -> "KARYAWAN SWASTA", "PETANIIPEKEBUN" -> "PETANI/PEKEBUN").
 */
export function matchDukcapilPekerjaan(raw: string): string {
  const cleaned = (raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  // Common abbreviations / shortcuts
  const normKey = cleaned.replace(/[^A-Z0-9]/g, '');
  if (normKey === 'PNS') return 'PEGAWAI NEGERI SIPIL';
  if (normKey === 'TNI') return 'TENTARA NASIONAL INDONESIA';
  if (normKey === 'POLRI') return 'KEPOLISIAN RI';
  if (normKey === 'IRT' || normKey.includes('RUMAHTANGGA')) {
    return normKey.includes('PEMBANTU') ? 'PEMBANTU RUMAH TANGGA' : 'MENGURUS RUMAH TANGGA';
  }
  if (normKey === 'PETANI' || normKey === 'PEKEBUN') return 'PETANI/PEKEBUN';
  if (normKey === 'PELAJAR' || normKey === 'MAHASISWA') return 'PELAJAR/MAHASISWA';

  let bestMatch = cleaned;
  let bestScore = 0;

  for (const official of DUKCAPIL_PEKERJAAN_LIST) {
    const offNorm = official.replace(/[^A-Z0-9]/g, '');
    if (normKey === offNorm) return official;
    const maxLen = Math.max(normKey.length, offNorm.length, 1);
    const dist = levenshteinDistance(normKey, offNorm);
    const sim = 1 - dist / maxLen;
    if (sim > bestScore) {
      bestScore = sim;
      bestMatch = official;
    }
  }

  return bestScore >= 0.72 ? bestMatch : cleaned;
}

/**
 * Extract Google Drive File ID from standard Drive sharing/view/uc URLs.
 */
export function extractDriveFileIdFromLink(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed) return null;
  // Ignore folder links
  if (/\/folders\//i.test(trimmed)) return null;

  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{15,})/i,
    /[?&]id=([a-zA-Z0-9_-]{15,})/i,
    /\/d\/([a-zA-Z0-9_-]{15,})/i
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

/**
 * Render the first page of a PDF Blob/File into a high-resolution PNG Data URL.
 */
export async function renderPdfBlobToImageDataUrl(blob: Blob, scale = 2.4): Promise<string> {
  const arrayBuffer = await blob.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D tidak tersedia untuk merender PDF KTP.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    return canvas.toDataURL('image/png', 0.95);
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Convert a local File (JPG/PNG/WebP/PDF) into an image URL ready for preview & OCR.
 */
export async function prepareLocalKtpPreview(file: File): Promise<DriveFilePreviewResult> {
  const isPdf =
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf');

  if (isPdf) {
    const dataUrl = await renderPdfBlobToImageDataUrl(file, 2.4);
    return {
      imageUrl: dataUrl,
      isPdf: true,
      mimeType: 'application/pdf',
      shouldRevoke: false
    };
  }

  let finalFile = file;
  if (isHeicFile(file)) {
    const converted = await normalizeHeicFileIfNeeded(file);
    finalFile = converted.file;
  }

  const objUrl = URL.createObjectURL(finalFile);
  return {
    imageUrl: objUrl,
    isPdf: false,
    mimeType: finalFile.type || 'image/jpeg',
    shouldRevoke: true
  };
}

/**
 * Stream a KTP file directly from Google Drive using the authenticated user's OAuth token.
 * Zero Firebase storage/bandwidth usage!
 */
export async function fetchDriveKtpPreview(
  driveUrl: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<DriveFilePreviewResult> {
  const fileId = extractDriveFileIdFromLink(driveUrl);
  if (!fileId) {
    throw new Error('Link Google Drive KTP tidak memuat File ID yang valid.');
  }
  if (!accessToken || accessToken === 'GUEST_BYPASS') {
    throw new Error('Token Google Drive diperlukan untuk menampilkan preview KTP langsung.');
  }

  const endpoint = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const resp = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal
  });

  if (!resp.ok) {
    if (resp.status === 401) {
      throw new Error('Sesi Google Drive kedaluwarsa. Klik Perbarui Sesi Google untuk melihat KTP.');
    }
    if (resp.status === 404 || resp.status === 403) {
      throw new Error('File KTP tidak dapat diakses di Google Drive (izin terbatas atau file terhapus).');
    }
    throw new Error(`Gagal memuat KTP dari Google Drive (HTTP ${resp.status}).`);
  }

  const blob = await resp.blob();
  const contentType = (resp.headers.get('content-type') || blob.type || '').toLowerCase();

  // Sniff PDF (%PDF) or iPhone HEIC/HEIF (ftypheic/ftypheix/ftypmif1) magic bytes
  let isPdf = contentType.includes('pdf');
  let isHeic = contentType.includes('heic') || contentType.includes('heif');
  if (!isPdf && !isHeic && blob.size >= 12) {
    try {
      const head = await blob.slice(0, 16).text();
      if (head.startsWith('%PDF')) isPdf = true;
      else if (/ftyp(heic|heix|hevc|hevx|mif1|msf1)/i.test(head)) isHeic = true;
    } catch {
      // ignore sniff failure
    }
  }

  if (isPdf) {
    const dataUrl = await renderPdfBlobToImageDataUrl(blob, 2.4);
    return {
      imageUrl: dataUrl,
      isPdf: true,
      mimeType: 'application/pdf',
      shouldRevoke: false
    };
  }

  let finalBlob: Blob = blob;
  let finalMime = contentType || 'image/jpeg';
  if (isHeic) {
    const fakeFile = new File([blob], 'drive_photo.heic', { type: 'image/heic' });
    const converted = await normalizeHeicFileIfNeeded(fakeFile);
    finalBlob = converted.file;
    finalMime = 'image/jpeg';
  }

  const objUrl = URL.createObjectURL(finalBlob);
  return {
    imageUrl: objUrl,
    isPdf: false,
    mimeType: finalMime,
    shouldRevoke: true
  };
}

/**
 * Load an image URL into an HTMLImageElement.
 */
function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar KTP untuk proses OCR.'));
    img.src = src;
  });
}

/**
 * Preprocess an Indonesian e-KTP image on an offscreen canvas:
 *  1. Applies user rotation (0 / 90 / 180 / 270 deg)
 *  2. Normalizes scale to ~1600px long side (ideal ~300 DPI for Tesseract)
 *  3. Suppresses the cyan/blue e-KTP background by heavily weighting the Red channel
 *     (blue card background has high B & G, low-to-mid R, whereas black ink has low R, G, B)
 *  4. Applies percentile contrast stretching (2%..92%) so text stands out sharply without
 *     destroying strokes under uneven phone camera lighting.
 */
async function preprocessKtpImageForOcr(
  imageUrl: string,
  rotationDeg = 0,
  mode: 'enhanced' | 'original' = 'enhanced'
): Promise<HTMLCanvasElement> {
  const img = await loadHtmlImage(imageUrl);
  const normRot = ((rotationDeg % 360) + 360) % 360;
  const swapDims = normRot === 90 || normRot === 270;

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const rotW = swapDims ? srcH : srcW;
  const rotH = swapDims ? srcW : srcH;

  // Target ~1600px on the longest side (keeps OCR fast while razor-sharp)
  const longest = Math.max(rotW, rotH, 1);
  const scale = longest < 1200 ? Math.min(2.2, 1600 / longest) : longest > 2000 ? 1800 / longest : 1;

  const outW = Math.max(1, Math.round(rotW * scale));
  const outH = Math.max(1, Math.round(rotH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D tidak tersedia.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((normRot * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    img,
    (-srcW * scale) / 2,
    (-srcH * scale) / 2,
    srcW * scale,
    srcH * scale
  );
  ctx.restore();

  if (mode === 'original') {
    return canvas;
  }

  // Gentle ink-preserving grayscale + mild contrast stretch (avoids washing out bright/overexposed KTPs)
  const imageData = ctx.getImageData(0, 0, outW, outH);
  const data = imageData.data;
  const pixelCount = outW * outH;
  const gray = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // Balanced red-weighted luminance suppresses blue card tint without blowing out faint dark ink
    const v = Math.round(0.55 * r + 0.30 * g + 0.15 * b);
    gray[p] = v;
    hist[v]++;
  }

  // Find 1st and 96th percentile so bright/overexposed cards do not lose thin text strokes
  const lowTarget = Math.floor(pixelCount * 0.01);
  const highTarget = Math.floor(pixelCount * 0.96);
  let acc = 0;
  let lowVal = 0;
  let highVal = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowTarget) {
      lowVal = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highTarget) {
      highVal = v;
      break;
    }
  }

  const range = Math.max(32, highVal - lowVal);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    let norm = ((gray[p] - lowVal) * 255) / range;
    if (norm < 0) norm = 0;
    if (norm > 255) norm = 255;
    // Gently darken text strokes (< 160) while keeping light background clean
    const c = norm < 160 ? Math.max(0, norm * 0.78) : Math.min(255, 160 + (norm - 160) * 1.1);
    const out = Math.round(c);
    data[i] = out;
    data[i + 1] = out;
    data[i + 2] = out;
    data[i + 3] = 255;
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/**
 * Fix common OCR character confusions inside numeric strings (NIK, dates, RT/RW).
 */
function fixOcrDigits(str: string): string {
  return str
    .replace(/[OoQqDd]/g, '0')
    .replace(/[IiLl|!]/g, '1')
    .replace(/[Zz]/g, '2')
    .replace(/[Ss$]/g, '5')
    .replace(/[Gb]/g, '6')
    .replace(/[B]/g, '8')
    .replace(/[g]/g, '9')
    .replace(/[^0-9]/g, '');
}

/**
 * Extract Date of Birth (DD-MM-YYYY) and Gender from a valid 16-digit Indonesian NIK.
 * Dukcapil rule: digits 7-8 = DD (+40 if female), 9-10 = MM, 11-12 = YY.
 */
function decodeIndonesianNik(nik: string): {
  valid: boolean;
  dobFormatted: string;
  gender: '' | 'Laki-laki' | 'Perempuan';
} {
  if (!/^\d{16}$/.test(nik)) {
    return { valid: false, dobFormatted: '', gender: '' };
  }
  const rawDay = parseInt(nik.slice(6, 8), 10);
  const month = parseInt(nik.slice(8, 10), 10);
  const yy = parseInt(nik.slice(10, 12), 10);

  if (month < 1 || month > 12) {
    return { valid: false, dobFormatted: '', gender: '' };
  }

  let day = rawDay;
  let gender: '' | 'Laki-laki' | 'Perempuan' = '';
  if (rawDay >= 41 && rawDay <= 71) {
    day = rawDay - 40;
    gender = 'Perempuan';
  } else if (rawDay >= 1 && rawDay <= 31) {
    gender = 'Laki-laki';
  } else {
    return { valid: false, dobFormatted: '', gender: '' };
  }

  const currentYear = new Date().getFullYear();
  const maxAdult2000Yy = (currentYear - 16) % 100;
  const fullYear = yy <= maxAdult2000Yy ? 2000 + yy : 1900 + yy;
  const dobFormatted = `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${fullYear}`;

  return { valid: true, dobFormatted, gender };
}

function cleanFieldValue(raw: string): string {
  return raw
    .replace(/^[\s:;=\-._|[\](){}"']+/, '')
    .replace(/[\s|[\]{}"'_]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanNameValue(raw: string): string {
  return cleanFieldValue(raw)
    .replace(/[^A-Za-z0-9\s.'`,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function extractValueAfterLabel(line: string, labelPattern: RegExp): string {
  const cleaned = line.replace(labelPattern, '');
  return cleanFieldValue(cleaned);
}

/**
 * Parse raw OCR text from an Indonesian e-KTP into structured LandRecord identity fields.
 */
export function parseIndonesianKtpText(rawText: string): {
  fields: KtpParsedFields;
  nikVerified: boolean;
} {
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let nik = '';
  let nama = '';
  let ttlRaw = '';
  let jenisKelamin: '' | 'Laki-laki' | 'Perempuan' = '';
  let alamat = '';
  let rtRw = '';
  let kelDesa = '';
  let kecamatan = '';
  let pekerjaan = '';
  let provinsi = '';
  let kabKota = '';

  // 1. Header lines (PROVINSI & KABUPATEN/KOTA) — handle separate or merged lines + OCR typos
  for (let i = 0; i < Math.min(lines.length, 6); i++) {
    const line = lines[i];
    if (!provinsi) {
      if (/PR[O0]V(?:[I1L]?NS[I1L!]?)?\b/i.test(line)) {
        const extracted = cleanNameValue(
          line
            .replace(/^.*?PR[O0]V(?:[I1L]?NS[I1L!]?)?\b/i, '')
            .replace(/\b(KABUPATEN|KAB\.?|KOTA)\b.*$/i, '')
        );
        if (extracted) provinsi = extracted;
      } else {
        const lineUpper = line.toUpperCase();
        const foundProv = INDONESIAN_PROVINCES.find(p => lineUpper.includes(p));
        if (foundProv) provinsi = foundProv;
      }
    }
    if (!kabKota && /(KABUPATEN|KAB\.?|KOTA)\b/i.test(line)) {
      const m = line.match(/(KABUPATEN|KAB\.?|KOTA)\s+(.+)/i);
      if (m) {
        const prefix = m[1].toUpperCase().startsWith('KOTA') ? 'KOTA' : 'KAB.';
        const body = cleanNameValue(m[2]);
        if (body) kabKota = `${prefix} ${body}`;
      }
    }
  }

  // 2. NIK extraction (explicit NIK label first, then fallback to 16-digit candidate line)
  const pickBest16DigitNik = (digits: string): string => {
    if (digits.length === 16) return digits;
    if (digits.length < 16) return digits;
    // Try contiguous 16-digit windows that pass Dukcapil DOB validation
    for (let s = 0; s <= digits.length - 16; s++) {
      const sub = digits.slice(s, s + 16);
      if (decodeIndonesianNik(sub).valid) return sub;
    }
    // If exactly 17 digits (e.g., one stray smudge digit inside), test removing 1 digit at any position
    if (digits.length === 17) {
      for (let drop = 0; drop < 17; drop++) {
        const cand = digits.slice(0, drop) + digits.slice(drop + 1);
        if (decodeIndonesianNik(cand).valid) return cand;
      }
    }
    return digits.slice(0, 16);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\bN[I1L]K\b/i.test(line)) {
      const after = line.replace(/.*\bN[I1L]K\b/i, '');
      const digits = fixOcrDigits(after);
      if (digits.length >= 16) {
        nik = pickBest16DigitNik(digits);
        break;
      }
      // Sometimes NIK digits appear on the next line
      if (i + 1 < lines.length) {
        const nextDigits = fixOcrDigits(lines[i + 1]);
        if (nextDigits.length >= 16) {
          nik = pickBest16DigitNik(nextDigits);
          break;
        }
      }
      if (digits.length >= 12 && !nik) {
        nik = digits;
      }
    }
  }

  if (nik.length < 16) {
    for (const line of lines) {
      // Look for contiguous token(s) forming 16-17 digits
      const tokens = line.split(/\s+/);
      for (const tok of tokens) {
        if (tok.length >= 14 && tok.length <= 20) {
          const d = fixOcrDigits(tok);
          if (d.length >= 16) {
            nik = pickBest16DigitNik(d);
            break;
          }
        }
      }
      if (nik.length === 16) break;
      const allD = fixOcrDigits(line);
      if (allD.length >= 16 && allD.length <= 18) {
        nik = pickBest16DigitNik(allD);
        break;
      }
    }
  }

  // 3. Labeled field extraction
  const isRtRwLabel = (line: string) =>
    /(?:\bR[T7I1]\s*[\/|\\I1\-.,]?\s*R[WVU]\b|\bRTRW\b)/i.test(line);

  const parseRtRwPair = (text: string): string => {
    // Match patterns like "001 / 004", "001/004", "01 / 02", "OO1 / OO4", "001 - 004"
    const m = text.match(/([0-9OoQqIl|]{1,3})\s*[\/|\\\-]\s*([0-9OoQqIl|]{1,3})/);
    if (m) {
      const rt = fixOcrDigits(m[1]);
      const rw = fixOcrDigits(m[2]);
      if (rt.length >= 1 && rt.length <= 3 && rw.length >= 1 && rw.length <= 3) {
        return `RT ${rt.padStart(3, '0')}/RW ${rw.padStart(3, '0')}`;
      }
    }
    const digits = fixOcrDigits(text);
    if (digits.length === 6) {
      return `RT ${digits.slice(0, 3)}/RW ${digits.slice(3, 6)}`;
    }
    return '';
  };

  const isAnyFieldLabel = (line: string) =>
    /^(N[I1L]K|Nama|Tempat|Tgl|Jenis\s*Kel|Gol\.?\s*Dar|Alamat|R[T7I1]\s*[\/|\\I1\-.,]?\s*R[WVU]|RTRW|Kel\s*\/?\s*Desa|Desa|Kecamatan|Agama|Status|Pekerjaan|Kewarganegaraan|Berlaku)/i.test(
      line.replace(/^[^A-Za-z]+/, '')
    );

  let alamatLineIdx = -1;
  let kecamatanLineIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';

    if (!nama && /\bNama\b/i.test(line) && !/Berlaku/i.test(line)) {
      let val = extractValueAfterLabel(line, /^.*?\bNama\b/i);
      if (!val && nextLine && !isAnyFieldLabel(nextLine)) {
        val = nextLine;
      }
      // Strip stray Gol. Darah or trailing noise
      val = val.replace(/\bGol\.?\s*Darah.*$/i, '').trim();
      nama = cleanNameValue(val);
    } else if (!ttlRaw && /(Tempat\s*\/?\s*Tgl\.?\s*Lahir|Tempat.*Lahir|Tgl\.?\s*Lahir)/i.test(line)) {
      let val = extractValueAfterLabel(line, /^.*?(Tempat\s*\/?\s*Tgl\.?\s*Lahir|Tempat.*?Lahir|Tgl\.?\s*Lahir)/i);
      if (!val && nextLine && !isAnyFieldLabel(nextLine)) {
        val = nextLine;
      }
      ttlRaw = cleanFieldValue(val);
    } else if (!jenisKelamin && /Jenis\s*Kel/i.test(line)) {
      const val = extractValueAfterLabel(line, /^.*?Jenis\s*Kel[a-z]*/i);
      if (/PEREMP|WANITA|PRMP/i.test(val)) {
        jenisKelamin = 'Perempuan';
      } else if (/LAK|PRIA/i.test(val)) {
        jenisKelamin = 'Laki-laki';
      }
    } else if (!alamat && /\bAlamat\b/i.test(line)) {
      alamatLineIdx = i;
      let val = extractValueAfterLabel(line, /^.*?\bAlamat\b/i);
      // Do NOT swallow the RT/RW line into Alamat (even if RT/RW label was partially misread)
      const nextLooksLikeRtRw = isRtRwLabel(nextLine) || Boolean(parseRtRwPair(nextLine));
      if (nextLine && !isAnyFieldLabel(nextLine) && !nextLooksLikeRtRw && nextLine.length <= 45) {
        val = val ? `${val} ${cleanFieldValue(nextLine)}` : cleanFieldValue(nextLine);
      }
      alamat = cleanNameValue(val);
    } else if (!rtRw && isRtRwLabel(line)) {
      const val = extractValueAfterLabel(line, /^.*?(?:\bR[T7I1]\s*[\/|\\I1\-.,]?\s*R[WVU]\b|\bRTRW\b)/i);
      rtRw = parseRtRwPair(val) || (nextLine && !isAnyFieldLabel(nextLine) ? parseRtRwPair(nextLine) : '');
    } else if (!kelDesa && /(Kel\s*\/?\s*Desa|Kelurahan|Desa)\b/i.test(line) && !/PROV/i.test(line)) {
      let val = extractValueAfterLabel(line, /^.*?(Kel\s*\/?\s*Desa|Kelurahan|Desa)\b/i);
      if (!val && nextLine && !isAnyFieldLabel(nextLine)) {
        val = nextLine;
      }
      kelDesa = cleanNameValue(val);
    } else if (!kecamatan && /\bKecamatan\b/i.test(line)) {
      kecamatanLineIdx = i;
      let val = extractValueAfterLabel(line, /^.*?\bKecamatan\b/i);
      if (!val && nextLine && !isAnyFieldLabel(nextLine)) {
        val = nextLine;
      }
      kecamatan = cleanNameValue(val);
    } else if (!pekerjaan && /\bPekerjaan\b/i.test(line)) {
      let val = extractValueAfterLabel(line, /^.*?\bPekerjaan\b/i);
      if (!val && nextLine && !isAnyFieldLabel(nextLine)) {
        val = nextLine;
      }
      val = val.replace(/\b(WNI|SEUMUR\s*HIDUP).*$/i, '').trim();
      pekerjaan = matchDukcapilPekerjaan(cleanNameValue(val));
    }
  }

  // Fallback RT/RW detection: scan lines between Alamat and Kecamatan (or whole card) for standalone "001 / 004"
  if (!rtRw) {
    const startIdx = alamatLineIdx >= 0 ? alamatLineIdx : 0;
    const endIdx = kecamatanLineIdx > startIdx ? kecamatanLineIdx : lines.length - 1;
    for (let i = startIdx; i <= endIdx; i++) {
      const line = lines[i];
      // Skip date lines like "14-03-1983" or "24-01-2013"
      if (/\d{2}[-/.]\d{2}[-/.]\d{4}/.test(line)) continue;
      // Match strictly slash-separated 2-3 digit pairs (e.g. "001 / 004" or "001/004")
      const slashMatch = line.match(/(?:^|[^0-9])([0-9OoQqIl|]{2,3})\s*\/\s*([0-9OoQqIl|]{2,3})(?:$|[^0-9])/);
      if (slashMatch) {
        const rt = fixOcrDigits(slashMatch[1]);
        const rw = fixOcrDigits(slashMatch[2]);
        if (rt.length >= 2 && rw.length >= 2) {
          rtRw = `RT ${rt.padStart(3, '0')}/RW ${rw.padStart(3, '0')}`;
          break;
        }
      }
    }
  }

  // Fallback gender detection anywhere in text
  if (!jenisKelamin) {
    if (/\bPEREMPUAN\b/i.test(rawText)) jenisKelamin = 'Perempuan';
    else if (/\bLAKI\s*-?\s*LAKI\b/i.test(rawText)) jenisKelamin = 'Laki-laki';
  }

  // 4. Cross-verify DOB & Gender using Dukcapil 16-digit NIK rule!
  const nikInfo = decodeIndonesianNik(nik);
  if (nikInfo.valid) {
    if (!jenisKelamin) {
      jenisKelamin = nikInfo.gender;
    } else if (nikInfo.gender) {
      // NIK gender is authoritative when 16-digit NIK passes day/month validation
      jenisKelamin = nikInfo.gender;
    }
  }

  // Clean & combine TTL (Tempat, DD-MM-YYYY)
  let ttlFinal = '';
  if (ttlRaw) {
    // Separate birth place (letters) from date part
    const dateMatch = ttlRaw.match(/([0-9OoIl]{1,2})\s*[-/. ]\s*([0-9OoIl]{1,2})\s*[-/. ]\s*([0-9OoIl]{4})/);
    const placePart = cleanNameValue(
      dateMatch ? ttlRaw.slice(0, dateMatch.index || 0).replace(/,\s*$/, '') : ttlRaw.replace(/[0-9\-/]+/g, '')
    );

    let datePart = '';
    if (nikInfo.valid && nikInfo.dobFormatted) {
      datePart = nikInfo.dobFormatted;
    } else if (dateMatch) {
      const dd = fixOcrDigits(dateMatch[1]).padStart(2, '0');
      const mm = fixOcrDigits(dateMatch[2]).padStart(2, '0');
      const yyyy = fixOcrDigits(dateMatch[3]);
      if (dd && mm && yyyy.length === 4) {
        datePart = `${dd}-${mm}-${yyyy}`;
      }
    }

    if (placePart && datePart) {
      ttlFinal = `${placePart}, ${datePart}`;
    } else if (placePart) {
      ttlFinal = placePart;
    } else if (datePart) {
      ttlFinal = datePart;
    }
  } else if (nikInfo.valid && nikInfo.dobFormatted) {
    ttlFinal = nikInfo.dobFormatted;
  }

  // Compose Alamat Baris 1..4 matching FormInput.tsx layout
  const baris1Parts = [alamat, rtRw].filter(Boolean);
  const baris1 = baris1Parts.join(', ');
  const baris4Parts = [kabKota, provinsi].filter(Boolean);
  const baris4 = baris4Parts.join(', ');

  return {
    fields: {
      NIK: nik,
      NAMA: nama,
      TTL: ttlFinal,
      JENIS_KELAMIN: jenisKelamin,
      PEKERJAAN: pekerjaan,
      ALAMAT_KTP_BARIS_1: baris1,
      ALAMAT_KTP_BARIS_2: kelDesa,
      ALAMAT_KTP_BARIS_3: kecamatan,
      ALAMAT_KTP_BARIS_4: baris4
    },
    nikVerified: nikInfo.valid
  };
}

/**
 * Run OCR on a prepared KTP image URL (local ObjectURL / DataURL or Drive-streamed Blob URL).
 */
export async function runKtpOcr(
  imageUrl: string,
  options?: {
    rotationDeg?: number;
    engine?: KtpOcrEngine;
    onProgress?: (p: KtpOcrProgress) => void;
  }
): Promise<KtpOcrResult> {
  const startedAt = performance.now();
  const rotationDeg = options?.rotationDeg ?? 0;
  const engine: KtpOcrEngine = options?.engine ?? 'tesseract';
  const onProgress = options?.onProgress;

  if (engine !== 'tesseract') {
    throw new Error('Engine OCR Gemini belum diaktifkan. Gunakan Tesseract terlebih dahulu.');
  }

  onProgress?.({ status: 'Menyiapkan & mempertajam gambar KTP...', progress: 8 });
  const enhancedCanvas = await preprocessKtpImageForOcr(imageUrl, rotationDeg, 'enhanced');

  onProgress?.({ status: 'Memuat mesin OCR lokal (Tesseract)...', progress: 18 });
  const Tesseract = await import('tesseract.js');

  let activePass = 1;
  const worker = await Tesseract.createWorker('ind', 1, {
    logger: (msg: any) => {
      if (!onProgress || !msg) return;
      const pct = typeof msg.progress === 'number' ? msg.progress : 0;
      if (msg.status === 'loading tesseract core') {
        onProgress({ status: 'Memuat inti Tesseract...', progress: Math.round(20 + pct * 10) });
      } else if (msg.status === 'loading language traineddata') {
        onProgress({ status: 'Mengunduh kamus Bahasa Indonesia (1× cache)...', progress: Math.round(30 + pct * 22) });
      } else if (msg.status === 'initializing api') {
        onProgress({ status: 'Menginisialisasi OCR...', progress: Math.round(52 + pct * 6) });
      } else if (msg.status === 'recognizing text') {
        if (activePass === 1) {
          onProgress({ status: 'Membaca teks pada foto KTP...', progress: Math.round(58 + pct * 24) });
        } else {
          onProgress({ status: 'Menyempurnakan bacaan foto terang (Pass 2)...', progress: Math.round(82 + pct * 14) });
        }
      }
    }
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.AUTO
    });

    // Pass 1: Enhanced grayscale canvas
    const pass1Res = await worker.recognize(enhancedCanvas);
    const raw1 = pass1Res.data?.text || '';
    const conf1 = typeof pass1Res.data?.confidence === 'number' ? Math.round(pass1Res.data.confidence) : 0;
    const parsed1 = parseIndonesianKtpText(raw1);
    const count1 = Object.values(parsed1.fields).filter(v => String(v || '').trim().length > 0).length;

    let finalFields = { ...parsed1.fields };
    let finalRawText = raw1;
    let finalConfidence = conf1;
    let finalNikVerified = parsed1.nikVerified;

    // Pass 2 automatic fallback for bright/overexposed KTPs when Pass 1 detects < 6 fields or unverified NIK
    if (count1 < 6 || !parsed1.nikVerified) {
      activePass = 2;
      const originalCanvas = await preprocessKtpImageForOcr(imageUrl, rotationDeg, 'original');
      const pass2Res = await worker.recognize(originalCanvas);
      const raw2 = pass2Res.data?.text || '';
      const conf2 = typeof pass2Res.data?.confidence === 'number' ? Math.round(pass2Res.data.confidence) : 0;
      const parsed2 = parseIndonesianKtpText(raw2);
      const count2 = Object.values(parsed2.fields).filter(v => String(v || '').trim().length > 0).length;

      const preferPass2 =
        count2 > count1 ||
        (count2 === count1 && ((parsed2.nikVerified && !parsed1.nikVerified) || conf2 > conf1));

      const primary = preferPass2 ? parsed2 : parsed1;
      const secondary = preferPass2 ? parsed1 : parsed2;

      const merged: KtpParsedFields = { ...primary.fields };
      (Object.keys(merged) as Array<keyof KtpParsedFields>).forEach((k) => {
        if (!String(merged[k] || '').trim() && String(secondary.fields[k] || '').trim()) {
          (merged as any)[k] = secondary.fields[k];
        }
      });
      // Prefer whichever pass achieved a Dukcapil-verified 16-digit NIK
      if (!primary.nikVerified && secondary.nikVerified && secondary.fields.NIK) {
        merged.NIK = secondary.fields.NIK;
        if (secondary.fields.JENIS_KELAMIN) merged.JENIS_KELAMIN = secondary.fields.JENIS_KELAMIN;
      }

      finalFields = merged;
      finalRawText = preferPass2 ? raw2 : raw1;
      finalConfidence = preferPass2 ? conf2 : conf1;
      finalNikVerified = primary.nikVerified || secondary.nikVerified;
    }

    onProgress?.({ status: 'Memetakan hasil ke kolom formulir...', progress: 98 });

    const detectedFieldCount = Object.values(finalFields).filter(v => String(v || '').trim().length > 0).length;
    onProgress?.({ status: 'Selesai!', progress: 100 });

    return {
      engine: 'tesseract',
      fields: finalFields,
      rawText: finalRawText,
      confidence: finalConfidence,
      durationMs: Math.round(performance.now() - startedAt),
      detectedFieldCount,
      nikVerified: finalNikVerified
    };
  } finally {
    try {
      await worker.terminate();
    } catch {
      // ignore cleanup errors
    }
  }
}
