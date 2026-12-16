import { db } from "./firebase-config.js";
import {
  ref,
  get,
  push,
  set,
  update,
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
let activePayTarget = null;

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

function getTodayLocalIso() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function isOverdue(isoDate, status) {
  if (!isoDate || status === "lunas") return false;
  return isoDate < getTodayLocalIso();
}

function fireLunasConfetti() {
  if (typeof window.confetti === "function") {
    window.confetti({
      particleCount: 45,
      spread: 60,
      origin: { y: 0.72 },
      colors: ["#10B981", "#155DFC", "#6366F1", "#F59E0B"]
    });
  }
}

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
    (raw.status === "lunas" || remainingDebt === 0) && totalDebt > 0
      ? "lunas"
      : "belum_lunas";

  const autoNote =
    raw.note ||
    raw.description ||
    (raw.productName ? `${raw.qty || 1} unit ${raw.productName}` : "");

  return {
    id,
    saleId: raw.saleId || "",
    customerName: (raw.customerName || raw.name || "Pelanggan").trim(),
    phone: (raw.phone || "").trim(),
    totalDebt,
    paidAmount: status === "lunas" ? totalDebt : paidAmount,
    remainingDebt: status === "lunas" ? 0 : remainingDebt,
    status,
    dueDate: raw.dueDate || "",
    note: String(autoNote).trim(),
    source: raw.source || (raw.saleId ? "penjualan" : "manual"),
    payments: Array.isArray(raw.payments)
      ? raw.payments
      : raw.payments && typeof raw.payments === "object"
        ? Object.values(raw.payments)
        : [],
    settledAt: raw.settledAt || null,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now()
  };
}

