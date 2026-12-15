import { auth, db } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  initInventaris,
  stopInventaris,
  formatRupiah,
  getStockStatus
} from "./inventaris.js";
import {
  initKulakan,
  stopKulakan
} from "./kulakan.js";
import {
  initPaket,
  stopPaket
} from "./paket.js";
import { 
  initKasbon, 
  stopKasbon 
} from "./kasbon.js";

if (window.lucide) lucide.createIcons();

const PAGE_META = {
  dashboard: {
    title: "Dashboard",
    subtitle: "Ringkasan aktivitas toko hari ini"
  },
  kulakan: {
    title: "Input Kulakan",
    subtitle: "Catat barang dan biaya checkout dari supplier"
  },
  paket: {
    title: "Tracking Paket",
    subtitle: "Pantau perjalanan semua paket kulakan hingga masuk inventaris"
  },
  inventaris: {
    title: "Inventaris",
    subtitle: "Kelola stok, foto produk, harga jual, dan riwayat terjual"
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
  purple: "bg-violet-600",
  teal: "bg-teal-600",
  orange: "bg-orange-500",
  pink: "bg-pink-500",
  rose: "bg-rose-600",
  emerald: "bg-emerald-600",
  amber: "bg-amber-500",
  indigo: "bg-indigo-600",
  slate: "bg-slate-700"
};

let unsubscribePaket = null;
let toastTimer = null;

// --- Floating Toast Pop-up ---
const toastPopup = document.getElementById("toast-popup");
const toastMessage = document.getElementById("toast-message");
const toastIconWrap = document.getElementById("toast-icon-wrap");

function showToast(message, type = "success") {
  if (toastTimer) clearTimeout(toastTimer);
  toastMessage.textContent = message;
  toastIconWrap.className = "w-8 h-8 rounded-xl flex items-center justify-center shrink-0";

  if (type === "error") {
    toastIconWrap.classList.add("bg-red-50", "text-red-600");
    toastIconWrap.innerHTML = `<i data-lucide="alert-circle" class="w-4 h-4"></i>`;
  } else {
    toastIconWrap.classList.add("bg-emerald-50", "text-emerald-600");
    toastIconWrap.innerHTML = `<i data-lucide="sparkles" class="w-4 h-4"></i>`;
  }

  toastPopup.classList.remove("hidden", "animate-pop-toast");
  void toastPopup.offsetWidth;
  toastPopup.classList.add("animate-pop-toast");
  if (window.lucide) lucide.createIcons();

  toastTimer = setTimeout(() => toastPopup.classList.add("hidden"), 3200);
}

document.getElementById("btn-close-toast").addEventListener("click", () => {
  if (toastTimer) clearTimeout(toastTimer);
  toastPopup.classList.add("hidden");
});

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

  document.getElementById("view-dashboard").classList.toggle("hidden", pageKey !== "dashboard");
  document.getElementById("view-kulakan").classList.toggle("hidden", pageKey !== "kulakan");
  document.getElementById("view-paket").classList.toggle("hidden", pageKey !== "paket");
  document.getElementById("view-inventaris").classList.toggle("hidden", pageKey !== "inventaris");
  document.getElementById("view-kasbon").classList.toggle("hidden", pageKey !== "kasbon");

  const isPlaceholder = !["dashboard", "kulakan", "paket", "inventaris", "kasbon"].includes(pageKey);
  document.getElementById("view-placeholder").classList.toggle("hidden", !isPlaceholder);
  if (isPlaceholder) {
    document.getElementById("placeholder-heading").textContent = `Halaman ${meta.title}`;
    document.getElementById("placeholder-desc").textContent = meta.subtitle;
  }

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
  if (window.lucide) lucide.createIcons();
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => setActivePage(btn.dataset.nav));
});

document.getElementById("btn-dash-to-inv").addEventListener("click", () => setActivePage("inventaris"));

setActivePage(localStorage.getItem("stokoku_last_page") || "dashboard");

