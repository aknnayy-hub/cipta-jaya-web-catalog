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
let activeCategory = "";
let loadFailed = false;
let loading = API_ENABLED;
let searchTimeout;
let requestNumber = 0;
const cart = new Map();
const money = new Intl.NumberFormat("id-ID");
const productGrid = document.querySelector("#productGrid");
const searchInputs = [document.querySelector("#catalogSearch"), document.querySelector("#mobileSearch")];
const detailDialog = document.querySelector("#detailDialog");
const cartDialog = document.querySelector("#cartDialog");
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

function formatPrice(value) {
  return `Rp ${money.format(Number(value) || 0)}`;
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

function productMatchesCategory(product, category) {
  if (!category) return true;
  const key = String(product.categoryKey || "");
  if (key) return key === category;
  const name = String(product.category || "").toLocaleLowerCase("id");
  return (categoryAliases[category] || []).some(alias => name.includes(alias));
}

function visibleProducts() {
  const query = searchInputs.map(input => input.value.trim().toLocaleLowerCase("id")).find(Boolean) || "";
  return products
    .filter(product => {
      const searchable = `${product.name || ""} ${product.category || ""} ${product.sku || ""}`.toLocaleLowerCase("id");
      // Hanya produk unggulan (is_featured / produk_unggulan == 1) yang ditampilkan di etalase.
      const isFeatured = product.featured === true || product.is_featured === 1 || product.produk_unggulan === 1 || product.featured === 1;
      return isFeatured && productMatchesCategory(product, activeCategory) && (!query || searchable.includes(query));
    })
    .sort((a, b) => Number(isOutOfStock(a)) - Number(isOutOfStock(b)));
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
  // Etalase maksimal 4 produk unggulan.
  productGrid.innerHTML = list.slice(0, 4).map((product, index) => {
    const image = productImage(product.image);
    const title = escapeHtml(product.name || "Produk Cipta Jaya");
    const id = escapeHtml(product.id);
    const outOfStock = isOutOfStock(product);
    // Hybrid image loading: 8 produk pertama eager+high, sisanya lazy+async.
    const imgLoading = index < 8
      ? 'loading="eager" fetchpriority="high"'
      : 'loading="lazy" decoding="async"';
    // Etalase (showcase only): tanpa harga, tanpa tombol keranjang/detail. Klik kartu -> modal info.
    return `<article class="product-card${outOfStock ? " is-out-of-stock" : ""}" data-id="${id}" role="button" tabindex="0" aria-label="Lihat detail ${title}">
      <div class="product-image-wrap">
        ${image ? `<img src="${escapeHtml(image)}" alt="${title}" ${imgLoading}>` : `<span class="product-image-placeholder" role="img" aria-label="Foto belum tersedia">▧</span>`}
        ${outOfStock ? `<span class="out-of-stock-overlay">Stok Habis</span>` : ""}
      </div>
      <div class="product-info">
        <p class="product-category">${escapeHtml(product.category || "Bahan Bangunan")}</p>
        <h3 class="product-title">${title}</h3>
        <p class="product-description">${escapeHtml(product.description || "Material bangunan berkualitas untuk kebutuhan proyek Anda.")}</p>
      </div>
    </article>`;
  }).join("");
}

function cartProducts() {
  return [...cart.values()];
}

function loadCart() {
  try {
    const stored = localStorage.getItem(CART_STORAGE_KEY);
    if (stored === null) return;
    const entries = JSON.parse(stored);
    if (!Array.isArray(entries)) throw new Error("Format keranjang tidak valid.");
    for (const entry of entries) {
      // Dukung dua bentuk: {product,quantity} (lama) & flat {id,name,price,unit,image,qty} (katalog/keranjang).
      const source = entry?.product || entry;
      const product = source || {};
      const quantity = Number(entry?.qty ?? entry?.quantity ?? source?.qty);
      if (product?.id == null || !product.name || !Number.isFinite(Number(product.price))
          || !Number.isInteger(quantity) || quantity < 1) {
        throw new Error("Isi keranjang tidak valid.");
      }
      cart.set(String(product.id), {product, quantity});
    }
  } catch (error) {
    console.error("Keranjang tersimpan tidak dapat dibaca:", error);
    toast("Keranjang tersimpan tidak dapat dibaca. Silakan susun ulang keranjang.");
    cart.clear();
  }
}

function persistCart() {
  try {
    // Struktur flat yang sama dengan Katalog/Keranjang: {id,name,category,price,basePrice,unit,image,inStock,qty,sku,wholesalePrice,wholesaleMin}.
    const serializable = cartProducts().map(({product, quantity}) => ({
      id: product.id,
      name: product.name,
      category: product.category || "",
      price: Number(product.price) || 0,
      basePrice: Number(product.basePrice ?? product.price) || 0,
      unit: product.unit || "pcs",
      image: product.image || "",
      inStock: product.inStock !== false,
      qty: quantity,
      sku: product.sku || "",
      wholesalePrice: product.wholesalePrice ?? null,
      wholesaleMin: product.wholesaleMin ?? null
    }));
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(serializable));
  } catch (error) {
    console.error("Keranjang tidak dapat disimpan:", error);
    toast("Perubahan keranjang tidak dapat disimpan di browser ini.");
  }
}

