const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "checkout.js"), "utf8");

function loadCheckout({fetchImpl, whatsappNumber = "6281234567890"} = {}) {
  const calls = [];
  const storage = new Map();
  const window = {
    CIPTA_API_BASE: "http://127.0.0.1:3000",
    CIPTA_WHATSAPP_NUMBER: whatsappNumber,
    open(url, target, features) {
      calls.push({url, target, features});
      return null;
    }
  };
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); }
  };
  const context = {window, localStorage, fetch: fetchImpl, encodeURIComponent, console};
  vm.runInNewContext(source, context);
  return {checkout: window.CIPTACheckout, calls, storage};
}

test("createOrder posts cart items to POST /api/orders and returns order_code", async () => {
  const requests = [];
  const {checkout} = loadCheckout({
    fetchImpl: async (url, options) => {
      requests.push({url, options});
      return {
        ok: true,
        status: 201,
        async json() {
          return {data: {id: "order-1", order_code: "CJ-1024", status: "pending"}, order_code: "CJ-1024"};
        }
      };
    }
  });
  const order = await checkout.createOrder({
    customerName: "Budi",
    customerPhone: "0812",
    notes: "Antar pagi",
    items: [{product_id: "prod-1", qty: 2, price: 5000}]
  });
  assert.equal(order.order_code, "CJ-1024");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://127.0.0.1:3000/api/orders");
  assert.equal(requests[0].options.method, "POST");
  const body = JSON.parse(requests[0].options.body);
  assert.equal(body.customer_name, "Budi");
  assert.equal(body.customer_phone, "0812");
  assert.equal(body.notes, "Antar pagi");
  assert.deepEqual(body.items, [{product_id: "prod-1", qty: 2, price: 5000}]);
});

test("createOrder surfaces the backend error message and never invents an order_code", async () => {
  const {checkout} = loadCheckout({
    fetchImpl: async () => ({
      ok: false,
      status: 409,
      async json() { return {message: "Stok Semen Test tidak mencukupi."}; }
    })
  });
  await assert.rejects(
    checkout.createOrder({items: [{product_id: "prod-1", qty: 99, price: 1000}]}),
    /Stok Semen Test tidak mencukupi/
  );
  const missingCode = await (async () => {
    const {checkout: other} = loadCheckout({
      fetchImpl: async () => ({ok: true, status: 201, async json() { return {data: {id: "order-2"}}; }})
    });
    try {
      await other.createOrder({items: [{product_id: "prod-1", qty: 1, price: 1000}]});
      return false;
    } catch {
      return true;
    }
  })();
  assert.equal(missingCode, true);
});

test("WhatsApp message starts with the order code and openWhatsApp targets the store number", () => {
  const {checkout, calls} = loadCheckout({fetchImpl: async () => ({})});
  const message = checkout.buildMessage({
    orderCode: "CJ-1024",
    items: [{name: "Semen Test", qty: 2, unit: "sak", price: 5000}],
    total: 10000
  });
  const lines = message.split("\n");
  assert.equal(lines[0], "Kode Pesanan: CJ-1024");
  assert.ok(message.includes("- Semen Test (2 sak) — Rp 10.000"));
  assert.ok(message.includes("Total: Rp 10.000"));

  checkout.openWhatsApp(message);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/wa\.me\/6281234567890\?text=/);
  assert.equal(decodeURIComponent(calls[0].url.split("text=")[1]), message);
});

test("customerName reuses the name saved from the cart page", () => {
  const {checkout, storage} = loadCheckout({fetchImpl: async () => ({})});
  assert.equal(checkout.customerName(), "Pelanggan");
  checkout.rememberCustomerName("Ibu Maya");
  assert.equal(storage.get("cj_customer_name"), "Ibu Maya");
  assert.equal(checkout.customerName(), "Ibu Maya");
});
