'use strict';
/**
 * Server pemesanan tiket NOBAR AMAL "The Sun Gazer".
 * Tanpa dependensi eksternal: hanya modul bawaan Node.js (>= 18).
 *
 * Jalankan:  node server.js   (default http://localhost:3000)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'bookings.json');
const SECRET_FILE = path.join(DATA_DIR, '.secret');

// Kredensial admin (bisa ditimpa lewat environment variable).
const ADMIN_USER = process.env.ADMIN_USER || 'ysu70';
const ADMIN_PASS = process.env.ADMIN_PASS || 'Bulungan70';

const MAX_SEATS_PER_ORDER = 10;
const CUSTOMER_TOKEN_TTL = 2 * 60 * 60 * 1000; // 2 jam
const ADMIN_TOKEN_TTL = 12 * 60 * 60 * 1000; // 12 jam

// ---------------------------------------------------------------------------
// Data acara & denah kursi (sesuai poster dan gambar denah)
// ---------------------------------------------------------------------------
const EVENT = {
  title: 'The Sun Gazer',
  subtitle: 'Cinta Dari Langit',
  eventName: 'NOBAR AMAL "The Sun Gazer"',
  director: 'Jastis Arimba',
  venue: 'CGV fX Sudirman',
  date: '2026-12-26',
  dateLabel: 'Sabtu, 26 Desember 2026',
  time: '09.30 WIB',
  price: 100000,
  priceNote: 'Termasuk tiket + donasi Palestina',
  organizer: 'Yayasan Satu Umat · Silah Ukhuwah Majelis 70',
  bank: {
    name: 'Bank Muamalat Indonesia',
    code: '147',
    account: '303 911 7070',
    holder: 'Yayasan Satu Umat',
  },
  contact: {
    whatsapp: '0811 1011 7070',
    whatsappIntl: '6281110117070',
    instagram: 'satu_umat',
    facebook: 'satuumat70',
  },
  maxSeatsPerOrder: MAX_SEATS_PER_ORDER,
};

// Baris dari depan layar (atas) ke belakang (bawah) seperti pada gambar denah.
// Baris J–B: kursi 3–17. Baris A: kursi 1–18.
const ROWS = ['J', 'H', 'G', 'F', 'E', 'D', 'C', 'B', 'A'];
function seatsInRow(row) {
  const from = row === 'A' ? 1 : 3;
  const to = row === 'A' ? 18 : 17;
  const list = [];
  for (let n = from; n <= to; n++) list.push(n);
  return list;
}
const LAYOUT = ROWS.map((row) => ({ row, seats: seatsInRow(row) }));
const ALL_SEATS = new Set(LAYOUT.flatMap((r) => r.seats.map((n) => `${r.row}${n}`)));

// ---------------------------------------------------------------------------
// Penyimpanan (file JSON, ditulis secara atomik)
// ---------------------------------------------------------------------------
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadDb() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.bookings)) return parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Gagal membaca database, membuat cadangan:', err.message);
      try { fs.copyFileSync(DB_FILE, `${DB_FILE}.corrupt-${Date.now()}`); } catch (_) { /* abaikan */ }
    }
  }
  return { bookings: [] };
}

let db = loadDb();

function saveDb() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch (_) {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = loadSecret();

function bookedSeatSet() {
  const set = new Set();
  for (const b of db.bookings) {
    if (b.status !== 'cancelled') b.seats.forEach((s) => set.add(s));
  }
  return set;
}

// ---------------------------------------------------------------------------
// Token bertanda tangan (HMAC)
// ---------------------------------------------------------------------------
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(token, kind) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.k !== kind || typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ---------------------------------------------------------------------------
// Validasi
// ---------------------------------------------------------------------------
function cleanName(name) {
  if (typeof name !== 'string') return null;
  const n = name.replace(/\s+/g, ' ').trim();
  if (n.length < 2 || n.length > 80) return null;
  if (/[<>]/.test(n)) return null;
  return n;
}

/** Normalisasi nomor WhatsApp Indonesia ke format 62xxxxxxxxxx. */
function normalizeWhatsapp(raw) {
  if (typeof raw !== 'string') return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('0')) d = `62${d.slice(1)}`;
  else if (d.startsWith('8')) d = `62${d}`;
  if (!/^628\d{7,12}$/.test(d)) return null;
  return d;
}

function newBookingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = 'SG-';
    const bytes = crypto.randomBytes(6);
    for (const byte of bytes) code += alphabet[byte % alphabet.length];
  } while (db.bookings.some((b) => b.code === code));
  return code;
}

function seatSort(a, b) {
  const ra = ROWS.indexOf(a[0]);
  const rb = ROWS.indexOf(b[0]);
  if (ra !== rb) return rb - ra; // A dulu, lalu B, C, ...
  return Number(a.slice(1)) - Number(b.slice(1));
}

