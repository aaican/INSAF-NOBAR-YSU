/* Halaman notifikasi pemesanan berhasil. */
(function () {
  'use strict';
  const { api, rupiah, escapeHtml, formatWa, formatDateTime, copyText, toast } = window.App;
  const content = document.getElementById('content');

  const params = new URLSearchParams(location.search);
  const code = (params.get('code') || sessionStorage.getItem('sg_last_booking') || '').toUpperCase();

  const STATUS = {
    pending: ['Menunggu Pembayaran', 'status-pending'],
    paid: ['Lunas', 'status-paid'],
    cancelled: ['Dibatalkan', 'status-cancelled'],
  };

  function render(b, ev) {
    const [statusText, statusClass] = STATUS[b.status] || [b.status, ''];
    const waMsg = [
      'Assalamu\'alaikum, saya ingin konfirmasi pembayaran Nobar Amal "The Sun Gazer".',
      `Kode pemesanan: ${b.code}`,
      `Nama: ${b.name}`,
      `Kursi: ${b.seats.join(', ')}`,
      `Total: ${rupiah(b.total)}`,
      'Berikut bukti transfernya:',
    ].join('\n');
    const waLink = `https://wa.me/${ev.contact.whatsappIntl}?text=${encodeURIComponent(waMsg)}`;

    content.innerHTML = `
      <section class="success-hero">
        <div class="check"><svg viewBox="0 0 24 24" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg></div>
        <h1>Pemesanan Berhasil!</h1>
        <p class="muted">Terima kasih, <b style="color:#fff">${escapeHtml(b.name)}</b>. Kursi Anda sudah terkunci dan tidak dapat dipesan orang lain.</p>
      </section>

      <div class="ticket">
        <div class="ticket-main">
          <div class="full"><div class="label">Film</div><div class="value">The Sun Gazer — Nobar Amal</div></div>
          <div><div class="label">Lokasi</div><div class="value">${escapeHtml(ev.venue)}</div></div>
          <div><div class="label">Jadwal</div><div class="value">${escapeHtml(ev.dateLabel)} · ${escapeHtml(ev.time)}</div></div>
          <div><div class="label">Nama</div><div class="value">${escapeHtml(b.name)}</div></div>
          <div><div class="label">WhatsApp</div><div class="value">${escapeHtml(formatWa(b.whatsapp))}</div></div>
          <div class="full"><div class="label">Kursi (${b.quantity})</div><div class="value" style="font-size:1.3rem">${escapeHtml(b.seats.join(', '))}</div></div>
          <div><div class="label">Total</div><div class="value">${rupiah(b.total)}</div></div>
          <div><div class="label">Status</div><div class="value"><span class="status-pill ${statusClass}">${statusText}</span></div></div>
          <div class="full muted" style="font-size:.8rem">Dipesan ${escapeHtml(formatDateTime(b.createdAt))} WIB</div>
        </div>
        <div class="ticket-side">
          <div>
            <div style="font-size:.75rem;letter-spacing:.1em;opacity:.85">KODE PEMESANAN</div>
            <div class="code">${escapeHtml(b.code)}</div>
            <button class="copy-btn" style="margin:.5rem 0 0;border-color:#fff;color:#fff" data-copy="${escapeHtml(b.code)}">Salin kode</button>
          </div>
        </div>
      </div>

      ${b.status === 'pending' ? `
      <h2 style="font-size:1.2rem">Selesaikan Pembayaran</h2>
      <div class="pay-box">
        <div class="bank-logo">Bank<br>Muamalat</div>
        <div>
          <div class="muted">${escapeHtml(ev.bank.name)} (Kode Bank: ${escapeHtml(ev.bank.code)})</div>
          <div class="acc-no">${escapeHtml(ev.bank.account)} <button class="copy-btn" data-copy="${escapeHtml(ev.bank.account.replace(/\s/g, ''))}">Salin</button></div>
          <div>a.n. <b>${escapeHtml(ev.bank.holder)}</b></div>
          <div style="margin-top:.4rem">Jumlah transfer: <b>${rupiah(b.total)}</b> <button class="copy-btn" data-copy="${b.total}">Salin</button></div>
        </div>
      </div>
      <p class="muted">Setelah transfer, kirim bukti pembayaran beserta kode pemesanan ke WhatsApp panitia
        <b>${escapeHtml(ev.contact.whatsapp)}</b>. Tunjukkan kode pemesanan kepada panitia di lokasi.</p>` : ''}

      <div class="actions-row">
        <a class="btn btn-green" href="${waLink}" target="_blank" rel="noopener">
          <svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 00-8.6 15.1L2 22l5-1.3A10 10 0 1012 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.5-3.9-4.7-4.1-.1-.2-1.1-1.5-1.1-2.8s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.7-.2 1.3z"/></svg>
          Konfirmasi via WhatsApp
        </a>
        <button class="btn btn-grey" onclick="window.print()">Simpan / Cetak</button>
        <a class="btn btn-outline" href="/seats">Pesan Kursi Lain</a>
      </div>`;

    content.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', () => copyText(btn.dataset.copy, btn)));
    toast('Pemesanan berhasil! Kode: ' + b.code, 'ok');
  }

  if (!code) {
    content.innerHTML = '<p class="empty">Tidak ada data pemesanan. <a href="/">Kembali ke beranda</a></p>';
    return;
  }

  api(`/api/bookings/${encodeURIComponent(code)}`)
    .then((d) => render(d.booking, d.event))
    .catch((err) => {
      content.innerHTML = `<p class="empty">${escapeHtml(err.message)}<br>Kode pemesanan: <b>${escapeHtml(code)}</b><br><a href="/">Kembali ke beranda</a></p>`;
    });
})();
