/* Halaman utama: info film + form data pemesan. */
(function () {
  'use strict';
  const { api, Customer, toast, copyText, solidNavOnScroll } = window.App;

  solidNavOnScroll();

  // Ketersediaan kursi
  api('/api/seats').then((d) => {
    const el = document.getElementById('availability');
    if (d.availableSeats <= 0) {
      el.innerHTML = '<span class="dot" style="background:#e50914"></span><span><b>Kursi habis</b> — terima kasih atas antusiasmenya!</span>';
      document.querySelectorAll('[data-open-booking]').forEach((b) => { b.disabled = true; });
    } else {
      el.innerHTML = `<span class="dot"></span><span><b>${d.availableSeats}</b> dari ${d.totalSeats} kursi masih tersedia</span>`;
    }
  }).catch(() => {
    document.getElementById('availability').classList.add('hidden');
  });

  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.copy, btn));
  });

  // Modal
  const modal = document.getElementById('bookingModal');
  const form = document.getElementById('registerForm');
  const errorBox = document.getElementById('formError');
  const nameInput = document.getElementById('name');
  const waInput = document.getElementById('whatsapp');
  let lastFocus = null;

  function openModal() {
    lastFocus = document.activeElement;
    const saved = Customer.get();
    if (saved) {
      nameInput.value = saved.name || '';
      waInput.value = saved.whatsapp ? '0' + String(saved.whatsapp).slice(2) : '';
    }
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setTimeout(() => nameInput.focus(), 50);
  }
  function closeModal() {
    modal.classList.add('hidden');
    document.body.style.overflow = '';
    if (lastFocus) lastFocus.focus();
  }
  document.querySelectorAll('[data-open-booking]').forEach((b) => b.addEventListener('click', openModal));
  modal.querySelector('[data-close]').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal(); });

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.classList.add('hidden');
    nameInput.classList.remove('invalid');
    waInput.classList.remove('invalid');

    const name = nameInput.value.trim();
    const whatsapp = waInput.value.trim();
    if (name.length < 2) { nameInput.classList.add('invalid'); nameInput.focus(); return showError('Nama wajib diisi.'); }
    if (whatsapp.replace(/\D/g, '').length < 9) { waInput.classList.add('invalid'); waInput.focus(); return showError('Nomor WhatsApp wajib diisi dengan benar.'); }

    const btn = document.getElementById('registerBtn');
    btn.disabled = true;
    btn.textContent = 'Memproses…';
    try {
      const data = await api('/api/register', { method: 'POST', body: { name, whatsapp } });
      Customer.set(data);
      toast(`Halo, ${data.name}! Silakan pilih kursi.`, 'ok');
      window.location.href = '/seats';
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
      btn.textContent = 'Lanjut Pilih Kursi';
    }
  });

  // Buka modal otomatis jika datang dengan #pesan
  if (location.hash === '#pesan') openModal();
})();
