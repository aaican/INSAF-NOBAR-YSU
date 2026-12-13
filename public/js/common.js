/* Utilitas bersama untuk semua halaman. */
(function () {
  'use strict';

  const rupiah = (n) => 'Rp ' + Number(n || 0).toLocaleString('id-ID');

  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  /** Format 628123456789 -> +62 812-3456-789 */
  const formatWa = (wa) => {
    const d = String(wa || '');
    if (!d.startsWith('62')) return d;
    const rest = d.slice(2);
    return '+62 ' + rest.replace(/^(\d{3})(\d{4})(\d+)$/, '$1-$2-$3');
  };

  const formatDateTime = (iso) => new Date(iso).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  async function api(path, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body && typeof options.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const token = Customer.token();
    if (token) headers['X-Customer-Token'] = token;
    let res;
    try {
      res = await fetch(path, { credentials: 'same-origin', ...options, headers });
    } catch (_) {
      throw Object.assign(new Error('Tidak dapat terhubung ke server. Periksa koneksi internet Anda.'), { status: 0 });
    }
    let data = {};
    try { data = await res.json(); } catch (_) { /* bukan JSON */ }
    if (!res.ok) throw Object.assign(new Error(data.error || `Terjadi kesalahan (${res.status}).`), { status: res.status, data });
    return data;
  }

  /** Data pemesan disimpan di sessionStorage (hilang saat tab ditutup). */
  const Customer = {
    KEY: 'sg_customer',
    get() {
      try { return JSON.parse(sessionStorage.getItem(this.KEY)) || null; } catch (_) { return null; }
    },
    set(data) { sessionStorage.setItem(this.KEY, JSON.stringify(data)); },
    clear() { sessionStorage.removeItem(this.KEY); },
    token() { const c = this.get(); return c && c.token; },
  };

  function toast(message, type) {
    let area = document.querySelector('.toast-area');
    if (!area) {
      area = document.createElement('div');
      area.className = 'toast-area';
      area.setAttribute('role', 'status');
      area.setAttribute('aria-live', 'polite');
      document.body.appendChild(area);
    }
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'ok' ? ' ok' : '');
    el.textContent = message;
    area.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (__) { /* abaikan */ }
      ta.remove();
    }
    if (btn) {
      const old = btn.textContent;
      btn.textContent = 'Tersalin ✓';
      setTimeout(() => { btn.textContent = old; }, 1500);
    }
  }

  /** Navigasi menjadi solid ketika halaman di-scroll. */
  function solidNavOnScroll() {
    const nav = document.querySelector('.nav');
    if (!nav) return;
    const update = () => nav.classList.toggle('solid', window.scrollY > 40);
    window.addEventListener('scroll', update, { passive: true });
    update();
  }

  /**
   * Gambar denah kursi sesuai denah bioskop:
   *  kolom: [label] [IN/OUT] [1..18] [pintu] [label]
   *  baris: J H G F E D C B A (+ baris bawah untuk penanda pintu)
   *
   * opts.renderSeat(seatId, button) dipanggil untuk tiap kursi.
   */
  function renderSeatMap(container, layout, opts = {}) {
    const grid = document.createElement('div');
    grid.className = 'seatmap';
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', 'Denah tempat duduk');

    const place = (el, row, col) => {
      el.style.gridRow = String(row);
      el.style.gridColumn = String(col);
      grid.appendChild(el);
    };
    const totalRows = layout.length + 2; // +1 baris IN/OUT di atas, +1 baris bawah
    const LEFT = 1, FIRST_SEAT_COL = 3, RIGHT = 22; // kolom 2 = IN/OUT, kolom 21 = pintu

    // Label baris kiri & kanan (memanjang dari baris atas ke bawah seperti denah)
    const inout = document.createElement('div');
    inout.className = 'inout';
    inout.textContent = 'IN/OUT';
    inout.title = 'Pintu masuk / keluar';
    place(inout, 1, 2);

    for (const side of [LEFT, RIGHT]) {
      const top = document.createElement('div');
      top.className = 'row-label first';
      place(top, 1, side);
      const bottom = document.createElement('div');
      bottom.className = 'row-label';
      place(bottom, totalRows, side);
    }

    layout.forEach((r, i) => {
      const gridRow = i + 2;
      for (const side of [LEFT, RIGHT]) {
        const lbl = document.createElement('div');
        lbl.className = 'row-label';
        lbl.textContent = r.row;
        lbl.setAttribute('aria-hidden', 'true');
        place(lbl, gridRow, side);
      }
      r.seats.forEach((n) => {
        const id = r.row + n;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'seat';
        btn.dataset.seat = id;
        btn.textContent = n;
        btn.setAttribute('aria-label', `Kursi ${id}`);
        if (opts.renderSeat) opts.renderSeat(id, btn);
        place(btn, gridRow, FIRST_SEAT_COL + n - 1);
      });
    });

    const door = document.createElement('div');
    door.className = 'door';
    door.title = 'Pintu';
    place(door, totalRows, 21);

    container.innerHTML = '';
    container.appendChild(grid);
    return grid;
  }

  /** Tombol zoom F / + / - seperti pada denah. */
  function setupZoom(wrap) {
    const sizes = [20, 24, 28, 32, 36, 42, 48];
    const getSize = () => parseInt(getComputedStyle(wrap).getPropertyValue('--seat-size'), 10) || 30;
    const setSize = (s) => wrap.style.setProperty('--seat-size', s + 'px');
    wrap.querySelector('[data-zoom="in"]').addEventListener('click', () => {
      const cur = getSize(); setSize(sizes.find((s) => s > cur) || sizes[sizes.length - 1]);
    });
    wrap.querySelector('[data-zoom="out"]').addEventListener('click', () => {
      const cur = getSize(); setSize([...sizes].reverse().find((s) => s < cur) || sizes[0]);
    });
    wrap.querySelector('[data-zoom="fit"]').addEventListener('click', () => {
      const scroller = wrap.querySelector('.seatmap-scroll');
      const avail = scroller.clientWidth - 24;
      // lebar ≈ 21.4 × ukuran kursi + celah
      const fit = Math.floor(avail / 22.9);
      setSize(Math.max(sizes[0], Math.min(sizes[sizes.length - 1], fit)));
    });
  }

  window.App = { rupiah, escapeHtml, formatWa, formatDateTime, api, Customer, toast, copyText, solidNavOnScroll, renderSeatMap, setupZoom };
})();
