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
  getStockStatus,
  openProductDetailById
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
import {
  initRekap,
  stopRekap
} from "./rekap.js?v=5";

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

const ICON_PALETTES = [
  "bg-blue-50 text-blue-600 border-blue-100",
  "bg-amber-50 text-amber-600 border-amber-100",
  "bg-emerald-50 text-emerald-600 border-emerald-100",
  "bg-violet-50 text-violet-600 border-violet-100",
  "bg-pink-50 text-pink-600 border-pink-100",
  "bg-teal-50 text-teal-600 border-teal-100"
];

const WARNING_SEVERITY_ORDER = {
  habis: 0,
  kritis: 1,
  menipis: 2
};

let unsubscribePaket = null;
let toastTimer = null;
let pendingPaketCount = 0;

const dashboardState = {
  products: [],
  sales: [],
  warningFilter: "all"
};

function syncPaketBadges() {
  const isCollapsed = document.body.classList.contains("sidebar-collapsed");
  const badgeFull = document.getElementById("badge-paket");
  const badgeMini = document.getElementById("badge-paket-mini");

  if (badgeFull) {
    badgeFull.textContent = String(pendingPaketCount);
    badgeFull.classList.toggle("opacity-40", pendingPaketCount === 0);
  }
  if (badgeMini) {
    badgeMini.textContent = String(pendingPaketCount);
    const showMini = isCollapsed && pendingPaketCount > 0;
    badgeMini.style.setProperty("display", showMini ? "flex" : "none", "important");
  }
}

function getPaletteForItem(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % ICON_PALETTES.length;
  return ICON_PALETTES[Math.abs(hash) % ICON_PALETTES.length];
}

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

document.getElementById("btn-close-toast")?.addEventListener("click", () => {
  if (toastTimer) clearTimeout(toastTimer);
  toastPopup.classList.add("hidden");
});

// --- Sidebar Collapse / Extend (Desktop) ---
const btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
if (localStorage.getItem("stokoku_sidebar_collapsed") === "true") {
  document.body.classList.add("sidebar-collapsed");
}
syncPaketBadges();

btnToggleSidebar?.addEventListener("click", () => {
  const isNowCollapsed = document.body.classList.toggle("sidebar-collapsed");
  localStorage.setItem("stokoku_sidebar_collapsed", String(isNowCollapsed));
  syncPaketBadges();
});

// --- Mobile Drawer ---
const sidebarEl = document.getElementById("sidebar");
const backdropEl = document.getElementById("mobile-backdrop");

function openMobileSidebar() {
  sidebarEl?.classList.remove("-translate-x-full");
  backdropEl?.classList.remove("hidden");
}

function closeMobileSidebar() {
  sidebarEl?.classList.add("-translate-x-full");
  backdropEl?.classList.add("hidden");
}

document.getElementById("btn-open-mobile")?.addEventListener("click", openMobileSidebar);
document.getElementById("btn-close-mobile")?.addEventListener("click", closeMobileSidebar);
backdropEl?.addEventListener("click", closeMobileSidebar);

