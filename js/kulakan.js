import { db } from "./firebase-config.js";
import {
  ref,
  push,
  set,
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

const STORE_CARD_ACCENTS = [
  { topBar: "from-[#155DFC] to-[#4F46E5]", iconBg: "bg-brand-50 text-brand-600 border-brand-200/80", titleColor: "text-brand-700" },
  { topBar: "from-[#7C3AED] to-[#C026D3]", iconBg: "bg-violet-50 text-violet-600 border-violet-200/80", titleColor: "text-violet-700" },
  { topBar: "from-[#0D9488] to-[#10B981]", iconBg: "bg-teal-50 text-teal-600 border-teal-200/80", titleColor: "text-teal-700" },
  { topBar: "from-[#F97316] to-[#F59E0B]", iconBg: "bg-orange-50 text-orange-600 border-orange-200/80", titleColor: "text-orange-700" },
  { topBar: "from-[#E11D48] to-[#EC4899]", iconBg: "bg-rose-50 text-rose-600 border-rose-200/80", titleColor: "text-rose-700" }
];

let ctx = {
  uid: null,
  storeId: null,
  showToast: () => {}
};

let initializedEvents = false;
let unsubProducts = null;
let unsubOrders = null;

let existingProducts = [];
let knownSuppliers = new Set();
let uidSeq = 1;
let lastGrandTotal = -1;

let checkoutStores = [];

// --- Helpers ---
function nextKey(prefix) {
  return `${prefix}_${Date.now()}_${uidSeq++}`;
}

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

function getTodayIsoDate() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function createEmptyItem() {
  return {
    key: nextKey("itm"),
    name: "",
    qty: 1,
    unitPrice: 0
  };
}

function createEmptyStore() {
  return {
    key: nextKey("st"),
    via: "Shopee",
    supplierName: "",
    shippingCost: 0,
    items: [createEmptyItem()]
  };
}

function fireSuccessConfetti() {
  if (typeof window.confetti === "function") {
    window.confetti({
      particleCount: 46,
      spread: 60,
      origin: { y: 0.75 },
      colors: ["#155DFC", "#10B981", "#8B5CF6", "#F59E0B"]
    });
  }
}

// --- Engine Kalkulasi Otomatis (Admin Rata All Qty + Ongkir Rata Qty Per Toko) ---
function getAdminFee() {
  const el = document.getElementById("kulakan-admin-fee");
  return Math.max(0, parseInt(el?.value, 10) || 0);
}

function computeTotals() {
  let totalItemsSubtotal = 0;
  let totalShipping = 0;
  let totalItemRows = 0;
  let totalUnitsAll = 0;

  // Pass 1: Kumpulkan subtotal barang & total qty tiap toko serta total qty gabungan
  const prelim = checkoutStores.map((st) => {
    let itemsSubtotal = 0;
    let totalQty = 0;

    st.items.forEach((it) => {
      const qty = Math.max(0, Number(it.qty) || 0);
      const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
      itemsSubtotal += qty * unitPrice;
      totalQty += qty;
    });

    const shippingCost = Math.max(0, Number(st.shippingCost) || 0);
    totalItemsSubtotal += itemsSubtotal;
    totalShipping += shippingCost;
    totalItemRows += st.items.length;
    totalUnitsAll += totalQty;

    return { st, itemsSubtotal, shippingCost, totalQty };
  });

  const adminFee = getAdminFee();
  const grandTotal = totalItemsSubtotal + totalShipping + adminFee;

  // Biaya Admin dibagi rata ke SELURUH total qty dari semua toko
  const adminPerUnitExact = totalUnitsAll > 0 ? adminFee / totalUnitsAll : 0;
  const adminPerUnitRounded = Math.round(adminPerUnitExact);

  // Cari toko terakhir yang memiliki qty > 0 untuk menampung sisa pembulatan admin
  let lastActiveStoreIdx = -1;
  prelim.forEach((entry, idx) => {
    if (entry.totalQty > 0) lastActiveStoreIdx = idx;
  });

  let remainingAdminAll = adminFee;
  const itemBreakdownMap = {};

  // Pass 2: Alokasi Biaya Admin per toko (berdasarkan qty) & Ongkir per barang (rata qty di toko tsb)
  const storeBreakdowns = prelim.map((entry, idx) => {
    const { st, itemsSubtotal, shippingCost, totalQty } = entry;

    let allocatedAdmin = 0;
    if (adminFee > 0 && totalQty > 0) {
      if (idx === lastActiveStoreIdx) {
        allocatedAdmin = remainingAdminAll;
        remainingAdminAll = 0;
      } else {
        allocatedAdmin = Math.min(remainingAdminAll, Math.round(adminPerUnitExact * totalQty));
        remainingAdminAll = Math.max(0, remainingAdminAll - allocatedAdmin);
      }
    }

    // Ongkir toko dibagi rata ke total qty barang di toko ini saja
    const shippingPerUnitExact = totalQty > 0 ? shippingCost / totalQty : 0;
    const shippingPerUnitRounded = Math.round(shippingPerUnitExact);

    // Cari baris barang terakhir di toko ini yang qty > 0 untuk sisa pembulatan
    let lastActiveItemIdx = -1;
    st.items.forEach((it, i) => {
      if ((Number(it.qty) || 0) > 0) lastActiveItemIdx = i;
    });

    let remainingStoreShipping = shippingCost;
    let remainingStoreAdmin = allocatedAdmin;

    const itemDetails = st.items.map((it, itemIdx) => {
      const qty = Math.max(0, Number(it.qty) || 0);
      const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
      const subtotal = qty * unitPrice;

      let allocatedShippingCost = 0;
      let allocatedItemAdmin = 0;

      if (qty > 0) {
        if (itemIdx === lastActiveItemIdx) {
          allocatedShippingCost = remainingStoreShipping;
          remainingStoreShipping = 0;

          allocatedItemAdmin = remainingStoreAdmin;
          remainingStoreAdmin = 0;
        } else {
          allocatedShippingCost = Math.min(
            remainingStoreShipping,
            Math.round(shippingPerUnitExact * qty)
          );
          remainingStoreShipping = Math.max(0, remainingStoreShipping - allocatedShippingCost);

          allocatedItemAdmin = Math.min(
            remainingStoreAdmin,
            Math.round(adminPerUnitExact * qty)
          );
          remainingStoreAdmin = Math.max(0, remainingStoreAdmin - allocatedItemAdmin);
        }
      }

      const allocatedExtraCost = allocatedShippingCost + allocatedItemAdmin;
      const estimatedModalPerUnit =
        qty > 0 ? Math.round((subtotal + allocatedExtraCost) / qty) : unitPrice;

      const detail = {
        key: it.key,
        name: it.name.trim(),
        qty,
        unitPrice,
        subtotal,
        shippingPerUnit: qty > 0 ? Math.round(allocatedShippingCost / qty) : 0,
        adminPerUnit: qty > 0 ? Math.round(allocatedItemAdmin / qty) : 0,
        allocatedShippingCost,
        allocatedAdminFee: allocatedItemAdmin,
        allocatedExtraCost,
        estimatedModalPerUnit
      };
      itemBreakdownMap[it.key] = detail;
      return detail;
    });

    return {
      key: st.key,
      itemsSubtotal,
      shippingCost,
      shippingPerUnit: shippingPerUnitRounded,
      allocatedAdmin,
      adminPerUnit: adminPerUnitRounded,
      totalQty,
      storeSubtotal: itemsSubtotal + shippingCost,
      storeGrandTotal: itemsSubtotal + shippingCost + allocatedAdmin,
      itemDetails
    };
  });

  return {
    storeBreakdowns,
    itemBreakdownMap,
    totalItemsSubtotal,
    totalShipping,
    adminFee,
    adminPerUnit: adminPerUnitRounded,
    grandTotal,
    totalItemRows,
    totalUnitsAll
  };
}

function updateSummaryDomOnly() {
  const totals = computeTotals();

  // 1. Update Subtotal & Estimasi Modal per baris barang secara live
  Object.values(totals.itemBreakdownMap).forEach((it) => {
    const subEl = document.querySelector(`[data-item-subtotal="${it.key}"]`);
    if (subEl) subEl.textContent = formatRupiah(it.subtotal);

    const modalEl = document.querySelector(`[data-item-modal="${it.key}"]`);
    if (modalEl) {
      const extras = [];
      if (it.shippingPerUnit > 0) extras.push(`+Ongkir ${formatRupiah(it.shippingPerUnit)}`);
      if (it.adminPerUnit > 0) extras.push(`+Admin ${formatRupiah(it.adminPerUnit)}`);

      if (extras.length > 0 && it.qty > 0) {
        modalEl.textContent = `Est. Modal/unit: ${formatRupiah(it.estimatedModalPerUnit)} (${extras.join(" · ")})`;
        modalEl.className = "text-[11px] font-semibold text-violet-600";
      } else {
        modalEl.textContent = `Modal/unit: ${formatRupiah(it.estimatedModalPerUnit)}`;
        modalEl.className = "text-[11px] font-medium text-slate-400";
      }
    }
  });

  // 2. Update Rincian Subtotal per kartu toko
  totals.storeBreakdowns.forEach((sb) => {
    const qtyBadge = document.querySelector(`[data-store-qty="${sb.key}"]`);
    if (qtyBadge) qtyBadge.textContent = `${sb.totalQty} unit`;

    const subEl = document.querySelector(`[data-store-subtotal="${sb.key}"]`);
    if (subEl) subEl.textContent = formatRupiah(sb.storeSubtotal);

    const detailEl = document.querySelector(`[data-store-breakdown="${sb.key}"]`);
    if (detailEl) {
      const parts = [`Barang ${formatRupiah(sb.itemsSubtotal)}`];
      if (sb.shippingCost > 0) {
        parts.push(`Ongkir ${formatRupiah(sb.shippingCost)} (${formatRupiah(sb.shippingPerUnit)}/unit)`);
      }
      if (sb.allocatedAdmin > 0) {
        parts.push(`Porsi Admin ${formatRupiah(sb.allocatedAdmin)} (${formatRupiah(sb.adminPerUnit)}/unit)`);
      }
      detailEl.textContent = parts.join(" + ");
    }
  });

  // 3. Update Badge Header & Floating Bar Bawah
  const badge = document.getElementById("kulakan-badge-summary");
  if (badge) {
    badge.textContent = `${checkoutStores.length} Toko · ${totals.totalItemRows} Barang (${totals.totalUnitsAll} unit)`;
  }

  document.getElementById("kulakan-summary-items").textContent = formatRupiah(totals.totalItemsSubtotal);
  document.getElementById("kulakan-summary-shipping").textContent = formatRupiah(totals.totalShipping);
  document.getElementById("kulakan-summary-admin").textContent =
    totals.adminFee > 0 && totals.totalUnitsAll > 0
      ? `${formatRupiah(totals.adminFee)} (${formatRupiah(totals.adminPerUnit)}/unit)`
      : formatRupiah(totals.adminFee);

  const metaEl = document.getElementById("kulakan-summary-meta");
  if (metaEl) {
    metaEl.textContent = `Total Belanja (${checkoutStores.length} Toko · ${totals.totalUnitsAll} Unit)`;
  }

  const grandEl = document.getElementById("kulakan-summary-grand");
  if (grandEl) {
    grandEl.textContent = formatRupiah(totals.grandTotal);
    if (lastGrandTotal !== -1 && lastGrandTotal !== totals.grandTotal) {
      grandEl.classList.remove("animate-total-pop");
      void grandEl.offsetWidth;
      grandEl.classList.add("animate-total-pop");
    }
    lastGrandTotal = totals.grandTotal;
  }
}

// --- Render Kartu-Kartu Toko Supplier ---
function renderStoresForm() {
  const container = document.getElementById("kulakan-stores-container");
  if (!container) return;

  container.innerHTML = "";
  const canDeleteStore = checkoutStores.length > 1;

  checkoutStores.forEach((store, storeIdx) => {
    const accent = STORE_CARD_ACCENTS[storeIdx % STORE_CARD_ACCENTS.length];
    const canDeleteItem = store.items.length > 1;

    const card = document.createElement("div");
    card.dataset.storeKey = store.key;
    card.className =
      "relative bg-white rounded-2xl border border-slate-200 shadow-[0_8px_28px_-12px_rgba(15,23,42,0.1)] overflow-hidden";

    card.innerHTML = `
      <!-- Strip Aksen Warna Atas -->
      <div class="h-1.5 w-full bg-gradient-to-r ${accent.topBar}"></div>

      <!-- Header Toko -->
      <div class="px-5 md:px-6 py-4 border-b border-slate-100 bg-white flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl border ${accent.iconBg} flex items-center justify-center shrink-0">
            <i data-lucide="store" class="w-4 h-4"></i>
          </div>
          <h3 class="text-sm font-extrabold ${accent.titleColor}">Toko #${storeIdx + 1}</h3>
          <span data-store-qty="${store.key}" class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">
            0 unit
          </span>
        </div>

        <button type="button" data-action="remove-store" ${!canDeleteStore ? "disabled" : ""}
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50/50 hover:bg-red-50 text-red-600 text-xs font-bold transition disabled:opacity-35 disabled:cursor-not-allowed">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          <span>Hapus Toko</span>
        </button>
      </div>

      <!-- Body Toko -->
      <div class="p-5 md:p-6 space-y-4">
        <!-- Row 1: Via/Sumber & Nama Toko -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label class="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              <span class="text-sm leading-none">🌐</span>
              <span>Via / Sumber</span>
            </label>
            <div class="relative">
              <select data-field="via"
                class="appearance-none w-full h-[42px] pl-3.5 pr-9 rounded-xl border border-slate-200 bg-slate-50/40 focus:bg-white text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 cursor-pointer transition">
                ${VIA_OPTIONS.map(
                  (opt) => `<option value="${escapeHtml(opt)}" ${store.via === opt ? "selected" : ""}>${escapeHtml(opt)}</option>`
                ).join("")}
              </select>
              <i data-lucide="chevron-down" class="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"></i>
            </div>
          </div>

          <div>
            <label class="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              <span class="text-sm leading-none">🏪</span>
              <span>Nama Toko / Supplier <span class="text-red-500">*</span></span>
            </label>
            <input type="text" data-field="supplierName" maxlength="60" list="kulakan-supplier-datalist"
              value="${escapeHtml(store.supplierName)}" placeholder="Ketik atau pilih toko..."
              class="w-full h-[42px] px-3.5 rounded-xl border border-slate-200 bg-slate-50/40 focus:bg-white text-sm font-semibold text-slate-800 placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 transition" />
          </div>
        </div>

        <!-- Row 2: Highlight Ongkos Kirim Per Toko -->
        <div class="p-4 rounded-2xl bg-[#FFFBEB] border border-amber-200/90 space-y-2">
          <label class="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800">
            <span class="text-sm leading-none">🚚</span>
            <span>Ongkos Kirim (Per Toko / Transaksi)</span>
          </label>
          <div class="flex items-stretch h-[42px] rounded-xl border border-amber-200 bg-white focus-within:ring-2 focus-within:ring-amber-500/25 focus-within:border-amber-500 overflow-hidden transition">
            <span class="px-3.5 bg-amber-100/70 border-r border-amber-200 text-xs font-bold text-amber-700 flex items-center select-none">Rp</span>
            <input type="number" min="0" data-field="shippingCost"
              value="${store.shippingCost || ""}" placeholder="0"
              class="flex-1 w-full px-3.5 bg-transparent text-sm font-bold text-slate-800 placeholder:text-slate-400 focus:outline-none" />
          </div>
          <p class="text-[11px] font-medium text-amber-700/90">
            Satu biaya ongkir dibagi rata ke seluruh total qty barang dari toko ini.
          </p>
        </div>

        <!-- Row 3: Daftar Barang di Toko Ini -->
        <div class="p-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 space-y-3.5" data-items-list>
          ${store.items
            .map(
              (item, itemIdx) => `
            <div class="space-y-2 ${itemIdx > 0 ? "pt-3.5 border-t border-slate-200/80" : ""}" data-item-key="${item.key}">
              <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div class="md:col-span-6">
                  <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                    Nama Barang <span class="text-red-500">*</span>
                  </label>
                  <input type="text" data-item-field="name" maxlength="80" list="kulakan-product-datalist"
                    value="${escapeHtml(item.name)}" placeholder="Nama barang"
                    class="w-full h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 transition" />
                </div>

                <div class="grid grid-cols-12 md:col-span-6 gap-2.5 items-end">
                  <div class="col-span-4">
                    <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Qty
                    </label>
                    <input type="number" min="1" data-item-field="qty"
                      value="${item.qty}"
                      class="w-full h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 transition" />
                  </div>

                  <div class="col-span-6">
                    <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Harga Satuan
                    </label>
                    <div class="flex items-stretch h-[40px] rounded-xl border border-slate-200 bg-white focus-within:ring-2 focus-within:ring-brand-600/20 focus-within:border-brand-600 overflow-hidden transition">
                      <span class="px-2.5 bg-slate-100 border-r border-slate-200 text-xs font-bold text-slate-500 flex items-center select-none">Rp</span>
                      <input type="number" min="0" data-item-field="unitPrice"
                        value="${item.unitPrice || ""}" placeholder="0"
                        class="flex-1 w-full px-3 bg-transparent text-sm font-bold text-slate-800 placeholder:text-slate-400 focus:outline-none" />
                    </div>
                  </div>

                  <div class="col-span-2 flex justify-end">
                    <button type="button" data-action="remove-item" data-item-key="${item.key}" title="Hapus barang" ${!canDeleteItem ? "disabled" : ""}
                      class="w-10 h-[40px] rounded-xl border border-red-200 bg-white hover:bg-red-50 text-red-500 flex items-center justify-center transition disabled:opacity-35 disabled:cursor-not-allowed">
                      <i data-lucide="x" class="w-4 h-4"></i>
                    </button>
                  </div>
                </div>
              </div>

              <!-- Live Strip Kalkulasi Baris Barang -->
              <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-white border border-slate-100 text-[11px]">
                <span data-item-modal="${item.key}" class="font-medium text-slate-400">Modal/unit: Rp 0</span>
                <span class="text-slate-500">
                  Subtotal Baris: <strong data-item-subtotal="${item.key}" class="text-slate-900 font-extrabold ml-1">Rp 0</strong>
                </span>
              </div>
            </div>`
            )
            .join("")}
        </div>

        <!-- Footer Kartu Toko -->
        <div class="pt-1 flex flex-wrap items-center justify-between gap-3">
          <button type="button" data-action="add-item"
            class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-bold shadow-sm shadow-emerald-600/25 hover:-translate-y-0.5 transition-all">
            <i data-lucide="package-plus" class="w-4 h-4"></i>
            <span>+ Tambah Barang Lain</span>
          </button>

          <div class="text-right">
            <div class="text-xs text-slate-500">
              Subtotal Toko: <span data-store-subtotal="${store.key}" class="text-base font-extrabold text-slate-900 ml-1">Rp 0</span>
            </div>
            <p data-store-breakdown="${store.key}" class="text-[10px] font-medium text-slate-400 mt-0.5"></p>
          </div>
        </div>
      </div>
    `;

    // Bind event per toko
    card.querySelector('[data-field="via"]').addEventListener("change", (e) => {
      store.via = e.target.value;
    });

    card.querySelector('[data-field="supplierName"]').addEventListener("input", (e) => {
      store.supplierName = e.target.value;
    });

    card.querySelector('[data-field="shippingCost"]').addEventListener("input", (e) => {
      store.shippingCost = Math.max(0, parseInt(e.target.value, 10) || 0);
      updateSummaryDomOnly();
    });

    card.querySelector('[data-action="remove-store"]').addEventListener("click", () => {
      if (checkoutStores.length <= 1) return;
      checkoutStores = checkoutStores.filter((s) => s.key !== store.key);
      renderStoresForm();
    });

    card.querySelector('[data-action="add-item"]').addEventListener("click", () => {
      store.items.push(createEmptyItem());
      renderStoresForm();
      const lastInput = container.querySelector(`[data-store-key="${store.key}"] [data-item-key]:last-child [data-item-field="name"]`);
      if (lastInput) lastInput.focus();
    });

    // Bind event per baris barang
    card.querySelectorAll("[data-item-key]").forEach((rowEl) => {
      const itemKey = rowEl.dataset.itemKey;
      const itemObj = store.items.find((it) => it.key === itemKey);
      if (!itemObj) return;

      const nameInput = rowEl.querySelector('[data-item-field="name"]');
      const qtyInput = rowEl.querySelector('[data-item-field="qty"]');
      const priceInput = rowEl.querySelector('[data-item-field="unitPrice"]');
      const removeBtn = rowEl.querySelector('[data-action="remove-item"]');

      if (nameInput) {
        nameInput.addEventListener("input", (e) => {
          itemObj.name = e.target.value;
        });
      }
      if (qtyInput) {
        qtyInput.addEventListener("input", (e) => {
          itemObj.qty = Math.max(0, parseInt(e.target.value, 10) || 0);
          updateSummaryDomOnly();
        });
      }
      if (priceInput) {
        priceInput.addEventListener("input", (e) => {
          itemObj.unitPrice = Math.max(0, parseInt(e.target.value, 10) || 0);
          updateSummaryDomOnly();
        });
      }
      if (removeBtn) {
        removeBtn.addEventListener("click", () => {
          if (store.items.length <= 1) return;
          store.items = store.items.filter((it) => it.key !== itemKey);
          renderStoresForm();
        });
      }
    });

    container.appendChild(card);
  });

  updateSummaryDomOnly();
  if (window.lucide) lucide.createIcons();
}

// --- Populate Datalist Autocomplete ---
function renderDatalists() {
  const supEl = document.getElementById("kulakan-supplier-datalist");
  if (supEl) {
    supEl.innerHTML = [...knownSuppliers]
      .sort()
      .map((s) => `<option value="${escapeHtml(s)}"></option>`)
      .join("");
  }

  const prodEl = document.getElementById("kulakan-product-datalist");
  if (prodEl) {
    const names = [...new Set(existingProducts.map((p) => p.name).filter(Boolean))].sort();
    prodEl.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
  }
}

// --- Reset Form ---
function resetKulakanForm() {
  const dateInput = document.getElementById("kulakan-date");
  const adminInput = document.getElementById("kulakan-admin-fee");
  if (dateInput) dateInput.value = getTodayIsoDate();
  if (adminInput) adminInput.value = "0";
  lastGrandTotal = -1;
  checkoutStores = [createEmptyStore()];
  renderStoresForm();
}

// --- Simpan Transaksi Checkout Multi-Toko ke Firebase ---
async function submitCheckout() {
  if (!ctx.uid || !ctx.storeId) return;

  const checkoutDate = document.getElementById("kulakan-date").value || getTodayIsoDate();

  for (let i = 0; i < checkoutStores.length; i++) {
    const st = checkoutStores[i];
    if (!st.supplierName.trim()) {
      ctx.showToast(`Nama toko pada Toko #${i + 1} wajib diisi.`, "error");
      const input = document.querySelector(`[data-store-key="${st.key}"] [data-field="supplierName"]`);
      if (input) input.focus();
      return;
    }

    for (let j = 0; j < st.items.length; j++) {
      const it = st.items[j];
      if (!it.name.trim()) {
        ctx.showToast(`Nama barang ke-${j + 1} di Toko #${i + 1} wajib diisi.`, "error");
        const input = document.querySelector(
          `[data-store-key="${st.key}"] [data-item-key="${it.key}"] [data-item-field="name"]`
        );
        if (input) input.focus();
        return;
      }
      if ((Number(it.qty) || 0) < 1) {
        ctx.showToast(`Qty "${it.name}" di Toko #${i + 1} minimal 1.`, "error");
        return;
      }
    }
  }

  const btnSubmit = document.getElementById("btn-kulakan-submit");
  const btnSubmitText = document.getElementById("btn-kulakan-submit-text");
  btnSubmit.disabled = true;
  btnSubmitText.textContent = "Menyimpan...";

  try {
    const totals = computeTotals();
    const now = Date.now();
    const checkoutsRef = ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/checkouts`);
    const newCheckoutRef = push(checkoutsRef);
    const checkoutId = newCheckoutRef.key;

    const orderIds = [];
    const savePromises = [];

    checkoutStores.forEach((st, idx) => {
      const sb = totals.storeBreakdowns[idx];

      const normalizedItems = sb.itemDetails.map((detail) => {
        const matchedProd = existingProducts.find(
          (p) => p.name.trim().toLowerCase() === detail.name.toLowerCase()
        );
        return {
          name: detail.name,
          productId: matchedProd ? matchedProd.id : "",
          qty: detail.qty,
          unitPrice: detail.unitPrice,
          subtotal: detail.subtotal,
          shippingPerUnit: detail.shippingPerUnit,
          adminPerUnit: detail.adminPerUnit,
          allocatedShippingCost: detail.allocatedShippingCost,
          allocatedAdminFee: detail.allocatedAdminFee,
          allocatedExtraCost: detail.allocatedExtraCost,
          estimatedModalPerUnit: detail.estimatedModalPerUnit
        };
      });

      const orderRef = push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/orders`));
      const orderId = orderRef.key;
      orderIds.push(orderId);

      savePromises.push(
        set(orderRef, {
          id: orderId,
          checkoutId,
          checkoutDate,
          via: st.via,
          supplierName: st.supplierName.trim(),
          shippingCost: sb.shippingCost,
          shippingPerUnit: sb.shippingPerUnit,
          allocatedAdminFee: sb.allocatedAdmin,
          adminPerUnit: sb.adminPerUnit,
          itemsSubtotal: sb.itemsSubtotal,
          storeTotal: sb.storeGrandTotal,
          totalQty: sb.totalQty,
          items: normalizedItems,
          status: "dikirim",
          createdAt: now + idx,
          updatedAt: now + idx
        })
      );
    });

    savePromises.push(
      set(newCheckoutRef, {
        id: checkoutId,
        checkoutDate,
        totalItemsSubtotal: totals.totalItemsSubtotal,
        totalShipping: totals.totalShipping,
        adminFee: totals.adminFee,
        adminPerUnit: totals.adminPerUnit,
        totalUnitsAll: totals.totalUnitsAll,
        grandTotal: totals.grandTotal,
        storeCount: checkoutStores.length,
        orderIds,
        createdAt: now
      })
    );

    await Promise.all(savePromises);

    const savedCount = checkoutStores.length;
    resetKulakanForm();
    fireSuccessConfetti();
    ctx.showToast(
      `Checkout disimpan! ${savedCount} paket supplier masuk ke Tracking Paket.`,
      "success"
    );
  } catch (err) {
    console.error("Submit kulakan checkout error:", err);
    ctx.showToast("Gagal menyimpan transaksi checkout. Coba lagi.", "error");
  } finally {
    btnSubmit.disabled = false;
    btnSubmitText.textContent = "Simpan Transaksi Checkout";
  }
}

