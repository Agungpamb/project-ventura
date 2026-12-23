import XLSX from 'xlsx-js-style';
import type { BuildingData, LandRecord, PlantData } from '../types';

export interface BangkinangIdentityRow {
  label: string;
  value: string;
}

const cleanPrefix = (raw: string, pattern: RegExp): string => {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed === '-') return '';
  return trimmed.replace(pattern, '').trim();
};

/**
 * Extracts structured 9-line owner identity fields matching the Petapahan - Bangkinang
 * "DAFTAR REKAP IDENTIFIKASI DAN INVENTARISASI RIGHT OF WAY" template:
 * Nama, NIK, TTL, ALAMAT, RT/RW, KELURAHAN/DESA, KEC, KAB, PEKERJAAN.
 */
export function parseBangkinangOwnerIdentity(r: LandRecord): BangkinangIdentityRow[] {
  const b1 = (r.ALAMAT_KTP_BARIS_1 || '').trim();
  const b2 = (r.ALAMAT_KTP_BARIS_2 || '').trim();
  const b3 = (r.ALAMAT_KTP_BARIS_3 || '').trim();
  const b4 = (r.ALAMAT_KTP_BARIS_4 || '').trim();

  let alamat = b1;
  let rtrw = '';

  if (b1 && b1 !== '-') {
    // Match patterns like "RT/RW 022/008", "RT. 003 / RW. 001", "RT 03 RW 01", "RT 005/002"
    const rtRwPatterns: RegExp[] = [
      /\bRT\s*\/?\s*RW\s*[:.]?\s*(\d{1,3})\s*[/\-]\s*(\d{1,3})\b/i,
      /\bRT\.?\s*[:.]?\s*(\d{1,3})\s*[,/\-\s]+\s*RW\.?\s*[:.]?\s*(\d{1,3})\b/i,
      /\bRT\.?\s*[:.]?\s*(\d{1,3})\s*\/\s*(\d{1,3})\b/i
    ];

    for (const pat of rtRwPatterns) {
      const m = b1.match(pat);
      if (m) {
        rtrw = `${m[1]}/${m[2]}`;
        alamat = b1
          .replace(m[0], ' ')
          .replace(/^[\s,.\-;/]+|[\s,.\-;/]+$/g, '')
          .replace(/\s*,\s*,/g, ',')
          .replace(/\s{2,}/g, ' ')
          .trim();
        break;
      }
    }
  }

  const kelDesa = cleanPrefix(b2, /^(KELURAHAN|KEL\.?|DESA|DS\.?)\s+/i);
  const kec = cleanPrefix(b3, /^(KECAMATAN|KEC\.?)\s+/i);

  let kab = b4;
  if (b4 && b4.includes(',')) {
    // Usually "Kabupaten Kampar, Riau" -> take Kabupaten/Kota portion before comma
    kab = b4.split(',')[0].trim();
  }

  const fmt = (v?: string): string => {
    const s = (v || '').trim();
    return s && s !== '-' ? s.toUpperCase() : '-';
  };

  return [
    { label: 'Nama', value: fmt(r.NAMA) },
    { label: 'NIK', value: fmt(r.NIK) },
    { label: 'TTL', value: fmt(r.TTL) },
    { label: 'ALAMAT', value: fmt(alamat) },
    { label: 'RT/RW', value: rtrw ? rtrw.toUpperCase() : '-' },
    { label: 'KELURAHAN/DESA', value: fmt(kelDesa) },
    { label: 'KEC', value: fmt(kec) },
    { label: 'KAB', value: fmt(kab) },
    { label: 'PEKERJAAN', value: fmt(r.PEKERJAAN) }
  ];
}

/**
 * Formats "Jenis Bukti Kepemilikan" lines per parcel block (matching standard jalur completeness):
 *   1. JENIS_ALAS_HAK (e.g. SHM / SPH / SKT / SURAT KETERANGAN)
 *   2. NOMER_HAK (e.g. NOMOR : 352/SPH/KTI/2011)
 *   3. NAMA_ALAS_HAK (nama pemilik pada alas hak)
 *   4. LUAS_YANG_ADA_PADA_ALAS_HAK (e.g. 12500 M²)
 *   5. KETERANGAN_ALAS_HAK (catatan / tahun / keterangan tambahan)
 */
