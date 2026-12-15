const assert = require("node:assert/strict");
const {test} = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const {createApp} = require("./app");

const ROOT_PASSWORD = "test-password-only-for-tests";
const SESSION_ENV = {SESSION_SECRET: "test-session-secret-with-more-than-32-characters"};

// Pool palsu yang menyimpan state admins & app_settings di memori.
function createAdminPool(admins) {
  const state = {
    admins: admins.map(admin => ({...admin})),
    settings: new Map([["reservation_hours", "24"]]),
    nextId: Math.max(...admins.map(admin => Number(admin.id))) + 1
  };

  return {
    state,
    async execute(sql, params = []) {
      const text = String(sql).replace(/\s+/g, " ").trim();

      if (text.startsWith("SELECT id, username, password_hash, display_name, role FROM admins WHERE username = ?")) {
        return [state.admins.filter(admin => admin.username === params[0]).slice(0, 1), []];
      }
      if (text.startsWith("SELECT id FROM admins WHERE username = ? AND id <> ?")) {
        return [state.admins
          .filter(admin => admin.username === params[0] && String(admin.id) !== String(params[1]))
          .slice(0, 1)
          .map(admin => ({id: admin.id})), []];
      }
      if (text.startsWith("SELECT id FROM admins WHERE username = ?")) {
        return [state.admins.filter(admin => admin.username === params[0]).slice(0, 1).map(admin => ({id: admin.id})), []];
      }
      if (text.startsWith("SELECT id, username, created_at FROM admins ORDER BY id")) {
        return [state.admins.map(admin => ({id: admin.id, username: admin.username, created_at: admin.created_at})), []];
      }
      if (text.startsWith("SELECT id, username, created_at FROM admins WHERE username = ?")) {
        return [state.admins
          .filter(admin => admin.username === params[0])
          .map(admin => ({id: admin.id, username: admin.username, created_at: admin.created_at})), []];
      }
      if (text.startsWith("SELECT id, username, created_at FROM admins WHERE id = ?")) {
        return [state.admins
          .filter(admin => String(admin.id) === String(params[0]))
          .map(admin => ({id: admin.id, username: admin.username, created_at: admin.created_at})), []];
      }
      if (text.startsWith("SELECT id FROM admins WHERE id = ?")) {
        return [state.admins.filter(admin => String(admin.id) === String(params[0])).map(admin => ({id: admin.id})), []];
      }
      if (text.startsWith("SELECT COUNT(*) AS total FROM admins")) {
        return [[{total: state.admins.length}], []];
      }
      if (text.startsWith("INSERT INTO admins")) {
        const admin = {
          id: state.nextId++,
          username: params[0],
          password_hash: params[1],
          display_name: params[2],
          role: "admin",
          created_at: new Date()
        };
        state.admins.push(admin);
        return [{affectedRows: 1, insertId: admin.id}, []];
      }
      if (text.startsWith("UPDATE admins SET")) {
        const id = params[params.length - 1];
        const admin = state.admins.find(row => String(row.id) === String(id));
        const assignments = text
          .slice("UPDATE admins SET ".length, text.indexOf(" WHERE id = ?"))
          .split(", ");
        assignments.forEach((assignment, index) => {
          admin[assignment.split(" = ")[0]] = params[index];
        });
        return [{affectedRows: admin ? 1 : 0}, []];
      }
      if (text.startsWith("DELETE FROM admins WHERE id = ?")) {
        const before = state.admins.length;
        state.admins = state.admins.filter(admin => String(admin.id) !== String(params[0]));
        return [{affectedRows: before - state.admins.length}, []];
      }
      if (text.startsWith("CREATE TABLE IF NOT EXISTS app_settings")) {
        return [{}, []];
      }
      if (text.startsWith("INSERT IGNORE INTO app_settings")) {
        if (!state.settings.has(params[0])) state.settings.set(params[0], params[1]);
        return [{}, []];
      }
      if (text.startsWith("SELECT setting_value FROM app_settings")) {
        return [state.settings.has(params[0]) ? [{setting_value: state.settings.get(params[0])}] : [], []];
      }
      if (text.startsWith("INSERT INTO app_settings")) {
        state.settings.set(params[0], params[1]);
        return [{}, []];
      }
      return [[], []];
    }
  };
}

