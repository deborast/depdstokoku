import { auth, db } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  set,
  push,
  update,
  remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const MAX_STORES = 5;

const COLOR_MAP = {
  blue: "bg-gradient-to-br from-[#2563EB] to-[#155DFC]",
  purple: "bg-gradient-to-br from-[#8B5CF6] to-[#7C3AED]",
  teal: "bg-gradient-to-br from-[#14B8A6] to-[#0D9488]",
  orange: "bg-gradient-to-br from-[#FB923C] to-[#F97316]",
  pink: "bg-gradient-to-br from-[#F472B6] to-[#EC4899]",
  rose: "bg-gradient-to-br from-[#FB7185] to-[#E11D48]",
  emerald: "bg-gradient-to-br from-[#10B981] to-[#059669]",
  amber: "bg-gradient-to-br from-[#F59E0B] to-[#D97706]",
  indigo: "bg-gradient-to-br from-[#6366F1] to-[#4F46E5]",
  slate: "bg-gradient-to-br from-[#475569] to-[#334155]"
};

let currentUser = null;
let storesList = [];
let pendingDeleteStore = null;
let toastTimer = null;

// DOM Elements
const greetingName = document.getElementById("greeting-name");
const storesContainer = document.getElementById("stores-container");
const btnLogout = document.getElementById("btn-logout");

// Toast Pop-up
const toastPopup = document.getElementById("toast-popup");
const toastMessage = document.getElementById("toast-message");
const toastIconWrap = document.getElementById("toast-icon-wrap");
const btnCloseToast = document.getElementById("btn-close-toast");

// Modal Tambah/Edit
const storeModal = document.getElementById("store-modal");
const modalTitle = document.getElementById("modal-title");
const storeForm = document.getElementById("store-form");
const editStoreIdInput = document.getElementById("edit-store-id");
const storeNameInput = document.getElementById("store-name");
const storeCategoryInput = document.getElementById("store-category");
const btnCloseModal = document.getElementById("btn-close-modal");
const btnCancelModal = document.getElementById("btn-cancel-modal");
const btnSaveStore = document.getElementById("btn-save-store");
const btnSaveText = document.getElementById("btn-save-text");

// Modal Hapus
const deleteModal = document.getElementById("delete-modal");
const deleteModalDesc = document.getElementById("delete-modal-desc");
const btnCancelDelete = document.getElementById("btn-cancel-delete");
const btnConfirmDelete = document.getElementById("btn-confirm-delete");

function showToast(message, type = "success") {
  if (toastTimer) clearTimeout(toastTimer);

  toastMessage.textContent = message;
  toastIconWrap.className = "w-8 h-8 rounded-xl flex items-center justify-center shrink-0";

  if (type === "success") {
    toastIconWrap.classList.add("bg-emerald-50", "text-emerald-600");
    toastIconWrap.innerHTML = `<i data-lucide="sparkles" class="w-4 h-4"></i>`;
  } else {
    toastIconWrap.classList.add("bg-red-50", "text-red-600");
    toastIconWrap.innerHTML = `<i data-lucide="alert-circle" class="w-4 h-4"></i>`;
  }

  toastPopup.classList.remove("hidden");
  toastPopup.classList.remove("animate-pop-toast");
  void toastPopup.offsetWidth;
  toastPopup.classList.add("animate-pop-toast");

  if (window.lucide) lucide.createIcons();

  toastTimer = setTimeout(() => {
    toastPopup.classList.add("hidden");
  }, 3200);
}

btnCloseToast.addEventListener("click", () => {
  if (toastTimer) clearTimeout(toastTimer);
  toastPopup.classList.add("hidden");
});

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getInitials(name = "") {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "TK";
}

function capitalize(str = "") {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

async function ensureDefaultStore(uid) {
  const storesRef = ref(db, `users/${uid}/stores`);
  const snap = await get(storesRef);

  if (!snap.exists()) {
    const defaultStoreId = "store_utama";
    await set(ref(db, `users/${uid}/stores/${defaultStoreId}`), {
      id: defaultStoreId,
      name: "Toko Utama",
      category: "Peralatan & Mesin",
      color: "blue",
      isDefault: true,
      createdAt: Date.now()
    });
    await set(ref(db, `users/${uid}/storeData/${defaultStoreId}/meta`), {
      initializedAt: Date.now()
    });
  }
}

async function loadStores() {
  if (!currentUser) return;
  const uid = currentUser.uid;

  try {
    await ensureDefaultStore(uid);

    const [storesSnap, storeDataSnap] = await Promise.all([
      get(ref(db, `users/${uid}/stores`)),
      get(ref(db, `users/${uid}/storeData`))
    ]);

    const storesObj = storesSnap.exists() ? storesSnap.val() : {};
    const storeDataObj = storeDataSnap.exists() ? storeDataSnap.val() : {};

    storesList = Object.entries(storesObj)
      .map(([id, data]) => {
        const products = storeDataObj?.[id]?.products || {};
        const itemCount = Object.keys(products).length;
        return {
          id,
          name: data.name || "Toko",
          category: data.category || "Lainnya",
          color: COLOR_MAP[data.color] ? data.color : "blue",
          isDefault: Boolean(data.isDefault),
          createdAt: data.createdAt || 0,
          itemCount
        };
      })
      .sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.createdAt - b.createdAt;
      });

    renderStores();
  } catch (err) {
    console.error("Load stores error:", err);
    showToast("Gagal memuat daftar toko. Coba muat ulang.", "error");
  }
}

