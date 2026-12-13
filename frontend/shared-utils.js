/*
 * Utilitas bersama halaman publik Cipta Jaya.
 * Dimuat sebagai script biasa SEBELUM script halaman utama.
 * Mengekspos window.SharedUtils = {formatRupiah, isOutOfStock}.
 */
(function () {
  const rupiah = new Intl.NumberFormat("id-ID");

  // 12500 -> "Rp 12.500"; nilai kosong/bukan angka -> "Rp 0".
  function formatRupiah(amount) {
    return `Rp ${rupiah.format(Number(amount) || 0)}`;
  }

  // Produk dianggap habis bila status stok atau sisa kuantitasnya menunjukkan 0.
  function isOutOfStock(product) {
    if (!product) return false;
    if (product.inStock === false || product.in_stock === false) return true;

    const status = String(product.status || product.stockStatus || product.availability || "").toLowerCase();
    if (status.includes("stok habis") || status === "out of stock" || status === "out-of-stock" || status === "habis") return true;

    const rawStockQty = product.stockQty ?? product.stock_qty ?? product.stock ?? null;
    if (rawStockQty == null || rawStockQty === "") return false;
    const stockQty = Number(rawStockQty);
    return Number.isFinite(stockQty) ? stockQty <= 0 : false;
  }

  window.SharedUtils = {formatRupiah, isOutOfStock};
})();