// --- Sinkronisasi Ringkasan Dashboard dari Data Inventaris ---
function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function updateDashboardSummary({ products = [], sales = [] }) {
  const lowStockItems = products.filter((p) => p.stock <= p.minStock);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todaySales = sales.filter((s) => s.soldAt >= startOfToday.getTime());
  const todayRevenue = todaySales.reduce((sum, s) => sum + (Number(s.subtotal) || 0), 0);

  document.getElementById("dash-lowstock-count").textContent = String(lowStockItems.length);
  document.getElementById("dash-sales-today").textContent = formatRupiah(todayRevenue);
  document.getElementById("dash-sales-count").textContent = `${todaySales.length} transaksi hari ini`;
  document.getElementById("dash-total-items").textContent = String(products.length);

  const tbody = document.getElementById("dash-warning-tbody");
  if (lowStockItems.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="py-10 text-center text-xs text-slate-400">
          Semua stok barang dalam kondisi aman.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = lowStockItems
    .slice(0, 6)
    .map((p) => {
      const st = getStockStatus(p.stock, p.minStock);
      return `
        <tr class="hover:bg-slate-50/70 transition">
          <td class="py-3.5 px-6 font-bold text-slate-900">${escapeHtml(p.name)}</td>
          <td class="py-3.5 px-4 text-xs text-slate-500">${escapeHtml(p.category)}</td>
          <td class="py-3.5 px-4 font-bold ${st.text}">${p.stock} unit</td>
          <td class="py-3.5 px-4 text-xs text-slate-500">${p.minStock} unit</td>
          <td class="py-3.5 px-4">
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${st.badge}">${st.label}</span>
          </td>
          <td class="py-3.5 px-6 text-right">
            <button type="button" data-go-inv="1"
              class="px-3.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold transition">
              Kelola
            </button>
          </td>
        </tr>`;
    })
    .join("");

  tbody.querySelectorAll("[data-go-inv]").forEach((btn) =>
    btn.addEventListener("click", () => setActivePage("inventaris"))
  );
}

// --- Logout ---
document.getElementById("btn-logout").addEventListener("click", async () => {
  if (unsubscribePaket) unsubscribePaket();
  stopInventaris();
  stopKulakan();
  stopPaket();
  stopKasbon();
  localStorage.removeItem("stokoku_active_store");
  localStorage.removeItem("stokoku_active_store_name");
  await signOut(auth);
  window.location.href = "login.html";
});

// --- Listener Badge Paket ---
function listenIncomingPackages(uid, storeId) {
  if (unsubscribePaket) unsubscribePaket();
  if (!storeId) return;

  const paketRef = ref(db, `users/${uid}/storeData/${storeId}/orders`);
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
    const dashPaket = document.getElementById("dash-paket-count");
    badgeFull.textContent = pendingCount;
    badgeMini.textContent = pendingCount;
    if (dashPaket) dashPaket.textContent = pendingCount;
    badgeFull.classList.toggle("opacity-40", pendingCount === 0);
  });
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

    if (storeIds.length === 0) {
      window.location.href = "stores.html";
      return;
    }

    const savedLocalStore =
      localStorage.getItem("stokoku_active_store") ||
      localStorage.getItem(`stokoku_active_store_${user.uid}`);

    const activeStoreId =
      (savedLocalStore && storesMap[savedLocalStore] ? savedLocalStore : null) ||
      (userData?.profile?.activeStoreId && storesMap[userData.profile.activeStoreId] ? userData.profile.activeStoreId : null) ||
      storeIds[0];

    const activeStore = storesMap[activeStoreId];
    const storeName = activeStore.name || activeStore.nama || "Toko Utama";
    const storeColor = activeStore.color || activeStore.warna || "blue";

    localStorage.setItem("stokoku_active_store", activeStoreId);
    localStorage.setItem("stokoku_active_store_name", storeName);

    const username = userData?.profile?.username || user.displayName || user.email.split("@")[0];
    document.getElementById("topbar-user-name").textContent = username;
    document.getElementById("topbar-user-email").textContent = user.email;
    document.getElementById("user-avatar").textContent = username.charAt(0).toUpperCase();

    const storeIconBox = document.getElementById("store-card-icon");
    const storeMiniBtn = document.getElementById("btn-switch-store-mini");
    Object.values(STORE_THEME_BG).forEach((cls) => {
      storeIconBox.classList.remove(cls);
      storeMiniBtn.classList.remove(cls);
    });
    const themeBg = STORE_THEME_BG[storeColor] || STORE_THEME_BG.blue;
    storeIconBox.classList.add(themeBg);
    storeMiniBtn.classList.add(themeBg);

    document.getElementById("active-store-name").textContent = storeName;
    document.getElementById("store-mini-tooltip").textContent = `${storeName} — Ganti toko`;
    document.getElementById("dash-store-label").textContent = storeName;

    listenIncomingPackages(user.uid, activeStoreId);

    initInventaris({
      uid: user.uid,
      storeId: activeStoreId,
      showToast,
      onDataChange: updateDashboardSummary
    });

    initKulakan({
      uid: user.uid,
      storeId: activeStoreId,
      showToast
    });

    initPaket({
      uid: user.uid,
      storeId: activeStoreId,
      showToast,
      onNavigate: setActivePage
    });
    initKasbon({ 
      uid: user.uid, 
      storeId: activeStoreId, 
      showToast 
    });
  } catch (err) {
    console.error("Gagal memuat data pengguna:", err);
    showToast("Gagal membaca database Firebase. Cek koneksi atau Rules.", "error");
  }
});