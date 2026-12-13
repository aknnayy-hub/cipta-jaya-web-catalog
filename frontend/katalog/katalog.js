const SAMPLE_PRODUCTS = [
  {
    id: "prod-semen-mp-50",
    name: "Semen Merah Putih PCC 50 Kg",
    category: "Semen & Pasir",
    price: 68000,
    unit: "sak",
    wholesalePrice: 65000,
    wholesaleMin: 40,
    stockQty: 120,
    status: "Dipublikasikan",
    featured: true,
    description: "Semen Portland Komposit berkualitas tinggi untuk konstruksi umum, plesteran, dan pasangan bata.",
    image: "../halaman.awal/assets/hero-semen.jpg"
  },
  {
    id: "prod-besi-ulir-10",
    name: "Besi Beton Ulir 10mm SNI (12m)",
    category: "Besi & Baja",
    price: 82500,
    unit: "batang",
    wholesalePrice: 79000,
    wholesaleMin: 50,
    stockQty: 85,
    status: "Dipublikasikan",
    featured: true,
    description: "Besi tulangan ulir bersertifikat SNI untuk struktur kolom, balok, dan pondasi bangunan.",
    image: ""
  },
  {
    id: "prod-cat-interior-5kg",
    name: "Cat Tembok Interior Anti-Noda 5 Kg",
    category: "Cat Tembok",
    price: 145000,
    unit: "galon",
    wholesalePrice: null,
    wholesaleMin: null,
    stockQty: 32,
    status: "Dipublikasikan",
    featured: true,
    description: "Cat tembok matte dengan daya tutup maksimal, rendah bau, dan mudah dibersihkan.",
    image: ""
  },
  {
    id: "prod-bata-ringan-10",
    name: "Bata Ringan Hebel AAC 10cm",
    category: "Bata & Mortar",
    price: 640000,
    unit: "m³",
    wholesalePrice: 615000,
    wholesaleMin: 10,
    stockQty: 18,
    status: "Dipublikasikan",
    featured: true,
    description: "Bata ringan presisi tinggi, ringan, kedap suara, dan mempercepat pengerjaan dinding.",
    image: ""
  },
  {
    id: "prod-pipa-pvc-3",
    name: "Pipa PVC 3 Inch Tipe AW (4m)",
    category: "Pipa & Sanitari",
    price: 95000,
    unit: "batang",
    wholesalePrice: 90000,
    wholesaleMin: 20,
    stockQty: 45,
    status: "Dipublikasikan",
    featured: false,
    description: "Pipa PVC tebal tipe AW tahan tekanan tinggi untuk saluran air bersih dan pembuangan.",
    image: ""
  },
  {
    id: "prod-pasir-lumajang",
    name: "Pasir Cor Hitam Super (1 Rit)",
    category: "Semen & Pasir",
    price: 1450000,
    unit: "rit",
    wholesalePrice: null,
    wholesaleMin: null,
    stockQty: 0,
    status: "Stok Habis",
    featured: false,
    description: "Pasir cor bersih minim lumpur, cocok untuk pengecoran dak dan pondasi kokoh.",
    image: ""
  },
  {
    id: "prod-galvalum-030",
    name: "Atap Spandek Galvalum 0.30mm",
    category: "Atap & Seng",
    price: 58000,
    unit: "meter",
    wholesalePrice: 55000,
    wholesaleMin: 100,
    stockQty: 200,
    status: "Dipublikasikan",
    featured: false,
    description: "Atap seng galvalum tahan karat dan cuaca ekstrem untuk kanopi, gudang, dan rumah.",
    image: ""
  },
  {
    id: "prod-mortar-perekat",
    name: "Mortar Perekat Bata Ringan 40 Kg",
    category: "Bata & Mortar",
    price: 89000,
    unit: "sak",
    wholesalePrice: 84000,
    wholesaleMin: 30,
    stockQty: 0,
    status: "Stok Habis",
    featured: false,
    description: "Semen instan perekat bata ringan dengan daya rekat tinggi dan aplikasi tipis.",
    image: ""
  }
];

