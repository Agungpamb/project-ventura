---
description: Aturan standar UI/UX bersih, ergonomis, dan bebas teks tutorial panjang (anti AI slop) untuk Project Ventura.
---

# Standar UI/UX & Copywriting (Clean UI, Anti AI Slop)

Terapkan aturan ini pada setiap perubahan komponen antarmuka di repository ini, tanpa mengubah logika bisnis, query database, ataupun format export data.

## 1. Anti Teks Tutorial & Microcopy Panjang
- **Dilarang menaruh kotak panduan/tutorial permanen** di area kerja utama (`Tip: ...`, `Langkah Pakai: 1... 2... 3...`, atau paragraf penjelas `Fitur ini berfungsi untuk...`).
- **Gunakan label pendek & lugas:**
  - Tombol aksi maksimal 1–3 kata kerja (`Potong`, `Gabung`, `Simpan`, `Preview`, `Terapkan`, `Reset`).
  - Judul section maksimal 2–4 kata tanpa penjelasan dalam kurung yang bertele-tele.
  - Label field form cukup nama field yang jelas (`No. Bidang`, `Nama Awal`, `Symbology`), tanpa contoh panjang di dalam label.
- **Informasi teknis opsional** (jika memang dibutuhkan pengguna baru) letakkan di atribut `title` atau ikon `?` ringkas, bukan memenuhi layar kerja.
- **Empty state & notifikasi singkat:** maksimal 1 kalimat padat (`Belum ada poligon dipilih.`). Hindari pengulangan banner notifikasi yang sama di dua tempat sekaligus.

## 2. Tata Letak Tenang & Ergonomis
- **Kurangi kotak bersarang (*nested cards*) dan border warna-warni ("pelangi"):** gunakan permukaan netral (`slate-900` / `slate-950` dengan border `border-white/10`) sebagai dasar, dan sisakan warna aksen hanya untuk aksi utama atau status penting.
- **Hierarki aksi jelas:** bedakan dengan tegas antara aksi primer (solid accent), sekunder (surface netral), dan destruktif (merah halus/hover merah).
- **Kenyamanan kerja cepat:** jaga kerapatan (*density*) dan jarak antar-elemen tetap nyaman diklik serta mudah dipindai mata saat bekerja berjam-jam di lapangan atau meja drafter.
