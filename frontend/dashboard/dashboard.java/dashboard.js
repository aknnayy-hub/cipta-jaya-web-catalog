/*
 * Integrasi API: set window.CIPTA_API_BASE sebelum file ini, contoh:
 * window.CIPTA_API_BASE = "https://api.tokoanda.id";
 * GET /api/admin/products?search=&status=&page=1 (status: all|published|out|archived|draft|sampah)
 * POST /api/admin/products, PUT /api/admin/products/:id,
 * PATCH /api/admin/products/:id (featured, inStock, archived).
 * Soft Delete: DELETE /api/products/:id, PATCH /api/products/:id/restore,
 * DELETE /api/products/:id/permanent.
 * Backend wajib melindungi halaman dan endpoint ini; otorisasi tidak dapat
 * ditegakkan hanya dari frontend. Sertakan cookie sesi admin pada request.
 */
const API_BASE = window.CIPTA_API_BASE || "";
const API_ENABLED = window.CIPTA_API_ENABLED ?? (window.location.protocol !== "file:" || Boolean(API_BASE));
const ENDPOINT = `${API_BASE}/api/admin/products`;
const sampleProducts = [
  {id:"p-1",name:"Semen Merah Putih Watershield 50kg",sku:"SMP-WS-50KG",category:"Semen & Perekat",price:58500,featured:true,inStock:true,published:true,image:"dashboard.assets/product-semen-watershield.png",unit:"Sak"},
  {id:"p-2",name:"Semen Merah Putih PCC 40kg",sku:"SMP-PCC-40KG",category:"Semen & Perekat",price:52000,featured:true,inStock:true,published:true,image:"dashboard.assets/product-semen-pcc.png",unit:"Sak"},
  {id:"p-3",name:"Semen Putih Acian Instant 40kg",sku:"SMP-ACI-40KG",category:"Semen & Perekat",price:68000,featured:false,inStock:false,published:false,image:"dashboard.assets/product-semen-putih.png",unit:"Sak"},
  {id:"p-4",name:"Bata Ringan AAC 10cm Prima",sku:"AAC-10-PRM",category:"Bata & Mortar",price:580000,featured:true,inStock:true,published:true,image:"dashboard.assets/product-bata-aac.png",unit:"m³ (Kubik)"},
  {id:"p-5",name:"Cat Pelapis Waterproofing 4kg",sku:"CT-WPRF-04",category:"Cat Tembok",price:165000,featured:true,inStock:true,published:true,image:"dashboard.assets/product-cat-waterproof.png",unit:"Galon"}
];
let products = API_ENABLED ? [] : [...sampleProducts];
// Maksimal 4 produk unggulan (konsisten dengan backend & halaman awal).
const MAX_FEATURED = 4;
const FEATURED_LIMIT_MESSAGE = "Gagal: Maksimal 4 produk unggulan. Lepas tanda unggulan pada produk lain terlebih dahulu.";
let currentFilter = "all";
let usingFallback = !API_ENABLED;
let loadError = false;
let currentPage = 1;
let totalPages = 1;
let serverSummary = null;
const rows = document.querySelector("#productRows");
const emptyState = document.querySelector("#emptyState");
const dialog = document.querySelector("#productDialog");
const form = document.querySelector("#productForm");
const money = new Intl.NumberFormat("id-ID");

