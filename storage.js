'use strict';
/**
 * Penyimpanan data pemesanan.
 *
 * - Jika DATABASE_URL (atau POSTGRES_URL) diisi, data disimpan di PostgreSQL
 *   (mis. Neon). Ini wajib untuk Vercel/serverless, karena file di sana
 *   tidak permanen dan tidak dibagi antar-server.
 * - Jika tidak, data disimpan di file JSON (cocok untuk VPS / lokal).
 *
 * Penguncian kursi di PostgreSQL memakai PRIMARY KEY pada tabel booked_seats,
 * sehingga satu kursi mustahil dimiliki dua pemesanan aktif, sekalipun ada
 * banyak server yang menerima pesanan pada detik yang sama.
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
// Penyimpanan PostgreSQL (Neon)
// ---------------------------------------------------------------------------
function createPgStore(connectionString) {
  const { Pool } = require('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString);
  const pool = new Pool({
    connectionString,
    ssl: local ? false : { rejectUnauthorized: true },
    max: 5,
    idleTimeoutMillis: 10000,
  });

  const toBooking = (r) => ({
    code: r.code,
    name: r.name,
    whatsapp: r.whatsapp,
    seats: r.seats,
    total: Number(r.total),
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
  });

  async function inTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function takenAmong(seats, exceptCode) {
    const { rows } = await pool.query(
      'SELECT seat FROM booked_seats WHERE seat = ANY($1::text[]) AND booking_code <> $2',
      [seats, exceptCode || ''],
    );
    return rows.map((r) => r.seat);
  }

  let ready = null;

  return {
    kind: 'postgres',
    init() {
      if (!ready) {
        // Kunci advisory: bila beberapa server baru menyala bersamaan, tabel dibuat satu per satu.
        ready = inTransaction(async (c) => {
          await c.query('SELECT pg_advisory_xact_lock(70702612)');
          await c.query(`
          CREATE TABLE IF NOT EXISTS bookings (
            code        text PRIMARY KEY,
            name        text NOT NULL,
            whatsapp    text NOT NULL,
            seats       text[] NOT NULL,
            total       integer NOT NULL,
            status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
            created_at  timestamptz NOT NULL DEFAULT now(),
            updated_at  timestamptz
          );
          CREATE TABLE IF NOT EXISTS booked_seats (
            seat         text PRIMARY KEY,
            booking_code text NOT NULL REFERENCES bookings(code) ON DELETE CASCADE
          );
          CREATE TABLE IF NOT EXISTS app_settings (
            key   text PRIMARY KEY,
            value text NOT NULL
          );
        `);
        }).catch((err) => { ready = null; throw err; });
      }
      return ready;
    },
    async getSecret() {
      await this.init();
      const candidate = crypto.randomBytes(32).toString('hex');
      // Semua server memakai kunci yang sama: yang pertama menyimpan, sisanya membaca.
      await pool.query(
        "INSERT INTO app_settings (key, value) VALUES ('session_secret', $1) ON CONFLICT (key) DO NOTHING",
        [candidate],
      );
      const { rows } = await pool.query("SELECT value FROM app_settings WHERE key = 'session_secret'");
      return rows[0].value;
    },
    async bookedSeats() {
      await this.init();
      const { rows } = await pool.query('SELECT seat FROM booked_seats');
      return new Set(rows.map((r) => r.seat));
    },
    async codeExists(code) {
      await this.init();
      const { rowCount } = await pool.query('SELECT 1 FROM bookings WHERE code = $1', [code]);
      return rowCount > 0;
    },
    async createBooking(b) {
      await this.init();
      try {
        await inTransaction(async (c) => {
          await c.query(
            'INSERT INTO bookings (code, name, whatsapp, seats, total, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [b.code, b.name, b.whatsapp, b.seats, b.total, b.status, b.createdAt],
          );
          await c.query(
            'INSERT INTO booked_seats (seat, booking_code) SELECT unnest($1::text[]), $2',
            [b.seats, b.code],
          );
        });
        return { booking: b };
      } catch (err) {
        if (err.code === '23505' && err.constraint === 'booked_seats_pkey') {
          return { taken: await takenAmong(b.seats) };
        }
        throw err;
      }
    },
    async getBooking(code) {
      await this.init();
      const { rows } = await pool.query('SELECT * FROM bookings WHERE code = $1', [code]);
      return rows[0] ? toBooking(rows[0]) : null;
    },
    async listBookings() {
      await this.init();
      const { rows } = await pool.query('SELECT * FROM bookings ORDER BY created_at ASC, code ASC');
      return rows.map(toBooking);
    },
    async updateStatus(code, status) {
      if (!STATUSES.includes(status)) throw new Error('Status tidak valid');
      await this.init();
      try {
        return await inTransaction(async (c) => {
          const { rows } = await c.query('SELECT * FROM bookings WHERE code = $1 FOR UPDATE', [code]);
          if (!rows[0]) return { notFound: true };
          const current = toBooking(rows[0]);
          if (status === 'cancelled') {
            await c.query('DELETE FROM booked_seats WHERE booking_code = $1', [code]);
          } else if (current.status === 'cancelled') {
            await c.query(
              'INSERT INTO booked_seats (seat, booking_code) SELECT unnest($1::text[]), $2',
              [current.seats, code],
            );
          }
          const upd = await c.query(
            'UPDATE bookings SET status = $2, updated_at = now() WHERE code = $1 RETURNING *',
            [code, status],
          );
          return { booking: toBooking(upd.rows[0]) };
        });
      } catch (err) {
        if (err.code === '23505' && err.constraint === 'booked_seats_pkey') {
          const b = await this.getBooking(code);
          return { taken: await takenAmong(b.seats, code) };
        }
        throw err;
      }
    },
    close() { return pool.end(); },
  };
}

function createStore({ dataDir }) {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  return url ? createPgStore(url) : createFileStore(dataDir);
}

module.exports = { createStore };
