import { db } from "./firebase-config.js";
import {
  ref,
  push,
  set,
  update,
  remove,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const VIA_OPTIONS = [
  "Shopee",
  "Tokopedia",
  "TikTok Shop",
  "Lazada",
  "Blibli",
  "Grosir Offline",
  "WhatsApp / Langsung",
  "Lainnya"
];

const PLATFORM_STYLES = {
  Shopee: "bg-orange-50 text-orange-700 border-orange-200",
  Tokopedia: "bg-emerald-50 text-emerald-700 border-emerald-200",
  "TikTok Shop": "bg-slate-900 text-cyan-300 border-slate-800",
  Lazada: "bg-indigo-50 text-indigo-700 border-indigo-200",
  Blibli: "bg-sky-50 text-sky-700 border-sky-200",
  "Grosir Offline": "bg-amber-50 text-amber-800 border-amber-200",
  "WhatsApp / Langsung": "bg-green-50 text-green-700 border-green-200",
  Lainnya: "bg-slate-100 text-slate-600 border-slate-200"
};

let ctx = {
  uid: null,
  storeId: null,
  showToast: () => {},
  onNavigate: () => {}
};

let initializedEvents = false;
let unsubOrders = null;
let unsubCheckouts = null;
let unsubProducts = null;

let ordersMap = {};
let checkoutsMap = {};
let productsList = [];

let activeStatusFilter = "all";
let searchQuery = "";

const collapsedDates = new Set();
const expandedTrxIds = new Set();
const touchedTrxIds = new Set();
const selectedTrxIds = new Set();

let radialChart = null;
let editState = null;
let editSeq = 1;
let currentArriveContext = null;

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

function formatTimeWib(ts) {
  if (!ts) return "--:-- WIB";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm} WIB`;
}

function formatDateFullIndo(isoDate) {
  if (!isoDate) return "Tanpa Tanggal";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return d.toLocaleDateString("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

function formatDateShort(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getOrderStatusBucket(status) {
  if (status === "selesai") return "done";
  if (status === "dibatalkan") return "canceled";
  return "pending";
}

function getPlatformBadgeClass(via) {
  return PLATFORM_STYLES[via] || PLATFORM_STYLES.Lainnya;
}

function normalizeItemsArray(items) {
  if (Array.isArray(items)) return items;
  if (items && typeof items === "object") return Object.values(items);
  return [];
}

function normalizeExistingBatches(product, fallbackTime) {
  let list = [];
  if (Array.isArray(product.batches) && product.batches.length > 0) {
    list = product.batches;
  } else if (product.batches && typeof product.batches === "object") {
    list = Object.values(product.batches);
  } else if ((Number(product.stock) || 0) > 0) {
    list = [
      {
        batchId: `init_${product.id}`,
        supplier: "Stok Awal",
        modalPerUnit: Number(product.buyPrice) || 0,
        qtyInitial: Number(product.stock) || 0,
        qtyRemaining: Number(product.stock) || 0,
        source: "Stok Awal",
        createdAt: product.createdAt || fallbackTime - 1000
      }
    ];
  }

  return list
    .map((b, idx) => {
      const qtyRemaining = Math.max(0, Number(b.qtyRemaining) || 0);
      const qtyInitial = Math.max(qtyRemaining, Number(b.qtyInitial) || qtyRemaining);
      return {
        batchId: b.batchId || `batch_${idx}_${b.createdAt || fallbackTime}`,
        supplier: (b.supplier || "Stok Awal").trim(),
        modalPerUnit: Math.max(0, Number(b.modalPerUnit) || 0),
        qtyInitial,
        qtyRemaining,
        source: b.source || "Kulakan Supplier",
        orderId: b.orderId || "",
        createdAt: Number(b.createdAt) || fallbackTime - 1000
      };
    })
    .filter((b) => b.qtyRemaining > 0)
    .sort((a, b) => a.createdAt - b.createdAt);
}

// --- Engine Kalkulasi Modal/Unit (Ongkir Rata Qty Toko + Admin Rata All Active Qty Checkout) ---
function getOrderCostContext(order) {
  const items = normalizeItemsArray(order.items);
  const orderQty = items.reduce((sum, it) => sum + Math.max(0, Number(it.qty) || 0), 0);
  const shippingCost = Math.max(0, Number(order.shippingCost) || 0);
  const isDone = getOrderStatusBucket(order.status) === "done";
  const isCanceled = getOrderStatusBucket(order.status) === "canceled";

  // Jika sudah selesai dan punya nilai terkunci saat konfirmasi, pakai nilai historis tersebut
  if (isDone && order.lockedModalCalc) {
    return {
      orderQty,
      shippingCost,
      shippingPerUnitExact: Number(order.lockedModalCalc.shippingPerUnitExact) || 0,
      shippingPerUnit: Math.round(Number(order.lockedModalCalc.shippingPerUnit) || 0),
      allocatedAdminFee: Math.round(Number(order.lockedModalCalc.allocatedAdminFee) || 0),
      adminPerUnitExact: Number(order.lockedModalCalc.adminPerUnitExact) || 0,
      adminPerUnit: Math.round(Number(order.lockedModalCalc.adminPerUnit) || 0),
      totalActiveUnitsCheckout: Number(order.lockedModalCalc.totalActiveUnitsCheckout) || orderQty
    };
  }

  const shippingPerUnitExact = orderQty > 0 ? shippingCost / orderQty : 0;
  let adminPerUnitExact = 0;
  let allocatedAdminFee = 0;
  let totalActiveUnitsCheckout = orderQty;

  if (!isCanceled) {
    if (order.checkoutId && checkoutsMap[order.checkoutId]) {
      const ck = checkoutsMap[order.checkoutId];
      const checkoutAdminFee = Math.max(0, Number(ck.adminFee) || 0);
      const siblingOrders = Object.values(ordersMap).filter(
        (o) => o && o.checkoutId === order.checkoutId && getOrderStatusBucket(o.status) !== "canceled"
      );
      totalActiveUnitsCheckout = siblingOrders.reduce((sum, o) => {
        const oItems = normalizeItemsArray(o.items);
        return sum + oItems.reduce((s, it) => s + Math.max(0, Number(it.qty) || 0), 0);
      }, 0);

      if (checkoutAdminFee > 0 && totalActiveUnitsCheckout > 0) {
        adminPerUnitExact = checkoutAdminFee / totalActiveUnitsCheckout;
        allocatedAdminFee = Math.round(adminPerUnitExact * orderQty);
      }
    } else if (order.adminPerUnit !== undefined && order.adminPerUnit !== null) {
      adminPerUnitExact = Math.max(0, Number(order.adminPerUnit) || 0);
      allocatedAdminFee = Math.round(adminPerUnitExact * orderQty);
    } else if (orderQty > 0 && Number(order.allocatedAdminFee) > 0) {
      allocatedAdminFee = Math.max(0, Number(order.allocatedAdminFee) || 0);
      adminPerUnitExact = allocatedAdminFee / orderQty;
    }
  }

  return {
    orderQty,
    shippingCost,
    shippingPerUnitExact,
    shippingPerUnit: Math.round(shippingPerUnitExact),
    allocatedAdminFee,
    adminPerUnitExact,
    adminPerUnit: Math.round(adminPerUnitExact),
    totalActiveUnitsCheckout
  };
}

function getItemCostBreakdown(item, order, costCtx = null) {
  const isDone = getOrderStatusBucket(order.status) === "done";
  const qty = Math.max(1, Number(item.qty) || 1);
  const unitPrice = Math.max(0, Number(item.unitPrice) || 0);

  if (isDone && item.finalModalPerUnit !== undefined && item.finalModalPerUnit !== null) {
    const modalPerUnit = Math.max(0, Number(item.finalModalPerUnit) || 0);
    return {
      qty,
      unitPrice,
      shippingPerUnit: Math.max(0, Number(item.finalShippingPerUnit) || 0),
      adminPerUnit: Math.max(0, Number(item.finalAdminPerUnit) || 0),
      modalPerUnit,
      totalModal: qty * modalPerUnit
    };
  }

  const c = costCtx || getOrderCostContext(order);
  const modalPerUnit = Math.round(unitPrice + c.shippingPerUnitExact + c.adminPerUnitExact);

  return {
    qty,
    unitPrice,
    shippingPerUnit: c.shippingPerUnit,
    adminPerUnit: c.adminPerUnit,
    modalPerUnit,
    totalModal: qty * modalPerUnit
  };
}

function fireSuccessConfetti() {
  if (typeof window.confetti === "function") {
    window.confetti({
      particleCount: 55,
      spread: 68,
      origin: { y: 0.68 },
      colors: ["#10B981", "#155DFC", "#F59E0B", "#8B5CF6"]
    });
  }
}

// --- Susun Struktur Grup: Tanggal -> Transaksi Checkout -> Paket Per Toko ---
function buildGroupedTransactions() {
  const allOrders = Object.entries(ordersMap).map(([id, o]) => ({
    id,
    ...o,
    items: normalizeItemsArray(o.items)
  }));

  const trxMap = new Map();

  allOrders.forEach((ord) => {
    const trxKey = ord.checkoutId || `single_${ord.id}`;
    if (!trxMap.has(trxKey)) {
      const ck = ord.checkoutId ? checkoutsMap[ord.checkoutId] : null;
      trxMap.set(trxKey, {
        trxKey,
        checkoutId: ord.checkoutId || "",
        checkoutDate:
          ck?.checkoutDate ||
          ord.checkoutDate ||
          new Date(ord.createdAt || Date.now()).toISOString().slice(0, 10),
        adminFee: Number(ck?.adminFee ?? ord.allocatedAdminFee) || 0,
        createdAt: Number(ck?.createdAt ?? ord.createdAt) || Date.now(),
        orders: []
      });
    }
    trxMap.get(trxKey).orders.push(ord);
  });

  const byDateRaw = new Map();
  trxMap.forEach((trx) => {
    trx.orders.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    if (!byDateRaw.has(trx.checkoutDate)) byDateRaw.set(trx.checkoutDate, []);
    byDateRaw.get(trx.checkoutDate).push(trx);
  });

  const dateGroups = [];
  byDateRaw.forEach((trxList, dateKey) => {
    trxList.sort((a, b) => a.createdAt - b.createdAt);
    const datePrefix = dateKey.replace(/-/g, "").slice(2);

    trxList.forEach((trx, idx) => {
      trx.displayId = `${datePrefix}${String(idx + 1).padStart(2, "0")}`;
      trx.timeWib = formatTimeWib(trx.createdAt);

      const activeOrders = trx.orders.filter((o) => getOrderStatusBucket(o.status) !== "canceled");
      const activeItemsAndShip = activeOrders.reduce(
        (sum, o) => sum + (Number(o.itemsSubtotal) || 0) + (Number(o.shippingCost) || 0),
        0
      );
      trx.activeAdminFee = activeOrders.length > 0 ? trx.adminFee : 0;
      trx.activeTotal = activeItemsAndShip + trx.activeAdminFee;
      trx.pendingCount = trx.orders.filter((o) => getOrderStatusBucket(o.status) === "pending").length;
      trx.doneCount = trx.orders.filter((o) => getOrderStatusBucket(o.status) === "done").length;
      trx.canceledCount = trx.orders.filter((o) => getOrderStatusBucket(o.status) === "canceled").length;

      if (!touchedTrxIds.has(trx.trxKey)) {
        touchedTrxIds.add(trx.trxKey);
        if (trx.pendingCount > 0) {
          expandedTrxIds.add(trx.trxKey);
        }
      }
    });

    trxList.sort((a, b) => b.createdAt - a.createdAt);

    const dayPending = trxList.reduce((sum, t) => sum + t.pendingCount, 0);
    const dayDone = trxList.reduce((sum, t) => sum + t.doneCount, 0);
    const dayCanceled = trxList.reduce((sum, t) => sum + t.canceledCount, 0);
    const dayTotal = trxList.reduce((sum, t) => sum + t.activeTotal, 0);

    dateGroups.push({
      dateKey,
      dateLabel: formatDateFullIndo(dateKey),
      transactions: trxList,
      dayPending,
      dayDone,
      dayCanceled,
      dayTotal
    });
  });

  dateGroups.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return dateGroups;
}

// --- ApexCharts Radial Progress Chart ---
function renderRadialChart(percent) {
  if (!window.ApexCharts) return;
  const viewEl = document.getElementById("view-paket");
  if (!viewEl || viewEl.classList.contains("hidden")) return;

  const container = document.getElementById("paket-radial-chart");
  if (!container) return;

  const safePct = Math.max(0, Math.min(100, Math.round(percent || 0)));

  if (radialChart) {
    radialChart.updateSeries([safePct]);
    return;
  }

  radialChart = new window.ApexCharts(container, {
    chart: {
      type: "radialBar",
      height: 108,
      width: 108,
      sparkline: { enabled: true }
    },
    series: [safePct],
    colors: ["#10B981"],
    plotOptions: {
      radialBar: {
        hollow: { size: "56%" },
        track: { background: "#E2E8F0", strokeWidth: "100%" },
        dataLabels: {
          name: { show: false },
          value: {
            offsetY: 5,
            fontSize: "15px",
            fontWeight: 800,
            color: "#0F172A",
            formatter: (v) => `${Math.round(v)}%`
          }
        }
      }
    },
    stroke: { lineCap: "round" }
  });

  radialChart.render();
}

// --- Render KPI Strip & Filter Counters ---
function renderKpiAndCounters(dateGroups) {
  let pendingOrders = 0;
  let pendingVal = 0;
  let doneOrders = 0;
  let doneVal = 0;
  let canceledOrders = 0;
  let totalActiveSpend = 0;

  dateGroups.forEach((dg) => {
    totalActiveSpend += dg.dayTotal;
    dg.transactions.forEach((trx) => {
      trx.orders.forEach((o) => {
        const bucket = getOrderStatusBucket(o.status);
        const costCtx = getOrderCostContext(o);
        const val = (Number(o.itemsSubtotal) || 0) + costCtx.shippingCost + costCtx.allocatedAdminFee;
        if (bucket === "pending") {
          pendingOrders++;
          pendingVal += val;
        } else if (bucket === "done") {
          doneOrders++;
          doneVal += val;
        } else {
          canceledOrders++;
        }
      });
    });
  });

  const allOrdersCount = pendingOrders + doneOrders + canceledOrders;
  const activeCount = pendingOrders + doneOrders;
  const pctDone = activeCount > 0 ? (doneOrders / activeCount) * 100 : 0;

  document.getElementById("paket-kpi-pending").textContent = `${pendingOrders} paket`;
  document.getElementById("paket-kpi-pending-val").textContent = `Nilai ${formatRupiah(pendingVal)}`;

  document.getElementById("paket-kpi-done").textContent = `${doneOrders} paket`;
  document.getElementById("paket-kpi-done-val").textContent = `Nilai ${formatRupiah(doneVal)}`;

  document.getElementById("paket-kpi-total-spend").textContent = formatRupiah(totalActiveSpend);
  document.getElementById("paket-kpi-canceled-sub").textContent = `${canceledOrders} paket dibatalkan`;

  document.getElementById("paket-kpi-ratio-text").textContent = `${doneOrders} / ${activeCount}`;
  renderRadialChart(pctDone);

  document.getElementById("paket-count-all").textContent = `(${allOrdersCount})`;
  document.getElementById("paket-count-pending").textContent = `(${pendingOrders})`;
  document.getElementById("paket-count-done").textContent = `(${doneOrders})`;
  document.getElementById("paket-count-canceled").textContent = `(${canceledOrders})`;
}

function updateBulkBar() {
  const bar = document.getElementById("paket-bulk-bar");
  const countEl = document.getElementById("paket-bulk-count");
  if (!bar || !countEl) return;
  const count = selectedTrxIds.size;
  if (count > 0) {
    countEl.textContent = String(count);
    bar.classList.remove("hidden");
  } else {
    bar.classList.add("hidden");
  }
}

// --- Render Utama Halaman Tracking Paket ---
function renderPaketPage() {
  const dateGroups = buildGroupedTransactions();
  renderKpiAndCounters(dateGroups);

  const existingKeys = new Set();
  dateGroups.forEach((dg) => dg.transactions.forEach((t) => existingKeys.add(t.trxKey)));
  [...selectedTrxIds].forEach((k) => {
    if (!existingKeys.has(k)) selectedTrxIds.delete(k);
  });
  updateBulkBar();

  const container = document.getElementById("paket-list-container");
  if (!container) return;
  const q = searchQuery.trim().toLowerCase();

  const filteredGroups = [];
  dateGroups.forEach((dg) => {
    const matchedTrxs = [];
    dg.transactions.forEach((trx) => {
      const matchedOrders = trx.orders.filter((o) => {
        const bucket = getOrderStatusBucket(o.status);
        const statusOk = activeStatusFilter === "all" || bucket === activeStatusFilter;
        if (!statusOk) return false;

        if (!q) return true;
        const hitTrx = trx.displayId.toLowerCase().includes(q);
        const hitSup = (o.supplierName || "").toLowerCase().includes(q);
        const hitVia = (o.via || "").toLowerCase().includes(q);
        const hitNote = (o.arrivalNote || "").toLowerCase().includes(q);
        const hitItem = o.items.some((it) => (it.name || "").toLowerCase().includes(q));
        return hitTrx || hitSup || hitVia || hitNote || hitItem;
      });

      if (matchedOrders.length > 0) {
        matchedTrxs.push({ ...trx, visibleOrders: matchedOrders });
      }
    });

    if (matchedTrxs.length > 0) {
      filteredGroups.push({ ...dg, transactions: matchedTrxs });
    }
  });

  if (filteredGroups.length === 0) {
    const hasAnyData = dateGroups.length > 0;
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-12 text-center">
        <div class="w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3">
          <i data-lucide="${hasAnyData ? "search-x" : "package-open"}" class="w-7 h-7"></i>
        </div>
        <h3 class="text-sm font-extrabold text-slate-800">${
          hasAnyData ? "Tidak ada paket yang cocok dengan filter" : "Belum ada paket kulakan"
        }</h3>
        <p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto">${
          hasAnyData
            ? "Coba pilih tab status lain atau hapus kata kunci pencarian."
            : "Catat belanja kulakanmu di menu Input Kulakan agar pengiriman paket bisa dipantau di sini."
        }</p>
        ${
          !hasAnyData
            ? `<button type="button" data-empty-go-kulakan
                class="mt-4 px-4 py-2 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 text-white text-xs font-bold shadow-md shadow-brand-600/25 inline-flex items-center gap-1.5 hover:opacity-95 transition">
                <i data-lucide="shopping-bag" class="w-3.5 h-3.5"></i>
                <span>Mulai Input Kulakan</span>
              </button>`
            : ""
        }
      </div>`;
    const cta = container.querySelector("[data-empty-go-kulakan]");
    if (cta) cta.addEventListener("click", () => ctx.onNavigate("kulakan"));
    if (window.lucide) lucide.createIcons();
    return;
  }

  container.innerHTML = "";

  filteredGroups.forEach((group) => {
    const isDateCollapsed = collapsedDates.has(group.dateKey);

    const dateBadgeHtml =
      group.dayPending > 0
        ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-500 to-orange-500 text-white text-[11px] font-extrabold shadow-xs">
            <span class="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
            ${group.dayPending} Belum Datang
          </span>`
        : group.dayDone > 0
          ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500 text-white text-[11px] font-extrabold">
              <i data-lucide="check" class="w-3 h-3 stroke-[3]"></i>
              Semua Selesai
            </span>`
          : `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-500/90 text-white text-[11px] font-bold">
              Dibatalkan
            </span>`;

    const groupCard = document.createElement("div");
    groupCard.className = "rounded-2xl overflow-hidden border border-slate-200/90 shadow-[0_10px_28px_-14px_rgba(15,23,42,0.14)] bg-white";

    groupCard.innerHTML = `
      <div data-toggle-date="${group.dateKey}"
        class="cursor-pointer select-none px-5 py-3.5 bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#1E1B4B] text-white flex flex-wrap items-center justify-between gap-3 hover:brightness-110 transition">
        <div class="flex items-center gap-3 flex-wrap">
          <span class="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center">
            <i data-lucide="${isDateCollapsed ? "chevron-right" : "chevron-down"}" class="w-4 h-4"></i>
          </span>
          <span class="text-sm font-extrabold tracking-tight">${escapeHtml(group.dateLabel)}</span>
          ${dateBadgeHtml}
        </div>
        <div class="text-xs sm:text-sm font-semibold text-slate-300">
          Total: <span class="text-white font-extrabold ml-1">${formatRupiah(group.dayTotal)}</span>
        </div>
      </div>

      <div class="${isDateCollapsed ? "hidden" : ""} p-4 space-y-3.5 bg-[#F8FAFC]" data-date-body></div>
    `;

    groupCard.querySelector(`[data-toggle-date="${group.dateKey}"]`).addEventListener("click", () => {
      if (collapsedDates.has(group.dateKey)) collapsedDates.delete(group.dateKey);
      else collapsedDates.add(group.dateKey);
      renderPaketPage();
    });

    const dateBody = groupCard.querySelector("[data-date-body]");

    group.transactions.forEach((trx) => {
      const isExpanded = expandedTrxIds.has(trx.trxKey);
      const isChecked = selectedTrxIds.has(trx.trxKey);

      const trxCard = document.createElement("div");
      trxCard.className = isExpanded
        ? "rounded-2xl border-2 border-brand-500/80 bg-white shadow-[0_10px_26px_-12px_rgba(21,93,252,0.22)] overflow-hidden transition-all"
        : "rounded-2xl border border-slate-200/90 bg-white hover:border-brand-300 shadow-xs overflow-hidden transition-all";

      trxCard.innerHTML = `
        <div class="px-4 sm:px-5 py-3.5 ${isExpanded ? "bg-gradient-to-r from-[#EEF4FF] via-[#F5F7FF] to-white border-b border-brand-100" : "bg-white"} flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3 flex-wrap">
            <input type="checkbox" data-trx-check="${trx.trxKey}" ${isChecked ? "checked" : ""}
              class="w-4 h-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500 cursor-pointer" />

            <button type="button" data-trx-toggle="${trx.trxKey}"
              class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                isExpanded
                  ? "bg-brand-600 text-white shadow-sm shadow-brand-600/25 hover:bg-brand-700"
                  : "bg-slate-100 text-slate-700 hover:bg-brand-50 hover:text-brand-700 border border-slate-200/80"
              }">
              <i data-lucide="${isExpanded ? "chevron-down" : "chevron-right"}" class="w-3.5 h-3.5"></i>
              <span>${isExpanded ? "Tutup" : "Buka"}</span>
            </button>

            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs sm:text-sm font-extrabold text-slate-900">ID Trx: ${escapeHtml(trx.displayId)}</span>
              <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-brand-50 border border-brand-200/80 text-[11px] font-bold text-brand-700">
                <i data-lucide="clock" class="w-3 h-3"></i>
                ${escapeHtml(trx.timeWib)}
              </span>
              <span class="text-[11px] font-semibold text-slate-400">
                ${trx.orders.length} toko
              </span>
            </div>
          </div>

          <div class="flex items-center gap-3 ml-auto">
            <div class="text-right leading-tight">
              <p class="text-sm sm:text-base font-extrabold text-slate-900">${formatRupiah(trx.activeTotal)}</p>
              <p class="text-[11px] text-slate-400 font-medium">Termasuk Admin: ${formatRupiah(trx.activeAdminFee)}</p>
            </div>

            <div class="flex items-center gap-1 pl-2 border-l border-slate-200/80">
              <button type="button" data-trx-edit="${trx.trxKey}" title="Edit Transaksi"
                class="w-8 h-8 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-brand-600 hover:border-brand-300 hover:bg-brand-50 flex items-center justify-center transition">
                <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
              </button>
              <button type="button" data-trx-delete="${trx.trxKey}" title="Hapus Transaksi"
                class="w-8 h-8 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:border-red-300 hover:bg-red-50 flex items-center justify-center transition">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </div>
        </div>

        <div class="${isExpanded ? "" : "hidden"} p-4 space-y-3.5 bg-white" data-trx-orders></div>
      `;

      trxCard.querySelector(`[data-trx-check="${trx.trxKey}"]`).addEventListener("change", (e) => {
        if (e.target.checked) selectedTrxIds.add(trx.trxKey);
        else selectedTrxIds.delete(trx.trxKey);
        updateBulkBar();
      });

      trxCard.querySelector(`[data-trx-toggle="${trx.trxKey}"]`).addEventListener("click", () => {
        if (expandedTrxIds.has(trx.trxKey)) expandedTrxIds.delete(trx.trxKey);
        else expandedTrxIds.add(trx.trxKey);
        renderPaketPage();
      });

      trxCard.querySelector(`[data-trx-edit="${trx.trxKey}"]`).addEventListener("click", () => {
        openEditTrxModal(trx);
      });

      trxCard.querySelector(`[data-trx-delete="${trx.trxKey}"]`).addEventListener("click", () => {
        confirmDeleteTransactions([trx]);
      });

      const ordersWrap = trxCard.querySelector("[data-trx-orders]");

      trx.visibleOrders.forEach((order) => {
        const bucket = getOrderStatusBucket(order.status);
        const isPending = bucket === "pending";
        const isDone = bucket === "done";
        const isCanceled = bucket === "canceled";

        const costCtx = getOrderCostContext(order);
        const storeSubtotal = (Number(order.itemsSubtotal) || 0) + costCtx.shippingCost;
        const accentBorder = isPending
          ? "border-l-amber-400"
          : isDone
            ? "border-l-emerald-500"
            : "border-l-rose-400";

        const statusBadge = isPending
          ? `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-bold">
              <span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping"></span>
              Belum Datang
            </span>`
          : isDone
            ? `<span class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i>
                Selesai
              </span>`
            : `<span class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-rose-50 text-rose-600 border border-rose-200 text-[11px] font-bold">
                <i data-lucide="x-circle" class="w-3.5 h-3.5"></i>
                Dibatalkan
              </span>`;

        const orderEl = document.createElement("div");
        orderEl.className = `rounded-2xl border border-slate-200/90 border-l-4 ${accentBorder} ${
          isCanceled ? "bg-rose-50/20 opacity-80" : "bg-white"
        } p-4 space-y-3`;

        orderEl.innerHTML = `
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm font-extrabold ${isCanceled ? "line-through text-slate-500" : "text-slate-900"}">
                ${escapeHtml(order.supplierName || "Supplier")}
              </span>
              <span class="px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${getPlatformBadgeClass(order.via)}">
                ${escapeHtml(order.via || "Lainnya")}
              </span>
              ${
                costCtx.shippingCost > 0
                  ? `<span class="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200/70">
                      🚚 Ongkir ${formatRupiah(costCtx.shippingCost)} (${formatRupiah(costCtx.shippingPerUnit)}/u)
                    </span>`
                  : ""
              }
              ${
                !isCanceled && costCtx.adminPerUnit > 0
                  ? `<span class="text-[11px] font-semibold text-violet-700 bg-violet-50 px-2 py-0.5 rounded-lg border border-violet-200/70">
                      💳 Admin +${formatRupiah(costCtx.adminPerUnit)}/u
                    </span>`
                  : ""
              }
            </div>
            ${statusBadge}
          </div>

          ${
            isPending
              ? `<div class="flex items-center gap-2 text-[10px] font-bold text-slate-400 px-1">
                  <span class="inline-flex items-center gap-1 text-emerald-600"><i data-lucide="check-circle-2" class="w-3 h-3"></i> Checkout</span>
                  <span class="flex-1 h-[2px] bg-gradient-to-r from-emerald-400 to-amber-400 rounded-full"></span>
                  <span class="inline-flex items-center gap-1 text-amber-600"><i data-lucide="truck" class="w-3 h-3"></i> Dalam Pengiriman</span>
                  <span class="flex-1 h-[2px] bg-slate-200 rounded-full border-t border-dashed border-slate-300"></span>
                  <span class="inline-flex items-center gap-1 text-slate-400"><i data-lucide="package-check" class="w-3 h-3"></i> Masuk FIFO</span>
                </div>`
              : ""
          }

          <div class="rounded-xl bg-slate-50/90 border border-slate-100 divide-y divide-slate-200/60">
            ${order.items
              .map((it) => {
                const bd = getItemCostBreakdown(it, order, costCtx);
                const rowSub = bd.qty * bd.unitPrice;
                const extraParts = [];
                if (bd.shippingPerUnit > 0) extraParts.push(`Ongkir ${formatRupiah(bd.shippingPerUnit)}`);
                if (bd.adminPerUnit > 0) extraParts.push(`Admin ${formatRupiah(bd.adminPerUnit)}`);
                const extraStr = extraParts.length ? ` (${extraParts.join(" + ")})` : "";

                return `
                  <div class="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <div class="min-w-0">
                      <p class="text-xs sm:text-sm font-bold ${isCanceled ? "line-through text-slate-400" : "text-slate-800"} truncate">
                        <span class="text-brand-600 font-extrabold">${bd.qty}×</span> ${escapeHtml(it.name)}
                        ${
                          isDone && it.restockedProductName && it.restockedProductName !== it.name
                            ? `<span class="ml-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-200/70">→ ${escapeHtml(it.restockedProductName)}</span>`
                            : ""
                        }
                      </p>
                      <p class="text-[11px] text-slate-400 mt-0.5">
                        Beli ${formatRupiah(bd.unitPrice)} · <span class="text-violet-700 font-semibold">Modal FIFO ${formatRupiah(bd.modalPerUnit)}/u</span><span class="text-[10px] text-slate-400">${extraStr}</span>
                      </p>
                    </div>
                    <div class="text-right shrink-0">
                      <p class="text-xs sm:text-sm font-extrabold ${isCanceled ? "line-through text-slate-400" : "text-slate-900"}">${formatRupiah(rowSub)}</p>
                      <p class="text-[10px] text-slate-400">${bd.qty} × ${formatRupiah(bd.unitPrice)}</p>
                    </div>
                  </div>`;
              })
              .join("")}
          </div>

          <div class="pt-1 flex flex-wrap items-center justify-between gap-3">
            <div class="text-xs">
              ${
                isDone
                  ? `<div class="inline-flex items-center gap-2 flex-wrap">
                      <span class="inline-flex items-center gap-1 text-emerald-700 font-bold">
                        <i data-lucide="check" class="w-3.5 h-3.5 stroke-[3]"></i>
                        Tercatat di Inventaris (FIFO)
                      </span>
                      ${
                        order.arrivalNote
                          ? `<span class="text-slate-500 font-medium">· ${escapeHtml(order.arrivalNote)}</span>`
                          : ""
                      }
                      ${
                        order.arrivedAt
                          ? `<span class="text-[10px] text-slate-400">(${formatDateShort(order.arrivedAt)})</span>`
                          : ""
                      }
                      <button type="button" data-go-inv-check
                        class="text-[11px] font-bold text-brand-600 hover:text-brand-700 hover:underline inline-flex items-center gap-0.5">
                        <span>Lihat Inventaris</span>
                        <i data-lucide="arrow-right" class="w-3 h-3"></i>
                      </button>
                    </div>`
                  : isCanceled
                    ? `<span class="text-rose-600 font-semibold text-xs">
                        ${order.cancelReason ? `Alasan: ${escapeHtml(order.cancelReason)}` : "Paket dibatalkan (tidak masuk stok & total)"}
                      </span>`
                    : `<span class="text-[11px] text-slate-400 font-medium">Klik <b>Datang</b> saat paket tiba untuk otomatis masuk stok &amp; batch FIFO</span>`
              }
            </div>

            <div class="flex flex-wrap items-center gap-3 ml-auto">
              <div class="text-right text-xs text-slate-500">
                Subtotal Toko: <strong class="text-sm font-extrabold ${isCanceled ? "line-through text-slate-400" : "text-slate-900"} ml-1">${formatRupiah(storeSubtotal)}</strong>
              </div>

              ${
                isPending
                  ? `<div class="flex items-center gap-2">
                      <button type="button" data-order-arrive="${order.id}"
                        class="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-bold shadow-sm shadow-emerald-600/25 inline-flex items-center gap-1.5 hover:-translate-y-0.5 transition-all">
                        <i data-lucide="check" class="w-3.5 h-3.5 stroke-[2.8]"></i>
                        <span>Datang</span>
                      </button>
                      <button type="button" data-order-cancel="${order.id}"
                        class="px-3.5 py-2 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold transition">
                        Dibatalkan
                      </button>
                    </div>`
                  : isCanceled
                    ? `<button type="button" data-order-restore="${order.id}"
                        class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-bold transition">
                        Aktifkan Kembali
                      </button>`
                    : ""
              }
            </div>
          </div>
        `;

        const btnArrive = orderEl.querySelector(`[data-order-arrive="${order.id}"]`);
        if (btnArrive) btnArrive.addEventListener("click", () => openArriveModal(order));

        const btnCancel = orderEl.querySelector(`[data-order-cancel="${order.id}"]`);
        if (btnCancel) btnCancel.addEventListener("click", () => confirmCancelOrder(order));

        const btnRestore = orderEl.querySelector(`[data-order-restore="${order.id}"]`);
        if (btnRestore) btnRestore.addEventListener("click", () => restoreCanceledOrder(order));

        const btnGoInv = orderEl.querySelector("[data-go-inv-check]");
        if (btnGoInv) btnGoInv.addEventListener("click", () => ctx.onNavigate("inventaris"));

        ordersWrap.appendChild(orderEl);
      });

      dateBody.appendChild(trxCard);
    });

    container.appendChild(groupCard);
  });

  if (window.lucide) lucide.createIcons();
}