// --- Sinkronisasi Data Kasbon ke Transaksi Penjualan (node sales) ---
async function syncSaleWithKasbon(
  item,
  { customerName = null, nextTotalDebt = null, nextPaidAmount, nextRemainingDebt, nextStatus, now }
) {
  if (!ctx.uid || !ctx.storeId || !item.saleId) return;
  try {
    const saleRef = ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/sales/${item.saleId}`);
    const saleSnap = await get(saleRef);
    if (!saleSnap.exists()) return;

    const sale = saleSnap.val() || {};
    const payload = {
      dpAmount: nextPaidAmount,
      remainingKasbon: nextRemainingDebt,
      kasbonStatus: nextStatus,
      kasbonSettledAt: nextStatus === "lunas" ? now : null,
      updatedAt: now
    };

    if (customerName) {
      payload.customerName = customerName;
    }

    if (nextTotalDebt != null) {
      const qty = Math.max(0, Number(sale.qty) || 0);
      const totalCogs =
        sale.totalCogs != null
          ? Math.max(0, Number(sale.totalCogs) || 0)
          : Math.max(0, (Number(sale.modalPerUnit) || 0) * qty);

      payload.subtotal = nextTotalDebt;
      if (qty > 0) {
        payload.unitPrice = Math.round(nextTotalDebt / qty);
      }
      payload.profit = nextTotalDebt - totalCogs;
    }

    await update(saleRef, payload);
  } catch (err) {
    console.warn("Sinkronisasi penjualan kasbon gagal:", err);
  }
}

// --- Helper: Batalkan Penjualan Terkait & Kembalikan Stok FIFO Akurat Per Batch ---
async function cancelSaleAndRestoreStock(item) {
  const now = Date.now();
  const basePath = `users/${ctx.uid}/storeData/${ctx.storeId}`;
  const saleRef = ref(db, `${basePath}/sales/${item.saleId}`);
  const saleSnap = await get(saleRef);

  let restoredInfo = "";

  if (saleSnap.exists()) {
    const sale = saleSnap.val() || {};
    const productId = sale.productId;
    const qtyToRestore = Math.max(0, Number(sale.qty) || 0);

    if (productId && qtyToRestore > 0) {
      const prodRef = ref(db, `${basePath}/products/${productId}`);
      const prodSnap = await get(prodRef);

      if (prodSnap.exists()) {
        const prod = prodSnap.val() || {};
        let existingBatches = [];

        if (Array.isArray(prod.batches)) {
          existingBatches = prod.batches;
        } else if (prod.batches && typeof prod.batches === "object") {
          existingBatches = Object.values(prod.batches);
        } else if ((Number(prod.stock) || 0) > 0) {
          existingBatches = [
            {
              batchId: `init_${productId}`,
              supplier: "Stok Awal",
              modalPerUnit: Number(prod.buyPrice) || 0,
              qtyInitial: Number(prod.stock) || 0,
              qtyRemaining: Number(prod.stock) || 0,
              source: "Stok Awal",
              createdAt: Number(prod.createdAt) || now
            }
          ];
        }

        const activeBatches = existingBatches
          .filter((b) => (Number(b.qtyRemaining) || 0) > 0)
          .map((b) => ({ ...b }));

        const consumedList = Array.isArray(sale.consumedBatches)
          ? sale.consumedBatches
          : sale.consumedBatches && typeof sale.consumedBatches === "object"
            ? Object.values(sale.consumedBatches)
            : [];

        if (consumedList.length > 0) {
          consumedList.forEach((cb, idx) => {
            const restoreQty = Math.max(0, Number(cb.qty) || 0);
            if (restoreQty <= 0) return;

            const existingIdx = cb.batchId
              ? activeBatches.findIndex((b) => b.batchId === cb.batchId)
              : -1;

            if (existingIdx >= 0) {
              const nextRem = (Number(activeBatches[existingIdx].qtyRemaining) || 0) + restoreQty;
              activeBatches[existingIdx].qtyRemaining = nextRem;
              activeBatches[existingIdx].qtyInitial = Math.max(
                Number(activeBatches[existingIdx].qtyInitial) || 0,
                nextRem
              );
            } else {
              activeBatches.push({
                batchId: cb.batchId || `retur_${now}_${idx}`,
                supplier: (cb.supplier || "Retur Kasbon").trim(),
                modalPerUnit: Math.max(0, Number(cb.modalPerUnit) || 0),
                qtyInitial: Math.max(restoreQty, Number(cb.qtyInitial) || restoreQty),
                qtyRemaining: restoreQty,
                source: cb.source || `Batal Kasbon (${item.customerName})`,
                createdAt: Number(cb.createdAt) || Number(sale.soldAt) || now
              });
            }
          });
        } else {
          activeBatches.push({
            batchId: `retur_${now}`,
            supplier: (sale.batchSupplier || "Retur Kasbon").trim(),
            modalPerUnit: Math.max(0, Number(sale.modalPerUnit) || Number(prod.buyPrice) || 0),
            qtyInitial: qtyToRestore,
            qtyRemaining: qtyToRestore,
            source: `Batal Kasbon (${item.customerName})`,
            createdAt: Number(sale.soldAt) || now
          });
        }

        activeBatches.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
        const nextStock = activeBatches.reduce((sum, b) => sum + (Number(b.qtyRemaining) || 0), 0);

        await update(prodRef, {
          stock: nextStock,
          batches: activeBatches,
          updatedAt: now
        });

        restoredInfo = ` & +${qtyToRestore} unit "${sale.productName || prod.name}" dikembalikan ke stok`;
      }
    }

    await remove(saleRef);
  }

  await remove(ref(db, `${basePath}/kasbon/${item.id}`));
  return restoredInfo;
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
    const pct =
      item.totalDebt > 0
        ? Math.min(100, Math.round((item.paidAmount / item.totalDebt) * 100))
        : 100;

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
            ${
              item.payments.length > 0
                ? `<span class="text-[11px] font-semibold text-indigo-600">
                    ${item.payments.length}x riwayat bayar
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

      <!-- Progress Bar & Tombol Aksi -->
      <div class="mt-3.5 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 flex-1 min-w-[160px] max-w-xs">
          <div class="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
            <div class="h-full rounded-full ${isLunas ? "bg-emerald-500" : "bg-gradient-to-r from-brand-500 to-indigo-500"} transition-all" style="width: ${pct}%"></div>
          </div>
          <span class="text-[11px] font-bold text-slate-500 shrink-0">${pct}%</span>
        </div>

        <div class="flex flex-wrap items-center gap-2 ml-auto">
          ${
            !isLunas
              ? `
                <button type="button" data-kasbon-pay="${item.id}"
                  class="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-200 hover:border-emerald-600 text-xs font-bold inline-flex items-center gap-1 transition">
                  <i data-lucide="coins" class="w-3.5 h-3.5"></i>
                  <span>Catat Cicil</span>
                </button>
                <button type="button" data-kasbon-settle="${item.id}"
                  class="px-3 py-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-bold shadow-xs inline-flex items-center gap-1 transition">
                  <i data-lucide="check-check" class="w-3.5 h-3.5"></i>
                  <span>Lunas</span>
                </button>
              `
              : ""
          }

          <button type="button" data-kasbon-edit="${item.id}" title="Edit Data"
            class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 text-slate-600 text-xs font-bold inline-flex items-center gap-1 transition">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            <span>Edit</span>
          </button>

          <button type="button" data-kasbon-delete="${item.id}" title="Hapus Catatan"
            class="px-3 py-1.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center gap-1 transition">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            <span>Hapus</span>
          </button>
        </div>
      </div>
    `;

    card.querySelector(`[data-kasbon-pay="${item.id}"]`)?.addEventListener("click", () => {
      openPayKasbonModal(item);
    });
    card.querySelector(`[data-kasbon-settle="${item.id}"]`)?.addEventListener("click", () => {
      confirmSettleKasbon(item);
    });
    card.querySelector(`[data-kasbon-edit="${item.id}"]`)?.addEventListener("click", () => {
      openEditKasbonModal(item);
    });
    card.querySelector(`[data-kasbon-delete="${item.id}"]`)?.addEventListener("click", () => {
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

// --- Edit Data Kasbon ---
function openEditKasbonModal(item) {
  document.getElementById("kasbon-edit-id").value = item.id;
  document.getElementById("kasbon-edit-name").value = item.customerName;
  document.getElementById("kasbon-edit-total").value = String(item.totalDebt);
  document.getElementById("kasbon-edit-paid-hint").textContent =
    `Sudah terbayar: ${formatRupiah(item.paidAmount)}`;
  document.getElementById("kasbon-edit-phone").value = item.phone || "";
  document.getElementById("kasbon-edit-due").value = item.dueDate || "";
  document.getElementById("kasbon-edit-note").value = item.note || "";

  document.getElementById("modal-kasbon-edit")?.classList.remove("hidden");
  document.getElementById("kasbon-edit-name")?.focus();
  if (window.lucide) lucide.createIcons();
}

async function submitEditKasbon(e) {
  e.preventDefault();
  if (!ctx.uid || !ctx.storeId) return;

  const id = document.getElementById("kasbon-edit-id").value;
  const existing = kasbonList.find((k) => k.id === id);
  if (!existing) return;

  const customerName = document.getElementById("kasbon-edit-name").value.trim();
  const nextTotalDebt = Math.max(0, parseInt(document.getElementById("kasbon-edit-total").value, 10) || 0);
  const phone = document.getElementById("kasbon-edit-phone").value.trim();
  const dueDate = document.getElementById("kasbon-edit-due").value;
  const note = document.getElementById("kasbon-edit-note").value.trim();

  if (!customerName || nextTotalDebt <= 0) {
    ctx.showToast("Nama pelanggan dan total utang wajib diisi.", "error");
    return;
  }

  const clampedPaid = Math.min(existing.paidAmount, nextTotalDebt);
  const nextRemaining = Math.max(0, nextTotalDebt - clampedPaid);
  const nextStatus = nextRemaining <= 0 ? "lunas" : "belum_lunas";
  const now = Date.now();

  const btn = document.getElementById("btn-save-kasbon-edit");
  btn.disabled = true;

  try {
    await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon/${id}`), {
      customerName,
      phone,
      totalDebt: nextTotalDebt,
      paidAmount: clampedPaid,
      remainingDebt: nextRemaining,
      status: nextStatus,
      dueDate,
      note,
      settledAt: nextStatus === "lunas" ? existing.settledAt || now : null,
      updatedAt: now
    });

    await syncSaleWithKasbon(existing, {
      customerName,
      nextTotalDebt,
      nextPaidAmount: clampedPaid,
      nextRemainingDebt: nextRemaining,
      nextStatus,
      now
    });

    document.getElementById("modal-kasbon-edit")?.classList.add("hidden");
    ctx.showToast(`Data kasbon "${customerName}" diperbarui.`, "success");
  } catch (err) {
    console.error("Edit kasbon error:", err);
    ctx.showToast("Gagal memperbarui data kasbon.", "error");
  } finally {
    btn.disabled = false;
  }
}