async function request(url, options = {}) {
  const response = await fetch(url, {credentials:"include", ...options, headers:{"Content-Type":"application/json", ...(options.headers || {})}});
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    // Baca pesan error spesifik dari backend (`message` atau `error`).
    const message = payload.message || payload.error || `API ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}
async function api(path = "", options = {}) { return request(`${ENDPOINT}${path}`, options); }
function escapeHtml(value = "") { return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c])); }
function filteredProducts() {
  const query = `${document.querySelector("#globalSearch").value} ${document.querySelector("#tableSearch").value}`.trim().toLocaleLowerCase("id");
  return products.filter(p => {
    const isTrash = Boolean(p.deletedAt);
    const matchFilter = currentFilter === "sampah"
      ? isTrash
      : !isTrash && (currentFilter === "all" || (currentFilter === "published" && p.published && !p.archived) || (currentFilter === "out" && !p.inStock && !p.archived) || (currentFilter === "archived" && p.archived) || (currentFilter === "draft" && !p.published && !p.archived));
    const matchQuery = !query || `${p.name} ${p.sku} ${p.category}`.toLocaleLowerCase("id").includes(query);
    return matchFilter && matchQuery;
  });
}
function render() {
  const list = filteredProducts();
  rows.innerHTML = list.map(p => `<tr class="${p.inStock ? "" : "out-row"}">
    <td>${p.image ? `<img class="product-photo" src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy">` : `<span class="product-photo placeholder-photo" role="img" aria-label="Foto ${escapeHtml(p.name)}">▧</span>`}</td>
    <td><b class="product-name">${escapeHtml(p.name)}</b><span class="product-sku">SKU: ${escapeHtml(p.sku)} • ${escapeHtml(p.unit || "")}</span></td>
    <td><span class="category">${escapeHtml(p.category)}</span></td><td><span class="price">Rp ${money.format(Number(p.price) || 0)}</span></td>
    <td><button class="featured-toggle ${p.featured ? "on" : ""}" data-action="featured" data-id="${escapeHtml(p.id)}" aria-label="${p.featured ? "Hapus dari" : "Jadikan"} produk unggulan" aria-pressed="${Boolean(p.featured)}">★</button></td>
    <td><button class="stock-toggle ${p.inStock ? "" : "off"}" data-action="stock" data-id="${escapeHtml(p.id)}" aria-label="Ubah status stok" aria-pressed="${Boolean(p.inStock)}"><span class="switch"></span>${p.inStock ? "Ready" : "Tidak Ada"}</button></td>
    <td><span class="status-pill ${p.inStock ? "" : "out"}">${p.deletedAt ? "Dihapus" : p.archived ? "Diarsipkan" : p.inStock ? (p.published ? "Dipublikasikan" : "Draf") : "Stok Habis"}</span></td>
    <td><div class="row-actions">${p.deletedAt || currentFilter === "sampah"
      ? `<button class="restore" data-action="restore" data-id="${escapeHtml(p.id)}">Pulihkan</button><button class="danger" data-action="permanent" data-id="${escapeHtml(p.id)}">Hapus Permanen</button>`
      : `<button data-action="edit" data-id="${escapeHtml(p.id)}">Ubah</button><button class="archive" data-action="archive" data-id="${escapeHtml(p.id)}">${p.archived ? "Pulihkan" : "Arsip"}</button><button class="danger" data-action="delete" data-id="${escapeHtml(p.id)}">Hapus</button>`
    }</div></td>
  </tr>`).join("");
  emptyState.hidden = list.length > 0;
  emptyState.textContent = loadError ? "Data produk gagal dimuat. Periksa koneksi API dan coba lagi." : "Produk tidak ditemukan.";
  document.querySelector("#resultSummary").textContent = loadError
    ? "Gagal memuat data produk dari server"
    : `Menampilkan ${list.length} produk pada halaman ${currentPage} dari ${totalPages}`;
  if (usingFallback) {
    document.querySelector("#totalCount").textContent = "48";
    document.querySelector("#featuredCount").textContent = "6";
    document.querySelector("#readyCount").textContent = "43";
    document.querySelector("#outCount").textContent = "5";
    document.querySelector("#allTabCount").textContent = "(48)";
    const sampahCount = document.querySelector("#sampahTabCount");
    if (sampahCount) sampahCount.textContent = "(0)";
  } else {
    const summary = serverSummary || {};
    document.querySelector("#totalCount").textContent = summary.total || 0;
    document.querySelector("#featuredCount").textContent = summary.featured || 0;
    document.querySelector("#readyCount").textContent = summary.ready || 0;
    document.querySelector("#outCount").textContent = summary.outOfStock || 0;
    document.querySelector("#allTabCount").textContent = `(${summary.total || 0})`;
    document.querySelector("#publishedTabCount").textContent = `(${summary.published || 0})`;
    document.querySelector("#outTabCount").textContent = `(${summary.outOfStock || 0})`;
    document.querySelector("#archivedTabCount").textContent = `(${summary.archived || 0})`;
    document.querySelector("#draftTabCount").textContent = `(${summary.draft || 0})`;
    document.querySelector("#sampahTabCount").textContent = `(${summary.trash ?? summary.sampah ?? 0})`;
  }
  renderPagination();
}
function toast(message) { const node = document.querySelector("#toast"); node.textContent = message; node.classList.add("show"); setTimeout(() => node.classList.remove("show"), 2600); }

// Jumlah produk unggulan aktif total (dari server, fallback hitung lokal).
function featuredTotal() {
  const summaryCount = Number(serverSummary?.featured);
  if (Number.isFinite(summaryCount)) return summaryCount;
  return products.filter(p => p.featured && !p.deletedAt).length;
}
// Boleh menandai `product` sebagai unggulan bila belum unggulan & kuota 4 belum penuh.
function canMarkFeatured(product) {
  return Boolean(product?.featured) || featuredTotal() < MAX_FEATURED;
}

// Pesan error spesifik di dalam modal form.
const PHOTO_ERROR_MESSAGE = "Gagal: Ukuran foto maksimal 5 MB dan format harus JPG/PNG/WEBP.";
function showFormError(message) {
  const box = document.querySelector("#formError");
  if (!box) return;
  box.textContent = message || "";
  box.hidden = !message;
}
function clearFormError() { showFormError(""); }
async function persistProduct(id, changes) {
  const product = products.find(p => String(p.id) === String(id));
  if (!product) return;
  const next = {...product, ...changes};
  if (!usingFallback) {
    try {
      const result = await api(`/${encodeURIComponent(id)}`, {method:"PATCH", body:JSON.stringify(changes)});
      Object.assign(product, result?.data || result || next);
    }
    catch (error) {
      if (error.status === 401 || error.status === 403) window.location.replace("../login/login.html");
      else toast(error.message || "Perubahan gagal disimpan ke server.");
      return;
    }
  }
  if (usingFallback) Object.assign(product, next);
  await loadProducts();
}
rows.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]"); if (!button) return;
  const product = products.find(p => String(p.id) === button.dataset.id); if (!product) return;
  if (button.dataset.action === "edit") openDialog(product);
  if (button.dataset.action === "featured") {
    // Validasi maksimal 4 produk unggulan.
    if (!product.featured && !canMarkFeatured(product)) { toast(FEATURED_LIMIT_MESSAGE); return; }
    persistProduct(product.id, {featured:!product.featured});
  }
  if (button.dataset.action === "stock") persistProduct(product.id, {stockQty:product.inStock ? 0 : Math.max(1, Number(product.stockQty) || 0)});
  if (button.dataset.action === "archive") persistProduct(product.id, {archived:!product.archived});
  if (button.dataset.action === "delete") softDeleteProduct(product);
  if (button.dataset.action === "restore") restoreProduct(product);
  if (button.dataset.action === "permanent") permanentDeleteProduct(product);
});

// Hapus (soft delete): konfirmasi -> DELETE /api/products/:id
async function softDeleteProduct(product) {
  if (!window.confirm(`Hapus produk "${product.name}"? Produk akan dipindahkan ke Sampah dan dapat dipulihkan dalam 30 hari.`)) return;
  try {
    if (!usingFallback) await request(`${API_BASE}/api/products/${encodeURIComponent(product.id)}`, {method:"DELETE"});
    else { product.deletedAt = new Date().toISOString(); }
    if (usingFallback) render();
    else await loadProducts();
    toast("Produk dipindahkan ke Sampah.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) window.location.replace("../login/login.html");
    else toast(error.message || "Produk gagal dihapus.");
  }
}
// Pulihkan dari Sampah: konfirmasi -> PATCH /api/products/:id/restore
async function restoreProduct(product) {
  if (!window.confirm(`Pulihkan produk "${product.name}"?`)) return;
  try {
    if (!usingFallback) await request(`${API_BASE}/api/products/${encodeURIComponent(product.id)}/restore`, {method:"PATCH"});
    else { product.deletedAt = null; }
    if (usingFallback) render();
    else await loadProducts();
    toast("Produk berhasil dipulihkan.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) window.location.replace("../login/login.html");
    else toast(error.message || "Produk gagal dipulihkan.");
  }
}
// Hapus permanen: konfirmasi -> DELETE /api/products/:id/permanent
async function permanentDeleteProduct(product) {
  if (!window.confirm(`Hapus produk "${product.name}" secara PERMANEN? Tindakan ini tidak dapat dibatalkan dan file foto akan ikut terhapus.`)) return;
  try {
    if (!usingFallback) await request(`${API_BASE}/api/products/${encodeURIComponent(product.id)}/permanent`, {method:"DELETE"});
    products = products.filter(p => String(p.id) !== String(product.id));
    if (usingFallback) render();
    else await loadProducts();
    toast("Produk dihapus permanen.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) window.location.replace("../login/login.html");
    else toast(error.message || "Produk gagal dihapus permanen.");
  }
}
function openDialog(product) {
  form.reset(); form.elements.id.value = product?.id || "";
  clearFormError();
  document.querySelector("#dialogTitle").textContent = product ? "Ubah Produk" : "Tambah Produk Baru";
  const preview = document.querySelector("#photoPreview");
  preview.innerHTML = "";
  preview.classList.remove("has-image");
  if (product) {
    for (const key of ["name","sku","category","price","unit","stockQty","wholesalePrice","wholesaleMin","description"]) {
      form.elements[key].value = product[key] ?? "";
    }
    form.elements.image.value = product.image || "";
    form.elements.featured.checked = Boolean(product.featured);
    form.elements.published.checked = Boolean(product.published);
    if (product.image) {
      preview.innerHTML = `<img src="${escapeHtml(product.image)}" alt="Preview">`;
      preview.classList.add("has-image");
    }
  }
  dialog.showModal();
}
document.querySelector("#addProduct").addEventListener("click", () => openDialog());
document.querySelector("#closeDialog").addEventListener("click", () => dialog.close());
document.querySelector("#cancelDialog").addEventListener("click", () => dialog.close());

// === Upload foto produk dari file picker ===
const photoFileInput = document.querySelector("#photoFileInput");
if (photoFileInput) {
  photoFileInput.addEventListener("change", async () => {
    const file = photoFileInput.files[0];
    if (!file) return;

    // Validasi ukuran (maks 5 MB) & format (JPG/PNG/WEBP).
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    const allowedExt = /\.(jpe?g|png|webp)$/i;
    if (file.size > 5 * 1024 * 1024 || !allowedTypes.includes(file.type) || !allowedExt.test(file.name)) {
      showFormError(PHOTO_ERROR_MESSAGE);
      toast(PHOTO_ERROR_MESSAGE);
      photoFileInput.value = "";
      return;
    }
    clearFormError();

    // Preview lokal
    const preview = document.querySelector("#photoPreview");
    const reader = new FileReader();
    reader.onload = (event) => {
      preview.innerHTML = `<img src="${event.target.result}" alt="Preview">`;
      preview.classList.add("has-image");
    };
    reader.readAsDataURL(file);

    // Upload ke server jika API aktif
    if (API_ENABLED) {
      try {
        const formData = new FormData();
        formData.append("photo", file);
        const response = await fetch(`${API_BASE}/api/admin/upload`, {
          method: "POST",
          credentials: "include",
          body: formData
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          throw new Error(payload.message || payload.error || "Upload gagal");
        }
        const result = await response.json();
        form.elements.image.value = result.data.path;
        clearFormError();
        toast("Foto berhasil diunggah.");
      } catch (error) {
        // Tampilkan pesan spesifik dari server di modal + notifikasi; modal tetap terbuka.
        showFormError(error.message);
        toast(error.message);
        form.elements.image.value = "";
      }
    } else {
      // Mode offline / fallback: pakai Data URL saja
      form.elements.image.value = URL.createObjectURL(file);
    }
  });
}

form.addEventListener("submit", async event => {
  event.preventDefault(); clearFormError(); const data = new FormData(form); const id = data.get("id");
  const product = {
    name:data.get("name").trim(),
    sku:data.get("sku").trim(),
    category:data.get("category").trim(),
    description:data.get("description").trim(),
    price:Number(data.get("price")),
    stockQty:Number(data.get("stockQty")),
    image:form.elements.image.value.trim(),
    unit:data.get("unit").trim(),
    wholesalePrice:data.get("wholesalePrice") ? Number(data.get("wholesalePrice")) : null,
    wholesaleMin:data.get("wholesaleMin") ? Number(data.get("wholesaleMin")) : null,
    featured:data.has("featured"),
    published:data.has("published")
  };
  // Validasi maksimal 4 produk unggulan.
  if (product.featured) {
    const editing = id ? products.find(p => String(p.id) === String(id)) : null;
    if (!canMarkFeatured(editing)) {
      showFormError(FEATURED_LIMIT_MESSAGE);
      toast(FEATURED_LIMIT_MESSAGE);
      return;
    }
  }
  try {
    if (!usingFallback) {
      const result = id ? await api(`/${encodeURIComponent(id)}`, {method:"PUT",body:JSON.stringify(product)}) : await api("", {method:"POST",body:JSON.stringify(product)});
      const saved = result?.data || result;
      if (id) products = products.map(p => String(p.id) === id ? {...p,...saved} : p); else products.unshift(saved);
    } else if (id) products = products.map(p => String(p.id) === id ? {...p,...product} : p);
    else products.unshift({...product,id:`local-${Date.now()}`});
    clearFormError();
    dialog.close();
    if (API_ENABLED) await loadProducts();
    else render();
    toast("Produk berhasil disimpan.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) { window.location.replace("../login/login.html"); return; }
    // Baca pesan error spesifik dari respons JSON backend (`message`/`error`).
    const message = error.message || "Produk gagal disimpan. Periksa data yang dimasukkan.";
    // Tampilkan di dalam modal + area notifikasi; modal TIDAK ditutup agar admin bisa memperbaiki.
    showFormError(message);
    toast(message);
  }
});
document.querySelectorAll(".filter-tab").forEach(button => button.addEventListener("click", () => {
  document.querySelector(".filter-tab.selected")?.classList.remove("selected");
  button.classList.add("selected");
  currentFilter = button.dataset.filter;
  currentPage = 1;
  if (API_ENABLED) loadProducts();
  else render();
}));
let searchTimeout;
for (const id of ["globalSearch","tableSearch"]) document.querySelector(`#${id}`).addEventListener("input", () => {
  currentPage = 1;
  if (API_ENABLED) {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(loadProducts, 250);
  } else render();
});
const sidebar = document.querySelector("#sidebar"), scrim = document.querySelector("#scrim"), menuButton = document.querySelector("#menuButton");
function toggleMenu(open) { sidebar.classList.toggle("open",open); scrim.classList.toggle("show",open); menuButton.setAttribute("aria-expanded",String(open)); }
menuButton.addEventListener("click", () => toggleMenu(!sidebar.classList.contains("open"))); scrim.addEventListener("click", () => toggleMenu(false));
async function loadProducts() {
  if (!API_ENABLED) { render(); return; }
  try {
    const query = `${document.querySelector("#globalSearch").value} ${document.querySelector("#tableSearch").value}`.trim();
    const params = new URLSearchParams({page:String(currentPage),status:currentFilter,search:query});
    const payload = await api(`?${params}`);
    products = Array.isArray(payload) ? payload : (payload.data || payload.items || []);
    totalPages = Number(payload.pages) || 1;
    serverSummary = payload.summary || null;
    usingFallback = false;
    loadError = false;
    render();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      window.location.replace("../login/login.html");
      return;
    }
    products = [];
    usingFallback = false;
    loadError = true;
    render();
    toast("Data produk gagal dimuat dari API.");
    return;
  }
}