export function getBangkinangBuktiLines(r: LandRecord): string[] {
  const lines: string[] = [];
  const pushClean = (val: string) => {
    String(val || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(s => s && s !== '-')
      .forEach(s => lines.push(s.toUpperCase()));
  };

  const jenis = (r.JENIS_ALAS_HAK || '').trim();
  const nomor = (r.NOMER_HAK || '').trim();
  const namaHak = (r.NAMA_ALAS_HAK || '').trim();
  const luasHakRaw = (r.LUAS_YANG_ADA_PADA_ALAS_HAK || '').toString().trim();
  const luasHakFormatted =
    luasHakRaw && luasHakRaw !== '-' && luasHakRaw !== '0'
      ? (/m²|m2/i.test(luasHakRaw) ? luasHakRaw : `${luasHakRaw} M²`)
      : '';
  const ket = (r.KETERANGAN_ALAS_HAK || '').trim();

  if (jenis && jenis !== '-') {
    pushClean(jenis);
  }
  if (nomor && nomor !== '-') {
    const upperNo = nomor.toUpperCase();
    if (/^(NOMOR|NO\.?)\b/.test(upperNo)) {
      pushClean(upperNo);
    } else {
      pushClean(`NOMOR : ${upperNo}`);
    }
  }
  if (namaHak && namaHak !== '-') {
    pushClean(namaHak);
  }
  if (luasHakFormatted) {
    pushClean(luasHakFormatted);
  }
  if (ket && ket !== '-') {
    pushClean(ket);
  }

  return lines.length > 0 ? lines : ['-'];
}

export function getBangkinangBuildingLabel(b: BuildingData | null): string {
  if (!b) return '';
  const jenis = (b.jenis || '').trim();
  const bentuk = (b.bentuk || '').trim();
  if (jenis && bentuk) {
    if (jenis.toUpperCase() === bentuk.toUpperCase()) return jenis.toUpperCase();
    return `${jenis.toUpperCase()} (${bentuk.toUpperCase()})`;
  }
  return (jenis || bentuk || '').toUpperCase();
}

export function getBangkinangPlantCounts(p: PlantData | null) {
  if (!p) {
    return {
      produktif: 0,
      tidakProduktif: 0,
      besar: 0,
      sedang: 0,
      kecil: 0,
      jumlah: 0
    };
  }
  const produktif = parseInt(p.sudah_menghasilkan || '0', 10) || 0;
  const tidakProduktif = parseInt(p.belum_menghasilkan || '0', 10) || 0;
  const besar = parseInt(p.besar || '0', 10) || 0;
  const sedang = parseInt(p.sedang || '0', 10) || 0;
  const kecil = parseInt(p.kecil || '0', 10) || 0;
  return {
    produktif,
    tidakProduktif,
    besar,
    sedang,
    kecil,
    jumlah: produktif + tidakProduktif + besar + sedang + kecil
  };
}

export function resolveBangkinangProvinsi(
  records: LandRecord[],
  activeKabupaten: string
): string {
  const kabUpper = (activeKabupaten || '').toUpperCase();
  if (
    kabUpper.includes('KAMPAR') ||
    kabUpper.includes('PEKANBARU') ||
    kabUpper.includes('SIAK') ||
    kabUpper.includes('PELALAWAN') ||
    kabUpper.includes('ROKAN') ||
    kabUpper.includes('KUANTAN') ||
    kabUpper.includes('INDRAGIRI') ||
    kabUpper.includes('BENGKALIS') ||
    kabUpper.includes('DUMAI')
  ) {
    return 'RIAU';
  }

  for (const r of records) {
    const b4 = (r.ALAMAT_KTP_BARIS_4 || '').trim();
    if (b4.includes(',')) {
      const parts = b4.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const candidate = parts[parts.length - 1].toUpperCase();
        if (candidate && candidate.length >= 3 && !/^\d+$/.test(candidate)) {
          return candidate;
        }
      }
    }
  }

  return 'RIAU';
}

export interface ExportBangkinangNominatifOptions {
  targetRecords: LandRecord[];
  projectTitle: string;
  exportDesaLabel: string;
  activeKecamatan: string;
  activeKabupaten: string;
  activeProvinsi: string;
  selectedSpan?: string;
  getActivePlants: (r: LandRecord) => PlantData[];
  getActiveBuildings: (r: LandRecord) => BuildingData[];
}