// --- Catat Cicilan Pembayaran ---
function updatePayPreview() {
  if (!activePayTarget) return;
  const inputVal = Math.max(0, parseInt(document.getElementById("kasbon-pay-amount").value, 10) || 0);
  const capped = Math.min(activePayTarget.remainingDebt, inputVal);
  const leftAfter = Math.max(0, activePayTarget.remainingDebt - capped);
  const el = document.getElementById("kasbon-pay-preview-left");
  if (el) {
    if (leftAfter === 0 && inputVal > 0) {
      el.textContent = "Status akan otomatis berubah menjadi LUNAS (sisa Rp 0)";
      el.className = "text-[11px] text-emerald-600 font-bold mt-1.5";
    } else {
      el.textContent = `Perkiraan sisa setelah bayar: ${formatRupiah(leftAfter)}`;
      el.className = "text-[11px] text-slate-500 font-semibold mt-1.5";
    }
  }
}

function openPayKasbonModal(item) {
  activePayTarget = item;
  document.getElementById("kasbon-pay-id").value = item.id;
  document.getElementById("kasbon-pay-subtitle").textContent =
    `${item.customerName} · Total ${formatRupiah(item.totalDebt)}`;
  document.getElementById("kasbon-pay-remaining-now").textContent = formatRupiah(item.remainingDebt);

  const amtInput = document.getElementById("kasbon-pay-amount");
  amtInput.max = String(item.remainingDebt);
  amtInput.value = "";
  document.getElementById("kasbon-pay-note").value = "";

  updatePayPreview();
  document.getElementById("modal-kasbon-pay")?.classList.remove("hidden");
  amtInput.focus();
  if (window.lucide) lucide.createIcons();
}

