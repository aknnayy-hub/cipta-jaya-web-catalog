const assert = require("node:assert/strict");
const {test} = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const {createApp} = require("./app");

const adminPassword = "test-password-only-for-tests";
let adminRow;

function makePool({products = [], orders = [], items = []} = {}) {
  const calls = [];
  const savedOrders = [];
  const savedItems = [];
  const stockUpdates = [];
  const orderUpdates = [];
  const itemDeletes = [];
  const featuredOrderUpdates = [];

  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      calls.push({sql, params, via: "connection"});
      if (sql.includes("FROM products") && sql.includes("FOR UPDATE")) {
        return [products.filter(product => params.includes(product.id)), []];
      }
      if (sql.startsWith("INSERT INTO orders")) {
        savedOrders.push(params);
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("INSERT INTO order_items")) {
        savedItems.push(params);
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("DELETE FROM order_items")) {
        itemDeletes.push(params);
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("UPDATE products SET featured_order")) {
        featuredOrderUpdates.push({sql, params});
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("UPDATE products")) {
        stockUpdates.push(params);
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("UPDATE orders")) {
        orderUpdates.push({sql, params});
        if (sql.includes("INTERVAL ? HOUR")) {
          // Lazy expiration: pending yang lewat reservation_hours -> cancelled.
          const cutoff = Date.now() - Number(params[0]) * 60 * 60 * 1000;
          for (const order of orders) {
            if (order.status === "pending" && new Date(order.created_at).getTime() < cutoff) {
              order.status = "cancelled";
            }
          }
          return [{affectedRows: 1}, []];
        }
        // Simulasikan perubahan status agar request berikutnya melihat state terbaru.
        const target = sql.includes("status = 'completed'")
          ? orders.find(order => order.id === params[params.length - 1])
          : orders.find(order => order.id === params[0]);
        if (target) {
          if (sql.includes("status = 'completed'")) target.status = "completed";
          if (sql.includes("status = 'cancelled'")) target.status = "cancelled";
        }
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("SELECT * FROM orders WHERE id = ?")) {
        return [orders.filter(order => order.id === params[0]), []];
      }
      if (sql.startsWith("SELECT product_id, qty FROM order_items")) {
        return [items
          .filter(item => String(item.order_id) === String(params[0]))
          .map(item => ({product_id: item.product_id, qty: item.qty})), []];
      }
      return [[], []];
    }
  };

  return {
    calls,
    savedOrders,
    savedItems,
    stockUpdates,
    orderUpdates,
    itemDeletes,
    featuredOrderUpdates,
    async getConnection() {
      return connection;
    },
    async execute(sql, params = []) {
      calls.push({sql, params, via: "pool"});
      if (sql.includes("FROM admins")) return [[adminRow], []];
      if (sql.startsWith("UPDATE orders SET status = 'cancelled'")) {
        orderUpdates.push({sql, params});
        if (sql.includes("INTERVAL ? HOUR")) {
          const cutoff = Date.now() - Number(params[0]) * 60 * 60 * 1000;
          for (const order of orders) {
            if (order.status === "pending" && new Date(order.created_at).getTime() < cutoff) {
              order.status = "cancelled";
            }
          }
        } else {
          const target = orders.find(order => order.id === params[0]);
          if (target) target.status = "cancelled";
        }
        return [{affectedRows: 1}, []];
      }
      if (sql.startsWith("SELECT id FROM orders WHERE id = ?")) {
        return [orders.filter(order => order.id === params[0]).map(order => ({id: order.id})), []];
      }
      if (sql.startsWith("SELECT * FROM orders")) {
        if (sql.includes("WHERE id = ?")) return [orders.filter(order => order.id === params[0]), []];
        return [orders, []];
      }
      if (sql.includes("FROM order_items oi")) {
        return [items.map(item => {
          const matched = products.find(row => String(row.id) === String(item.product_id));
          return {...item, product_name: item.product_name || matched?.name || ""};
        }), []];
      }
      if (sql.startsWith("SELECT * FROM order_items")) return [items, []];
      return [[], []];
    }
  };
}

