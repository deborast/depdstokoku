import { db } from "./firebase-config.js";
import {
  ref,
  push,
  set,
  update,
  remove,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const ICON_PALETTES = [
  "bg-blue-50 text-blue-600 border-blue-100",
  "bg-amber-50 text-amber-600 border-amber-100",
  "bg-emerald-50 text-emerald-600 border-emerald-100",
  "bg-violet-50 text-violet-600 border-violet-100",
  "bg-pink-50 text-pink-600 border-pink-100",
  "bg-teal-50 text-teal-600 border-teal-100"
];

const PRODUCTS_PER_PAGE = 6;
const SALES_PER_PAGE = 8;

let ctx = {
  uid: null,
  storeId: null,
  showToast: () => {},
  onDataChange: () => {}
};

let products = [];
let sales = [];
let kasbonList = [];
let unsubProducts = null;
let unsubSales = null;
let unsubKasbon = null;
let initializedEvents = false;

let activeCategoryFilter = "all";
let activeSalesFilter = "all";
let currentProductsPage = 1;
let currentSalesPage = 1;

let createPhotoDataUrl = "";
let editPhotoDataUrl = "";
let currentDetailProductId = null;
let editingBatchId = null;
let pendingDeleteProduct = null;
let currentSellBatches = [];

const sparkCharts = {
  items: null,
  units: null,
  low: null,
  sales: null
};

// --- Helpers ---
function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatRupiah(num = 0) {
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

function formatDateShort(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

export function getStockStatus(stock, minStock) {
  const s = Number(stock) || 0;
  const m = Number(minStock) || 0;
  if (s <= 0) {
    return {
      key: "habis",
      label: "Habis",
      badge: "bg-slate-100 text-slate-600 border border-slate-200",
      text: "text-slate-500",
      accent: "bg-slate-400",
      boxBg: "bg-slate-100/80 border-slate-200/80"
    };
  }
  if (m > 0 && s <= Math.ceil(m / 2)) {
    return {
      key: "kritis",
      label: "Kritis",
      badge: "bg-red-50 text-red-600 border border-red-200/80",
      text: "text-red-600",
      accent: "bg-gradient-to-b from-red-500 to-rose-600",
      boxBg: "bg-red-50/70 border-red-200/70"
    };
  }
  if (m > 0 && s <= m) {
    return {
      key: "menipis",
      label: "Menipis",
      badge: "bg-amber-50 text-amber-700 border border-amber-200/80",
      text: "text-amber-600",
      accent: "bg-gradient-to-b from-amber-400 to-orange-500",
      boxBg: "bg-amber-50/70 border-amber-200/70"
    };
  }
  return {
    key: "aman",
    label: "Aman",
    badge: "bg-emerald-50 text-emerald-700 border border-emerald-200/80",
    text: "text-emerald-600",
    accent: "bg-gradient-to-b from-emerald-400 to-teal-500",
    boxBg: "bg-emerald-50/60 border-emerald-200/70"
  };
}

function getPaletteForItem(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % ICON_PALETTES.length;
  return ICON_PALETTES[Math.abs(hash) % ICON_PALETTES.length];
}

function compressImageFile(file, maxSize = 480, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Gagal membaca file gambar."));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error("File bukan gambar yang valid."));
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxSize) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const c = canvas.getContext("2d");
        c.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// Normalisasi & urutkan lapisan Batch FIFO (kedatangan terlama di index 0)
function normalizeBatches(product) {
  let list = [];
  if (Array.isArray(product.batches) && product.batches.length > 0) {
    list = product.batches;
  } else if (product.batches && typeof product.batches === "object") {
    list = Object.values(product.batches);
  } else if ((Number(product.stock) || 0) > 0) {
    list = [
      {
        batchId: `init_${product.id || "0"}`,
        supplier: "Stok Awal",
        modalPerUnit: Number(product.buyPrice) || 0,
        qtyInitial: Number(product.stock) || 0,
        qtyRemaining: Number(product.stock) || 0,
        source: "Stok Awal",
        createdAt: product.createdAt || Date.now()
      }
    ];
  }

  return list
    .map((b, idx) => {
      const qtyRemaining = Math.max(0, Number(b.qtyRemaining) || 0);
      const qtyInitial = Math.max(qtyRemaining, Number(b.qtyInitial) || qtyRemaining);
      return {
        batchId: b.batchId || `batch_${idx}_${b.createdAt || 0}`,
        supplier: (b.supplier || "Stok Awal").trim(),
        modalPerUnit: Math.max(0, Number(b.modalPerUnit) || 0),
        qtyInitial,
        qtyRemaining,
        source: b.source || (b.supplier === "Stok Awal" ? "Stok Awal" : "Kulakan Supplier"),
        createdAt: Number(b.createdAt) || 0
      };
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

// Hitung Nilai Stok (Modal FIFO) & Potensi Profit
function computeProductValuation(product) {
  const batches = normalizeBatches(product).filter((b) => b.qtyRemaining > 0);
  const totalStock = batches.reduce((sum, b) => sum + b.qtyRemaining, 0);
  const sellPrice = Number(product.sellPrice) || 0;

  const modalFifoTotal = batches.reduce((sum, b) => sum + b.qtyRemaining * b.modalPerUnit, 0);
  const avgModalPerUnit =
    totalStock > 0 ? Math.round(modalFifoTotal / totalStock) : Number(product.buyPrice) || 0;
  const potentialRevenue = totalStock * sellPrice;
  const potentialProfit = potentialRevenue - modalFifoTotal;
  const marginPct =
    potentialRevenue > 0 ? Math.round((potentialProfit / potentialRevenue) * 100) : 0;

  return {
    activeBatches: batches,
    totalStock,
    modalFifoTotal,
    avgModalPerUnit,
    potentialRevenue,
    potentialProfit,
    marginPct
  };
}

function fireSuccessConfetti() {
  if (typeof window.confetti === "function") {
    window.confetti({
      particleCount: 42,
      spread: 58,
      origin: { y: 0.72 },
      colors: ["#155DFC", "#10B981", "#8B5CF6", "#F59E0B"]
    });
  }
}

// --- ApexCharts Mini Sparklines ---
function upsertSparkline(key, elId, data, type = "area") {
  if (!window.ApexCharts) return;
  const viewInv = document.getElementById("view-inventaris");
  if (!viewInv || viewInv.classList.contains("hidden")) return;

  const container = document.getElementById(elId);
  if (!container) return;

  const safeData = data.length >= 2 ? data : data.length === 1 ? [0, data[0]] : [0, 0];

  if (sparkCharts[key]) {
    sparkCharts[key].updateSeries([{ data: safeData }]);
    return;
  }

  const options = {
    chart: {
      type,
      height: 36,
      sparkline: { enabled: true },
      animations: { enabled: true, speed: 500 }
    },
    series: [{ name: "Data", data: safeData }],
    stroke: {
      curve: "smooth",
      width: type === "bar" ? 0 : 2.2,
      colors: ["rgba(255,255,255,0.92)"]
    },
    fill:
      type === "bar"
        ? { opacity: 0.55, colors: ["#FFFFFF"] }
        : {
            type: "gradient",
            gradient: {
              shadeIntensity: 1,
              opacityFrom: 0.45,
              opacityTo: 0.02,
              stops: [0, 100]
            },
            colors: ["#FFFFFF"]
          },
    plotOptions: {
      bar: { columnWidth: "55%", borderRadius: 3 }
    },
    colors: ["#FFFFFF"],
    tooltip: {
      fixed: { enabled: false },
      x: { show: false },
      y: {
        title: { formatter: () => "" },
        formatter: (val) => Math.round(val).toLocaleString("id-ID")
      },
      theme: "dark"
    }
  };

  sparkCharts[key] = new window.ApexCharts(container, options);
  sparkCharts[key].render();
}

function renderAllSparklines() {
  const catCounts = {};
  products.forEach((p) => {
    const k = p.category || "Lainnya";
    catCounts[k] = (catCounts[k] || 0) + 1;
  });
  const itemsSeries = Object.values(catCounts).slice(-8);

  const unitsSeries = products
    .slice(0, 8)
    .reverse()
    .map((p) => Number(p.stock) || 0);

  const lowSeries = products
    .slice(0, 8)
    .reverse()
    .map((p) => Math.max(0, (Number(p.minStock) || 0) - (Number(p.stock) || 0)));

  const salesSeries = sales
    .slice(0, 8)
    .reverse()
    .map((s) => Number(s.subtotal) || 0);

  upsertSparkline("items", "spark-items", itemsSeries.length ? itemsSeries : [0, 0], "bar");
  upsertSparkline("units", "spark-units", unitsSeries.length ? unitsSeries : [0, 0], "area");
  upsertSparkline("low", "spark-low", lowSeries.length ? lowSeries : [0, 0], "bar");
  upsertSparkline("sales", "spark-sales", salesSeries.length ? salesSeries : [0, 0], "area");
}

// --- Bind Event UI Sekali Saja ---
function bindEventsOnce() {
  if (initializedEvents) return;
  initializedEvents = true;

  const viewInvEl = document.getElementById("view-inventaris");
  if (viewInvEl && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      if (!viewInvEl.classList.contains("hidden")) {
        setTimeout(renderAllSparklines, 60);
      }
    });
    observer.observe(viewInvEl, { attributes: true, attributeFilter: ["class"] });
  }

  // Toggle buka/tutup form input
  const btnToggleForm = document.getElementById("btn-toggle-input-form");
  const formBody = document.getElementById("inv-form-body");
  const formChevron = document.getElementById("inv-form-chevron");
  const formToggleLabel = document.getElementById("inv-form-toggle-label");

  btnToggleForm.addEventListener("click", () => {
    const isHidden = formBody.classList.toggle("hidden");
    formChevron.classList.toggle("rotate-180", isHidden);
    formToggleLabel.textContent = isHidden ? "Tampilkan Form" : "Sembunyikan";
  });

  // Live preview margin di form Input Stok
  const invBuyInput = document.getElementById("inv-buy-price");
  const invSellInput = document.getElementById("inv-price");
  const marginBadge = document.getElementById("inv-margin-preview");

  const updateMarginBadge = () => {
    const buy = parseInt(invBuyInput.value, 10) || 0;
    const sell = parseInt(invSellInput.value, 10) || 0;
    if (buy > 0 || sell > 0) {
      const diff = sell - buy;
      marginBadge.textContent = `Est. Untung: ${formatRupiah(diff)}/unit`;
      marginBadge.className =
        diff >= 0
          ? "px-3 py-1 rounded-full bg-emerald-100/80 border border-emerald-200 text-[11px] font-bold text-emerald-700"
          : "px-3 py-1 rounded-full bg-red-100/80 border border-red-200 text-[11px] font-bold text-red-600";
    } else {
      marginBadge.classList.add("hidden");
    }
  };
  invBuyInput.addEventListener("input", updateMarginBadge);
  invSellInput.addEventListener("input", updateMarginBadge);

  // Upload Foto Form Input Stok
  const invPhotoInput = document.getElementById("inv-photo-input");
  const invPhotoPreview = document.getElementById("inv-photo-preview");
  const invPhotoPlaceholder = document.getElementById("inv-photo-placeholder");
  const invBtnClearPhoto = document.getElementById("inv-btn-clear-photo");

  invPhotoInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      createPhotoDataUrl = await compressImageFile(file);
      invPhotoPreview.src = createPhotoDataUrl;
      invPhotoPreview.classList.remove("hidden");
      invPhotoPlaceholder.classList.add("hidden");
      invBtnClearPhoto.classList.remove("hidden");
    } catch (err) {
      ctx.showToast(err.message || "Gagal memproses foto.", "error");
    }
  });

  invBtnClearPhoto.addEventListener("click", () => {
    createPhotoDataUrl = "";
    invPhotoInput.value = "";
    invPhotoPreview.src = "";
    invPhotoPreview.classList.add("hidden");
    invPhotoPlaceholder.classList.remove("hidden");
    invBtnClearPhoto.classList.add("hidden");
  });

  // Submit Form Input Stok Baru
  const invForm = document.getElementById("inv-form");
  const invBtnSubmit = document.getElementById("inv-btn-submit");

  invForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!ctx.uid || !ctx.storeId) return;

    const name = document.getElementById("inv-name").value.trim();
    const category = document.getElementById("inv-category").value.trim();
    const supplier = document.getElementById("inv-supplier").value.trim() || "Stok Awal";
    const stock = Math.max(0, parseInt(document.getElementById("inv-stock").value, 10) || 0);
    const buyPrice = Math.max(0, parseInt(invBuyInput.value, 10) || 0);
    const sellPrice = Math.max(0, parseInt(invSellInput.value, 10) || 0);
    const minStock = Math.max(0, parseInt(document.getElementById("inv-min-stock").value, 10) || 0);

    if (!name || !category) {
      ctx.showToast("Nama barang dan kategori wajib diisi.", "error");
      return;
    }

    invBtnSubmit.disabled = true;
    try {
      const productsRef = ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products`);
      const newItemRef = push(productsRef);
      const now = Date.now();

      await set(newItemRef, {
        id: newItemRef.key,
        name,
        category,
        stock,
        buyPrice,
        sellPrice,
        minStock,
        photoUrl: createPhotoDataUrl || "",
        batches:
          stock > 0
            ? [
                {
                  batchId: `batch_${now}`,
                  supplier,
                  modalPerUnit: buyPrice,
                  qtyInitial: stock,
                  qtyRemaining: stock,
                  source: supplier === "Stok Awal" ? "Stok Awal" : "Kulakan Supplier",
                  createdAt: now
                }
              ]
            : [],
        createdAt: now,
        updatedAt: now
      });

      invForm.reset();
      document.getElementById("inv-stock").value = "0";
      document.getElementById("inv-min-stock").value = "5";
      marginBadge.classList.add("hidden");
      invBtnClearPhoto.click();
      currentProductsPage = 1;
      ctx.showToast(`"${name}" berhasil disimpan ke inventaris!`, "success");
    } catch (err) {
      console.error("Save product error:", err);
      ctx.showToast("Gagal menyimpan barang. Coba lagi.", "error");
    } finally {
      invBtnSubmit.disabled = false;
    }
  });

  // Tabs (Daftar Barang vs Daftar Terjual)
  const tabBtnProducts = document.getElementById("tab-btn-products");
  const tabBtnSales = document.getElementById("tab-btn-sales");
  const panelProducts = document.getElementById("inv-panel-products");
  const panelSales = document.getElementById("inv-panel-sales");
  const filtersBar = document.getElementById("inv-toolbar-filters");
  const salesFiltersBar = document.getElementById("inv-sales-filters");
  const categoryBar = document.getElementById("inv-category-bar");

  function setInvTab(tab) {
    const isProducts = tab === "products";
    panelProducts.classList.toggle("hidden", !isProducts);
    panelSales.classList.toggle("hidden", isProducts);
    filtersBar.classList.toggle("hidden", !isProducts);
    categoryBar.classList.toggle("hidden", !isProducts);
    salesFiltersBar.classList.toggle("hidden", isProducts);

    if (isProducts) {
      tabBtnProducts.className = "px-3.5 py-1.5 rounded-lg text-xs font-bold bg-white text-slate-900 shadow-sm transition flex items-center gap-1.5";
      tabBtnSales.className = "px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 transition flex items-center gap-1.5";
    } else {
      tabBtnSales.className = "px-3.5 py-1.5 rounded-lg text-xs font-bold bg-white text-slate-900 shadow-sm transition flex items-center gap-1.5";
      tabBtnProducts.className = "px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 transition flex items-center gap-1.5";
    }
  }

  tabBtnProducts.addEventListener("click", () => setInvTab("products"));
  tabBtnSales.addEventListener("click", () => setInvTab("sales"));

  // Filter Daftar Terjual
  document.querySelectorAll(".sales-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeSalesFilter = btn.dataset.salesFilter;
      currentSalesPage = 1;
      document.querySelectorAll(".sales-filter-btn").forEach((b) => {
        const key = b.dataset.salesFilter;
        const active = key === activeSalesFilter;
        if (key === "all") {
          b.className = active
            ? "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900 text-white transition"
            : "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition";
        } else if (key === "tunai") {
          b.className = active
            ? "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white shadow-sm transition"
            : "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition";
        } else {
          b.className = active
            ? "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 text-white shadow-sm transition"
            : "sales-filter-btn px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition";
        }
      });
      renderSalesTable();
    });
  });

  // Pencarian & Filter Status
  document.getElementById("inv-search").addEventListener("input", () => {
    currentProductsPage = 1;
    renderProductsList();
  });
  document.getElementById("inv-filter-status").addEventListener("change", () => {
    currentProductsPage = 1;
    renderProductsList();
  });

  // Pagination Buttons
  document.getElementById("btn-prod-prev").addEventListener("click", () => {
    if (currentProductsPage > 1) {
      currentProductsPage--;
      renderProductsList();
    }
  });
  document.getElementById("btn-prod-next").addEventListener("click", () => {
    currentProductsPage++;
    renderProductsList();
  });

  document.getElementById("btn-sales-prev").addEventListener("click", () => {
    if (currentSalesPage > 1) {
      currentSalesPage--;
      renderSalesTable();
    }
  });
  document.getElementById("btn-sales-next").addEventListener("click", () => {
    currentSalesPage++;
    renderSalesTable();
  });

  // Modal Detail Barang & Panel Supplier FIFO
  const detailModal = document.getElementById("modal-inv-detail");
  const closeDetail = () => {
    currentDetailProductId = null;
    editingBatchId = null;
    document.getElementById("batch-add-form").classList.add("hidden");
    detailModal.classList.add("hidden");
  };
  document.getElementById("btn-close-detail").addEventListener("click", closeDetail);
  detailModal.addEventListener("click", (e) => {
    if (e.target === detailModal) closeDetail();
  });
  document.getElementById("detail-btn-edit").addEventListener("click", () => {
    const item = products.find((p) => p.id === currentDetailProductId);
    closeDetail();
    if (item) openEditModal(item);
  });
  document.getElementById("detail-btn-sell").addEventListener("click", () => {
    const item = products.find((p) => p.id === currentDetailProductId);
    closeDetail();
    if (item) openSellModal(item);
  });

  // Form Tambah Batch Supplier di dalam Modal Detail
  const batchAddForm = document.getElementById("batch-add-form");
  const batchQtyInput = document.getElementById("batch-qty-input");
  const batchModalInput = document.getElementById("batch-modal-input");
  const batchAddPreview = document.getElementById("batch-add-preview");

  const updateBatchAddPreview = () => {
    const q = Math.max(0, parseInt(batchQtyInput.value, 10) || 0);
    const m = Math.max(0, parseInt(batchModalInput.value, 10) || 0);
    batchAddPreview.textContent = `Subtotal Modal: ${formatRupiah(q * m)}`;
  };
  batchQtyInput.addEventListener("input", updateBatchAddPreview);
  batchModalInput.addEventListener("input", updateBatchAddPreview);

  document.getElementById("btn-toggle-add-batch").addEventListener("click", () => {
    const item = products.find((p) => p.id === currentDetailProductId);
    const wasHidden = batchAddForm.classList.toggle("hidden");
    if (!wasHidden) {
      batchAddForm.reset();
      batchQtyInput.value = "1";
      batchModalInput.value = item && item.buyPrice > 0 ? String(item.buyPrice) : "";
      updateBatchAddPreview();
      document.getElementById("batch-supplier-input").focus();
    }
  });

  document.getElementById("btn-cancel-add-batch").addEventListener("click", () => {
    batchAddForm.classList.add("hidden");
  });

  batchAddForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!ctx.uid || !ctx.storeId || !currentDetailProductId) return;
    const item = products.find((p) => p.id === currentDetailProductId);
    if (!item) return;

    const supplier = document.getElementById("batch-supplier-input").value.trim();
    const qty = Math.max(1, parseInt(batchQtyInput.value, 10) || 0);
    const modalPerUnit = Math.max(0, parseInt(batchModalInput.value, 10) || 0);

    if (!supplier) {
      ctx.showToast("Nama supplier wajib diisi.", "error");
      return;
    }

    const btn = document.getElementById("btn-submit-add-batch");
    btn.disabled = true;

    try {
      const now = Date.now();
      const existingBatches = normalizeBatches(item).filter((b) => b.qtyRemaining > 0);
      existingBatches.push({
        batchId: `batch_${now}`,
        supplier,
        modalPerUnit,
        qtyInitial: qty,
        qtyRemaining: qty,
        source: "Kulakan Supplier",
        createdAt: now
      });

      const nextStock = existingBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);

      await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${item.id}`), {
        stock: nextStock,
        buyPrice: modalPerUnit > 0 ? modalPerUnit : item.buyPrice,
        batches: existingBatches,
        updatedAt: now
      });

      batchAddForm.classList.add("hidden");
      ctx.showToast(`Batch "${supplier}" (+${qty} unit) ditambahkan ke antrean FIFO!`, "success");
    } catch (err) {
      console.error("Add batch error:", err);
      ctx.showToast("Gagal menambahkan batch supplier.", "error");
    } finally {
      btn.disabled = false;
    }
  });

  // Modal Catat Terjual (Lintas Batch FIFO + Tunai / Kasbon)
  const sellModal = document.getElementById("modal-inv-sell");
  const sellForm = document.getElementById("sell-form");
  const sellBatchSelect = document.getElementById("sell-batch");
  const sellQtyInput = document.getElementById("sell-qty");
  const sellPriceInput = document.getElementById("sell-price");
  const sellPaymentInput = document.getElementById("sell-payment-method");
  const sellKasbonFields = document.getElementById("sell-kasbon-fields");
  const sellCustomerInput = document.getElementById("sell-customer-name");
  const sellDpInput = document.getElementById("sell-dp");
  const payBtnTunai = document.getElementById("pay-btn-tunai");
  const payBtnKasbon = document.getElementById("pay-btn-kasbon");

  const closeSell = () => sellModal.classList.add("hidden");
  document.getElementById("btn-close-sell").addEventListener("click", closeSell);
  document.getElementById("btn-cancel-sell").addEventListener("click", closeSell);
  sellModal.addEventListener("click", (e) => {
    if (e.target === sellModal) closeSell();
  });

  function setPaymentMode(mode) {
    sellPaymentInput.value = mode;
    const isKasbon = mode === "kasbon";
    sellKasbonFields.classList.toggle("hidden", !isKasbon);
    sellCustomerInput.required = isKasbon;

    if (isKasbon) {
      payBtnKasbon.className = "py-2 rounded-lg text-xs font-bold bg-white text-brand-600 shadow-sm transition";
      payBtnTunai.className = "py-2 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 transition";
      sellCustomerInput.focus();
    } else {
      payBtnTunai.className = "py-2 rounded-lg text-xs font-bold bg-white text-brand-600 shadow-sm transition";
      payBtnKasbon.className = "py-2 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 transition";
    }
    updateSellCalculations();
  }

  payBtnTunai.addEventListener("click", () => setPaymentMode("tunai"));
  payBtnKasbon.addEventListener("click", () => setPaymentMode("kasbon"));

  function simulateFifoConsumption(batches, qtyNeeded) {
    let rem = qtyNeeded;
    let totalCogs = 0;
    const usedSummary = [];

    for (const b of batches) {
      if (rem <= 0) break;
      const take = Math.min(b.qtyRemaining, rem);
      if (take > 0) {
        totalCogs += take * b.modalPerUnit;
        usedSummary.push(`${b.supplier} (${take})`);
        rem -= take;
      }
    }
    return { totalCogs, usedSummary };
  }

  function updateSellCalculations() {
    const modeVal = sellBatchSelect.value;
    const totalBatchStock = currentSellBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);
    const hintEl = document.getElementById("sell-batch-hint");

    let maxAvailable = totalBatchStock;
    if (modeVal !== "fifo") {
      const idx = parseInt(modeVal, 10) || 0;
      const chosen = currentSellBatches[idx];
      maxAvailable = chosen ? chosen.qtyRemaining : 1;
    }

    sellQtyInput.max = String(Math.max(1, maxAvailable));
    const qty = Math.max(0, parseInt(sellQtyInput.value, 10) || 0);
    const price = Math.max(0, parseInt(sellPriceInput.value, 10) || 0);
    const omzet = qty * price;

    let totalCogs = 0;
    if (modeVal === "fifo") {
      const sim = simulateFifoConsumption(currentSellBatches, Math.min(qty, totalBatchStock));
      totalCogs = sim.totalCogs;
      hintEl.textContent =
        sim.usedSummary.length > 0
          ? `Urutan FIFO: ${sim.usedSummary.join(" → ")}`
          : "Otomatis memotong batch terlama (FIFO)";
    } else {
      const idx = parseInt(modeVal, 10) || 0;
      const chosen = currentSellBatches[idx] || { modalPerUnit: 0, supplier: "-" };
      totalCogs = qty * chosen.modalPerUnit;
      hintEl.textContent = `Ambil manual dari batch ${chosen.supplier} (Modal ${formatRupiah(chosen.modalPerUnit)}/unit)`;
    }

    const profit = omzet - totalCogs;

    document.getElementById("sell-omzet-preview").textContent = formatRupiah(omzet);
    const profitEl = document.getElementById("sell-profit-preview");
    profitEl.textContent = formatRupiah(profit);
    profitEl.className =
      profit >= 0
        ? "text-base font-extrabold text-emerald-600 mt-0.5"
        : "text-base font-extrabold text-red-600 mt-0.5";

    const dp = Math.max(0, parseInt(sellDpInput.value, 10) || 0);
    const remaining = Math.max(0, omzet - dp);
    document.getElementById("sell-kasbon-remaining").textContent = formatRupiah(remaining);
  }

  sellBatchSelect.addEventListener("change", () => {
    const modeVal = sellBatchSelect.value;
    if (modeVal !== "fifo") {
      const idx = parseInt(modeVal, 10) || 0;
      const batch = currentSellBatches[idx];
      if (batch && (parseInt(sellQtyInput.value, 10) || 1) > batch.qtyRemaining) {
        sellQtyInput.value = String(batch.qtyRemaining);
      }
    }
    updateSellCalculations();
  });
  sellQtyInput.addEventListener("input", updateSellCalculations);
  sellPriceInput.addEventListener("input", updateSellCalculations);
  sellDpInput.addEventListener("input", updateSellCalculations);

  sellForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!ctx.uid || !ctx.storeId) return;

    const productId = document.getElementById("sell-product-id").value;
    const item = products.find((p) => p.id === productId);
    if (!item) return;

    const modeVal = sellBatchSelect.value;
    const qty = parseInt(sellQtyInput.value, 10) || 0;
    const unitPrice = Math.max(0, parseInt(sellPriceInput.value, 10) || 0);
    const paymentMethod = sellPaymentInput.value === "kasbon" ? "kasbon" : "tunai";
    const customerName = sellCustomerInput.value.trim();
    const dpAmount = paymentMethod === "kasbon" ? Math.max(0, parseInt(sellDpInput.value, 10) || 0) : 0;

    if (qty <= 0) {
      ctx.showToast("Qty minimal 1 unit.", "error");
      return;
    }

    let totalCogs = 0;
    let updatedBatches = [];
    let consumedBatches = [];
    let batchSupplierLabel = "";

    if (modeVal === "fifo") {
      const totalAvail = currentSellBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);
      if (qty > totalAvail) {
        ctx.showToast(`Stok tidak cukup (total tersedia ${totalAvail} unit).`, "error");
        return;
      }

      let rem = qty;
      const usedParts = [];
      for (const b of currentSellBatches) {
        if (rem > 0 && b.qtyRemaining > 0) {
          const take = Math.min(b.qtyRemaining, rem);
          totalCogs += take * b.modalPerUnit;
          usedParts.push(currentSellBatches.length > 1 ? `${b.supplier} (${take})` : b.supplier);
          consumedBatches.push({
            batchId: b.batchId,
            supplier: b.supplier,
            modalPerUnit: b.modalPerUnit,
            qty: take,
            qtyInitial: b.qtyInitial,
            source: b.source || "Stok Awal",
            createdAt: b.createdAt || Date.now()
          });
          rem -= take;
          const left = b.qtyRemaining - take;
          if (left > 0) updatedBatches.push({ ...b, qtyRemaining: left });
        } else if (b.qtyRemaining > 0) {
          updatedBatches.push({ ...b });
        }
      }
      batchSupplierLabel =
        usedParts.length > 1 ? `FIFO: ${usedParts.join(", ")}` : usedParts[0] || "Stok Awal";
    } else {
      const idx = parseInt(modeVal, 10) || 0;
      const selectedBatch = currentSellBatches[idx];
      if (!selectedBatch) {
        ctx.showToast("Batch stok tidak tersedia.", "error");
        return;
      }
      if (qty > selectedBatch.qtyRemaining) {
        ctx.showToast(`Sisa stok di batch ini hanya ${selectedBatch.qtyRemaining} unit.`, "error");
        return;
      }
      totalCogs = qty * selectedBatch.modalPerUnit;
      batchSupplierLabel = selectedBatch.supplier;
      consumedBatches.push({
        batchId: selectedBatch.batchId,
        supplier: selectedBatch.supplier,
        modalPerUnit: selectedBatch.modalPerUnit,
        qty,
        qtyInitial: selectedBatch.qtyInitial,
        source: selectedBatch.source || "Stok Awal",
        createdAt: selectedBatch.createdAt || Date.now()
      });
      updatedBatches = currentSellBatches
        .map((b, i) =>
          i === idx ? { ...b, qtyRemaining: Math.max(0, b.qtyRemaining - qty) } : { ...b }
        )
        .filter((b) => b.qtyRemaining > 0);
    }

    if (paymentMethod === "kasbon" && !customerName) {
      ctx.showToast("Nama pelanggan kasbon wajib diisi.", "error");
      sellCustomerInput.focus();
      return;
    }

    const subtotal = qty * unitPrice;
    if (paymentMethod === "kasbon" && dpAmount > subtotal) {
      ctx.showToast("Nominal DP tidak boleh melebihi omzet.", "error");
      return;
    }

    const btnConfirm = document.getElementById("btn-confirm-sell");
    btnConfirm.disabled = true;

    try {
      const profit = subtotal - totalCogs;
      const avgModal = qty > 0 ? Math.round(totalCogs / qty) : 0;
      const remainingKasbon = paymentMethod === "kasbon" ? Math.max(0, subtotal - dpAmount) : 0;
      const kasbonStatus =
        paymentMethod === "kasbon" ? (remainingKasbon <= 0 ? "lunas" : "belum_lunas") : "lunas";
      const newStock = updatedBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);
      const now = Date.now();

      await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${item.id}`), {
        stock: newStock,
        batches: updatedBatches,
        updatedAt: now
      });

      const saleRef = push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/sales`));
      const saleId = saleRef.key;

      await set(saleRef, {
        id: saleId,
        productId: item.id,
        productName: item.name,
        category: item.category,
        photoUrl: item.photoUrl || "",
        batchSupplier: batchSupplierLabel,
        consumedBatches,
        modalPerUnit: avgModal,
        qty,
        unitPrice,
        subtotal,
        totalCogs,
        profit,
        paymentMethod,
        customerName: paymentMethod === "kasbon" ? customerName : "",
        dpAmount: paymentMethod === "kasbon" ? dpAmount : subtotal,
        remainingKasbon,
        kasbonStatus,
        kasbonSettledAt: paymentMethod === "kasbon" && remainingKasbon <= 0 ? now : null,
        soldAt: now
      });

      if (paymentMethod === "kasbon") {
        const kasbonRef = push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon`));
        await set(kasbonRef, {
          id: kasbonRef.key,
          saleId,
          customerName,
          phone: "",
          totalDebt: subtotal,
          paidAmount: dpAmount,
          remainingDebt: remainingKasbon,
          status: remainingKasbon <= 0 ? "lunas" : "belum_lunas",
          dueDate: "",
          note: `${qty} unit ${item.name} (${formatRupiah(unitPrice)}/unit)`,
          source: "penjualan",
          payments:
            dpAmount > 0
              ? [
                  {
                    amount: dpAmount,
                    note: "DP awal saat penjualan",
                    paidAt: now
                  }
                ]
              : [],
          settledAt: remainingKasbon <= 0 ? now : null,
          createdAt: now,
          updatedAt: now
        });
      }

      closeSell();
      fireSuccessConfetti();
      if (paymentMethod === "kasbon") {
        ctx.showToast(
          remainingKasbon <= 0
            ? `Kasbon "${customerName}" langsung LUNAS!`
            : `Kasbon "${customerName}" tercatat (${formatRupiah(remainingKasbon)} belum lunas)!`,
          "success"
        );
      } else {
        ctx.showToast(
          `Terjual ${qty} unit "${item.name}" — Omzet ${formatRupiah(subtotal)}!`,
          "success"
        );
      }
    } catch (err) {
      console.error("Record sale error:", err);
      ctx.showToast("Gagal menyimpan penjualan.", "error");
    } finally {
      btnConfirm.disabled = false;
    }
  });

  sellModal._setPaymentMode = setPaymentMode;
  sellModal._updateCalc = updateSellCalculations;

  // Modal Edit Master Barang
  const editModal = document.getElementById("modal-inv-edit");
  const editForm = document.getElementById("edit-form");
  const editPhotoInput = document.getElementById("edit-photo-input");
  const editPhotoPreview = document.getElementById("edit-photo-preview");
  const editPhotoPlaceholder = document.getElementById("edit-photo-placeholder");
  const editBtnRemovePhoto = document.getElementById("edit-btn-remove-photo");

  const closeEdit = () => editModal.classList.add("hidden");
  document.getElementById("btn-close-edit").addEventListener("click", closeEdit);
  document.getElementById("btn-cancel-edit").addEventListener("click", closeEdit);
  editModal.addEventListener("click", (e) => {
    if (e.target === editModal) closeEdit();
  });

  editPhotoInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      editPhotoDataUrl = await compressImageFile(file);
      editPhotoPreview.src = editPhotoDataUrl;
      editPhotoPreview.classList.remove("hidden");
      editPhotoPlaceholder.classList.add("hidden");
      editBtnRemovePhoto.classList.remove("hidden");
    } catch (err) {
      ctx.showToast(err.message || "Gagal memproses foto.", "error");
    }
  });

  editBtnRemovePhoto.addEventListener("click", () => {
    editPhotoDataUrl = "";
    editPhotoInput.value = "";
    editPhotoPreview.src = "";
    editPhotoPreview.classList.add("hidden");
    editPhotoPlaceholder.classList.remove("hidden");
    editBtnRemovePhoto.classList.add("hidden");
  });

  editForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!ctx.uid || !ctx.storeId) return;

    const id = document.getElementById("edit-product-id").value;
    const item = products.find((p) => p.id === id);
    if (!item) return;

    const name = document.getElementById("edit-name").value.trim();
    const category = document.getElementById("edit-category").value.trim();
    const newStock = Math.max(0, parseInt(document.getElementById("edit-stock").value, 10) || 0);
    const buyPrice = Math.max(0, parseInt(document.getElementById("edit-buy-price").value, 10) || 0);
    const sellPrice = Math.max(0, parseInt(document.getElementById("edit-price").value, 10) || 0);
    const minStock = Math.max(0, parseInt(document.getElementById("edit-min-stock").value, 10) || 0);

    if (!name || !category) return;

    let updatedBatches = normalizeBatches(item)
      .filter((b) => b.qtyRemaining > 0)
      .map((b) => ({ ...b }));

    if (updatedBatches.length === 1) {
      updatedBatches[0].modalPerUnit = buyPrice;
    }

    const currentBatchSum = updatedBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);
    const diff = newStock - currentBatchSum;

    if (diff > 0) {
      const now = Date.now();
      updatedBatches.push({
        batchId: `adj_${now}`,
        supplier: "Penyesuaian Stok",
        modalPerUnit: buyPrice,
        qtyInitial: diff,
        qtyRemaining: diff,
        source: "Penyesuaian Stok",
        createdAt: now
      });
    } else if (diff < 0) {
      let toRemove = Math.abs(diff);
      const nextBatches = [];
      for (const b of updatedBatches) {
        if (toRemove > 0 && b.qtyRemaining > 0) {
          const cut = Math.min(b.qtyRemaining, toRemove);
          toRemove -= cut;
          if (b.qtyRemaining - cut > 0) {
            nextBatches.push({ ...b, qtyRemaining: b.qtyRemaining - cut });
          }
        } else if (b.qtyRemaining > 0) {
          nextBatches.push(b);
        }
      }
      updatedBatches = nextBatches;
    }

    const syncedStock = updatedBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);

    const btnConfirm = document.getElementById("btn-confirm-edit");
    btnConfirm.disabled = true;

    try {
      await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${id}`), {
        name,
        category,
        stock: syncedStock,
        buyPrice,
        sellPrice,
        minStock,
        photoUrl: editPhotoDataUrl || "",
        batches: updatedBatches,
        updatedAt: Date.now()
      });
      closeEdit();
      ctx.showToast(`"${name}" berhasil diperbarui!`, "success");
    } catch (err) {
      console.error("Update product error:", err);
      ctx.showToast("Gagal memperbarui barang.", "error");
    } finally {
      btnConfirm.disabled = false;
    }
  });

  // Modal Hapus Barang
  const deleteModal = document.getElementById("modal-inv-delete");
  const closeDelete = () => {
    pendingDeleteProduct = null;
    deleteModal.classList.add("hidden");
  };
  document.getElementById("btn-cancel-inv-delete").addEventListener("click", closeDelete);
  deleteModal.addEventListener("click", (e) => {
    if (e.target === deleteModal) closeDelete();
  });

  document.getElementById("btn-confirm-inv-delete").addEventListener("click", async () => {
    if (!ctx.uid || !ctx.storeId || !pendingDeleteProduct) return;
    const btn = document.getElementById("btn-confirm-inv-delete");
    const target = pendingDeleteProduct;
    btn.disabled = true;

    try {
      await remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${target.id}`));
      closeDelete();
      ctx.showToast(`"${target.name}" berhasil dihapus.`, "success");
    } catch (err) {
      console.error("Delete product error:", err);
      ctx.showToast("Gagal menghapus barang.", "error");
    } finally {
      btn.disabled = false;
    }
  });
}

// --- CRUD Batch Supplier di dalam Modal Detail ---
async function saveBatchEdit(product, batchId, newSupplier, newQty, newModal) {
  if (!ctx.uid || !ctx.storeId) return;
  const allBatches = normalizeBatches(product).filter((b) => b.qtyRemaining > 0);
  const updated = allBatches
    .map((b) => {
      if (b.batchId !== batchId) return b;
      const safeQty = Math.max(0, Number(newQty) || 0);
      return {
        ...b,
        supplier: newSupplier.trim() || b.supplier,
        modalPerUnit: Math.max(0, Number(newModal) || 0),
        qtyRemaining: safeQty,
        qtyInitial: Math.max(b.qtyInitial, safeQty)
      };
    })
    .filter((b) => b.qtyRemaining > 0);

  const nextStock = updated.reduce((sum, b) => sum + b.qtyRemaining, 0);
  const latestBatch = updated[updated.length - 1];

  await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${product.id}`), {
    stock: nextStock,
    buyPrice: latestBatch ? latestBatch.modalPerUnit : product.buyPrice,
    batches: updated,
    updatedAt: Date.now()
  });

  editingBatchId = null;
  ctx.showToast("Lapisan batch supplier diperbarui.", "success");
}