async function submitPayKasbon(e) {
  e.preventDefault();
  if (!ctx.uid || !ctx.storeId) return;

  const id = document.getElementById("kasbon-pay-id").value;
  const item = kasbonList.find((k) => k.id === id);
  if (!item) return;

  const payAmount = parseInt(document.getElementById("kasbon-pay-amount").value, 10) || 0;
  const payNote = document.getElementById("kasbon-pay-note").value.trim();

  if (payAmount <= 0) {
    ctx.showToast("Nominal cicilan minimal Rp 1.", "error");
    return;
  }
  if (payAmount > item.remainingDebt) {
    ctx.showToast(`Nominal cicilan melebihi sisa piutang (${formatRupiah(item.remainingDebt)}).`, "error");
    return;
  }

  const now = Date.now();
  const nextPaid = item.paidAmount + payAmount;
  const nextRemaining = Math.max(0, item.totalDebt - nextPaid);
  const nextStatus = nextRemaining <= 0 ? "lunas" : "belum_lunas";
  const nextPayments = [
    ...item.payments,
    {
      amount: payAmount,
      note: payNote || (nextStatus === "lunas" ? "Pelunasan cicilan terakhir" : "Cicilan pembayaran"),
      paidAt: now
    }
  ];

  const btn = document.getElementById("btn-save-kasbon-pay");
  btn.disabled = true;

  try {
    await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon/${id}`), {
      paidAmount: nextPaid,
      remainingDebt: nextRemaining,
      status: nextStatus,
      payments: nextPayments,
      settledAt: nextStatus === "lunas" ? now : null,
      updatedAt: now
    });

    await syncSaleWithKasbon(item, {
      nextPaidAmount: nextPaid,
      nextRemainingDebt: nextRemaining,
      nextStatus,
      now
    });

    document.getElementById("modal-kasbon-pay")?.classList.add("hidden");
    activePayTarget = null;

    if (nextStatus === "lunas") {
      fireLunasConfetti();
      ctx.showToast(`Cicilan ${formatRupiah(payAmount)} dicatat — kasbon "${item.customerName}" LUNAS!`, "success");
    } else {
      ctx.showToast(`Cicilan ${formatRupiah(payAmount)} dicatat (sisa ${formatRupiah(nextRemaining)}).`, "success");
    }
  } catch (err) {
    console.error("Pay kasbon error:", err);
    ctx.showToast("Gagal menyimpan cicilan.", "error");
  } finally {
    btn.disabled = false;
  }
}

// --- Aksi Lunas Sekaligus ---
async function confirmSettleKasbon(item) {
  if (window.Swal) {
    const res = await window.Swal.fire({
      title: "Tandai Lunas Kasbon?",
      html: `<p class="text-xs text-slate-500">Sisa piutang atas nama <b>${escapeHtml(item.customerName)}</b> sebesar <b>${formatRupiah(item.remainingDebt)}</b> akan ditandai <b>Lunas</b>.</p>`,
      icon: "question",
      showCancelButton: true,
      confirmButtonText: "Ya, Tandai Lunas",
      cancelButtonText: "Batal",
      confirmButtonColor: "#059669",
      cancelButtonColor: "#64748B",
      reverseButtons: true
    });
    if (!res.isConfirmed) return;
  }

  const now = Date.now();
  const settleDelta = item.remainingDebt;
  const nextPayments =
    settleDelta > 0
      ? [
          ...item.payments,
          {
            amount: settleDelta,
            note: "Pelunasan penuh",
            paidAt: now
          }
        ]
      : item.payments;

  try {
    await update(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon/${item.id}`), {
      paidAmount: item.totalDebt,
      remainingDebt: 0,
      status: "lunas",
      payments: nextPayments,
      settledAt: now,
      updatedAt: now
    });

    await syncSaleWithKasbon(item, {
      nextPaidAmount: item.totalDebt,
      nextRemainingDebt: 0,
      nextStatus: "lunas",
      now
    });

    fireLunasConfetti();
    ctx.showToast(`Kasbon "${item.customerName}" telah LUNAS!`, "success");
  } catch (err) {
    console.error("Settle kasbon error:", err);
    ctx.showToast("Gagal menandai kasbon sebagai lunas.", "error");
  }
}

