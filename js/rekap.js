import { db } from "./firebase-config.js";
import {
  ref,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const ITEMS_PER_PAGE = 10;

const ICON_PALETTES = [
  "bg-blue-50 text-blue-600 border-blue-100",
  "bg-amber-50 text-amber-600 border-amber-100",
  "bg-emerald-50 text-emerald-600 border-emerald-100",
  "bg-violet-50 text-violet-600 border-violet-100",
  "bg-pink-50 text-pink-600 border-pink-100",
  "bg-teal-50 text-teal-600 border-teal-100"
];

let ctx = {
  uid: null,
  storeId: null,
  showToast: () => {}
};

let initializedEvents = false;
let unsubSales = null;
let allSales = [];

let activePreset = "month";
let customFrom = "";
let customTo = "";
let activePayFilter = "all";
let searchQuery = "";
let currentPage = 1;

let trendChart = null;

// --- Helpers ---
function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatRupiah(num = 0) {
  const n = Number(num) || 0;
  const prefix = n < 0 ? "-Rp " : "Rp ";
  return prefix + Math.round(Math.abs(n)).toLocaleString("id-ID");
}

function formatDateTime(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function toIsoLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatIsoReadable(iso) {
  if (!iso) return "-";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function getPaletteForItem(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % ICON_PALETTES.length;
  return ICON_PALETTES[Math.abs(hash) % ICON_PALETTES.length];
}

function normalizeSale(id, s = {}) {
  const qty = Math.max(0, Number(s.qty) || 0);
  const unitPrice = Math.max(0, Number(s.unitPrice) || 0);
  const subtotal = s.subtotal != null ? Number(s.subtotal) || 0 : qty * unitPrice;
  const totalCogs =
    s.totalCogs != null
      ? Math.max(0, Number(s.totalCogs) || 0)
      : Math.max(0, (Number(s.modalPerUnit) || 0) * qty);
  const profit = s.profit != null ? Number(s.profit) || 0 : subtotal - totalCogs;
  const paymentMethod = s.paymentMethod === "kasbon" ? "kasbon" : "tunai";

  const rawDp = paymentMethod === "kasbon" ? Math.max(0, Number(s.dpAmount) || 0) : subtotal;
  const rawRemaining =
    paymentMethod === "kasbon"
      ? Math.max(0, s.remainingKasbon != null ? Number(s.remainingKasbon) || 0 : subtotal - rawDp)
      : 0;
  const isLunas = paymentMethod !== "kasbon" || s.kasbonStatus === "lunas" || rawRemaining <= 0;
  const remainingKasbon = isLunas ? 0 : Math.min(subtotal, rawRemaining);
  const kasbonStatus = isLunas ? "lunas" : "belum_lunas";
  const paidAmount =
    paymentMethod === "kasbon"
      ? isLunas
        ? subtotal
        : Math.min(subtotal, Math.max(rawDp, subtotal - remainingKasbon))
      : subtotal;

  return {
    id,
    productId: s.productId || "",
    productName: (s.productName || "Barang").trim(),
    category: (s.category || "Lainnya").trim(),
    photoUrl: s.photoUrl || "",
    batchSupplier: (s.batchSupplier || "Stok Awal").trim(),
    qty,
    unitPrice,
    subtotal,
    totalCogs,
    profit,
    paymentMethod,
    customerName: (s.customerName || "").trim(),
    dpAmount: paidAmount,
    remainingKasbon,
    kasbonStatus,
    soldAt: Number(s.soldAt) || 0
  };
}

// --- Hitung Rentang Tanggal Aktif ---
function getActiveDateRange() {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  if (activePreset === "custom") {
    let startTs = null;
    let endTs = null;
    if (customFrom) {
      const [y, m, d] = customFrom.split("-").map(Number);
      startTs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    }
    if (customTo) {
      const [y, m, d] = customTo.split("-").map(Number);
      endTs = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
    }
    if (startTs && endTs && startTs > endTs) {
      [startTs, endTs] = [endTs, startTs];
    }

    let label = "Rentang Tanggal";
    if (customFrom && customTo) {
      label = `${formatIsoReadable(customFrom)} – ${formatIsoReadable(customTo)}`;
    } else if (customFrom) {
      label = `Mulai ${formatIsoReadable(customFrom)}`;
    } else if (customTo) {
      label = `Sampai ${formatIsoReadable(customTo)}`;
    }
    return { startTs, endTs, label };
  }

  if (activePreset === "today") {
    return {
      startTs: todayStart.getTime(),
      endTs: todayEnd.getTime(),
      label: `Hari Ini (${formatIsoReadable(toIsoLocalDate(now))})`
    };
  }

  if (activePreset === "7d") {
    const start = new Date(todayStart);
    start.setDate(start.getDate() - 6);
    return {
      startTs: start.getTime(),
      endTs: todayEnd.getTime(),
      label: "7 Hari Terakhir"
    };
  }

  if (activePreset === "month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const monthName = now.toLocaleDateString("id-ID", { month: "long", year: "numeric" });
    return {
      startTs: start.getTime(),
      endTs: todayEnd.getTime(),
      label: `Bulan ${monthName}`
    };
  }

  return { startTs: null, endTs: null, label: "Semua Waktu" };
}

function getPeriodSales() {
  const { startTs, endTs } = getActiveDateRange();
  return allSales.filter((s) => {
    if (startTs != null && s.soldAt < startTs) return false;
    if (endTs != null && s.soldAt > endTs) return false;
    return true;
  });
}

function getFilteredSales(periodSales) {
  const q = searchQuery.trim().toLowerCase();
  return periodSales.filter((s) => {
    if (activePayFilter === "tunai" && s.paymentMethod !== "tunai") return false;
    if (activePayFilter === "kasbon" && s.paymentMethod !== "kasbon") return false;
    if (!q) return true;
    return (
      s.productName.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.batchSupplier.toLowerCase().includes(q) ||
      s.customerName.toLowerCase().includes(q)
    );
  });
}

// --- Render Grafik Tren Omzet vs Profit ---
function renderTrendChart(salesData) {
  const container = document.getElementById("rekap-chart-container");
  const emptyEl = document.getElementById("rekap-chart-empty");
  const viewEl = document.getElementById("view-rekap");
  if (!container || !emptyEl) return;

  if (salesData.length === 0) {
    container.classList.add("hidden");
    emptyEl.classList.remove("hidden");
    if (trendChart) {
      trendChart.destroy();
      trendChart = null;
    }
    return;
  }

  container.classList.remove("hidden");
  emptyEl.classList.add("hidden");

  if (!window.ApexCharts || !viewEl || viewEl.classList.contains("hidden")) return;

  const dailyMap = new Map();
  salesData.forEach((s) => {
    const key = toIsoLocalDate(new Date(s.soldAt || Date.now()));
    const prev = dailyMap.get(key) || { omzet: 0, profit: 0 };
    prev.omzet += s.subtotal;
    prev.profit += s.profit;
    dailyMap.set(key, prev);
  });

  const sortedKeys = [...dailyMap.keys()].sort();
  const labels = sortedKeys.map((k) => {
    const [y, m, d] = k.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short"
    });
  });
  const omzetSeries = sortedKeys.map((k) => Math.round(dailyMap.get(k).omzet));
  const profitSeries = sortedKeys.map((k) => Math.round(dailyMap.get(k).profit));

  const chartType = sortedKeys.length <= 2 ? "bar" : "area";

  if (trendChart) {
    trendChart.destroy();
    trendChart = null;
  }

  const options = {
    chart: {
      type: chartType,
      height: 265,
      toolbar: { show: false },
      fontFamily: "inherit",
      animations: { enabled: true, speed: 450 }
    },
    series: [
      { name: "Omzet", data: omzetSeries },
      { name: "Profit Bersih", data: profitSeries }
    ],
    colors: ["#155DFC", "#10B981"],
    dataLabels: { enabled: false },
    stroke: {
      curve: "smooth",
      width: chartType === "bar" ? 0 : 2.6
    },
    plotOptions: {
      bar: {
        columnWidth: "42%",
        borderRadius: 6
      }
    },
    fill:
      chartType === "bar"
        ? { opacity: 0.92 }
        : {
            type: "gradient",
            gradient: {
              shadeIntensity: 1,
              opacityFrom: 0.28,
              opacityTo: 0.02,
              stops: [0, 95, 100]
            }
          },
    xaxis: {
      categories: labels,
      axisBorder: { show: false },
      axisTicks: { show: false },
      labels: {
        style: { colors: "#94A3B8", fontSize: "11px", fontWeight: 600 }
      }
    },
    yaxis: {
      labels: {
        style: { colors: "#94A3B8", fontSize: "11px", fontWeight: 600 },
        formatter: (val) => {
          if (Math.abs(val) >= 1_000_000) return `Rp ${(val / 1_000_000).toFixed(1)}jt`;
          if (Math.abs(val) >= 1_000) return `Rp ${Math.round(val / 1_000)}rb`;
          return `Rp ${Math.round(val)}`;
        }
      }
    },
    grid: {
      borderColor: "#F1F5F9",
      strokeDashArray: 4
    },
    legend: { show: false },
    tooltip: {
      y: {
        formatter: (val) => formatRupiah(val)
      }
    }
  };

  trendChart = new window.ApexCharts(container, options);
  trendChart.render();
}

// --- Render Top Produk Terlaris ---
function renderTopProducts(salesData) {
  const wrap = document.getElementById("rekap-top-products");
  if (!wrap) return;

  if (salesData.length === 0) {
    wrap.innerHTML = `
      <div class="py-12 px-4 text-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/60">
        <p class="text-xs font-bold text-slate-500">Belum ada produk terjual</p>
        <p class="text-[11px] text-slate-400 mt-1">Peringkat produk paling cuan akan muncul di sini.</p>
      </div>`;
    return;
  }

  const map = new Map();
  salesData.forEach((s) => {
    const key = s.productId || s.productName;
    const prev = map.get(key) || {
      name: s.productName,
      category: s.category,
      photoUrl: s.photoUrl,
      qty: 0,
      omzet: 0,
      profit: 0
    };
    prev.qty += s.qty;
    prev.omzet += s.subtotal;
    prev.profit += s.profit;
    if (!prev.photoUrl && s.photoUrl) prev.photoUrl = s.photoUrl;
    map.set(key, prev);
  });

  const topList = [...map.values()]
    .sort((a, b) => b.profit - a.profit || b.omzet - a.omzet)
    .slice(0, 5);

  const maxProfit = Math.max(1, ...topList.map((p) => Math.max(0, p.profit)));

  wrap.innerHTML = topList
    .map((p, idx) => {
      const palette = getPaletteForItem(p.name);
      const barPct = Math.max(8, Math.round((Math.max(0, p.profit) / maxProfit) * 100));
      return `
        <div class="p-3 rounded-2xl border border-slate-100 bg-slate-50/70 hover:bg-slate-50 transition space-y-2">
          <div class="flex items-center gap-3">
            <span class="w-6 h-6 rounded-lg ${
              idx === 0
                ? "bg-amber-100 text-amber-700"
                : "bg-slate-200/80 text-slate-600"
            } text-[11px] font-extrabold flex items-center justify-center shrink-0">
              #${idx + 1}
            </span>
            ${
              p.photoUrl
                ? `<img src="${p.photoUrl}" alt="${escapeHtml(p.name)}" class="w-9 h-9 rounded-xl object-cover border border-slate-200 shrink-0" />`
                : `<div class="w-9 h-9 rounded-xl border ${palette} flex items-center justify-center shrink-0">
                    <i data-lucide="package" class="w-4 h-4"></i>
                  </div>`
            }
            <div class="min-w-0 flex-1">
              <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(p.name)}</p>
              <p class="text-[11px] text-slate-400 truncate">${p.qty} unit · Omzet ${formatRupiah(p.omzet)}</p>
            </div>
            <div class="text-right shrink-0">
              <p class="text-xs font-extrabold ${p.profit >= 0 ? "text-emerald-600" : "text-rose-600"}">
                ${formatRupiah(p.profit)}
              </p>
              <p class="text-[10px] text-slate-400">profit</p>
            </div>
          </div>
          <div class="w-full h-1.5 rounded-full bg-slate-200/70 overflow-hidden">
            <div class="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500" style="width: ${barPct}%"></div>
          </div>
        </div>`;
    })
    .join("");

  if (window.lucide) lucide.createIcons();
}

// --- Render Keseluruhan Halaman Rekap ---
function renderRekap() {
  const { label } = getActiveDateRange();
  const periodLabelEl = document.getElementById("rekap-period-label");
  if (periodLabelEl) periodLabelEl.textContent = label;

  const periodSales = getPeriodSales();
  const tunaiPeriodCount = periodSales.filter((s) => s.paymentMethod === "tunai").length;
  const kasbonPeriodCount = periodSales.filter((s) => s.paymentMethod === "kasbon").length;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setTxt("rekap-pay-count-all", String(periodSales.length));
  setTxt("rekap-pay-count-tunai", String(tunaiPeriodCount));
  setTxt("rekap-pay-count-kasbon", String(kasbonPeriodCount));

  const filtered = getFilteredSales(periodSales);

  const totalOmzet = filtered.reduce((sum, s) => sum + s.subtotal, 0);
  const totalModal = filtered.reduce((sum, s) => sum + s.totalCogs, 0);
  const totalProfit = filtered.reduce((sum, s) => sum + s.profit, 0);
  const totalUnits = filtered.reduce((sum, s) => sum + s.qty, 0);
  const totalCashIn = filtered.reduce((sum, s) => sum + s.dpAmount, 0);
  const totalRemainingKasbon = filtered.reduce((sum, s) => sum + s.remainingKasbon, 0);

  const txCount = filtered.length;
  const marginPct = totalOmzet > 0 ? Math.round((totalProfit / totalOmzet) * 100) : 0;
  const avgModal = txCount > 0 ? Math.round(totalModal / txCount) : 0;
  const avgProfit = txCount > 0 ? Math.round(totalProfit / txCount) : 0;

  setTxt("rekap-kpi-omzet", formatRupiah(totalOmzet));
  setTxt("rekap-kpi-omzet-sub", `${txCount} transaksi · ${totalUnits.toLocaleString("id-ID")} unit terjual`);

  setTxt("rekap-kpi-modal", formatRupiah(totalModal));
  setTxt("rekap-kpi-modal-sub", `Rata² modal ${formatRupiah(avgModal)} / transaksi`);

  setTxt("rekap-kpi-profit", formatRupiah(totalProfit));
  setTxt("rekap-kpi-profit-sub", `Rata² ${formatRupiah(avgProfit)} / transaksi`);
  setTxt("rekap-kpi-margin-badge", `Margin ${marginPct}%`);

  setTxt("rekap-kpi-cash", formatRupiah(totalCashIn));
  setTxt(
    "rekap-kpi-kasbon-sub",
    totalRemainingKasbon > 0
      ? `Sisa piutang kasbon: ${formatRupiah(totalRemainingKasbon)}`
      : "Tidak ada piutang belum lunas"
  );

  setTxt("rekap-filtered-count", `${txCount} transaksi`);

  renderTrendChart(filtered);
  renderTopProducts(filtered);
  renderSalesHistoryTable(filtered);
}

function renderSalesHistoryTable(filtered) {
  const tbody = document.getElementById("rekap-tbody");
  const pagEl = document.getElementById("rekap-pagination");
  if (!tbody || !pagEl) return;

  if (filtered.length === 0) {
    pagEl.classList.add("hidden");
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="py-14 px-4 text-center">
          <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-2.5">
            <i data-lucide="receipt" class="w-6 h-6"></i>
          </div>
          <p class="text-sm font-bold text-slate-600">Tidak ada riwayat penjualan pada filter ini</p>
          <p class="text-xs text-slate-400 mt-1">Coba perluas rentang tanggal atau ubah kata kunci pencarian.</p>
        </td>
      </tr>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
  if (currentPage > totalPages) currentPage = totalPages;
  const startIdx = (currentPage - 1) * ITEMS_PER_PAGE;
  const pageItems = filtered.slice(startIdx, startIdx + ITEMS_PER_PAGE);

  if (filtered.length > ITEMS_PER_PAGE) {
    pagEl.classList.remove("hidden");
    const endIdx = Math.min(startIdx + ITEMS_PER_PAGE, filtered.length);
    document.getElementById("rekap-page-info").textContent =
      `Menampilkan ${startIdx + 1}–${endIdx} dari ${filtered.length} transaksi`;
    document.getElementById("rekap-page-badge").textContent = `${currentPage} / ${totalPages}`;
    document.getElementById("btn-rekap-prev").disabled = currentPage <= 1;
    document.getElementById("btn-rekap-next").disabled = currentPage >= totalPages;
  } else {
    pagEl.classList.add("hidden");
  }

  tbody.innerHTML = pageItems
    .map((s) => {
      const palette = getPaletteForItem(s.productName);
      const isKasbon = s.paymentMethod === "kasbon";
      const isKasbonLunas = isKasbon && (s.kasbonStatus === "lunas" || s.remainingKasbon <= 0);

      let payBadge = `
        <span class="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
          Tunai
        </span>`;

      if (isKasbon) {
        payBadge = isKasbonLunas
          ? `<div class="inline-flex flex-col items-start gap-0.5">
              <span class="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                Kasbon Lunas · ${escapeHtml(s.customerName || "Pelanggan")}
              </span>
            </div>`
          : `<div class="inline-flex flex-col items-start gap-0.5">
              <span class="px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold">
                Kasbon · ${escapeHtml(s.customerName || "Pelanggan")}
              </span>
              <span class="text-[10px] text-rose-600 font-semibold pl-1">
                Sisa ${formatRupiah(s.remainingKasbon)}
              </span>
            </div>`;
      }

      return `
        <tr class="hover:bg-slate-50/75 transition">
          <td class="py-3.5 pl-6 pr-3">
            <div class="flex items-center gap-3">
              ${
                s.photoUrl
                  ? `<img src="${s.photoUrl}" alt="${escapeHtml(s.productName)}" class="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0" />`
                  : `<div class="w-10 h-10 rounded-xl border ${palette} flex items-center justify-center shrink-0">
                      <i data-lucide="package" class="w-4 h-4"></i>
                    </div>`
              }
              <div class="min-w-0">
                <p class="font-bold text-slate-900 truncate max-w-[200px]">${escapeHtml(s.productName)}</p>
                <p class="text-[11px] text-slate-400 truncate max-w-[220px]">${escapeHtml(s.category)} · ${escapeHtml(s.batchSupplier)}</p>
              </div>
            </div>
          </td>
          <td class="py-3.5 px-3 font-bold text-slate-800 whitespace-nowrap">
            ${s.qty} unit
            <p class="text-[10px] font-medium text-slate-400">@ ${formatRupiah(s.unitPrice)}</p>
          </td>
          <td class="py-3.5 px-3 font-semibold text-slate-600 whitespace-nowrap">${formatRupiah(s.totalCogs)}</td>
          <td class="py-3.5 px-3 font-extrabold text-slate-900 whitespace-nowrap">${formatRupiah(s.subtotal)}</td>
          <td class="py-3.5 px-3 font-extrabold ${s.profit >= 0 ? "text-emerald-600" : "text-rose-600"} whitespace-nowrap">${formatRupiah(s.profit)}</td>
          <td class="py-3.5 px-3 whitespace-nowrap">${payBadge}</td>
          <td class="py-3.5 pl-3 pr-6 text-right text-xs text-slate-400 whitespace-nowrap">${formatDateTime(s.soldAt)}</td>
        </tr>`;
    })
    .join("");

  if (window.lucide) lucide.createIcons();
}

// --- Export Excel (.xlsx) & Fallback CSV (;) dengan Baris TOTAL + Nama Cabang ---
function exportFilteredCsv() {
  const periodSales = getPeriodSales();
  const filtered = getFilteredSales(periodSales);

  if (filtered.length === 0) {
    ctx.showToast("Tidak ada data penjualan untuk di-export.", "error");
    return;
  }

  const stamp = toIsoLocalDate(new Date());
  const rawStoreName = (localStorage.getItem("stokoku_active_store_name") || "StokoKu").trim();
  const storeSlug =
    rawStoreName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "stokoku";

  const totalQty = filtered.reduce((sum, s) => sum + s.qty, 0);
  const totalModal = filtered.reduce((sum, s) => sum + s.totalCogs, 0);
  const totalOmzet = filtered.reduce((sum, s) => sum + s.subtotal, 0);
  const totalProfit = filtered.reduce((sum, s) => sum + s.profit, 0);
  const totalPaid = filtered.reduce((sum, s) => sum + s.dpAmount, 0);
  const totalKasbon = filtered.reduce((sum, s) => sum + s.remainingKasbon, 0);
  const marginPct = totalOmzet > 0 ? Math.round((totalProfit / totalOmzet) * 100) : 0;

  if (window.XLSX) {
    const rowsData = filtered.map((s) => ({
      "Tanggal & Waktu": formatDateTime(s.soldAt),
      "Nama Barang": s.productName,
      "Kategori": s.category,
      "Batch FIFO": s.batchSupplier,
      "Qty": s.qty,
      "Harga Jual": s.unitPrice,
      "Modal FIFO (HPP)": s.totalCogs,
      "Omzet": s.subtotal,
      "Profit Bersih": s.profit,
      "Metode": s.paymentMethod === "kasbon" ? (s.kasbonStatus === "lunas" ? "Kasbon (Lunas)" : "Kasbon") : "Tunai",
      "Pelanggan Kasbon": s.customerName || "-",
      "Terbayar": s.dpAmount,
      "Sisa Kasbon": s.remainingKasbon
    }));

    rowsData.push({
      "Tanggal & Waktu": "TOTAL",
      "Nama Barang": `${filtered.length} transaksi (${rawStoreName})`,
      "Kategori": "",
      "Batch FIFO": "",
      "Qty": totalQty,
      "Harga Jual": "",
      "Modal FIFO (HPP)": totalModal,
      "Omzet": totalOmzet,
      "Profit Bersih": totalProfit,
      "Metode": `Margin ${marginPct}%`,
      "Pelanggan Kasbon": "",
      "Terbayar": totalPaid,
      "Sisa Kasbon": totalKasbon
    });

    const ws = window.XLSX.utils.json_to_sheet(rowsData);
    ws["!cols"] = [
      { wch: 20 }, { wch: 28 }, { wch: 15 }, { wch: 24 },
      { wch: 8 },  { wch: 14 }, { wch: 16 }, { wch: 14 },
      { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 14 }, { wch: 14 }
    ];

    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, "Rekap Finansial");
    window.XLSX.writeFile(wb, `rekap-finansial-${storeSlug}-${stamp}.xlsx`);

    ctx.showToast(`Laporan "${rawStoreName}" (${filtered.length} transaksi) berhasil diunduh!`, "success");
    return;
  }

  const headers = [
    "Tanggal & Waktu", "Nama Barang", "Kategori", "Batch FIFO",
    "Qty", "Harga Jual", "Modal FIFO (HPP)", "Omzet",
    "Profit Bersih", "Metode", "Pelanggan Kasbon", "Terbayar", "Sisa Kasbon"
  ];
  const escapeCsv = (val) =>
    typeof val === "number" ? String(val) : `"${String(val ?? "").replace(/"/g, '""')}"`;

  const rows = filtered.map((s) => [
    formatDateTime(s.soldAt), s.productName, s.category, s.batchSupplier,
    s.qty, s.unitPrice, s.totalCogs, s.subtotal, s.profit,
    s.paymentMethod === "kasbon" ? (s.kasbonStatus === "lunas" ? "Kasbon (Lunas)" : "Kasbon") : "Tunai",
    s.customerName || "-", s.dpAmount, s.remainingKasbon
  ]);

  rows.push([
    "TOTAL", `${filtered.length} transaksi (${rawStoreName})`, "", "",
    totalQty, "", totalModal, totalOmzet, totalProfit,
    `Margin ${marginPct}%`, "", totalPaid, totalKasbon
  ]);

  const csvContent = "\uFEFF" + [headers, ...rows].map((r) => r.map(escapeCsv).join(";")).join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rekap-finansial-${storeSlug}-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  ctx.showToast(`Laporan "${rawStoreName}" (${filtered.length} transaksi) berhasil diunduh (.csv)!`, "success");
}

// --- Update Styling Filter Preset & Metode ---
function updatePresetStyles() {
  document.querySelectorAll(".rekap-preset-btn").forEach((btn) => {
    const active = btn.dataset.rekapPreset === activePreset;
    btn.className = active
      ? "rekap-preset-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-brand-600 to-indigo-600 text-white shadow-sm shadow-brand-600/25 transition"
      : "rekap-preset-btn px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition";
  });
}

function updatePayFilterStyles() {
  document.querySelectorAll(".rekap-pay-filter-btn").forEach((btn) => {
    const key = btn.dataset.rekapPay;
    const active = key === activePayFilter;
    if (key === "all") {
      btn.className = active
        ? "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900 text-white inline-flex items-center gap-1.5 transition"
        : "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 inline-flex items-center gap-1.5 transition";
    } else if (key === "tunai") {
      btn.className = active
        ? "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white shadow-sm inline-flex items-center gap-1.5 transition"
        : "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 inline-flex items-center gap-1.5 transition";
    } else {
      btn.className = active
        ? "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 text-white shadow-sm inline-flex items-center gap-1.5 transition"
        : "rekap-pay-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 inline-flex items-center gap-1.5 transition";
    }
  });
}

function syncDateInputsFromPreset() {
  const fromEl = document.getElementById("rekap-date-from");
  const toEl = document.getElementById("rekap-date-to");
  if (!fromEl || !toEl) return;

  const now = new Date();
  if (activePreset === "today") {
    const iso = toIsoLocalDate(now);
    fromEl.value = iso;
    toEl.value = iso;
  } else if (activePreset === "7d") {
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    fromEl.value = toIsoLocalDate(start);
    toEl.value = toIsoLocalDate(now);
  } else if (activePreset === "month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    fromEl.value = toIsoLocalDate(start);
    toEl.value = toIsoLocalDate(now);
  } else if (activePreset === "all") {
    fromEl.value = "";
    toEl.value = "";
  }
}

// --- Bind Events ---
function bindEventsOnce() {
  if (initializedEvents) return;
  initializedEvents = true;

  const viewRekapEl = document.getElementById("view-rekap");
  if (viewRekapEl && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      if (!viewRekapEl.classList.contains("hidden")) {
        setTimeout(() => renderRekap(), 60);
      }
    });
    observer.observe(viewRekapEl, { attributes: true, attributeFilter: ["class"] });
  }

  document.querySelectorAll(".rekap-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activePreset = btn.dataset.rekapPreset || "month";
      customFrom = "";
      customTo = "";
      currentPage = 1;
      syncDateInputsFromPreset();
      updatePresetStyles();
      renderRekap();
    });
  });

  const fromEl = document.getElementById("rekap-date-from");
  const toEl = document.getElementById("rekap-date-to");

  const onCustomDateChange = () => {
    customFrom = fromEl?.value || "";
    customTo = toEl?.value || "";
    activePreset = customFrom || customTo ? "custom" : "all";
    currentPage = 1;
    updatePresetStyles();
    renderRekap();
  };

  fromEl?.addEventListener("change", onCustomDateChange);
  toEl?.addEventListener("change", onCustomDateChange);

  document.getElementById("btn-rekap-reset-date")?.addEventListener("click", () => {
    activePreset = "month";
    customFrom = "";
    customTo = "";
    activePayFilter = "all";
    searchQuery = "";
    currentPage = 1;
    const searchEl = document.getElementById("rekap-search");
    if (searchEl) searchEl.value = "";
    syncDateInputsFromPreset();
    updatePresetStyles();
    updatePayFilterStyles();
    renderRekap();
  });

  document.querySelectorAll(".rekap-pay-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activePayFilter = btn.dataset.rekapPay || "all";
      currentPage = 1;
      updatePayFilterStyles();
      renderRekap();
    });
  });

  document.getElementById("rekap-search")?.addEventListener("input", (e) => {
    searchQuery = e.target.value || "";
    currentPage = 1;
    renderRekap();
  });

  document.getElementById("btn-rekap-prev")?.addEventListener("click", () => {
    if (currentPage > 1) {
      currentPage--;
      renderRekap();
    }
  });
  document.getElementById("btn-rekap-next")?.addEventListener("click", () => {
    currentPage++;
    renderRekap();
  });

  document.getElementById("btn-rekap-export-csv")?.addEventListener("click", exportFilteredCsv);

  syncDateInputsFromPreset();
  updatePresetStyles();
  updatePayFilterStyles();
}

// --- Public Init ---
export function initRekap({ uid, storeId, showToast }) {
  ctx = {
    uid,
    storeId,
    showToast: showToast || (() => {})
  };

  bindEventsOnce();

  if (unsubSales) unsubSales();

  const salesRef = ref(db, `users/${uid}/storeData/${storeId}/sales`);
  unsubSales = onValue(salesRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    allSales = Object.entries(raw)
      .map(([id, s]) => normalizeSale(id, s))
      .sort((a, b) => b.soldAt - a.soldAt);

    renderRekap();
  });
}

export function stopRekap() {
  if (unsubSales) unsubSales();
  if (trendChart) {
    trendChart.destroy();
    trendChart = null;
  }
}