/*
 * Manajemen Produk Unggulan:
 * - Sumber data: GET /api/products + GET /api/settings (selalu sinkron saat tab dibuka)
 * - Kuota: PUT /api/admin/settings { featured_slots }
 * - Urutan: PUT /api/admin/featured-order
 * - Pasang/lepas: PATCH /api/admin/products/:id { featured }
 */
const API_BASE = window.CIPTA_API_BASE || "";
const API_ENABLED = window.CIPTA_API_ENABLED ?? (window.location.protocol !== "file:" || Boolean(API_BASE));
const SETTINGS_ENDPOINT = `${API_BASE}/api/admin/settings`;
const PUBLIC_SETTINGS_ENDPOINT = `${API_BASE}/api/settings`;
const PUBLIC_PRODUCTS_ENDPOINT = `${API_BASE}/api/products`;
const FEATURED_ORDER_ENDPOINT = `${API_BASE}/api/admin/featured-order`;
const PRODUCTS_ENDPOINT = `${API_BASE}/api/admin/products`;
const ORDERS_ENDPOINT = `${API_BASE}/api/orders`;

let allProducts = [];
let slotProducts = [];   // panjang = featuredSlots; null untuk slot kosong
let featuredSlots = 4;

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    credentials: "include",
    ...options,
    headers: {"Content-Type": "application/json", ...(options.headers || {})}
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const message = payload.message || payload.error || `API ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

function redirectIfUnauthorized(error) {
  if (error?.status === 401 || error?.status === 403) {
    window.location.replace("../login/login.html");
    return true;
  }
  return false;
}

function toast(message) {
  const node = document.querySelector("#toast");
  if (!node) return;
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("show"), 2600);
}

function featuredTotal() {
  return allProducts.filter(product => product.featured).length;
}

function orderedFeatured() {
  return allProducts
    .filter(product => product.featured)
    .sort((a, b) => {
      const aOrder = a.featuredOrder ?? a.featured_order ?? 999;
      const bOrder = b.featuredOrder ?? b.featured_order ?? 999;
      return Number(aOrder) - Number(bOrder) || String(a.id).localeCompare(String(b.id));
    });
}

async function loadFeaturedPage() {
  try {
    const [productsPayload, settings] = await Promise.all([
      request(`${PUBLIC_PRODUCTS_ENDPOINT}?limit=500`),
      request(PUBLIC_SETTINGS_ENDPOINT)
    ]);
    allProducts = Array.isArray(productsPayload) ? productsPayload : (productsPayload.data || []);
    const slots = Number(settings.featured_slots);
    if ([4, 8, 12].includes(slots)) featuredSlots = slots;
    const ordered = orderedFeatured();
    slotProducts = Array.from({length: featuredSlots}, (_, index) => ordered[index] || null);
    const select = document.querySelector("#featuredSlots");
    if (select) select.value = String(featuredSlots);
    renderSlots();
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Produk unggulan gagal dimuat.");
  }
}

function slotHtml(index, product) {
  const row = Math.floor(index / 4) + 1;
  const column = (index % 4) + 1;
  if (!product) {
    return `<div class="featured-slot is-empty">
      <span class="slot-empty-label">Baris ${row} • Kolom ${column} — Kosong</span>
    </div>`;
  }
  const name = escapeHtml(product.name || "-");
  const searchName = escapeHtml(String(product.name || "").toLocaleLowerCase("id"));
  const thumb = product.image
    ? `<img src="${escapeHtml(product.image)}" alt="" loading="lazy">`
    : `<span class="slot-thumb-placeholder" aria-hidden="true">▧</span>`;
  return `<article class="featured-slot" data-name="${searchName}">
    <span class="slot-number">#${index + 1} • Baris ${row} Kolom ${column}</span>
    <span class="slot-thumb">${thumb}</span>
    <span class="slot-copy"><b>${name}</b><small>${escapeHtml(product.sku || "")} • ${escapeHtml(product.unit || "pcs")}</small></span>
    <span class="slot-actions">
      <button type="button" data-slot-action="up" data-index="${index}" title="Geser Naik" aria-label="Geser ${name} naik" ${index === 0 ? "disabled" : ""}>↑</button>
      <button type="button" data-slot-action="down" data-index="${index}" title="Geser Turun" aria-label="Geser ${name} turun" ${index >= slotProducts.length - 1 ? "disabled" : ""}>↓</button>
      <button type="button" class="danger" data-slot-action="remove" data-index="${index}" title="Lepas status unggulan" aria-label="Lepas ${name} dari produk unggulan">Lepas</button>
    </span>
  </article>`;
}

function renderSlots() {
  const container = document.querySelector("#featuredSlotList");
  const count = document.querySelector("#featuredCount");
  if (count) count.textContent = `${featuredTotal()} produk unggulan`;
  if (!container) return;
  const rowCount = Math.max(1, Math.ceil(featuredSlots / 4));
  const groups = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const start = rowIndex * 4;
    const end = Math.min(start + 4, featuredSlots);
    const slots = [];
    for (let index = start; index < end; index += 1) {
      slots.push(slotHtml(index, slotProducts[index]));
    }
    groups.push(`<section class="featured-row-group">
      <h3>BARIS ${rowIndex + 1}: Kolom 1–4</h3>
      <div class="featured-row-slots">${slots.join("")}</div>
    </section>`);
  }
  container.innerHTML = groups.join("");
  filterSlots(document.querySelector("#globalSearch")?.value || "");
}

function filterSlots(rawQuery) {
  const query = String(rawQuery || "").trim().toLocaleLowerCase("id");
  document.querySelectorAll("#featuredSlotList .featured-slot:not(.is-empty)").forEach(slot => {
    const match = !query || String(slot.dataset.name || "").includes(query);
    slot.classList.toggle("is-match", Boolean(query) && match);
    slot.classList.toggle("is-dimmed", Boolean(query) && !match);
  });
}

function moveSlot(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= slotProducts.length) return;
  [slotProducts[index], slotProducts[target]] = [slotProducts[target], slotProducts[index]];
  renderSlots();
}

async function removeFeatured(index) {
  const product = slotProducts[index];
  if (!product) return;
  if (!window.confirm(`Lepas status unggulan dari "${product.name}"?`)) return;
  try {
    await request(`${PRODUCTS_ENDPOINT}/${encodeURIComponent(product.id)}`, {
      method: "PATCH",
      body: JSON.stringify({featured: false})
    });
    product.featured = false;
    slotProducts[index] = null;
    renderSlots();
    toast(`${product.name} dilepas dari produk unggulan.`);
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Status unggulan gagal dilepas.");
  }
}

async function saveFeaturedSlots(event) {
  event.preventDefault();
  const select = document.querySelector("#featuredSlots");
  const value = Number(select?.value);
  if (![4, 8, 12].includes(value)) {
    toast("Jumlah produk unggulan harus 4, 8, atau 12.");
    return;
  }
  if (value < featuredTotal()) {
    toast(`Masih ada ${featuredTotal()} produk unggulan. Lepas beberapa sebelum menurunkan kuota.`);
    return;
  }
  const button = event.currentTarget.querySelector("button[type=submit]");
  if (button) button.disabled = true;
  try {
    const payload = await request(SETTINGS_ENDPOINT, {
      method: "PUT",
      body: JSON.stringify({featured_slots: value})
    });
    featuredSlots = Number(payload.featured_slots) || value;
    const occupied = slotProducts.filter(Boolean);
    slotProducts = Array.from({length: featuredSlots}, (_, index) => occupied[index] || null);
    if (select) select.value = String(featuredSlots);
    renderSlots();
    toast("Kuota produk unggulan berhasil disimpan.");
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Kuota gagal disimpan.");
  } finally {
    if (button) button.disabled = false;
  }
}

async function saveFeaturedOrder() {
  const button = document.querySelector("#saveFeaturedOrder");
  if (button) button.disabled = true;
  try {
    const order = slotProducts.filter(Boolean).map(product => String(product.id));
    await request(FEATURED_ORDER_ENDPOINT, {
      method: "PUT",
      body: JSON.stringify({order})
    });
    toast("Urutan produk unggulan berhasil disimpan.");
    await loadFeaturedPage();
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Urutan gagal disimpan.");
  } finally {
    if (button) button.disabled = false;
  }
}

function handleSlotClick(event) {
  const button = event.target.closest("[data-slot-action]");
  if (!button) return;
  const index = Number(button.dataset.index);
  if (button.dataset.slotAction === "up") moveSlot(index, -1);
  if (button.dataset.slotAction === "down") moveSlot(index, 1);
  if (button.dataset.slotAction === "remove") removeFeatured(index);
}

// === Badge & profil admin ===
async function loadPendingOrderBadge() {
  const badge = document.querySelector("#pendingOrderBadge");
  if (!badge) return;
  try {
    const payload = await request(`${ORDERS_ENDPOINT}?status=pending`);
    const total = Number(payload.total ?? (Array.isArray(payload.data) ? payload.data.length : 0)) || 0;
    badge.textContent = String(total);
    badge.hidden = total === 0;
  } catch { /* badge opsional */ }
}

async function loadAdminProfile() {
  if (!API_ENABLED) return;
  try {
    const response = await fetch(`${API_BASE}/api/admin/me`, {credentials: "include"});
    if (!response.ok) throw Object.assign(new Error("Sesi admin tidak lagi aktif."), {status: response.status});
    const payload = await response.json();
    const name = payload.user?.name || payload.user?.username || "Admin";
    document.querySelector(".staff span b").textContent = name;
    document.querySelector(".top-actions .user span b").textContent = name;
    const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    document.querySelector(".avatar-staff").textContent = initials;
    document.querySelector(".top-actions .user .avatar").textContent = initials;
  } catch (error) {
    if (redirectIfUnauthorized(error)) return;
    toast("Profil admin tidak dapat dimuat.");
  }
}

// === Event binding ===
document.querySelector("#featuredSlotsForm")?.addEventListener("submit", saveFeaturedSlots);
document.querySelector("#saveFeaturedOrder")?.addEventListener("click", saveFeaturedOrder);
document.querySelector("#reloadFeatured")?.addEventListener("click", loadFeaturedPage);
document.querySelector("#featuredSlotList")?.addEventListener("click", handleSlotClick);
document.querySelector("#globalSearch")?.addEventListener("input", event => filterSlots(event.target.value));
// Klik menu yang sudah aktif -> muat ulang data tab tanpa reload halaman.
document.querySelector('.side-nav a.active[href="produk-unggulan.html"]')?.addEventListener("click", event => {
  event.preventDefault();
  loadFeaturedPage();
});

const sidebar = document.querySelector("#sidebar");
const scrim = document.querySelector("#scrim");
const menuButton = document.querySelector("#menuButton");
function toggleMenu(open) {
  sidebar.classList.toggle("open", open);
  scrim.classList.toggle("show", open);
  menuButton.setAttribute("aria-expanded", String(open));
}
menuButton.addEventListener("click", () => toggleMenu(!sidebar.classList.contains("open")));
scrim.addEventListener("click", () => toggleMenu(false));

document.querySelectorAll("[data-logout]").forEach(link => link.addEventListener("click", async event => {
  if (!API_ENABLED) return;
  event.preventDefault();
  try {
    await fetch(`${API_BASE}/api/admin/logout`, {method: "POST", credentials: "include"});
  } finally {
    window.location.assign("../login/login.html");
  }
}));

loadAdminProfile();
loadPendingOrderBadge();
loadFeaturedPage();
