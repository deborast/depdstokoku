import { auth, db } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  updateProfile,
  sendEmailVerification,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  set
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let isSubmitting = false;

const authAlert = document.getElementById("auth-alert");
const regisForm = document.getElementById("regis-form");
const inputUsername = document.getElementById("input-username");
const inputEmail = document.getElementById("input-email");
const inputPassword = document.getElementById("input-password");
const inputConfirm = document.getElementById("input-confirm");
const btnSubmit = document.getElementById("btn-submit");
const btnSubmitText = document.getElementById("btn-submit-text");
const togglePasswordBtn = document.getElementById("toggle-password");

function showAlert(message, type = "error") {
  authAlert.textContent = message;
  authAlert.className = "mb-5 px-3.5 py-2.5 rounded-xl text-xs font-medium border leading-relaxed";
  if (type === "success") {
    authAlert.classList.add("bg-emerald-50", "text-emerald-700", "border-emerald-200");
  } else {
    authAlert.classList.add("bg-red-50", "text-red-600", "border-red-200");
  }
}

function hideAlert() {
  authAlert.classList.add("hidden");
}

[inputUsername, inputEmail, inputPassword, inputConfirm].forEach((el) => {
  el.addEventListener("input", hideAlert);
});

function normalizeUsername(raw) {
  return raw.replace(/[\s\u200B-\u200D\uFEFF]/g, "").toLowerCase();
}

function toDbUsernameKey(username) {
  return username.replace(/\./g, "_dot_");
}

function mapFirebaseError(err) {
  const code = err?.code || "";
  if (err?.message?.includes("PERMISSION_DENIED") || code === "PERMISSION_DENIED") {
    return "Akses Realtime Database ditolak. Pastikan Rules Firebase sudah di-Publish.";
  }
  switch (code) {
    case "auth/email-already-in-use":
      return "Email sudah terdaftar. Silakan masuk atau gunakan email lain.";
    case "auth/weak-password":
      return "Password terlalu lemah (minimal 6 karakter).";
    case "auth/invalid-email":
      return "Format email tidak valid.";
    case "auth/operation-not-allowed":
      return "Login Email/Password belum diaktifkan di Firebase Authentication.";
    case "auth/unauthorized-continue-uri":
      return "Domain belum terdaftar di Authorized domains Firebase Authentication.";
    case "auth/too-many-requests":
      return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
    default:
      return `Gagal mendaftar (${code || err?.message || "error"}).`;
  }
}

togglePasswordBtn.addEventListener("click", () => {
  const isHidden = inputPassword.type === "password";
  inputPassword.type = isHidden ? "text" : "password";
  togglePasswordBtn.innerHTML = `<i data-lucide="${isHidden ? "eye-off" : "eye"}" class="w-4 h-4"></i>`;
  if (window.lucide) lucide.createIcons();
});

regisForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideAlert();

  const username = normalizeUsername(inputUsername.value);
  const email = inputEmail.value.trim();
  const password = inputPassword.value;

  if (!/^[a-z0-9._]{3,20}$/.test(username)) {
    showAlert("Username harus 3–20 karakter (huruf, angka, titik, atau underscore tanpa spasi).");
    return;
  }

  if (password !== inputConfirm.value) {
    showAlert("Konfirmasi password tidak cocok.");
    return;
  }

  isSubmitting = true;
  btnSubmit.disabled = true;
  btnSubmitText.textContent = "Mendaftarkan...";

  try {
    const userKey = toDbUsernameKey(username);
    const existingSnap = await get(ref(db, `usernames/${userKey}`));
    if (existingSnap.exists()) {
      throw { code: "custom/username-taken" };
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(cred.user, { displayName: username });

    await set(ref(db, `usernames/${userKey}`), {
      uid: cred.user.uid,
      username: username,
      email: email
    });

    await set(ref(db, `users/${cred.user.uid}/profile`), {
      uid: cred.user.uid,
      username: username,
      email: email,
      activeStoreId: "",
      createdAt: Date.now()
    });

    const actionCodeSettings = {
      url: new URL("login.html?verified=1", window.location.href).href
    };
    await sendEmailVerification(cred.user, actionCodeSettings);
    await signOut(auth);

    regisForm.reset();
    showAlert(
      `Akun berhasil dibuat! Link verifikasi telah dikirim ke ${email}. Cek inbox atau folder Spam, klik link verifikasi, lalu masuk lewat halaman Login.`,
      "success"
    );
  } catch (err) {
    console.error("Register error:", err);
    if (err?.code === "custom/username-taken") {
      showAlert("Username sudah digunakan. Pilih username lain.");
    } else {
      showAlert(mapFirebaseError(err));
    }
  } finally {
    isSubmitting = false;
    btnSubmit.disabled = false;
    btnSubmitText.textContent = "Daftar";
  }
});

onAuthStateChanged(auth, (user) => {
  if (user && user.emailVerified && !isSubmitting) {
    window.location.href = "stores.html";
  }
});