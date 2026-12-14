/*
 * Halaman Pengaturan admin:
 * - reservation_hours: GET/PUT /api/admin/settings
 * - kredensial admin: GET/POST /api/admin/users, PUT/DELETE /api/admin/users/:id
 * Semua endpoint memerlukan sesi admin; 401/403 -> redirect ke login.
 */
const API_BASE = window.CIPTA_API_BASE || "";
const API_ENABLED = window.CIPTA_API_ENABLED ?? (window.location.protocol !== "file:" || Boolean(API_BASE));
const SETTINGS_ENDPOINT = `${API_BASE}/api/admin/settings`;
const USERS_ENDPOINT = `${API_BASE}/api/admin/users`;
const ORDERS_ENDPOINT = `${API_BASE}/api/orders`;

let adminUsers = [];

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

// === Bagian 1: batas waktu kunci stok ===
async function loadReservationSettings() {
  const input = document.querySelector("#reservationHours");
  try {
    const payload = await request(SETTINGS_ENDPOINT);
    if (input) input.value = String(payload.reservation_hours ?? 24);
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Pengaturan gagal dimuat.");
  }
}

async function saveReservationSettings(event) {
  event.preventDefault();
  const input = document.querySelector("#reservationHours");
  const value = Number(input?.value);
  if (!Number.isInteger(value) || value < 1 || value > 168) {
    toast("Batas waktu kunci stok harus bilangan bulat 1–168 jam.");
    input?.focus();
    return;
  }
  const button = event.currentTarget.querySelector("button[type=submit]");
  if (button) button.disabled = true;
  try {
    const payload = await request(SETTINGS_ENDPOINT, {
      method: "PUT",
      body: JSON.stringify({reservation_hours: value})
    });
    if (input) input.value = String(payload.reservation_hours);
    toast("Batas waktu kunci stok berhasil disimpan.");
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Pengaturan gagal disimpan.");
  } finally {
    if (button) button.disabled = false;
  }
}

// === Bagian 2: kredensial admin ===
function showFormError(node, message) {
  if (!node) return;
  node.textContent = message || "";
  node.hidden = !message;
}

function renderAdminUsers() {
  const rows = document.querySelector("#adminRows");
  const empty = document.querySelector("#adminEmpty");
  const count = document.querySelector("#adminCount");
  const query = String(document.querySelector("#globalSearch")?.value || "").trim().toLocaleLowerCase("id");
  const list = adminUsers.filter(admin => !query || String(admin.username || "").toLocaleLowerCase("id").includes(query));

  rows.innerHTML = list.map(admin => `<tr>
    <td><b class="admin-user-name">${escapeHtml(admin.username)}</b><span class="admin-user-id">ID: ${escapeHtml(String(admin.id))}</span></td>
    <td><span class="admin-user-date">${formatDate(admin.created_at)}</span></td>
    <td><div class="row-actions">
      <button type="button" data-admin-action="edit" data-admin-id="${escapeHtml(String(admin.id))}">Edit</button>
      <button type="button" class="danger" data-admin-action="delete" data-admin-id="${escapeHtml(String(admin.id))}">Hapus</button>
    </div></td>
  </tr>`).join("");
  empty.hidden = list.length > 0;
  empty.textContent = query ? "Akun admin tidak ditemukan." : "Belum ada akun admin.";
  count.textContent = `${adminUsers.length} akun admin`;
}

async function loadAdminUsers() {
  try {
    const payload = await request(USERS_ENDPOINT);
    adminUsers = Array.isArray(payload) ? payload : (payload.data || []);
    renderAdminUsers();
  } catch (error) {
    if (!redirectIfUnauthorized(error)) toast(error.message || "Daftar admin gagal dimuat.");
  }
}

