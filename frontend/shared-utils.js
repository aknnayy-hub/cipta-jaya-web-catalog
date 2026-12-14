/*
 * Utilitas bersama halaman publik Cipta Jaya.
 * Dimuat sebagai script biasa SEBELUM script halaman utama.
 * Mengekspos window.SharedUtils = {formatRupiah, availableStock, reservedStock, isOutOfStock}.
 */
(function () {
  const rupiah = new Intl.NumberFormat("id-ID");

  // 12500 -> "Rp 12.500"; nilai kosong/bukan angka -> "Rp 0".
  function formatRupiah(amount) {
    return `Rp ${rupiah.format(Number(amount) || 0)}`;
  }

  // Stok tersedia (fisik - reservasi aktif), fallback ke stok fisik lama.
  function availableStock(product) {
    if (!product) return null;
    const raw = product.available_stock ?? product.availableStock
      ?? product.stock ?? product.stockQty ?? product.stock_qty ?? null;
    if (raw == null || raw === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.max(0, value) : null;
  }

  // Jumlah yang sedang dikunci pesanan pending (soft-reserve).
  function reservedStock(product) {
    if (!product) return 0;
    const value = Number(product.reserved_stock ?? product.reservedStock ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  // Produk dianggap habis bila status stok atau stok tersedianya menunjukkan 0.
  function isOutOfStock(product) {
    if (!product) return false;
    if (product.inStock === false || product.in_stock === false) return true;

    const status = String(product.status || product.stockStatus || product.availability || "").toLowerCase();
    if (status.includes("stok habis") || status === "out of stock" || status === "out-of-stock" || status === "habis") return true;

    const stock = availableStock(product);
    return stock == null ? false : stock <= 0;
  }

  window.SharedUtils = {formatRupiah, availableStock, reservedStock, isOutOfStock};
})();
