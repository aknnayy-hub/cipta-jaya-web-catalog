/*
 * Helper checkout pesanan WhatsApp untuk halaman publik.
 *
 * Alur:
 *   1. POST /api/orders  -> pesanan berstatus pending + order_code (CJ-XXXX)
 *   2. Pesan WhatsApp diawali baris "Kode Pesanan: CJ-XXXX"
 *   3. Keranjang di localStorage dikosongkan oleh halaman pemanggil
 *
 * Stok TIDAK diubah di sisi klien. Pengurangan stok hanya terjadi ketika admin
 * mengonfirmasi pesanan di dashboard (POST /api/orders/:id/confirm).
 */
(function () {
  const DEFAULT_WHATSAPP_NUMBER = "62895366125869";

  function apiBase() {
    const configured = window.CIPTA_API_BASE;
    if (configured != null && String(configured).trim() !== "") return String(configured).replace(/\/$/, "");
    // /config.js mengirim string kosong saat frontend & backend satu origin.
    if (configured === "") return "";
    // Mode preview tanpa server: arahkan ke backend lokal seperti halaman awal.
    const origin = window.location?.origin || "";
    return ["http://127.0.0.1:3000", "http://localhost:3000"].includes(origin) ? "" : "http://127.0.0.1:3000";
  }

  // Selalu hasilkan path root-relative (mis. "/api/orders"), termasuk saat
  // halaman dibuka dari sub-folder seperti /keranjang/.
  function apiUrl(path) {
    const value = String(path || "");
    return `${apiBase()}${value.startsWith("/") ? value : `/${value}`}`;
  }

  function whatsappNumber() {
    const configured = String(window.CIPTA_WHATSAPP_NUMBER || "").replace(/\D/g, "");
    return configured || DEFAULT_WHATSAPP_NUMBER;
  }

  function formatRupiah(amount) {
    return "Rp " + Number(amount || 0).toLocaleString("id-ID");
  }

  // Nama pelanggan terakhir yang diisi di halaman keranjang (jika ada).
  function customerName(fallback = "Pelanggan") {
    try {
      return String(localStorage.getItem("cj_customer_name") || "").trim() || fallback;
    } catch {
      return fallback;
    }
  }

  function rememberCustomerName(name) {
    try {
      const value = String(name || "").trim();
      if (value) localStorage.setItem("cj_customer_name", value);
    } catch { /* localStorage tidak tersedia */ }
  }

  // items: [{product_id, qty, price}]
  // price ikut dikirim sesuai kontrak frontend; backend tetap menghitung ulang
  // harga dari database dan tidak mempercayai harga dari browser.
  async function createOrder({items, customerName: orderCustomerName = "", customerPhone = "", notes = ""}) {
    if (!Array.isArray(items) || !items.length) {
      throw new Error("Keranjang masih kosong. Silakan pilih produk terlebih dahulu.");
    }
    const response = await fetch(apiUrl("/api/orders"), {
      method: "POST",
      credentials: "same-origin",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        customer_name: String(orderCustomerName || "").trim() || "Pelanggan",
        customer_phone: String(customerPhone || "").trim(),
        notes: String(notes || "").trim(),
        items: items.map(item => ({
          product_id: item.product_id,
          qty: Number(item.qty),
          price: Number(item.price) || 0
        }))
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.message || payload.error || `Checkout gagal (HTTP ${response.status}).`);
    }
    const order = payload.data || payload.order || payload;
    const orderCode = payload.order_code || order.order_code;
    if (!orderCode) throw new Error("Kode pesanan tidak diterima dari server.");
    return {...order, order_code: orderCode};
  }

  // Kode pesanan selalu menjadi baris paling atas pesan WhatsApp.
  function buildMessage({orderCode, intro = "Halo Cipta Jaya, saya ingin memesan:", items = [], total, extraLines = []}) {
    const lines = [`Kode Pesanan: ${orderCode}`, "", intro];
    for (const item of items) {
      const price = Number(item.price) || 0;
      const qty = Number(item.qty) || 0;
      lines.push(`- ${item.name} (${qty} ${item.unit || "pcs"}) — ${formatRupiah(price * qty)}`);
    }
    if (total != null) lines.push(`Total: ${formatRupiah(total)}`);
    lines.push(...extraLines.filter(Boolean));
    return lines.join("\n");
  }

  function whatsappUrl(message) {
    const number = whatsappNumber();
    return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : "";
  }

  function openWhatsApp(message) {
    const url = whatsappUrl(message);
    if (!url) throw new Error("Nomor WhatsApp toko belum dikonfigurasi.");
    window.open(url, "_blank", "noopener,noreferrer");
    return url;
  }

  window.CIPTACheckout = {
    apiBase, apiUrl, whatsappNumber, formatRupiah, customerName, rememberCustomerName,
    createOrder, buildMessage, whatsappUrl, openWhatsApp
  };
})();
