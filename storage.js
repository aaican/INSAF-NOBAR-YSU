'use strict';
/**
 * Penyimpanan data pemesanan.
 *
 * - Jika UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN diisi, data disimpan
 *   di Upstash Redis. Ini wajib untuk Vercel/serverless, karena file di sana
 *   tidak permanen dan tidak dibagi antar-server.
 * - Jika tidak, data disimpan di file JSON (cocok untuk VPS / lokal).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['pending', 'paid', 'cancelled'];

// ---------------------------------------------------------------------------
// Penyimpanan file JSON
// ---------------------------------------------------------------------------
function createFileStore(dataDir) {
  const dbFile = path.join(dataDir, 'bookings.json');
  const secretFile = path.join(dataDir, '.secret');
  let db = { bookings: [] };

  function save() {
    const tmp = `${dbFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, dbFile);
  }

  function activeSeats(exceptCode) {
    const set = new Set();
    for (const b of db.bookings) {
      if (b.status !== 'cancelled' && b.code !== exceptCode) b.seats.forEach((s) => set.add(s));
    }
    return set;
  }

  return {
    kind: 'file',
    async init() {
      fs.mkdirSync(dataDir, { recursive: true });
      try {
        const parsed = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        if (parsed && Array.isArray(parsed.bookings)) db = parsed;
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.error('Gagal membaca database, membuat cadangan:', err.message);
          try { fs.copyFileSync(dbFile, `${dbFile}.corrupt-${Date.now()}`); } catch (_) { /* abaikan */ }
        }
      }
    },
    async getSecret() {
      try {
        return fs.readFileSync(secretFile, 'utf8').trim();
      } catch (_) {
        const s = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(secretFile, s, { mode: 0o600 });
        return s;
      }
    },
    async bookedSeats() {
      return activeSeats();
    },
    async codeExists(code) {
      return db.bookings.some((b) => b.code === code);
    },
    /** @returns {{booking}|{taken:string[]}} */
    async createBooking(booking) {
      // Node.js single-thread: cek + simpan terjadi tanpa jeda.
      const booked = activeSeats();
      const taken = booking.seats.filter((s) => booked.has(s));
      if (taken.length) return { taken };
      db.bookings.push(booking);
      save();
      return { booking };
    },
    async getBooking(code) {
      return db.bookings.find((b) => b.code === code) || null;
    },
    async listBookings() {
      return [...db.bookings];
    },
    /** @returns {{booking}|{notFound:true}|{taken:string[]}} */
    async updateStatus(code, status) {
      const booking = db.bookings.find((b) => b.code === code);
      if (!booking) return { notFound: true };
      if (booking.status === 'cancelled' && status !== 'cancelled') {
        const booked = activeSeats(code);
        const taken = booking.seats.filter((s) => booked.has(s));
        if (taken.length) return { taken };
      }
      booking.status = status;
      booking.updatedAt = new Date().toISOString();
      save();
      return { booking };
    },
  };
}

// ---------------------------------------------------------------------------
// Penyimpanan Upstash Redis (lewat REST API, tanpa library tambahan)
// ---------------------------------------------------------------------------
// Struktur data (awalan kunci bisa diatur lewat REDIS_PREFIX, default "nobar:"):
//   {p}seats          HASH   kursi -> kode pemesanan (hanya pemesanan aktif)
//   {p}booking:{kode} STRING JSON pemesanan
//   {p}bookings       LIST   urutan kode pemesanan
//   {p}secret         STRING kunci tanda tangan sesi
//
// Pemesanan & perubahan status dijalankan sebagai skrip Lua. Redis menjalankan
// satu skrip secara utuh tanpa disela, jadi pengecekan kursi + penyimpanan
// tidak bisa disusupi pemesanan lain, berapa pun jumlah server Vercel.

// ARGV: kode, json, kursi...  -> {1} sukses | {0, kursi terambil...} | {-1} kode sudah ada
const LUA_CREATE = `
local taken = {}
for i = 3, #ARGV do
  if redis.call('HEXISTS', KEYS[1], ARGV[i]) == 1 then table.insert(taken, ARGV[i]) end
end
if #taken > 0 then return {0, unpack(taken)} end
if redis.call('EXISTS', KEYS[2]) == 1 then return {-1} end
for i = 3, #ARGV do redis.call('HSET', KEYS[1], ARGV[i], ARGV[1]) end
redis.call('SET', KEYS[2], ARGV[2])
redis.call('RPUSH', KEYS[3], ARGV[1])
return {1}
`;

