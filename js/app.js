import { auth, db, getStorePath } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

if (window.lucide) lucide.createIcons();

const PAGE_META = {
  dashboard: {
    title: "Dashboard",
    subtitle: "Ringkasan operasional dan status stok cabang aktif"
  },
  kulakan: {
    title: "Input Kulakan",
    subtitle: "Catat belanja barang multi-supplier beserta ongkir & biaya admin"
  },
  paket: {
    title: "Tracking Paket",
    subtitle: "Pantau status pengiriman paket kulakan hingga konfirmasi datang"
  },
  inventaris: {
    title: "Inventaris",
    subtitle: "Kelola master produk, stok minimum, dan lapisan batch FIFO"
  },
  rekap: {
    title: "Rekap Finansial",
    subtitle: "Riwayat penjualan, profit bersih, dan laporan periode"
  },
  kasbon: {
    title: "Buku Kasbon",
    subtitle: "Catatan piutang pelanggan, cicilan, dan status pelunasan"
  }
};

const STORE_THEME_BG = {
  blue: "bg-[#155DFC]",
  purple: "bg-purple-600",
  teal: "bg-teal-600",
  orange: "bg-orange-500"
};

let unsubscribePaket = null;

// --- Toast Helper ---
let toastTimer = null;
function showToast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

// --- Sidebar Collapse / Extend (Desktop) ---
const btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
if (localStorage.getItem("stokoku_sidebar_collapsed") === "true") {
  document.body.classList.add("sidebar-collapsed");
}

btnToggleSidebar.addEventListener("click", () => {
  const isNowCollapsed = document.body.classList.toggle("sidebar-collapsed");
  localStorage.setItem("stokoku_sidebar_collapsed", String(isNowCollapsed));
});

// --- Mobile Drawer ---
const sidebarEl = document.getElementById("sidebar");
const backdropEl = document.getElementById("mobile-backdrop");

function openMobileSidebar() {
  sidebarEl.classList.remove("-translate-x-full");
  backdropEl.classList.remove("hidden");
}

function closeMobileSidebar() {
  sidebarEl.classList.add("-translate-x-full");
  backdropEl.classList.add("hidden");
}

document.getElementById("btn-open-mobile").addEventListener("click", openMobileSidebar);
document.getElementById("btn-close-mobile").addEventListener("click", closeMobileSidebar);
backdropEl.addEventListener("click", closeMobileSidebar);

// --- Navigasi Halaman ---
function setActivePage(pageKey) {
  const meta = PAGE_META[pageKey] || PAGE_META.dashboard;
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-subtitle").textContent = meta.subtitle;
  document.getElementById("view-heading").textContent = `Halaman ${meta.title}`;

  document.querySelectorAll(".nav-item").forEach((btn) => {
    const isActive = btn.dataset.nav === pageKey;
    const indicator = btn.querySelector(".nav-indicator");

    if (isActive) {
      btn.classList.add("bg-brand-50", "text-brand-600", "font-semibold");
      btn.classList.remove("text-slate-600", "font-medium", "hover:bg-slate-50");
      if (indicator) indicator.classList.remove("hidden");
    } else {
      btn.classList.remove("bg-brand-50", "text-brand-600", "font-semibold");
      btn.classList.add("text-slate-600", "font-medium", "hover:bg-slate-50");
      if (indicator) indicator.classList.add("hidden");
    }
  });

  localStorage.setItem("stokoku_last_page", pageKey);
  closeMobileSidebar();
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => setActivePage(btn.dataset.nav));
});

setActivePage(localStorage.getItem("stokoku_last_page") || "dashboard");

// --- Tombol Ganti Toko (akan disambungkan ke pilih-toko.html di DEP-2) ---
function handleSwitchStore() {
  showToast("Halaman Pilih Toko & Tambah Cabang akan dihubungkan pada tiket DEP-2.");
}
document.getElementById("btn-switch-store").addEventListener("click", handleSwitchStore);
document.getElementById("btn-switch-store-mini").addEventListener("click", handleSwitchStore);

// --- Logout ---
document.getElementById("btn-logout").addEventListener("click", async () => {
  if (unsubscribePaket) unsubscribePaket();
  await signOut(auth);
  window.location.href = "login.html";
});