function renderStores() {
  storesContainer.innerHTML = "";

  storesList.forEach((store) => {
    const bgClass = COLOR_MAP[store.color] || COLOR_MAP.blue;
    const initials = getInitials(store.name);

    const card = document.createElement("div");
    card.className =
      "group relative w-[240px] bg-white rounded-2xl border border-slate-200/80 shadow-[0_8px_24px_-12px_rgba(15,23,42,0.12)] hover:shadow-[0_14px_30px_-10px_rgba(21,93,252,0.18)] hover:border-brand-500/40 p-3.5 cursor-pointer transition-all duration-200 hover:-translate-y-1 flex flex-col";

    card.innerHTML = `
      <div class="relative w-full aspect-square rounded-xl ${bgClass} text-white flex flex-col items-center justify-center select-none overflow-hidden">
        <div class="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
          <button type="button" data-action="edit" data-id="${store.id}" title="Edit toko"
            class="w-7 h-7 rounded-lg bg-black/25 hover:bg-black/45 backdrop-blur-sm text-white flex items-center justify-center transition">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
          </button>
          ${
            !store.isDefault
              ? `<button type="button" data-action="delete" data-id="${store.id}" title="Hapus toko"
                  class="w-7 h-7 rounded-lg bg-black/25 hover:bg-red-600 backdrop-blur-sm text-white flex items-center justify-center transition">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>`
              : ""
          }
        </div>

        <i data-lucide="store" class="w-8 h-8 mb-2 stroke-[1.9]"></i>
        <span class="text-sm font-extrabold tracking-wider">${escapeHtml(initials)}</span>
      </div>

      <div class="pt-3.5 px-1 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <h3 class="text-sm font-bold text-slate-900 truncate">${escapeHtml(store.name)}</h3>
          <p class="text-[11px] text-slate-400 mt-0.5">${store.itemCount} jenis barang</p>
        </div>
        <i data-lucide="arrow-right" class="w-4 h-4 text-slate-300 group-hover:text-brand-600 group-hover:translate-x-0.5 transition shrink-0"></i>
      </div>
    `;

    card.addEventListener("click", () => selectStore(store));

    const editBtn = card.querySelector('[data-action="edit"]');
    if (editBtn) {
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openModal(store);
      });
    }

    const deleteBtn = card.querySelector('[data-action="delete"]');
    if (deleteBtn) {
      deleteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDeleteModal(store);
      });
    }

    storesContainer.appendChild(card);
  });

  if (storesList.length < MAX_STORES) {
    const addCard = document.createElement("button");
    addCard.type = "button";
    addCard.className =
      "group w-[240px] bg-white rounded-2xl border-2 border-dashed border-slate-200 hover:border-brand-500/60 p-3.5 text-left cursor-pointer transition-all duration-200 hover:-translate-y-1 flex flex-col";

    addCard.innerHTML = `
      <div class="w-full aspect-square rounded-xl bg-slate-100/80 group-hover:bg-brand-50/70 text-slate-400 group-hover:text-brand-600 flex items-center justify-center transition">
        <i data-lucide="plus" class="w-7 h-7 stroke-[1.8]"></i>
      </div>
      <div class="pt-3.5 px-1">
        <h3 class="text-sm font-bold text-slate-900">Tambah Toko</h3>
        <p class="text-[11px] text-slate-400 mt-0.5">Buat cabang baru (${storesList.length}/${MAX_STORES})</p>
      </div>
    `;

    addCard.addEventListener("click", () => openModal(null));
    storesContainer.appendChild(addCard);
  }

  if (window.lucide) lucide.createIcons();
}

async function selectStore(store) {
  if (!currentUser) return;
  try {
    await update(ref(db, `users/${currentUser.uid}/profile`), {
      activeStoreId: store.id,
      activeStoreName: store.name
    });
    localStorage.setItem("stokoku_active_store", store.id);
    localStorage.setItem("stokoku_active_store_name", store.name);
    localStorage.setItem("stokoku_last_page", "dashboard");
    window.location.href = "app.html";
  } catch (err) {
    console.error("Select store error:", err);
    showToast("Gagal membuka toko. Coba lagi.", "error");
  }
}

