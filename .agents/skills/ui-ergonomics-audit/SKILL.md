---
name: ui-ergonomics-audit
description: >-
  Audit dan rapikan UI/UX komponen Project Ventura agar ringkas, ergonomis, dan bebas teks tutorial panjang (AI slop) tanpa mengubah logika bisnis, state, query database, atau format export.
---

# UI Ergonomics & Copy Cleanup Audit

Gunakan skill ini ketika diminta membersihkan teks AI-slop, merampingkan panel/modal, atau memoles ergonomi komponen React di Project Ventura.

## Aturan Keselamatan Wajib
1. **Dilarang mengubah logika inti:** pertahankan seluruh state, handler API/Supabase/Firebase/PostGIS, validasi, serta struktur hasil export PDF/Excel/GeoJSON tetap 100% identik.
2. **Jangan hapus fungsi atau kontrol pengguna:** semua tombol aksi, filter, input, dan opsi tetap harus tersedia dan mudah dijangkau.

## Checklist Audit per Komponen
1. **Pangkas Teks Tutorial & Subjudul Panjang:**
   - Hapus blok `Tips`, `Syarat & Langkah Pakai`, contoh kalimat panjang di bawah toolbar/query, dan keterangan berparagraf di atas form.
   - Pindahkan catatan teknis yang masih berguna ke `title` / tooltip ringkas atau ikon `?`.
2. **Ringkas Label Tombol, Tab, & Field:**
   - Hapus angka langkah berulang (`1. ...`, `2. ...`) dan imbuhan teknis internal (`(PostGIS ST_Split)`, `(ST_UnaryUnion)`, dll.) jika tidak membantu pengguna di layar kerja.
   - Singkat label field yang memiliki contoh di dalam teks label.
3. **Hilangkan Duplikasi Banner & Kartu Bersarang:**
   - Pastikan feedback/status tidak muncul ganda di dua panel bersamaan.
   - Ganti kartu berlapis dengan border warna berbeda-beda menjadi grup netral yang bersih dengan pemisah `border-white/10`.
4. **Verifikasi Akhir:**
   - Jalankan `node .\node_modules\typescript\bin\tsc --noEmit` untuk memastikan nol error TypeScript setelah perubahan UI.
