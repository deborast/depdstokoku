import { db } from "./firebase-config.js";
import {
  ref,
  push,
  set,
  remove,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let ctx = {
  uid: null,
  storeId: null,
  showToast: () => {}
};

let initializedEvents = false;
let unsubKasbon = null;
let kasbonList = [];
let activeTab = "belum_lunas";
let searchQuery = "";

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

function formatDateShort(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatDueDate(isoDate) {
  if (!isoDate) return "";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function isOverdue(isoDate, status) {
  if (!isoDate || status === "lunas") return false;
  const today = new Date().toISOString().slice(0, 10);
  return isoDate < today;
}

// Normalisasi agar kompatibel dengan input manual maupun sinkronisasi penjualan
function normalizeKasbon(id, raw = {}) {
  const totalDebt = Math.max(
    0,
    Number(
      raw.totalDebt ??
        raw.totalAmount ??
        raw.remainingAmount ??
        raw.remainingDebt ??
        raw.amount ??
        raw.total
    ) || 0
  );

  const rawPaid = Math.max(
    0,
    Number(raw.paidAmount ?? raw.dpAmount) || 0
  );

  const paidAmount = Math.min(totalDebt, rawPaid);
  const remainingDebt = Math.max(0, totalDebt - paidAmount);

  const status =
    raw.status === "lunas" && totalDebt > 0 && remainingDebt === 0
      ? "lunas"
      : "belum_lunas";

  const autoNote =
    raw.note ||
    raw.description ||
    (raw.productName ? `${raw.qty || 1} unit ${raw.productName}` : "");

  return {
    id,
    customerName: (raw.customerName || raw.name || "Pelanggan").trim(),
    phone: (raw.phone || "").trim(),
    totalDebt,
    paidAmount,
    remainingDebt,
    status,
    dueDate: raw.dueDate || "",
    note: String(autoNote).trim(),
    source: raw.source || (raw.saleId ? "penjualan" : "manual"),
    payments: Array.isArray(raw.payments)
      ? raw.payments
      : raw.payments && typeof raw.payments === "object"
        ? Object.values(raw.payments)
        : [],
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now()
  };
}
// --- Render KPI Ringkasan Piutang & Counter Tab ---
function renderKpiAndCounters() {
  let unpaidTotal = 0;
  let unpaidCount = 0;
  let paidTotal = 0;
  let paidCount = 0;
  let grandTotalDebt = 0;

  kasbonList.forEach((item) => {
    grandTotalDebt += item.totalDebt;
    paidTotal += item.paidAmount;
    if (item.status === "lunas") {
      paidCount++;
    } else {
      unpaidCount++;
      unpaidTotal += item.remainingDebt;
    }
  });

  const ratioPct = grandTotalDebt > 0 ? Math.round((paidTotal / grandTotalDebt) * 100) : 0;

  const elUnpaid = document.getElementById("kasbon-kpi-unpaid");
  const elUnpaidSub = document.getElementById("kasbon-kpi-unpaid-sub");
  const elPaid = document.getElementById("kasbon-kpi-paid");
  const elPaidSub = document.getElementById("kasbon-kpi-paid-sub");
  const elTotalAll = document.getElementById("kasbon-kpi-total-all");
  const elRatioPct = document.getElementById("kasbon-kpi-ratio-pct");
  const elRatioBar = document.getElementById("kasbon-kpi-ratio-bar");

  if (elUnpaid) elUnpaid.textContent = formatRupiah(unpaidTotal);
  if (elUnpaidSub) elUnpaidSub.textContent = `${unpaidCount} catatan belum lunas`;
  if (elPaid) elPaid.textContent = formatRupiah(paidTotal);
  if (elPaidSub) elPaidSub.textContent = `${paidCount} catatan lunas`;
  if (elTotalAll) elTotalAll.textContent = formatRupiah(grandTotalDebt);
  if (elRatioPct) elRatioPct.textContent = `${ratioPct}%`;
  if (elRatioBar) elRatioBar.style.width = `${Math.min(100, ratioPct)}%`;

  const cUnpaid = document.getElementById("kasbon-count-unpaid");
  const cPaid = document.getElementById("kasbon-count-paid");
  const cAll = document.getElementById("kasbon-count-all");
  if (cUnpaid) cUnpaid.textContent = `(${unpaidCount})`;
  if (cPaid) cPaid.textContent = `(${paidCount})`;
  if (cAll) cAll.textContent = `(${kasbonList.length})`;
}

// --- Render Daftar Kartu Kasbon ---
function renderKasbonList() {
  renderKpiAndCounters();

  const container = document.getElementById("kasbon-list-container");
  if (!container) return;

  const q = searchQuery.trim().toLowerCase();

  const filtered = kasbonList
    .filter((item) => {
      if (activeTab !== "all" && item.status !== activeTab) return false;
      if (!q) return true;
      return (
        item.customerName.toLowerCase().includes(q) ||
        item.phone.toLowerCase().includes(q) ||
        item.note.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  if (filtered.length === 0) {
    const hasAny = kasbonList.length > 0;
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-12 text-center">
        <div class="w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3">
          <i data-lucide="${hasAny ? "search-x" : "book-open-check"}" class="w-7 h-7"></i>
        </div>
        <h3 class="text-sm font-extrabold text-slate-800">${
          hasAny ? "Tidak ada catatan kasbon pada filter ini" : "Belum ada catatan kasbon"
        }</h3>
        <p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto">${
          hasAny
            ? "Coba pindah ke tab lain atau ubah kata kunci pencarian."
            : "Klik tombol Tambah Kasbon di atas untuk mencatat piutang pelanggan baru."
        }</p>
      </div>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  container.innerHTML = "";

  filtered.forEach((item) => {
    const isLunas = item.status === "lunas";
    const overdue = isOverdue(item.dueDate, item.status);
    const pct = item.totalDebt > 0 ? Math.min(100, Math.round((item.paidAmount / item.totalDebt) * 100)) : 100;

    const card = document.createElement("div");
    card.className = `rounded-2xl bg-white border border-slate-200/90 border-l-4 ${
      isLunas ? "border-l-emerald-500" : overdue ? "border-l-rose-600" : "border-l-amber-400"
    } p-4 sm:p-5 shadow-xs hover:border-brand-300 transition`;

    card.innerHTML = `
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="space-y-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h4 class="text-sm sm:text-base font-extrabold text-slate-900">${escapeHtml(item.customerName)}</h4>
            ${
              isLunas
                ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                    <i data-lucide="check-circle-2" class="w-3 h-3"></i> Lunas
                  </span>`
                : `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-bold">
                    <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span> Belum Lunas
                  </span>`
            }
            ${
              item.source === "penjualan"
                ? `<span class="px-2 py-0.5 rounded-md bg-brand-50 text-brand-700 border border-brand-200/70 text-[10px] font-bold">Dari Penjualan</span>`
                : ""
            }
            ${
              overdue
                ? `<span class="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-bold">Lewat Jatuh Tempo</span>`
                : ""
            }
          </div>

          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span class="inline-flex items-center gap-1">
              <i data-lucide="calendar" class="w-3.5 h-3.5 text-slate-400"></i>
              Dicatat ${formatDateShort(item.createdAt)}
            </span>
            ${
              item.phone
                ? `<span class="inline-flex items-center gap-1">
                    <i data-lucide="phone" class="w-3.5 h-3.5 text-slate-400"></i>
                    ${escapeHtml(item.phone)}
                  </span>`
                : ""
            }
            ${
              item.dueDate
                ? `<span class="inline-flex items-center gap-1 ${overdue ? "text-rose-600 font-bold" : ""}">
                    <i data-lucide="clock" class="w-3.5 h-3.5"></i>
                    Tempo: ${formatDueDate(item.dueDate)}
                  </span>`
                : ""
            }
          </div>

          ${
            item.note
              ? `<p class="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2 mt-2">${escapeHtml(item.note)}</p>`
              : ""
          }
        </div>

        <div class="text-right shrink-0 ml-auto">
          <p class="text-[10px] font-bold uppercase tracking-wider ${isLunas ? "text-emerald-600" : "text-rose-500"}">
            ${isLunas ? "Total Lunas" : "Sisa Piutang"}
          </p>
          <p class="text-lg sm:text-xl font-extrabold ${isLunas ? "text-emerald-600" : "text-slate-900"}">
            ${formatRupiah(isLunas ? item.totalDebt : item.remainingDebt)}
          </p>
          <p class="text-[11px] text-slate-400 font-medium">
            Terbayar ${formatRupiah(item.paidAmount)} / ${formatRupiah(item.totalDebt)}
          </p>
        </div>
      </div>

      <!-- Progress Bar & Aksi -->
      <div class="mt-3.5 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 flex-1 min-w-[160px] max-w-xs">
          <div class="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
            <div class="h-full rounded-full ${isLunas ? "bg-emerald-500" : "bg-gradient-to-r from-brand-500 to-indigo-500"} transition-all" style="width: ${pct}%"></div>
          </div>
          <span class="text-[11px] font-bold text-slate-500 shrink-0">${pct}%</span>
        </div>

        <div class="flex items-center gap-2 ml-auto">
          <button type="button" data-kasbon-delete="${item.id}" title="Hapus Catatan"
            class="px-3 py-1.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center gap-1 transition">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            <span>Hapus</span>
          </button>
        </div>
      </div>
    `;

    card.querySelector(`[data-kasbon-delete="${item.id}"]`).addEventListener("click", () => {
      confirmDeleteKasbon(item);
    });

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

// --- Tambah Kasbon Baru ---
async function submitAddKasbon(e) {
  e.preventDefault();
  if (!ctx.uid || !ctx.storeId) return;

  const customerName = document.getElementById("kasbon-add-name").value.trim();
  const totalDebt = Math.max(0, parseInt(document.getElementById("kasbon-add-amount").value, 10) || 0);
  const phone = document.getElementById("kasbon-add-phone").value.trim();
  const dueDate = document.getElementById("kasbon-add-due").value;
  const note = document.getElementById("kasbon-add-note").value.trim();

  if (!customerName || totalDebt <= 0) {
    ctx.showToast("Nama pelanggan dan nominal utang wajib diisi.", "error");
    return;
  }

  const btn = document.getElementById("btn-save-kasbon-add");
  btn.disabled = true;

  try {
    const now = Date.now();
    const newRef = push(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon`));
    await set(newRef, {
      id: newRef.key,
      customerName,
      phone,
      totalDebt,
      paidAmount: 0,
      remainingDebt: totalDebt,
      status: "belum_lunas",
      dueDate,
      note,
      source: "manual",
      payments: [],
      createdAt: now,
      updatedAt: now
    });

    document.getElementById("kasbon-add-form").reset();
    document.getElementById("modal-kasbon-add")?.classList.add("hidden");
    ctx.showToast(`Kasbon atas nama "${customerName}" berhasil dicatat!`, "success");
  } catch (err) {
    console.error("Add kasbon error:", err);
    ctx.showToast("Gagal menyimpan catatan kasbon.", "error");
  } finally {
    btn.disabled = false;
  }
}

// --- Hapus Kasbon ---
async function confirmDeleteKasbon(item) {
  if (window.Swal) {
    const res = await window.Swal.fire({
      title: "Hapus Catatan Kasbon?",
      html: `<p class="text-xs text-slate-500">Piutang atas nama <b>${escapeHtml(item.customerName)}</b> sebesar <b>${formatRupiah(item.totalDebt)}</b> akan dihapus permanen.</p>`,
      icon: "warning",
      showCancelButton: true,
      confirmButtonText: "Ya, Hapus",
      cancelButtonText: "Batal",
      confirmButtonColor: "#E11D48",
      cancelButtonColor: "#64748B",
      reverseButtons: true
    });
    if (!res.isConfirmed) return;
  }

  try {
    await remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon/${item.id}`));
    ctx.showToast(`Catatan kasbon "${item.customerName}" dihapus.`, "success");
  } catch (err) {
    console.error("Delete kasbon error:", err);
    ctx.showToast("Gagal menghapus catatan kasbon.", "error");
  }
}

// --- Bind Events ---
function bindEventsOnce() {
  if (initializedEvents) return;
  initializedEvents = true;

  const modal = document.getElementById("modal-kasbon-add");
  const addNameInput = document.getElementById("kasbon-add-name");
  const addAmountInput = document.getElementById("kasbon-add-amount");

  const updateAddPreview = () => {
    const cust = (addNameInput?.value || "").trim() || "Pelanggan baru";
    const amt = Math.max(0, parseInt(addAmountInput?.value, 10) || 0);
    const custEl = document.getElementById("kasbon-add-preview-customer");
    const amtEl = document.getElementById("kasbon-add-preview-amount");
    if (custEl) custEl.textContent = `${cust} · Status Belum Lunas`;
    if (amtEl) amtEl.textContent = formatRupiah(amt);
  };

  const openModal = () => {
    document.getElementById("kasbon-add-form")?.reset();
    updateAddPreview();
    modal?.classList.remove("hidden");
    addNameInput?.focus();
  };
  const closeModal = () => modal?.classList.add("hidden");

  document.getElementById("btn-open-kasbon-add")?.addEventListener("click", openModal);
  document.getElementById("btn-close-kasbon-add")?.addEventListener("click", closeModal);
  document.getElementById("btn-cancel-kasbon-add")?.addEventListener("click", closeModal);
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.getElementById("kasbon-add-form")?.addEventListener("submit", submitAddKasbon);

  // --- Tambahan: Live Preview & Quick Chips Nominal ---
  addNameInput?.addEventListener("input", updateAddPreview);
  addAmountInput?.addEventListener("input", updateAddPreview);

  document.querySelectorAll(".kasbon-preset-btn").forEach((chip) => {
    chip.addEventListener("click", () => {
      const addVal = parseInt(chip.dataset.kasbonPreset, 10) || 0;
      const curVal = Math.max(0, parseInt(addAmountInput?.value, 10) || 0);
      if (addAmountInput) addAmountInput.value = String(curVal + addVal);
      updateAddPreview();
    });
  });

  document.querySelectorAll(".kasbon-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.kasbonTab;
      document.querySelectorAll(".kasbon-tab-btn").forEach((b) => {
        const k = b.dataset.kasbonTab;
        const active = k === activeTab;
        if (k === "belum_lunas") {
          b.className = active
            ? "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-rose-500 to-orange-500 text-white shadow-sm shadow-rose-500/25 transition inline-flex items-center gap-1.5"
            : "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition inline-flex items-center gap-1.5";
        } else if (k === "lunas") {
          b.className = active
            ? "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm shadow-emerald-600/25 transition inline-flex items-center gap-1.5"
            : "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition inline-flex items-center gap-1.5";
        } else {
          b.className = active
            ? "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-brand-600 to-indigo-600 text-white shadow-sm shadow-brand-600/25 transition inline-flex items-center gap-1.5"
            : "kasbon-tab-btn px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition inline-flex items-center gap-1.5";
        }
      });
      renderKasbonList();
    });
  });

  document.getElementById("kasbon-search")?.addEventListener("input", (e) => {
    searchQuery = e.target.value || "";
    renderKasbonList();
  });
}
// --- Public Init ---
export function initKasbon({ uid, storeId, showToast }) {
  ctx = {
    uid,
    storeId,
    showToast: showToast || (() => {})
  };

  bindEventsOnce();

  if (unsubKasbon) unsubKasbon();

  const kasbonRef = ref(db, `users/${uid}/storeData/${storeId}/kasbon`);
  unsubKasbon = onValue(kasbonRef, (snap) => {
    const raw = snap.exists() ? snap.val() : {};
    kasbonList = Object.entries(raw).map(([id, val]) => normalizeKasbon(id, val));
    renderKasbonList();
  });
}

export function stopKasbon() {
  if (unsubKasbon) unsubKasbon();
}