async function createAdmin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const errorBox = document.querySelector("#adminFormError");
  showFormError(errorBox, "");
  const username = String(document.querySelector("#newAdminUsername")?.value || "").trim();
  const password = String(document.querySelector("#newAdminPassword")?.value || "");
  if (username.length < 3) {
    showFormError(errorBox, "Username wajib diisi minimal 3 karakter.");
    return;
  }
  if (password.length < 6) {
    showFormError(errorBox, "Password wajib diisi minimal 6 karakter.");
    return;
  }
  const button = form.querySelector("button[type=submit]");
  if (button) button.disabled = true;
  try {
    await request(USERS_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({username, password})
    });
    form.reset();
    toast("Akun admin baru berhasil ditambahkan.");
    await loadAdminUsers();
  } catch (error) {
    if (!redirectIfUnauthorized(error)) showFormError(errorBox, error.message || "Akun admin gagal ditambahkan.");
  } finally {
    if (button) button.disabled = false;
  }
}

function openEditAdmin(admin) {
  const dialog = document.querySelector("#adminDialog");
  document.querySelector("#editAdminId").value = String(admin.id);
  document.querySelector("#editUsername").value = admin.username || "";
  document.querySelector("#editPassword").value = "";
  showFormError(document.querySelector("#adminDialogError"), "");
  if (!dialog.open) dialog.showModal();
}

async function saveAdminEdit(event) {
  event.preventDefault();
  const errorBox = document.querySelector("#adminDialogError");
  showFormError(errorBox, "");
  const id = document.querySelector("#editAdminId").value;
  const username = String(document.querySelector("#editUsername")?.value || "").trim();
  const password = String(document.querySelector("#editPassword")?.value || "");
  if (username.length < 3) {
    showFormError(errorBox, "Username wajib diisi minimal 3 karakter.");
    return;
  }
  if (password && password.length < 6) {
    showFormError(errorBox, "Password minimal 6 karakter.");
    return;
  }
  try {
    await request(`${USERS_ENDPOINT}/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({username, password})
    });
    document.querySelector("#adminDialog").close();
    toast("Akun admin berhasil diperbarui.");
    await loadAdminUsers();
  } catch (error) {
    if (!redirectIfUnauthorized(error)) showFormError(errorBox, error.message || "Akun admin gagal diperbarui.");
  }
}

async function deleteAdmin(admin) {
  if (!window.confirm(`Hapus akun admin "${admin.username}"? Tindakan ini tidak dapat dibatalkan.`)) return;
  try {
    await request(`${USERS_ENDPOINT}/${encodeURIComponent(admin.id)}`, {method: "DELETE"});
    toast("Akun admin berhasil dihapus.");
    await loadAdminUsers();
  } catch (error) {
    // Tampilkan pesan backend, mis. akun sendiri atau admin terakhir.
    if (!redirectIfUnauthorized(error)) toast(error.message || "Akun admin gagal dihapus.");
  }
}

function handleAdminTableClick(event) {
  const button = event.target.closest("[data-admin-action]");
  if (!button) return;
  const admin = adminUsers.find(item => String(item.id) === String(button.dataset.adminId));
  if (!admin) return;
  if (button.dataset.adminAction === "edit") openEditAdmin(admin);
  if (button.dataset.adminAction === "delete") deleteAdmin(admin);
}

// === Badge pesanan pending di sidebar ===
async function loadPendingOrderBadge() {
  const badge = document.querySelector("#pendingOrderBadge");
  if (!badge) return;
  try {
    const payload = await request(`${ORDERS_ENDPOINT}?status=pending`);
    const total = Number(payload.total ?? (Array.isArray(payload.data) ? payload.data.length : 0)) || 0;
    badge.textContent = String(total);
    badge.hidden = total === 0;
  } catch { /* badge bersifat opsional */ }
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
document.querySelector("#reservationForm")?.addEventListener("submit", saveReservationSettings);
document.querySelector("#adminForm")?.addEventListener("submit", createAdmin);
document.querySelector("#adminEditForm")?.addEventListener("submit", saveAdminEdit);
document.querySelector("#adminRows")?.addEventListener("click", handleAdminTableClick);
document.querySelector("#globalSearch")?.addEventListener("input", renderAdminUsers);
document.querySelector("#closeAdminDialog")?.addEventListener("click", () => document.querySelector("#adminDialog").close());
document.querySelector("#cancelAdminEdit")?.addEventListener("click", () => document.querySelector("#adminDialog").close());
document.querySelector("#adminDialog")?.addEventListener("close", () => {
  showFormError(document.querySelector("#adminDialogError"), "");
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
loadReservationSettings();
loadAdminUsers();