// --- Listener Badge Paket ---
function listenIncomingPackages(uid, storeId) {
  if (unsubscribePaket) unsubscribePaket();
  if (!storeId) return;

  const paketRef = ref(db, getStorePath(uid, storeId, "orders"));
  unsubscribePaket = onValue(paketRef, (snap) => {
    let pendingCount = 0;
    if (snap.exists()) {
      Object.values(snap.val()).forEach((ord) => {
        if (ord && (ord.status === "proses" || ord.status === "dikirim" || ord.status === "pending")) {
          pendingCount++;
        }
      });
    }
    const badgeFull = document.getElementById("badge-paket");
    const badgeMini = document.getElementById("badge-paket-mini");
    badgeFull.textContent = pendingCount;
    badgeMini.textContent = pendingCount;
    badgeFull.classList.toggle("opacity-40", pendingCount === 0);
  });
}

function setDbStatusConnected(connected) {
  const badge = document.getElementById("db-badge");
  const dot = document.getElementById("db-badge-dot");
  const text = document.getElementById("db-badge-text");
  if (connected) {
    badge.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200";
    dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-500";
    text.textContent = "Firebase Multi-Toko Terhubung";
  } else {
    badge.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-50 text-red-700 border border-red-200";
    dot.className = "w-1.5 h-1.5 rounded-full bg-red-500";
    text.textContent = "Gagal Memuat Database";
  }
}

// --- Auth Guard & Load Data Akun ---
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "login.html";
    return;
  }

  if (!user.emailVerified) {
    await signOut(auth);
    window.location.href = "login.html";
    return;
  }

  try {
    const userSnap = await get(ref(db, `users/${user.uid}`));
    const userData = userSnap.val() || {};
    const storesMap = userData.stores || {};
    const storeIds = Object.keys(storesMap);

    const savedLocalStore = localStorage.getItem(`stokoku_active_store_${user.uid}`);
    const activeStoreId =
      (savedLocalStore && storesMap[savedLocalStore] ? savedLocalStore : null) ||
      (userData?.profile?.activeStoreId && storesMap[userData.profile.activeStoreId] ? userData.profile.activeStoreId : null) ||
      storeIds[0] ||
      "";

    const activeStore = activeStoreId ? storesMap[activeStoreId] : null;
    const username = userData?.profile?.username || user.displayName || user.email.split("@")[0];

    
    document.getElementById("topbar-user-name").textContent = username;
    document.getElementById("topbar-user-email").textContent = user.email;
    document.getElementById("user-avatar").textContent = username.charAt(0).toUpperCase();
    document.getElementById("info-username").textContent = `@${username}`;

    const storeIconBox = document.getElementById("store-card-icon");
    const storeMiniBtn = document.getElementById("btn-switch-store-mini");
    Object.values(STORE_THEME_BG).forEach((cls) => {
      storeIconBox.classList.remove(cls);
      storeMiniBtn.classList.remove(cls);
    });

    if (activeStore) {
      const themeBg = STORE_THEME_BG[activeStore.warna] || STORE_THEME_BG.blue;
      storeIconBox.classList.add(themeBg);
      storeMiniBtn.classList.add(themeBg);
      document.getElementById("active-store-name").textContent = activeStore.nama;
      document.getElementById("store-mini-tooltip").textContent = `${activeStore.nama} — Ganti toko`;
      document.getElementById("info-store-name").textContent = activeStore.nama;
      document.getElementById("info-db-path").textContent = getStorePath(user.uid, activeStoreId);
      listenIncomingPackages(user.uid, activeStoreId);
    } else {
      storeIconBox.classList.add("bg-slate-400");
      storeMiniBtn.classList.add("bg-slate-400");
      document.getElementById("active-store-name").textContent = "Belum ada toko";
      document.getElementById("store-mini-tooltip").textContent = "Belum ada toko — Tambah toko";
      document.getElementById("info-store-name").textContent = "Belum ada cabang";
      document.getElementById("info-db-path").textContent = `users/${user.uid}/stores (kosong)`;
    }

    setDbStatusConnected(true);
  } catch (err) {
    console.error("Gagal memuat data pengguna:", err);
    setDbStatusConnected(false);
    showToast("Gagal membaca Firebase Realtime Database. Cek Rules di Console.");
  }
});