const CART_KEY = "cj_cart_items";
let activeCategory = "all";

// === Data katalog dari API (produk yang dipublikasikan admin) ===
const API_BASE = window.CIPTA_API_BASE || "";
const API_ENABLED = window.CIPTA_API_ENABLED ?? (window.location.protocol !== "file:" || Boolean(API_BASE));
let products = [];                 // sumber data aktif (dari API, atau SAMPLE_PRODUCTS hanya fallback offline)
let activeProduct = null;        // produk yang sedang ditampilkan di Modal Quick View

function mapProduct(p) {
  return {
    id: p.id,
    name: p.name,
    sku: p.sku || "",
    category: p.category,
    price: Number(p.price) || 0,
    unit: p.unit || "pcs",
    wholesalePrice: p.wholesalePrice == null ? null : Number(p.wholesalePrice),
    wholesaleMin: p.wholesaleMin == null ? null : Number(p.wholesaleMin),
    stockQty: Number(p.stockQty ?? p.stock_qty) || 0,
    status: p.status || "Dipublikasikan",
    published: p.published == null ? true : Boolean(p.published),
    archived: Boolean(p.archived),
    featured: Boolean(p.featured),
    description: p.description || "",
    image: p.image || ""
  };
}

async function loadProducts() {
  if (!API_ENABLED) {
    products = SAMPLE_PRODUCTS.map(mapProduct);   // mode offline / file:// saja
    renderProducts();
    return;
  }
  try {
    const response = await fetch(`${API_BASE}/api/products`, {credentials: "include"});
    if (!response.ok) throw new Error(`API ${response.status}`);
    const payload = await response.json();
    const list = Array.isArray(payload) ? payload : (payload.data || payload.items || []);
    // Tampilkan semua produk yang dipublikasikan & tidak diarsipkan admin; JANGAN filter statis di sini.
    products = list.map(mapProduct).filter(p => p.published !== false && !p.archived);
  } catch (error) {
    products = [];                                // jangan tampilkan data contoh saat server aktif
    showToast("Data katalog gagal dimuat dari server.");
  }
  renderProducts();
}

function formatRupiah(amount) {
  return "Rp " + Number(amount || 0).toLocaleString("id-ID");
}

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
  updateCartBadge();
}

function updateCartBadge() {
  const cart = getCart();
  const totalQty = cart.reduce((sum, item) => sum + Number(item.qty || 0), 0);
  const totalAmount = cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
  const countEl = document.getElementById("cartCount");
  const totalEl = document.getElementById("cartTotal");
  if (countEl) countEl.textContent = totalQty;
  if (totalEl) totalEl.textContent = formatRupiah(totalAmount);
}

function showToast(message) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

// Checkout: simpan pesanan pending ke backend -> dapat order_code -> WhatsApp.
// Stok produk di tampilan TIDAK diubah di sini; stok baru berkurang saat admin
// mengonfirmasi pesanan di dashboard.
async function checkoutWhatsApp() {
  const cart = getCart();
  if (!cart.length) {
    showToast("Keranjang masih kosong. Silakan pilih material terlebih dahulu.");
    return;
  }
  const button = document.getElementById("checkoutButton");
  if (button) button.disabled = true;
  try {
    const order = await window.CIPTACheckout.createOrder({
      customerName: window.CIPTACheckout.customerName(),
      items: cart.map(item => ({
        product_id: item.id,
        qty: Number(item.qty) || 1,
        price: Number(item.price) || 0
      }))
    });
    const total = cart.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 0), 0);
    const message = window.CIPTACheckout.buildMessage({
      orderCode: order.order_code,
      items: cart.map(item => ({
        name: item.name,
        qty: item.qty,
        unit: item.unit,
        price: item.price
      })),
      total
    });
    window.CIPTACheckout.openWhatsApp(message);
    // Kosongkan keranjang hanya setelah pesanan tersimpan & WhatsApp dibuka.
    localStorage.removeItem(CART_KEY);
    updateCartBadge();
  } catch (error) {
    showToast(error.message || "Checkout gagal. Keranjang tidak diubah.");
  } finally {
    if (button) button.disabled = false;
  }
}

