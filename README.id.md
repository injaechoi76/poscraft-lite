<h1 align="center">POSCraft Lite</h1>

<p align="center">
  <b>Sewa tempat tidak bisa kami turunkan, tapi biaya kasir bisa nol.</b><br>
  Satu installer: kasir · layar dapur · pesan di meja · aplikasi pemilik.
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/injaechoi76/poscraft-lite?label=latest"></a>
  <a href="https://github.com/injaechoi76/poscraft-lite/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/injaechoi76/poscraft-lite/total?label=downloads"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/injaechoi76/poscraft-lite"></a>
  <img alt="Windows 10/11 · Android 7+" src="https://img.shields.io/badge/Windows%2010%2F11%20%C2%B7%20Android%207%2B-blue">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>Bahasa Indonesia</b> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe"><b>Unduh untuk Windows</b></a>
  &nbsp;·&nbsp;
  <a href="#3-pasang-aplikasi-tablet-dan-hp">Aplikasi tablet & HP</a>
  &nbsp;·&nbsp;
  <a href="https://www.injaechoi.me/">Pengembang</a>
</p>

<p align="center">
  Unduh dan coba dulu. Kalau suka, mohon beri <a href="https://github.com/injaechoi76/poscraft-lite">★ bintang di GitHub</a>.
</p>

<p align="center">
  <img src="docs/images/demo.gif" alt="Pesan di tablet meja → langsung muncul di layar dapur → tampilan meja di kasir" width="860">
</p>

---

## Apa itu POSCraft Lite?

**Satu paket kasir (POS) gratis untuk warung, kafe, dan resto kecil.** Pasang di satu PC Windows, PC itu jadi pusat toko. Tablet, HP, dan PC lain yang tersambung ke router Wi-Fi yang sama **menemukan kasir sendiri** dan langsung tersambung.

- **Tanpa biaya bulanan** — open source berlisensi MIT. Biaya aplikasinya nol.
- **Internet mati, toko tetap jualan** — semua data ada di PC toko (SQLite). Tidak ada server cloud.
- **Tersambung tanpa setting** — tablet memasang aplikasi dengan memindai QR di layar kasir, dan menemukan kasir lagi meski router diganti.
- **Siap untuk Indonesia** — PBJT, service charge, pembulatan Rp 100. Juga mendukung PPN Korea. Tampilan dalam 5 bahasa (Bahasa Indonesia · English · 한국어 · 中文 · 日本語).

> Mesin EDC, biaya bank, dan printer dibayar terpisah. "Gratis" artinya aplikasinya.

| Kasir | Layar dapur (KDS) | Pesan di meja |
|---|---|---|
| <img src="docs/images/pos.png" width="300" alt="Layar pesanan kasir"> | <img src="docs/images/kds.png" width="300" alt="Layar dapur"> | <img src="docs/images/table-order.png" width="300" alt="Layar pesan di meja"> |

<sub>Gambar memakai toko contoh (resto tteokbokki Korea) yang bisa dipilih saat instalasi.</sub>

---

## Cocok untuk

- **Toko tunggal** dengan 1–3 kasir dan sampai puluhan meja — resto bayar belakangan maupun kafe/warung bayar di depan
- Toko yang ingin layar dapur, layar panggilan pesanan, dan tablet pesan di meja **tanpa langganan bulanan**
- Toko yang ingin menyimpan data **di PC sendiri**

## Belum cocok untuk

