const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {test} = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const sharp = require("sharp");

// Folder sementara DI LUAR proyek, dipakai sebelum modul upload dimuat.
const externalUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "cipta-upload-"));
process.env.UPLOAD_DIR = externalUploadDir;

const {createApp} = require("./app");

const ADMIN_PASSWORD = "test-password-only-for-tests";
const admin = {
  id: 1,
  username: "test-admin",
  password_hash: bcrypt.hashSync(ADMIN_PASSWORD, 4),
  display_name: "Test Admin",
  role: "admin"
};
const pool = {
  async execute(sql) {
    if (String(sql).includes("FROM admins")) return [[admin], []];
    return [[], []];
  }
};

test("UPLOAD_DIR eksternal dipakai untuk menyimpan dan menyajikan gambar", async t => {
  const app = createApp({
    pool,
    sessionStore: new session.MemoryStore(),
    env: {SESSION_SECRET: "test-session-secret-with-more-than-32-characters"}
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fs.rmSync(externalUploadDir, {recursive: true, force: true});
    delete process.env.UPLOAD_DIR;
  });

  const login = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "test-admin", password: ADMIN_PASSWORD})
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];

  const png = await sharp({
    create: {width: 2, height: 2, channels: 3, background: {r: 220, g: 30, b: 40}}
  }).png().toBuffer();
  const form = new FormData();
  form.append("photo", new Blob([png], {type: "image/png"}), "contoh.png");
  const uploaded = await fetch(`${base}/api/admin/upload`, {
    method: "POST",
    headers: {Cookie: cookie},
    body: form
  });
  assert.equal(uploaded.status, 201);
  const payload = await uploaded.json();
  const urlPath = payload.data.path;
  assert.match(urlPath, /^\/uploads\/products\/[0-9a-f-]+\.webp$/);

  // File benar-benar berada di folder eksternal, bukan di repo.
  const relativeParts = urlPath.replace(/^\/uploads\//, "").split("/");
  const absolutePath = path.join(externalUploadDir, ...relativeParts);
  assert.equal(fs.existsSync(absolutePath), true, `File tidak ada di ${absolutePath}`);

  // Dapat diakses lewat express.static dari UPLOAD_DIR eksternal.
  const served = await fetch(`${base}${urlPath}`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type") || "", /image\/webp/);
  assert.ok(Buffer.from(await served.arrayBuffer()).length > 0);
});
