/* Dashboard admin: login + laporan pemesanan. */
(function () {
  'use strict';
  const { api, rupiah, escapeHtml, formatWa, formatDateTime, toast, renderSeatMap, setupZoom } = window.App;

  const loginView = document.getElementById('loginView');
  const dashView = document.getElementById('dashView');
  const STATUS = {
    pending: ['Menunggu Pembayaran', 'status-pending'],
    paid: ['Lunas', 'status-paid'],
    cancelled: ['Dibatalkan', 'status-cancelled'],
  };

  let data = null;
  let layoutRendered = false;
  let seatOwner = new Map();
  const seatButtons = new Map();

  // ---------------- Login ----------------
  function showLogin() {
    dashView.classList.add('hidden');
    loginView.classList.remove('hidden');
    document.getElementById('username').focus();
  }

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('loginError');
    const btn = document.getElementById('loginBtn');
    err.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Memeriksa…';
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: {
          username: document.getElementById('username').value.trim(),
          password: document.getElementById('password').value,
        },
      });
      document.getElementById('password').value = '';
      await openDashboard();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Masuk';
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) { /* abaikan */ }
    data = null;
    showLogin();
  });

  // ---------------- Dashboard ----------------
  async function openDashboard() {
    const me = await api('/api/admin/me');
    document.getElementById('adminUser').textContent = me.user;
    loginView.classList.add('hidden');
    dashView.classList.remove('hidden');
    await load();
  }

  async function load() {
    try {
      data = await api('/api/admin/bookings');
      renderStats();
      renderRows();
      renderMap();
    } catch (err) {
      if (err.status === 401) return showLogin();
      toast(err.message);
    }
  }

  function renderStats() {
    const s = data.stats;
    const pct = Math.round((s.seatsSold / s.totalSeats) * 100);
    document.getElementById('stats').innerHTML = `
      <div class="stat"><div class="label">Total Pemesanan</div><div class="value">${s.totalBookings}</div><div class="sub">${s.cancelledBookings} dibatalkan</div></div>
      <div class="stat"><div class="label">Kursi Terjual</div><div class="value">${s.seatsSold}<span class="muted" style="font-size:1rem"> / ${s.totalSeats}</span></div><div class="sub">${pct}% terisi</div></div>
      <div class="stat"><div class="label">Kursi Tersisa</div><div class="value">${s.seatsAvailable}</div><div class="sub">dari ${s.totalSeats} kursi</div></div>
      <div class="stat"><div class="label">Total Nilai Pemesanan</div><div class="value" style="font-size:1.3rem">${rupiah(s.revenue)}</div><div class="sub">tiket + donasi</div></div>
      <div class="stat"><div class="label">Sudah Lunas</div><div class="value" style="font-size:1.3rem;color:var(--green)">${rupiah(s.revenuePaid)}</div><div class="sub">${s.paidBookings} pemesanan</div></div>`;
  }

  function renderRows() {
    const q = document.getElementById('search').value.trim().toLowerCase();
    const st = document.getElementById('statusFilter').value;
    const qDigits = q.replace(/\D/g, '');
    const list = data.bookings.filter((b) => {
      if (st && b.status !== st) return false;
      if (!q) return true;
      const hay = `${b.code} ${b.name} ${b.seats.join(' ')}`.toLowerCase();
      return hay.includes(q) || (qDigits.length >= 3 && (b.whatsapp.includes(qDigits) || ('0' + b.whatsapp.slice(2)).includes(qDigits)));
    });
    const tbody = document.getElementById('rows');
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="empty">${data.bookings.length ? 'Tidak ada data yang cocok.' : 'Belum ada pemesanan.'}</td></tr>`;
      return;
    }
    const total = data.bookings.length;
    tbody.innerHTML = list.map((b) => {
      const [label, cls] = STATUS[b.status] || [b.status, ''];
      const no = total - data.bookings.indexOf(b);
      const actions = b.status === 'cancelled'
        ? `<button class="btn btn-grey btn-sm" data-act="pending" data-code="${b.code}">Aktifkan</button>`
        : `${b.status === 'pending'
            ? `<button class="btn btn-green btn-sm" data-act="paid" data-code="${b.code}">Tandai Lunas</button>`
            : `<button class="btn btn-grey btn-sm" data-act="pending" data-code="${b.code}">Belum Lunas</button>`}
           <button class="btn btn-outline btn-sm" data-act="cancelled" data-code="${b.code}">Batalkan</button>`;
      return `<tr class="${b.status === 'cancelled' ? 'cancelled' : ''}" id="row-${b.code}">
        <td>${no}</td>
        <td class="mono">${escapeHtml(b.code)}</td>
        <td>${escapeHtml(b.name)}</td>
        <td><a href="https://wa.me/${escapeHtml(b.whatsapp)}" target="_blank" rel="noopener">${escapeHtml(formatWa(b.whatsapp))}</a></td>
        <td><b>${escapeHtml(b.seats.join(', '))}</b></td>
        <td>${b.quantity}</td>
        <td style="white-space:nowrap">${rupiah(b.total)}</td>
        <td style="white-space:nowrap">${escapeHtml(formatDateTime(b.createdAt))}</td>
        <td><span class="status-pill ${cls}">${label}</span></td>
        <td style="white-space:nowrap">${actions}</td>
      </tr>`;
    }).join('');
  }

  document.getElementById('rows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const { act, code } = btn.dataset;
    if (act === 'cancelled' && !confirm(`Batalkan pemesanan ${code}? Kursinya akan tersedia kembali untuk pemesan lain.`)) return;
    btn.disabled = true;
    try {
      await api(`/api/admin/bookings/${encodeURIComponent(code)}`, { method: 'PATCH', body: { status: act } });
      toast(`Pemesanan ${code} diperbarui.`, 'ok');
      await load();
    } catch (err) {
      if (err.status === 401) return showLogin();
      toast(err.message);
      btn.disabled = false;
    }
  });

  function renderMap() {
    seatOwner = new Map();
    data.bookings.filter((b) => b.status !== 'cancelled')
      .forEach((b) => b.seats.forEach((s) => seatOwner.set(s, b)));

    if (!layoutRendered) {
      renderSeatMap(document.getElementById('adminSeatScroll'), data.layout, {
        renderSeat(id, btn) {
          seatButtons.set(id, btn);
          btn.addEventListener('click', () => {
            const b = seatOwner.get(id);
            if (!b) return toast(`Kursi ${id} masih kosong.`);
            switchTab('list');
            document.getElementById('search').value = b.code;
            document.getElementById('statusFilter').value = '';
            renderRows();
          });
        },
      });
      setupZoom(document.getElementById('adminSeatWrap'));
      layoutRendered = true;
    }
    seatButtons.forEach((btn, id) => {
      const b = seatOwner.get(id);
      btn.classList.remove('st-pending', 'st-paid');
      if (b) {
        btn.classList.add(b.status === 'paid' ? 'st-paid' : 'st-pending');
        btn.title = `${id} — ${b.name} (${b.code}) · ${STATUS[b.status][0]}`;
      } else {
        btn.title = `${id} — kosong`;
      }
    });
  }

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.getElementById('tab-list').classList.toggle('hidden', name !== 'list');
    document.getElementById('tab-map').classList.toggle('hidden', name !== 'map');
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  document.getElementById('search').addEventListener('input', () => data && renderRows());
  document.getElementById('statusFilter').addEventListener('change', () => data && renderRows());
  document.getElementById('refreshBtn').addEventListener('click', load);

  // Perbarui otomatis tiap 15 detik ketika dashboard terbuka.
  setInterval(() => { if (data && !document.hidden && !dashView.classList.contains('hidden')) load(); }, 15000);

  // Cek sesi admin saat halaman dibuka.
  openDashboard().catch(showLogin);
})();