// --- Modal 5: Konfirmasi Paket Datang -> Hitung Modal/Unit & Auto-Restock FIFO ---
function findMatchingProduct(item) {
  if (item.productId) {
    const byId = productsList.find((p) => p.id === item.productId);
    if (byId) return byId;
  }
  const targetName = (item.name || "").trim().toLowerCase();
  return productsList.find((p) => (p.name || "").trim().toLowerCase() === targetName) || null;
}

function updateArriveSummaryBanner() {
  if (!currentArriveContext) return;
  const { order, costCtx } = currentArriveContext;
  const items = normalizeItemsArray(order.items);

  let restockCount = 0;
  let newCount = 0;
  let totalModalMasuk = 0;

  items.forEach((it, idx) => {
    const bd = getItemCostBreakdown(it, order, costCtx);
    totalModalMasuk += bd.totalModal;
    const selectEl = document.querySelector(`[data-arrive-target="${idx}"]`);
    const targetVal = selectEl ? selectEl.value : "__new__";
    if (targetVal === "__new__") newCount++;
    else restockCount++;
  });

  const summaryEl = document.getElementById("arrive-fifo-summary");
  if (!summaryEl) return;

  const parts = [];
  if (restockCount > 0) parts.push(`${restockCount} barang auto-restock ke batch FIFO`);
  if (newCount > 0) parts.push(`${newCount} barang baru otomatis dibuat`);

  summaryEl.innerHTML = `
    <i data-lucide="layers" class="w-4 h-4 shrink-0 mt-0.5 text-brand-600"></i>
    <div>
      <p class="font-bold text-brand-800">${parts.join(" · ")}</p>
      <p class="text-[11px] font-medium text-brand-600/90 mt-0.5">
        Total nilai modal masuk Inventaris: <b>${formatRupiah(totalModalMasuk)}</b> (${costCtx.orderQty} unit)
      </p>
    </div>`;

  if (window.lucide) lucide.createIcons();
}

