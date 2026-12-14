const CART_KEY = "cj_cart_items";

function formatRupiah(amount) {
  return "Rp " + Number(amount || 0).toLocaleString("id-ID");
}

function getCart() {
  try {
    const raw = localStorage.getItem(CART_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCart(items) {
  localStorage.setItem(CART_KEY, JSON.stringify(items));
  renderCart();
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function updateQty(index, newQty) {
  const cart = getCart();
  const item = cart[index];
  if (!item) return;
  let qty = Math.max(1, parseInt(newQty, 10) || 1);
  // Batasi qty ke stok tersedia (available_stock ?? stock) bila diketahui.
  const maxStock = window.SharedUtils?.availableStock?.(item);
  if (maxStock != null) {
    if (maxStock < 1) {
      showToast(`Stok tersedia ${item.name} habis. Harap hapus item dari keranjang.`);
      qty = 1;
    } else if (qty > maxStock) {
      qty = maxStock;
      showToast(`Jumlah ${item.name} dibatasi ${maxStock} ${item.unit || "pcs"} sesuai stok tersedia.`);
    }
  }
  item.qty = qty;
  saveCart(cart);
}

function removeItem(index) {
  const cart = getCart();
  cart.splice(index, 1);
  saveCart(cart);
  showToast("Produk dihapus dari keranjang");
}

function buildRecapMessage(orderCode = "") {
  const cart = getCart();
  const name = document.getElementById("customerName").value.trim();
  const address = document.getElementById("customerAddress").value.trim();
  const notes = document.getElementById("customerNotes").value.trim();

  let total = 0;
  const lines = cart.map((item, idx) => {
    const subtotal = Number(item.price) * Number(item.qty);
    total += subtotal;
    return `${idx + 1}. ${item.name}\n   ${item.qty} ${item.unit} x ${formatRupiah(item.price)} = ${formatRupiah(subtotal)}`;
  });

  return [
    // Kode pesanan selalu di baris paling atas pesan WhatsApp.
    orderCode ? `Kode Pesanan: ${orderCode}` : null,
    orderCode ? "" : null,
    "Halo Admin Cipta Jaya, saya ingin memesan material berikut:",
    "",
    ...lines,
    "",
    `Total Estimasi: ${formatRupiah(total)}`,
    `Nama Pemesan: ${name}`,
    `Alamat Kirim: ${address}`,
    notes ? `Catatan: ${notes}` : null
  ].filter(line => line !== null).join("\n");
}

function renderCart() {
  const cart = getCart();
  const layout = document.getElementById("cartLayout");
  const empty = document.getElementById("emptyCart");
  const listEl = document.getElementById("cartItemsList");
  // Tombol checkout tidak boleh tertahan disabled; handler memvalidasi isi keranjang.
  const checkoutBtn = document.getElementById("checkoutBtn");
  if (checkoutBtn) checkoutBtn.disabled = false;

  const totalQty = cart.reduce((sum, item) => sum + Number(item.qty || 0), 0);
  const totalAmount = cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);

  document.getElementById("cartCount").textContent = totalQty;
  document.getElementById("cartTotal").textContent = formatRupiah(totalAmount);
  document.getElementById("summaryQty").textContent = `${totalQty} item`;
  document.getElementById("summaryTotal").textContent = formatRupiah(totalAmount);

  if (!cart.length) {
    layout.hidden = true;
    empty.hidden = false;
    return;
  }

  layout.hidden = false;
  empty.hidden = true;

  listEl.innerHTML = cart.map((item, index) => {
    const subtotal = Number(item.price) * Number(item.qty);
    const thumb = item.image
      ? `<img src="${item.image}" alt="${item.name}">`
      : `<span aria-hidden="true">🧱</span>`;
    const maxStock = window.SharedUtils?.availableStock?.(item);
    const reserved = window.SharedUtils?.reservedStock?.(item) || 0;
    const stockWarn = item.inStock === false || (maxStock != null && maxStock < 1)
      ? `<span class="item-stock-warn">Stok Tidak Ada — harap hapus</span>`
      : "";
    const stockInfo = maxStock == null
      ? ""
      : `<div class="item-stock-info">Tersedia: ${maxStock} ${item.unit || "pcs"}${reserved > 0 ? ` (${reserved} dalam antrean konfirmasi)` : ""}</div>`;

    return `
      <article class="cart-item">
        <div class="item-thumb">${thumb}</div>
        <div class="item-info">
          <h2>${item.name}</h2>
          <div class="item-meta">${item.category || "Material"} &bull; Satuan: ${item.unit || "pcs"}</div>
          <div class="item-price">${formatRupiah(item.price)} / ${item.unit || "pcs"}</div>
          ${stockWarn}
          ${stockInfo}
        </div>
        <div class="item-controls">
          <div class="qty-box">
            <button type="button" data-dec="${index}" aria-label="Kurangi jumlah">-</button>
            <input type="number" min="1" value="${item.qty}" data-qty="${index}" aria-label="Jumlah ${item.name}">
            <button type="button" data-inc="${index}" aria-label="Tambah jumlah">+</button>
          </div>
          <div class="item-subtotal">${formatRupiah(subtotal)}</div>
          <button class="remove-btn" type="button" data-remove="${index}">Hapus</button>
        </div>
      </article>
    `;
  }).join("");
}

document.addEventListener("DOMContentLoaded", () => {
  const listEl = document.getElementById("cartItemsList");
  const dialog = document.getElementById("confirmDialog");

  listEl?.addEventListener("click", event => {
    const dec = event.target.closest("[data-dec]");
    const inc = event.target.closest("[data-inc]");
    const rem = event.target.closest("[data-remove]");
    const cart = getCart();

    if (dec) {
      const idx = Number(dec.dataset.dec);
      updateQty(idx, Number(cart[idx]?.qty || 1) - 1);
    } else if (inc) {
      const idx = Number(inc.dataset.inc);
      updateQty(idx, Number(cart[idx]?.qty || 1) + 1);
    } else if (rem) {
      removeItem(Number(rem.dataset.remove));
    }
  });

  listEl?.addEventListener("change", event => {
    const input = event.target.closest("[data-qty]");
    if (input) updateQty(Number(input.dataset.qty), input.value);
  });

  function openCheckoutConfirmation() {
    const cart = getCart();
    if (!cart.length) {
      showToast("Keranjang masih kosong, silakan pilih produk terlebih dahulu");
      return;
    }
    const outItem = cart.find(item => item.inStock === false);
    if (outItem) {
      showToast(`Produk "${outItem.name}" stoknya habis, harap hapus dari keranjang`);
      return;
    }
    const overItem = cart.find(item => {
      const maxStock = window.SharedUtils?.availableStock?.(item);
      return maxStock != null && Number(item.qty) > maxStock;
    });
    if (overItem) {
      const maxStock = window.SharedUtils.availableStock(overItem);
      showToast(`Jumlah ${overItem.name} melebihi stok tersedia (${maxStock}).`);
      return;
    }
    const nameInput = document.getElementById("customerName");
    if (!nameInput?.value.trim()) {
      showToast("Nama pemesan wajib diisi sebelum checkout.");
      nameInput?.focus();
      return;
    }
    const addressInput = document.getElementById("customerAddress");
    if (!addressInput?.value.trim()) {
      showToast("Alamat pengiriman wajib diisi sebelum checkout.");
      addressInput?.focus();
      return;
    }
    document.getElementById("recapPreview").textContent = buildRecapMessage();
    if (!dialog.open) dialog.showModal();
  }

  // Klik tombol selalu ditangani langsung, tidak bergantung pada validasi form.
  document.getElementById("checkoutBtn")?.addEventListener("click", openCheckoutConfirmation);
  // Enter di input tetap memicu alur yang sama.
  document.getElementById("checkoutForm")?.addEventListener("submit", event => {
    event.preventDefault();
    openCheckoutConfirmation();
  });

  document.getElementById("confirmNo")?.addEventListener("click", () => dialog.close());

  document.getElementById("confirmYes")?.addEventListener("click", async () => {
    const cart = getCart();
    if (!cart.length) {
      dialog.close();
      renderCart();
      return;
    }
    const button = document.getElementById("confirmYes");
    if (button) button.disabled = true;
    try {
      if (!window.CIPTACheckout) throw new Error("Modul checkout tidak termuat. Muat ulang halaman.");
      // Simpan pesanan pending ke backend -> dapat order_code (CJ-XXXX).
      // Stok belum dikurangi; admin mengonfirmasi pesanan lewat dashboard.
      const address = (document.getElementById("customerAddress")?.value || "").trim();
      const notes = [
        (document.getElementById("customerNotes")?.value || "").trim(),
        address ? `Alamat kirim: ${address}` : ""
      ].filter(Boolean).join(" | ");
      const customerName = (document.getElementById("customerName")?.value || "").trim() || "Pelanggan";
      window.CIPTACheckout.rememberCustomerName(customerName);
      const order = await window.CIPTACheckout.createOrder({
        customerName,
        notes,
        items: cart.map(item => ({
          product_id: item.id,
          qty: Number(item.qty) || 1,
          price: Number(item.price) || 0
        }))
      });
      const message = buildRecapMessage(order.order_code);
      const waUrl = window.CIPTACheckout.whatsappUrl(message);
      if (!waUrl) throw new Error("Nomor WhatsApp toko belum dikonfigurasi.");
      dialog.close();
      // Pesanan tersimpan: kosongkan keranjang lalu langsung ke WhatsApp.
      localStorage.removeItem(CART_KEY);
      renderCart();
      window.location.assign(waUrl);
    } catch (error) {
      showToast(error.message || "Checkout gagal. Keranjang tidak diubah.");
    } finally {
      if (button) button.disabled = false;
    }
  });

  document.getElementById("menuButton")?.addEventListener("click", () => {
    const nav = document.getElementById("primaryNav");
    const open = nav.classList.toggle("open");
    document.getElementById("menuButton").setAttribute("aria-expanded", String(open));
  });

  renderCart();
});