function renderPagination() {
  const pagination = document.querySelector(".pagination");
  if (usingFallback) return;
  const maxVisible = 5;
  const first = Math.max(1, Math.min(currentPage - 2, totalPages - maxVisible + 1));
  const last = Math.min(totalPages, first + maxVisible - 1);
  const buttons = [`<button type="button" data-page="${Math.max(1, currentPage - 1)}"${currentPage === 1 ? " disabled" : ""}>Sebelumnya</button>`];
  for (let page = first; page <= last; page++) {
    buttons.push(`<button type="button" data-page="${page}" class="${page === currentPage ? "current" : ""}"${page === currentPage ? ' aria-current="page"' : ""}>${page}</button>`);
  }
  buttons.push(`<button type="button" data-page="${Math.min(totalPages, currentPage + 1)}"${currentPage >= totalPages ? " disabled" : ""}>Selanjutnya</button>`);
  pagination.innerHTML = buttons.join("");
}

document.querySelector(".pagination").addEventListener("click", event => {
  const button = event.target.closest("button[data-page]");
  if (!button || button.disabled) return;
  currentPage = Number(button.dataset.page);
  loadProducts();
});

document.querySelectorAll("[data-logout]").forEach(link => link.addEventListener("click", async event => {
  if (!API_ENABLED) return;
  event.preventDefault();
  try {
    await fetch(`${API_BASE}/api/admin/logout`, {method:"POST", credentials:"same-origin"});
  } finally {
    window.location.assign("../login/login.html");
  }
}));