function openArriveModal(order) {
  if (getOrderStatusBucket(order.status) === "done") {
    ctx.showToast("Paket ini sudah pernah dikonfirmasi masuk stok.", "error");
    return;
  }

  const costCtx = getOrderCostContext(order);
  currentArriveContext = { order, costCtx };

  document.getElementById("arrive-order-id").value = order.id;
  document.getElementById("arrive-supplier-name").textContent = order.supplierName || "Supplier";
  document.getElementById("arrive-supplier-via").textContent = `(${order.via || "Lainnya"})`;
  document.getElementById("arrive-note").value = "";

  // Isi ringkasan alokasi ongkir & admin
  const costBar = document.getElementById("arrive-cost-summary");
  if (costBar) {
    costBar.innerHTML = `
      <span>📦 Total: <b class="text-slate-900">${costCtx.orderQty} unit</b></span>
      <span>🚚 Ongkir Toko: <b class="text-amber-700">${formatRupiah(costCtx.shippingCost)}</b> (${formatRupiah(costCtx.shippingPerUnit)}/unit)</span>
      <span>💳 Porsi Admin: <b class="text-violet-700">${formatRupiah(costCtx.allocatedAdminFee)}</b> (${formatRupiah(costCtx.adminPerUnit)}/unit)</span>
    `;
  }

  const sortedProducts = [...productsList].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const listEl = document.getElementById("arrive-items-list");
  listEl.innerHTML = "";

  const items = normalizeItemsArray(order.items);
  items.forEach((it, idx) => {
    const bd = getItemCostBreakdown(it, order, costCtx);
    const matched = findMatchingProduct(it);
    const suggestedSell = Math.round((bd.modalPerUnit * 1.25) / 500) * 500;
    const defaultTarget = matched ? matched.id : "__new__";

    const row = document.createElement("div");
    row.className = "py-4 space-y-2.5";
    row.dataset.arriveItemIdx = String(idx);

    const prodOptionsHtml =
      `<option value="__new__" ${defaultTarget === "__new__" ? "selected" : ""}>✨ + Buat Barang Baru di Inventaris</option>` +
      sortedProducts
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${defaultTarget === p.id ? "selected" : ""}>📦 Restock ke: ${escapeHtml(p.name)} (Stok ${Number(p.stock) || 0})</option>`
        )
        .join("");

    row.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="text-sm font-extrabold text-slate-900">
            <span class="text-brand-600">${bd.qty}×</span> ${escapeHtml(it.name)}
          </p>
          <!-- Rumus Transparan Modal/Unit -->
          <div class="mt-1 inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-slate-200/80 text-[10px] font-semibold text-slate-600">
            <span>Beli ${formatRupiah(bd.unitPrice)}</span>
            <span class="text-slate-300">+</span>
            <span class="text-amber-700">Ongkir ${formatRupiah(bd.shippingPerUnit)}</span>
            <span class="text-slate-300">+</span>
            <span class="text-violet-700">Admin ${formatRupiah(bd.adminPerUnit)}</span>
          </div>
        </div>
        <div class="text-right shrink-0">
          <p class="text-[10px] font-bold uppercase tracking-wider text-violet-600">Modal FIFO / Unit</p>
          <p class="text-base font-extrabold text-slate-900 mt-0.5">${formatRupiah(bd.modalPerUnit)}</p>
          <p class="text-[10px] text-slate-400">Subtotal ${formatRupiah(bd.totalModal)}</p>
        </div>
      </div>

      <!-- Pilihan Target Inventaris (Restock ke Produk Ada / Buat Baru) -->
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <label class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Target Inventaris</label>
          <span data-arrive-preview="${idx}" class="text-[10px] font-bold text-emerald-700"></span>
        </div>
        <select data-arrive-target="${idx}"
          class="w-full h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 cursor-pointer">
          ${prodOptionsHtml}
        </select>

        <!-- Form Cepat Jika Buat Barang Baru -->
        <div data-new-fields="${idx}" class="${defaultTarget === "__new__" ? "" : "hidden"} grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-violet-50/60 border border-violet-200/80">
          <div>
            <label class="block text-[10px] font-bold uppercase text-violet-700 mb-1">Kategori Baru</label>
            <input type="text" data-new-cat="${idx}" value="Umum" maxlength="40" list="category-suggestions"
              class="w-full px-2.5 py-1.5 rounded-lg border border-violet-200 bg-white text-xs font-semibold text-slate-800" />
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase text-violet-700 mb-1">Harga Jual (Rp)</label>
            <input type="number" min="0" data-new-sell="${idx}" value="${suggestedSell}"
              class="w-full px-2.5 py-1.5 rounded-lg border border-violet-200 bg-white text-xs font-bold text-slate-800" />
          </div>
        </div>
      </div>
    `;

    const selectEl = row.querySelector(`[data-arrive-target="${idx}"]`);
    const newFieldsEl = row.querySelector(`[data-new-fields="${idx}"]`);
    const previewEl = row.querySelector(`[data-arrive-preview="${idx}"]`);

    const syncRowPreview = () => {
      const val = selectEl.value;
      const isNew = val === "__new__";
      newFieldsEl.classList.toggle("hidden", !isNew);
      if (isNew) {
        previewEl.textContent = `Buat produk baru · Stok awal ${bd.qty} unit`;
        previewEl.className = "text-[10px] font-bold text-violet-700";
      } else {
        const prod = productsList.find((p) => p.id === val);
        const curStock = Number(prod?.stock) || 0;
        previewEl.textContent = `Stok ${curStock} → ${curStock + bd.qty} unit (+1 batch FIFO)`;
        previewEl.className = "text-[10px] font-bold text-emerald-700";
      }
      updateArriveSummaryBanner();
    };

    selectEl.addEventListener("change", syncRowPreview);
    syncRowPreview();
    listEl.appendChild(row);
  });

  document.getElementById("modal-paket-arrive")?.classList.remove("hidden");
  if (window.lucide) lucide.createIcons();
}

