const assert = require("node:assert/strict");
const {after, before, test} = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const {createApp, validateProduct, purgeExpiredDeletedProducts} = require("./app");

let server;
let baseUrl;
let cookie;

const adminPassword = "test-password-only-for-tests";
let adminRow;

function fakePool() {
  return {
    async query() {
      return [[{1: 1}], []];
    },
    async execute(sql) {
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.startsWith("SELECT p.* FROM products")) return [[], []];
      if (sql.startsWith("SELECT COUNT(*) AS total FROM products p")) return [[{total: 0}], []];
      if (sql.startsWith("SELECT category, COUNT(*)")) return [[], []];
      if (sql.startsWith("SELECT MAX(updated_at)")) return [[{last_updated: null}], []];
      if (sql.startsWith("SELECT * FROM products") && sql.includes("ORDER BY updated_at")) return [[], []];
      if (sql.startsWith("SELECT COUNT(*) AS total FROM products")) return [[{total: 0}], []];
      if (sql.startsWith("SELECT COUNT(*) AS total,")) {
        return [[{total: 0, featured: 0, ready: 0, outOfStock: 0, archived: 0, draft: 0, published: 0}], []];
      }
      return [[], []];
    }
  };
}

function checkoutPool() {
  const savedOrders = [];
  const savedItems = [];
  const stockUpdates = [];
  const product = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Semen Test",
    sku: "SMN-TEST",
    unit: "sak",
    price: 1000,
    wholesale_price: 800,
    wholesale_min: 10,
    stock_qty: 20
  };
  return {
    savedOrders,
    savedItems,
    stockUpdates,
    async getConnection() {
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, params) {
          if (sql.includes("FROM products") && sql.includes("FOR UPDATE")) {
            return [[product].filter(row => params.includes(row.id)), []];
          }
          if (sql.startsWith("INSERT INTO orders")) {
            savedOrders.push(params);
            return [{affectedRows: 1}, []];
          }
          if (sql.startsWith("INSERT INTO order_items")) {
            savedItems.push(params);
            return [{affectedRows: 1}, []];
          }
          if (sql.startsWith("UPDATE products")) {
            stockUpdates.push(params);
            return [{affectedRows: 1}, []];
          }
          return [[], []];
        }
      };
    }
  };
}

