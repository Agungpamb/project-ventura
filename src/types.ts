export interface BuildingData {
  luas: string;
  bentuk: string;
  jenis: string;
}

export interface PlantData {
  jenis: string;
  sudah_menghasilkan: string;
  belum_menghasilkan: string;
  kecil: string;
  sedang: string;
  besar: string;
  keterangan?: string;
}

export interface LandRecord {
  // Key Identification
  CODE: string;
  DESA: string;
  SPAN: string;
  NOBID: string;
  LUAS: string;
  
  // Land characteristics
  PENUTUP_LAHAN: string;
  STATUS_PENUTUP_LAHAN: string;
  STATUS_KEPEMILIKAN: string;
  
  // Owner identity
  NAMA: string;
  NIK: string;
  TTL: string;
  JENIS_KELAMIN: string;
  ALAMAT_KTP_BARIS_1: string;
  ALAMAT_KTP_BARIS_2: string;
  ALAMAT_KTP_BARIS_3: string;
  ALAMAT_KTP_BARIS_4: string;
  PEKERJAAN: string;
  
  // Alas Hak details
  JENIS_ALAS_HAK: string;
  NOMER_HAK: string;
  NAMA_ALAS_HAK: string;
  LUAS_YANG_ADA_PADA_ALAS_HAK: string;
  KETERANGAN_ALAS_HAK: string;
  
  // 8 Buildings
  buildings: BuildingData[];
  
  // 30 Plants
  plants: PlantData[];
  
  // Administrative and progress
  STATUS_DESA: string;
  STATUS_KEPALA: string;
  NAMA_KADES: string;
  NAMA_SAKSI_1: string;
  NAMA_SAKSI_2: string;
  nama_tim_1: string;
  nama_tim_2: string;
  TANGGAL_PELAKSANAAN: string;
  KECAMATAN: string;
  KABUPATEN: string;
  KONFIRMASI_BPN: string;
  PROGRES_PEMBERKASAN: string;
  PROGRES_UPLOAD_TRABAS: string;
  KEKURANGAN_BERKAS: string;
  KETERANGAN: string;
  
  // Google Drive links
  LINK_KTP: string;
  LINK_KK: string;
  LINK_ALAS_HAK: string;
  LINK_PERALIHAN_HAK: string;
  
  // Specific transition document links
  LINK_JUAL_BELI: string;
  LINK_KETERANGAN_WARIS: string;
  LINK_KUASA_WARIS: string;
  LINK_SURAT_KUASA: string;
  LINK_KET_BEDA_NAMA: string;
  LINK_WAKAF: string;
  LINK_KLAIM_TANAMAN: string;
  LINK_KLAIM_BANGUNAN: string;
  LINK_DOKUMEN_LAIN: string;
  LINK_DOKUMENTASI_BIDANG: string;
  LINK_DOKUMENTASI_BIDANG_2: string;
  LINK_DOKUMENTASI_BIDANG_3: string;
  LINK_DOKUMENTASI_BIDANG_4?: string;
  LINK_WAJAH_PEMILIK: string;
  DRIVE_FOLDER_ID: string;
  
  // QC statuses
  QC_STATUS: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED';
  QC_NOTES: string;
  QC_BY: string;
  QC_DATE: string;

  // QC Awal, Pengajuan & Checklist Pemberkasan (far right columns 305..319)
  AJUKAN_QC?: string; // 'BELUM' | 'IYA' | 'TIDAK'
  DIAJUKAN_OLEH?: string;
  TGL_AJUKAN_QC?: string;
  CATATAN_PENGINPUT?: string;
  CEK_KTP?: string; // 'BELUM' | 'SUDAH'
  CEK_KK?: string; // 'BELUM' | 'SUDAH'
  CEK_ALAS_HAK?: string; // 'BELUM' | 'SUDAH'
  CEK_DOKUMEN_PENDUKUNG?: string; // 'BELUM' | 'SUDAH'
  CEK_SELFI?: string; // 'BELUM' | 'SUDAH'
  CEK_PHOTO_INVENTARISASI?: string; // 'BELUM' | 'SUDAH'
  CEK_FORM_INVENTARISASI?: string; // 'BELUM' | 'SUDAH'
  BERKAS_FASUM?: string; // '-' | 'BELUM' | 'SUDAH'
  STATUS_KELENGKAPAN_BERKAS?: string; // 'BELUM LENGKAP' | 'LENGKAP'
  PROGRES_BERKAS_PERSEN?: string; // e.g. '0,0%' .. '100,0%'
  KONSINYASI?: string; // 'TIDAK' | 'IYA' | ''

  // Syncing and additional categories
  ID_UNIK: string;
  JENIS_PERALIHAN_HAK: string;
  rowNumber?: number;

  // Land Boundaries
  BATAS_UTARA: string;
  BATAS_SELATAN: string;
  BATAS_TIMUR: string;
  BATAS_BARAT: string;

  TTD_SAKSI_1: string;
  TTD_SAKSI_2: string;
  TTD_TIM_1: string;
  TTD_TIM_2: string;
  TTD_KADES: string;
  CAP_DESA: string;
  TTD_PEMILIK: string;

  // Sync metadata
  _lastModified?: number;
  _needsSheetSync?: boolean;
}