// --- Bind Global Events Sekali Saja ---
function bindEventsOnce() {
  if (initializedEvents) return;
  initializedEvents = true;

  document.getElementById("kulakan-admin-fee").addEventListener("input", updateSummaryDomOnly);

  document.getElementById("btn-kulakan-add-store").addEventListener("click", () => {
    const newStore = createEmptyStore();
    checkoutStores.push(newStore);
    renderStoresForm();

    const newCard = document.querySelector(`[data-store-key="${newStore.key}"]`);
    if (newCard) {
      newCard.scrollIntoView({ behavior: "smooth", block: "center" });
      const supInput = newCard.querySelector('[data-field="supplierName"]');
      if (supInput) setTimeout(() => supInput.focus(), 250);
    }
  });

  document.getElementById("btn-kulakan-reset").addEventListener("click", () => {
    resetKulakanForm();
    ctx.showToast("Form kulakan telah direset.", "success");
  });

  document.getElementById("btn-kulakan-submit").addEventListener("click", submitCheckout);
}

// --- Public Init ---
export function initKulakan({ uid, storeId, showToast }) {
  ctx = {
    uid,
    storeId,
    showToast: showToast || (() => {})
  };

  bindEventsOnce();
  knownSuppliers.clear();
  resetKulakanForm();

  if (unsubProducts) unsubProducts();
  if (unsubOrders) unsubOrders();

  const productsRef = ref(db, `users/${uid}/storeData/${storeId}/products`);
  const ordersRef = ref(db, `users/${uid}/storeData/${storeId}/orders`);

  unsubProducts = onValue(productsRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    existingProducts = Object.entries(raw).map(([id, item]) => ({
      id,
      name: item.name || "",
      batches: item.batches || []
    }));

    existingProducts.forEach((p) => {
      const list = Array.isArray(p.batches) ? p.batches : Object.values(p.batches || {});
      list.forEach((b) => {
        if (b?.supplier && b.supplier !== "Stok Awal" && b.supplier !== "Penyesuaian Stok") {
          knownSuppliers.add(b.supplier.trim());
        }
      });
    });

    renderDatalists();
  });

  unsubOrders = onValue(ordersRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    Object.values(raw || {}).forEach((ord) => {
      if (ord?.supplierName) knownSuppliers.add(ord.supplierName.trim());
    });
    renderDatalists();
  });
}

export function stopKulakan() {
  if (unsubProducts) unsubProducts();
  if (unsubOrders) unsubOrders();
}