// Harga satuan efektif: pakai harga_grosir (wholesalePrice) bila qty >= min_grosir (wholesaleMin).
function effectiveUnitPrice(product, qty) {
  const base = Number(product.price) || 0;
  const wholesalePrice = product.wholesalePrice ?? product.harga_grosir ?? null;
  const wholesaleMin = product.wholesaleMin ?? product.min_grosir ?? null;
  if (wholesalePrice != null && wholesaleMin != null && Number(wholesaleMin) >= 1 && Number(qty) >= Number(wholesaleMin)) {
    return Number(wholesalePrice);
  }
  return base;
}

function addToCart(product, qty = 1) {
  if (!product || isOutOfStock(product) || Number(product.stockQty) <= 0) {
    showToast("Produk sedang tidak tersedia");
    return;
  }
  const maxStock = Number(product.stockQty) || 0;
  const requested = Math.max(1, Math.floor(Number(qty) || 1));
  const cart = getCart();
  const existing = cart.find(item => String(item.id) === String(product.id));
  // Batasi total di keranjang sesuai sisa stok produk.
  const alreadyInCart = existing ? Number(existing.qty || 0) : 0;
  const addQty = Math.min(requested, Math.max(0, maxStock - alreadyInCart));
  if (addQty < 1) {
    showToast("Jumlah di keranjang sudah mencapai batas stok.");
    return;
  }
  const totalQty = alreadyInCart + addQty;
  const price = effectiveUnitPrice(product, totalQty);

  if (existing) {
    existing.qty = totalQty;
    existing.price = price;                    // perbarui harga efektif (grosir) sesuai total qty
    existing.basePrice = Number(product.price) || 0;
    showToast("Jumlah produk di keranjang diperbarui");
  } else {
    cart.push({
      id: product.id,
      name: product.name,
      category: product.category,
      price,
      basePrice: Number(product.price) || 0,
      unit: product.unit,
      image: product.image,
      inStock: true,
      qty: totalQty,
      sku: product.sku || "",
      wholesalePrice: product.wholesalePrice ?? null,
      wholesaleMin: product.wholesaleMin ?? null
    });
    showToast("Produk berhasil ditambahkan ke keranjang");
  }
  saveCart(cart);
}

function getFilteredProducts() {
  const query = (document.getElementById("headerSearch")?.value || "").trim().toLowerCase();
  const stockFilter = document.getElementById("stockFilter")?.value || "all";
  const sortFilter = document.getElementById("sortFilter")?.value || "featured";

  // Jangan memfilter produk berdasarkan status publikasi di sini;
  // backend GET /api/products sudah hanya mengembalikan produk published & tidak diarsipkan.
  let list = products.filter(p => p.published !== false && !p.archived);

  if (activeCategory !== "all") {
    list = list.filter(p => p.category === activeCategory);
  }
  if (stockFilter === "ready") {
    list = list.filter(p => !isOutOfStock(p));
  } else if (stockFilter === "out") {
    list = list.filter(p => isOutOfStock(p));
  }
  if (query) {
    list = list.filter(p =>
      p.name.toLowerCase().includes(query) ||
      p.category.toLowerCase().includes(query) ||
      p.description.toLowerCase().includes(query)
    );
  }

  list.sort((a, b) => {
    // Ketersediaan stok menjadi prioritas utama sebelum sorting/filter/search apa pun.
    const stockOrder = Number(isOutOfStock(a)) - Number(isOutOfStock(b));
    if (stockOrder !== 0) return stockOrder;

    if (sortFilter === "price-asc") return a.price - b.price;
    if (sortFilter === "price-desc") return b.price - a.price;
    if (sortFilter === "name-asc") return a.name.localeCompare(b.name, "id");
    return Number(b.featured) - Number(a.featured);
  });

  return list;
}