// Helper to generate the exact header row for Google Sheets
export const getSheetHeaders = (): string[] => {
  const baseHeaders = [
    "CODE", "DESA", "SPAN", "NOBID", "LUAS",
    "PENUTUP_LAHAN", "STATUS_PENUTUP_LAHAN", "STATUS_KEPEMILIKAN",
    "NAMA", "NIK", "TTL", "JENIS_KELAMIN",
    "ALAMAT_KTP_BARIS_1", "ALAMAT_KTP_BARIS_2", "ALAMAT_KTP_BARIS_3", "ALAMAT_KTP_BARIS_4",
    "PEKERJAAN", "JENIS_ALAS_HAK", "NOMER_HAK", "NAMA_ALAS_HAK", "LUAS_YANG_ADA_PADA_ALAS_HAK"
  ];

  // Adding 8 buildings (3 columns each)
  const buildingHeaders: string[] = [];
  for (let i = 1; i <= 8; i++) {
    buildingHeaders.push(`LUAS BANGUNAN ${i}`, `BENTUK BANGUNAN ${i}`, `JENIS BANGUNAN ${i}`);
  }

  // Adding 30 plants (6 columns each)
  const plantHeaders: string[] = [];
  for (let i = 1; i <= 30; i++) {
    plantHeaders.push(
      `JENIS TANAMAN ${i}`,
      `SUDAH MENGHASILKAN ${i}`,
      `BELUM MENGHASILKAN ${i}`,
      `KECIL ${i}`,
      `SEDANG ${i}`,
      `BESAR ${i}`
    );
  }

  const adminAndLinksHeaders = [
    "STATUS DESA", "STATUS KEPALA", "NAMA KADES", "NAMA SAKSI 1", "NAMA SAKSI 2",
    "NAMA TIM 1", "NAMA TIM 2", "TANGGAL PELAKSANAAN", "KECAMATAN", "KABUPATEN",
    "KONFIRMASI BPN", "PROGRES PEMBERKASAN", "PROGRES UPLOAD TRABAS", "KEKURANGAN BERKAS", "KETERANGAN",
    "LINK_KTP", "LINK_KK", "LINK_ALAS_HAK", "LINK_PERALIHAN_HAK",
    "QC_STATUS", "QC_NOTES", "QC_BY", "QC_DATE", "ID_UNIK", "JENIS_PERALIHAN_HAK",
    "LINK_JUAL_BELI", "LINK_KETERANGAN_WARIS", "LINK_KUASA_WARIS", "LINK_SURAT_KUASA", "LINK_KET_BEDA_NAMA", "LINK_WAKAF", "LINK_KLAIM_TANAMAN", "LINK_KLAIM_BANGUNAN", "LINK_DOKUMEN_LAIN",
    "LINK_DOKUMENTASI_BIDANG", "LINK_DOKUMENTASI_BIDANG_2", "LINK_DOKUMENTASI_BIDANG_3", "LINK_WAJAH_PEMILIK", "DRIVE_FOLDER_ID",
    "BATAS_UTARA", "BATAS_SELATAN", "BATAS_TIMUR", "BATAS_BARAT",
    "TTD SAKSI 1", "TTD SAKSI 2", "TTD TIM 1", "TTD TIM 2", "TTD KADES", "CAP DESA", "TTD PEMILIK"
  ];

  // Adding 30 plant keterangan columns at the far right of the database (indices 275..304)
  const plantKeteranganHeaders: string[] = [];
  for (let i = 1; i <= 30; i++) {
    plantKeteranganHeaders.push(`KETERANGAN TANAMAN ${i}`);
  }

  // Adding 15 QC Awal & Submission Workflow columns (indices 305..319) + 4th photo column (index 320) without shifting existing columns!
  const qcAwalHeaders: string[] = [
    "AJUKAN_QC",
    "DIAJUKAN_OLEH",
    "TGL_AJUKAN_QC",
    "CATATAN_PENGINPUT",
    "CEK_KTP",
    "CEK_KK",
    "CEK_ALAS_HAK",
    "CEK_DOKUMEN_PENDUKUNG",
    "CEK_SELFI",
    "CEK_PHOTO_INVENTARISASI",
    "CEK_FORM_INVENTARISASI",
    "BERKAS_FASUM",
    "STATUS_KELENGKAPAN_BERKAS",
    "PROGRES_BERKAS_PERSEN",
    "KONSINYASI",
    "LINK_DOKUMENTASI_BIDANG_4"
  ];

  return [...baseHeaders, ...buildingHeaders, ...plantHeaders, ...adminAndLinksHeaders, ...plantKeteranganHeaders, ...qcAwalHeaders];
};

export const QC_JENIS_ALAS_HAK_OPTIONS = [
  'SHM',
  'SHGB',
  'HAK PAKAI',
  'SKT/SPORADIK',
  'SURAT KETERANGAN'
] as const;

export const QC_PERALIHAN_HAK_OPTIONS = [
  'SESUAI',
  'JUAL BELI',
  'WARIS',
  'BELUM TERVERIFIKASI',
  'BELUM TERDATA',
  'KONSINYASI',
  'HIBAH',
  'WAKAF'
] as const;

export interface QcAwalProgressSummary {
  isFasum: boolean;
  isKonsinyasi: boolean;
  isPeralihanSesuai: boolean;
  isFolderingSynced: boolean;
  cekKtp: 'SUDAH' | 'BELUM';
  cekKk: 'SUDAH' | 'BELUM';
  cekAlasHak: 'SUDAH' | 'BELUM';
  cekDokumenPendukung: 'SUDAH' | 'BELUM';
  cekSelfi: 'SUDAH' | 'BELUM';
  cekPhotoInventarisasi: 'SUDAH' | 'BELUM';
  cekFormInventarisasi: 'SUDAH' | 'BELUM';
  berkasFasum: '-' | 'BELUM' | 'SUDAH';
  completedCount: number;
  totalRequiredCount: number;
  percent: number;
  percentLabel: string;
  statusKelengkapan: 'LENGKAP' | 'BELUM LENGKAP';
  missingLabels: string[];
}

export function computeQcAwalProgress(record: Partial<LandRecord>): QcAwalProgressSummary {
  const hasVal = (v?: string | null) => Boolean(v && String(v).trim() !== '');
  const normStatus = (v?: string | null): 'SUDAH' | 'BELUM' | '' => {
    const up = String(v || '').trim().toUpperCase();
    if (up === 'SUDAH') return 'SUDAH';
    if (up === 'BELUM') return 'BELUM';
    return '';
  };

  const hasPhotoInvLink =
    hasVal(record.LINK_DOKUMENTASI_BIDANG) ||
    hasVal(record.LINK_DOKUMENTASI_BIDANG_2) ||
    hasVal(record.LINK_DOKUMENTASI_BIDANG_3) ||
    hasVal(record.LINK_DOKUMENTASI_BIDANG_4);

  const hasDokPendukungLink =
    hasVal(record.LINK_PERALIHAN_HAK) ||
    hasVal(record.LINK_JUAL_BELI) ||
    hasVal(record.LINK_KETERANGAN_WARIS) ||
    hasVal(record.LINK_KUASA_WARIS) ||
    hasVal(record.LINK_SURAT_KUASA) ||
    hasVal(record.LINK_KET_BEDA_NAMA) ||
    hasVal(record.LINK_WAKAF) ||
    hasVal(record.LINK_KLAIM_TANAMAN) ||
    hasVal(record.LINK_KLAIM_BANGUNAN) ||
    hasVal(record.LINK_DOKUMEN_LAIN);

  const peralihanUpper = String(record.JENIS_PERALIHAN_HAK || '').trim().toUpperCase();
  const isPeralihanSesuai = peralihanUpper === 'SESUAI';
  const isKonsinyasi =
    String(record.KONSINYASI || '').trim().toUpperCase() === 'IYA' ||
    peralihanUpper === 'KONSINYASI' ||
    String(record.PROGRES_PEMBERKASAN || '').trim().toUpperCase() === 'KONSINYASI';

  const rawFasum = String(record.BERKAS_FASUM || '').trim().toUpperCase();
  const berkasFasum: '-' | 'BELUM' | 'SUDAH' =
    rawFasum === 'SUDAH' ? 'SUDAH' : rawFasum === 'BELUM' ? 'BELUM' : '-';
  const isFasum = berkasFasum !== '-';
  const isFolderingSynced = hasVal(record.DRIVE_FOLDER_ID);

  // Auto-detect from Drive links when explicit QC status isn't manually set yet;
  // Form Inventarisasi is strictly manual by QC!
  const cekKtp: 'SUDAH' | 'BELUM' = normStatus(record.CEK_KTP) || (hasVal(record.LINK_KTP) ? 'SUDAH' : 'BELUM');
  const cekKk: 'SUDAH' | 'BELUM' = normStatus(record.CEK_KK) || (hasVal(record.LINK_KK) ? 'SUDAH' : 'BELUM');
  const cekAlasHak: 'SUDAH' | 'BELUM' = normStatus(record.CEK_ALAS_HAK) || (hasVal(record.LINK_ALAS_HAK) ? 'SUDAH' : 'BELUM');
  const cekDokumenPendukung: 'SUDAH' | 'BELUM' = isPeralihanSesuai
    ? 'SUDAH'
    : normStatus(record.CEK_DOKUMEN_PENDUKUNG) || (hasDokPendukungLink ? 'SUDAH' : 'BELUM');
  const cekSelfi: 'SUDAH' | 'BELUM' = normStatus(record.CEK_SELFI) || (hasVal(record.LINK_WAJAH_PEMILIK) ? 'SUDAH' : 'BELUM');
  const cekPhotoInventarisasi: 'SUDAH' | 'BELUM' =
    normStatus(record.CEK_PHOTO_INVENTARISASI) || (hasPhotoInvLink ? 'SUDAH' : 'BELUM');
  const cekFormInventarisasi: 'SUDAH' | 'BELUM' = normStatus(record.CEK_FORM_INVENTARISASI) || 'BELUM';

  const requiredItems: Array<{ label: string; done: boolean }> = isFasum
    ? [
        { label: 'Berkas Fasum (Surat Keterangan)', done: berkasFasum === 'SUDAH' },
        { label: 'Photo Inventarisasi', done: cekPhotoInventarisasi === 'SUDAH' },
        { label: 'Form Inventarisasi', done: cekFormInventarisasi === 'SUDAH' }
      ]
    : [
        { label: 'KTP', done: cekKtp === 'SUDAH' },
        { label: 'KK', done: cekKk === 'SUDAH' },
        { label: 'Alas Hak', done: cekAlasHak === 'SUDAH' },
        { label: 'Dokumen Pendukung', done: cekDokumenPendukung === 'SUDAH' },
        { label: 'Selfi', done: cekSelfi === 'SUDAH' },
        { label: 'Photo Inventarisasi', done: cekPhotoInventarisasi === 'SUDAH' },
        { label: 'Form Inventarisasi', done: cekFormInventarisasi === 'SUDAH' }
      ];

  const completedCount = requiredItems.filter(i => i.done).length;
  const totalRequiredCount = requiredItems.length;
  const missingLabels = requiredItems.filter(i => !i.done).map(i => i.label);

  // Per workflow rule: once APPROVED by QC (e.g. including Konsinyasi exceptions), progress is considered 100,0% (LENGKAP)
  const isApproved = record.QC_STATUS === 'APPROVED';
  const percent = isApproved
    ? 100
    : totalRequiredCount > 0
    ? (completedCount / totalRequiredCount) * 100
    : 0;
  const percentLabel = `${percent.toFixed(1).replace('.', ',')}%`;
  const statusKelengkapan: 'LENGKAP' | 'BELUM LENGKAP' =
    isApproved || percent >= 99.9 ? 'LENGKAP' : 'BELUM LENGKAP';

  return {
    isFasum,
    isKonsinyasi,
    isPeralihanSesuai,
    isFolderingSynced,
    cekKtp,
    cekKk,
    cekAlasHak,
    cekDokumenPendukung,
    cekSelfi,
    cekPhotoInventarisasi,
    cekFormInventarisasi,
    berkasFasum,
    completedCount: isApproved ? totalRequiredCount : completedCount,
    totalRequiredCount,
    percent,
    percentLabel,
    statusKelengkapan,
    missingLabels: isApproved ? [] : missingLabels
  };
}

