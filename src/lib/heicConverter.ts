/**
 * Client-side iPhone HEIC/HEIF -> JPEG converter.
 * Dynamically loads `heic2any` only when an iPhone HEIC/HEIF file is chosen so
 * standard JPG/PNG/PDF uploads incur zero extra bundle or runtime cost.
 *
 * Output is always a standard `.jpg` (`image/jpeg`) File that renders cleanly in
 * Chrome/Edge/Firefox, KTP OCR, Drive previews, and Form Inventarisasi jsPDF exports.
 */

export function isHeicFile(file: File | { name?: string; type?: string }): boolean {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/heic-sequence' ||
    mime === 'image/heif-sequence' ||
    /\.heic$/i.test(name) ||
    /\.heif$/i.test(name)
  );
}

function buildJpgFileName(originalName: string): string {
  const base = (originalName || 'foto_iphone').replace(/\.(heic|heif)$/i, '');
  return `${base}.jpg`;
}

async function nativeCanvasFallbackToJpeg(file: File, quality: number): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Browser tidak mendukung decoding HEIC secara native.'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth || img.width);
    canvas.height = Math.max(1, img.naturalHeight || img.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D tidak tersedia.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('Gagal membuat JPEG dari canvas.'))),
        'image/jpeg',
        quality
      );
    });
    return new File([blob], buildJpgFileName(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now()
    });
  } finally {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
}

/**
 * If `file` is HEIC/HEIF, converts it into a standard JPEG `File` (`*.jpg`).
 * Otherwise returns `file` untouched.
 */
export async function normalizeHeicFileIfNeeded(
  file: File,
  quality = 0.88
): Promise<{ file: File; convertedFromHeic: boolean }> {
  if (!isHeicFile(file)) {
    return { file, convertedFromHeic: false };
  }

  try {
    const mod: any = await import('heic2any');
    const heic2any = mod?.default || mod;
    if (typeof heic2any !== 'function') {
      throw new Error('Modul heic2any tidak ditemukan.');
    }

    const output = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality
    });

    const jpegBlob: Blob = Array.isArray(output) ? output[0] : output;
    if (!jpegBlob || jpegBlob.size === 0) {
      throw new Error('Hasil konversi HEIC kosong.');
    }

    const convertedFile = new File([jpegBlob], buildJpgFileName(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now()
    });
    return { file: convertedFile, convertedFromHeic: true };
  } catch (err) {
    // Fallback for Safari/iOS where browser can decode HEIC natively onto Canvas
    try {
      const convertedFile = await nativeCanvasFallbackToJpeg(file, quality);
      return { file: convertedFile, convertedFromHeic: true };
    } catch {
      throw new Error(
        `Gagal mengonversi foto iPhone HEIC "${file.name}" ke JPG. Pastikan file tidak rusak (${(err as any)?.message || err}).`
      );
    }
  }
}