function publicBooking(b) {
  return {
    code: b.code,
    name: b.name,
    whatsapp: b.whatsapp,
    seats: b.seats,
    quantity: b.seats.length,
    total: b.total,
    status: b.status,
    createdAt: b.createdAt,
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function json(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16 * 1024) {
        reject(Object.assign(new Error('Payload terlalu besar'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(Object.assign(new Error('JSON tidak valid'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function isAdmin(req) {
  return Boolean(verify(parseCookies(req).admin_session, 'admin'));
}

function customerFrom(req) {
  return verify(req.headers['x-customer-token'], 'customer');
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  if (!path.extname(rel)) rel += '.html'; // /seats -> /seats.html
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      return send(res, 404, '<h1>404 - Halaman tidak ditemukan</h1><a href="/">Kembali</a>', {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// Pembatas percobaan login admin sederhana (per IP).
const loginAttempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, since: now };
  if (now - rec.since > 15 * 60 * 1000) { rec.count = 0; rec.since = now; }
  loginAttempts.set(ip, rec);
  return rec;
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // cegah CSV/formula injection
  return `"${s.replace(/"/g, '""')}"`;
}

// ---------------------------------------------------------------------------
// Router API
// ---------------------------------------------------------------------------
async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  // --- Publik ---------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/event') {
    const booked = bookedSeatSet();
    return json(res, 200, {
      event: EVENT,
      layout: LAYOUT,
      totalSeats: ALL_SEATS.size,
      availableSeats: ALL_SEATS.size - booked.size,
    });
  }

  if (method === 'GET' && pathname === '/api/seats') {
    const booked = [...bookedSeatSet()];
    return json(res, 200, { booked, totalSeats: ALL_SEATS.size, availableSeats: ALL_SEATS.size - booked.length });
  }

  // Langkah 1: pendaftaran pemesan (nama + WhatsApp)
  if (method === 'POST' && pathname === '/api/register') {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const whatsapp = normalizeWhatsapp(body.whatsapp);
    if (!name) return json(res, 400, { error: 'Nama wajib diisi (2–80 karakter).' });
    if (!whatsapp) return json(res, 400, { error: 'Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890' });
    const token = sign({ k: 'customer', name, whatsapp, exp: Date.now() + CUSTOMER_TOKEN_TTL });
    return json(res, 200, { token, name, whatsapp });
  }

  // Langkah 2: pemesanan kursi
  if (method === 'POST' && pathname === '/api/bookings') {
    const customer = customerFrom(req);
    if (!customer) return json(res, 401, { error: 'Sesi pemesanan berakhir. Silakan isi data diri kembali.' });
    const body = await readJson(req);
    if (!Array.isArray(body.seats) || body.seats.length === 0) {
      return json(res, 400, { error: 'Pilih minimal 1 kursi.' });
    }
    const seats = [...new Set(body.seats.map((s) => String(s).toUpperCase()))];
    if (seats.length > MAX_SEATS_PER_ORDER) {
      return json(res, 400, { error: `Maksimal ${MAX_SEATS_PER_ORDER} kursi per pemesanan.` });
    }
    const invalid = seats.filter((s) => !ALL_SEATS.has(s));
    if (invalid.length) return json(res, 400, { error: `Kursi tidak dikenal: ${invalid.join(', ')}` });

    // Node.js berjalan single-thread: pengecekan + penyimpanan di bawah ini
    // terjadi tanpa jeda, sehingga dua pemesan tidak bisa mendapat kursi yang sama.
    const booked = bookedSeatSet();
    const taken = seats.filter((s) => booked.has(s));
    if (taken.length) {
      return json(res, 409, {
        error: `Maaf, kursi ${taken.join(', ')} baru saja dipesan orang lain. Silakan pilih kursi lain.`,
        taken,
      });
    }

    const booking = {
      code: newBookingCode(),
      name: customer.name,
      whatsapp: customer.whatsapp,
      seats: seats.sort(seatSort),
      total: seats.length * EVENT.price,
      status: 'pending', // pending = menunggu pembayaran, paid = lunas, cancelled = dibatalkan
      createdAt: new Date().toISOString(),
    };
    db.bookings.push(booking);
    saveDb();
    return json(res, 201, { booking: publicBooking(booking) });
  }

  // Detail pemesanan untuk halaman sukses (hanya pemilik token)
  let m = pathname.match(/^\/api\/bookings\/([A-Z0-9-]{4,20})$/);
  if (method === 'GET' && m) {
    const customer = customerFrom(req);
    const booking = db.bookings.find((b) => b.code === m[1]);
    if (!customer || !booking || booking.whatsapp !== customer.whatsapp) {
      return json(res, 404, { error: 'Pemesanan tidak ditemukan.' });
    }
    return json(res, 200, { booking: publicBooking(booking), event: EVENT });
  }

  // --- Admin ----------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/admin/login') {
    const ip = req.socket.remoteAddress || 'unknown';
    const rec = tooManyAttempts(ip);
    if (rec.count >= 10) return json(res, 429, { error: 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.' });
    const body = await readJson(req);
    const okUser = safeEqual(body.username || '', ADMIN_USER);
    const okPass = safeEqual(body.password || '', ADMIN_PASS);
    if (!(okUser && okPass)) {
      rec.count += 1;
      return json(res, 401, { error: 'Username atau password salah.' });
    }
    loginAttempts.delete(ip);
    const token = sign({ k: 'admin', u: ADMIN_USER, exp: Date.now() + ADMIN_TOKEN_TTL });
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return json(res, 200, { ok: true }, {
      'Set-Cookie': `admin_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ADMIN_TOKEN_TTL / 1000}${secure}`,
    });
  }

  if (method === 'POST' && pathname === '/api/admin/logout') {
    return json(res, 200, { ok: true }, {
      'Set-Cookie': 'admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    });
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json(res, 401, { error: 'Silakan login sebagai admin.' });

    if (method === 'GET' && pathname === '/api/admin/me') return json(res, 200, { user: ADMIN_USER });

    if (method === 'GET' && pathname === '/api/admin/bookings') {
      const active = db.bookings.filter((b) => b.status !== 'cancelled');
      const paid = active.filter((b) => b.status === 'paid');
      const seatsSold = active.reduce((n, b) => n + b.seats.length, 0);
      return json(res, 200, {
        bookings: db.bookings.map(publicBooking).reverse(),
        layout: LAYOUT,
        stats: {
          totalBookings: active.length,
          seatsSold,
          seatsAvailable: ALL_SEATS.size - seatsSold,
          totalSeats: ALL_SEATS.size,
          revenue: active.reduce((n, b) => n + b.total, 0),
          revenuePaid: paid.reduce((n, b) => n + b.total, 0),
          paidBookings: paid.length,
          cancelledBookings: db.bookings.length - active.length,
        },
      });
    }

    if (method === 'GET' && pathname === '/api/admin/bookings.csv') {
      const header = ['Kode', 'Nama', 'WhatsApp', 'Kursi', 'Jumlah', 'Total (Rp)', 'Status', 'Waktu Pesan'];
      const statusLabel = { pending: 'Menunggu Pembayaran', paid: 'Lunas', cancelled: 'Dibatalkan' };
      const lines = [header.map(csvCell).join(',')];
      for (const b of db.bookings) {
        lines.push([
          b.code, b.name, `+${b.whatsapp}`, b.seats.join(' '), b.seats.length, b.total,
          statusLabel[b.status] || b.status, new Date(b.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
        ].map(csvCell).join(','));
      }
      return send(res, 200, `﻿${lines.join('\r\n')}`, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="laporan-pemesanan-the-sun-gazer.csv"',
        'Cache-Control': 'no-store',
      });
    }

    m = pathname.match(/^\/api\/admin\/bookings\/([A-Z0-9-]{4,20})$/);
    if (method === 'PATCH' && m) {
      const booking = db.bookings.find((b) => b.code === m[1]);
      if (!booking) return json(res, 404, { error: 'Pemesanan tidak ditemukan.' });
      const body = await readJson(req);
      if (!['pending', 'paid', 'cancelled'].includes(body.status)) {
        return json(res, 400, { error: 'Status tidak valid.' });
      }
      if (booking.status === 'cancelled' && body.status !== 'cancelled') {
        // Mengaktifkan kembali: pastikan kursinya belum dipesan orang lain.
        const booked = bookedSeatSet();
        const taken = booking.seats.filter((s) => booked.has(s));
        if (taken.length) {
          return json(res, 409, { error: `Tidak bisa diaktifkan: kursi ${taken.join(', ')} sudah dipesan orang lain.` });
        }
      }
      booking.status = body.status;
      booking.updatedAt = new Date().toISOString();
      saveDb();
      return json(res, 200, { booking: publicBooking(booking) });
    }
  }

  return json(res, 404, { error: 'Endpoint tidak ditemukan.' });
}

// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      // Tolak permintaan lintas situs yang mengubah data.
      if (req.method !== 'GET' && req.headers.origin) {
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        let originHost = '';
        try { originHost = new URL(req.headers.origin).host; } catch (_) { /* abaikan */ }
        if (originHost !== host) return json(res, 403, { error: 'Origin tidak diizinkan.' });
      }
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) json(res, status, { error: status === 500 ? 'Terjadi kesalahan server.' : err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Nobar "The Sun Gazer" berjalan di http://localhost:${PORT}`);
  });
}

module.exports = { server, normalizeWhatsapp, LAYOUT, ALL_SEATS };