async function submitArriveConfirmation(e) {
  e.preventDefault();
  if (!ctx.uid || !ctx.storeId) return;

  const orderId = document.getElementById("arrive-order-id").value;
  const order = ordersMap[orderId];
  if (!order) return;

  // Idempotency guard agar tidak mungkin double-restock
  if (getOrderStatusBucket(order.status) === "done") {
    ctx.showToast("Paket ini sudah pernah dikonfirmasi masuk stok.", "error");
    document.getElementById("modal-paket-arrive")?.classList.add("hidden");
    return;
  }

  const note = document.getElementById("arrive-note").value.trim();
  const btn = document.getElementById("btn-confirm-arrive");
  btn.disabled = true;

  try {
    const now = Date.now();
    const costCtx = getOrderCostContext(order);
    const items = normalizeItemsArray(order.items);

    // Kumpulkan update per productId agar 2 baris menuju produk yang sama tidak saling menimpa
    const pendingRestockMap = new Map();
    const newProductPromises = [];
    const updatedOrderItems = [];

    items.forEach((it, idx) => {
      const bd = getItemCostBreakdown(it, order, costCtx);
      const selectEl = document.querySelector(`[data-arrive-target="${idx}"]`);
      const targetVal = selectEl ? selectEl.value : "__new__";

      const newBatch = {
        batchId: `pkg_${orderId}_${idx}_${now}`,
        supplier: order.supplierName || "Supplier",
        modalPerUnit: bd.modalPerUnit,
        qtyInitial: bd.qty,
        qtyRemaining: bd.qty,
        source: `Kulakan ${order.via || ""}`.trim(),
        orderId,
        createdAt: now + idx
      };

      const matched = targetVal !== "__new__" ? productsList.find((p) => p.id === targetVal) : null;

      if (matched) {
        if (!pendingRestockMap.has(matched.id)) {
          pendingRestockMap.set(matched.id, {
            product: matched,
            batches: normalizeExistingBatches(matched, now),
            latestModal: bd.modalPerUnit
          });
        }
        const entry = pendingRestockMap.get(matched.id);
        entry.batches.push(newBatch);
        entry.latestModal = bd.modalPerUnit;

        updatedOrderItems.push({
          ...it,
          productId: matched.id,
          restockedProductId: matched.id,
          restockedProductName: matched.name,
          restockAction: "restock",
          finalShippingPerUnit: bd.shippingPerUnit,
          finalAdminPerUnit: bd.adminPerUnit,
          finalModalPerUnit: bd.modalPerUnit,
          estimatedModalPerUnit: bd.modalPerUnit
        });
      } else {
        const catEl = document.querySelector(`[data-new-cat="${idx}"]`);
        const sellEl = document.querySelector(`[data-new-sell="${idx}"]`);
        const category = (catEl?.value || "").trim() || "Umum";
        const sellPrice = Math.max(0, parseInt(sellEl?.value, 10) || 0);

        const newProdRef = push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products`));
        newProductPromises.push(
          set(newProdRef, {
            id: newProdRef.key,
            name: it.name,
            category,
            stock: bd.qty,
            buyPrice: bd.modalPerUnit,
            sellPrice,
            minStock: 3,
            photoUrl: "",
            batches: [newBatch],
            createdAt: now + idx,
            updatedAt: now + idx
          })
        );

        updatedOrderItems.push({
          ...it,
          productId: newProdRef.key,
          restockedProductId: newProdRef.key,
          restockedProductName: it.name,
          restockAction: "created",
          finalShippingPerUnit: bd.shippingPerUnit,
          finalAdminPerUnit: bd.adminPerUnit,
          finalModalPerUnit: bd.modalPerUnit,
          estimatedModalPerUnit: bd.modalPerUnit
        });
      }
    });

    const promises = [...newProductPromises];

    pendingRestockMap.forEach((entry, prodId) => {
      const sortedBatches = entry.batches.sort((a, b) => a.createdAt - b.createdAt);
      const nextStock = sortedBatches.reduce((sum, b) => sum + (Number(b.qtyRemaining) || 0), 0);

      promises.push(
        update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${prodId}`), {
          stock: nextStock,
          buyPrice: entry.latestModal,
          batches: sortedBatches,
          updatedAt: now
        })
      );
    });

    // Kunci nilai modal & simpan jejak restock pada order
    promises.push(
      update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${orderId}`), {
        status: "selesai",
        arrivalNote: note,
        arrivedAt: now,
        shippingPerUnit: costCtx.shippingPerUnit,
        adminPerUnit: costCtx.adminPerUnit,
        allocatedAdminFee: costCtx.allocatedAdminFee,
        lockedModalCalc: {
          shippingPerUnitExact: costCtx.shippingPerUnitExact,
          shippingPerUnit: costCtx.shippingPerUnit,
          adminPerUnitExact: costCtx.adminPerUnitExact,
          adminPerUnit: costCtx.adminPerUnit,
          allocatedAdminFee: costCtx.allocatedAdminFee,
          totalActiveUnitsCheckout: costCtx.totalActiveUnitsCheckout
        },
        items: updatedOrderItems,
        updatedAt: now
      })
    );

    await Promise.all(promises);

    currentArriveContext = null;
    document.getElementById("modal-paket-arrive")?.classList.add("hidden");
    fireSuccessConfetti();
    ctx.showToast(
      `Paket "${order.supplierName}" (+${costCtx.orderQty} unit) berhasil masuk Inventaris & batch FIFO!`,
      "success"
    );
  } catch (err) {
    console.error("Confirm arrival error:", err);
    ctx.showToast("Gagal mengonfirmasi paket datang.", "error");
  } finally {
    btn.disabled = false;
  }
}

// --- Batalkan / Aktifkan Kembali Paket (dengan SweetAlert2) ---
async function confirmCancelOrder(order) {
  let reason = "";

  if (window.Swal) {
    const res = await window.Swal.fire({
      title: "Batalkan Paket Ini?",
      html: `<p class="text-xs text-slate-500">Paket dari <b>${escapeHtml(order.supplierName)}</b> (${escapeHtml(order.via)}) akan ditandai dibatalkan dan tidak dihitung ke total transaksi.</p>`,
      icon: "warning",
      input: "text",
      inputPlaceholder: "Alasan pembatalan (opsional)...",
      showCancelButton: true,
      confirmButtonText: "Ya, Batalkan Paket",
      cancelButtonText: "Kembali",
      confirmButtonColor: "#E11D48",
      cancelButtonColor: "#64748B",
      reverseButtons: true
    });
    if (!res.isConfirmed) return;
    reason = (res.value || "").trim();
  }

  try {
    await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${order.id}`), {
      status: "dibatalkan",
      cancelReason: reason,
      canceledAt: Date.now(),
      updatedAt: Date.now()
    });
    ctx.showToast(`Paket "${order.supplierName}" ditandai dibatalkan.`, "success");
  } catch (err) {
    console.error("Cancel order error:", err);
    ctx.showToast("Gagal membatalkan paket.", "error");
  }
}