/**
 * Exports Excel (.xlsx) formatted identically to the Petapahan - Bangkinang owner template:
 * "DAFTAR REKAP IDENTIFIKASI DAN INVENTARISASI RIGHT OF WAY"
 * with green 3-tier header (#A9D08E), aligned 9-row owner block, per-parcel plant "Jumlah" footer,
 * and cyan-blue (#00B0F0) divider bar whenever the Span changes.
 */
export function exportBangkinangNominatifExcel(opts: ExportBangkinangNominatifOptions): void {
  const {
    targetRecords,
    projectTitle,
    exportDesaLabel,
    activeKecamatan,
    activeKabupaten,
    activeProvinsi,
    selectedSpan,
    getActivePlants,
    getActiveBuildings
  } = opts;

  // 19 Excel columns (0..18):
  // 0: No
  // 1: Lokasi Tanah pada Span Tower
  // 2: Nomor Bidang
  // 3, 4, 5: Nama Anggota Masyarakat... (Label | : | Value)
  // 6: Jenis Tanah
  // 7: Luas Tanah (m2)
  // 8: Jenis Bukti Kepemilikan
  // 9: Jenis Bangunan
  // 10: Luas Bangunan (m2)
  // 11: Jenis Tanaman
  // 12: Produktif
  // 13: Tidak Produktif
  // 14: Besar
  // 15: Sedang
  // 16: Kecil
  // 17: Jumlah
  // 18: Tanda Tangan
  const TOTAL_COLS = 19;
  const aoa: (string | number)[][] = [];
  const merges: XLSX.Range[] = [];

  // Row 0 & Row 1: Centered Titles
  aoa.push(['DAFTAR REKAP IDENTIFIKASI DAN INVENTARISASI RIGHT OF WAY', ...Array(TOTAL_COLS - 1).fill('')]);
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: TOTAL_COLS - 1 } });

  aoa.push([projectTitle.toUpperCase(), ...Array(TOTAL_COLS - 1).fill('')]);
  merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: TOTAL_COLS - 1 } });

  // Row 2: Kelurahan/Desa (left) & Kabupaten (right)
  const metaRow1 = Array(TOTAL_COLS).fill('');
  metaRow1[0] = `Kelurahan / Desa : ${exportDesaLabel}${selectedSpan ? `   (Span: ${selectedSpan})` : ''}`;
  metaRow1[11] = `Kabupaten : ${activeKabupaten}`;
  aoa.push(metaRow1);
  merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: 5 } });
  merges.push({ s: { r: 2, c: 11 }, e: { r: 2, c: TOTAL_COLS - 1 } });

  // Row 3: Kecamatan (left) & Provinsi (right)
  const metaRow2 = Array(TOTAL_COLS).fill('');
  metaRow2[0] = `Kecamatan          : ${activeKecamatan}`;
  metaRow2[11] = `Provinsi     : ${activeProvinsi}`;
  aoa.push(metaRow2);
  merges.push({ s: { r: 3, c: 0 }, e: { r: 3, c: 5 } });
  merges.push({ s: { r: 3, c: 11 }, e: { r: 3, c: TOTAL_COLS - 1 } });

  // Row 4, 5, 6: 3-level Green Header (#A9D08E)
  const hdrRow1 = Array(TOTAL_COLS).fill('');
  hdrRow1[0] = 'No';
  hdrRow1[1] = 'Lokasi Tanah pada\nSpan Tower';
  hdrRow1[2] = 'Nomor\nBidang';
  hdrRow1[3] = 'Nama Anggota Masyarakat Calon Penerimaan Pembayaran Kompensasi';
  hdrRow1[6] = 'Rincian Tanah';
  hdrRow1[9] = 'Jenis Bangunan';
  hdrRow1[10] = 'Luas\nBangunan\n(m2)';
  hdrRow1[11] = 'Rincian Tanaman';
  hdrRow1[18] = 'Tanda Tangan';
  aoa.push(hdrRow1);

  const hdrRow2 = Array(TOTAL_COLS).fill('');
  hdrRow2[6] = 'Jenis Tanah';
  hdrRow2[7] = 'Luas Tanah\n(m2)';
  hdrRow2[8] = 'Jenis Bukti\nKepemilikan';
  hdrRow2[11] = 'Jenis Tanaman';
  hdrRow2[12] = 'Jumlah Berdasarkan Kategori Tanaman';
  aoa.push(hdrRow2);

  const hdrRow3 = Array(TOTAL_COLS).fill('');
  hdrRow3[12] = 'Produktif';
  hdrRow3[13] = 'Tidak Produktif';
  hdrRow3[14] = 'Besar';
  hdrRow3[15] = 'Sedang';
  hdrRow3[16] = 'Kecil';
  hdrRow3[17] = 'Jumlah';
  aoa.push(hdrRow3);

  // Header merges
  [0, 1, 2, 9, 10, 18].forEach(c => {
    merges.push({ s: { r: 4, c }, e: { r: 6, c } });
  });
  merges.push({ s: { r: 4, c: 3 }, e: { r: 6, c: 5 } }); // Nama Anggota Masyarakat...
  merges.push({ s: { r: 4, c: 6 }, e: { r: 4, c: 8 } }); // Rincian Tanah
  [6, 7, 8].forEach(c => {
    merges.push({ s: { r: 5, c }, e: { r: 6, c } });
  });
  merges.push({ s: { r: 4, c: 11 }, e: { r: 4, c: 17 } }); // Rincian Tanaman
  merges.push({ s: { r: 5, c: 11 }, e: { r: 6, c: 11 } }); // Jenis Tanaman
  merges.push({ s: { r: 5, c: 12 }, e: { r: 5, c: 17 } }); // Jumlah Berdasarkan Kategori Tanaman

  interface ParcelBlockMeta {
    startRow: number;
    endRow: number;
    jumlahRow: number;
  }

  const parcelBlocks: ParcelBlockMeta[] = [];
  const spanDividerRows = new Set<number>();

  let currentRow = 7;

  targetRecords.forEach((r, idx) => {
    const idRows = parseBangkinangOwnerIdentity(r); // Always 9 items
    const buktiLines = getBangkinangBuktiLines(r);
    const activePlants = getActivePlants(r);
    const activeBuildings = getActiveBuildings(r);

    // Reserve at least 9 rows (matching Nama..PEKERJAAN), and ensure at least activePlants.length + 1
    // so the final row of the block holds the "Jumlah" summary under Rincian Tanaman.
    const blockRows = Math.max(9, activePlants.length + 1, activeBuildings.length + 1);
    const startRow = currentRow;
    const endRow = startRow + blockRows - 1;
    const jumlahRow = endRow;

    parcelBlocks.push({ startRow, endRow, jumlahRow });

    const luasTanahNum = parseFloat((r.LUAS || '0').toString().replace(',', '.'));
    const luasTanahVal: string | number =
      !isNaN(luasTanahNum) && (r.LUAS || '').trim() !== ''
        ? Math.round(luasTanahNum * 100) / 100
        : (r.LUAS || '');

    let totalPlantsParcel = 0;
    activePlants.forEach(p => {
      totalPlantsParcel += getBangkinangPlantCounts(p).jumlah;
    });

    for (let sIdx = 0; sIdx < blockRows; sIdx++) {
      const isFirst = sIdx === 0;
      const isJumlahRow = sIdx === blockRows - 1;
      const idItem = idRows[sIdx];
      const building = !isJumlahRow ? (activeBuildings[sIdx] || null) : null;
      const plant = !isJumlahRow ? (activePlants[sIdx] || null) : null;

      const row: (string | number)[] = Array(TOTAL_COLS).fill('');

      if (isFirst) {
        row[0] = idx + 1;
        row[1] = (r.SPAN || '-').trim();
        row[2] = (r.NOBID || '-').trim();
        row[6] = (r.PENUTUP_LAHAN || '-').trim().toUpperCase();
        row[7] = luasTanahVal;
        row[8] = buktiLines.join('\n');
        row[18] = '';
      }

      if (idItem) {
        row[3] = idItem.label;
        row[4] = ':';
        row[5] = idItem.value;
      }

      if (building) {
        row[9] = getBangkinangBuildingLabel(building);
        const bLuasRaw = (building.luas || '').trim();
        const isPureNum = /^-?\d+(?:[.,]\d+)?$/.test(bLuasRaw);
        const bLuasNum = isPureNum ? parseFloat(bLuasRaw.replace(',', '.')) : NaN;
        row[10] = bLuasRaw ? (!isNaN(bLuasNum) ? Math.round(bLuasNum * 100) / 100 : bLuasRaw) : '';
      }

      if (isJumlahRow) {
        row[11] = 'Jumlah';
        row[17] = totalPlantsParcel;
      } else if (plant) {
        const cnt = getBangkinangPlantCounts(plant);
        row[11] = (plant.jenis || '').trim().toUpperCase();
        row[12] = cnt.produktif > 0 ? cnt.produktif : '';
        row[13] = cnt.tidakProduktif > 0 ? cnt.tidakProduktif : '';
        row[14] = cnt.besar > 0 ? cnt.besar : '';
        row[15] = cnt.sedang > 0 ? cnt.sedang : '';
        row[16] = cnt.kecil > 0 ? cnt.kecil : '';
        row[17] = cnt.jumlah > 0 ? cnt.jumlah : '';
      }

      aoa.push(row);
      currentRow++;
    }

    // Vertical merges for single-value parcel columns
    [0, 1, 2, 6, 7, 8, 18].forEach(c => {
      merges.push({ s: { r: startRow, c }, e: { r: endRow, c } });
    });

    // Horizontal merge for "Jumlah" label across cols 11..16 on the bottom row of Rincian Tanaman
    merges.push({ s: { r: jumlahRow, c: 11 }, e: { r: jumlahRow, c: 16 } });

    // Span Change Divider Row (Bright Cyan-Blue #00B0F0) whenever next record has a different Span
    const nextRec = targetRecords[idx + 1];
    if (nextRec && (nextRec.SPAN || '').trim().toUpperCase() !== (r.SPAN || '').trim().toUpperCase()) {
      aoa.push(Array(TOTAL_COLS).fill(''));
      merges.push({ s: { r: currentRow, c: 0 }, e: { r: currentRow, c: TOTAL_COLS - 1 } });
      spanDividerRows.add(currentRow);
      currentRow++;
    }
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = merges;

  const thinBlack = { style: 'thin', color: { rgb: '000000' } };
  const mediumBlack = { style: 'medium', color: { rgb: '000000' } };

  // Style Title Rows (0..1)
  for (let r = 0; r <= 1; r++) {
    const ref = XLSX.utils.encode_cell({ r, c: 0 });
    if (ws[ref]) {
      ws[ref].s = {
        font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: '000000' } },
        alignment: { horizontal: 'center', vertical: 'center' }
      };
    }
  }

  // Style Metadata Rows (2..3)
  for (let r = 2; r <= 3; r++) {
    [0, 11].forEach(c => {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (ws[ref]) {
        ws[ref].s = {
          font: { name: 'Calibri', sz: 9.5, bold: true, color: { rgb: '000000' } },
          alignment: { horizontal: 'left', vertical: 'center' }
        };
      }
    });
  }

  // Style 3-tier Green Header (rows 4..6)
  for (let r = 4; r <= 6; r++) {
    for (let c = 0; c < TOTAL_COLS; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (!ws[ref]) ws[ref] = { t: 's', v: '' };
      ws[ref].s = {
        font: { name: 'Calibri', sz: 9, bold: true, color: { rgb: '000000' } },
        fill: { fgColor: { rgb: 'A9D08E' } },
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
        border: {
          top: r === 4 ? mediumBlack : thinBlack,
          bottom: r === 6 ? mediumBlack : thinBlack,
          left: c === 0 ? mediumBlack : thinBlack,
          right: c === TOTAL_COLS - 1 ? mediumBlack : thinBlack
        }
      };
    }
  }

  // Style Each Parcel Block
  const centerTopCols = new Set([0, 1, 2, 6, 7, 8]);
  const centerMidCols = new Set([10, 12, 13, 14, 15, 16, 17]);

  parcelBlocks.forEach(({ startRow, endRow, jumlahRow }) => {
    for (let r = startRow; r <= endRow; r++) {
      const isFirst = r === startRow;
      const isLast = r === endRow;
      const isJumlah = r === jumlahRow;

      for (let c = 0; c < TOTAL_COLS; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!ws[ref]) ws[ref] = { t: 's', v: '' };

        const isIdentityCol = c >= 3 && c <= 5;
        const isTanamanCol = c >= 11 && c <= 17;

        let topBorder: any = undefined;
        let bottomBorder: any = undefined;
        let leftBorder: any = thinBlack;
        let rightBorder: any = thinBlack;

        if (isFirst) topBorder = thinBlack;
        if (isLast) bottomBorder = thinBlack;

        // Inside Identity block (cols 3..5): no inner horizontal/vertical gridlines, only outer box!
        if (isIdentityCol) {
          leftBorder = c === 3 ? thinBlack : undefined;
          rightBorder = c === 5 ? thinBlack : undefined;
        }

        // Inside Rincian Tanaman "Jumlah" bottom row (cols 11..17): crisp top border separating from plant list
        if (isJumlah && isTanamanCol) {
          topBorder = thinBlack;
          bottomBorder = thinBlack;
          if (c >= 11 && c <= 16) {
            leftBorder = c === 11 ? thinBlack : undefined;
            rightBorder = c === 16 ? thinBlack : undefined;
          }
        }

        // Outer table borders
        if (c === 0) leftBorder = mediumBlack;
        if (c === TOTAL_COLS - 1) rightBorder = mediumBlack;

        let hAlign: 'left' | 'center' | 'right' = 'left';
        let vAlign: 'top' | 'center' | 'bottom' = 'top';

        if (centerTopCols.has(c)) {
          hAlign = 'center';
          vAlign = 'top';
        } else if (c === 4) {
          hAlign = 'center';
          vAlign = 'center';
        } else if (isJumlah && c === 11) {
          hAlign = 'center';
          vAlign = 'center';
        } else if (isJumlah && c === 17) {
          hAlign = 'center';
          vAlign = 'center';
        } else if (centerMidCols.has(c)) {
          hAlign = 'center';
          vAlign = 'top';
        } else if (isIdentityCol) {
          hAlign = 'left';
          vAlign = 'center';
        }

        ws[ref].s = {
          font: {
            name: 'Calibri',
            sz: 8.5,
            bold: (isJumlah && isTanamanCol),
            color: { rgb: '000000' }
          },
          ...((c === 7 || c === 10) && typeof ws[ref].v === 'number' ? { numFmt: '0.00' } : {}),
          alignment: {
            horizontal: hAlign,
            vertical: vAlign,
            wrapText: c === 1 || c === 8 || c === 9 || c === 11
          },
          border: {
            ...(topBorder ? { top: topBorder } : {}),
            ...(bottomBorder ? { bottom: bottomBorder } : {}),
            ...(leftBorder ? { left: leftBorder } : {}),
            ...(rightBorder ? { right: rightBorder } : {})
          }
        };
      }
    }
  });

  // Style Span Divider Rows (#00B0F0 cyan-blue bar)
  spanDividerRows.forEach(r => {
    for (let c = 0; c < TOTAL_COLS; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (!ws[ref]) ws[ref] = { t: 's', v: '' };
      ws[ref].s = {
        fill: { fgColor: { rgb: '00B0F0' } },
        border: {
          top: thinBlack,
          bottom: thinBlack,
          left: c === 0 ? mediumBlack : undefined,
          right: c === TOTAL_COLS - 1 ? mediumBlack : undefined
        }
      };
    }
  });

  ws['!cols'] = [
    { wch: 5 },  // No
    { wch: 15 }, // Lokasi Tanah pada Span Tower
    { wch: 8 },  // Nomor Bidang
    { wch: 16 }, // Identity Label
    { wch: 2 },  // :
    { wch: 30 }, // Identity Value
    { wch: 12 }, // Jenis Tanah
    { wch: 11 }, // Luas Tanah (m2)
    { wch: 24 }, // Jenis Bukti Kepemilikan
    { wch: 16 }, // Jenis Bangunan
    { wch: 11 }, // Luas Bangunan (m2)
    { wch: 18 }, // Jenis Tanaman
    { wch: 9 },  // Produktif
    { wch: 11 }, // Tidak Produktif
    { wch: 8 },  // Besar
    { wch: 8 },  // Sedang
    { wch: 8 },  // Kecil
    { wch: 9 },  // Jumlah
    { wch: 15 }  // Tanda Tangan
  ];

  ws['!rows'] = aoa.map((_, rIdx) => {
    if (rIdx <= 1) return { hpt: 18 };
    if (rIdx === 2 || rIdx === 3) return { hpt: 15 };
    if (rIdx >= 4 && rIdx <= 6) return { hpt: 20 };
    if (spanDividerRows.has(rIdx)) return { hpt: 9 };
    return { hpt: 14 };
  });

  const wb = XLSX.utils.book_new();
  const safeSheetName = (exportDesaLabel || 'REKAP_ROW').slice(0, 31).replace(/[\\/?*[\]:]/g, '_');
  XLSX.utils.book_append_sheet(wb, ws, safeSheetName);

  const downloadDesaName =
    exportDesaLabel === 'SEMUA DESA' ? 'Semua_Desa' : exportDesaLabel.replace(/\s+/g, '_');
  const fileName = `Daftar_Rekap_ROW_${downloadDesaName}_${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

/**
 * Exports CSV matching the Petapahan - Bangkinang column structure.
 */
export function exportBangkinangNominatifCSV(opts: ExportBangkinangNominatifOptions): void {
  const { targetRecords, exportDesaLabel, getActivePlants, getActiveBuildings } = opts;

  const headers = [
    'No',
    'Lokasi Tanah pada Span Tower',
    'Nomor Bidang',
    'Nama Anggota Masyarakat Calon Penerimaan Pembayaran Kompensasi',
    'Rincian Tanah - Jenis Tanah',
    'Rincian Tanah - Luas Tanah (m2)',
    'Rincian Tanah - Jenis Bukti Kepemilikan',
    'Jenis Bangunan',
    'Luas Bangunan (m2)',
    'Rincian Tanaman - Jenis Tanaman',
    'Rincian Tanaman - Produktif',
    'Rincian Tanaman - Tidak Produktif',
    'Rincian Tanaman - Besar',
    'Rincian Tanaman - Sedang',
    'Rincian Tanaman - Kecil',
    'Rincian Tanaman - Jumlah',
    'Tanda Tangan'
  ];

  const csvEscape = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const csvRows = [headers.map(csvEscape).join(',')];

  targetRecords.forEach((r, idx) => {
    const idRows = parseBangkinangOwnerIdentity(r);
    const buktiStr = getBangkinangBuktiLines(r).join(' | ');
    const activePlants = getActivePlants(r);
    const activeBuildings = getActiveBuildings(r);
    const blockRows = Math.max(9, activePlants.length + 1, activeBuildings.length + 1);

    let totalPlantsParcel = 0;
    activePlants.forEach(p => {
      totalPlantsParcel += getBangkinangPlantCounts(p).jumlah;
    });

    for (let sIdx = 0; sIdx < blockRows; sIdx++) {
      const isFirst = sIdx === 0;
      const isJumlahRow = sIdx === blockRows - 1;
      const idItem = idRows[sIdx];
      const building = !isJumlahRow ? (activeBuildings[sIdx] || null) : null;
      const plant = !isJumlahRow ? (activePlants[sIdx] || null) : null;
      const cnt = plant ? getBangkinangPlantCounts(plant) : null;

      const row = [
        isFirst ? idx + 1 : '',
        isFirst ? (r.SPAN || '-') : '',
        isFirst ? (r.NOBID || '-') : '',
        idItem ? `${idItem.label} : ${idItem.value}` : '',
        isFirst ? (r.PENUTUP_LAHAN || '-') : '',
        isFirst ? (() => {
          const s = (r.LUAS || '').trim();
          const n = parseFloat(s.replace(',', '.'));
          return s && Number.isFinite(n) ? n.toFixed(2) : (r.LUAS || '0.00');
        })() : '',
        isFirst ? buktiStr : '',
        building ? getBangkinangBuildingLabel(building) : '',
        building?.luas || '',
        isJumlahRow ? 'Jumlah' : (plant?.jenis || ''),
        isJumlahRow ? '' : (cnt && cnt.produktif > 0 ? cnt.produktif : ''),
        isJumlahRow ? '' : (cnt && cnt.tidakProduktif > 0 ? cnt.tidakProduktif : ''),
        isJumlahRow ? '' : (cnt && cnt.besar > 0 ? cnt.besar : ''),
        isJumlahRow ? '' : (cnt && cnt.sedang > 0 ? cnt.sedang : ''),
        isJumlahRow ? '' : (cnt && cnt.kecil > 0 ? cnt.kecil : ''),
        isJumlahRow ? totalPlantsParcel : (cnt && cnt.jumlah > 0 ? cnt.jumlah : ''),
        ''
      ];
      csvRows.push(row.map(csvEscape).join(','));
    }
  });

  const csvString = csvRows.join('\n');
  const blob = new Blob(['\uFEFF' + csvString], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const downloadDesaName =
    exportDesaLabel === 'SEMUA DESA' ? 'Semua_Desa' : exportDesaLabel.replace(/\s+/g, '_');
  link.setAttribute('download', `Daftar_Rekap_ROW_${downloadDesaName}_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
