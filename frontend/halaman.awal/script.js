/*
 * Set window.CIPTA_API_BASE before this file to connect the public catalog API.
 * The API must return published products; admin authorization belongs on the server.
 */
const DEFAULT_API_BASE = ["http://127.0.0.1:3000", "http://localhost:3000"].includes(window.location.origin)
  ? ""
  : "http://127.0.0.1:3000";
const API_BASE = (window.CIPTA_API_BASE || DEFAULT_API_BASE).replace(/\/$/, "");
const API_ENABLED = window.CIPTA_API_ENABLED ?? true;
const PRODUCT_ENDPOINT = `${API_BASE}/api/products`;
// Kunci & struktur keranjang disamakan dengan halaman Katalog / Keranjang.
const CART_STORAGE_KEY = "cj_cart_items";
const categoryAliases = {
  "Semen & Pasir": ["semen", "mortar", "pasir"],
  "Besi & Baja": ["besi", "baja", "tulangan"],
  "Bata & Mortar": ["bata", "dinding"],
  "Cat Tembok": ["cat", "pelapis", "waterproof"],
  "Pipa & Sanitari": ["pipa", "sanitari"],
  "Atap & Seng": ["atap", "seng", "spandek"]
};
const sampleProducts = [
  {
    id: "p-watershield",
    name: "Semen Merah Putih Watershield 50kg",
    category: "Semen & Mortar",
    categoryKey: "Semen & Pasir",
    price: 58000,
    unit: "sak",
    description: "Formula tahan air dengan daya rekat kuat, cocok untuk pondasi dan dinding basement.",
    image: "assets/semen-watershield.jpg"
  },
  {
    id: "p-besi-ulir",
    name: "Besi Beton Ulir D10 SNI (12m)",
    category: "Besi & Baja Tulangan",
    categoryKey: "Besi & Baja",
    price: 76500,
    unit: "btg",
    description: "Standar Nasional Indonesia dengan sertifikasi untuk kekuatan konstruksi.",
    image: "assets/besi-beton.jpg"
  },
  {
    id: "p-bata-ringan",
    name: "Bata Ringan AAC 10cm Prima",
    category: "Bata & Dinding",
    categoryKey: "Bata & Mortar",
    price: 580000,
    unit: "m³",
    description: "Presisi tinggi, kedap suara, dan mempercepat proses pengerjaan dinding.",
    image: "assets/bata-ringan.jpg"
  },
  {
    id: "p-waterproofing",
    name: "Cat Pelapis Waterproofing 4kg Grey",
    category: "Cat & Pelapis",
    categoryKey: "Cat Tembok",
    price: 165000,
    unit: "galon",
    description: "Pelindung elastis anti-bocor untuk dak beton, talang, dan dinding luar.",
    image: "assets/cat-waterproofing.jpg"
  }
];
let products = API_ENABLED ? [] : [...sampleProducts];
const activeCategory = "";
let loadFailed = false;
let loading = API_ENABLED;
let searchTimeout;
let requestNumber = 0;
let featuredSlots = 4;
const productGrid = document.querySelector("#productGrid");
const searchInputs = [document.querySelector("#catalogSearch"), document.querySelector("#mobileSearch")];
const detailDialog = document.querySelector("#detailDialog");
const searchDropdown = document.querySelector("#searchDropdown");
const catalogSearchInput = document.querySelector("#catalogSearch");

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function productImage(value) {
  if (!value) return "";
  const imagePath = String(value).trim();
  const isRelative = !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(imagePath);
  try {
    const url = new URL(imagePath, window.location.href);
    if (url.protocol === "file:" && isRelative) return url.href;
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

// Utilitas bersama (frontend/shared-utils.js): format Rupiah.
// Etalase unggulan sengaja tidak memakai status stok.
const {formatRupiah: formatPrice} = window.SharedUtils;

function productMatchesCategory(product, category) {
  if (!category) return true;
  const key = String(product.categoryKey || "");
  if (key) return key === category;
  const name = String(product.category || "").toLocaleLowerCase("id");
  return (categoryAliases[category] || []).some(alias => name.includes(alias));
}

function visibleProducts() {
  const query = searchInputs.map(input => input.value.trim().toLocaleLowerCase("id")).find(Boolean) || "";
  return products.filter(product => {
    const searchable = `${product.name || ""} ${product.category || ""} ${product.sku || ""}`.toLocaleLowerCase("id");
    // Hanya produk unggulan (is_featured / produk_unggulan == 1) yang ditampilkan di etalase.
    const isFeatured = product.featured === true || product.is_featured === 1 || product.produk_unggulan === 1 || product.featured === 1;
    return isFeatured && productMatchesCategory(product, activeCategory) && (!query || searchable.includes(query));
  });
}

// Dropdown search di navbar: hasil live, maksimal 4 produk (nama + harga).
function renderSearchDropdown() {
  if (!searchDropdown || !catalogSearchInput) return;
  const query = catalogSearchInput.value.trim().toLocaleLowerCase("id");
  if (!query) {
    searchDropdown.hidden = true;
    searchDropdown.innerHTML = "";
    return;
  }
  const results = products
    .filter(product => {
      const searchable = `${product.name || ""} ${product.category || ""} ${product.sku || ""}`.toLocaleLowerCase("id");
      return searchable.includes(query);
    })
    .slice(0, 4);
  if (!results.length) {
    searchDropdown.hidden = false;
    searchDropdown.innerHTML = `<div class="search-dropdown-empty">Tidak ada produk ditemukan.</div>`;
    return;
  }
  searchDropdown.hidden = false;
  searchDropdown.innerHTML = results.map(product => {
    const name = escapeHtml(product.name || "Produk Cipta Jaya");
    const price = escapeHtml(formatPrice(product.price));
    // Klik item -> halaman katalog produk.
    const href = `/katalog/katalog.html?search=${encodeURIComponent(product.name || "")}`;
    return `<a class="search-dropdown-item" role="option" href="${href}">
      <span class="search-dropdown-name">${name}</span>
      <span class="search-dropdown-price">${price}</span>
    </a>`;
  }).join("");
}

function renderProducts() {
  const list = visibleProducts();
  document.querySelector("#loadingProducts").hidden = !loading;
  document.querySelector("#loadError").hidden = !loadFailed;
  document.querySelector("#loadError").textContent = loadFailed
    ? "Katalog belum dapat dimuat. Periksa koneksi Anda dan coba lagi."
    : "";
  document.querySelector("#noResults").hidden = loadFailed || loading || list.length > 0;
  productGrid.hidden = loadFailed;
  // Etalase mengikuti jumlah slot unggulan aktif (4/8/12).
  productGrid.innerHTML = list.slice(0, featuredSlots).map((product, index) => {
    const image = productImage(product.image);
    const title = escapeHtml(product.name || "Produk Cipta Jaya");
    const id = escapeHtml(product.id);
    // Hybrid image loading: 8 produk pertama eager+high, sisanya lazy+async.
    const imgLoading = index < 8
      ? 'loading="eager" fetchpriority="high"'
      : 'loading="lazy" decoding="async"';
    // Etalase (showcase only): tanpa harga, tanpa status stok, tanpa tombol
    // keranjang/detail. Klik kartu -> modal info.
    return `<article class="product-card" data-id="${id}" role="button" tabindex="0" aria-label="Lihat detail ${title}">
      <div class="product-image-wrap">
        ${image ? `<img src="${escapeHtml(image)}" alt="${title}" ${imgLoading}>` : `<span class="product-image-placeholder" role="img" aria-label="Foto belum tersedia">▧</span>`}
      </div>
      <div class="product-info">
        <h3 class="product-title">${title}</h3>
        <p class="product-description">${escapeHtml(product.description || "Material bangunan berkualitas untuk kebutuhan proyek Anda.")}</p>
      </div>
    </article>`;
  }).join("");
}

// Badge keranjang navbar: membaca format flat yang sama dengan Katalog/Keranjang.
function updateCartBadge() {
  let items = [];
  try {
    const stored = localStorage.getItem(CART_STORAGE_KEY);
    const parsed = stored ? JSON.parse(stored) : [];
    items = Array.isArray(parsed) ? parsed : [];
  } catch {
    items = [];
  }
  let count = 0;
  let total = 0;
  for (const item of items) {
    const qty = Number(item?.qty ?? item?.quantity ?? item?.product?.qty ?? 0);
    const price = Number(item?.price ?? item?.product?.price ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    count += qty;
    total += (Number.isFinite(price) ? price : 0) * qty;
  }
  const countEl = document.querySelector("#cartCount");
  const totalEl = document.querySelector("#cartTotal");
  if (countEl) countEl.textContent = String(count);
  if (totalEl) totalEl.textContent = formatPrice(total);
}

// Sinkron antar-tab dan saat halaman kembali difokuskan.
window.addEventListener("storage", event => {
  if (event.key === null || event.key === CART_STORAGE_KEY) updateCartBadge();
});
window.addEventListener("focus", updateCartBadge);

function toast(message) {
  const node = document.querySelector("#toast");
  node.textContent = message;
  node.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => node.classList.remove("show"), 2600);
}

function openProductDetails(product) {
  const image = productImage(product.image);
  const detailImage = document.querySelector("#detailImage");
  detailImage.hidden = !image;
  detailImage.src = image;
  detailImage.alt = product.name || "";
  document.querySelector("#detailCategory").textContent = product.category || "Bahan Bangunan";
  document.querySelector("#detailTitle").textContent = product.name || "Produk Cipta Jaya";
  document.querySelector("#detailDescription").textContent = product.description || "Material bangunan berkualitas untuk kebutuhan proyek Anda.";
  // Modal informasional saja: tanpa harga, tanpa jumlah, tanpa keranjang.
  detailDialog.showModal();
}

async function loadFeaturedSlots() {
  if (!API_ENABLED) return;
  try {
    const response = await fetch(`${API_BASE}/api/settings`, {credentials: "same-origin"});
    if (!response.ok) return;
    const payload = await response.json();
    const slots = Number(payload.featured_slots);
    if ([4, 8, 12].includes(slots)) {
      featuredSlots = slots;
      renderProducts();
    }
  } catch { /* gunakan default 4 */ }
}

async function loadProducts() {
  if (!API_ENABLED) {
    renderProducts();
    renderSearchDropdown();
    return;
  }
  const currentRequest = ++requestNumber;
  loading = true;
  loadFailed = false;
  renderProducts();
  const query = searchInputs.map(input => input.value.trim()).find(Boolean) || "";
  const params = new URLSearchParams({
    featured: "true",          // hanya produk unggulan (is_featured / produk_unggulan == 1)
    published: "true",
    search: query,
    category: activeCategory
  });
  try {
    const response = await fetch(`${PRODUCT_ENDPOINT}?${params}`, {credentials: "same-origin"});
    if (!response.ok) throw new Error(`API ${response.status}`);
    const payload = response.status === 204 ? [] : await response.json();
    const result = Array.isArray(payload) ? payload : payload.data || payload.items;
    if (!Array.isArray(result)) throw new Error("Respons API tidak berisi daftar produk.");
    if (currentRequest !== requestNumber) return;
    products = result;
    loadFailed = false;
  } catch {
    if (currentRequest !== requestNumber) return;
    products = [];
    loadFailed = true;
    toast("Katalog gagal dimuat dari server.");
  }
  loading = false;
  renderProducts();
  renderSearchDropdown();
}

function openCardDetails(card) {
  const product = products.find(item => String(item.id) === String(card.dataset.id));
  if (product) openProductDetails(product);
}

// Kartu produk diklik -> modal informasi (tanpa transaksi/keranjang).
productGrid.addEventListener("click", event => {
  const card = event.target.closest(".product-card");
  if (card) openCardDetails(card);
});

productGrid.addEventListener("keydown", event => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const card = event.target.closest(".product-card");
  if (!card) return;
  event.preventDefault();
  openCardDetails(card);
});

for (const input of searchInputs) {
  input.addEventListener("input", () => {
    for (const otherInput of searchInputs) {
      if (otherInput !== input) otherInput.value = input.value;
    }
    // Dropdown search live (max 4 hasil) di bawah kolom search.
    if (input === catalogSearchInput) renderSearchDropdown();
    if (!API_ENABLED) {
      renderProducts();
      return;
    }
    requestNumber++;
    window.clearTimeout(searchTimeout);
    searchTimeout = window.setTimeout(loadProducts, 250);
  });
}

const menuButton = document.querySelector("#menuButton");
const primaryNav = document.querySelector("#primaryNav");
menuButton.addEventListener("click", () => {
  const open = menuButton.getAttribute("aria-expanded") !== "true";
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute("aria-label", open ? "Tutup menu" : "Buka menu");
  primaryNav.classList.toggle("open", open);
});
primaryNav.addEventListener("click", event => {
  if (event.target.closest("a")) {
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-label", "Buka menu");
    primaryNav.classList.remove("open");
  }
});

document.querySelector("#closeDetail").addEventListener("click", () => detailDialog.close());

function whatsappUrl(message) {
  const number = String(window.CIPTA_WHATSAPP_NUMBER || "").replace(/\D/g, "");
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : "";
}

for (const link of [document.querySelector("#headerWhatsapp"), document.querySelector("#footerWhatsapp")].filter(Boolean)) {
  const url = whatsappUrl("Halo Cipta Jaya, saya ingin bertanya mengenai produk bahan bangunan.");
  if (url) link.href = url;
}

updateCartBadge();
renderProducts();
loadFeaturedSlots();
loadProducts();
