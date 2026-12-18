'use strict';
/**
 * Server tiruan REST API Upstash untuk pengujian lokal.
 * Meneruskan perintah ke redis-server lokal lewat protokol RESP.
 *   POST /           body: ["CMD", "arg", ...]          -> {"result": ...}
 *   POST /pipeline   body: [["CMD", ...], ...]          -> [{"result": ...}, ...]
 */
const http = require('http');
const net = require('net');

function encode(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const b = Buffer.from(String(a));
    out += `$${b.length}\r\n${b.toString()}\r\n`;
  }
  return out;
}

/** Pengurai RESP sederhana: kembalikan [nilai, sisa] atau null bila data belum lengkap. */
function parse(buf, i = 0) {
  if (i >= buf.length) return null;
  const type = String.fromCharCode(buf[i]);
  const eol = buf.indexOf('\r\n', i);
  if (eol < 0) return null;
  const line = buf.toString('utf8', i + 1, eol);
  const next = eol + 2;
  if (type === '+') return [line, next];
  if (type === '-') return [{ error: line }, next];
  if (type === ':') return [Number(line), next];
  if (type === '$') {
    const len = Number(line);
    if (len < 0) return [null, next];
    if (buf.length < next + len + 2) return null;
    return [buf.toString('utf8', next, next + len), next + len + 2];
  }
  if (type === '*') {
    const n = Number(line);
    if (n < 0) return [null, next];
    const arr = [];
    let pos = next;
    for (let k = 0; k < n; k++) {
      const r = parse(buf, pos);
      if (!r) return null;
      arr.push(r[0]);
      pos = r[1];
    }
    return [arr, pos];
  }
  throw new Error(`RESP tidak dikenal: ${type}`);
}

function createConnection(port) {
  const sock = net.connect(port, '127.0.0.1');
  const queue = [];
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const r = parse(buf);
      if (!r) break;
      buf = buf.subarray(r[1]);
      queue.shift()(r[0]);
    }
  });
  return {
    send: (args) => new Promise((resolve) => { queue.push(resolve); sock.write(encode(args)); }),
    close: () => sock.end(),
  };
}

function startShim(redisPort, token) {
  const conn = createConnection(redisPort);
  const wrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && v.error ? { error: v.error } : { result: v });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
      }
      const parsed = JSON.parse(body);
      let out;
      if (req.url === '/pipeline') {
        out = [];
        for (const c of parsed) out.push(wrap(await conn.send(c)));
      } else {
        out = wrap(await conn.send(parsed));
      }
      res.writeHead(out.error ? 400 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      flush: () => conn.send(['FLUSHDB']),
      close: () => { conn.close(); server.close(); },
    });
  }));
}

module.exports = { startShim };

// Bisa juga dijalankan langsung: node test/upstash-shim.js <redisPort> <token>
if (require.main === module) {
  const [redisPort, token] = process.argv.slice(2);
  startShim(Number(redisPort), token).then((s) => console.log(s.url));
}