export const isBuildingSlotOccupied = (b?: Partial<BuildingData> | null): boolean => {
  if (!b) return false;
  return (
    (b.jenis || "").trim() !== "" ||
    (b.bentuk || "").trim() !== "" ||
    (b.luas || "").trim() !== ""
  );
};

export const compactBuildingsArray = (buildings?: BuildingData[]): BuildingData[] => {
  const occupied = (Array.isArray(buildings) ? buildings : [])
    .filter(isBuildingSlotOccupied)
    .slice(0, 8)
    .map(b => ({
      luas: (b.luas || "").trim(),
      bentuk: (b.bentuk || "").trim(),
      jenis: (b.jenis || "").trim()
    }));
  while (occupied.length < 8) {
    occupied.push({ luas: "", bentuk: "", jenis: "" });
  }
  return occupied;
};

export const isPlantSlotOccupied = (p?: Partial<PlantData> | null): boolean => {
  if (!p) return false;
  const jenis = (p.jenis || "").trim();
  const ket = (p.keterangan || "").trim();
  if (jenis !== "" || ket !== "") return true;

  const hasPositiveQty = [
    p.sudah_menghasilkan,
    p.belum_menghasilkan,
    p.kecil,
    p.sedang,
    p.besar
  ].some(val => {
    const clean = (val || "").trim();
    if (!clean) return false;
    const num = parseFloat(clean.replace(",", "."));
    return !isNaN(num) ? num > 0 : clean !== "0";
  });

  return hasPositiveQty;
};

export const compactPlantsArray = (plants?: PlantData[]): PlantData[] => {
  const occupied = (Array.isArray(plants) ? plants : [])
    .filter(isPlantSlotOccupied)
    .slice(0, 30)
    .map(p => ({
      jenis: (p.jenis || "").trim(),
      sudah_menghasilkan: (p.sudah_menghasilkan || "").trim(),
      belum_menghasilkan: (p.belum_menghasilkan || "").trim(),
      kecil: (p.kecil || "").trim(),
      sedang: (p.sedang || "").trim(),
      besar: (p.besar || "").trim(),
      keterangan: (p.keterangan || "").trim()
    }));
  while (occupied.length < 30) {
    occupied.push({
      jenis: "",
      sudah_menghasilkan: "",
      belum_menghasilkan: "",
      kecil: "",
      sedang: "",
      besar: "",
      keterangan: ""
    });
  }
  return occupied;
};

