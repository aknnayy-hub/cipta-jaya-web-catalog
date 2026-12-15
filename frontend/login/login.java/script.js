const passwordInput = document.querySelector("#password");
const passwordToggle = document.querySelector(".password-toggle");
const loginForm = document.querySelector(".login-form");
const submitButton = document.querySelector(".submit-button");

function getApiBase() {
  const defaultApiBase = ["http://127.0.0.1:3000", "http://localhost:3000"].includes(window.location.origin)
    ? ""
    : "http://127.0.0.1:3000";
  return (window.CIPTA_API_BASE || defaultApiBase).replace(/\/$/, "");
}

// Jika sesi admin masih aktif, Login Admin langsung membuka dashboard.
async function redirectIfAuthenticated() {
  try {
    const response = await fetch(`${getApiBase()}/api/admin/session`, {credentials: "include"});
    if (response.ok) {
      window.location.replace("../dashboard/dashboard.html");
    }
    // 401: biarkan form login tampil seperti biasa.
  } catch {
    // Server tidak dapat dihubungi: biarkan form login tampil.
  }
}

document.addEventListener("DOMContentLoaded", redirectIfAuthenticated);

passwordToggle.addEventListener("click", () => {
  const isVisible = passwordInput.type === "text";
  passwordInput.type = isVisible ? "password" : "text";
  passwordToggle.setAttribute("aria-pressed", String(!isVisible));
  passwordToggle.setAttribute(
    "aria-label",
    isVisible ? "Tampilkan kata sandi" : "Sembunyikan kata sandi",
  );
});

loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  const errorNode = document.querySelector("#loginError");
  errorNode.hidden = true;
  submitButton.disabled = true;
  submitButton.querySelector("span").textContent = "Memproses...";
  const originalLabel = "Masuk ke Dashboard";
  try {
    const apiBase = getApiBase();
    const response = await fetch(`${apiBase}/api/admin/login`, {
      method: "POST",
      credentials: "include",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        username: loginForm.elements.username.value.trim(),
        password: loginForm.elements.password.value,
        // Default false bila checkbox tidak ada (kompatibel mundur).
        rememberMe: Boolean(document.querySelector("#remember")?.checked)
      })
    });
    const rawText = await response.text();
    let payload = {};
    try {
      payload = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new Error(`Respons server tidak valid (HTTP ${response.status}). Pastikan membuka lewat http://127.0.0.1:3000`);
    }
    if (!response.ok) {
      const fallback = response.status === 429
        ? "Terlalu banyak percobaan login. Silakan coba lagi nanti."
        : "Login gagal. Periksa username dan kata sandi.";
      throw new Error(payload.message || fallback);
    }
    window.location.assign("../dashboard/dashboard.html");
  } catch (error) {
    errorNode.textContent = error.message || "Server tidak dapat dihubungi. Coba lagi.";
    errorNode.hidden = false;
    submitButton.disabled = false;
    submitButton.querySelector("span").textContent = originalLabel;
  }
});