// --- Navigasi Halaman ---
function setActivePage(pageKey) {
  const meta = PAGE_META[pageKey] || PAGE_META.dashboard;
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-subtitle").textContent = meta.subtitle;

  document.getElementById("view-dashboard")?.classList.toggle("hidden", pageKey !== "dashboard");
  document.getElementById("view-kulakan")?.classList.toggle("hidden", pageKey !== "kulakan");
  document.getElementById("view-paket")?.classList.toggle("hidden", pageKey !== "paket");
  document.getElementById("view-inventaris")?.classList.toggle("hidden", pageKey !== "inventaris");
  document.getElementById("view-rekap")?.classList.toggle("hidden", pageKey !== "rekap");
  document.getElementById("view-kasbon")?.classList.toggle("hidden", pageKey !== "kasbon");

  const isPlaceholder = !["dashboard", "kulakan", "paket", "inventaris", "rekap", "kasbon"].includes(pageKey);
  document.getElementById("view-placeholder")?.classList.toggle("hidden", !isPlaceholder);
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

document.querySelectorAll("[data-dash-nav]").forEach((btn) => {
  btn.addEventListener("click", () => setActivePage(btn.dataset.dashNav));
});

document.getElementById("btn-dash-to-inv")?.addEventListener("click", () => setActivePage("inventaris"));

// --- Styling & Klik Filter Peringatan Stok ---
function updateWarningFilterStyles() {
  const activeKey = dashboardState.warningFilter;
  document.querySelectorAll(".dash-warn-filter-btn").forEach((btn) => {
    const key = btn.dataset.dashWarnFilter;
    const isActive = key === activeKey;
    const countBadge = btn.querySelector("[id^='dash-warn-count-']");

    if (key === "all") {
      btn.className = isActive
        ? "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-slate-800 to-slate-900 text-white shadow-sm inline-flex items-center gap-2 transition"
        : "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 inline-flex items-center gap-2 transition";
      if (countBadge) {
        countBadge.className = isActive
          ? "px-1.5 py-0.5 rounded-md bg-white/20 text-white text-[10px] font-extrabold"
          : "px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-extrabold";
      }
    } else if (key === "habis") {
      btn.className = isActive
        ? "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-slate-600 to-slate-700 text-white shadow-sm inline-flex items-center gap-2 transition"
        : "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200 hover:bg-slate-200/80 inline-flex items-center gap-2 transition";
      if (countBadge) {
        countBadge.className = isActive
          ? "px-1.5 py-0.5 rounded-md bg-white/20 text-white text-[10px] font-extrabold"
          : "px-1.5 py-0.5 rounded-md bg-white text-slate-600 text-[10px] font-extrabold";
      }
    } else if (key === "kritis") {
      btn.className = isActive
        ? "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-rose-600 to-red-500 text-white shadow-sm shadow-rose-500/25 inline-flex items-center gap-2 transition"
        : "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 inline-flex items-center gap-2 transition";
      if (countBadge) {
        countBadge.className = isActive
          ? "px-1.5 py-0.5 rounded-md bg-white/20 text-white text-[10px] font-extrabold"
          : "px-1.5 py-0.5 rounded-md bg-white text-rose-600 text-[10px] font-extrabold";
      }
    } else if (key === "menipis") {
      btn.className = isActive
        ? "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-sm shadow-amber-500/25 inline-flex items-center gap-2 transition"
        : "dash-warn-filter-btn px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 inline-flex items-center gap-2 transition";
      if (countBadge) {
        countBadge.className = isActive
          ? "px-1.5 py-0.5 rounded-md bg-white/20 text-white text-[10px] font-extrabold"
          : "px-1.5 py-0.5 rounded-md bg-white text-amber-700 text-[10px] font-extrabold";
      }
    }
  });
}

document.querySelectorAll(".dash-warn-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    dashboardState.warningFilter = btn.dataset.dashWarnFilter || "all";
    updateWarningFilterStyles();
    renderDashboardWarningList();
  });
});

setActivePage(localStorage.getItem("stokoku_last_page") || "dashboard");

// --- Sinkronisasi Ringkasan Dashboard & Daftar Peringatan Stok ---
function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getSortedWarningItems(products = []) {
  return products
    .map((p) => ({
      ...p,
      stockStatus: getStockStatus(p.stock, p.minStock)
    }))
    .filter((p) => p.stockStatus.key !== "aman")
    .sort((a, b) => {
      const rankA = WARNING_SEVERITY_ORDER[a.stockStatus.key] ?? 9;
      const rankB = WARNING_SEVERITY_ORDER[b.stockStatus.key] ?? 9;
      if (rankA !== rankB) return rankA - rankB;
      if (a.stock !== b.stock) return a.stock - b.stock;
      return a.name.localeCompare(b.name, "id");
    });
}

