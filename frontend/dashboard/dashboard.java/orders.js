/*
 * Konfirmasi Pesanan (admin dashboard).
 *
 * Alur:
 * - GET    /api/orders                  -> daftar pesanan + item (butuh sesi admin)
 * - POST   /api/orders                  -> catat pesanan manual WA (status pending)
 * - POST   /api/orders/:id/confirm      -> ganti item final, potong stok, completed
 * - PATCH  /api/orders/:id/cancel       -> batalkan tanpa mengubah stok
 * - GET    /api/products?search=...     -> live search produk aktif untuk modal
 *
 * Stok hanya berubah melalui endpoint confirm di backend. Halaman ini tidak
 * pernah mengurangi stok di sisi klien.
 */
const API_BASE = window.CIPTA_API_BASE || "";
const API_ENABLED = window.CIPTA_API_ENABLED ?? (window.location.protocol !== "file:" || Boolean(API_BASE));
const ORDERS_ENDPOINT = `${API_BASE}/api/orders`;
const PRODUCTS_ENDPOINT = `${API_BASE}/api/products`;

const STATUS_META = {
  pending: {label: "Menunggu Konfirmasi", className: "pending"},
  completed: {label: "Selesai Dikonfirmasi", className: "completed"},
  cancelled: {label: "Dibatalkan", className: "cancelled"}
};
// Ambang prioritas: <= 30 menit ditandai "Segera Konfirmasi".
const URGENT_RESERVATION_MS = 30 * 60 * 1000;

let orders = [];
let activeStatus = "all";
let loadError = false;
let productCache = new Map();
let editingOrder = null;
let productSearchData = new Map();
let productSearchTimer = null;

const orderRows = document.querySelector("#orderRows");
const emptyState = document.querySelector("#emptyState");
const resultSummary = document.querySelector("#resultSummary");
const globalSearch = document.querySelector("#globalSearch");
const orderSearch = document.querySelector("#orderSearch");
const orderDialog = document.querySelector("#orderDialog");
const orderForm = document.querySelector("#orderForm");
const orderFormError = document.querySelector("#orderFormError");
const orderItemRows = document.querySelector("#orderItemRows");
const orderItemsEmpty = document.querySelector("#orderItemsEmpty");
const orderItemCount = document.querySelector("#orderItemCount");
const orderTotal = document.querySelector("#orderTotal");
const orderCustomerInputs = document.querySelector("#orderCustomerInputs");
const orderCustomerSummary = document.querySelector("#orderCustomerSummary");
const orderCustomerName = document.querySelector("#orderCustomerName");
const orderCustomerPhone = document.querySelector("#orderCustomerPhone");
const orderNotes = document.querySelector("#orderNotes");
const orderProductSearchSection = document.querySelector("#orderProductSearchSection");
const productSearchInput = document.querySelector("#productSearchInput");
const productSearchResults = document.querySelector("#productSearchResults");
const confirmOrderButton = document.querySelector("#confirmOrderButton");
const cancelOrderButton = document.querySelector("#cancelOrderButton");
const money = new Intl.NumberFormat("id-ID");

function formatRupiah(amount) {
  return "Rp " + money.format(Number(amount) || 0);
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {dateStyle: "medium", timeStyle: "short"}).format(date);
}

function statusMeta(status) {
  return STATUS_META[status] || {label: status || "-", className: ""};
}

function confirmButtonLabel(order) {
  if (!order?.id) return "Simpan & Konfirmasi Pesanan";
  return order.status === "cancelled" ? "Konfirmasi Ulang (Langsung Selesai)" : "Setujui & Konfirmasi";
}

// === Hitung mundur reservasi (satu interval global) ===
function pad2(value) {
  return String(value).padStart(2, "0");
}