function renderProducts() {
  const grid = document.getElementById("productGrid");
  const emptyState = document.getElementById("emptyState");
  const products = getFilteredProducts();

  if (!products.length) {
    grid.innerHTML = "";
    emptyState.hidden = false;
    return;
  }

  emptyState.hidden = true;
  grid.innerHTML = products.map((p, index) => {
    const isReady = !isOutOfStock(p);
    // Hybrid image loading: 8 produk pertama eager+high, sisanya lazy+async.
    const imgLoading = index < 8
      ? 'loading="eager" fetchpriority="high"'
      : 'loading="lazy" decoding="async"';
    const mediaHtml = p.image
      ? `<img src="${p.image}" alt="${p.name}" ${imgLoading}>`
      : `<div class="card-media-placeholder" aria-hidden="true">🧱</div>`;
    const stockOverlay = isReady ? "" : `<span class="out-of-stock-overlay">Stok Habis</span>`;
    const wholesaleHtml = p.wholesalePrice
      ? `<div class="card-wholesale">Grosir ${formatRupiah(p.wholesalePrice)} (min. ${p.wholesaleMin} ${p.unit})</div>`
      : "";

    return `
      <article class="product-card ${isReady ? "" : "is-out-of-stock"}" data-id="${p.id}">
        <div class="card-media" data-open="${p.id}" role="button" tabindex="0" aria-label="Lihat detail ${p.name}">
          ${mediaHtml}
          ${stockOverlay}
        </div>
        <div class="card-body">
          <h2 class="card-title" data-open="${p.id}" role="button" tabindex="0" aria-label="Lihat detail ${p.name}">${p.name}</h2>
          <div class="card-price-wrap">
            <div class="card-price">${formatRupiah(p.price)} <small>/ ${p.unit}</small></div>
            ${wholesaleHtml}
          </div>
          <div class="card-actions">
            <button class="button button-outline" type="button" data-open="${p.id}">Lihat Detail</button>
            <button class="button button-primary" type="button" data-add="${p.id}" ${isReady ? "" : "disabled"} aria-disabled="${isReady ? "false" : "true"}">
              ${isReady ? "+ Keranjang" : "Stok Habis"}
            </button>
          </div>
        </div>
      </article>
    `;
  }).join("");
}