async function startAdminApp() {
  const rootHash = await bcrypt.hash(ROOT_PASSWORD, 4);
  const staffHash = await bcrypt.hash("staff-password", 4);
  const pool = createAdminPool([
    {id: 1, username: "root", password_hash: rootHash, display_name: "Root", role: "admin", created_at: new Date("2026-01-01T00:00:00Z")},
    {id: 2, username: "staff", password_hash: staffHash, display_name: "Staff", role: "admin", created_at: new Date("2026-01-02T00:00:00Z")}
  ]);
  const app = createApp({pool, sessionStore: new session.MemoryStore(), env: SESSION_ENV});
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "root", password: ROOT_PASSWORD})
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  return {
    pool,
    base,
    cookie,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test("CRUD kredensial admin, hash bcrypt, dan proteksi penghapusan", async t => {
  const {pool, base, cookie, close} = await startAdminApp();
  t.after(close);
  const auth = {Cookie: cookie};
  const jsonAuth = {"Content-Type": "application/json", Cookie: cookie};

  // Wajib sesi admin.
  assert.equal((await fetch(`${base}/api/admin/users`)).status, 401);

  // Daftar admin tidak boleh membocorkan password_hash.
  const list = await fetch(`${base}/api/admin/users`, {headers: auth});
  assert.equal(list.status, 200);
  const listPayload = await list.json();
  assert.equal(listPayload.data.length, 2);
  for (const row of listPayload.data) {
    assert.deepEqual(Object.keys(row).sort(), ["created_at", "id", "username"]);
  }

  // Validasi username & password.
  const shortUsername = await fetch(`${base}/api/admin/users`, {
    method: "POST", headers: jsonAuth, body: JSON.stringify({username: "ab", password: "secret1"})
  });
  assert.equal(shortUsername.status, 400);
  const shortPassword = await fetch(`${base}/api/admin/users`, {
    method: "POST", headers: jsonAuth, body: JSON.stringify({username: "newadmin", password: "12345"})
  });
  assert.equal(shortPassword.status, 400);

  // Tambah admin: password disimpan sebagai hash bcrypt.
  const created = await fetch(`${base}/api/admin/users`, {
    method: "POST", headers: jsonAuth, body: JSON.stringify({username: "newadmin", password: "secret123"})
  });
  assert.equal(created.status, 201);
  const createdPayload = await created.json();
  assert.equal(createdPayload.data.username, "newadmin");
  const newAdmin = pool.state.admins.find(admin => admin.username === "newadmin");
  assert.notEqual(newAdmin.password_hash, "secret123");
  assert.equal(await bcrypt.compare("secret123", newAdmin.password_hash), true);

  // Username duplikat ditolak.
  const duplicate = await fetch(`${base}/api/admin/users`, {
    method: "POST", headers: jsonAuth, body: JSON.stringify({username: "newadmin", password: "secret123"})
  });
  assert.equal(duplicate.status, 400);

  // Edit username; password kosong -> hash lama dipertahankan.
  const oldHash = newAdmin.password_hash;
  const renamed = await fetch(`${base}/api/admin/users/${newAdmin.id}`, {
    method: "PUT", headers: jsonAuth, body: JSON.stringify({username: "renamed", password: ""})
  });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).data.username, "renamed");
  assert.equal(pool.state.admins.find(admin => admin.id === newAdmin.id).password_hash, oldHash);

  // Username milik admin lain ditolak saat edit.
  const duplicateEdit = await fetch(`${base}/api/admin/users/${newAdmin.id}`, {
    method: "PUT", headers: jsonAuth, body: JSON.stringify({username: "root"})
  });
  assert.equal(duplicateEdit.status, 400);

  // Edit password -> hash baru valid.
  const passwordEdit = await fetch(`${base}/api/admin/users/${newAdmin.id}`, {
    method: "PUT", headers: jsonAuth, body: JSON.stringify({password: "newsecret123"})
  });
  assert.equal(passwordEdit.status, 200);
  assert.equal(await bcrypt.compare("newsecret123", pool.state.admins.find(admin => admin.id === newAdmin.id).password_hash), true);

  // Tidak boleh menghapus akun sendiri saat masih ada admin lain.
  const selfDelete = await fetch(`${base}/api/admin/users/1`, {method: "DELETE", headers: auth});
  assert.equal(selfDelete.status, 400);
  assert.match((await selfDelete.json()).message, /sendiri/);

  // Hapus admin lain sampai tersisa satu.
  assert.equal((await fetch(`${base}/api/admin/users/2`, {method: "DELETE", headers: auth})).status, 200);
  assert.equal((await fetch(`${base}/api/admin/users/${newAdmin.id}`, {method: "DELETE", headers: auth})).status, 200);
  assert.equal(pool.state.admins.length, 1);

  // Admin terakhir tidak boleh dihapus.
  const lastDelete = await fetch(`${base}/api/admin/users/1`, {method: "DELETE", headers: auth});
  assert.equal(lastDelete.status, 400);
  assert.match((await lastDelete.json()).message, /terakhir/);
});

test("pengaturan reservation_hours dan featured_slots dapat dibaca, diubah, dan divalidasi", async t => {
  const {base, cookie, close} = await startAdminApp();
  t.after(close);
  const auth = {Cookie: cookie};
  const jsonAuth = {"Content-Type": "application/json", Cookie: cookie};

  const initial = await fetch(`${base}/api/admin/settings`, {headers: auth});
  assert.equal(initial.status, 200);
  const initialPayload = await initial.json();
  assert.equal(initialPayload.reservation_hours, 24);
  assert.equal(initialPayload.featured_slots, 4);

  const saved = await fetch(`${base}/api/admin/settings`, {
    method: "PUT", headers: jsonAuth, body: JSON.stringify({reservation_hours: 48, featured_slots: 8})
  });
  assert.equal(saved.status, 200);
  const savedPayload = await saved.json();
  assert.equal(savedPayload.reservation_hours, 48);
  assert.equal(savedPayload.featured_slots, 8);
  const reloaded = await (await fetch(`${base}/api/admin/settings`, {headers: auth})).json();
  assert.equal(reloaded.reservation_hours, 48);
  assert.equal(reloaded.featured_slots, 8);

  for (const invalid of [0, 169, 1.5, "abc", ""]) {
    const response = await fetch(`${base}/api/admin/settings`, {
      method: "PUT", headers: jsonAuth, body: JSON.stringify({reservation_hours: invalid})
    });
    assert.equal(response.status, 400, `reservation_hours ${JSON.stringify(invalid)} harus ditolak`);
  }

  // Hanya kelipatan 4 sampai 12 yang diterima.
  for (const invalid of [0, 3, 5, 13, 16, 1.5, "abc"]) {
    const response = await fetch(`${base}/api/admin/settings`, {
      method: "PUT", headers: jsonAuth, body: JSON.stringify({featured_slots: invalid})
    });
    assert.equal(response.status, 400, `featured_slots ${JSON.stringify(invalid)} harus ditolak`);
  }
  for (const valid of [4, 8, 12]) {
    const response = await fetch(`${base}/api/admin/settings`, {
      method: "PUT", headers: jsonAuth, body: JSON.stringify({featured_slots: valid})
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).featured_slots, valid);
  }
});