async function deleteSupplierBatch(product, batchId) {
  if (!ctx.uid || !ctx.storeId) return;
  const allBatches = normalizeBatches(product).filter((b) => b.qtyRemaining > 0);
  const target = allBatches.find((b) => b.batchId === batchId);
  if (!target) return;

  const updated = allBatches.filter((b) => b.batchId !== batchId);
  const nextStock = updated.reduce((sum, b) => sum + b.qtyRemaining, 0);

  await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/products/${product.id}`), {
    stock: nextStock,
    batches: updated,
    updatedAt: Date.now()
  });

  ctx.showToast(`Batch "${target.supplier}" dihapus (-${target.qtyRemaining} unit).`, "success");
}

// --- Modal Openers ---
function openDetailModal(product) {
  currentDetailProductId = product.id;
  const status = getStockStatus(product.stock, product.minStock);
  const val = computeProductValuation(product);
  const batches = val.activeBatches;

  document.getElementById("detail-name").textContent = product.name;
  document.getElementById("detail-category").textContent = product.category;
  document.getElementById("detail-total-stock").textContent = `${product.stock} unit`;
  document.getElementById("detail-min-stock").textContent = `${product.minStock}`;

  const badgeEl = document.getElementById("detail-status-badge");
  badgeEl.textContent = status.label;
  badgeEl.className = `px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${status.badge}`;

  const photoWrap = document.getElementById("detail-photo-wrap");
  if (product.photoUrl) {
    photoWrap.innerHTML = `<img src="${product.photoUrl}" alt="${escapeHtml(product.name)}" class="w-full h-full object-cover" />`;
  } else {
    const palette = getPaletteForItem(product.name);
    photoWrap.innerHTML = `
      <div class="w-full h-full flex flex-col items-center justify-center gap-1.5 ${palette}">
        <i data-lucide="package" class="w-10 h-10"></i>
        <span class="text-[10px] font-semibold opacity-75">Belum ada foto</span>
      </div>`;
  }

  document.getElementById("detail-stock-value").textContent = formatRupiah(val.modalFifoTotal);
  document.getElementById("detail-avg-modal").textContent = `Rata² ${formatRupiah(val.avgModalPerUnit)}/unit`;
  document.getElementById("detail-stock-value-note").textContent =
    val.modalFifoTotal > 0
      ? `Total modal dari ${batches.length} batch aktif`
      : "Modal per unit Rp 0 (belum diisi)";

  document.getElementById("detail-sell-price").textContent = formatRupiah(product.sellPrice);
  document.getElementById("detail-potential-revenue").textContent = `Potensi ${formatRupiah(val.potentialRevenue)}`;

  const profitEl = document.getElementById("detail-potential-profit");
  profitEl.textContent = formatRupiah(val.potentialProfit);
  profitEl.className =
    val.potentialProfit >= 0
      ? "text-sm font-extrabold text-emerald-700 mt-0.5"
      : "text-sm font-extrabold text-red-600 mt-0.5";
  document.getElementById("detail-margin-pct").textContent = `Margin ${val.marginPct}%`;

  const fifoList = document.getElementById("detail-fifo-list");
  fifoList.innerHTML = "";

  if (batches.length === 0) {
    fifoList.innerHTML = `
      <div class="p-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 text-center text-xs text-slate-400">
        Stok habis — klik tombol <b>+ Tambah Batch</b> di atas untuk menambah stok dari supplier.
      </div>`;
  } else {
    batches.forEach((b, idx) => {
      const isEditingThis = editingBatchId === b.batchId;
      const batchSubtotalModal = b.qtyRemaining * b.modalPerUnit;
      const marginPerUnit = product.sellPrice - b.modalPerUnit;
      const pctRemaining = b.qtyInitial > 0 ? Math.min(100, Math.round((b.qtyRemaining / b.qtyInitial) * 100)) : 100;

      const box = document.createElement("div");
      box.className =
        idx === 0
          ? "p-3.5 rounded-2xl border border-amber-300/90 bg-gradient-to-r from-amber-50/50 via-white to-white shadow-sm"
          : "p-3.5 rounded-2xl border border-slate-200/80 bg-white";

      if (isEditingThis) {
        box.innerHTML = `
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-extrabold text-brand-700">Edit Lapisan Batch</span>
              <button type="button" data-batch-cancel class="text-[11px] font-semibold text-slate-400 hover:text-slate-700">Batal</button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label class="block text-[10px] font-bold text-slate-400 mb-0.5">Supplier</label>
                <input type="text" data-batch-edit-sup value="${escapeHtml(b.supplier)}"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-800" />
              </div>
              <div>
                <label class="block text-[10px] font-bold text-slate-400 mb-0.5">Sisa Stok (unit)</label>
                <input type="number" min="0" data-batch-edit-qty value="${b.qtyRemaining}"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-800" />
              </div>
              <div>
                <label class="block text-[10px] font-bold text-slate-400 mb-0.5">Modal / Unit</label>
                <input type="number" min="0" data-batch-edit-mod value="${b.modalPerUnit}"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-800" />
              </div>
            </div>
            <div class="flex justify-end">
              <button type="button" data-batch-save
                class="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold transition">
                Simpan Batch
              </button>
            </div>
          </div>`;

        box.querySelector("[data-batch-cancel]").addEventListener("click", () => {
          editingBatchId = null;
          openDetailModal(product);
        });
        box.querySelector("[data-batch-save]").addEventListener("click", async () => {
          const newSup = box.querySelector("[data-batch-edit-sup]").value;
          const newQty = box.querySelector("[data-batch-edit-qty]").value;
          const newMod = box.querySelector("[data-batch-edit-mod]").value;
          await saveBatchEdit(product, b.batchId, newSup, newQty, newMod);
        });
      } else {
        box.innerHTML = `
          <div class="flex items-start justify-between gap-2 mb-2.5">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(b.supplier)}</span>
                ${
                  idx === 0
                    ? `<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold">Keluar pertama (FIFO)</span>`
                    : `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">Antrean #${idx + 1}</span>`
                }
              </div>
              <p class="text-[10px] text-slate-400 mt-0.5">Masuk ${formatDateShort(b.createdAt)} · ${escapeHtml(b.source)}</p>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button type="button" data-batch-edit title="Edit batch"
                class="p-1.5 rounded-lg text-slate-400 hover:text-brand-600 hover:bg-brand-50 transition">
                <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
              </button>
              <button type="button" data-batch-del title="Hapus batch"
                class="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </div>

          <div class="grid grid-cols-4 gap-2 text-xs">
            <div>
              <p class="text-[10px] text-slate-400">Modal / unit</p>
              <p class="font-bold text-slate-800 mt-0.5">${formatRupiah(b.modalPerUnit)}</p>
            </div>
            <div>
              <p class="text-[10px] text-slate-400">Untung / unit</p>
              <p class="font-bold ${marginPerUnit >= 0 ? "text-brand-600" : "text-red-600"} mt-0.5">${formatRupiah(marginPerUnit)}</p>
            </div>
            <div>
              <p class="text-[10px] text-slate-400">Sisa stok</p>
              <p class="font-bold text-emerald-600 mt-0.5">${b.qtyRemaining}/${b.qtyInitial} unit</p>
            </div>
            <div class="text-right">
              <p class="text-[10px] text-slate-400">Nilai batch</p>
              <p class="font-extrabold text-violet-700 mt-0.5">${formatRupiah(batchSubtotalModal)}</p>
            </div>
          </div>

          <div class="mt-2.5 w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
            <div class="h-full rounded-full ${idx === 0 ? "bg-amber-400" : "bg-brand-500"}" style="width: ${pctRemaining}%"></div>
          </div>`;

        box.querySelector("[data-batch-edit]").addEventListener("click", () => {
          editingBatchId = b.batchId;
          openDetailModal(product);
        });

        const delBtn = box.querySelector("[data-batch-del]");
        delBtn.addEventListener("click", async () => {
          if (delBtn.dataset.confirming !== "1") {
            delBtn.dataset.confirming = "1";
            delBtn.classList.add("bg-red-600", "text-white");
            delBtn.title = "Klik sekali lagi untuk hapus batch";
            setTimeout(() => {
              delBtn.dataset.confirming = "0";
              delBtn.classList.remove("bg-red-600", "text-white");
            }, 2500);
            return;
          }
          await deleteSupplierBatch(product, b.batchId);
        });
      }

      fifoList.appendChild(box);
    });
  }

  const itemSales = sales.filter((s) => s.productId === product.id);
  const salesListEl = document.getElementById("detail-sales-list");
  if (itemSales.length === 0) {
    salesListEl.innerHTML = `<div class="p-3.5 rounded-xl border border-slate-100 bg-slate-50 text-xs text-slate-400">Belum ada penjualan untuk barang ini.</div>`;
  } else {
    salesListEl.innerHTML = itemSales
      .slice(0, 5)
      .map((s) => {
        const isKasbon = s.paymentMethod === "kasbon";
        const isLunas = !isKasbon || s.kasbonStatus === "lunas" || s.remainingKasbon <= 0;
        const badgeHtml = isKasbon
          ? isLunas
            ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold">Kasbon Lunas · ${escapeHtml(s.customerName || "Pelanggan")}</span>`
            : `<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">Kasbon · ${escapeHtml(s.customerName || "Pelanggan")}</span>`
          : `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold">Tunai</span>`;

        return `
          <div class="px-3.5 py-2.5 rounded-xl border border-slate-100 bg-slate-50/70 flex items-center justify-between gap-3 text-xs">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-bold text-slate-800">${s.qty} unit × ${formatRupiah(s.unitPrice)}</span>
                ${badgeHtml}
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${formatDateTime(s.soldAt)} · ${escapeHtml(s.batchSupplier || "Stok Awal")}</p>
            </div>
            <span class="font-extrabold text-emerald-600 shrink-0">${formatRupiah(s.subtotal)}</span>
          </div>`;
      })
      .join("");
  }

  const sellBtn = document.getElementById("detail-btn-sell");
  sellBtn.disabled = product.stock <= 0;
  sellBtn.classList.toggle("opacity-50", product.stock <= 0);

  document.getElementById("modal-inv-detail").classList.remove("hidden");
  if (window.lucide) lucide.createIcons();
}