document.addEventListener("DOMContentLoaded", () => {
  const params = new URLSearchParams(window.location.search);
  // Dukung parameter URL ?category=... (serta ?kategori=... lama) dari halaman lain.
  const initialCat = params.get("category") || params.get("kategori");
  const initialSearch = params.get("search") || params.get("q") || "";
  const categoryFilter = document.getElementById("categoryFilter");
  // Dukung parameter URL ?search=... (dari dropdown pencarian halaman awal).
  if (initialSearch) {
    const headerSearchEl = document.getElementById("headerSearch");
    if (headerSearchEl) headerSearchEl.value = initialSearch;
  }

  if (initialCat) activeCategory = initialCat;
  if (categoryFilter) {
    const validCategories = Array.from(categoryFilter.options).map(option => option.value);
    if (!validCategories.includes(activeCategory)) activeCategory = "all";
    categoryFilter.value = activeCategory;
    // Filter kategori real-time (event change) bersama pencarian, status stok, dan urutan.
    categoryFilter.addEventListener("change", event => {
      activeCategory = event.target.value;
      renderProducts();
    });
  }

  document.getElementById("headerSearch")?.addEventListener("input", renderProducts);
  document.getElementById("stockFilter")?.addEventListener("change", renderProducts);
  document.getElementById("sortFilter")?.addEventListener("change", renderProducts);

  document.getElementById("resetFilters")?.addEventListener("click", () => {
    activeCategory = "all";
    document.getElementById("headerSearch").value = "";
    document.getElementById("stockFilter").value = "all";
    if (categoryFilter) categoryFilter.value = "all";
    renderProducts();
  });

  const productGridEl = document.getElementById("productGrid");

  productGridEl?.addEventListener("click", event => {
    // 1) tombol keranjang kartu -> tambah 1 (tanpa membuka modal)
    const addBtn = event.target.closest("[data-add]");
    if (addBtn) {
      event.stopPropagation();
      if (addBtn.disabled) return;
      const product = products.find(p => String(p.id) === String(addBtn.dataset.add));
      if (product && !isOutOfStock(product)) addToCart(product, 1);
      return;
    }
    // 2) 'Lihat Detail' / foto / judul kartu -> Modal Quick View (bukan redirect)
    const opener = event.target.closest("[data-open]");
    if (opener) { event.stopPropagation(); openQuickView(opener.dataset.open); }
  });

  productGridEl?.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const opener = event.target.closest("[data-open]");
    if (!opener) return;
    event.preventDefault();
    openQuickView(opener.dataset.open);
  });

  document.getElementById("menuButton")?.addEventListener("click", () => {
    const nav = document.getElementById("primaryNav");
    const open = nav.classList.toggle("open");
    document.getElementById("menuButton").setAttribute("aria-expanded", String(open));
  });

  document.getElementById("checkoutButton")?.addEventListener("click", checkoutWhatsApp);

  // Modal Quick View wiring.
  document.getElementById("qvClose")?.addEventListener("click", closeQuickView);
  document.getElementById("qvQty")?.addEventListener("input", updateSubtotal);
  document.getElementById("qvQty")?.addEventListener("change", clampQtyField);
  document.getElementById("qvQty")?.addEventListener("blur", clampQtyField);
  document.getElementById("qvDec")?.addEventListener("click", () => setQty(currentQty() - 1));
  document.getElementById("qvInc")?.addEventListener("click", () => setQty(currentQty() + 1));
  document.getElementById("qvAdd")?.addEventListener("click", () => {
    if (!activeProduct || isOutOfStock(activeProduct)) return;
    addToCart(activeProduct, currentQty());   // jumlah sesuai input -> localStorage
    closeQuickView();                          // tutup modal + notifikasi singkat (toast) + update badge
  });
  document.getElementById("quickViewDialog")?.addEventListener("click", event => {
    if (event.target === document.getElementById("quickViewDialog")) closeQuickView();
  });

  updateCartBadge();
  loadProducts();
});

// === Modal Quick View Detail Produk (katalog) ===
function qvStockQty() { return Number(activeProduct && activeProduct.stockQty) || 0; }

function qtyInput() { return document.getElementById("qvQty"); }

function currentQty() {
  const n = Math.floor(Number(qtyInput() && qtyInput().value));
  return Number.isFinite(n) ? n : 1;
}

// Batasi nilai: minimum 1, maksimum sisa stok produk di database.
function clampQty(raw) {
  let n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) n = 1;
  if (n < 1) n = 1;
  const max = qvStockQty();
  if (max >= 1 && n > max) n = max;   // jangan melebihi stok
  if (max < 1) n = 1;                 // stok habis; tombol keranjang dinonaktifkan
  return n;
}

function setQty(value) {
  const input = qtyInput();
  if (!input) return;
  input.value = String(clampQty(value));
  updateSubtotal();
}

function clampQtyField() {
  const input = qtyInput();
  if (!input) return;
  input.value = String(clampQty(input.value));   // koreksi saat blur/change
  updateSubtotal();
}

