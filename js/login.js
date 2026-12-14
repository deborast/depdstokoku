import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let isSubmitting = false;
let pendingVerifyCreds = null;

const authAlert = document.getElementById("auth-alert");
const loginForm = document.getElementById("login-form");
const inputUsername = document.getElementById("input-username");
const inputPassword = document.getElementById("input-password");
const inputRemember = document.getElementById("input-remember");
const btnSubmit = document.getElementById("btn-submit");
const btnSubmitText = document.getElementById("btn-submit-text");
const btnForgot = document.getElementById("btn-forgot");
const togglePasswordBtn = document.getElementById("toggle-password");

function showAlert(message, type = "error", withResendBtn = false) {
  authAlert.innerHTML = "";
  const textEl = document.createElement("p");
  textEl.textContent = message;
  authAlert.appendChild(textEl);

  if (withResendBtn) {
    const resendBtn = document.createElement("button");
    resendBtn.type = "button";
    resendBtn.textContent = "Kirim ulang email verifikasi";
    resendBtn.className = "mt-2 inline-block font-bold underline hover:opacity-80 focus:outline-none";
    resendBtn.addEventListener("click", handleResendVerification);
    authAlert.appendChild(resendBtn);
  }

  authAlert.className = "mb-5 px-3.5 py-2.5 rounded-xl text-xs font-medium border leading-relaxed";
  if (type === "success") {
    authAlert.classList.add("bg-emerald-50", "text-emerald-700", "border-emerald-200");
  } else if (type === "info") {
    authAlert.classList.add("bg-brand-50", "text-brand-700", "border-brand-100");
  } else if (type === "warning") {
    authAlert.classList.add("bg-amber-50", "text-amber-800", "border-amber-200");
  } else {
    authAlert.classList.add("bg-red-50", "text-red-600", "border-red-200");
  }
}

function hideAlert() {
  authAlert.classList.add("hidden");
}

// Tampilkan pesan sukses otomatis jika kembali dari link verifikasi email
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get("verified") === "1") {
  showAlert("Email berhasil diverifikasi! Silakan masuk dengan username dan password Anda.", "success");
  window.history.replaceState({}, document.title, "login.html");
}

[inputUsername, inputPassword].forEach((el) => {
  el.addEventListener("input", hideAlert);
});

function normalizeUsername(raw) {
  return raw.replace(/[\s\u200B-\u200D\uFEFF]/g, "").toLowerCase();
}

function toDbUsernameKey(username) {
  return username.replace(/\./g, "_dot_");
}

async function resolveEmailFromUsername(username) {
  const key = toDbUsernameKey(username);
  const snap = await get(ref(db, `usernames/${key}`));
  if (!snap.exists()) return null;
  return snap.val()?.email || null;
}

function mapFirebaseError(err) {
  const code = err?.code || "";
  if (err?.message?.includes("PERMISSION_DENIED") || code === "PERMISSION_DENIED") {
    return "Akses Realtime Database ditolak. Pastikan Rules Firebase sudah di-Publish.";
  }
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Username atau password tidak sesuai.";
    case "auth/operation-not-allowed":
      return "Login Email/Password belum diaktifkan di Firebase Authentication.";
    case "auth/unauthorized-continue-uri":
      return "Domain belum terdaftar di Authorized domains Firebase Authentication.";
    case "auth/too-many-requests":
      return "Terlalu banyak permintaan. Tunggu beberapa menit lalu coba lagi.";
    default:
      return `Gagal masuk (${code || err?.message || "error"}).`;
  }
}

async function handleResendVerification() {
  if (!pendingVerifyCreds) return;
  isSubmitting = true;
  try {
    const cred = await signInWithEmailAndPassword(
      auth,
      pendingVerifyCreds.email,
      pendingVerifyCreds.password
    );
    const actionCodeSettings = {
      url: new URL("login.html?verified=1", window.location.href).href
    };
    await sendEmailVerification(cred.user, actionCodeSettings);
    await signOut(auth);
    showAlert(
      `Email verifikasi baru telah dikirim ke ${pendingVerifyCreds.email}. Cek inbox atau folder Spam Anda.`,
      "success"
    );
  } catch (err) {
    console.error("Resend verification error:", err);
    showAlert(mapFirebaseError(err));
  } finally {
    isSubmitting = false;
  }
}

togglePasswordBtn.addEventListener("click", () => {
  const isHidden = inputPassword.type === "password";
  inputPassword.type = isHidden ? "text" : "password";
  togglePasswordBtn.innerHTML = `<i data-lucide="${isHidden ? "eye-off" : "eye"}" class="w-4 h-4"></i>`;
  if (window.lucide) lucide.createIcons();
});

btnForgot.addEventListener("click", async () => {
  const username = normalizeUsername(inputUsername.value);
  if (!username) {
    showAlert("Masukkan username Anda terlebih dahulu, lalu klik Lupa password?.", "info");
    inputUsername.focus();
    return;
  }

  try {
    const email = await resolveEmailFromUsername(username);
    if (!email) {
      showAlert("Username tidak ditemukan.");
      return;
    }
    await sendPasswordResetEmail(auth, email);
    showAlert(`Link reset password telah dikirim ke email akun "${username}".`, "success");
  } catch (err) {
    console.error("Reset password error:", err);
    showAlert(mapFirebaseError(err));
  }
});

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideAlert();
  pendingVerifyCreds = null;

  const username = normalizeUsername(inputUsername.value);
  const password = inputPassword.value;

  if (!username) {
    showAlert("Username wajib diisi.");
    return;
  }

  isSubmitting = true;
  btnSubmit.disabled = true;
  btnSubmitText.textContent = "Memverifikasi...";

  try {
    const persistence = inputRemember.checked
      ? browserLocalPersistence
      : browserSessionPersistence;
    await setPersistence(auth, persistence);

    const registeredEmail = await resolveEmailFromUsername(username);
    if (!registeredEmail) {
      throw { code: "custom/username-not-found" };
    }

    const cred = await signInWithEmailAndPassword(auth, registeredEmail, password);
    await cred.user.reload();

    if (!cred.user.emailVerified) {
      pendingVerifyCreds = { email: registeredEmail, password };
      await signOut(auth);
      showAlert(
        `Email (${registeredEmail}) belum diverifikasi. Cek inbox atau folder Spam Anda terlebih dahulu.`,
        "warning",
        true
      );
      isSubmitting = false;
      btnSubmit.disabled = false;
      btnSubmitText.textContent = "Masuk";
      return;
    }

    showAlert("Berhasil masuk! Mengalihkan...", "success");
    window.location.href = "stores.html";
  } catch (err) {
    console.error("Login error:", err);
    if (err?.code === "custom/username-not-found") {
      showAlert("Username belum terdaftar.");
    } else {
      showAlert(mapFirebaseError(err));
    }
    isSubmitting = false;
    btnSubmit.disabled = false;
    btnSubmitText.textContent = "Masuk";
  }
});

onAuthStateChanged(auth, (user) => {
  if (user && user.emailVerified && !isSubmitting) {
    window.location.href = "app.html";
  }
});