function openSellModal(product) {
  if (product.stock <= 0) {
    ctx.showToast(`Stok "${product.name}" sedang habis.`, "error");
    return;
  }

  currentSellBatches = normalizeBatches(product).filter((b) => b.qtyRemaining > 0);
  if (currentSellBatches.length === 0) {
    currentSellBatches = [
      {
        batchId: "fallback_0",
        supplier: "Stok Awal",
        modalPerUnit: Number(product.buyPrice) || 0,
        qtyInitial: product.stock,
        qtyRemaining: product.stock,
        source: "Stok Awal",
        createdAt: product.createdAt || Date.now()
      }
    ];
  }

  document.getElementById("sell-product-id").value = product.id;
  document.getElementById("sell-product-name").textContent = `${product.name} (Total Stok: ${product.stock} unit)`;

  const batchSelect = document.getElementById("sell-batch");
  const fifoOpt = `<option value="fifo">Otomatis FIFO (Keluar Terlama Dulu)</option>`;
  const manualOpts = currentSellBatches
    .map(
      (b, idx) =>
        `<option value="${idx}">${escapeHtml(b.supplier)} - ${formatRupiah(b.modalPerUnit)} (Sisa ${b.qtyRemaining} unit)</option>`
    )
    .join("");
  batchSelect.innerHTML = fifoOpt + manualOpts;
  batchSelect.value = "fifo";

  document.getElementById("sell-qty").value = "1";
  document.getElementById("sell-price").value = String(product.sellPrice);
  document.getElementById("sell-customer-name").value = "";
  document.getElementById("sell-dp").value = "0";

  const sellModal = document.getElementById("modal-inv-sell");
  sellModal.classList.remove("hidden");
  if (sellModal._setPaymentMode) sellModal._setPaymentMode("tunai");
  if (sellModal._updateCalc) sellModal._updateCalc();

  document.getElementById("sell-qty").focus();
  if (window.lucide) lucide.createIcons();
}