async function loadAdminProfile() {
  if (!API_ENABLED) return;
  try {
    const response = await fetch(`${API_BASE}/api/admin/me`, {credentials:"same-origin"});
    if (!response.ok) throw Object.assign(new Error("Sesi admin tidak lagi aktif."), {status: response.status});
    const payload = await response.json();
    const name = payload.user?.name || payload.user?.username || "Admin";
    document.querySelector(".staff span b").textContent = name;
    document.querySelector(".top-actions .user span b").textContent = name;
    const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    document.querySelector(".avatar-staff").textContent = initials;
    document.querySelector(".top-actions .user .avatar").textContent = initials;
  } catch (error) {
    if (error.status === 401 || error.status === 403) window.location.replace("../login/login.html");
    else toast("Profil admin tidak dapat dimuat.");
  }
}

// Badge jumlah pesanan pending pada menu "Konfirmasi Pesanan".
async function loadPendingOrderBadge() {
  const badge = document.querySelector("#pendingOrderBadge");
  if (!badge || !API_ENABLED) return;
  try {
    const response = await fetch(`${API_BASE}/api/orders?status=pending`, {credentials:"include"});
    if (!response.ok) return;
    const payload = await response.json();
    const total = Number(payload.total ?? (Array.isArray(payload.data) ? payload.data.length : 0)) || 0;
    badge.textContent = String(total);
    badge.hidden = total === 0;
  } catch { /* badge bersifat opsional */ }
}

loadAdminProfile();
loadPendingOrderBadge();
loadProducts();