function triggerRestockShortcut(product) {
  setActivePage("kulakan");

  sessionStorage.setItem(
    "stokoku_restock_target",
    JSON.stringify({
      id: product.id,
      name: product.name,
      category: product.category,
      stock: product.stock,
      minStock: product.minStock,
      buyPrice: product.buyPrice || 0
    })
  );

  window.dispatchEvent(new CustomEvent("stokoku:restock", { detail: product }));

  const firstItemNameInput =
    document.querySelector("#view-kulakan input[data-item-name]") ||
    document.querySelector("#view-kulakan input[placeholder*='Nama barang' i]") ||
    document.querySelector("#view-kulakan input[placeholder*='Rantai' i]");

  if (firstItemNameInput && !firstItemNameInput.value.trim()) {
    firstItemNameInput.value = product.name;
    firstItemNameInput.dispatchEvent(new Event("input", { bubbles: true }));
    firstItemNameInput.focus();
  }

  showToast(`Siap restok "${product.name}" (sisa ${product.stock} unit) di Input Kulakan.`, "success");
}

function renderDashboardWarningList() {
  const listEl = document.getElementById("dash-warning-list");
  if (!listEl) return;

  const allWarnings = getSortedWarningItems(dashboardState.products);
  const habisCount = allWarnings.filter((p) => p.stockStatus.key === "habis").length;
  const kritisCount = allWarnings.filter((p) => p.stockStatus.key === "kritis").length;
  const menipisCount = allWarnings.filter((p) => p.stockStatus.key === "menipis").length;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt("dash-warn-count-all", allWarnings.length);
  setTxt("dash-warn-count-habis", habisCount);
  setTxt("dash-warn-count-kritis", kritisCount);
  setTxt("dash-warn-count-menipis", menipisCount);

  const badgeEl = document.getElementById("dash-warning-badge");
  if (badgeEl) {
    badgeEl.textContent = `${allWarnings.length} barang`;
    badgeEl.className =
      allWarnings.length > 0
        ? "px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-extrabold"
        : "px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-extrabold";
  }

  const filtered =
    dashboardState.warningFilter === "all"
      ? allWarnings
      : allWarnings.filter((p) => p.stockStatus.key === dashboardState.warningFilter);

  if (filtered.length === 0) {
    const emptyTitle =
      allWarnings.length === 0
        ? "Semua stok aman terkendali!"
        : `Tidak ada barang dengan status "${dashboardState.warningFilter}"`;
    const emptySub =
      allWarnings.length === 0
        ? "Belum ada barang yang mencapai batas minimum stok."
        : "Coba pilih tab filter lain untuk melihat daftar peringatan stok.";

    listEl.innerHTML = `
      <div class="py-12 px-4 text-center rounded-2xl bg-white border border-dashed border-slate-200">
        <div class="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-2.5">
          <i data-lucide="check-circle-2" class="w-6 h-6"></i>
        </div>
        <p class="text-sm font-extrabold text-slate-700">${escapeHtml(emptyTitle)}</p>
        <p class="text-xs text-slate-400 mt-1">${escapeHtml(emptySub)}</p>
      </div>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  listEl.innerHTML = "";

  filtered.slice(0, 10).forEach((p) => {
    const st = p.stockStatus;
    const palette = getPaletteForItem(p.name);
    const minRef = Math.max(1, Number(p.minStock) || 1);
    const pct = Math.min(100, Math.round(((Number(p.stock) || 0) / minRef) * 100));
    const deficit = Math.max(0, (Number(p.minStock) || 0) - (Number(p.stock) || 0));

    const barColor =
      st.key === "habis"
        ? "bg-slate-400"
        : st.key === "kritis"
          ? "bg-gradient-to-r from-rose-500 to-red-500"
          : "bg-gradient-to-r from-amber-400 to-orange-500";

    const card = document.createElement("div");
    card.className =
      "group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white hover:border-brand-300 hover:shadow-[0_10px_28px_-14px_rgba(21,93,252,0.28)] pl-5 pr-4 py-3.5 flex flex-col lg:flex-row lg:items-center gap-4 transition-all cursor-pointer";

    card.innerHTML = `
      <span class="absolute left-0 top-0 bottom-0 w-1.5 ${st.accent}"></span>

      <!-- Foto & Info Utama -->
      <div class="flex items-center gap-3.5 flex-1 min-w-0">
        <div class="relative w-14 h-14 rounded-2xl overflow-hidden shrink-0 border border-slate-200/90 shadow-2xs">
          ${
            p.photoUrl
              ? `<img src="${p.photoUrl}" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200" />`
              : `<div class="w-full h-full ${palette} flex items-center justify-center">
                  <i data-lucide="package" class="w-6 h-6"></i>
                </div>`
          }
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap">
            <h4 class="text-sm sm:text-[15px] font-extrabold text-slate-900 group-hover:text-brand-600 truncate transition">
              ${escapeHtml(p.name)}
            </h4>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${st.badge}">
              ${st.label}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-slate-500">
            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 font-semibold text-[11px]">
              <i data-lucide="tag" class="w-3 h-3 text-indigo-400"></i>
              ${escapeHtml(p.category)}
            </span>
            <span class="text-slate-300">•</span>
            <span class="text-[11px] font-semibold text-slate-500">Jual ${formatRupiah(p.sellPrice)}</span>
            <span class="hidden sm:inline text-slate-300">•</span>
            <span class="hidden sm:inline text-[11px] text-brand-600/80 font-semibold opacity-0 group-hover:opacity-100 transition">
              Klik untuk detail →
            </span>
          </div>
        </div>
      </div>

      <!-- Indikator Stok & Progres -->
      <div class="lg:w-[250px] shrink-0 pt-2.5 lg:pt-0 border-t lg:border-t-0 border-slate-100">
        <div class="flex items-baseline justify-between text-xs mb-1.5">
          <span class="font-extrabold ${st.text}">
            ${p.stock} <span class="text-[11px] font-medium text-slate-400">/ min ${p.minStock} unit</span>
          </span>
          <span class="text-[11px] font-bold ${st.key === "habis" ? "text-slate-500" : st.key === "kritis" ? "text-rose-600" : "text-amber-600"}">
            ${deficit > 0 ? `Kurang ${deficit}` : "Batas min"}
          </span>
        </div>
        <div class="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
          <div class="h-full rounded-full ${barColor} transition-all" style="width: ${Math.max(st.key === "habis" ? 4 : 8, pct)}%"></div>
        </div>
      </div>

      <!-- Tombol Aksi -->
      <div class="flex items-center justify-end gap-2 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100">
        <button type="button" data-dash-detail="${p.id}"
          class="h-9 px-3.5 rounded-xl bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 hover:border-indigo-600 text-xs font-bold inline-flex items-center gap-1.5 transition">
          <i data-lucide="eye" class="w-3.5 h-3.5"></i>
          <span>Detail</span>
        </button>

        <button type="button" data-dash-restock="${p.id}"
          class="h-9 px-4 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-700 hover:to-indigo-700 text-white text-xs font-bold shadow-sm shadow-brand-600/25 inline-flex items-center gap-1.5 transition">
          <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>
          <span>Restok</span>
        </button>
      </div>
    `;

    card.addEventListener("click", (e) => {
      if (e.target.closest("[data-dash-restock]")) return;
      openProductDetailById(p.id);
    });

    card.querySelector("[data-dash-detail]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openProductDetailById(p.id);
    });

    card.querySelector("[data-dash-restock]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerRestockShortcut(p);
    });

    listEl.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

function updateDashboardSummary({ products = [], sales = [] }) {
  dashboardState.products = products;
  dashboardState.sales = sales;

  const warningItems = getSortedWarningItems(products);
  const habisCount = warningItems.filter((p) => p.stockStatus.key === "habis").length;
  const kritisCount = warningItems.filter((p) => p.stockStatus.key === "kritis").length;
  const menipisCount = warningItems.filter((p) => p.stockStatus.key === "menipis").length;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todaySales = sales.filter((s) => s.soldAt >= startOfToday.getTime());
  const todayRevenue = todaySales.reduce((sum, s) => sum + (Number(s.subtotal) || 0), 0);
  const todayProfit = todaySales.reduce((sum, s) => sum + (Number(s.profit) || 0), 0);
  const totalUnits = products.reduce((sum, p) => sum + (Number(p.stock) || 0), 0);

  // KPI 1: Stok Menipis / Habis
  const elLowCount = document.getElementById("dash-lowstock-count");
  const elLowSub = document.getElementById("dash-lowstock-sub");
  if (elLowCount) elLowCount.textContent = String(warningItems.length);
  if (elLowSub) {
    elLowSub.textContent =
      warningItems.length === 0
        ? "Semua stok aman terkendali"
        : `${habisCount} habis · ${kritisCount} kritis · ${menipisCount} menipis`;
  }

  // KPI 2: Penjualan Hari Ini
  const elSalesToday = document.getElementById("dash-sales-today");
  const elSalesCount = document.getElementById("dash-sales-count");
  const elProfitToday = document.getElementById("dash-profit-today");
  if (elSalesToday) elSalesToday.textContent = formatRupiah(todayRevenue);
  if (elSalesCount) elSalesCount.textContent = `${todaySales.length} transaksi hari ini`;
  if (elProfitToday) elProfitToday.textContent = `Untung ${formatRupiah(todayProfit)}`;

  // KPI 4: Total Barang & Unit
  const elTotalItems = document.getElementById("dash-total-items");
  const elTotalUnitsSub = document.getElementById("dash-total-units-sub");
  if (elTotalItems) elTotalItems.textContent = String(products.length);
  if (elTotalUnitsSub) {
    elTotalUnitsSub.textContent = `${totalUnits.toLocaleString("id-ID")} total unit di gudang`;
  }

  updateWarningFilterStyles();
  renderDashboardWarningList();
}
["btn-switch-store", "btn-switch-store-mini"].forEach((id) => {
  document.getElementById(id)?.addEventListener("click", () => {
    localStorage.removeItem("stokoku_last_page");
  });
});

// --- Logout ---
document.getElementById("btn-logout")?.addEventListener("click", async () => {
  if (unsubscribePaket) unsubscribePaket();
  stopInventaris();
  stopKulakan();
  stopPaket();
  stopKasbon();
  stopRekap();
  localStorage.removeItem("stokoku_active_store");
  localStorage.removeItem("stokoku_active_store_name");
  localStorage.removeItem("stokoku_last_page");
  await signOut(auth);
  window.location.href = "login.html";
});

// --- Listener Badge Paket & KPI Paket Berjalan ---
function listenIncomingPackages(uid, storeId) {
  if (unsubscribePaket) unsubscribePaket();
  if (!storeId) return;

  const paketRef = ref(db, `users/${uid}/storeData/${storeId}/orders`);
  unsubscribePaket = onValue(paketRef, (snap) => {
    let prosesCount = 0;
    let dikirimCount = 0;

    if (snap.exists()) {
      Object.values(snap.val()).forEach((ord) => {
        if (!ord) return;
        const st = String(ord.status || "").toLowerCase();
        if (st === "proses" || st === "pending" || st === "dikemas") {
          prosesCount++;
        } else if (st === "dikirim" || st === "transit") {
          dikirimCount++;
        }
      });
    }

    pendingPaketCount = prosesCount + dikirimCount;
    syncPaketBadges();

    const dashPaket = document.getElementById("dash-paket-count");
    const dashPaketSub = document.getElementById("dash-paket-sub");
    if (dashPaket) dashPaket.textContent = String(pendingPaketCount);
    if (dashPaketSub) {
      dashPaketSub.textContent =
        pendingPaketCount === 0
          ? "Tidak ada paket aktif"
          : `${prosesCount} diproses · ${dikirimCount} dikirim`;
    }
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
      storeIconBox?.classList.remove(cls);
      storeMiniBtn?.classList.remove(cls);
    });
    const themeBg = STORE_THEME_BG[storeColor] || STORE_THEME_BG.blue;
    storeIconBox?.classList.add(themeBg);
    storeMiniBtn?.classList.add(themeBg);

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

    initRekap({
      uid: user.uid,
      storeId: activeStoreId,
      showToast
    });
  } catch (err) {
    console.error("Gagal memuat data pengguna:", err);
    showToast("Gagal membaca database Firebase. Cek koneksi atau Rules.", "error");
  }
});