before(async () => {
  adminRow = {
    id: 7,
    username: "test-admin",
    password_hash: await bcrypt.hash(adminPassword, 4),
    display_name: "Test Admin",
    role: "admin"
  };
  const app = createApp({
    pool: fakePool(),
    sessionStore: new session.MemoryStore(),
    env: {SESSION_SECRET: "test-session-secret-with-more-than-32-characters", WHATSAPP_NUMBER: "6281234567890"}
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("public catalog reads use the public API and admin data requires a session", async () => {
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Toko Bahan Bangunan Cipta Jaya/);

  const config = await fetch(`${baseUrl}/config.js`);
  assert.match(await config.text(), /6281234567890/);

  const catalog = await fetch(`${baseUrl}/api/products?featured=true&published=true`);
  assert.equal(catalog.status, 200);
  assert.deepEqual(await catalog.json(), {
    data: [],
    total: 0,
    totalPublished: 0,
    categoryCounts: {},
    lastUpdated: null
  });

  const denied = await fetch(`${baseUrl}/api/admin/products`);
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).message, "Silakan masuk sebagai admin.");

  const sessionDenied = await fetch(`${baseUrl}/api/admin/session`);
  assert.equal(sessionDenied.status, 401);

  const privateDashboard = await fetch(`${baseUrl}/dashboard/dashboard.html`, {redirect: "manual"});
  assert.equal(privateDashboard.status, 302);
  assert.equal(privateDashboard.headers.get("location"), "/login/login.html");

  const privateOrders = await fetch(`${baseUrl}/dashboard/konfirmasi-pesanan.html`, {redirect: "manual"});
  assert.equal(privateOrders.status, 302);
  assert.equal(privateOrders.headers.get("location"), "/login/login.html");
});

test("admin login creates a session used to protect dashboard and product APIs", async () => {
  const failed = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "test-admin", password: "wrong-password"})
  });
  assert.equal(failed.status, 401);

  const response = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "test-admin", password: adminPassword})
  });
  assert.equal(response.status, 200);
  cookie = response.headers.get("set-cookie").split(";")[0];
  assert.equal((await response.json()).user.role, "admin");

  const dashboard = await fetch(`${baseUrl}/dashboard/dashboard.html`, {headers: {Cookie: cookie}});
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /Kelola Data &amp; Stok Produk/);

  const ordersPage = await fetch(`${baseUrl}/dashboard/konfirmasi-pesanan.html`, {headers: {Cookie: cookie}});
  assert.equal(ordersPage.status, 200);
  assert.match(await ordersPage.text(), /Konfirmasi Pesanan/);

  const products = await fetch(`${baseUrl}/api/admin/products?page=1`, {headers: {Cookie: cookie}});
  assert.equal(products.status, 200);
  const payload = await products.json();
  assert.equal(payload.total, 0);
  assert.equal(payload.summary.total, 0);

  const profile = await fetch(`${baseUrl}/api/admin/me`, {headers: {Cookie: cookie}});
  assert.equal((await profile.json()).user.username, "test-admin");
  const sessionCheck = await fetch(`${baseUrl}/api/admin/session`, {headers: {Cookie: cookie}});
  assert.equal(sessionCheck.status, 200);
  const sessionPayload = await sessionCheck.json();
  assert.equal(sessionPayload.authenticated, true);
  assert.equal(sessionPayload.admin.username, "test-admin");

  // Pengaturan reservation_hours: baca, validasi, simpan.
  const settings = await fetch(`${baseUrl}/api/admin/settings`, {headers: {Cookie: cookie}});
  assert.equal(settings.status, 200);
  assert.equal((await settings.json()).reservation_hours, 24);
  const invalidSettings = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {"Content-Type": "application/json", Cookie: cookie},
    body: JSON.stringify({reservation_hours: 0})
  });
  assert.equal(invalidSettings.status, 400);
  const savedSettings = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {"Content-Type": "application/json", Cookie: cookie},
    body: JSON.stringify({reservation_hours: 48})
  });
  assert.equal(savedSettings.status, 200);
  assert.equal((await savedSettings.json()).reservation_hours, 48);

  const logout = await fetch(`${baseUrl}/api/admin/logout`, {
    method: "POST",
    headers: {Cookie: cookie}
  });
  assert.equal(logout.status, 204);
  const expiredSession = await fetch(`${baseUrl}/api/admin/products`, {headers: {Cookie: cookie}});
  assert.equal(expiredSession.status, 401);
});