function openEditModal(product) {
  document.getElementById("edit-product-id").value = product.id;
  document.getElementById("edit-name").value = product.name;
  document.getElementById("edit-category").value = product.category;
  document.getElementById("edit-buy-price").value = product.buyPrice;
  document.getElementById("edit-price").value = product.sellPrice;
  document.getElementById("edit-stock").value = product.stock;
  document.getElementById("edit-min-stock").value = product.minStock;

  editPhotoDataUrl = product.photoUrl || "";
  const preview = document.getElementById("edit-photo-preview");
  const placeholder = document.getElementById("edit-photo-placeholder");
  const removeBtn = document.getElementById("edit-btn-remove-photo");
  document.getElementById("edit-photo-input").value = "";

  if (editPhotoDataUrl) {
    preview.src = editPhotoDataUrl;
    preview.classList.remove("hidden");
    placeholder.classList.add("hidden");
    removeBtn.classList.remove("hidden");
  } else {
    preview.src = "";
    preview.classList.add("hidden");
    placeholder.classList.remove("hidden");
    removeBtn.classList.add("hidden");
  }

  document.getElementById("modal-inv-edit").classList.remove("hidden");
  document.getElementById("edit-name").focus();
  if (window.lucide) lucide.createIcons();
}

function openDeleteModal(product) {
  pendingDeleteProduct = product;
  document.getElementById("delete-item-desc").textContent =
    `Barang "${product.name}" (stok ${product.stock} unit) akan dihapus permanen dari inventaris cabang ini.`;
  document.getElementById("modal-inv-delete").classList.remove("hidden");
  if (window.lucide) lucide.createIcons();
}