- **Toko yang butuh pembayaran kartu/QRIS tersambung otomatis ke kasir** — integrasi **belum diuji dengan mesin EDC dan penyedia sungguhan.** Semua isian yang dibutuhkan (bank/EDC, payment gateway, QRIS dinamis, cara sambungan, data merchant) sudah ada di layar admin, dan dikunci "segera hadir" sampai pengujian selesai. Sementara itu, bayar di mesin EDC atau aplikasi QRIS lalu ketik nomor persetujuan di kasir (lihat "Yang sudah bisa" di bawah).
- **Waralaba yang mengelola banyak cabang dari satu layar** — POSCraft Lite untuk toko tunggal. Untuk banyak cabang, gunakan [**proyek utama POSCraft**](https://www.poscraft.biz/).
- **iPhone / iPad** — aplikasi saat ini hanya Android. Versi iPhone / iPad sedang direncanakan.

---

## Isi paket

| Bagian | Di mana | Fungsi |
|---|---|---|
| **Kasir** (utama · tambahan) | PC Windows | Pesanan meja (bayar belakangan) dan bayar di depan dengan nomor panggilan, bungkus, bayar item pilihan lebih dulu, diskon dan retur (hak akses · persetujuan pemilik), kas dan tutup harian, cetak struk dan tiket dapur (ESC/POS), layar pelanggan di monitor kedua |
| **Layar dapur (KDS), 4 jenis** | Tablet Android atau monitor PC | ① Dapur (masak · selesai · stok habis) ② Pelayan ③ Layar pengambilan (nomor dipanggil dengan suara perangkat) ④ Ringkasan |
| **Pesan di meja** | Tablet Android | Tamu memesan di meja, memanggil pelayan, menandai bungkus. 3 tata letak mendatar dan 2 tegak, mode kios |
| **Aplikasi pemilik** | HP Android | Omzet hari ini, persetujuan diskon/retur dari jauh, tombol stok habis, notifikasi retur dan dapur terlambat, kunci sidik jari. Dari luar toko memakai akun Cloudflare gratis **milik pemilik sendiri** (opsional, mati secara bawaan) |
| **Admin web** | Browser di dalam toko | Hari ini, laporan penjualan · tutup harian · pajak (Excel), pengaturan toko, produk · opsi, stasiun · printer, tata letak meja, iklan (foto · video), member (poin · stempel, bisa dimatikan), karyawan · absensi, backup otomatis (simpan 15 atau 30 hari) |

**Susunan**: semua di satu PC (1-PC, disarankan) atau dipisah jadi PC kasir dan PC admin (2-PC). Dipilih saat instalasi.

---

## Yang sudah bisa · yang belum

> Tidak ada nomor persetujuan palsu. Yang ditulis "bisa" memang bisa.

| Hal | Status |
|---|---|
| Pesanan · meja · bungkus · bayar item pilihan · retur · tutup harian | **Bisa** — layar, jendela bayar, struk, tutup harian, dan laporan dicek cocok sampai rupiah terakhir dengan tes otomatis dan simulator sehari toko |
| Kartu · QRIS · e-wallet (saat ini) | **Input manual** — bayar di EDC atau aplikasi QRIS, lalu ketik nomor persetujuan. Aplikasi tidak pernah mengarang nomor persetujuan |
| Retur struk yang dibayar kartu | **Bisa (manual)** — batalkan pembayaran kartu di EDC, tagih ulang sisanya, lalu masukkan nomor persetujuan baru. Struk kartu terpisah dicetak (mulai v0.1.1) |
| Retur struk yang memakai poin | **Bisa** — uang yang dikembalikan dibulatkan ke Rp 100, selisihnya dikembalikan sebagai poin (mulai v0.1.1) |
| Integrasi pembayaran otomatis (QRIS dinamis · bank ECR · PG) | **Segera** — QRIS lebih dulu. Isian sudah ada di layar admin, dikunci "segera hadir" sampai diuji dengan mesin dan penyedia sungguhan |
| Tamu bayar langsung dari tablet meja | **Segera** — saat ini tamu bayar di kasir |
| Update otomatis aplikasi tablet | **Bisa** — kasir membagikan versi baru lewat Wi-Fi toko (tanpa internet, tanpa Play Store) |
| Susunan 2-PC | **Dalam uji** — baru diuji di simulator, belum di dua PC sungguhan |
| Aplikasi pemilik dari luar toko | **Bisa** — PC toko harus menyala |
| Aplikasi iPhone · iPad | **Direncanakan** — saat ini hanya Android |
| Banyak cabang | Di luar Lite — gunakan [**proyek utama POSCraft**](https://www.poscraft.biz/) |

---

## Instalasi

### Yang dibutuhkan

- **PC toko**: Windows 10 / 11 (64-bit)
- **Satu router Wi-Fi** — semua perangkat harus tersambung ke router yang sama
- (Opsional) Tablet dan HP **Android 7.0+** — tetap rapi di tablet lama (WebView 83)
- (Opsional) **Printer struk / dapur** — printer yang terpasang di Windows atau printer jaringan (IP), ESC/POS

### 1. Pasang di PC toko

1. [**Unduh installer**](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe) (sekitar 150 MB — tiga aplikasi Android sudah ada di dalamnya)
2. Jalankan. Layar installer **masih berbahasa Korea** — pilih pilihan pertama di tiap halaman:
   - peran: **1-PC 통합** (semua di PC ini)
   - negara: **Indonesia**
   - data awal: **샘플 매장으로 시작** (mulai dengan toko contoh)
3. Setelah selesai, kasir terbuka dalam Bahasa Indonesia. **Ganti PIN bawaan** sesuai petunjuk — toko belum bisa jualan sebelum PIN diganti

Toko contoh (menu, meja, iklan) disediakan supaya mudah melihat cara mengatur. Di admin web, **[Ulangi pengaturan awal]** (kiri bawah) bisa menghapus contoh atau mengosongkan penjualan uji sebelum buka.

### 2. Jika muncul "Windows melindungi PC Anda"

Installer belum ditandatangani (code signing gratis untuk open source sedang diurus). Klik **Info selengkapnya → Tetap jalankan**.

- Untuk memeriksa file: cocokkan hasil `Get-FileHash .\POSCraft-Lite-Setup.exe` di PowerShell dengan `SHA256SUMS.txt` di halaman rilis.
- Installer meminta hak administrator untuk membuat aturan firewall yang hanya terbuka di jaringan toko (TCP 4110 · 4120, UDP 41234). Dihapus saat aplikasi dihapus.
- Jika "Smart App Control" di Windows 11 menyala, installer bisa diblokir — lihat [Tanya jawab](#tanya-jawab).

### 3. Pasang aplikasi tablet dan HP

**Tidak perlu mengunduh APK terpisah** — sudah ada di PC kasir.

- **Paling mudah**: pindai **QR instalasi** di layar kasir dengan browser tablet (`http://<IP kasir>:4110/install`). Tanpa internet, tanpa Play Store.
- **Banyak tablet sekaligus**: Admin web > Pengaturan toko > Server · aplikasi pemilik · tablet > **Pasang tablet**. Memasang aplikasi, menjalankan otomatis, dan (opsional) mengunci mode kios. "Wireless debugging (ADB)" di tablet harus menyala.
- Aplikasi menemukan kasir sendiri, dan update berikutnya juga diambil dari kasir.

APK tanpa kasir:

| Aplikasi | Unduh |
|---|---|
| Dapur · pelayan · pengambilan · ringkasan (KDS) | [POSCraft-Lite-KDS.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-KDS.apk) |
| Pesan di meja | [POSCraft-Lite-TableOrder.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-TableOrder.apk) |
| Aplikasi pemilik | [POSCraft-Lite-Owner.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Owner.apk) |

SHA-256 sertifikat tanda tangan APK: `49:7E:4C:F3:11:52:F7:FD:FF:F3:48:71:27:7A:17:DD:46:DB:BE:D8:F8:80:FA:5A:78:C8:45:97:19:56:1C:FA` (CN=POSCraft Lite, O=IJ Choi)

---

## Tanya jawab

<details>
<summary><b>Benar gratis? Nanti ditagih?</b></summary>

Lisensinya MIT: siapa pun boleh memakai, mengubah, dan membagikan secara gratis. Tidak ada server perusahaan yang dilewati data toko, jadi tidak ada yang perlu ditagih. Jika akses dari luar toko dinyalakan, yang dipakai adalah akun Cloudflare gratis **milik pemilik sendiri** (dalam batas gratis).
</details>

<details>
<summary><b>Kalau internet mati?</b></summary>

Selama router toko menyala, pesanan, layar dapur, pesan di meja, dan pembayaran (input manual) tetap jalan. Internet hanya dibutuhkan untuk membuka aplikasi pemilik dari luar toko.
</details>

<details>
<summary><b>Instalasi 2-PC: bisakah PC admin berada di luar toko?</b></summary>

Hanya lewat VPN seperti Tailscale. Port forwarding di router toko tidak didukung — kasir menolak koneksi dari IP publik, karena fitur perangkat dan kunci sinkronisasi akan terbuka ke internet.

1. Pasang Tailscale (atau VPN lain yang memberi alamat `100.x.x.x`) di PC kasir utama dan PC admin, lalu masuk ke VPN yang sama di kedua PC.
2. Di PC kasir utama, jalankan sekali menu Start → POSCraft Lite → **Izinkan PC admin di luar toko (VPN)** (Windows meminta izin; nama pintasan mengikuti negara toko — di toko Korea: **매장 밖 관리자 PC 허용(VPN)**). Hanya TCP 4110 dari rentang VPN yang dibuka.
3. Di PC admin, buka web admin → Pengaturan → Tautan 2-PC dan ketik alamat VPN PC kasir utama (`100.x.x.x`) di [Alamat kasir utama]. Jika sudah tertaut, pakai [Ubah alamat kasir utama] — tidak ditautkan ulang dan perubahan yang belum terkirim tetap dikirim.
4. Saat menautkan pertama kali, masukkan nomor karyawan dan PIN pemilik.
</details>

<details>
<summary><b>Bagaimana bayar dengan kartu dan QRIS?</b></summary>

Untuk saat ini, bayar dengan mesin EDC atau aplikasi QRIS yang biasa dipakai, lalu ketik nomor persetujuan di jendela bayar kasir. Isian untuk integrasi otomatis sudah ada di layar admin, tetapi tetap dikunci "segera hadir" sampai diuji dengan mesin dan penyedia sungguhan. QRIS lebih dulu. Kami hanya membuka integrasi yang sudah diuji.
</details>

<details>
<summary><b>Bagaimana retur kalau pelanggan bayar pakai kartu?</b></summary>

Jika barang yang diretur dibayar dengan kartu, seluruh pembayaran kartu itu dibatalkan di EDC dan jumlah tanpa barang retur ditagih ulang. Kasir menuntun langkahnya (batalkan → tagih ulang → masukkan nomor persetujuan baru) dan mencetak struk kartu terpisah. Jika ada beberapa kartu (split bill), kartu terakhir lebih dulu; bagian yang tidak tertutup kartu dikembalikan tunai.
</details>

<details>
<summary><b>Data toko di mana, dan backup-nya?</b></summary>

Di file SQLite dalam `%APPDATA%\POSCraft-Lite` di PC toko (PC admin + DB pada 2-PC memakai `poscraft-lite-admin.sqlite`). Foto dan video iklan yang diunggah ada di folder `media` di sebelahnya.

**Backup** — backup dibuat otomatis setiap kali hari ditutup, bersama foto dan iklan baru; [Jalankan backup sekarang] di jendela [Pengaturan backup otomatis] admin web bisa dipakai kapan saja. Backup lebih dari 15 atau 30 hari dihapus sendiri. **Simpan folder backup di perangkat di luar PC toko** (USB, folder sinkron seperti OneDrive) — folder `backup` bawaan ada di disk yang sama, jadi jika disk rusak backup ikut hilang.

**Pulihkan di admin web** — di PC kasir utama, masuk sebagai pemilik toko, buka [Pengaturan backup otomatis] (kiri bawah) → [Pulihkan dari cadangan…], pilih backup, periksa apa yang akan hilang (penjualan dan retur setelah waktu itu, serta peringatan jika nomor struk di hari usaha yang sama akan dipakai lagi), lalu masukkan nomor karyawan dan PIN pemilik. Hari harus sudah ditutup dan tautan 2-PC harus dilepas dulu. Data saat ini dicadangkan dulu, foto dan iklan yang hilang disalin kembali, lalu program kasir dibuka ulang untuk beralih (DB lama disimpan di folder `before-restore-<waktu>`).

**Memulihkan secara manual** (hanya jika program tidak mau terbuka):

**Pindahkan `poscraft-lite.sqlite` bersama `poscraft-lite.sqlite-wal` dan `poscraft-lite.sqlite-shm` — selalu ketiganya.** Jika hanya file utama yang diganti dan `-wal` / `-shm` lama tertinggal, SQLite menerapkan ulang perubahan lama di atas backup dan pemulihan batal tanpa peringatan (DB tetap tampak sehat).

1. Tutup program kasir sepenuhnya (tidak ada `POSCraft-Lite.exe` di Task Manager).
2. Buka `%APPDATA%\POSCraft-Lite` di File Explorer dan pindahkan ketiga file itu ke folder lain (simpan — jangan dihapus).
3. Salin backup `poscraft-lite-backup-<waktu>.sqlite` ke sana dan ganti namanya menjadi `poscraft-lite.sqlite`. Pastikan tidak ada file `-wal` / `-shm` tersisa.
4. Di PC baru, salin juga isi `backup\media` ke `media` (di toko 2-PC, `%APPDATA%\POSCraft-Lite\media` di PC admin juga berisi foto yang sama).
5. Nyalakan kasir lagi. Penjualan setelah backup hilang; 2-PC: memulihkan kasir utama membuat PC admin mengambil ulang semua data darinya (perubahan menu di PC admin setelah backup juga bisa ikut kembali).
</details>

<details>
<summary><b>Bagaimana cara update?</b></summary>

Jalankan installer baru. Data toko dan pengaturan peran tetap; hanya aplikasinya yang berganti. Aplikasi tablet update sendiri setelah kasir di-update.
</details>

<details>
<summary><b>Windows 11 memblokir (Smart App Control)</b></summary>

Fitur Windows ini memblokir aplikasi baru yang belum ditandatangani. Code signing sedang diurus. Sementara itu pengaturannya ada di Keamanan Windows > Kontrol aplikasi & browser. Mengubahnya memengaruhi keamanan PC — jika ragu, tanyakan di [Discussions](https://github.com/injaechoi76/poscraft-lite/discussions).
</details>

---

> Untuk pengembang, penulis, dan lisensi: lihat [README.md](README.md#for-developers) (bahasa Inggris).