test("product validation rejects invalid quantities and prices", () => {
  const valid = validateProduct({
    name: "Semen Contoh",
    sku: "SMN-001",
    category: "Semen & Perekat",
    price: 58000,
    stockQty: 15,
    unit: "sak"
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.product.stockQty, 15);
  assert.ok(validateProduct({name: "x", sku: "x", category: "x", price: 2.5}).error);
  assert.ok(validateProduct({name: "x", sku: "x", category: "x", price: 10, stockQty: -1}).error);
  assert.ok(validateProduct({name: "x", sku: "x", category: "x", price: 10, wholesalePrice: 8}).error);
});

async function adminProductApp(pool) {
  const app = createApp({
    pool,
    sessionStore: new session.MemoryStore(),
    env: {SESSION_SECRET: "test-session-secret-with-more-than-32-characters", WHATSAPP_NUMBER: "6281234567890"}
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "test-admin", password: adminPassword})
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  return {server, base, cookie};
}

const validProductBody = {
  name: "Semen Uji",
  sku: "SMN-UJI-001",
  category: "Semen & Perekat",
  unit: "sak",
  price: 50000,
  stockQty: 10
};

test("product validation names the exact field that must be filled correctly", () => {
  const base = {name: "Semen", sku: "SMN-1", category: "Semen", unit: "sak", price: 1000, stockQty: 5};
  assert.ok(validateProduct({...base, name: ""}).error.includes("Nama produk"));
  assert.ok(validateProduct({...base, sku: ""}).error.includes("SKU"));
  assert.ok(validateProduct({...base, category: ""}).error.includes("Kategori"));
  assert.ok(validateProduct({...base, unit: ""}).error.includes("Satuan"));
  assert.ok(validateProduct({...base, price: ""}).error.includes("Harga satuan"));
  assert.ok(validateProduct({...base, price: 0}).error.includes("Harga satuan"));
  assert.ok(validateProduct({...base, price: -5}).error.includes("Harga satuan"));
  assert.ok(validateProduct({...base, stockQty: ""}).error.includes("Stok"));
  assert.ok(validateProduct({...base, stockQty: -1}).error.includes("Stok"));
  assert.equal(validateProduct(base).error, undefined);
});

test("duplicate product name returns 400 with a specific message, excluding self on edit", async t => {
  const seen = [];
  const pool = {
    async execute(sql, params) {
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.includes("FROM products WHERE name")) { seen.push({sql, params}); return [[{id: "other-product"}], []]; }
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));

  const create = await fetch(`${base}/api/admin/products`, {
    method: "POST", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(validProductBody)
  });
  assert.equal(create.status, 400);
  assert.equal((await create.json()).message, "Gagal: Nama produk sudah terdaftar.");

  const update = await fetch(`${base}/api/admin/products/abc-123`, {
    method: "PUT", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(validProductBody)
  });
  assert.equal(update.status, 400);
  assert.equal((await update.json()).message, "Gagal: Nama produk sudah terdaftar.");
  // Pengecekan duplikat nama saat edit mengecualikan produk itu sendiri.
  assert.ok(seen.some(call => call.sql.includes("id <> ?") && call.params.includes("abc-123")));
});

test("duplicate SKU (ER_DUP_ENTRY) returns 400 with a specific message", async t => {
  const pool = {
    async execute(sql) {
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.includes("FROM products WHERE name")) return [[], []];
      if (sql.startsWith("INSERT INTO products") || sql.startsWith("UPDATE products")) {
        throw Object.assign(new Error("Duplicate entry 'SMN-UJI-001' for key 'products.sku'"), {code: "ER_DUP_ENTRY"});
      }
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));

  const create = await fetch(`${base}/api/admin/products`, {
    method: "POST", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(validProductBody)
  });
  assert.equal(create.status, 400);
  assert.equal((await create.json()).message, "Gagal: Kode SKU sudah digunakan oleh produk lain.");

  const update = await fetch(`${base}/api/admin/products/abc-123`, {
    method: "PUT", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(validProductBody)
  });
  assert.equal(update.status, 400);
  assert.equal((await update.json()).message, "Gagal: Kode SKU sudah digunakan oleh produk lain.");
});

test("database errors return a readable original message instead of a bare 500", async t => {
  const pool = {
    async execute(sql) {
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.includes("FROM products WHERE name")) throw new Error("connect ECONNREFUSED 127.0.0.1:3306");
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));

  const response = await fetch(`${base}/api/admin/products`, {
    method: "POST", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(validProductBody)
  });
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.match(payload.message, /ECONNREFUSED/);
  assert.ok(payload.message.length > "Terjadi kesalahan server.".length);
});