// --- Renderers ---
function renderKpiStrip() {
  const categoriesCount = new Set(products.map((p) => p.category).filter(Boolean)).size;
  const totalUnits = products.reduce((sum, p) => sum + (Number(p.stock) || 0), 0);
  const totalModalAsset = products.reduce(
    (sum, p) => sum + computeProductValuation(p).modalFifoTotal,
    0
  );

  const lowItems = products.filter((p) => p.stock <= p.minStock);
  const criticalCount = products.filter(
    (p) => getStockStatus(p.stock, p.minStock).key === "kritis" || p.stock <= 0
  ).length;

  const totalSold = sales.reduce((sum, s) => sum + (Number(s.subtotal) || 0), 0);
  const tunaiCount = sales.filter((s) => s.paymentMethod !== "kasbon").length;
  const kasbonCount = sales.filter((s) => s.paymentMethod === "kasbon").length;

  document.getElementById("inv-kpi-items").textContent = `${products.length} item`;
  document.getElementById("inv-kpi-items-sub").textContent = `${categoriesCount} kategori aktif`;

  document.getElementById("inv-kpi-units").textContent = `${totalUnits.toLocaleString("id-ID")} unit`;
  document.getElementById("inv-kpi-asset-sub").textContent = `Nilai stok ${formatRupiah(totalModalAsset)}`;

  document.getElementById("inv-kpi-low").textContent = `${lowItems.length} barang`;
  document.getElementById("inv-kpi-low-sub").textContent =
    lowItems.length === 0
      ? "Semua stok aman terkendali"
      : `${criticalCount} kritis/habis perlu segera restok`;

  document.getElementById("inv-kpi-sold").textContent = formatRupiah(totalSold);
  document.getElementById("inv-kpi-sold-sub").textContent = `${tunaiCount} tunai · ${kasbonCount} kasbon`;

  renderAllSparklines();
}

