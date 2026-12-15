const assert = require("node:assert/strict");
const {test} = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const {createApp} = require("./app");

const ADMIN_PASSWORD = "secret-password";
const SESSION_ENV = {SESSION_SECRET: "test-session-secret-with-more-than-32-characters"};
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

function createAuthPool(admin) {
  return {
    async execute(sql) {
      if (String(sql).includes("FROM admins")) return [[admin], []];
      return [[], []];
    }
  };
}

async function startAuthApp() {
  const admin = {
    id: 1,
    username: "admin",
    password_hash: await bcrypt.hash(ADMIN_PASSWORD, 4),
    display_name: "Admin Uji",
    role: "admin"
  };
  const store = new session.MemoryStore();
  const app = createApp({pool: createAuthPool(admin), sessionStore: store, env: SESSION_ENV});
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

function login(base, {password = ADMIN_PASSWORD, rememberMe = false, headers = {}} = {}) {
  return fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json", ...headers},
    body: JSON.stringify({username: "admin", password, rememberMe})
  });
}

function sessionIdFromCookie(setCookie) {
  const value = decodeURIComponent(setCookie.split(";")[0].split("=").slice(1).join("="));
  return value.replace(/^s:/, "").split(".")[0];
}

test("cookie login HttpOnly, SameSite=Strict, Max-Age, dan Secure saat X-Forwarded-Proto https", async t => {
  const {base, close} = await startAuthApp();
  t.after(close);

  const httpLogin = await login(base);
  assert.equal(httpLogin.status, 200);
  const httpCookie = httpLogin.headers.get("set-cookie");
  assert.match(httpCookie, /HttpOnly/i);
  assert.match(httpCookie, /SameSite=Strict/i);
  assert.match(httpCookie, /Max-Age=\d+/i);
  assert.doesNotMatch(httpCookie, /;\s*Secure/i);
  // Token sesi: 64 karakter hex dari crypto.randomBytes(32).
  assert.match(sessionIdFromCookie(httpCookie), /^[0-9a-f]{64}$/);

  const httpsLogin = await login(base, {headers: {"X-Forwarded-Proto": "https"}});
  assert.equal(httpsLogin.status, 200);
  assert.match(httpsLogin.headers.get("set-cookie"), /;\s*Secure/i);

  const remembered = await login(base, {rememberMe: true});
  const maxAge = Number(/Max-Age=(\d+)/i.exec(remembered.headers.get("set-cookie"))?.[1]);
  assert.ok(maxAge >= 7 * 24 * 60 * 60 - 5, `Max-Age rememberMe tidak 7 hari: ${maxAge}`);
});

test("sliding expiration memperpanjang sesi dan mengirim ulang Set-Cookie", async t => {
  const {base, store, close} = await startAuthApp();
  t.after(close);

  const loginResponse = await login(base);
  const setCookie = loginResponse.headers.get("set-cookie");
  const cookie = setCookie.split(";")[0];
  const sid = sessionIdFromCookie(setCookie);
  assert.ok(store.sessions[sid], "sesi harus tersimpan di MemoryStore");

  // Persempit expiry agar perpanjangan mudah diamati.
  const before = JSON.parse(store.sessions[sid]);
  before.expiresAt = Date.now() + 60_000;
  store.sessions[sid] = JSON.stringify(before);

  const me = await fetch(`${base}/api/admin/me`, {headers: {Cookie: cookie}});
  assert.equal(me.status, 200);
  const after = JSON.parse(store.sessions[sid]);
  assert.ok(after.expiresAt > before.expiresAt + 1000, "expiresAt harus diperpanjang");
  assert.equal(after.timeoutMs, EIGHT_HOURS_MS);
  assert.match(me.headers.get("set-cookie") || "", /Max-Age=/i);
});

test("rate limiter memblokir percobaan ke-6 dan reset setelah login sukses", async t => {
  const {base, close} = await startAuthApp();
  t.after(close);
  const attempt = (password, ip) => login(base, {password, headers: {"CF-Connecting-IP": ip}});

  const ip = "203.0.113.10";
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await attempt("password-salah", ip)).status, 401);
  }
  const blocked = await attempt("password-salah", ip);
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).message, /15 menit/);

  // Login sukses mereset penghitung gagal untuk IP tersebut.
  const otherIp = "203.0.113.11";
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await attempt("password-salah", otherIp)).status, 401);
  }
  assert.equal((await attempt(ADMIN_PASSWORD, otherIp)).status, 200);
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await attempt("password-salah", otherIp)).status, 401);
  }
  assert.equal((await attempt("password-salah", otherIp)).status, 429);
});
