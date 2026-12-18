'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nobar-'));
// Mode Redis: jalankan dengan TEST_REDIS_PORT=<port redis-server lokal>.
const REDIS_PORT = process.env.TEST_REDIS_PORT;
let shim;
let server, store, normalizeWhatsapp, ALL_SEATS;
let base;

before(async () => {
  if (REDIS_PORT) {
    const { startShim } = require('./upstash-shim');
    shim = await startShim(Number(REDIS_PORT), 'test-token');
    await shim.flush();
    process.env.UPSTASH_REDIS_REST_URL = shim.url;
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
  }
  ({ server, store, normalizeWhatsapp, ALL_SEATS } = require('../server'));
  assert.strictEqual(store.kind, REDIS_PORT ? 'upstash-redis' : 'file');
  await new Promise((r) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }));
});
after(() => { server.close(); if (shim) shim.close(); });

const post = (p, body, headers = {}) => fetch(base + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('denah berisi 138 kursi (J–B: 3–17, A: 1–18)', () => {
  assert.strictEqual(ALL_SEATS.size, 138);
  assert.ok(ALL_SEATS.has('A1') && ALL_SEATS.has('A18') && ALL_SEATS.has('J3') && ALL_SEATS.has('J17'));
  assert.ok(!ALL_SEATS.has('B1') && !ALL_SEATS.has('J18') && !ALL_SEATS.has('I5'));
});

test('normalisasi nomor WhatsApp', () => {
  assert.strictEqual(normalizeWhatsapp('0812-3456-7890'), '6281234567890');
  assert.strictEqual(normalizeWhatsapp('+62 812 3456 7890'), '6281234567890');
  assert.strictEqual(normalizeWhatsapp('12345'), null);
});

test('alur pesan: daftar -> pesan kursi -> kursi terkunci untuk pembeli lain', async () => {
  let r = await post('/api/register', { name: 'Budi', whatsapp: '081234567890' });
  assert.strictEqual(r.status, 200);
  const { token } = await r.json();

  r = await post('/api/bookings', { seats: ['E10', 'E11'] });
  assert.strictEqual(r.status, 401, 'tanpa data diri tidak boleh memesan');

  r = await post('/api/bookings', { seats: ['E10', 'E11'] }, { 'X-Customer-Token': token });
  assert.strictEqual(r.status, 201);
  const { booking } = await r.json();
  assert.deepStrictEqual(booking.seats, ['E10', 'E11']);
  assert.strictEqual(booking.total, 200000);

  const r2 = await post('/api/register', { name: 'Siti', whatsapp: '085711112222' });
  const t2 = (await r2.json()).token;
  r = await post('/api/bookings', { seats: ['E11', 'E12'] }, { 'X-Customer-Token': t2 });
  assert.strictEqual(r.status, 409, 'kursi yang sudah dipesan tidak bisa dipesan lagi');

  const seats = await (await fetch(base + '/api/seats')).json();
  assert.ok(seats.booked.includes('E10') && seats.booked.includes('E11') && !seats.booked.includes('E12'));

  r = await fetch(`${base}/api/bookings/${booking.code}`, { headers: { 'X-Customer-Token': t2 } });
  assert.strictEqual(r.status, 404, 'pembeli lain tidak bisa melihat detail pesanan');
});

test('dashboard admin hanya dengan login yang benar', async () => {
  let r = await fetch(base + '/api/admin/bookings');
  assert.strictEqual(r.status, 401);
  r = await post('/api/admin/login', { username: 'ysu70', password: 'salah' });
  assert.strictEqual(r.status, 401);
  r = await post('/api/admin/login', { username: 'ysu70', password: 'Bulungan70' });
  assert.strictEqual(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  r = await fetch(base + '/api/admin/bookings', { headers: { cookie } });
  assert.strictEqual(r.status, 200);
  const d = await r.json();
  assert.strictEqual(d.stats.seatsSold, 2);

  const code = d.bookings[0].code;
  r = await fetch(`${base}/api/admin/bookings/${code}`, {
    method: 'PATCH', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }),
  });
  assert.strictEqual(r.status, 200);
  const seats = await (await fetch(base + '/api/seats')).json();
  assert.strictEqual(seats.booked.length, 0, 'pembatalan membebaskan kursi');
});

test('pesanan serentak untuk kursi yang sama: hanya satu yang berhasil', async () => {
  const tokens = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const r = await post('/api/register', { name: `Pembeli ${i}`, whatsapp: `08120000${String(1000 + i)}` });
    return (await r.json()).token;
  }));
  const results = await Promise.all(tokens.map((t) => post('/api/bookings', { seats: ['C7', 'C8'] }, { 'X-Customer-Token': t })));
  const codes = results.map((r) => r.status);
  assert.strictEqual(codes.filter((c) => c === 201).length, 1, `status: ${codes}`);
  assert.strictEqual(codes.filter((c) => c === 409).length, 11);
});