function countdownText(remainingMs) {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(hours)}j ${pad2(minutes)}m ${pad2(seconds)}d`;
}

function updateCountdownElement(element) {
  if (!element) return;
  const expiresMs = Date.parse(element.dataset.expiresAt || "");
  if (!Number.isFinite(expiresMs)) {
    element.textContent = "-";
    element.classList.remove("is-safe", "is-urgent", "is-expired");
    return;
  }
  const remaining = expiresMs - Date.now();
  const expired = remaining <= 0;
  const urgent = !expired && remaining <= URGENT_RESERVATION_MS;
  element.classList.toggle("is-expired", expired);
  element.classList.toggle("is-urgent", urgent);
  element.classList.toggle("is-safe", !expired && !urgent);
  element.textContent = expired
    ? "Kedaluwarsa - Stok Dilepas"
    : `Sisa: ${countdownText(remaining)}${urgent ? " • Segera Konfirmasi" : ""}`;
}

function updateCountdowns() {
  document.querySelectorAll("[data-expires-at]").forEach(element => updateCountdownElement(element));
}

// Satu timer untuk seluruh halaman; tidak memanggil API ulang.
window.setInterval(updateCountdowns, 1000);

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
    error.payload = payload;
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

// === Daftar pesanan ===
function filteredOrders() {
  const query = `${globalSearch?.value || ""} ${orderSearch?.value || ""}`.trim().toLocaleLowerCase("id");
  return orders.filter(order => {
    const matchStatus = activeStatus === "all" || order.status === activeStatus;
    const searchable = `${order.order_code || ""} ${order.customer_name || ""} ${order.customer_phone || ""}`.toLocaleLowerCase("id");
    return matchStatus && (!query || searchable.includes(query));
  });
}

function orderCounts() {
  const counts = {pending: 0, completed: 0, cancelled: 0};
  for (const order of orders) {
    if (counts[order.status] != null) counts[order.status] += 1;
  }
  return counts;
}

function updateCounts() {
  const counts = orderCounts();
  const set = (selector, value) => {
    const node = document.querySelector(selector);
    if (node) node.textContent = String(value);
  };
  set("#pendingCount", counts.pending);
  set("#completedCount", counts.completed);
  set("#cancelledCount", counts.cancelled);
  set("#allOrderCount", `(${orders.length})`);
  set("#pendingTabCount", `(${counts.pending})`);
  set("#completedTabCount", `(${counts.completed})`);
  set("#cancelledTabCount", `(${counts.cancelled})`);
  const badge = document.querySelector("#pendingOrderBadge");
  if (badge) {
    badge.textContent = String(counts.pending);
    badge.hidden = counts.pending === 0;
  }
}

function reservationCell(order) {
  if (order.status !== "pending") return `<span class="order-time-muted">-</span>`;
  if (!order.expires_at) return `<span class="order-time-muted">-</span>`;
  return `<span class="order-time-badge" data-expires-at="${escapeHtml(order.expires_at)}">-</span>
    <span class="order-expiry-date">Batas: ${formatDate(order.expires_at)}</span>`;
}

function renderOrders() {
  const list = filteredOrders();
  orderRows.innerHTML = list.map(order => {
    const meta = statusMeta(order.status);
    const itemSummary = (order.items || []).map(item => `${item.product_name} (${item.qty})`).join(", ") || "-";
    // Satu tombol saja: keputusan final dilakukan di dalam modal detail.
    const action = order.status === "pending"
      ? `<button class="confirm" data-action="open" data-id="${escapeHtml(order.id)}">Konfirmasi</button>`
      : order.status === "cancelled"
        ? `<button class="confirm" data-action="open" data-id="${escapeHtml(order.id)}">Proses Ulang</button>`
        : `<button data-action="view" data-id="${escapeHtml(order.id)}">Lihat Detail</button>`;
    return `<tr>
      <td><b class="order-code">${escapeHtml(order.order_code || "-")}</b><span class="order-id-small">${escapeHtml(String(order.id || "").slice(0, 8))}</span></td>
      <td><b class="order-customer">${escapeHtml(order.customer_name || "-")}</b><span class="order-phone">${escapeHtml(order.customer_phone || "-")}</span></td>
      <td><span class="order-date">${formatDate(order.created_at)}</span></td>
      <td>${reservationCell(order)}</td>
      <td><span class="order-items-preview" title="${escapeHtml(itemSummary)}">${escapeHtml(itemSummary)}</span></td>
      <td><span class="order-total">${formatRupiah(order.total_amount)}</span></td>
      <td><span class="status-pill ${meta.className}">${meta.label}</span></td>
      <td><div class="row-actions">${action}</div></td>
    </tr>`;
  }).join("");
  emptyState.hidden = list.length > 0;
  emptyState.textContent = loadError
    ? "Data pesanan gagal dimuat. Periksa koneksi API dan coba lagi."
    : "Pesanan tidak ditemukan.";
  resultSummary.textContent = loadError
    ? "Gagal memuat data pesanan dari server"
    : `Menampilkan ${list.length} dari ${orders.length} pesanan`;
  updateCounts();
  updateCountdowns();
}

async function loadOrders() {
  if (!API_ENABLED) {
    orders = [];
    loadError = true;
    renderOrders();
    return;
  }
  try {
    const payload = await request(ORDERS_ENDPOINT);
    orders = Array.isArray(payload) ? payload : (payload.data || []);
    loadError = false;
  } catch (error) {
    if (redirectIfUnauthorized(error)) return;
    orders = [];
    loadError = true;
    toast(error.message || "Data pesanan gagal dimuat.");
  }
  renderOrders();
}

async function loadProductCache() {
  if (!API_ENABLED) return;
  try {
    const payload = await request(`${PRODUCTS_ENDPOINT}?limit=500`);
    const list = Array.isArray(payload) ? payload : (payload.data || []);
    productCache = new Map(list.map(product => [String(product.id), product]));
  } catch { /* stok produk akan tampil "-" bila cache gagal dimuat */ }
}

// === Modal proses / edit pesanan ===
function enrichItem(item) {
  const product = productCache.get(String(item.product_id));
  return {
    product_id: String(item.product_id),
    product_name: item.product_name || product?.name || "-",
    qty: Math.max(1, Number(item.qty) || 1),
    price: Number(item.price) || 0,
    basePrice: product ? Number(product.price) : null,
    wholesalePrice: product?.wholesalePrice == null ? null : Number(product.wholesalePrice),
    wholesaleMin: product?.wholesaleMin == null ? null : Number(product.wholesaleMin),
    stockQty: product && Number.isFinite(Number(product.stockQty)) ? Number(product.stockQty) : null,
    unit: product?.unit || ""
  };
}

function recalcItemPrice(item) {
  if (item.basePrice == null) return;
  item.price = item.wholesalePrice != null && item.wholesaleMin != null && item.qty >= item.wholesaleMin
    ? Number(item.wholesalePrice)
    : Number(item.basePrice);
}

async function openOrderDialog(order = null) {
  // Pastikan stok & harga grosir terbaru tersedia sebelum modal diisi.
  if (!productCache.size) await loadProductCache();
  editingOrder = order
    ? {...order, items: (order.items || []).map(enrichItem)}
    : {
        id: null, order_code: null, customer_name: "", customer_phone: "", notes: "",
        status: "pending", total_amount: 0, created_at: null, confirmed_at: null, items: []
      };
  orderForm.reset();
  clearOrderError();
  productSearchInput.value = "";
  hideProductSearch();
  renderOrderDialog();
  orderDialog.showModal();
}

function renderReservationStatus() {
  const node = document.querySelector("#orderReservationStatus");
  if (!node) return;
  if (!editingOrder || !editingOrder.id) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }
  if (editingOrder.status === "pending") {
    node.hidden = false;
    if (!editingOrder.expires_at) {
      node.innerHTML = `<span class="order-time-muted">Batas waktu reservasi tidak tersedia.</span>`;
      return;
    }
    const duration = editingOrder.reservation_hours ? ` • reservasi ${editingOrder.reservation_hours} jam` : "";
    node.innerHTML = `<span class="order-time-badge" data-expires-at="${escapeHtml(editingOrder.expires_at)}">-</span>
      <small class="order-expiry-date">Batas: ${formatDate(editingOrder.expires_at)}${duration}</small>`;
    updateCountdowns();
    return;
  }
  node.hidden = false;
  const meta = statusMeta(editingOrder.status);
  node.innerHTML = `<span class="status-pill ${meta.className}">${meta.label}</span>`;
}

function renderOrderDialog() {
  if (!editingOrder) return;
  const isNew = !editingOrder.id;
  const isPending = editingOrder.status === "pending";
  const isCancelled = editingOrder.status === "cancelled";
  const isCompleted = editingOrder.status === "completed";
  const canEditItems = isPending || isCancelled;

  document.querySelector("#orderDialogTitle").textContent = isNew
    ? "Catat Pesanan Manual WA"
    : `${isPending ? "Proses" : isCancelled ? "Konfirmasi Ulang" : "Detail"} Pesanan ${editingOrder.order_code || ""}`;
  document.querySelector("#orderDialogSubtitle").textContent = isPending
    ? "Edit qty, hapus item yang batal, atau tambahkan produk lain sebelum deal final."
    : isCancelled
      ? "Pesanan dibatalkan/kedaluwarsa. Sesuaikan item lalu konfirmasi ulang."
      : "Detail pesanan final. Tidak ada perubahan yang dapat dilakukan.";

  orderCustomerInputs.hidden = !isNew;
  orderCustomerSummary.hidden = isNew;
  if (isNew) {
    orderCustomerName.value = editingOrder.customer_name || "";
    orderCustomerPhone.value = editingOrder.customer_phone || "";
    orderNotes.value = editingOrder.notes || "";
  } else {
    document.querySelector("#orderCustomerNameText").textContent = editingOrder.customer_name || "-";
    document.querySelector("#orderCustomerPhoneText").textContent = editingOrder.customer_phone || "-";
    document.querySelector("#orderNotesText").textContent = editingOrder.notes || "-";
  }

  const cancelledNote = document.querySelector("#orderCancelledNote");
  if (cancelledNote) {
    cancelledNote.hidden = !isCancelled;
    cancelledNote.innerHTML = isCancelled
      ? "<b>Pesanan ini sebelumnya dibatalkan / kedaluwarsa.</b> Periksa kembali item dan qty sebelum konfirmasi ulang; stok akan dipotong saat konfirmasi."
      : "";
  }

  orderProductSearchSection.hidden = !canEditItems;
  confirmOrderButton.hidden = !canEditItems;
  cancelOrderButton.hidden = isNew || !(isPending || isCompleted);
  cancelOrderButton.textContent = isCompleted ? "Batalkan & Kembalikan Stok" : "Batalkan Pesanan";
  confirmOrderButton.textContent = confirmButtonLabel(editingOrder);
  renderReservationStatus();
  renderOrderItems();
}

function renderOrderItems() {
  if (!editingOrder) return;
  const canEdit = editingOrder.status === "pending" || editingOrder.status === "cancelled";
  orderItemRows.innerHTML = editingOrder.items.map((item, index) => {
    const subtotal = item.price * item.qty;
    return `<tr data-index="${index}">
      <td><b class="order-item-name">${escapeHtml(item.product_name)}</b><small class="order-item-unit">${escapeHtml(item.unit || "")}</small></td>
      <td data-price-index>${formatRupiah(item.price)}</td>
      <td>${canEdit
        ? `<input class="order-item-qty" type="number" min="1" max="100000" step="1" value="${item.qty}" data-qty-index="${index}" aria-label="Qty ${escapeHtml(item.product_name)}">`
        : item.qty}</td>
      <td data-subtotal-index>${formatRupiah(subtotal)}</td>
      <td data-stock-index>${stockCellHtml(item)}</td>
      <td>${canEdit ? `<button type="button" class="remove-item" data-remove-index="${index}" aria-label="Hapus ${escapeHtml(item.product_name)}">×</button>` : ""}</td>
    </tr>`;
  }).join("");
  orderItemsEmpty.hidden = editingOrder.items.length > 0;
  orderItemCount.textContent = `${editingOrder.items.length} item`;
  updateOrderTotal();
}

function stockCellHtml(item) {
  const stock = item.stockQty;
  const overStock = stock != null && item.qty > stock;
  const label = stock == null ? "-" : `${stock} tersisa`;
  return `<span class="order-item-stock${overStock ? " low" : ""}">${label}${overStock ? " • melebihi stok" : ""}</span>`;
}

function updateOrderTotal() {
  if (!editingOrder) return;
  const total = editingOrder.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  orderTotal.textContent = formatRupiah(total);
}

function showOrderError(message) {
  orderFormError.textContent = message || "";
  orderFormError.hidden = !message;
}

function clearOrderError() {
  showOrderError("");
}

// === Live search produk ===
function hideProductSearch() {
  productSearchResults.hidden = true;
  productSearchResults.innerHTML = "";
  productSearchInput.setAttribute("aria-expanded", "false");
}

async function searchProducts(term) {
  productSearchResults.hidden = false;
  productSearchInput.setAttribute("aria-expanded", "true");
  productSearchResults.innerHTML = `<p class="product-search-status">Mencari produk...</p>`;
  try {
    // GET /api/products hanya mengembalikan produk aktif:
    // published = 1, archived = 0, deleted_at IS NULL.
    const payload = await request(`${PRODUCTS_ENDPOINT}?search=${encodeURIComponent(term)}&limit=10`);
    const list = Array.isArray(payload) ? payload : (payload.data || []);
    productSearchData = new Map(list.map(product => [String(product.id), product]));
    if (!list.length) {
      productSearchResults.innerHTML = `<p class="product-search-status">Produk aktif tidak ditemukan.</p>`;
      return;
    }
    productSearchResults.innerHTML = list.map(product => {
      const stock = Number(product.stockQty) || 0;
      const outOfStock = product.inStock === false || stock <= 0;
      return `<div class="product-search-item">
        <div class="product-search-copy"><b>${escapeHtml(product.name)}</b><small>${escapeHtml(product.sku || "")} • ${escapeHtml(product.category || "")}</small></div>
        <span class="product-search-stock${outOfStock ? " out" : ""}">${outOfStock ? "Stok habis" : `Stok ${stock} ${escapeHtml(product.unit || "")}`}</span>
        <span class="product-search-price">${formatRupiah(product.price)}</span>
        <button type="button" data-add-product="${escapeHtml(product.id)}" ${outOfStock ? "disabled" : ""} aria-label="Tambah ${escapeHtml(product.name)}">+</button>
      </div>`;
    }).join("");
  } catch (error) {
    if (redirectIfUnauthorized(error)) return;
    productSearchResults.innerHTML = `<p class="product-search-status">${escapeHtml(error.message || "Pencarian produk gagal.")}</p>`;
  }
}

function effectiveProductPrice(product, qty) {
  const base = Number(product.price) || 0;
  const wholesalePrice = product.wholesalePrice == null ? null : Number(product.wholesalePrice);
  const wholesaleMin = product.wholesaleMin == null ? null : Number(product.wholesaleMin);
  return wholesalePrice != null && wholesaleMin != null && qty >= wholesaleMin ? wholesalePrice : base;
}

function addProductToOrder(product) {
  if (!editingOrder) return;
  const existing = editingOrder.items.find(item => String(item.product_id) === String(product.id));
  if (existing) {
    existing.qty += 1;
    recalcItemPrice(existing);
  } else {
    editingOrder.items.push({
      product_id: String(product.id),
      product_name: product.name,
      qty: 1,
      price: effectiveProductPrice(product, 1),
      basePrice: Number(product.price) || 0,
      wholesalePrice: product.wholesalePrice == null ? null : Number(product.wholesalePrice),
      wholesaleMin: product.wholesaleMin == null ? null : Number(product.wholesaleMin),
      stockQty: Number(product.stockQty) || 0,
      unit: product.unit || ""
    });
  }
  renderOrderItems();
  productSearchInput.value = "";
  hideProductSearch();
  toast(`${product.name} ditambahkan ke pesanan.`);
}

// === Aksi final ===
async function cancelOrder(order, {restoreStock = false} = {}) {
  if (!order) return;
  const confirmation = restoreStock
    ? `Batalkan pesanan ${order.order_code || ""}? Stok gudang akan otomatis bertambah kembali sesuai daftar item pesanan.`
    : `Batalkan pesanan ${order.order_code || ""}? Stok produk tidak akan berubah.`;
  if (!window.confirm(confirmation)) return;
  try {
    await request(`${ORDERS_ENDPOINT}/${encodeURIComponent(order.id)}/cancel`, {method: "PATCH"});
    toast(`Pesanan ${order.order_code || ""} dibatalkan.`);
    if (editingOrder && String(editingOrder.id) === String(order.id)) {
      orderDialog.close();
      editingOrder = null;
    }
    await loadOrders();
  } catch (error) {
    if (redirectIfUnauthorized(error)) return;
    toast(error.message || "Pesanan gagal dibatalkan.");
  }
}

orderForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!editingOrder || !["pending", "cancelled"].includes(editingOrder.status)) return;
  clearOrderError();
  if (!editingOrder.items.length) {
    showOrderError("Tambahkan minimal satu item pesanan.");
    return;
  }
  const isNew = !editingOrder.id;
  if (isNew && !orderCustomerName.value.trim()) {
    showOrderError("Nama pelanggan wajib diisi.");
    orderCustomerName.focus();
    return;
  }
  if (isNew && editingOrder.items.length > 50) {
    showOrderError("Pesanan manual maksimal 50 baris item.");
    return;
  }
  const itemsPayload = editingOrder.items.map(item => ({
    product_id: item.product_id,
    product_name: item.product_name,
    qty: item.qty,
    price: item.price
  }));
  confirmOrderButton.disabled = true;
  confirmOrderButton.textContent = "Memproses...";
  try {
    if (isNew) {
      // Pesanan manual WA dicatat dulu sebagai pending, lalu dikonfirmasi.
      const created = await request(ORDERS_ENDPOINT, {
        method: "POST",
        body: JSON.stringify({
          customer_name: orderCustomerName.value.trim(),
          customer_phone: orderCustomerPhone.value.trim(),
          notes: orderNotes.value.trim(),
          items: itemsPayload
        })
      });
      const saved = created.data || created;
      editingOrder.id = saved.id;
      editingOrder.order_code = saved.order_code;
      editingOrder.customer_name = saved.customer_name || orderCustomerName.value.trim();
      editingOrder.customer_phone = saved.customer_phone || orderCustomerPhone.value.trim();
      editingOrder.notes = saved.notes || orderNotes.value.trim();
      renderOrderDialog();
      confirmOrderButton.disabled = true;
      confirmOrderButton.textContent = "Mengonfirmasi...";
    }
    await request(`${ORDERS_ENDPOINT}/${encodeURIComponent(editingOrder.id)}/confirm`, {
      method: "POST",
      body: JSON.stringify({items: itemsPayload})
    });
    toast(`Pesanan ${editingOrder.order_code} dikonfirmasi. Stok produk sudah diperbarui.`);
    orderDialog.close();
    editingOrder = null;
    await loadProductCache();
    await loadOrders();
    // Saat admin kembali ke dashboard produk, halaman itu memuat stok terbaru
    // dari GET /api/admin/products sehingga data langsung sinkron.
  } catch (error) {
    if (redirectIfUnauthorized(error)) return;
    showOrderError(error.message || "Pesanan gagal dikonfirmasi.");
  } finally {
    confirmOrderButton.disabled = false;
    confirmOrderButton.textContent = confirmButtonLabel(editingOrder);
  }
});

// === Event binding ===
orderRows.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const order = orders.find(item => String(item.id) === String(button.dataset.id));
  if (!order) return;
  openOrderDialog(order); // Konfirmasi (pending) / Lihat Detail (selesai)
});

document.querySelector("#manualOrder").addEventListener("click", () => openOrderDialog(null));
document.querySelector("#closeOrderDialog").addEventListener("click", () => orderDialog.close());
document.querySelector("#dismissOrderDialog").addEventListener("click", () => orderDialog.close());
orderDialog.addEventListener("close", () => {
  editingOrder = null;
  clearOrderError();
  hideProductSearch();
  const reservationStatus = document.querySelector("#orderReservationStatus");
  if (reservationStatus) {
    reservationStatus.hidden = true;
    reservationStatus.innerHTML = "";
  }
});
cancelOrderButton.addEventListener("click", () => {
  if (!editingOrder?.id) return;
  cancelOrder({...editingOrder}, {restoreStock: editingOrder.status === "completed"});
});

orderItemRows.addEventListener("input", event => {
  const input = event.target.closest("[data-qty-index]");
  if (!input || !editingOrder) return;
  const item = editingOrder.items[Number(input.dataset.qtyIndex)];
  if (!item) return;
  const parsedQty = Math.floor(Number(input.value));
  if (!Number.isFinite(parsedQty) || parsedQty < 1) return;
  item.qty = Math.min(100000, parsedQty);
  recalcItemPrice(item);
  const row = input.closest("tr");
  const priceCell = row.querySelector("[data-price-index]");
  const subtotalCell = row.querySelector("[data-subtotal-index]");
  const stockCell = row.querySelector("[data-stock-index]");
  if (priceCell) priceCell.textContent = formatRupiah(item.price);
  if (subtotalCell) subtotalCell.textContent = formatRupiah(item.price * item.qty);
  if (stockCell) stockCell.innerHTML = stockCellHtml(item);
  updateOrderTotal();
});
orderItemRows.addEventListener("change", event => {
  const input = event.target.closest("[data-qty-index]");
  if (!input || !editingOrder) return;
  const item = editingOrder.items[Number(input.dataset.qtyIndex)];
  if (item) input.value = String(item.qty);
});
orderItemRows.addEventListener("keydown", event => {
  if (event.key === "Enter" && event.target.closest("[data-qty-index]")) event.preventDefault();
});
orderItemRows.addEventListener("click", event => {
  const button = event.target.closest("[data-remove-index]");
  if (!button || !editingOrder) return;
  editingOrder.items.splice(Number(button.dataset.removeIndex), 1);
  renderOrderItems();
});

productSearchInput.addEventListener("input", () => {
  const term = productSearchInput.value.trim();
  clearTimeout(productSearchTimer);
  if (term.length < 2) {
    hideProductSearch();
    return;
  }
  productSearchTimer = setTimeout(() => searchProducts(term), 250);
});
productSearchInput.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    const term = productSearchInput.value.trim();
    if (term.length >= 2) {
      clearTimeout(productSearchTimer);
      searchProducts(term);
    }
  } else if (event.key === "Escape") {
    hideProductSearch();
  }
});
productSearchResults.addEventListener("click", event => {
  const button = event.target.closest("[data-add-product]");
  if (!button) return;
  const product = productSearchData.get(button.dataset.addProduct);
  if (product) addProductToOrder(product);
});

document.querySelectorAll(".filter-tab").forEach(button => button.addEventListener("click", () => {
  document.querySelector(".filter-tab.selected")?.classList.remove("selected");
  button.classList.add("selected");
  activeStatus = button.dataset.status;
  renderOrders();
}));
for (const input of [globalSearch, orderSearch]) {
  input.addEventListener("input", renderOrders);
}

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
    await fetch(`${API_BASE}/api/admin/logout`, {method: "POST", credentials: "same-origin"});
  } finally {
    window.location.assign("../login/login.html");
  }
}));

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

loadAdminProfile();
loadProductCache();
loadOrders();