// Maps a LandRecord object into a row array aligned with headers
export const recordToRow = (record: LandRecord): string[] => {
  // Ensure CODE is always populated
  let recordCode = (record.CODE || "").trim();
  if (!recordCode) {
    const cleanDesa = (record.DESA || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
    const cleanSpan = (record.SPAN || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
    const cleanNobid = (record.NOBID || '').trim().toUpperCase().replace(/[\s\/\\?%*:|"]/g, '_');
    if (cleanDesa && cleanSpan && cleanNobid) {
      recordCode = `${cleanDesa}_${cleanSpan}_${cleanNobid}`;
    }
  }

  // Always compact buildings and plants left so there are never empty gaps between occupied slots
  const compactedBuildings = compactBuildingsArray(record.buildings);
  const compactedPlants = compactPlantsArray(record.plants);

  const row: string[] = [
    recordCode,
    record.DESA || "",
    record.SPAN || "",
    record.NOBID || "",
    record.LUAS || "",
    record.PENUTUP_LAHAN || "",
    record.STATUS_PENUTUP_LAHAN || "",
    record.STATUS_KEPEMILIKAN || "",
    record.NAMA || "",
    record.NIK || "",
    record.TTL || "",
    record.JENIS_KELAMIN || "",
    record.ALAMAT_KTP_BARIS_1 || "",
    record.ALAMAT_KTP_BARIS_2 || "",
    record.ALAMAT_KTP_BARIS_3 || "",
    record.ALAMAT_KTP_BARIS_4 || "",
    record.PEKERJAAN || "",
    record.JENIS_ALAS_HAK || "",
    record.NOMER_HAK || "",
    record.NAMA_ALAS_HAK || "",
    record.LUAS_YANG_ADA_PADA_ALAS_HAK || ""
  ];

  // Buildings (8 items, 3 fields each)
  for (let i = 0; i < 8; i++) {
    const b = compactedBuildings[i] || { luas: "", bentuk: "", jenis: "" };
    row.push(b.luas || "", b.bentuk || "", b.jenis || "");
  }

  // Plants (30 items, 6 fields each)
  for (let i = 0; i < 30; i++) {
    const p = compactedPlants[i] || { jenis: "", sudah_menghasilkan: "", belum_menghasilkan: "", kecil: "", sedang: "", besar: "", keterangan: "" };
    row.push(
      p.jenis || "",
      p.sudah_menghasilkan || "",
      p.belum_menghasilkan || "",
      p.kecil || "",
      p.sedang || "",
      p.besar || ""
    );
  }

  row.push(
    record.STATUS_DESA || "",
    record.STATUS_KEPALA || "",
    record.NAMA_KADES || "",
    record.NAMA_SAKSI_1 || "",
    record.NAMA_SAKSI_2 || "",
    record.nama_tim_1 || "",
    record.nama_tim_2 || "",
    record.TANGGAL_PELAKSANAAN || "",
    record.KECAMATAN || "",
    record.KABUPATEN || "",
    record.KONFIRMASI_BPN || "",
    record.PROGRES_PEMBERKASAN || "",
    record.PROGRES_UPLOAD_TRABAS || "",
    record.KEKURANGAN_BERKAS || "",
    record.KETERANGAN || "",
    record.LINK_KTP || "",
    record.LINK_KK || "",
    record.LINK_ALAS_HAK || "",
    record.LINK_PERALIHAN_HAK || "",
    record.QC_STATUS || "PENDING",
    record.QC_NOTES || "",
    record.QC_BY || "",
    record.QC_DATE || "",
    record.ID_UNIK || "",
    record.JENIS_PERALIHAN_HAK || "",
    record.LINK_JUAL_BELI || "",
    record.LINK_KETERANGAN_WARIS || "",
    record.LINK_KUASA_WARIS || "",
    record.LINK_SURAT_KUASA || "",
    record.LINK_KET_BEDA_NAMA || "",
    record.LINK_WAKAF || "",
    record.LINK_KLAIM_TANAMAN || "",
    record.LINK_KLAIM_BANGUNAN || "",
    record.LINK_DOKUMEN_LAIN || "",
    record.LINK_DOKUMENTASI_BIDANG || "",
    record.LINK_DOKUMENTASI_BIDANG_2 || "",
    record.LINK_DOKUMENTASI_BIDANG_3 || "",
    record.LINK_WAJAH_PEMILIK || "",
    record.DRIVE_FOLDER_ID || "",
    record.BATAS_UTARA || "",
    record.BATAS_SELATAN || "",
    record.BATAS_TIMUR || "",
    record.BATAS_BARAT || "",
    record.TTD_SAKSI_1 || "",
    record.TTD_SAKSI_2 || "",
    record.TTD_TIM_1 || "",
    record.TTD_TIM_2 || "",
    record.TTD_KADES || "",
    record.CAP_DESA || "",
    record.TTD_PEMILIK || ""
  );

  // Plant Keterangan (30 columns at the far right of the database, indices 275..304)
  for (let i = 0; i < 30; i++) {
    const p = compactedPlants[i];
    row.push(p?.keterangan || "");
  }

  // QC Awal & Submission Workflow (15 columns at indices 305..319)
  const computedProgress = computeQcAwalProgress(record);
  row.push(
    record.AJUKAN_QC || "BELUM",
    record.DIAJUKAN_OLEH || "",
    record.TGL_AJUKAN_QC || "",
    record.CATATAN_PENGINPUT || "",
    record.CEK_KTP || "",
    record.CEK_KK || "",
    record.CEK_ALAS_HAK || "",
    record.CEK_DOKUMEN_PENDUKUNG || "",
    record.CEK_SELFI || "",
    record.CEK_PHOTO_INVENTARISASI || "",
    record.CEK_FORM_INVENTARISASI || "",
    record.BERKAS_FASUM || "-",
    record.STATUS_KELENGKAPAN_BERKAS || computedProgress.statusKelengkapan,
    record.PROGRES_BERKAS_PERSEN || computedProgress.percentLabel,
    record.KONSINYASI || "",
    record.LINK_DOKUMENTASI_BIDANG_4 || ""
  );

  // Sanitize cells so Google Sheets API (50,000 char per cell limit) never rejects a row
  return row.map(cell => {
    if (cell === undefined || cell === null) return "";
    const str = String(cell);
    if (str.startsWith('data:') && str.length > 40000) return "";
    return str.length > 48000 ? str.substring(0, 48000) : str;
  });
};

// Parses a row array back to a LandRecord object based on index mapping
export const rowToRecord = (row: any[], index?: number, headers?: any[]): LandRecord => {
  const getVal = (index: number): string => {
    if (index >= row.length || row[index] === undefined || row[index] === null) return "";
    return String(row[index]);
  };

  const record: Partial<LandRecord> = {
    CODE: getVal(0),
    DESA: getVal(1),
    SPAN: getVal(2),
    NOBID: getVal(3),
    LUAS: getVal(4),
    PENUTUP_LAHAN: getVal(5),
    STATUS_PENUTUP_LAHAN: getVal(6),
    STATUS_KEPEMILIKAN: getVal(7),
    NAMA: getVal(8),
    NIK: getVal(9),
    TTL: getVal(10),
    JENIS_KELAMIN: getVal(11),
    ALAMAT_KTP_BARIS_1: getVal(12),
    ALAMAT_KTP_BARIS_2: getVal(13),
    ALAMAT_KTP_BARIS_3: getVal(14),
    ALAMAT_KTP_BARIS_4: getVal(15),
    PEKERJAAN: getVal(16),
    JENIS_ALAS_HAK: getVal(17),
    NOMER_HAK: getVal(18),
    NAMA_ALAS_HAK: getVal(19),
    LUAS_YANG_ADA_PADA_ALAS_HAK: getVal(20),
    KETERANGAN_ALAS_HAK: "",
  };

  // Buildings parsing (Starts at index 21)
  const buildings: BuildingData[] = [];
  let buildStartIdx = 21;
  for (let i = 0; i < 8; i++) {
    buildings.push({
      luas: getVal(buildStartIdx),
      bentuk: getVal(buildStartIdx + 1),
      jenis: getVal(buildStartIdx + 2)
    });
    buildStartIdx += 3;
  }
  record.buildings = buildings;

  // Plants parsing (Starts at index 45)
  const plants: PlantData[] = [];
  let plantStartIdx = 45;
  for (let i = 0; i < 30; i++) {
    plants.push({
      jenis: getVal(plantStartIdx),
      sudah_menghasilkan: getVal(plantStartIdx + 1),
      belum_menghasilkan: getVal(plantStartIdx + 2),
      kecil: getVal(plantStartIdx + 3),
      sedang: getVal(plantStartIdx + 4),
      besar: getVal(plantStartIdx + 5),
      keterangan: ""
    });
    plantStartIdx += 6;
  }
  record.plants = plants;

  // Admin and progress fields (Starts at index 225)
  let adminStartIdx = 225;
  record.STATUS_DESA = getVal(adminStartIdx);
  record.STATUS_KEPALA = getVal(adminStartIdx + 1);
  record.NAMA_KADES = getVal(adminStartIdx + 2);
  record.NAMA_SAKSI_1 = getVal(adminStartIdx + 3);
  record.NAMA_SAKSI_2 = getVal(adminStartIdx + 4);
  record.nama_tim_1 = getVal(adminStartIdx + 5);
  record.nama_tim_2 = getVal(adminStartIdx + 6);
  record.TANGGAL_PELAKSANAAN = getVal(adminStartIdx + 7);
  record.KECAMATAN = getVal(adminStartIdx + 8);
  record.KABUPATEN = getVal(adminStartIdx + 9);
  record.KONFIRMASI_BPN = getVal(adminStartIdx + 10);
  record.PROGRES_PEMBERKASAN = getVal(adminStartIdx + 11);
  record.PROGRES_UPLOAD_TRABAS = getVal(adminStartIdx + 12);
  record.KEKURANGAN_BERKAS = getVal(adminStartIdx + 13);
  record.KETERANGAN = getVal(adminStartIdx + 14);
  
  record.LINK_KTP = getVal(adminStartIdx + 15);
  record.LINK_KK = getVal(adminStartIdx + 16);
  record.LINK_ALAS_HAK = getVal(adminStartIdx + 17);
  record.LINK_PERALIHAN_HAK = getVal(adminStartIdx + 18);

  const qcStatusVal = getVal(adminStartIdx + 19).trim().toUpperCase();
  record.QC_STATUS = (
    qcStatusVal === 'APPROVED' || qcStatusVal === 'REJECTED' || qcStatusVal === 'REVOKED'
      ? qcStatusVal
      : 'PENDING'
  ) as any;
  record.QC_NOTES = getVal(adminStartIdx + 20);
  record.QC_BY = getVal(adminStartIdx + 21);
  record.QC_DATE = getVal(adminStartIdx + 22);

  // Syncing ID and extra metadata
  let idUnik = getVal(adminStartIdx + 23);
  if (!idUnik) {
    // Generate a deterministic and backward compatible ID from CODE or a random suffix
    const suffix = index !== undefined ? `_${index}` : '';
    idUnik = record.CODE ? `ID-${record.CODE.replace(/[\s-]/g, '_')}${suffix}` : `ID-${Math.random().toString(36).substring(2, 11).toUpperCase()}`;
  }
  record.ID_UNIK = idUnik;
  record.JENIS_PERALIHAN_HAK = getVal(adminStartIdx + 24) || "";
  if (index !== undefined) {
    record.rowNumber = index + 2;
  }

  record.LINK_JUAL_BELI = getVal(adminStartIdx + 25);
  record.LINK_KETERANGAN_WARIS = getVal(adminStartIdx + 26);
  record.LINK_KUASA_WARIS = getVal(adminStartIdx + 27);
  record.LINK_SURAT_KUASA = getVal(adminStartIdx + 28);
  record.LINK_KET_BEDA_NAMA = getVal(adminStartIdx + 29);
  record.LINK_WAKAF = getVal(adminStartIdx + 30);
  record.LINK_KLAIM_TANAMAN = getVal(adminStartIdx + 31);
  record.LINK_KLAIM_BANGUNAN = getVal(adminStartIdx + 32);
  record.LINK_DOKUMEN_LAIN = getVal(adminStartIdx + 33);
  record.LINK_DOKUMENTASI_BIDANG = getVal(adminStartIdx + 34);
  record.LINK_DOKUMENTASI_BIDANG_2 = getVal(adminStartIdx + 35);
  record.LINK_DOKUMENTASI_BIDANG_3 = getVal(adminStartIdx + 36);
  record.LINK_WAJAH_PEMILIK = getVal(adminStartIdx + 37);
  record.DRIVE_FOLDER_ID = getVal(adminStartIdx + 38);

  record.BATAS_UTARA = getVal(adminStartIdx + 39);
  record.BATAS_SELATAN = getVal(adminStartIdx + 40);
  record.BATAS_TIMUR = getVal(adminStartIdx + 41);
  record.BATAS_BARAT = getVal(adminStartIdx + 42);

  record.TTD_SAKSI_1 = getVal(adminStartIdx + 43);
  record.TTD_SAKSI_2 = getVal(adminStartIdx + 44);
  record.TTD_TIM_1 = getVal(adminStartIdx + 45);
  record.TTD_TIM_2 = getVal(adminStartIdx + 46);
  record.TTD_KADES = getVal(adminStartIdx + 47);
  record.CAP_DESA = getVal(adminStartIdx + 48);
  record.TTD_PEMILIK = getVal(adminStartIdx + 49);

  // Plant Keterangan (30 columns at the far right of the database, default index 275..304)
  let plantKetStartIdx = adminStartIdx + 50; // 275
  if (Array.isArray(headers) && headers.length > 0) {
    const explicitIdx = headers.findIndex(h => {
      const norm = String(h || '').trim().toUpperCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ');
      return (
        norm === 'KETERANGAN TANAMAN 1' ||
        norm === 'KET TANAMAN 1' ||
        norm === 'KETERANGAN 1' ||
        norm === 'KET 1'
      );
    });
    if (explicitIdx >= 225) {
      plantKetStartIdx = explicitIdx;
    }
  }

  for (let i = 0; i < 30; i++) {
    const ketVal = getVal(plantKetStartIdx + i) || (plantKetStartIdx !== adminStartIdx + 50 ? getVal(adminStartIdx + 50 + i) : "");
    if (record.plants && record.plants[i]) {
      record.plants[i].keterangan = ketVal;
    }
  }

  // QC Awal & Submission Workflow (15 columns at indices 305..319, header-aware with index fallback)
  const findColByHeader = (names: string[], fallbackIdx: number): string => {
    if (Array.isArray(headers) && headers.length > 0) {
      const targetNorms = names.map(n => n.toUpperCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim());
      const foundIdx = headers.findIndex(h => {
        const norm = String(h || '').trim().toUpperCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ');
        return targetNorms.includes(norm);
      });
      if (foundIdx >= 225) {
        return getVal(foundIdx);
      }
    }
    return getVal(fallbackIdx);
  };

  const qcAwalStartIdx = plantKetStartIdx + 30; // default 305
  record.AJUKAN_QC = findColByHeader(['AJUKAN_QC', 'LANJUT_QC'], qcAwalStartIdx) || 'BELUM';
  record.DIAJUKAN_OLEH = findColByHeader(['DIAJUKAN_OLEH'], qcAwalStartIdx + 1);
  record.TGL_AJUKAN_QC = findColByHeader(['TGL_AJUKAN_QC'], qcAwalStartIdx + 2);
  record.CATATAN_PENGINPUT = findColByHeader(['CATATAN_PENGINPUT'], qcAwalStartIdx + 3);
  record.CEK_KTP = findColByHeader(['CEK_KTP'], qcAwalStartIdx + 4);
  record.CEK_KK = findColByHeader(['CEK_KK'], qcAwalStartIdx + 5);
  record.CEK_ALAS_HAK = findColByHeader(['CEK_ALAS_HAK'], qcAwalStartIdx + 6);
  record.CEK_DOKUMEN_PENDUKUNG = findColByHeader(['CEK_DOKUMEN_PENDUKUNG'], qcAwalStartIdx + 7);
  record.CEK_SELFI = findColByHeader(['CEK_SELFI'], qcAwalStartIdx + 8);
  record.CEK_PHOTO_INVENTARISASI = findColByHeader(['CEK_PHOTO_INVENTARISASI', 'CEK_P_INV'], qcAwalStartIdx + 9);
  record.CEK_FORM_INVENTARISASI = findColByHeader(['CEK_FORM_INVENTARISASI', 'CEK_F_INV'], qcAwalStartIdx + 10);
  record.BERKAS_FASUM = findColByHeader(['BERKAS_FASUM'], qcAwalStartIdx + 11) || '-';
  record.STATUS_KELENGKAPAN_BERKAS = findColByHeader(['STATUS_KELENGKAPAN_BERKAS'], qcAwalStartIdx + 12);
  record.PROGRES_BERKAS_PERSEN = findColByHeader(['PROGRES_BERKAS_PERSEN'], qcAwalStartIdx + 13);
  record.KONSINYASI = findColByHeader(['KONSINYASI'], qcAwalStartIdx + 14);
  record.LINK_DOKUMENTASI_BIDANG_4 = findColByHeader(['LINK_DOKUMENTASI_BIDANG_4'], qcAwalStartIdx + 15);

  // Automatically compact (shift-left) buildings and plants so any empty slots/gaps in the spreadsheet
  // are eliminated and all occupied plants + their keterangan align from slot #1 without holes
  record.buildings = compactBuildingsArray(record.buildings);
  record.plants = compactPlantsArray(record.plants);

  return record as LandRecord;
};

export const createEmptyRecord = (): LandRecord => {
  const buildings: BuildingData[] = Array.from({ length: 8 }, () => ({ luas: "", bentuk: "", jenis: "" }));
  const plants: PlantData[] = Array.from({ length: 30 }, () => ({
    jenis: "", sudah_menghasilkan: "", belum_menghasilkan: "", kecil: "", sedang: "", besar: "", keterangan: ""
  }));

  return {
    CODE: "", DESA: "", SPAN: "", NOBID: "", LUAS: "",
    PENUTUP_LAHAN: "", STATUS_PENUTUP_LAHAN: "", STATUS_KEPEMILIKAN: "",
    NAMA: "", NIK: "", TTL: "", JENIS_KELAMIN: "",
    ALAMAT_KTP_BARIS_1: "", ALAMAT_KTP_BARIS_2: "", ALAMAT_KTP_BARIS_3: "", ALAMAT_KTP_BARIS_4: "",
    PEKERJAAN: "", JENIS_ALAS_HAK: "", NOMER_HAK: "", NAMA_ALAS_HAK: "", LUAS_YANG_ADA_PADA_ALAS_HAK: "", KETERANGAN_ALAS_HAK: "",
    buildings,
    plants,
    STATUS_DESA: "", STATUS_KEPALA: "", NAMA_KADES: "", NAMA_SAKSI_1: "", NAMA_SAKSI_2: "",
    nama_tim_1: "", nama_tim_2: "", TANGGAL_PELAKSANAAN: "", KECAMATAN: "", KABUPATEN: "",
    KONFIRMASI_BPN: "", PROGRES_PEMBERKASAN: "", PROGRES_UPLOAD_TRABAS: "", KEKURANGAN_BERKAS: "", KETERANGAN: "",
    LINK_KTP: "", LINK_KK: "", LINK_ALAS_HAK: "", LINK_PERALIHAN_HAK: "",
    QC_STATUS: "PENDING", QC_NOTES: "", QC_BY: "", QC_DATE: "",
    ID_UNIK: `ID-${Math.random().toString(36).substring(2, 11).toUpperCase()}`,
    JENIS_PERALIHAN_HAK: "",
    LINK_JUAL_BELI: "",
    LINK_KETERANGAN_WARIS: "",
    LINK_KUASA_WARIS: "",
    LINK_SURAT_KUASA: "",
    LINK_KET_BEDA_NAMA: "",
    LINK_WAKAF: "",
    LINK_KLAIM_TANAMAN: "",
    LINK_KLAIM_BANGUNAN: "",
    LINK_DOKUMEN_LAIN: "",
    LINK_DOKUMENTASI_BIDANG: "",
    LINK_DOKUMENTASI_BIDANG_2: "",
    LINK_DOKUMENTASI_BIDANG_3: "",
    LINK_DOKUMENTASI_BIDANG_4: "",
    LINK_WAJAH_PEMILIK: "",
    DRIVE_FOLDER_ID: "",
    BATAS_UTARA: "",
    BATAS_SELATAN: "",
    BATAS_TIMUR: "",
    BATAS_BARAT: "",
    TTD_SAKSI_1: "",
    TTD_SAKSI_2: "",
    TTD_TIM_1: "",
    TTD_TIM_2: "",
    TTD_KADES: "",
    CAP_DESA: "",
    TTD_PEMILIK: "",
    AJUKAN_QC: "BELUM",
    DIAJUKAN_OLEH: "",
    TGL_AJUKAN_QC: "",
    CATATAN_PENGINPUT: "",
    CEK_KTP: "",
    CEK_KK: "",
    CEK_ALAS_HAK: "",
    CEK_DOKUMEN_PENDUKUNG: "",
    CEK_SELFI: "",
    CEK_PHOTO_INVENTARISASI: "",
    CEK_FORM_INVENTARISASI: "",
    BERKAS_FASUM: "-",
    STATUS_KELENGKAPAN_BERKAS: "BELUM LENGKAP",
    PROGRES_BERKAS_PERSEN: "0,0%",
    KONSINYASI: ""
  };
};

export function compareLandRecords(a: LandRecord, b: LandRecord): number {
  // Sort by DESA first (case-insensitive, natural sort)
  const desaA = a.DESA || '';
  const desaB = b.DESA || '';
  const desaComp = desaA.localeCompare(desaB, undefined, { numeric: true, sensitivity: 'base' });
  if (desaComp !== 0) return desaComp;

  // Sort by SPAN second (case-insensitive, natural sort)
  const spanA = a.SPAN || '';
  const spanB = b.SPAN || '';
  const spanComp = spanA.localeCompare(spanB, undefined, { numeric: true, sensitivity: 'base' });
  if (spanComp !== 0) return spanComp;

  // Sort by NOBID third (case-insensitive, natural sort)
  const nobidA = a.NOBID || '';
  const nobidB = b.NOBID || '';
  return nobidA.localeCompare(nobidB, undefined, { numeric: true, sensitivity: 'base' });
}

export interface OperatorConfig {
  id: string; // Document/username ID
  username: string;
  password?: string; // Stored in plain text for simplicity as requested/used in this admin setup
  name: string;
  role: 'ADMIN' | 'FIELD' | 'QC' | 'QC_ONLY';
  projectId: string; // The specific project ID they are restricted to (or 'all')
  assignedDesas?: string[]; // Optional list of assigned Villages (Desa); empty/undefined = all villages
  createdAt: number;
}

export interface DataIntegrityLog {
  timestamp: number;
  projectId: string;
  spreadsheetCount: number;
  cacheCount: number;
  difference: number;
  status: 'CONSISTENT' | 'INCONSISTENT';
  message: string;
}

export interface ActivityLog {
  id?: string;
  projectId: string;
  projectName: string;
  timestamp: number;
  userEmail: string;
  operatorName?: string;
  userRole: string;
  actionType: 'CREATE' | 'UPDATE' | 'UPLOAD' | 'QC' | 'ESDM_APPROVAL';
  details: string;
  recordCode: string;
}

// Types for Menu 1.4: Resume Project (Per Desa) - Sesuai Permen ESDM No. 13 Tahun 2025
export type StageStatus = 'BELUM' | 'PROSES' | 'SELESAI';

export interface VillageStageDoc {
  pdfUrl?: string;
  pdfName?: string;
  docPhotos?: string[]; // Array of base64 or drive URLs (Wajib minimal 4 foto dokumentasi)
  driveFolderId?: string;
  driveFolderUrl?: string;
  date?: string; // Tanggal Mulai / Tanggal Pelaksanaan / Tanggal BA
  endDate?: string; // Tanggal Selesai (misal: selesai Pengumuman 7 HK atau terbit Register BAPT)
  nomorDokumen?: string; // Nomor BA / Nomor Pengumuman / Nomor Register BAPT ESDM
  jumlahKeberatan?: number; // Khusus Tahap Pengumuman (Pasal 28 / Lampiran XI)
  statusKeberatan?: 'TIDAK_ADA' | 'DITERIMA' | 'DITOLAK'; // Sesuai Lampiran XII BA Inventarisasi Ulang
  status: StageStatus;
  notes?: string;
}

export interface VillageResume {
  id: string; // `${projectId}_${desaName}`
  projectId: string;
  desaName: string;
  kecamatan?: string;
  kabupaten?: string;
  // Data Pra-Akuisisi (Sebelum Akuisisi Lapangan Dimulai - Lampiran V & Peta Rencana Jalur)
  targetSpan?: number; // Jumlah span menara/tiang di desa ini (Lampiran V & XIII)
  daftarSpan?: string; // Rincian nomor span (misal: T.01 - T.08)
  estimasiBidangAwal?: number; // Estimasi jumlah bidang pada tahap Pendataan Awal / GeoJSON
  jadwalMulai?: string; // Jadwal mulai pemeriksaan rencana jalur (Lampiran V)
  jadwalSelesai?: string; // Jadwal selesai pemeriksaan rencana jalur (Lampiran V)
  namaKades?: string; // Nama Kepala Desa / Lurah penandatangan BA & BAPT
  namaCamat?: string; // Nama Camat penandatangan BA Sosialisasi & BAPT
  namaPjt?: string; // Nama Penanggung Jawab Teknik (Analis Utama/Teknisi Utama - Lampiran XIII & XIV)
  okupasiPjt?: string; // Okupasi Jabatan PJT
  noSertifikatPjt?: string; // Nomor Sertifikat Kompetensi PJT
  driveFolderId?: string; // ID folder Google Drive khusus untuk desa ini
  // 7 Tahapan Pemeriksaan Rencana Jalur Transmisi sesuai Permen ESDM No. 13 Tahun 2025 (Pasal 13 - Pasal 30)
  pendataanAwal?: VillageStageDoc;          // 1. Pendataan Awal & Rencana Pelaksanaan (Pasal 16 & Lampiran V)
  baSosialisasiAwal: VillageStageDoc;       // 2. Sosialisasi Rencana Jalur di Kantor Desa/Kelurahan (Pasal 17 & Lampiran VI)
  surveiPemetaan?: VillageStageDoc;         // 3. Survei, Pemotretan Udara (1:2000) & Patok ROW 30m (Pasal 18)
  inventarisasiNominatif?: VillageStageDoc; // 4. Inventarisasi, Peta Bidang & Daftar Nominatif (Pasal 19-26 & Lampiran VII, VIII, IX)
  baPengumuman: VillageStageDoc;            // 5. Pengumuman 7 Hari Kerja & BA Inventarisasi Ulang (Pasal 27-28 & Lampiran X, XI, XII)
  lampiranBapt: VillageStageDoc;            // 6. Penyusunan & Penandatanganan BAPT (Pasal 29 & Lampiran XIII)
  registrasiBapt?: VillageStageDoc;         // 7. Permohonan & Penerbitan Nomor Register BAPT ESDM (Pasal 30 & Lampiran XIV)
  // Tahapan lanjutan pasca-BAPT (opsional / kompatibilitas)
  baPenyampaianNilai: VillageStageDoc;      // LHPBK / Penyampaian Nilai
  baSerahTerimaRekening: VillageStageDoc;   // Pembayaran Kompensasi (Lampiran XIX)
  bushClearing: VillageStageDoc;            // Pemeliharaan Ruang Bebas / Bush Clearing
  lastUpdated?: number;
  updatedBy?: string;
}

// Types for Menu 1.5: Surat Instansi
export type AgencyLetterStatus = 'SUDAH_MASUK' | 'ON_PROGRESS' | 'TINDAK_LANJUT' | 'SELESAI';

export interface AgencyLetter {
  id: string;
  projectId: string;
  instansiName: string;
  noSurat: string;
  tanggalSurat: string;
  perihal: string;
  suratPdfUrl?: string;
  suratPdfName?: string;
  driveFolderId?: string; // ID folder Google Drive khusus instansi ini
  driveFolderUrl?: string;
  docPhotos?: string[]; // Dokumentasi / foto tanda terima (Wajib minimal 4 foto)
  status: AgencyLetterStatus;
  catatanTindakLanjut?: string; // Isian manual, misal: harus turun lapangan atau memasukkan surat baru
  picInstansi?: string;
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
}

export interface ResumeStageConfig {
  key: string;
  label: string;
  fullName: string;
  active: boolean;
  hasPdf?: boolean;
  hasPhoto?: boolean;
  color?: string;
  pasalRef?: string;
  lampiranRef?: string;
  slaText?: string;
  description?: string;
}

export const DEFAULT_RESUME_STAGES: ResumeStageConfig[] = [
  { 
    key: 'pendataanAwal', 
    label: '1. Pendataan Awal', 
    fullName: 'Pendataan Awal & Jadwal Rencana Jalur', 
    active: true, 
    hasPdf: true, 
    hasPhoto: false, 
    color: 'text-slate-300',
    description: 'Pendataan awal daftar desa, target span, dan jadwal rencana pelaksanaan di koridor jalur transmisi.'
  },
  { 
    key: 'baSosialisasiAwal', 
    label: '2. Sosialisasi Desa', 
    fullName: 'Sosialisasi Rencana Jalur', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-amber-400',
    description: 'Pelaksanaan sosialisasi rencana jalur transmisi di Kantor Desa/Kelurahan beserta Berita Acara Sosialisasi.'
  },
  { 
    key: 'surveiPemetaan', 
    label: '3. Survei & Pemetaan', 
    fullName: 'Survei, Pemotretan Udara & Patok ROW', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-cyan-400',
    description: 'Survei lapangan, pemotretan udara peta koridor desa, serta pemasangan tanda batas/patok jalur ROW.'
  },
  { 
    key: 'inventarisasiNominatif', 
    label: '4. Inventarisasi & Nominatif', 
    fullName: 'Inventarisasi & Pemberkasan Bidang (Otomatis Database)', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-emerald-400',
    description: 'Terisi otomatis dari Database Lahan berdasarkan jumlah berkas per bidang yang telah selesai (Progres Pemberkasan = SELESAI).'
  },
  { 
    key: 'baPengumuman', 
    label: '5. Pengumuman', 
    fullName: 'Pengumuman & Inventarisasi Ulang', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-sky-400',
    description: 'Pengumuman Peta Bidang & Daftar Nominatif di Kantor Desa/Kelurahan serta tindak lanjut sanggahan/keberatan warga.'
  },
  { 
    key: 'lampiranBapt', 
    label: '6. Penyusunan BAPT', 
    fullName: 'Penyusunan & Penandatanganan BAPT', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-purple-400',
    description: 'Penyusunan dan penandatanganan Berita Acara Pemeriksaan Rencana Jalur Transmisi (BAPT) beserta lampiran Peta Bidang & Daftar Nominatif.'
  },
  { 
    key: 'registrasiBapt', 
    label: '7. Registrasi BAPT', 
    fullName: 'Registrasi BAPT', 
    active: true, 
    hasPdf: true, 
    hasPhoto: false, 
    color: 'text-rose-400',
    description: 'Pengajuan dan penerbitan Nomor Register BAPT.'
  },
  { 
    key: 'baPenyampaianNilai', 
    label: '8. Sosialisasi Penyampaian Nilai', 
    fullName: 'Sosialisasi Penyampaian Nilai', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-indigo-400',
    description: 'Sosialisasi dan penyampaian nilai hasil penilaian kompensasi tanah, bangunan, dan tanaman kepada pemilik lahan.'
  },
  { 
    key: 'baSerahTerimaRekening', 
    label: '9. Sosialisasi Pembayaran', 
    fullName: 'Sosialisasi Pembayaran', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-teal-400',
    description: 'Sosialisasi mekanisme pembayaran kompensasi, pengumpulan buku rekening, dan pelaksanaan pembayaran.'
  },
  { 
    key: 'bushClearing', 
    label: '10. Bush Clearing', 
    fullName: 'Bush Clearing', 
    active: true, 
    hasPdf: true, 
    hasPhoto: true, 
    color: 'text-lime-400',
    description: 'Pelaksanaan pembersihan ruang bebas (Bush Clearing / tebang tanam tumbuh) pada koridor jalur transmisi.'
  }
];

export const getAgencyLetterSheetHeaders = (): string[] => [
  "NO",
  "ID_SURAT",
  "INSTANSI",
  "NO_SURAT",
  "TANGGAL_SURAT",
  "PERIHAL",
  "STATUS",
  "CATATAN_TINDAK_LANJUT",
  "PIC_INSTANSI",
  "LINK_PDF_SURAT",
  "LINK_FOTO_DOKUMENTASI",
  "LINK_FOLDER_INSTANSI_DRIVE",
  "DIPERBARUI_OLEH",
  "TERAKHIR_DIPERBARUI"
];

export type CoordinateProjectionId =
  | 'AUTO_UTM'
  | 'UTM_46N' | 'UTM_47N' | 'UTM_48N' | 'UTM_49N' | 'UTM_50N' | 'UTM_51N' | 'UTM_52N' | 'UTM_53N' | 'UTM_54N'
  | 'UTM_46S' | 'UTM_47S' | 'UTM_48S' | 'UTM_49S' | 'UTM_50S' | 'UTM_51S' | 'UTM_52S' | 'UTM_53S' | 'UTM_54S'
  | 'TM3_46_2'
  | 'TM3_47_1' | 'TM3_47_2'
  | 'TM3_48_1' | 'TM3_48_2'
  | 'TM3_49_1' | 'TM3_49_2'
  | 'TM3_50_1' | 'TM3_50_2'
  | 'TM3_51_1' | 'TM3_51_2'
  | 'TM3_52_1' | 'TM3_52_2'
  | 'TM3_53_1' | 'TM3_53_2'
  | 'TM3_54_1'
  | 'WGS84_DD'
  | 'WGS84_DMS';

export type VendorHeaderPreset = 'SURVEYOR_INDONESIA' | 'PLN' | 'VENTURA' | 'CUSTOM';

export type HeaderLayoutMode = 'THREE_LOGOS' | 'TWO_LOGOS_WITH_TEXT' | 'CUSTOM_TEXT_ONLY';

export type InventoryPhotoLayoutMode = 'THREE_INLINE' | 'FOUR_GRID_2X2';

export type InventoryTemplateStyle = 'STANDARD' | 'BANGKINANG_PETAPAHAN';

export interface InventoryFormPdfConfig {
  vendorPreset?: VendorHeaderPreset;
  headerMode?: HeaderLayoutMode;
  headerLeftLogoUrl?: string;
  headerCenterLogoUrl?: string;
  headerRightLogoUrl?: string;
  headerLeftLogoDataUrl?: string;
  headerCenterLogoDataUrl?: string;
  headerRightLogoDataUrl?: string;
  headerCompanyName?: string;
  headerSubTitle?: string;
  headerAddress?: string;
  docTitleLine1?: string;
  docTitleLine2?: string;
  footerPhone?: string;
  footerEmail?: string;
  footerWebsite?: string;
  footerLine1?: string;
  footerLine2?: string;
  footerLeftPrefix?: string;
  coordinateProjection?: CoordinateProjectionId;
  coordinateLabelOverride?: string;
  photoLayoutMode?: InventoryPhotoLayoutMode;
  hidePhotoCaptions?: boolean;
  templateStyle?: InventoryTemplateStyle;
}

export function resolveInventoryTemplateStyle(
  pdfConfig?: InventoryFormPdfConfig | null,
  projectName?: string | null
): InventoryTemplateStyle {
  if (pdfConfig?.templateStyle) return pdfConfig.templateStyle;
  const upperName = String(projectName || '').toUpperCase();
  if (upperName.includes('BANGKINANG') && upperName.includes('PETAPAHAN')) {
    return 'BANGKINANG_PETAPAHAN';
  }
  return 'STANDARD';
}

export function resolveInventoryPhotoLayout(
  pdfConfig?: InventoryFormPdfConfig | null,
  projectName?: string | null
): {
  mode: InventoryPhotoLayoutMode;
  photoCount: 3 | 4;
  hideCaptions: boolean;
  isAutoBangkinangPetapahan: boolean;
} {
  const upperName = String(projectName || '').toUpperCase();
  const isBangkinangPetapahan =
    upperName.includes('BANGKINANG') && upperName.includes('PETAPAHAN');

  const mode: InventoryPhotoLayoutMode =
    pdfConfig?.photoLayoutMode ||
    (isBangkinangPetapahan ? 'FOUR_GRID_2X2' : 'THREE_INLINE');

  const hideCaptions =
    typeof pdfConfig?.hidePhotoCaptions === 'boolean'
      ? pdfConfig.hidePhotoCaptions
      : mode === 'FOUR_GRID_2X2';

  return {
    mode,
    photoCount: mode === 'FOUR_GRID_2X2' ? 4 : 3,
    hideCaptions,
    isAutoBangkinangPetapahan: isBangkinangPetapahan && !pdfConfig?.photoLayoutMode
  };
}

export interface ProjectConfig {
  id: string;
  name: string;
  folderId: string | null;
  uploadsFolderId: string | null; // Folder Berkas Lahan (KTP, KK, Surat Kuasa)
  geojsonFolderId?: string | null; // Folder Berkas GeoJSON
  // 1. Data Lahan (267 Kolom)
  spreadsheetId: string | null;
  publicCsvUrl?: string | null;
  // 2. Resume Project (Per Desa / Kegiatan)
  resumeSpreadsheetId?: string | null;
  resumePublicCsvUrl?: string | null;
  resumeUploadsFolderId?: string | null; // ID Folder Berkas Resume Proyek (PDF & Foto per Desa/Kegiatan)
  resumeStages?: ResumeStageConfig[];
  // 3. Surat Instansi (Per Instansi)
  agencyLetterSpreadsheetId?: string | null;
  agencyLetterPublicCsvUrl?: string | null;
  agencyLetterUploadsFolderId?: string | null; // ID Folder Berkas Surat Instansi (PDF & Foto per Instansi)
  // 4. Konfigurasi Header, Footer & Proyeksi Koordinat Form Inventarisasi PDF (Per Jalur)
  inventoryPdfConfig?: InventoryFormPdfConfig;
  // 5. Foto Udara / Drone COG Google Drive (Per Jalur — 0 MB kuota Firebase)
  aerialCogUrl?: string | null;
  aerialCogFileId?: string | null;
  aerialCogEpsg?: string | null;
  // 6. Short Link Khusus Mode Tamu Per-Jalur (contoh: /t/k4m9x)
  guestSlug?: string | null;
  status?: string;
  webhookUrl?: string;
  geojsonPolylineUrl?: string;
  geojsonPolygonUrl?: string;
  geojsonTowerUrl?: string;
  rawSpreadsheetUrl?: string;
  rawDriveFolderUrl?: string;
}