function renderSupplierSuggestions() {
  const suppliers = new Set();
  products.forEach((p) => {
    normalizeBatches(p).forEach((b) => {
      if (b.supplier && b.supplier !== "Stok Awal" && b.supplier !== "Penyesuaian Stok") {
        suppliers.add(b.supplier);
      }
    });
  });
  const datalist = document.getElementById("supplier-suggestions");
  if (datalist) {
    datalist.innerHTML = [...suppliers]
      .sort()
      .map((s) => `<option value="${escapeHtml(s)}"></option>`)
      .join("");
  }
}

function renderKasbonCustomerSuggestions() {
  const names = [
    ...new Set(
      [...kasbonList.map((k) => k.customerName), ...sales.map((s) => s.customerName)]
        .map((n) => (n || "").trim())
        .filter(Boolean)
    )
  ].sort();
  const datalist = document.getElementById("kasbon-customer-suggestions");
  if (datalist) {
    datalist.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
  }
}

function renderCategoryPillsAndSuggestions() {
  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))].sort();

  const datalist = document.getElementById("category-suggestions");
  datalist.innerHTML = categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("");

  if (activeCategoryFilter !== "all" && !categories.includes(activeCategoryFilter)) {
    activeCategoryFilter = "all";
  }

  const pillsWrap = document.getElementById("inv-category-pills");
  pillsWrap.innerHTML = "";

  const allCats = [{ value: "all", label: `Semua (${products.length})` }].concat(
    categories.map((c) => ({
      value: c,
      label: `${c} (${products.filter((p) => p.category === c).length})`
    }))
  );

  allCats.forEach((cat) => {
    const isActive = activeCategoryFilter === cat.value;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = cat.label;
    btn.className = isActive
      ? "px-3 py-1 rounded-full text-xs font-bold bg-gradient-to-r from-brand-600 to-indigo-600 text-white shadow-sm shadow-brand-600/25 transition shrink-0"
      : "px-3 py-1 rounded-full text-xs font-semibold bg-white border border-slate-200 text-slate-600 hover:border-brand-300 hover:text-brand-600 transition shrink-0";

    btn.addEventListener("click", () => {
      activeCategoryFilter = cat.value;
      currentProductsPage = 1;
      renderCategoryPillsAndSuggestions();
      renderProductsList();
    });
    pillsWrap.appendChild(btn);
  });
}