async function restoreCanceledOrder(order) {
  try {
    await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${order.id}`), {
      status: "dikirim",
      cancelReason: "",
      updatedAt: Date.now()
    });
    ctx.showToast(`Paket "${order.supplierName}" diaktifkan kembali.`, "success");
  } catch (err) {
    console.error("Restore order error:", err);
    ctx.showToast("Gagal mengaktifkan kembali paket.", "error");
  }
}

// --- Hapus 1 atau Banyak Transaksi (Bulk Delete dengan SweetAlert2) ---
async function confirmDeleteTransactions(trxList) {
  if (!trxList || trxList.length === 0) return;

  const isBulk = trxList.length > 1;
  const totalOrders = trxList.reduce((sum, t) => sum + t.orders.length, 0);

  if (window.Swal) {
    const res = await window.Swal.fire({
      title: isBulk ? `Hapus ${trxList.length} Transaksi?` : `Hapus ID Trx: ${trxList[0].displayId}?`,
      html: `<p class="text-xs text-slate-500">Seluruh <b>${totalOrders} paket toko</b> di dalam transaksi ini akan dihapus permanen dari Tracking Paket.</p>`,
      icon: "error",
      showCancelButton: true,
      confirmButtonText: "Ya, Hapus Permanen",
      cancelButtonText: "Batal",
      confirmButtonColor: "#DC2626",
      cancelButtonColor: "#64748B",
      reverseButtons: true
    });
    if (!res.isConfirmed) return;
  }

  try {
    const promises = [];
    trxList.forEach((trx) => {
      if (trx.checkoutId) {
        promises.push(remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/checkouts/${trx.checkoutId}`)));
      }
      trx.orders.forEach((o) => {
        promises.push(remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${o.id}`)));
      });
      selectedTrxIds.delete(trx.trxKey);
    });

    await Promise.all(promises);
    updateBulkBar();
    ctx.showToast(
      isBulk ? `${trxList.length} transaksi berhasil dihapus.` : `Transaksi ${trxList[0].displayId} dihapus.`,
      "success"
    );
  } catch (err) {
    console.error("Delete trx error:", err);
    ctx.showToast("Gagal menghapus transaksi.", "error");
  }
}

// --- Modal 6: Edit Transaksi Kulakan ---
function computeEditTotals() {
  if (!editState) return { grandTotal: 0, storeTotals: {} };

  const adminFee = Math.max(0, Number(editState.adminFee) || 0);
  let totalActiveUnits = 0;
  let activeStoreCount = 0;

  editState.stores.forEach((st) => {
    const isCanceled = getOrderStatusBucket(st.status) === "canceled";
    if (!isCanceled) {
      activeStoreCount++;
      st.items.forEach((it) => {
        totalActiveUnits += Math.max(0, Number(it.qty) || 0);
      });
    }
  });

  const adminPerUnitExact = totalActiveUnits > 0 ? adminFee / totalActiveUnits : 0;
  const storeTotals = {};
  let grandTotal = 0;

  editState.stores.forEach((st) => {
    const isCanceled = getOrderStatusBucket(st.status) === "canceled";
    const itemsSub = st.items.reduce(
      (sum, it) => sum + Math.max(0, Number(it.qty) || 0) * Math.max(0, Number(it.unitPrice) || 0),
      0
    );
    const shipping = Math.max(0, Number(st.shippingCost) || 0);
    const storeQty = st.items.reduce((sum, it) => sum + Math.max(0, Number(it.qty) || 0), 0);
    const storeSub = itemsSub + shipping;

    storeTotals[st.localKey] = {
      itemsSubtotal: itemsSub,
      shippingCost: shipping,
      storeSubtotal: storeSub,
      storeQty,
      shippingPerUnit: storeQty > 0 ? Math.round(shipping / storeQty) : 0,
      adminPerUnit: !isCanceled && storeQty > 0 ? Math.round(adminPerUnitExact) : 0,
      allocatedAdmin: !isCanceled ? Math.round(adminPerUnitExact * storeQty) : 0
    };

    if (!isCanceled) {
      grandTotal += storeSub;
    }
  });

  if (activeStoreCount > 0) grandTotal += adminFee;

  return { grandTotal, storeTotals, totalActiveUnits, adminFee, adminPerUnitExact };
}

function updateEditTotalsDom() {
  const calc = computeEditTotals();
  Object.entries(calc.storeTotals).forEach(([key, val]) => {
    const el = document.querySelector(`[data-edit-store-sub="${key}"]`);
    if (el) el.textContent = formatRupiah(val.storeSubtotal);
  });
  const grandEl = document.getElementById("edit-trx-grand-total");
  if (grandEl) grandEl.textContent = formatRupiah(calc.grandTotal);
}

function renderEditTrxStores() {
  const wrap = document.getElementById("edit-trx-stores-container");
  if (!wrap) return;
  wrap.innerHTML = "";
  const canDeleteStore = editState.stores.length > 1;

  editState.stores.forEach((st, storeIdx) => {
    const bucket = getOrderStatusBucket(st.status);
    const canDeleteItem = st.items.length > 1;

    const statusBadge =
      bucket === "pending"
        ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold">Belum Datang</span>`
        : bucket === "done"
          ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">Selesai (Sudah Masuk Stok)</span>`
          : `<span class="px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-600 border border-rose-200 text-[10px] font-bold">Dibatalkan</span>`;

    const card = document.createElement("div");
    card.className = "rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs";

    card.innerHTML = `
      <div class="h-1.5 w-full bg-gradient-to-r from-[#155DFC] to-[#4F46E5]"></div>
      <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-sm font-extrabold text-slate-900">Toko #${storeIdx + 1}</span>
          ${statusBadge}
        </div>
        <button type="button" data-edit-del-store ${!canDeleteStore ? "disabled" : ""}
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50/40 hover:bg-red-50 text-red-600 text-xs font-bold transition disabled:opacity-35 disabled:cursor-not-allowed">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          <span>Hapus Toko</span>
        </button>
      </div>

      <div class="p-5 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Via / Sumber</label>
            <select data-edit-field="via"
              class="w-full h-[40px] px-3 rounded-xl border border-slate-200 text-sm font-semibold text-slate-800 bg-white">
              ${VIA_OPTIONS.map((opt) => `<option value="${escapeHtml(opt)}" ${st.via === opt ? "selected" : ""}>${escapeHtml(opt)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Nama Toko</label>
            <input type="text" data-edit-field="supplierName" value="${escapeHtml(st.supplierName)}" required maxlength="60"
              class="w-full h-[40px] px-3.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-800" />
          </div>
        </div>

        <div>
          <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Ongkos Kirim (Per Toko / Transaksi)</label>
          <div class="flex items-stretch h-[40px] rounded-xl border border-slate-200 bg-white overflow-hidden">
            <span class="px-3 bg-slate-100 border-r border-slate-200 text-xs font-bold text-slate-500 flex items-center">Rp</span>
            <input type="number" min="0" data-edit-field="shippingCost" value="${st.shippingCost}"
              class="flex-1 w-full px-3 text-sm font-bold text-slate-800 focus:outline-none" />
          </div>
        </div>

        <div class="space-y-2.5">
          ${st.items
            .map(
              (it) => `
            <div class="p-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end" data-edit-item="${it.localKey}">
              <div class="sm:col-span-6">
                <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Nama Barang</label>
                <input type="text" data-ei="name" value="${escapeHtml(it.name)}" required maxlength="80"
                  class="w-full h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-semibold text-slate-800" />
              </div>
              <div class="sm:col-span-2">
                <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Qty</label>
                <input type="number" min="1" data-ei="qty" value="${it.qty}"
                  class="w-full h-[38px] px-2.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-bold text-slate-800" />
              </div>
              <div class="sm:col-span-3">
                <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Harga Satuan</label>
                <input type="number" min="0" data-ei="unitPrice" value="${it.unitPrice}"
                  class="w-full h-[38px] px-2.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-bold text-slate-800" />
              </div>
              <div class="sm:col-span-1 flex justify-end">
                <button type="button" data-edit-del-item="${it.localKey}" ${!canDeleteItem ? "disabled" : ""}
                  class="w-9 h-[38px] rounded-xl border border-red-200 bg-white hover:bg-red-50 text-red-500 flex items-center justify-center transition disabled:opacity-35">
                  <i data-lucide="x" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>`
            )
            .join("")}
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button type="button" data-edit-add-item
            class="px-3.5 py-2 rounded-xl bg-brand-50 hover:bg-brand-100 text-brand-700 text-xs font-bold inline-flex items-center gap-1 transition">
            <i data-lucide="plus" class="w-3.5 h-3.5"></i>
            <span>Tambah Barang Lain</span>
          </button>
          <div class="text-xs text-slate-500">
            Subtotal Toko: <strong data-edit-store-sub="${st.localKey}" class="text-sm font-extrabold text-slate-900 ml-1">Rp 0</strong>
          </div>
        </div>
      </div>
    `;

    card.querySelector('[data-edit-field="via"]').addEventListener("change", (e) => (st.via = e.target.value));
    card.querySelector('[data-edit-field="supplierName"]').addEventListener("input", (e) => (st.supplierName = e.target.value));
    card.querySelector('[data-edit-field="shippingCost"]').addEventListener("input", (e) => {
      st.shippingCost = Math.max(0, parseInt(e.target.value, 10) || 0);
      updateEditTotalsDom();
    });

    card.querySelector("[data-edit-del-store]").addEventListener("click", () => {
      if (editState.stores.length <= 1) return;
      if (st.orderId) editState.deletedOrderIds.push(st.orderId);
      editState.stores = editState.stores.filter((x) => x.localKey !== st.localKey);
      renderEditTrxStores();
    });

    card.querySelector("[data-edit-add-item]").addEventListener("click", () => {
      st.items.push({ localKey: `ei_${editSeq++}`, name: "", qty: 1, unitPrice: 0 });
      renderEditTrxStores();
    });

    card.querySelectorAll("[data-edit-item]").forEach((row) => {
      const k = row.dataset.editItem;
      const itemObj = st.items.find((x) => x.localKey === k);
      if (!itemObj) return;

      row.querySelector('[data-ei="name"]').addEventListener("input", (e) => (itemObj.name = e.target.value));
      row.querySelector('[data-ei="qty"]').addEventListener("input", (e) => {
        itemObj.qty = Math.max(0, parseInt(e.target.value, 10) || 0);
        updateEditTotalsDom();
      });
      row.querySelector('[data-ei="unitPrice"]').addEventListener("input", (e) => {
        itemObj.unitPrice = Math.max(0, parseInt(e.target.value, 10) || 0);
        updateEditTotalsDom();
      });
      row.querySelector(`[data-edit-del-item="${k}"]`).addEventListener("click", () => {
        if (st.items.length <= 1) return;
        st.items = st.items.filter((x) => x.localKey !== k);
        renderEditTrxStores();
      });
    });

    wrap.appendChild(card);
  });

  updateEditTotalsDom();
  if (window.lucide) lucide.createIcons();
}

function openEditTrxModal(trx) {
  editState = {
    checkoutId: trx.checkoutId,
    displayId: trx.displayId,
    checkoutDate: trx.checkoutDate,
    adminFee: trx.adminFee,
    createdAt: trx.createdAt,
    deletedOrderIds: [],
    stores: trx.orders.map((o) => ({
      localKey: `es_${editSeq++}`,
      orderId: o.id,
      status: o.status || "dikirim",
      via: o.via || "Shopee",
      supplierName: o.supplierName || "",
      shippingCost: Number(o.shippingCost) || 0,
      arrivalNote: o.arrivalNote || "",
      arrivedAt: o.arrivedAt || 0,
      cancelReason: o.cancelReason || "",
      lockedModalCalc: o.lockedModalCalc || null,
      createdAt: o.createdAt || trx.createdAt,
      items: normalizeItemsArray(o.items).map((it) => ({
        localKey: `ei_${editSeq++}`,
        name: it.name || "",
        productId: it.productId || "",
        qty: Math.max(1, Number(it.qty) || 1),
        unitPrice: Math.max(0, Number(it.unitPrice) || 0)
      }))
    }))
  };

  document.getElementById("edit-trx-subtitle").textContent = `ID Trx: ${trx.displayId} • ${trx.timeWib}`;
  document.getElementById("edit-trx-date").value = editState.checkoutDate;
  document.getElementById("edit-trx-admin").value = String(editState.adminFee);

  renderEditTrxStores();
  document.getElementById("modal-paket-edit")?.classList.remove("hidden");
  if (window.lucide) lucide.createIcons();
}

async function saveEditTrxModal() {
  if (!editState || !ctx.uid || !ctx.storeId) return;

  for (let i = 0; i < editState.stores.length; i++) {
    const st = editState.stores[i];
    if (!st.supplierName.trim()) {
      ctx.showToast(`Nama toko pada Toko #${i + 1} wajib diisi.`, "error");
      return;
    }
    for (let j = 0; j < st.items.length; j++) {
      if (!st.items[j].name.trim()) {
        ctx.showToast(`Nama barang ke-${j + 1} di Toko #${i + 1} wajib diisi.`, "error");
        return;
      }
      if ((Number(st.items[j].qty) || 0) < 1) {
        ctx.showToast(`Qty barang di Toko #${i + 1} minimal 1.`, "error");
        return;
      }
    }
  }

  const btn = document.getElementById("btn-save-paket-edit");
  btn.disabled = true;

  try {
    const now = Date.now();
    const calc = computeEditTotals();
    const checkoutId =
      editState.checkoutId || push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/checkouts`)).key;

    const promises = [];
    const orderIds = [];
    let totalItemsSubtotalAll = 0;
    let totalShippingAll = 0;

    editState.deletedOrderIds.forEach((oid) => {
      promises.push(remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${oid}`)));
    });

    editState.stores.forEach((st, idx) => {
      const sb = calc.storeTotals[st.localKey];
      const isCanceled = getOrderStatusBucket(st.status) === "canceled";
      if (!isCanceled) {
        totalItemsSubtotalAll += sb.itemsSubtotal;
        totalShippingAll += sb.shippingCost;
      }

      const shipPerUnitExact = sb.storeQty > 0 ? sb.shippingCost / sb.storeQty : 0;
      const admPerUnitExact = !isCanceled ? calc.adminPerUnitExact : 0;

      const normalizedItems = st.items.map((it) => {
        const qty = Math.max(1, Number(it.qty) || 1);
        const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
        const subtotal = qty * unitPrice;
        const matchedProd = productsList.find(
          (p) => (p.name || "").trim().toLowerCase() === it.name.trim().toLowerCase()
        );
        return {
          name: it.name.trim(),
          productId: matchedProd ? matchedProd.id : it.productId || "",
          qty,
          unitPrice,
          subtotal,
          shippingPerUnit: Math.round(shipPerUnitExact),
          adminPerUnit: Math.round(admPerUnitExact),
          allocatedShippingCost: Math.round(shipPerUnitExact * qty),
          allocatedAdminFee: Math.round(admPerUnitExact * qty),
          allocatedExtraCost: Math.round((shipPerUnitExact + admPerUnitExact) * qty),
          estimatedModalPerUnit: Math.round(unitPrice + shipPerUnitExact + admPerUnitExact)
        };
      });

      const orderId =
        st.orderId || push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders`)).key;
      orderIds.push(orderId);

      const payload = {
        id: orderId,
        checkoutId,
        checkoutDate: editState.checkoutDate,
        via: st.via,
        supplierName: st.supplierName.trim(),
        shippingCost: sb.shippingCost,
        shippingPerUnit: sb.shippingPerUnit,
        allocatedAdminFee: sb.allocatedAdmin,
        adminPerUnit: sb.adminPerUnit,
        itemsSubtotal: sb.itemsSubtotal,
        storeTotal: sb.itemsSubtotal + sb.shippingCost + sb.allocatedAdmin,
        totalQty: sb.storeQty,
        items: normalizedItems,
        status: st.status,
        arrivalNote: st.arrivalNote || "",
        arrivedAt: st.arrivedAt || 0,
        cancelReason: st.cancelReason || "",
        createdAt: st.createdAt || now + idx,
        updatedAt: now
      };
      if (st.lockedModalCalc) payload.lockedModalCalc = st.lockedModalCalc;

      promises.push(set(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders/${orderId}`), payload));
    });

    promises.push(
      set(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/checkouts/${checkoutId}`), {
        id: checkoutId,
        checkoutDate: editState.checkoutDate,
        totalItemsSubtotal: totalItemsSubtotalAll,
        totalShipping: totalShippingAll,
        adminFee: calc.adminFee,
        adminPerUnit: calc.totalActiveUnits > 0 ? Math.round(calc.adminPerUnitExact) : 0,
        totalUnitsAll: calc.totalActiveUnits,
        grandTotal: calc.grandTotal,
        storeCount: editState.stores.length,
        orderIds,
        createdAt: editState.createdAt || now,
        updatedAt: now
      })
    );

    await Promise.all(promises);
    document.getElementById("modal-paket-edit")?.classList.add("hidden");
    ctx.showToast(`Perubahan pada ID Trx ${editState.displayId} berhasil disimpan!`, "success");
    editState = null;
  } catch (err) {
    console.error("Save edit trx error:", err);
    ctx.showToast("Gagal menyimpan perubahan transaksi.", "error");
  } finally {
    btn.disabled = false;
  }
}

// --- Bind Events Sekali Saja (Anti-Crash) ---
function bindEventsOnce() {
  if (initializedEvents) return;
  initializedEvents = true;

  const viewEl = document.getElementById("view-paket");
  if (viewEl && typeof MutationObserver !== "undefined") {
    const obs = new MutationObserver(() => {
      if (!viewEl.classList.contains("hidden")) {
        setTimeout(() => renderKpiAndCounters(buildGroupedTransactions()), 70);
      }
    });
    obs.observe(viewEl, { attributes: true, attributeFilter: ["class"] });
  }

  document.querySelectorAll(".paket-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeStatusFilter = btn.dataset.paketFilter;
      document.querySelectorAll(".paket-filter-btn").forEach((b) => {
        const k = b.dataset.paketFilter;
        const active = k === activeStatusFilter;
        if (k === "all") {
          b.className = active
            ? "paket-filter-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-brand-600 to-indigo-600 text-white shadow-sm shadow-brand-600/25 transition"
            : "paket-filter-btn px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition";
        } else if (k === "pending") {
          b.className = active
            ? "paket-filter-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-sm shadow-amber-500/25 transition inline-flex items-center gap-1.5"
            : "paket-filter-btn px-4 py-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition inline-flex items-center gap-1.5";
        } else if (k === "done") {
          b.className = active
            ? "paket-filter-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm shadow-emerald-600/25 transition inline-flex items-center gap-1.5"
            : "paket-filter-btn px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition inline-flex items-center gap-1.5";
        } else {
          b.className = active
            ? "paket-filter-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-rose-500 to-red-600 text-white shadow-sm shadow-rose-500/25 transition inline-flex items-center gap-1.5"
            : "paket-filter-btn px-4 py-2 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition inline-flex items-center gap-1.5";
        }
      });
      renderPaketPage();
    });
  });

  document.getElementById("paket-search")?.addEventListener("input", (e) => {
    searchQuery = e.target.value || "";
    renderPaketPage();
  });

  document.getElementById("btn-paket-go-kulakan")?.addEventListener("click", () => {
    ctx.onNavigate("kulakan");
  });

  document.getElementById("btn-paket-bulk-clear")?.addEventListener("click", () => {
    selectedTrxIds.clear();
    renderPaketPage();
  });

  document.getElementById("btn-paket-bulk-delete")?.addEventListener("click", () => {
    const groups = buildGroupedTransactions();
    const targets = [];
    groups.forEach((dg) => {
      dg.transactions.forEach((t) => {
        if (selectedTrxIds.has(t.trxKey)) targets.push(t);
      });
    });
    confirmDeleteTransactions(targets);
  });

  // Modal Konfirmasi Datang
  const arriveModal = document.getElementById("modal-paket-arrive");
  const closeArrive = () => {
    currentArriveContext = null;
    arriveModal?.classList.add("hidden");
  };
  document.getElementById("btn-close-arrive")?.addEventListener("click", closeArrive);
  document.getElementById("btn-cancel-arrive")?.addEventListener("click", closeArrive);
  arriveModal?.addEventListener("click", (e) => {
    if (e.target === arriveModal) closeArrive();
  });
  document.getElementById("arrive-form")?.addEventListener("submit", submitArriveConfirmation);

  // Modal Edit Transaksi
  const editModal = document.getElementById("modal-paket-edit");
  const closeEdit = () => {
    editState = null;
    editModal?.classList.add("hidden");
  };
  document.getElementById("btn-close-paket-edit")?.addEventListener("click", closeEdit);
  document.getElementById("btn-cancel-paket-edit")?.addEventListener("click", closeEdit);
  editModal?.addEventListener("click", (e) => {
    if (e.target === editModal) closeEdit();
  });

  document.getElementById("edit-trx-date")?.addEventListener("change", (e) => {
    if (editState) editState.checkoutDate = e.target.value;
  });
  document.getElementById("edit-trx-admin")?.addEventListener("input", (e) => {
    if (editState) {
      editState.adminFee = Math.max(0, parseInt(e.target.value, 10) || 0);
      updateEditTotalsDom();
    }
  });
  document.getElementById("btn-edit-trx-add-store")?.addEventListener("click", () => {
    if (!editState) return;
    editState.stores.push({
      localKey: `es_${editSeq++}`,
      orderId: "",
      status: "dikirim",
      via: "Shopee",
      supplierName: "",
      shippingCost: 0,
      arrivalNote: "",
      arrivedAt: 0,
      cancelReason: "",
      lockedModalCalc: null,
      createdAt: Date.now(),
      items: [{ localKey: `ei_${editSeq++}`, name: "", productId: "", qty: 1, unitPrice: 0 }]
    });
    renderEditTrxStores();
  });
  document.getElementById("btn-save-paket-edit")?.addEventListener("click", saveEditTrxModal);
}

// --- Public Init ---
export function initPaket({ uid, storeId, showToast, onNavigate }) {
  ctx = {
    uid,
    storeId,
    showToast: showToast || (() => {}),
    onNavigate: onNavigate || (() => {})
  };

  bindEventsOnce();

  if (unsubOrders) unsubOrders();
  if (unsubCheckouts) unsubCheckouts();
  if (unsubProducts) unsubProducts();

  const ordersRef = ref(db, `users/${uid}/storeData/${storeId}/orders`);
  const checkoutsRef = ref(db, `users/${uid}/storeData/${storeId}/checkouts`);
  const productsRef = ref(db, `users/${uid}/storeData/${storeId}/products`);

  unsubOrders = onValue(ordersRef, (snap) => {
    ordersMap = snap.exists() ? snap.val() : {};
    renderPaketPage();
  });

  unsubCheckouts = onValue(checkoutsRef, (snap) => {
    checkoutsMap = snap.exists() ? snap.val() : {};
    renderPaketPage();
  });

  unsubProducts = onValue(productsRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    productsList = Object.entries(raw).map(([id, p]) => ({ id, ...p }));
  });
}

export function stopPaket() {
  if (unsubOrders) unsubOrders();
  if (unsubCheckouts) unsubCheckouts();
  if (unsubProducts) unsubProducts();
}