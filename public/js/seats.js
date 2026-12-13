/* Halaman pemilihan kursi. */
(function () {
  'use strict';
  const { api, Customer, toast, rupiah, escapeHtml, formatWa, renderSeatMap, setupZoom } = window.App;

  const customer = Customer.get();
  if (!customer || !customer.token) {
    window.location.replace('/#pesan');
    return;
  }

  document.getElementById('whoName').textContent = customer.name;
  document.getElementById('whoWa').textContent = formatWa(customer.whatsapp);
  document.getElementById('changeData').addEventListener('click', (e) => {
    e.preventDefault();
    window.location.href = '/#pesan';
  });

  let price = 100000;
  let maxSeats = 10;
  let booked = new Set();
  const selected = new Set();
  const seatButtons = new Map();

  const els = {
    scroll: document.getElementById('seatScroll'),
    count: document.getElementById('count'),
    picked: document.getElementById('picked'),
    total: document.getElementById('total'),
    bookBtn: document.getElementById('bookBtn'),
    modal: document.getElementById('confirmModal'),
    confirmList: document.getElementById('confirmList'),
    confirmBtn: document.getElementById('confirmBtn'),
    confirmError: document.getElementById('confirmError'),
  };

  const ROW_ORDER = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J'];
  const sortSeats = (list) => [...list].sort((a, b) =>
    (ROW_ORDER.indexOf(a[0]) - ROW_ORDER.indexOf(b[0])) || (Number(a.slice(1)) - Number(b.slice(1))));

  function updateSummary() {
    const list = sortSeats(selected);
    els.count.textContent = list.length;
    els.picked.textContent = list.length ? list.join(', ') : 'Belum ada';
    els.total.textContent = rupiah(list.length * price);
    els.bookBtn.disabled = list.length === 0;
  }

  function paintSeat(id) {
    const btn = seatButtons.get(id);
    if (!btn) return;
    const isBooked = booked.has(id);
    const isSel = selected.has(id);
    btn.classList.toggle('booked', isBooked);
    btn.classList.toggle('selected', isSel);
    btn.disabled = isBooked;
    btn.setAttribute('aria-pressed', String(isSel));
    btn.title = isBooked ? `Kursi ${id} sudah dipesan` : isSel ? `Kursi ${id} (dipilih)` : `Kursi ${id} — tersedia`;
  }

  function toggleSeat(id) {
    if (booked.has(id)) return;
    if (selected.has(id)) {
      selected.delete(id);
    } else {
      if (selected.size >= maxSeats) {
        toast(`Maksimal ${maxSeats} kursi per pemesanan.`);
        return;
      }
      selected.add(id);
    }
    paintSeat(id);
    updateSummary();
  }

  function applyBooked(list) {
    const next = new Set(list);
    const lost = [];
    for (const id of selected) {
      if (next.has(id)) { selected.delete(id); lost.push(id); }
    }
    const changed = new Set([...booked, ...next]);
    booked = next;
    changed.forEach(paintSeat);
    lost.forEach((id) => {
      const b = seatButtons.get(id);
      if (b) { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); }
    });
    if (lost.length) {
      toast(`Kursi ${sortSeats(lost).join(', ')} baru saja dipesan orang lain dan dihapus dari pilihan Anda.`);
    }
    updateSummary();
  }

  async function init() {
    try {
      const [ev, seats] = await Promise.all([api('/api/event'), api('/api/seats')]);
      price = ev.event.price;
      maxSeats = ev.event.maxSeatsPerOrder;
      document.getElementById('maxSeats').textContent = maxSeats;
      booked = new Set(seats.booked);
      renderSeatMap(els.scroll, ev.layout, {
        renderSeat(id, btn) {
          seatButtons.set(id, btn);
          btn.addEventListener('click', () => toggleSeat(id));
          paintSeat(id);
        },
      });
      setupZoom(document.getElementById('seatWrap'));
      // Di layar kecil, posisikan denah di tengah agar kedua sisi terlihat seimbang.
      els.scroll.scrollLeft = (els.scroll.scrollWidth - els.scroll.clientWidth) / 2;
      updateSummary();
      setInterval(refresh, 5000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    } catch (err) {
      els.scroll.innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`;
    }
  }

  async function refresh() {
    if (document.hidden) return;
    try {
      const seats = await api('/api/seats');
      applyBooked(seats.booked);
    } catch (_) { /* coba lagi pada interval berikutnya */ }
  }

  // ----- Konfirmasi & pemesanan -----
  function openConfirm() {
    const list = sortSeats(selected);
    els.confirmError.classList.add('hidden');
    els.confirmList.innerHTML = `
      <li><span>Nama: </span><b>${escapeHtml(customer.name)}</b></li>
      <li><span>WhatsApp: </span><b>${escapeHtml(formatWa(customer.whatsapp))}</b></li>
      <li><span>Jadwal: </span><b>Sabtu, 26 Des 2026 · 09.30 WIB</b></li>
      <li><span>Lokasi: </span><b>CGV fX Sudirman</b></li>
      <li><span>Kursi: </span><b>${escapeHtml(list.join(', '))}</b></li>
      <li><span>Total: </span><b>${rupiah(list.length * price)}</b> <span class="muted">(${list.length} × ${rupiah(price)})</span></li>`;
    els.modal.classList.remove('hidden');
    els.confirmBtn.disabled = false;
    els.confirmBtn.textContent = 'Ya, Pesan Kursi Ini';
    els.confirmBtn.focus();
  }
  function closeConfirm() { els.modal.classList.add('hidden'); }

  els.bookBtn.addEventListener('click', openConfirm);
  els.modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeConfirm));
  els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeConfirm(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeConfirm(); });

  els.confirmBtn.addEventListener('click', async () => {
    els.confirmBtn.disabled = true;
    els.confirmBtn.textContent = 'Memproses…';
    try {
      const { booking } = await api('/api/bookings', { method: 'POST', body: { seats: sortSeats(selected) } });
      sessionStorage.setItem('sg_last_booking', booking.code);
      window.location.href = `/success?code=${encodeURIComponent(booking.code)}`;
    } catch (err) {
      if (err.status === 401) {
        toast(err.message);
        Customer.clear();
        setTimeout(() => { window.location.href = '/#pesan'; }, 1200);
        return;
      }
      els.confirmError.textContent = err.message;
      els.confirmError.classList.remove('hidden');
      els.confirmBtn.disabled = false;
      els.confirmBtn.textContent = 'Ya, Pesan Kursi Ini';
      if (err.status === 409) {
        closeConfirm();
        toast(err.message);
        refresh();
      }
    }
  });

  init();
})();