async function startApp(pool) {
  const app = createApp({
    pool,
    sessionStore: new session.MemoryStore(),
    env: {SESSION_SECRET: "test-session-secret-with-more-than-32-characters"}
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  return {server, base: `http://127.0.0.1:${server.address().port}`};
}

async function login(base) {
  adminRow = adminRow || {
    id: 7,
    username: "test-admin",
    password_hash: await bcrypt.hash(adminPassword, 4),
    display_name: "Test Admin",
    role: "admin"
  };
  const response = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "test-admin", password: adminPassword})
  });
  assert.equal(response.status, 200);
  return {cookie: response.headers.get("set-cookie").split(";")[0]};
}

const product = {id: "prod-1", name: "Semen Test", price: 1000, stock_qty: 10};
const pendingOrder = {
  id: "order-1",
  order_code: "CJ-1234",
  customer_name: "Budi",
  customer_phone: "08123456789",
  notes: null,
  status: "pending",
  total_amount: 3000,
  created_at: "2026-12-13T00:00:00.000Z",
  confirmed_at: null
};

test("POST /api/orders creates a pending CJ-XXXX order without reducing stock", async t => {
  const pool = makePool({products: [product], orders: []});
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const response = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({
      customer_name: "Budi",
      customer_phone: "08123456789",
      notes: "Antar sore",
      items: [{productId: "prod-1", qty: 3}]
    })
  });
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.match(payload.data.order_code, /^CJ-\d{4}$/);
  assert.equal(payload.data.status, "pending");
  assert.equal(payload.data.total_amount, 3000);
  assert.equal(payload.data.items[0].product_name, "Semen Test");
  assert.equal(payload.data.items[0].subtotal, 3000);
  assert.equal(pool.savedOrders.length, 1);
  assert.equal(pool.savedOrders[0][5], "pending");
  assert.equal(pool.savedItems.length, 1);
  assert.deepEqual(pool.stockUpdates, []);
  assert.ok(!pool.calls.some(call => call.sql.startsWith("UPDATE products")));
});

test("GET /api/orders requires admin, exposes reservation info, and prioritizes active pending orders", async t => {
  const item = {
    id: 1, order_id: "order-1", product_id: "prod-1", product_name: "Semen Test",
    price: 1000, qty: 3, subtotal: 3000
  };
  // Dua pesanan pending aktif; yang lebih lama harus tampil lebih dulu.
  const now = Date.now();
  const olderOrder = {...pendingOrder, id: "order-older", order_code: "CJ-1234", created_at: new Date(now - 3 * 60 * 60 * 1000).toISOString()};
  const newerOrder = {...pendingOrder, id: "order-newer", order_code: "CJ-1235", created_at: new Date(now - 2 * 60 * 60 * 1000).toISOString()};
  const olderItem = {...item, order_id: "order-older"};
  const newerItem = {...item, id: 2, order_id: "order-newer"};
  const pool = makePool({products: [product], orders: [newerOrder, olderOrder], items: [newerItem, olderItem]});
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const denied = await fetch(`${base}/api/orders`);
  assert.equal(denied.status, 401);

  const {cookie} = await login(base);
  const response = await fetch(`${base}/api/orders?status=pending&search=CJ-12`, {headers: {Cookie: cookie}});
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.total, 2);
  // Pending aktif diurutkan created_at ASC (paling dekat expired lebih dulu).
  assert.equal(payload.data[0].order_code, "CJ-1234");
  assert.equal(payload.data[1].order_code, "CJ-1235");
  assert.equal(payload.data[0].items[0].qty, 3);
  assert.equal(payload.data[0].items[0].subtotal, 3000);
  // Info reservasi per pesanan: durasi aktif, waktu kedaluwarsa, dan flag.
  assert.equal(payload.data[0].reservation_hours, 24);
  assert.equal(
    Date.parse(payload.data[0].expires_at) - Date.parse(payload.data[0].created_at),
    24 * 60 * 60 * 1000
  );
  assert.equal(payload.data[0].is_expired, false);
  assert.ok(pool.calls.some(call => call.sql.includes("status = ?") && call.sql.includes("order_code LIKE ?")));
});