// Modal Tambah / Edit
function openModal(store = null) {
  if (!store && storesList.length >= MAX_STORES) {
    showToast(`Maksimal ${MAX_STORES} toko per akun.`, "error");
    return;
  }

  storeForm.reset();

  if (store) {
    modalTitle.textContent = "Edit Toko";
    btnSaveText.textContent = "Simpan Perubahan";
    editStoreIdInput.value = store.id;
    storeNameInput.value = store.name;
    storeCategoryInput.value = store.category;
    const colorRadio = storeForm.querySelector(`input[name="store-color"][value="${store.color}"]`);
    if (colorRadio) colorRadio.checked = true;
  } else {
    modalTitle.textContent = "Tambah Toko Baru";
    btnSaveText.textContent = "Simpan Toko";
    editStoreIdInput.value = "";
    const blueRadio = storeForm.querySelector('input[name="store-color"][value="blue"]');
    if (blueRadio) blueRadio.checked = true;
  }

  storeModal.classList.remove("hidden");
  storeNameInput.focus();
  if (window.lucide) lucide.createIcons();
}

function closeModal() {
  storeModal.classList.add("hidden");
}

btnCloseModal.addEventListener("click", closeModal);
btnCancelModal.addEventListener("click", closeModal);
storeModal.addEventListener("click", (e) => {
  if (e.target === storeModal) closeModal();
});

storeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return;

  const uid = currentUser.uid;
  const editId = editStoreIdInput.value.trim();
  const name = storeNameInput.value.trim();
  const category = storeCategoryInput.value;
  const color = storeForm.querySelector('input[name="store-color"]:checked')?.value || "blue";

  if (!name) return;

  btnSaveStore.disabled = true;
  btnSaveText.textContent = "Menyimpan...";

  try {
    if (editId) {
      await update(ref(db, `users/${uid}/stores/${editId}`), {
        name,
        category,
        color,
        updatedAt: Date.now()
      });
      if (localStorage.getItem("stokoku_active_store") === editId) {
        localStorage.setItem("stokoku_active_store_name", name);
      }
      showToast(`Toko "${name}" berhasil diperbarui!`, "success");
    } else {
      if (storesList.length >= MAX_STORES) {
        showToast(`Maksimal ${MAX_STORES} toko per akun.`, "error");
        return;
      }
      const newStoreRef = push(ref(db, `users/${uid}/stores`));
      const newStoreId = newStoreRef.key;

      await set(newStoreRef, {
        id: newStoreId,
        name,
        category,
        color,
        isDefault: false,
        createdAt: Date.now()
      });

      await set(ref(db, `users/${uid}/storeData/${newStoreId}/meta`), {
        initializedAt: Date.now()
      });

      showToast(`Toko "${name}" berhasil ditambahkan!`, "success");
    }

    closeModal();
    await loadStores();
  } catch (err) {
    console.error("Save store error:", err);
    showToast("Gagal menyimpan toko. Coba lagi.", "error");
  } finally {
    btnSaveStore.disabled = false;
    btnSaveText.textContent = editId ? "Simpan Perubahan" : "Simpan Toko";
  }
});

// Modal Hapus
function openDeleteModal(store) {
  if (store.isDefault) {
    showToast("Toko Utama tidak dapat dihapus.", "error");
    return;
  }
  pendingDeleteStore = store;
  deleteModalDesc.textContent = `Toko "${store.name}" beserta seluruh data barang dan riwayatnya akan dihapus permanen.`;
  deleteModal.classList.remove("hidden");
  if (window.lucide) lucide.createIcons();
}

function closeDeleteModal() {
  pendingDeleteStore = null;
  deleteModal.classList.add("hidden");
}

btnCancelDelete.addEventListener("click", closeDeleteModal);
deleteModal.addEventListener("click", (e) => {
  if (e.target === deleteModal) closeDeleteModal();
});

btnConfirmDelete.addEventListener("click", async () => {
  if (!currentUser || !pendingDeleteStore || pendingDeleteStore.isDefault) return;

  const uid = currentUser.uid;
  const target = pendingDeleteStore;

  btnConfirmDelete.disabled = true;
  btnConfirmDelete.textContent = "Menghapus...";

  try {
    await Promise.all([
      remove(ref(db, `users/${uid}/stores/${target.id}`)),
      remove(ref(db, `users/${uid}/storeData/${target.id}`))
    ]);

    if (localStorage.getItem("stokoku_active_store") === target.id) {
      localStorage.removeItem("stokoku_active_store");
      localStorage.removeItem("stokoku_active_store_name");
      await update(ref(db, `users/${uid}/profile`), {
        activeStoreId: "",
        activeStoreName: ""
      });
    }

    closeDeleteModal();
    showToast(`Toko "${target.name}" berhasil dihapus.`, "success");
    await loadStores();
  } catch (err) {
    console.error("Delete store error:", err);
    showToast("Gagal menghapus toko. Coba lagi.", "error");
  } finally {
    btnConfirmDelete.disabled = false;
    btnConfirmDelete.textContent = "Ya, Hapus";
  }
});

// Logout
btnLogout.addEventListener("click", async () => {
  localStorage.removeItem("stokoku_active_store");
  localStorage.removeItem("stokoku_active_store_name");
  await signOut(auth);
  window.location.href = "login.html";
});

// Auth Guard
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

  currentUser = user;
  const displayName = user.displayName || user.email?.split("@")[0] || "Pemilik";
  greetingName.textContent = `Halo, ${capitalize(displayName)}`;

  await loadStores();
});