// --- Hapus Kasbon (Dengan Opsi Khusus untuk Kasbon Dari Penjualan) ---
async function confirmDeleteKasbon(item) {
  const isFromSale = Boolean(item.saleId);

  if (window.Swal) {
    if (isFromSale) {
      const res = await window.Swal.fire({
        title: "Hapus Kasbon Dari Penjualan?",
        html: `
          <div class="text-left space-y-2.5 text-xs text-slate-600">
            <p class="text-center">
              Piutang atas nama <b class="text-slate-900">${escapeHtml(item.customerName)}</b>
              sebesar <b class="text-slate-900">${formatRupiah(item.totalDebt)}</b> terhubung dengan transaksi penjualan.
            </p>
            <div class="rounded-xl bg-rose-50 border border-rose-200/80 p-3">
              <p class="font-bold text-rose-700">Batalkan Jual &amp; Kembalikan Stok</p>
              <p class="text-[11px] text-rose-600/90 mt-0.5">Menghapus kasbon &amp; riwayat terjual (omzet/untung dibatalkan), lalu mengembalikan stok ke lapisan FIFO Inventaris.</p>
            </div>
            <div class="rounded-xl bg-amber-50 border border-amber-200/80 p-3">
              <p class="font-bold text-amber-800">Hapus Kasbon Saja</p>
              <p class="text-[11px] text-amber-700/90 mt-0.5">Menghapus catatan piutang ini (status piutang di Rekap dianggap selesai); barang tetap terjual &amp; stok tetap berkurang.</p>
            </div>
          </div>
        `,
        icon: "warning",
        showDenyButton: true,
        showCancelButton: true,
        confirmButtonText: "Batalkan Jual & Kembalikan Stok",
        denyButtonText: "Hapus Kasbon Saja",
        cancelButtonText: "Batal",
        confirmButtonColor: "#E11D48",
        denyButtonColor: "#D97706",
        cancelButtonColor: "#64748B",
        reverseButtons: true,
        customClass: {
          actions: "flex-wrap gap-2"
        }
      });

      if (res.isConfirmed) {
        try {
          const info = await cancelSaleAndRestoreStock(item);
          ctx.showToast(`Penjualan dibatalkan${info}.`, "success");
        } catch (err) {
          console.error("Cancel sale & delete kasbon error:", err);
          ctx.showToast("Gagal membatalkan penjualan dan mengembalikan stok.", "error");
        }
        return;
      }

      if (res.isDenied) {
        try {
          const now = Date.now();
          await syncSaleWithKasbon(item, {
            nextPaidAmount: item.totalDebt,
            nextRemainingDebt: 0,
            nextStatus: "lunas",
            now
          });
          await remove(ref(db, `users/${ctx.uid}/storeData/${ctx.storeId}/kasbon/${item.id}`));
          ctx.showToast(`Catatan kasbon "${item.customerName}" dihapus (penjualan tetap tercatat).`, "success");
        } catch (err) {
          console.error("Delete kasbon only error:", err);
          ctx.showToast("Gagal menghapus catatan kasbon.", "error");
        }
        return;
      }

      return;
    }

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

  // Modal 7: Tambah Kasbon
  const addModal = document.getElementById("modal-kasbon-add");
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

  const openAddModal = () => {
    document.getElementById("kasbon-add-form")?.reset();
    updateAddPreview();
    addModal?.classList.remove("hidden");
    addNameInput?.focus();
    if (window.lucide) lucide.createIcons();
  };
  const closeAddModal = () => addModal?.classList.add("hidden");

  document.getElementById("btn-open-kasbon-add")?.addEventListener("click", openAddModal);
  document.getElementById("btn-close-kasbon-add")?.addEventListener("click", closeAddModal);
  document.getElementById("btn-cancel-kasbon-add")?.addEventListener("click", closeAddModal);
  addModal?.addEventListener("click", (e) => {
    if (e.target === addModal) closeAddModal();
  });
  document.getElementById("kasbon-add-form")?.addEventListener("submit", submitAddKasbon);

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

  // Modal 8: Edit Data Kasbon
  const editModal = document.getElementById("modal-kasbon-edit");
  const closeEditModal = () => editModal?.classList.add("hidden");
  document.getElementById("btn-close-kasbon-edit")?.addEventListener("click", closeEditModal);
  document.getElementById("btn-cancel-kasbon-edit")?.addEventListener("click", closeEditModal);
  editModal?.addEventListener("click", (e) => {
    if (e.target === editModal) closeEditModal();
  });
  document.getElementById("kasbon-edit-form")?.addEventListener("submit", submitEditKasbon);

  // Modal 9: Catat Cicil
  const payModal = document.getElementById("modal-kasbon-pay");
  const closePayModal = () => {
    activePayTarget = null;
    payModal?.classList.add("hidden");
  };
  document.getElementById("btn-close-kasbon-pay")?.addEventListener("click", closePayModal);
  document.getElementById("btn-cancel-kasbon-pay")?.addEventListener("click", closePayModal);
  payModal?.addEventListener("click", (e) => {
    if (e.target === payModal) closePayModal();
  });
  document.getElementById("kasbon-pay-amount")?.addEventListener("input", updatePayPreview);
  document.getElementById("btn-kasbon-pay-full-fill")?.addEventListener("click", () => {
    if (!activePayTarget) return;
    document.getElementById("kasbon-pay-amount").value = String(activePayTarget.remainingDebt);
    updatePayPreview();
  });
  document.querySelectorAll(".kasbon-pay-pct-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!activePayTarget) return;
      const pct = parseInt(btn.dataset.payPct, 10) || 0;
      const val = Math.max(1, Math.round((activePayTarget.remainingDebt * pct) / 100));
      document.getElementById("kasbon-pay-amount").value = String(val);
      updatePayPreview();
    });
  });
  document.getElementById("kasbon-pay-form")?.addEventListener("submit", submitPayKasbon);

  // Filter Tabs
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

  // Search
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