test("POST /api/orders/:id/confirm replaces items, reduces stock, and completes the order", async t => {
  const pool = makePool({products: [product], orders: [{...pendingOrder}], items: []});
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);

  // Perlindungan ganda: qty melebihi stok fisik ditolak sebelum stok dikurangi.
  const overStock = await fetch(`${base}/api/orders/order-1/confirm`, {
    method: "POST",
    headers: {"Content-Type": "application/json", Cookie: cookie},
    body: JSON.stringify({
      items: [{product_id: "prod-1", qty: 11}]
    })
  });
  assert.equal(overStock.status, 400);
  assert.match((await overStock.json()).message, /Semen Test/);

  const response = await fetch(`${base}/api/orders/order-1/confirm`, {
    method: "POST",
    headers: {"Content-Type": "application/json", Cookie: cookie},
    body: JSON.stringify({
      items: [{product_id: "prod-1", qty: 4}]
    })
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.status, "completed");
  assert.equal(payload.data.total_amount, 4000);
  assert.equal(payload.data.items[0].price, 1000);
  assert.equal(payload.data.items[0].subtotal, 4000);

  assert.equal(pool.itemDeletes.length, 1);
  assert.deepEqual(pool.itemDeletes[0], ["order-1"]);
  // Params item: [order_id, product_id, product_name, price, qty, subtotal].
  assert.deepEqual(pool.savedItems[0], ["order-1", "prod-1", "Semen Test", 1000, 4, 4000]);
  assert.deepEqual(pool.stockUpdates[0], [4, "prod-1"]);
  assert.ok(pool.orderUpdates.some(call =>
    call.sql.includes("status = 'completed'")
    && call.sql.includes("confirmed_at = NOW()")
    && call.params[0] === 4000
  ));
});

test("PATCH /api/orders/:id/cancel changes only the order status", async t => {
  const pool = makePool({products: [product], orders: [{...pendingOrder}]});
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);

  const response = await fetch(`${base}/api/orders/order-1/cancel`, {
    method: "PATCH",
    headers: {Cookie: cookie}
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.status, "cancelled");
  assert.ok(pool.orderUpdates.some(call =>
    call.sql === "UPDATE orders SET status = 'cancelled' WHERE id = ?"
    && call.params[0] === "order-1"
  ));
  assert.deepEqual(pool.stockUpdates, []);
});

test("confirming a cancelled order completes it and deducts stock, but rejects when stock is gone", async t => {
  const mutableProduct = {...product, stock_qty: 1};
  const pool = makePool({
    products: [mutableProduct],
    orders: [
      {...pendingOrder, status: "cancelled"},
      {...pendingOrder, id: "order-2", order_code: "CJ-5678", status: "cancelled"}
    ],
    items: []
  });
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);
  const headers = {"Content-Type": "application/json", Cookie: cookie};

  // Pesanan cancelled boleh dikonfirmasi ulang -> completed + stok berkurang.
  const confirmed = await fetch(`${base}/api/orders/order-1/confirm`, {
    method: "POST", headers, body: JSON.stringify({items: [{product_id: "prod-1", qty: 1}]})
  });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).data.status, "completed");
  assert.deepEqual(pool.stockUpdates[0], [1, "prod-1"]);

  // Stok fisik habis -> konfirmasi pesanan cancelled lain ditolak.
  mutableProduct.stock_qty = 0;
  const rejected = await fetch(`${base}/api/orders/order-2/confirm`, {
    method: "POST", headers, body: JSON.stringify({items: [{product_id: "prod-1", qty: 1}]})
  });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).message, /Semen Test/);
  assert.equal(pool.stockUpdates.length, 1);
});

test("cancelling a completed order restores product stock exactly once", async t => {
  const pool = makePool({
    products: [product],
    orders: [{...pendingOrder, status: "completed"}],
    items: [{id: 1, order_id: "order-1", product_id: "prod-1", product_name: "Semen Test", price: 1000, qty: 4, subtotal: 4000}]
  });
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);

  const response = await fetch(`${base}/api/orders/order-1/cancel`, {method: "PATCH", headers: {Cookie: cookie}});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.status, "cancelled");
  assert.deepEqual(pool.stockUpdates[0], [4, "prod-1"]);
  assert.ok(pool.orderUpdates.some(call =>
    call.sql === "UPDATE orders SET status = 'cancelled' WHERE id = ?" && call.params[0] === "order-1"
  ));

  // Pembatalan kedua ditolak dan tidak mengembalikan stok lagi.
  const second = await fetch(`${base}/api/orders/order-1/cancel`, {method: "PATCH", headers: {Cookie: cookie}});
  assert.equal(second.status, 400);
  assert.match((await second.json()).message, /dibatalkan/);
  assert.equal(pool.stockUpdates.length, 1);
});