function renderProductsList() {
  const listEl = document.getElementById("inv-products-list");
  const pagEl = document.getElementById("inv-products-pagination");
  const query = (document.getElementById("inv-search").value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("inv-filter-status").value;

  document.getElementById("tab-count-products").textContent = String(products.length);

  const filtered = products.filter((p) => {
    const status = getStockStatus(p.stock, p.minStock).key;
    const batches = normalizeBatches(p);
    const matchSupplier = batches.some((b) => b.supplier.toLowerCase().includes(query));
    const matchQuery =
      !query ||
      p.name.toLowerCase().includes(query) ||
      p.category.toLowerCase().includes(query) ||
      matchSupplier;
    const matchCat = activeCategoryFilter === "all" || p.category === activeCategoryFilter;
    const matchStatus = statusFilter === "all" || status === statusFilter;
    return matchQuery && matchCat && matchStatus;
  });

  if (filtered.length === 0) {
    pagEl.classList.add("hidden");
    listEl.innerHTML = `
      <div class="py-14 px-4 text-center rounded-2xl border border-dashed border-slate-200 bg-white">
        <p class="text-sm font-bold text-slate-600">${
          products.length === 0 ? "Belum ada barang di cabang ini" : "Barang tidak ditemukan"
        }</p>
        <p class="text-xs text-slate-400 mt-1">${
          products.length === 0
            ? "Tambahkan barang pertamamu lewat form Tambah Barang di atas."
            : "Coba ubah kata kunci pencarian, kategori, atau filter status."
        }</p>
      </div>`;
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / PRODUCTS_PER_PAGE));
  if (currentProductsPage > totalPages) currentProductsPage = totalPages;
  const startIdx = (currentProductsPage - 1) * PRODUCTS_PER_PAGE;
  const pageItems = filtered.slice(startIdx, startIdx + PRODUCTS_PER_PAGE);

  if (filtered.length > PRODUCTS_PER_PAGE) {
    pagEl.classList.remove("hidden");
    const endIdx = Math.min(startIdx + PRODUCTS_PER_PAGE, filtered.length);
    document.getElementById("inv-products-page-info").textContent =
      `Menampilkan ${startIdx + 1}–${endIdx} dari ${filtered.length} barang`;
    document.getElementById("inv-products-page-badge").textContent = `${currentProductsPage} / ${totalPages}`;
    document.getElementById("btn-prod-prev").disabled = currentProductsPage <= 1;
    document.getElementById("btn-prod-next").disabled = currentProductsPage >= totalPages;
  } else {
    pagEl.classList.add("hidden");
  }

  listEl.innerHTML = "";
  pageItems.forEach((p) => {
    const status = getStockStatus(p.stock, p.minStock);
    const palette = getPaletteForItem(p.name);
    const val = computeProductValuation(p);
    const batchCount = val.activeBatches.length;

    const card = document.createElement("div");
    card.className =
      "group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white hover:border-brand-300 hover:shadow-[0_10px_28px_-12px_rgba(21,93,252,0.2)] pl-5 pr-4 py-3.5 md:py-4 flex flex-col xl:flex-row xl:items-center gap-4 transition-all";

    card.innerHTML = `
      <span class="absolute left-0 top-0 bottom-0 w-1.5 ${status.accent}"></span>

      <div class="flex items-center gap-4 flex-1 min-w-0">
        <div data-action="detail" class="w-16 h-16 rounded-2xl overflow-hidden shrink-0 cursor-pointer border border-slate-200/90 shadow-sm">
          ${
            p.photoUrl
              ? `<img src="${p.photoUrl}" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200" />`
              : `<div class="w-full h-full ${palette} flex items-center justify-center">
                  <i data-lucide="package" class="w-7 h-7"></i>
                </div>`
          }
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h3 data-action="detail" class="text-[15px] font-extrabold text-slate-900 hover:text-brand-600 cursor-pointer truncate transition">
              ${escapeHtml(p.name)}
            </h3>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${status.badge}">
              ${status.label}
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-slate-500">
            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 font-semibold text-[11px]">
              <i data-lucide="tag" class="w-3 h-3 text-indigo-400"></i>
              ${escapeHtml(p.category)}
            </span>
            <span class="text-slate-300">•</span>
            <span class="text-[11px]">${batchCount} batch FIFO</span>
            <span class="text-slate-300">•</span>
            <span class="text-[11px]">Min. <b>${p.minStock}</b></span>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-3 gap-2.5 xl:w-[390px] shrink-0 pt-3 xl:pt-0 border-t xl:border-t-0 border-slate-100">
        <div class="px-3 py-2 rounded-xl border ${status.boxBg}">
          <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Stok</p>
          <p class="text-sm font-extrabold ${status.text} mt-0.5">${p.stock} <span class="text-[11px] font-medium text-slate-400">unit</span></p>
        </div>

        <div class="px-3 py-2 rounded-xl bg-violet-50/70 border border-violet-200/70">
          <p class="text-[10px] font-bold uppercase tracking-wider text-violet-500">Nilai Stok</p>
          <p class="text-xs sm:text-sm font-bold text-violet-900 mt-0.5 truncate">${formatRupiah(val.modalFifoTotal)}</p>
        </div>

        <div class="px-3 py-2 rounded-xl bg-brand-50/80 border border-brand-200/70">
          <p class="text-[10px] font-bold uppercase tracking-wider text-brand-500">Harga Jual</p>
          <p class="text-xs sm:text-sm font-extrabold text-brand-700 mt-0.5 truncate">${formatRupiah(p.sellPrice)}</p>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2 shrink-0 pt-2 xl:pt-0 border-t xl:border-t-0 border-slate-100">
        <button type="button" data-action="edit" title="Edit barang"
          class="w-9 h-9 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-brand-600 hover:border-brand-200 hover:bg-brand-50 flex items-center justify-center transition">
          <i data-lucide="pencil" class="w-4 h-4"></i>
        </button>

        <button type="button" data-action="delete" title="Hapus barang"
          class="w-9 h-9 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 flex items-center justify-center transition">
          <i data-lucide="trash-2" class="w-4 h-4"></i>
        </button>

        <button type="button" data-action="detail"
          class="h-9 px-3.5 rounded-xl bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 hover:border-indigo-600 text-xs font-bold inline-flex items-center gap-1.5 transition">
          <i data-lucide="eye" class="w-3.5 h-3.5"></i>
          <span>Detail</span>
        </button>

        <button type="button" data-action="sell" ${p.stock <= 0 ? "disabled" : ""}
          class="h-9 px-4 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-bold shadow-sm shadow-emerald-600/25 inline-flex items-center gap-1.5 transition disabled:opacity-40 disabled:cursor-not-allowed">
          <i data-lucide="shopping-bag" class="w-3.5 h-3.5"></i>
          <span>Terjual</span>
        </button>
      </div>
    `;

    card.querySelectorAll('[data-action="detail"]').forEach((el) =>
      el.addEventListener("click", () => openDetailModal(p))
    );
    card.querySelector('[data-action="sell"]').addEventListener("click", () => openSellModal(p));
    card.querySelector('[data-action="edit"]').addEventListener("click", () => openEditModal(p));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => openDeleteModal(p));

    listEl.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

function renderSalesTable() {
  const tbody = document.getElementById("inv-sales-tbody");
  const pagEl = document.getElementById("inv-sales-pagination");
  document.getElementById("tab-count-sales").textContent = String(sales.length);

  const filteredSales = sales.filter((s) => {
    if (activeSalesFilter === "tunai") return s.paymentMethod !== "kasbon";
    if (activeSalesFilter === "kasbon") return s.paymentMethod === "kasbon";
    return true;
  });

  const totalRevenue = filteredSales.reduce((sum, s) => sum + (Number(s.subtotal) || 0), 0);
  const totalProfit = filteredSales.reduce((sum, s) => sum + (Number(s.profit) || 0), 0);
  const totalKasbon = filteredSales.reduce(
    (sum, s) => sum + (s.paymentMethod === "kasbon" ? s.remainingKasbon : 0),
    0
  );

  document.getElementById("inv-sales-summary-total").textContent = formatRupiah(totalRevenue);
  document.getElementById("inv-sales-summary-profit").textContent = formatRupiah(totalProfit);
  document.getElementById("inv-sales-summary-kasbon").textContent = formatRupiah(totalKasbon);

  if (filteredSales.length === 0) {
    pagEl.classList.add("hidden");
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="py-14 text-center">
          <p class="text-sm font-semibold text-slate-500">Belum ada transaksi terjual pada filter ini</p>
          <p class="text-xs text-slate-400 mt-1">Klik tombol <b>Terjual</b> pada daftar barang untuk mulai mencatat penjualan.</p>
        </td>
      </tr>`;
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filteredSales.length / SALES_PER_PAGE));
  if (currentSalesPage > totalPages) currentSalesPage = totalPages;
  const startIdx = (currentSalesPage - 1) * SALES_PER_PAGE;
  const pageSales = filteredSales.slice(startIdx, startIdx + SALES_PER_PAGE);

  if (filteredSales.length > SALES_PER_PAGE) {
    pagEl.classList.remove("hidden");
    const endIdx = Math.min(startIdx + SALES_PER_PAGE, filteredSales.length);
    document.getElementById("inv-sales-page-info").textContent =
      `Menampilkan ${startIdx + 1}–${endIdx} dari ${filteredSales.length} transaksi`;
    document.getElementById("inv-sales-page-badge").textContent = `${currentSalesPage} / ${totalPages}`;
    document.getElementById("btn-sales-prev").disabled = currentSalesPage <= 1;
    document.getElementById("btn-sales-next").disabled = currentSalesPage >= totalPages;
  } else {
    pagEl.classList.add("hidden");
  }

  tbody.innerHTML = pageSales
    .map((s) => {
      const palette = getPaletteForItem(s.productName);
      const isKasbon = s.paymentMethod === "kasbon";
      const isKasbonLunas = isKasbon && (s.kasbonStatus === "lunas" || s.remainingKasbon <= 0);

      let payHtml = `
        <span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
          Tunai
        </span>`;

      if (isKasbon) {
        payHtml = isKasbonLunas
          ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
              Kasbon Lunas · ${escapeHtml(s.customerName || "Pelanggan")}
            </span>`
          : `<div class="inline-flex flex-col items-start gap-0.5">
              <span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold">
                Kasbon · ${escapeHtml(s.customerName || "Pelanggan")}
              </span>
              <span class="text-[10px] text-slate-400 pl-1">Terbayar ${formatRupiah(s.dpAmount)} · Sisa ${formatRupiah(s.remainingKasbon)}</span>
            </div>`;
      }

      return `
        <tr class="hover:bg-slate-50/70 transition">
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
                <p class="font-bold text-slate-900 text-xs sm:text-sm truncate">${escapeHtml(s.productName)}</p>
                <p class="text-[11px] text-slate-400 truncate">${escapeHtml(s.batchSupplier || "Stok Awal")}</p>
              </div>
            </div>
          </td>
          <td class="py-3.5 px-3 font-bold text-slate-800 whitespace-nowrap">${s.qty} unit</td>
          <td class="py-3.5 px-3 text-slate-600 text-xs whitespace-nowrap">${formatRupiah(s.unitPrice)}</td>
          <td class="py-3.5 px-3 font-extrabold text-slate-900 whitespace-nowrap">${formatRupiah(s.subtotal)}</td>
          <td class="py-3.5 px-3 font-bold ${s.profit >= 0 ? "text-emerald-600" : "text-red-600"} whitespace-nowrap">${formatRupiah(s.profit)}</td>
          <td class="py-3.5 px-3 whitespace-nowrap">${payHtml}</td>
          <td class="py-3.5 pl-3 pr-6 text-right text-xs text-slate-400 whitespace-nowrap">${formatDateTime(s.soldAt)}</td>
        </tr>`;
    })
    .join("");

  if (window.lucide) lucide.createIcons();
}

// --- Public Init ---
export function initInventaris({ uid, storeId, showToast, onDataChange }) {
  ctx = {
    uid,
    storeId,
    showToast: showToast || (() => {}),
    onDataChange: onDataChange || (() => {})
  };

  bindEventsOnce();

  if (unsubProducts) unsubProducts();
  if (unsubSales) unsubSales();
  if (unsubKasbon) unsubKasbon();

  const productsRef = ref(db, `users/${uid}/storeData/${storeId}/products`);
  const salesRef = ref(db, `users/${uid}/storeData/${storeId}/sales`);
  const kasbonRef = ref(db, `users/${uid}/storeData/${storeId}/kasbon`);

  unsubProducts = onValue(productsRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    products = Object.entries(raw)
      .map(([id, item]) => ({
        id,
        name: item.name || "Barang",
        category: item.category || "Lainnya",
        stock: Number(item.stock) || 0,
        buyPrice: Number(item.buyPrice) || 0,
        sellPrice: Number(item.sellPrice) || 0,
        minStock: Number(item.minStock) || 0,
        photoUrl: item.photoUrl || "",
        batches: item.batches || [],
        createdAt: item.createdAt || 0
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    renderKpiStrip();
    renderSupplierSuggestions();
    renderCategoryPillsAndSuggestions();
    renderProductsList();

    if (currentDetailProductId) {
      const activeDetailItem = products.find((p) => p.id === currentDetailProductId);
      if (activeDetailItem) {
        openDetailModal(activeDetailItem);
      } else {
        currentDetailProductId = null;
        document.getElementById("modal-inv-detail").classList.add("hidden");
      }
    }

    ctx.onDataChange({ products, sales });
  });

  unsubSales = onValue(salesRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    sales = Object.entries(raw)
      .map(([id, s]) => {
        const subtotal = Number(s.subtotal) || 0;
        const rawDp = Math.max(0, Number(s.dpAmount) || 0);
        const isKasbon = s.paymentMethod === "kasbon";
        const rawRem =
          s.remainingKasbon != null
            ? Math.max(0, Number(s.remainingKasbon) || 0)
            : Math.max(0, subtotal - rawDp);
        const isLunas = !isKasbon || s.kasbonStatus === "lunas" || rawRem <= 0;
        const remainingKasbon = isLunas ? 0 : Math.min(subtotal, rawRem);
        const paidAmount = isKasbon
          ? isLunas
            ? subtotal
            : Math.min(subtotal, Math.max(rawDp, subtotal - remainingKasbon))
          : subtotal;

        return {
          id,
          productId: s.productId || "",
          productName: s.productName || "Barang",
          category: s.category || "-",
          photoUrl: s.photoUrl || "",
          batchSupplier: s.batchSupplier || "Stok Awal",
          modalPerUnit: Number(s.modalPerUnit) || 0,
          qty: Number(s.qty) || 0,
          unitPrice: Number(s.unitPrice) || 0,
          subtotal,
          profit: Number(s.profit) || 0,
          paymentMethod: isKasbon ? "kasbon" : "tunai",
          customerName: s.customerName || "",
          dpAmount: paidAmount,
          remainingKasbon,
          kasbonStatus: isLunas ? "lunas" : "belum_lunas",
          soldAt: s.soldAt || 0
        };
      })
      .sort((a, b) => b.soldAt - a.soldAt);

    renderKpiStrip();
    renderKasbonCustomerSuggestions();
    renderSalesTable();

    if (currentDetailProductId) {
      const activeDetailItem = products.find((p) => p.id === currentDetailProductId);
      if (activeDetailItem) openDetailModal(activeDetailItem);
    }

    ctx.onDataChange({ products, sales });
  });

  unsubKasbon = onValue(kasbonRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    kasbonList = Object.values(raw || {});
    renderKasbonCustomerSuggestions();
  });
}

export function stopInventaris() {
  if (unsubProducts) unsubProducts();
  if (unsubSales) unsubSales();
  if (unsubKasbon) unsubKasbon();
}

export function openProductDetailById(productId) {
  const item = products.find((p) => p.id === productId);
  if (item) openDetailModal(item);
}