function cartTotal() {
  return cartProducts().reduce((total, item) => total + (Number(item.product.price) || 0) * item.quantity, 0);
}

function renderCart() {
  const items = cartProducts();
  const count = items.reduce((total, item) => total + item.quantity, 0);
  const total = formatPrice(cartTotal());
  document.querySelector("#cartCount").textContent = count;
  document.querySelector("#cartTotal").textContent = total;
  document.querySelector("#openCart").setAttribute("aria-label", `Buka keranjang, ${count} produk`);
  document.querySelector("#dialogCartTotal").textContent = total;
  document.querySelector("#cartEmpty").hidden = items.length > 0;
  document.querySelector("#cartItems").innerHTML = items.map(({product, quantity}) => {
    const image = productImage(product.image);
    const title = escapeHtml(product.name || "Produk Cipta Jaya");
    const id = escapeHtml(product.id);
    return `<article class="cart-item">
      ${image ? `<img src="${escapeHtml(image)}" alt="">` : `<span class="product-image-placeholder" aria-hidden="true">▧</span>`}
      <div><b>${title}</b><small>${formatPrice(product.price)} / ${escapeHtml(product.unit || "pcs")}</small></div>
      <div class="cart-item-quantity">
        <button class="quantity-button" type="button" data-action="decrease" data-id="${id}" aria-label="Kurangi ${title}">−</button>
        <span>${quantity}</span>
        <button class="quantity-button" type="button" data-action="increase" data-id="${id}" aria-label="Tambah ${title}">+</button>
      </div>
    </article>`;
  }).join("");
  const checkout = document.querySelector("#checkoutWhatsapp");
  checkout.setAttribute("aria-disabled", String(items.length === 0));
}

function toast(message) {
  const node = document.querySelector("#toast");
  node.textContent = message;
  node.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => node.classList.remove("show"), 2600);
}

function addToCart(product) {
  if (isOutOfStock(product)) return;
  const id = String(product.id);
  const current = cart.get(id);
  cart.set(id, {product, quantity: (current?.quantity || 0) + 1});
  persistCart();
  renderCart();
  toast(`${product.name} ditambahkan ke keranjang.`);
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
  renderCart();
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

document.querySelector("#openCart").addEventListener("click", () => {
  renderCart();
  cartDialog.showModal();
});
document.querySelector("#closeCart").addEventListener("click", () => cartDialog.close());
document.querySelector("#closeDetail").addEventListener("click", () => detailDialog.close());

document.querySelector("#cartItems").addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const id = button.dataset.id;
  const item = cart.get(id);
  if (!item) return;
  if (button.dataset.action === "increase") cart.set(id, {...item, quantity: item.quantity + 1});
  if (button.dataset.action === "decrease") {
    if (item.quantity <= 1) cart.delete(id);
    else cart.set(id, {...item, quantity: item.quantity - 1});
  }
  persistCart();
  renderCart();
});

function whatsappUrl(message) {
  const number = String(window.CIPTA_WHATSAPP_NUMBER || "").replace(/\D/g, "");
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : "";
}

for (const link of [document.querySelector("#headerWhatsapp"), document.querySelector("#footerWhatsapp")].filter(Boolean)) {
  const url = whatsappUrl("Halo Cipta Jaya, saya ingin bertanya mengenai produk bahan bangunan.");
  if (url) link.href = url;
}

document.querySelector("#checkoutWhatsapp").addEventListener("click", async event => {
  event.preventDefault();
  const items = cartProducts();
  if (!items.length) {
    toast("Keranjang masih kosong. Silakan pilih material terlebih dahulu.");
    return;
  }
  const checkout = event.currentTarget;
  if (checkout.getAttribute("aria-busy") === "true") return;
  checkout.setAttribute("aria-busy", "true");
  try {
    // Buat pesanan pending di backend -> dapat order_code (CJ-XXXX).
    // Stok belum dikurangi; admin mengonfirmasi lewat dashboard.
    const order = await window.CIPTACheckout.createOrder({
      customerName: window.CIPTACheckout.customerName(),
      items: items.map(({product, quantity}) => ({
        product_id: product.id,
        qty: quantity,
        price: Number(product.price) || 0
      }))
    });
    const message = window.CIPTACheckout.buildMessage({
      orderCode: order.order_code,
      items: items.map(({product, quantity}) => ({
        name: product.name,
        qty: quantity,
        unit: product.unit,
        price: Number(product.price) || 0
      })),
      total: cartTotal()
    });
    window.CIPTACheckout.openWhatsApp(message);
  } catch (error) {
    toast(error.message || "Checkout gagal. Keranjang tidak diubah.");
    return;
  } finally {
    checkout.removeAttribute("aria-busy");
  }
  // Hanya kosongkan keranjang setelah pesanan tersimpan & WhatsApp dibuka.
  cart.clear();
  try {
    localStorage.removeItem(CART_STORAGE_KEY);
  } catch (error) {
    console.error("Keranjang tidak dapat dikosongkan:", error);
  }
  renderCart();
  cartDialog.close();
});

loadCart();
renderProducts();
renderCart();
loadProducts();