// Estimasi subtotal real-time; pakai harga_grosir bila qty >= min_grosir.
function updateSubtotal() {
  if (!activeProduct) return;
  const qty = clampQty(currentQty());
  const unitPrice = effectiveUnitPrice(activeProduct, qty);
  const subtotal = unitPrice * qty;
  const wholesaleMin = activeProduct.wholesaleMin != null ? activeProduct.wholesaleMin : activeProduct.min_grosir;
  const wholesalePrice = activeProduct.wholesalePrice != null ? activeProduct.wholesalePrice : activeProduct.harga_grosir;
  const wholesaleActive = wholesalePrice != null && wholesaleMin != null
    && Number(wholesaleMin) >= 1 && qty >= Number(wholesaleMin);

  const subtotalEl = document.getElementById("qvSubtotal");
  if (subtotalEl) subtotalEl.textContent = formatRupiah(subtotal);
  const unitPriceEl = document.getElementById("qvUnitPrice");
  if (unitPriceEl) unitPriceEl.textContent = formatRupiah(unitPrice);   // harga efektif
  const badge = document.getElementById("qvWholesaleActive");
  if (badge) badge.hidden = !wholesaleActive;
}

function openQuickView(id) {
  const product = products.find(p => String(p.id) === String(id));
  if (!product) return;
  activeProduct = product;

  const stock = Number(product.stockQty) || 0;
  const inStock = !isOutOfStock(product);
  const unit = product.unit || "pcs";

  const img = document.getElementById("qvImage");
  if (img) {
    if (product.image) { img.src = product.image; img.hidden = false; }
    else { img.src = ""; img.hidden = true; }
    img.alt = product.name || "";
  }

  const setText = (elId, text) => { const el = document.getElementById(elId); if (el) el.textContent = text; };
  setText("qvCategory", product.category || "Bahan Bangunan");
  setText("qvTitle", product.name || "Produk Cipta Jaya");
  setText("qvSku", product.sku || "-");
  setText("qvDescription", product.description || "Material bangunan berkualitas untuk kebutuhan proyek Anda.");
  setText("qvUnit", "/ " + unit);

  // Status stok real-time.
  const stockEl = document.getElementById("qvStock");
  if (stockEl) {
    stockEl.classList.toggle("ready", inStock);
    stockEl.classList.toggle("out", !inStock);
    stockEl.textContent = inStock
      ? "Tersedia: " + stock.toLocaleString("id-ID") + " " + unit
      : "Stok Habis";
  }

  // Promo harga grosir / kontraktor.
  const wholesalePrice = product.wholesalePrice != null ? product.wholesalePrice : product.harga_grosir;
  const wholesaleMin = product.wholesaleMin != null ? product.wholesaleMin : product.min_grosir;
  const wholesaleEl = document.getElementById("qvWholesale");
  if (wholesaleEl) {
    if (wholesalePrice != null && wholesaleMin != null) {
      wholesaleEl.hidden = false;
      wholesaleEl.textContent = "Harga Grosir: " + formatRupiah(wholesalePrice) + " / " + unit
        + " (min. pembelian " + Number(wholesaleMin).toLocaleString("id-ID") + " " + unit + ")";
    } else {
      wholesaleEl.hidden = true;
      wholesaleEl.textContent = "";
    }
  }

  // Kontrol jumlah fleksibel (- / input / +), max = sisa stok.
  const input = qtyInput();
  if (input) {
    input.min = "1";
    input.max = String(Math.max(1, stock));
    input.value = "1";
    input.disabled = !inStock;
  }
  const dec = document.getElementById("qvDec"); if (dec) dec.disabled = !inStock;
  const inc = document.getElementById("qvInc"); if (inc) inc.disabled = !inStock;
  const add = document.getElementById("qvAdd");
  if (add) {
    add.disabled = !inStock;   // stok habis -> dinonaktifkan
    add.setAttribute("aria-disabled", String(!inStock));
    add.textContent = inStock ? "+ Tambah ke Keranjang" : "Stok Habis";
  }

  updateSubtotal();
  document.getElementById("quickViewDialog")?.showModal();
}

function closeQuickView() {
  document.getElementById("quickViewDialog")?.close();
  activeProduct = null;
}