// ARGV: kode, mode, json-baru, kursi...
// mode "lock": kunci kursi (mengaktifkan kembali); "unlock": lepas kursi; "keep": tidak mengubah kursi
const LUA_STATUS = `
if redis.call('EXISTS', KEYS[2]) == 0 then return {-1} end
local mode = ARGV[2]
if mode == 'lock' then
  local taken = {}
  for i = 4, #ARGV do
    local owner = redis.call('HGET', KEYS[1], ARGV[i])
    if owner and owner ~= ARGV[1] then table.insert(taken, ARGV[i]) end
  end
  if #taken > 0 then return {0, unpack(taken)} end
  for i = 4, #ARGV do redis.call('HSET', KEYS[1], ARGV[i], ARGV[1]) end
elseif mode == 'unlock' then
  for i = 4, #ARGV do
    if redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[1] then redis.call('HDEL', KEYS[1], ARGV[i]) end
  end
end
redis.call('SET', KEYS[2], ARGV[3])
return {1}
`;

function createRedisStore(url, token) {
  const prefix = process.env.REDIS_PREFIX || 'nobar:';
  const K = {
    seats: `${prefix}seats`,
    list: `${prefix}bookings`,
    secret: `${prefix}secret`,
    booking: (code) => `${prefix}booking:${code}`,
  };
  const base = url.replace(/\/+$/, '');

  async function call(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok || !data || data.error) {
      throw new Error(`Redis error (${res.status}): ${(data && data.error) || 'respons tidak valid'}`);
    }
    return data;
  }
  const cmd = async (...args) => (await call('', args.map(String))).result;
  async function pipeline(commands) {
    if (!commands.length) return [];
    const out = await call('/pipeline', commands.map((c) => c.map(String)));
    return out.map((r) => {
      if (r.error) throw new Error(`Redis error: ${r.error}`);
      return r.result;
    });
  }

  const parse = (raw) => (raw ? JSON.parse(raw) : null);

  return {
    kind: 'upstash-redis',
    async init() { /* tidak perlu membuat tabel */ },
    async getSecret() {
      const candidate = crypto.randomBytes(32).toString('hex');
      await cmd('SET', K.secret, candidate, 'NX'); // yang pertama menyimpan, sisanya membaca
      return cmd('GET', K.secret);
    },
    async bookedSeats() {
      const flat = (await cmd('HKEYS', K.seats)) || [];
      return new Set(flat);
    },
    async codeExists(code) {
      return Number(await cmd('EXISTS', K.booking(code))) === 1;
    },
    async createBooking(b) {
      const r = await cmd('EVAL', LUA_CREATE, 3, K.seats, K.booking(b.code), K.list, b.code, JSON.stringify(b), ...b.seats);
      const status = Number(r[0]);
      if (status === 1) return { booking: b };
      if (status === 0) return { taken: r.slice(1) };
      throw new Error('Kode pemesanan bentrok, silakan coba lagi.');
    },
    async getBooking(code) {
      return parse(await cmd('GET', K.booking(code)));
    },
    async listBookings() {
      const codes = (await cmd('LRANGE', K.list, 0, -1)) || [];
      if (!codes.length) return [];
      const raws = await pipeline(codes.map((c) => ['GET', K.booking(c)]));
      return raws.map(parse).filter(Boolean);
    },
    async updateStatus(code, status) {
      if (!STATUSES.includes(status)) throw new Error('Status tidak valid');
      const current = parse(await cmd('GET', K.booking(code)));
      if (!current) return { notFound: true };
      let mode = 'keep';
      if (status === 'cancelled' && current.status !== 'cancelled') mode = 'unlock';
      else if (status !== 'cancelled' && current.status === 'cancelled') mode = 'lock';
      const next = { ...current, status, updatedAt: new Date().toISOString() };
      const r = await cmd('EVAL', LUA_STATUS, 2, K.seats, K.booking(code), code, mode, JSON.stringify(next), ...current.seats);
      const res = Number(r[0]);
      if (res === -1) return { notFound: true };
      if (res === 0) return { taken: r.slice(1) };
      return { booking: next };
    },
  };
}

function createStore({ dataDir }) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && !token) {
    throw new Error('UPSTASH_REDIS_REST_URL ada, tetapi UPSTASH_REDIS_REST_TOKEN belum diisi.');
  }
  return url ? createRedisStore(url, token) : createFileStore(dataDir);
}

module.exports = { createStore };