test("GET /api/orders lazily cancels pending orders whose reservation expired", async t => {
  const expired = {
    ...pendingOrder, id: "order-expired", order_code: "CJ-9001",
    created_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  };
  const active = {
    ...pendingOrder, id: "order-active", order_code: "CJ-9002",
    created_at: new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
  };
  const pool = makePool({orders: [expired, active], items: []});
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);

  const response = await fetch(`${base}/api/orders`, {headers: {Cookie: cookie}});
  assert.equal(response.status, 200);
  const payload = await response.json();
  const byCode = new Map(payload.data.map(order => [order.order_code, order]));
  assert.equal(byCode.get("CJ-9001").status, "cancelled");
  assert.equal(byCode.get("CJ-9002").status, "pending");
  assert.ok(pool.calls.some(call => call.sql.includes("INTERVAL ? HOUR") && Number(call.params[0]) === 24));
});

test("confirm rejects a product in the trash while order history keeps readable product names", async t => {
  const trashedProduct = {...product, deleted_at: "2026-12-15T00:00:00.000Z"};
  const fallbackProduct = {id: "prod-2", name: "Produk Cadangan", price: 2000, stock_qty: 5, deleted_at: "2026-12-15T00:00:00.000Z"};
  const pool = makePool({
    products: [trashedProduct, fallbackProduct],
    orders: [{...pendingOrder, created_at: new Date().toISOString()}],
    items: [
      {id: 1, order_id: "order-1", product_id: "prod-1", product_name: "Semen Test", price: 1000, qty: 2, subtotal: 2000},
      {id: 2, order_id: "order-1", product_id: "prod-2", product_name: "", price: 2000, qty: 1, subtotal: 2000}
    ]
  });
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);

  // Riwayat tetap tampil: snapshot diutamakan, fallback products.name jika kosong.
  const list = await fetch(`${base}/api/orders`, {headers: {Cookie: cookie}});
  assert.equal(list.status, 200);
  const listPayload = await list.json();
  assert.deepEqual(listPayload.data[0].items.map(item => item.product_name), ["Semen Test", "Produk Cadangan"]);

  // Produk di Sampah tidak boleh dikonfirmasi.
  const response = await fetch(`${base}/api/orders/order-1/confirm`, {
    method: "POST",
    headers: {"Content-Type": "application/json", Cookie: cookie},
    body: JSON.stringify({items: [{product_id: "prod-1", product_name: "Semen Test", qty: 1}]})
  });
  assert.equal(response.status, 400);
  assert.match(
    (await response.json()).message,
    /Produk "Semen Test" sudah dihapus\/diarsipkan\. Hapus item tersebut dari pesanan terlebih dahulu sebelum konfirmasi\./
  );
  assert.equal(pool.stockUpdates.length, 0);
});

test("PUT /api/admin/featured-order menyimpan urutan featured_order", async t => {
  const pool = makePool({
    products: [
      {id: "prod-1", name: "Semen Test", price: 1000, stock_qty: 10, featured: 1, featured_order: 1},
      {id: "prod-2", name: "Besi Test", price: 2000, stock_qty: 5, featured: 1, featured_order: 2}
    ],
    orders: [],
    items: []
  });
  const {server, base} = await startApp(pool);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const {cookie} = await login(base);
  const headers = {"Content-Type": "application/json", Cookie: cookie};

  const response = await fetch(`${base}/api/admin/featured-order`, {
    method: "PUT",
    headers,
    body: JSON.stringify({order: ["prod-2", "prod-1"]})
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, [
    {id: "prod-2", featured_order: 1},
    {id: "prod-1", featured_order: 2}
  ]);
  assert.ok(pool.featuredOrderUpdates.some(call => call.sql.includes("featured_order = NULL")));
  assert.ok(pool.featuredOrderUpdates.some(call => call.params[0] === 1 && call.params[1] === "prod-2"));
  assert.ok(pool.featuredOrderUpdates.some(call => call.params[0] === 2 && call.params[1] === "prod-1"));

  const duplicate = await fetch(`${base}/api/admin/featured-order`, {
    method: "PUT",
    headers,
    body: JSON.stringify({order: ["prod-1", "prod-1"]})
  });
  assert.equal(duplicate.status, 400);
});