test("photo upload rejects non-image format and files over 5 MB with a specific message", async t => {
  const pool = {async execute(sql) { if (sql.includes("FROM admins")) return [[adminRow], []]; return [[], []]; }};
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const PHOTO_ERROR = "Gagal: Ukuran foto maksimal 5 MB dan format harus JPG/PNG/WEBP.";

  // Format bukan gambar / ekstensi tidak diizinkan.
  const wrongType = new FormData();
  wrongType.append("photo", new Blob([new Uint8Array(16)], {type: "image/gif"}), "foto.gif");
  const wrongTypeRes = await fetch(`${base}/api/admin/upload`, {method: "POST", headers: {Cookie: cookie}, body: wrongType});
  assert.equal(wrongTypeRes.status, 400);
  assert.equal((await wrongTypeRes.json()).message, PHOTO_ERROR);

  // Ukuran melebihi 5 MB.
  const tooBig = new FormData();
  tooBig.append("photo", new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], {type: "image/png"}), "besar.png");
  const tooBigRes = await fetch(`${base}/api/admin/upload`, {method: "POST", headers: {Cookie: cookie}, body: tooBig});
  assert.equal(tooBigRes.status, 400);
  assert.equal((await tooBigRes.json()).message, PHOTO_ERROR);
});

test("soft delete / restore / permanent delete manage products.deleted_at and files", async t => {
  const calls = [];
  const pool = {
    async execute(sql, params) {
      calls.push({sql, params});
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.startsWith("SELECT id FROM products")) return [[{id: "abc"}], []];
      if (sql.startsWith("SELECT * FROM products WHERE id")) return [[{id: "abc", name: "Produk", image: "", gallery: null}], []];
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const auth = {"Content-Type": "application/json", Cookie: cookie};

  // DELETE /api/products/:id -> soft delete
  const del = await fetch(`${base}/api/products/abc`, {method: "DELETE", headers: auth});
  assert.equal(del.status, 200);
  assert.ok(calls.some(c => c.sql === "UPDATE products SET deleted_at = NOW() WHERE id = ?" && c.params[0] === "abc"));

  // PATCH /api/products/:id/restore -> pulihkan
  const rest = await fetch(`${base}/api/products/abc/restore`, {method: "PATCH", headers: auth});
  assert.equal(rest.status, 200);
  assert.ok(calls.some(c => c.sql === "UPDATE products SET deleted_at = NULL WHERE id = ?" && c.params[0] === "abc"));

  // DELETE /api/products/:id/permanent -> hapus baris MySQL
  const perm = await fetch(`${base}/api/products/abc/permanent`, {method: "DELETE", headers: auth});
  assert.equal(perm.status, 200);
  assert.ok(calls.some(c => c.sql === "DELETE FROM products WHERE id = ?" && c.params[0] === "abc"));

  // Mutasi produk tetap membutuhkan sesi admin.
  const denied = await fetch(`${base}/api/products/abc`, {method: "DELETE"});
  assert.equal(denied.status, 401);
});

test("purgeExpiredDeletedProducts removes rows where deleted_at < NOW() - INTERVAL 30 DAY", async () => {
  const calls = [];
  const pool = {
    async execute(sql, params) {
      calls.push({sql, params});
      if (sql.includes("INTERVAL 30 DAY")) return [[{id: "old", image: "", gallery: null}], []];
      return [[], []];
    }
  };
  const purged = await purgeExpiredDeletedProducts(pool);
  assert.equal(purged, 1);
  assert.ok(calls.some(c => c.sql.includes("deleted_at < NOW() - INTERVAL 30 DAY")));
  assert.ok(calls.some(c => c.sql === "DELETE FROM products WHERE id = ?" && c.params[0] === "old"));
});

test("admin product list excludes soft-deleted rows and exposes a Sampah trash view", async t => {
  const calls = [];
  const pool = {
    async execute(sql, params) {
      calls.push({sql, params});
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.startsWith("SELECT COUNT(*) AS total FROM products")) return [[{total: 0}], []];
      if (sql.startsWith("SELECT COUNT(*) AS total,")) return [[{total: 0, featured: 0, ready: 0, outOfStock: 0, archived: 0, draft: 0, published: 0, trash: 0, sampah: 0}], []];
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const headers = {Cookie: cookie};

  await fetch(`${base}/api/admin/products?status=all`, {headers});
  assert.ok(calls.some(c => c.sql.includes("FROM products WHERE deleted_at IS NULL") || c.sql.includes("products WHERE deleted_at IS NULL ORDER BY")));
  assert.ok(calls.some(c => c.sql.startsWith("SELECT * FROM products") && c.sql.includes("deleted_at IS NULL")));

  calls.length = 0;
  const trash = await fetch(`${base}/api/admin/products?status=sampah`, {headers});
  assert.equal(trash.status, 200);
  assert.ok(calls.some(c => c.sql.startsWith("SELECT * FROM products") && c.sql.includes("deleted_at IS NOT NULL")));
});

test("rejects marking more than 4 products as featured (max 4 unggulan)", async t => {
  const pool = {
    async execute(sql) {
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.includes("FROM products WHERE name")) return [[], []];
      // Sudah ada 4 produk unggulan.
      if (sql.startsWith("SELECT COUNT(*) AS total FROM products WHERE featured")) return [[{total: 4}], []];
      return [[], []];
    }
  };
  const {server, base, cookie} = await adminProductApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const auth = {"Content-Type": "application/json", Cookie: cookie};
  const MSG = "Gagal: Slot produk unggulan sudah penuh (4/4). Tambah slot hingga kelipatan 4 (maks. 12) melalui menu Pengaturan.";

  // Buat produk baru dengan unggulan=true saat sudah ada 4.
  const create = await fetch(`${base}/api/admin/products`, {
    method: "POST", headers: auth, body: JSON.stringify({...validProductBody, featured: true})
  });
  assert.equal(create.status, 400);
  assert.equal((await create.json()).message, MSG);

  // Ubah produk -> unggulan=true saat sudah ada 4.
  const update = await fetch(`${base}/api/admin/products/abc`, {
    method: "PUT", headers: auth, body: JSON.stringify({...validProductBody, featured: true})
  });
  assert.equal(update.status, 400);
  assert.equal((await update.json()).message, MSG);

  // PATCH parsial -> unggulan=true saat sudah ada 4.
  const patch = await fetch(`${base}/api/admin/products/abc`, {
    method: "PATCH", headers: auth, body: JSON.stringify({featured: true})
  });
  assert.equal(patch.status, 400);
  assert.equal((await patch.json()).message, MSG);
});

test("checkout stores a pending order without reducing stock and uses the wholesale price", async t => {
  const pool = checkoutPool();
  const app = createApp({
    pool,
    sessionStore: new session.MemoryStore(),
    env: {SESSION_SECRET: "test-session-secret-with-more-than-32-characters"}
  });
  const checkoutServer = app.listen(0, "127.0.0.1");
  await new Promise(resolve => checkoutServer.once("listening", resolve));
  t.after(() => new Promise((resolve, reject) =>
    checkoutServer.close(error => error ? reject(error) : resolve())
  ));
  const url = `http://127.0.0.1:${checkoutServer.address().port}/api/orders/checkout-intent`;
  const payload = {
    items: [{productId: "11111111-1111-4111-8111-111111111111", quantity: 10}],
    customer: {name: "Pemesan Uji", address: "Alamat proyek"}
  };
  const response = await fetch(url, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload)
  });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.data.status, "pending_confirmation");
  assert.equal(result.data.total, 8000);
  assert.equal(result.data.items[0].unitPrice, 800);
  assert.equal(pool.savedOrders[0][4], 8000);
  // Params item: [order_id, product_id, product_name, price, qty, subtotal].
  assert.equal(pool.savedItems[0][3], 800);
  assert.equal(pool.savedItems[0][5], 8000);
  // Stok belum boleh berubah saat checkout (baru dikurangi saat konfirmasi admin).
  assert.equal(pool.stockUpdates.length, 0);

  const outOfStock = await fetch(url, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({
      ...payload,
      items: [{productId: "11111111-1111-4111-8111-111111111111", quantity: 21}]
    })
  });
  // Spesifikasi soft-reserve: stok tidak cukup -> 400 + sisa stok tersedia.
  assert.equal(outOfStock.status, 400);
  const outPayload = await outOfStock.json();
  assert.match(outPayload.message, /Semen Test/);
  assert.match(outPayload.message, /Sisa stok tersedia: 20/);
  assert.equal(pool.savedOrders.length, 1);
});
