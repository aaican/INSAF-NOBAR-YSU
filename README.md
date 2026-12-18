# INSAF-NOBAR-YSU

Aplikasi pemesanan tiket **NOBAR AMAL "The Sun Gazer"** — CGV fX Sudirman, Sabtu 26 Desember 2026, pukul 09.30 WIB.
Harga **Rp 100.000** per kursi (tiket + donasi Palestina). Penyelenggara: Yayasan Satu Umat · Silah Ukhuwah Majelis 70.

## Fitur

1. **Halaman info film** bergaya halaman judul layanan streaming: backdrop poster, judul, jadwal, harga, cara pesan, dan info pembayaran.
2. **Data pemesan wajib**: pemesan mengisi nama dan nomor WhatsApp (divalidasi, format Indonesia) sebelum bisa membuka halaman pilih kursi.
3. **Denah kursi interaktif** sesuai denah studio (baris J–B kursi 3–17, baris A kursi 1–18; total 138 kursi). Nomor kursi bisa diklik langsung, lengkap dengan tombol zoom `F / + / -`.
4. **Kursi terkunci**: kursi yang sudah dipesan tidak bisa diklik atau dipesan lagi. Server menolak pemesanan ganda dan denah diperbarui otomatis setiap 5 detik.
5. **Halaman sukses**: notifikasi pemesanan berhasil, kode pemesanan, rincian kursi dan total, instruksi transfer ke Bank Muamalat, serta tombol konfirmasi via WhatsApp. Di halaman yang sama ada tombol **Dashboard Admin**.
6. **Dashboard admin** (login khusus admin) berisi statistik, daftar pemesanan (cari & filter), tandai lunas, batalkan pemesanan (kursi kembali tersedia), denah kursi terisi, dan unduh laporan CSV (bisa dibuka di Excel).

## Login admin

| Username | Password     |
|----------|--------------|
| `ysu70`  | `Bulungan70` |

Kredensial bisa diganti tanpa mengubah kode lewat environment variable `ADMIN_USER` dan `ADMIN_PASS`.

## Menjalankan secara lokal

Butuh **Node.js 18+**.

```bash
npm install
npm start
```

Buka http://localhost:3000. Halaman yang tersedia:

| URL        | Halaman                      |
|------------|------------------------------|
| `/`        | Info film + form data pemesan |
| `/seats`   | Pilih tempat duduk           |
| `/success` | Notifikasi pemesanan berhasil |
| `/admin`   | Login & dashboard admin      |

Menjalankan tes:

```bash
npm test
```

## Konfigurasi (opsional)

| Variabel         | Default        | Keterangan |
|------------------|----------------|------------|
| `PORT`           | `3000`         | Port server |
| `DATA_DIR`       | `./data`       | Folder penyimpanan `bookings.json` |
| `ADMIN_USER`     | `ysu70`        | Username admin |
| `ADMIN_PASS`     | `Bulungan70`   | Password admin |
| `DATABASE_URL` / `POSTGRES_URL` | kosong | Alamat database PostgreSQL (mis. Neon). Jika diisi, data disimpan di database. |
| `SESSION_SECRET` | dibuat otomatis | Kunci tanda tangan sesi (disimpan di database, atau di `data/.secret` saat memakai file) |

## Penyimpanan data

- **Dengan `DATABASE_URL`** (wajib untuk Vercel): data disimpan di PostgreSQL/Neon. Tabel `bookings`, `booked_seats` dan `app_settings` dibuat otomatis saat pertama kali dipakai. Setiap kursi menjadi kunci unik di `booked_seats`, sehingga satu kursi tidak mungkin terjual dua kali, sekalipun Vercel menjalankan beberapa server sekaligus.
- **Tanpa `DATABASE_URL`**: data disimpan di `data/bookings.json` (tidak ikut ke git). Cara ini hanya cocok untuk satu server dengan disk permanen (VPS/lokal).

Di Vercel, pastikan database Neon terhubung ke proyek sehingga variabel `DATABASE_URL` tersedia untuk Production, lalu deploy ulang.

## Struktur

```
server.js            Server HTTP + API
storage.js           Penyimpanan data (PostgreSQL/Neon atau file JSON)
public/index.html    Halaman info film
public/seats.html    Halaman pilih kursi
public/success.html  Halaman pemesanan berhasil
public/admin.html    Dashboard admin
public/css/style.css Tampilan
public/js/*.js       Logika tiap halaman
public/img/          Poster, backdrop, dan gambar denah asli
test/api.test.js     Tes API
```
