(() => {
  "use strict";

  // Isi dengan URL Web App Google Apps Script (/exec) setelah Kode.gs di-deploy.
  // Selama kosong, aplikasi otomatis memakai penyimpanan lokal (localStorage).
  const API_URL =
    "https://script.google.com/macros/s/AKfycbxwuTQsjEtYMIlbJufrbMhPOY9ApOp8xmNhUXVBrwp8kFyl-yJOWESnrjoQvbjG0jrxfw/exec";
  const STORAGE_KEY = "pembukuan_ytta_state_v1";

  const CHANNELS = ["Gerobak", "GoFood", "GrabFood", "ShopeeFood"];

  const VIEW_META = {
    dashboard: {
      title: "Ringkasan Harian",
      subtitle: "Pantau omzet, komisi kanal, dan arus kas.",
    },
    transactions: {
      title: "Transaksi",
      subtitle: "Catat penjualan per kanal dan pengeluaran operasional.",
    },
    closing: {
      title: "Stok & Tutup Buku",
      subtitle: "Hitung sisa tahu harian dan cocokkan kas fisik laci.",
    },
    settings: {
      title: "Menu & Komisi",
      subtitle: "Atur harga jual per kanal, HPP, dan potongan komisi.",
    },
  };

  function getTodayWIB() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  function createDefaultState() {
    const today = getTodayWIB();
    return {
      transactions: [],
      menuConfig: {
        prices: {
          "Original Pedas": {
            Gerobak: 3500,
            GoFood: 4500,
            GrabFood: 4500,
            ShopeeFood: 4500,
          },
          "Jamur Saos Tiram": {
            Gerobak: 4000,
            GoFood: 5000,
            GrabFood: 5000,
            ShopeeFood: 5000,
          },
          "Isi Tongkol Pedas": {
            Gerobak: 4000,
            GoFood: 5000,
            GrabFood: 5000,
            ShopeeFood: 5000,
          },
        },
        hpp: {
          "Original Pedas": 2000,
          "Jamur Saos Tiram": 2300,
          "Isi Tongkol Pedas": 2500,
        },
        commissions: {
          Gerobak: 0,
          GoFood: 0,
          GrabFood: 0,
          ShopeeFood: 0,
        },
      },
      stockRecords: {
        [today]: {
          "Original Pedas": { awal: 0, rusak: 0 },
          "Jamur Saos Tiram": { awal: 0, rusak: 0 },
          "Isi Tongkol Pedas": { awal: 0, rusak: 0 },
        },
      },
      cashDrawers: {
        [today]: { opening: 0, closing: 0, saved: false },
      },
      orders: [],
    };
  }

  function normalizeState(raw) {
    const base = createDefaultState();
    if (!raw || typeof raw !== "object") return base;

    const mergedPrices = {
      ...base.menuConfig.prices,
      ...(raw.menuConfig?.prices || {}),
    };
    const mergedHpp = {
      ...base.menuConfig.hpp,
      ...(raw.menuConfig?.hpp || {}),
    };
    const mergedComm = {
      ...base.menuConfig.commissions,
      ...(raw.menuConfig?.commissions || {}),
    };

    return {
      transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
      menuConfig: {
        prices: mergedPrices,
        hpp: mergedHpp,
        commissions: mergedComm,
      },
      stockRecords:
        raw.stockRecords && typeof raw.stockRecords === "object"
          ? raw.stockRecords
          : base.stockRecords,
      cashDrawers:
        raw.cashDrawers && typeof raw.cashDrawers === "object"
          ? raw.cashDrawers
          : base.cashDrawers,
      orders: Array.isArray(raw.orders) ? raw.orders : [],
    };
  }

  let state = createDefaultState();
  let activeDate = getTodayWIB();
  let activeView = "dashboard";
  let toastTimer = null;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatRp(amount) {
    const num = Math.round(Number(amount) || 0);
    const sign = num < 0 ? "-" : "";
    return sign + "Rp" + Math.abs(num).toLocaleString("id-ID");
  }

  function formatDateID(isoDate) {
    if (!isoDate) return "-";
    const parts = isoDate.split("-");
    if (parts.length !== 3) return isoDate;
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "Mei",
      "Jun",
      "Jul",
      "Agu",
      "Sep",
      "Okt",
      "Nov",
      "Des",
    ];
    return `${Number(parts[2])} ${months[Number(parts[1]) - 1] || parts[1]} ${parts[0]}`;
  }

  function showToast(message) {
    const el = $("toast");
    el.textContent = message;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
    }, 2600);
  }

  function setSyncBadge(mode, labelDesktop, labelMobile) {
    const classes = {
      local: "status-pill status-local",
      online: "status-pill status-online",
      error: "status-pill status-error",
    };
    const cls = classes[mode] || classes.local;
    const dEl = $("syncStatus");
    const mEl = $("syncStatusMobile");
    dEl.className = cls;
    dEl.textContent = labelDesktop;
    mEl.className = cls + " mobile-only";
    mEl.textContent = labelMobile || labelDesktop;
  }

  function getVariants() {
    return Object.keys(state.menuConfig.prices);
  }

  function getCommissionPct(tx) {
    if (typeof tx.komisiPct === "number") return tx.komisiPct;
    return Number(state.menuConfig.commissions[tx.kanal]) || 0;
  }

  function getTxAmounts(tx) {
    const gross = Number(tx.nominal) || 0;
    if (tx.jenis !== "Pemasukan") {
      return { gross, commPct: 0, commRp: 0, net: gross };
    }
    const commPct = getCommissionPct(tx);
    const commRp =
      typeof tx.komisiRp === "number"
        ? tx.komisiRp
        : Math.round(gross * (commPct / 100));
    return { gross, commPct, commRp, net: gross - commRp };
  }

  function getDateTransactions(dateStr) {
    return state.transactions.filter((tx) => tx.tanggal === dateStr);
  }

  function ensureDateStock(dateStr) {
    if (!state.stockRecords[dateStr]) {
      state.stockRecords[dateStr] = {};
    }
    getVariants().forEach((v) => {
      if (!state.stockRecords[dateStr][v]) {
        state.stockRecords[dateStr][v] = { awal: 0, rusak: 0 };
      }
    });
    return state.stockRecords[dateStr];
  }

  function ensureDateDrawer(dateStr) {
    if (!state.cashDrawers[dateStr]) {
      state.cashDrawers[dateStr] = { opening: 0, closing: 0, saved: false };
    }
    return state.cashDrawers[dateStr];
  }

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.error("Gagal menyimpan ke localStorage:", err);
    }
  }

  async function loadState() {
    if (!API_URL) {
      try {
        const cached = localStorage.getItem(STORAGE_KEY);
        state = cached
          ? normalizeState(JSON.parse(cached))
          : createDefaultState();
      } catch {
        state = createDefaultState();
      }
      setSyncBadge("local", "Mode Lokal", "Lokal");
      renderAll();
      return;
    }

    setSyncBadge("local", "Memuat...", "Muat...");
    try {
      const res = await fetch(`${API_URL}?action=getAll`, { method: "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const payload = json && json.data ? json.data : json;
      state = normalizeState(payload);
      saveLocal();
      setSyncBadge("online", "Terhubung Sheets", "Online");
      renderAll();
    } catch (err) {
      console.error("Gagal memuat dari server:", err);
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached) state = normalizeState(JSON.parse(cached));
      setSyncBadge("error", "Offline (Cache)", "Offline");
      showToast("Gagal memuat dari Sheets, memakai data lokal.");
      renderAll();
    }
  }

  async function persistState(successMessage) {
    saveLocal();
    if (!API_URL) {
      setSyncBadge("local", "Mode Lokal", "Lokal");
      if (successMessage) showToast(successMessage);
      return;
    }

    setSyncBadge("local", "Menyimpan...", "Simpan...");
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "saveAll", data: state }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json && json.ok === false)
        throw new Error(json.error || "Gagal menyimpan");
      setSyncBadge("online", "Terhubung Sheets", "Online");
      if (successMessage) showToast(successMessage);
    } catch (err) {
      console.error("Gagal menyimpan ke Sheets:", err);
      setSyncBadge("error", "Gagal Sinkron", "Gagal");
      showToast("Tersimpan lokal, tapi gagal sinkron ke Sheets.");
    }
  }

  function populateSelectOptions() {
    const varianSelect = $("txVarian");
    const kanalSelect = $("txKanal");
    const filterKanal = $("filterKanal");

    const prevVarian = varianSelect.value;
    const prevKanal = kanalSelect.value;
    const prevFilterKanal = filterKanal.value;

    const variants = getVariants();
    varianSelect.innerHTML = variants
      .map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`)
      .join("");
    if (variants.includes(prevVarian)) varianSelect.value = prevVarian;

    const channelOpts = CHANNELS.map(
      (c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`,
    ).join("");
    kanalSelect.innerHTML = channelOpts;
    if (CHANNELS.includes(prevKanal)) kanalSelect.value = prevKanal;

    filterKanal.innerHTML = `<option value="">Semua kanal</option>${channelOpts}`;
    if (CHANNELS.includes(prevFilterKanal)) filterKanal.value = prevFilterKanal;
  }

  function switchView(viewName) {
    if (!VIEW_META[viewName]) return;
    activeView = viewName;
    document.querySelectorAll(".view").forEach((el) => {
      el.classList.toggle("active", el.id === `view-${viewName}`);
    });
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    $("pageTitle").textContent = VIEW_META[viewName].title;
    $("pageSubtitle").textContent = VIEW_META[viewName].subtitle;
  }

  function syncSalePriceFromConfig() {
    const varian = $("txVarian").value;
    const kanal = $("txKanal").value;
    const price = Number(state.menuConfig.prices?.[varian]?.[kanal]) || 0;
    $("txHarga").value = price;
    updateSalePreview();
  }

  function toggleTxFields() {
    const isSale = $("txJenis").value === "Pemasukan";
    $("saleFields").classList.toggle("hidden", !isSale);
    $("expenseFields").classList.toggle("hidden", isSale);
    if (isSale) {
      updateSalePreview();
    }
  }

  function updateSalePreview() {
    const qty = Math.max(0, Number($("txQty").value) || 0);
    const harga = Math.max(0, Number($("txHarga").value) || 0);
    const kanal = $("txKanal").value;
    const commPct = Number(state.menuConfig.commissions?.[kanal]) || 0;
    const gross = qty * harga;
    const commRp = Math.round(gross * (commPct / 100));
    const net = gross - commRp;

    $("salePreview").innerHTML = `
      <div class="calc-strip-row">
        <span>Subtotal Kotor</span>
        <span class="num">${formatRp(gross)}</span>
      </div>
      <div class="calc-strip-row">
        <span>Potongan Komisi (${escapeHtml(kanal)} ${commPct}%)</span>
        <span class="num text-negative">-${formatRp(commRp)}</span>
      </div>
      <div class="calc-strip-row total">
        <span>Estimasi Diterima Bersih</span>
        <span class="num text-positive">${formatRp(net)}</span>
      </div>
    `;
  }

  function resetTxForm() {
    $("txEditId").value = "";
    $("txFormTitle").textContent = "Catat Transaksi";
    $("btnSubmitTx").textContent = "Simpan Transaksi";
    $("btnCancelEdit").classList.add("hidden");
    $("txJenis").value = "Pemasukan";
    $("txTanggal").value = activeDate;
    $("txQty").value = 1;
    $("txNominal").value = 0;
    $("txMetode").value = "Tunai";
    $("txCatatan").value = "";
    toggleTxFields();
    syncSalePriceFromConfig();
  }

  function startEditTx(id) {
    const tx = state.transactions.find((item) => item.id === id);
    if (!tx) return;

    $("txEditId").value = tx.id;
    $("txFormTitle").textContent = "Edit Transaksi";
    $("btnSubmitTx").textContent = "Simpan Perubahan";
    $("btnCancelEdit").classList.remove("hidden");

    $("txJenis").value = tx.jenis;
    $("txTanggal").value = tx.tanggal;
    $("txMetode").value = tx.metode || "Tunai";
    $("txCatatan").value = tx.catatan || "";
    toggleTxFields();

    if (tx.jenis === "Pemasukan") {
      $("txVarian").value = tx.varian || getVariants()[0];
      $("txKanal").value = tx.kanal || CHANNELS[0];
      $("txQty").value = Number(tx.qty) || 1;
      $("txHarga").value = Number(tx.hargaSatuan) || 0;
      updateSalePreview();
    } else {
      $("txKategori").value = tx.kategori || "Operasional";
      $("txNominal").value = Number(tx.nominal) || 0;
    }

    switchView("transactions");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderDashboard() {
    const dayTxs = getDateTransactions(activeDate);
    $("dashboardDateLabel").textContent = formatDateID(activeDate);

    let grossSales = 0;
    let totalCommission = 0;
    let netSales = 0;
    let totalExpense = 0;
    let totalQty = 0;
    let totalHpp = 0;

    const channelMap = {};
    CHANNELS.forEach((c) => {
      channelMap[c] = { qty: 0, gross: 0, comm: 0, net: 0 };
    });

    dayTxs.forEach((tx) => {
      const calc = getTxAmounts(tx);
      if (tx.jenis === "Pemasukan") {
        grossSales += calc.gross;
        totalCommission += calc.commRp;
        netSales += calc.net;
        const qty = Number(tx.qty) || 0;
        totalQty += qty;
        totalHpp += qty * (Number(state.menuConfig.hpp[tx.varian]) || 0);

        const ch =
          channelMap[tx.kanal] ||
          (channelMap[tx.kanal] = { qty: 0, gross: 0, comm: 0, net: 0 });
        ch.qty += qty;
        ch.gross += calc.gross;
        ch.comm += calc.commRp;
        ch.net += calc.net;
      } else {
        totalExpense += calc.gross;
      }
    });

    const netCashFlow = netSales - totalExpense;
    const productMargin = netSales - totalHpp;

    $("kpiGrid").innerHTML = `
      <div class="kpi-card">
        <span class="kpi-label">Omzet Kotor</span>
        <strong class="kpi-value">${formatRp(grossSales)}</strong>
        <span class="kpi-note">${totalQty} pcs terjual</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Potongan Komisi</span>
        <strong class="kpi-value text-negative">${formatRp(totalCommission)}</strong>
        <span class="kpi-note">Total potongan kanal</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Pemasukan Bersih</span>
        <strong class="kpi-value text-positive">${formatRp(netSales)}</strong>
        <span class="kpi-note">Setelah komisi kanal</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Pengeluaran</span>
        <strong class="kpi-value text-negative">${formatRp(totalExpense)}</strong>
        <span class="kpi-note">Belanja &amp; operasional</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Arus Kas Bersih</span>
        <strong class="kpi-value ${netCashFlow < 0 ? "text-negative" : "text-positive"}">${formatRp(netCashFlow)}</strong>
        <span class="kpi-note">Pemasukan bersih - pengeluaran</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Estimasi Margin Produk</span>
        <strong class="kpi-value ${productMargin < 0 ? "text-negative" : ""}">${formatRp(productMargin)}</strong>
        <span class="kpi-note">Pemasukan bersih - HPP (${formatRp(totalHpp)})</span>
      </div>
    `;

    $("channelSummaryBody").innerHTML = CHANNELS.map((kanal) => {
      const row = channelMap[kanal];
      return `
        <tr>
          <td><strong>${escapeHtml(kanal)}</strong></td>
          <td class="num">${row.qty}</td>
          <td class="num">${formatRp(row.gross)}</td>
          <td class="num text-negative">${formatRp(row.comm)}</td>
          <td class="num"><strong>${formatRp(row.net)}</strong></td>
        </tr>
      `;
    }).join("");

    const recent = [...dayTxs].reverse().slice(0, 6);
    if (!recent.length) {
      $("recentTxBody").innerHTML =
        `<tr><td colspan="3" class="empty-state">Belum ada transaksi pada tanggal ini.</td></tr>`;
    } else {
      $("recentTxBody").innerHTML = recent
        .map((tx) => {
          const calc = getTxAmounts(tx);
          const title =
            tx.jenis === "Pemasukan"
              ? `${tx.varian} (${tx.kanal})`
              : tx.kategori;
          const sub = tx.catatan || tx.metode || "-";
          const badgeCls = tx.jenis === "Pemasukan" ? "badge-in" : "badge-out";
          const valCls =
            tx.jenis === "Pemasukan" ? "text-positive" : "text-negative";
          const prefix = tx.jenis === "Pemasukan" ? "+" : "-";
          return `
          <tr>
            <td>
              <div class="detail-main">${escapeHtml(title)}</div>
              <div class="detail-sub">${escapeHtml(sub)}</div>
            </td>
            <td><span class="badge ${badgeCls}">${escapeHtml(tx.jenis)}</span></td>
            <td class="num ${valCls}"><strong>${prefix}${formatRp(calc.net)}</strong></td>
          </tr>
        `;
        })
        .join("");
    }
  }

  function getFilteredTransactions() {
    const fJenis = $("filterJenis").value;
    const fKanal = $("filterKanal").value;
    const fSearch = $("filterSearch").value.trim().toLowerCase();
    const showAllDates = $("filterAllDates").checked;

    return [...state.transactions]
      .filter((tx) => {
        if (!showAllDates && tx.tanggal !== activeDate) return false;
        if (fJenis && tx.jenis !== fJenis) return false;
        if (fKanal && tx.kanal !== fKanal) return false;
        if (fSearch) {
          const hay = [tx.varian, tx.kanal, tx.kategori, tx.metode, tx.catatan]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(fSearch)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (b.tanggal || "").localeCompare(a.tanggal || "") ||
          (b.createdAt || 0) - (a.createdAt || 0),
      );
  }

  function renderTransactionsTable() {
    const rows = getFilteredTransactions();
    const tbody = $("txTableBody");
    const empty = $("txEmptyState");

    if (!rows.length) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }

    empty.classList.add("hidden");
    tbody.innerHTML = rows
      .map((tx) => {
        const calc = getTxAmounts(tx);
        const isSale = tx.jenis === "Pemasukan";
        const mainText = isSale ? `${tx.varian} - ${tx.kanal}` : tx.kategori;
        const subText = tx.catatan
          ? tx.catatan
          : isSale
            ? `${formatRp(tx.hargaSatuan)} / pcs`
            : "-";
        const badgeCls = isSale ? "badge-in" : "badge-out";

        return `
        <tr>
          <td>${escapeHtml(formatDateID(tx.tanggal))}</td>
          <td><span class="badge ${badgeCls}">${escapeHtml(tx.jenis)}</span></td>
          <td>
            <div class="detail-main">${escapeHtml(mainText)}</div>
            <div class="detail-sub">${escapeHtml(subText)}</div>
          </td>
          <td>${escapeHtml(tx.metode || "-")}</td>
          <td class="num">${isSale ? escapeHtml(tx.qty) : "-"}</td>
          <td class="num">${formatRp(calc.gross)}</td>
          <td class="num"><strong>${formatRp(calc.net)}</strong></td>
          <td class="actions-col">
            <div class="icon-actions">
              <button type="button" class="btn-text" data-edit="${escapeHtml(tx.id)}">Edit</button>
              <button type="button" class="btn-text danger" data-delete="${escapeHtml(tx.id)}">Hapus</button>
            </div>
          </td>
        </tr>
      `;
      })
      .join("");
  }

  function getSoldQtyByVariant(dateStr) {
    const map = {};
    getDateTransactions(dateStr).forEach((tx) => {
      if (tx.jenis === "Pemasukan" && tx.varian) {
        map[tx.varian] = (map[tx.varian] || 0) + (Number(tx.qty) || 0);
      }
    });
    return map;
  }

  function renderClosingView() {
    $("stockDateLabel").textContent = formatDateID(activeDate);
    const stock = ensureDateStock(activeDate);
    const soldMap = getSoldQtyByVariant(activeDate);

    $("stockTableBody").innerHTML = getVariants()
      .map((v) => {
        const rec = stock[v] || { awal: 0, rusak: 0 };
        const sold = soldMap[v] || 0;
        const sisa = (Number(rec.awal) || 0) - sold - (Number(rec.rusak) || 0);
        return `
        <tr data-varian="${escapeHtml(v)}">
          <td><strong>${escapeHtml(v)}</strong></td>
          <td class="num">
            <input type="number" class="table-input stock-awal" min="0" step="1" value="${Number(rec.awal) || 0}" aria-label="Stok awal ${escapeHtml(v)}">
          </td>
          <td class="num stock-sold" data-sold="${sold}">${sold}</td>
          <td class="num">
            <input type="number" class="table-input stock-rusak" min="0" step="1" value="${Number(rec.rusak) || 0}" aria-label="Rusak ${escapeHtml(v)}">
          </td>
          <td class="num"><strong class="stock-sisa ${sisa < 0 ? "text-negative" : ""}">${sisa}</strong></td>
        </tr>
      `;
      })
      .join("");

    const drawer = ensureDateDrawer(activeDate);
    $("drawerOpening").value = Number(drawer.opening) || 0;
    $("drawerClosing").value = Number(drawer.closing) || 0;

    const badge = $("drawerSavedBadge");
    if (drawer.saved) {
      badge.className = "badge badge-in";
      badge.textContent = "Sudah disimpan";
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "Belum disimpan";
    }

    recalcCashDrawerUI();
  }

  function recalcCashDrawerUI() {
    const dayTxs = getDateTransactions(activeDate);
    let cashIn = 0;
    let cashOut = 0;

    dayTxs.forEach((tx) => {
      if (tx.metode !== "Tunai") return;
      const calc = getTxAmounts(tx);
      if (tx.jenis === "Pemasukan") {
        cashIn += calc.net;
      } else {
        cashOut += calc.gross;
      }
    });

    const opening = Number($("drawerOpening").value) || 0;
    const closing = Number($("drawerClosing").value) || 0;
    const expected = opening + cashIn - cashOut;
    const diff = closing - expected;

    $("drawerCashIn").textContent = formatRp(cashIn);
    $("drawerCashOut").textContent = formatRp(cashOut);
    $("drawerExpected").textContent = formatRp(expected);

    const diffBox = $("drawerDiffBox");
    const diffValue = $("drawerDiffValue");

    if (diff === 0) {
      diffBox.className = "diff-box diff-even";
      diffValue.textContent = "Rp0 (Pas)";
    } else if (diff > 0) {
      diffBox.className = "diff-box diff-over";
      diffValue.textContent = `+${formatRp(diff)} (Lebih)`;
    } else {
      diffBox.className = "diff-box diff-short";
      diffValue.textContent = `${formatRp(diff)} (Kurang)`;
    }
  }

  function renderSettingsView() {
    $("priceMatrixHead").innerHTML = `
      <th>Varian</th>
      ${CHANNELS.map((c) => `<th class="num">${escapeHtml(c)}</th>`).join("")}
      <th class="num">HPP</th>
      <th class="num">Margin Gerobak</th>
    `;

    $("priceMatrixBody").innerHTML = getVariants()
      .map((v) => {
        const prices = state.menuConfig.prices[v] || {};
        const hpp = Number(state.menuConfig.hpp[v]) || 0;
        const margin = (Number(prices.Gerobak) || 0) - hpp;
        return `
        <tr data-varian="${escapeHtml(v)}">
          <td><strong>${escapeHtml(v)}</strong></td>
          ${CHANNELS.map(
            (c) => `
            <td class="num">
              <input type="number" class="table-input cfg-price" data-kanal="${escapeHtml(c)}" min="0" step="100" value="${Number(prices[c]) || 0}" aria-label="Harga ${escapeHtml(v)} ${escapeHtml(c)}">
            </td>
          `,
          ).join("")}
          <td class="num">
            <input type="number" class="table-input cfg-hpp" min="0" step="100" value="${hpp}" aria-label="HPP ${escapeHtml(v)}">
          </td>
          <td class="num"><strong class="cfg-margin ${margin < 0 ? "text-negative" : "text-positive"}">${formatRp(margin)}</strong></td>
        </tr>
      `;
      })
      .join("");

    $("commissionsGrid").innerHTML = CHANNELS.map(
      (c) => `
      <div class="field">
        <label for="comm-${escapeHtml(c)}">${escapeHtml(c)} (%)</label>
        <input type="number" id="comm-${escapeHtml(c)}" class="cfg-comm" data-kanal="${escapeHtml(c)}" min="0" max="100" step="0.5" value="${Number(state.menuConfig.commissions[c]) || 0}">
      </div>
    `,
    ).join("");
  }

  function renderAll() {
    populateSelectOptions();
    $("globalDate").value = activeDate;
    if (!$("txEditId").value) {
      $("txTanggal").value = activeDate;
    }
    toggleTxFields();
    renderDashboard();
    renderTransactionsTable();
    renderClosingView();
    renderSettingsView();
  }

  function exportCsv() {
    const rows = getFilteredTransactions();
    if (!rows.length) {
      showToast("Tidak ada data untuk diekspor.");
      return;
    }

    const header = [
      "Tanggal",
      "Jenis",
      "Varian",
      "Kanal",
      "Metode",
      "Kategori",
      "Qty",
      "Harga Satuan",
      "Nominal",
      "Catatan",
    ];
    const escapeCsv = (val) => {
      const s = String(val ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [
      header.join(","),
      ...rows.map((tx) =>
        [
          tx.tanggal,
          tx.jenis,
          tx.varian || "",
          tx.kanal || "",
          tx.metode || "",
          tx.kategori || "",
          tx.qty || 0,
          tx.hargaSatuan || 0,
          tx.nominal || 0,
          tx.catatan || "",
        ]
          .map(escapeCsv)
          .join(","),
      ),
    ];

    const blob = new Blob([lines.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pembukuan-ytta-${activeDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function bindEvents() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    document.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.jump));
    });

    $("btnSync").addEventListener("click", () => loadState());

    $("globalDate").addEventListener("change", (e) => {
      if (!e.target.value) return;
      activeDate = e.target.value;
      if (!$("txEditId").value) {
        $("txTanggal").value = activeDate;
      }
      renderDashboard();
      renderTransactionsTable();
      renderClosingView();
    });

    $("txJenis").addEventListener("change", toggleTxFields);
    $("txVarian").addEventListener("change", syncSalePriceFromConfig);
    $("txKanal").addEventListener("change", syncSalePriceFromConfig);
    $("txQty").addEventListener("input", updateSalePreview);
    $("txHarga").addEventListener("input", updateSalePreview);
    $("btnCancelEdit").addEventListener("click", resetTxForm);

    $("txForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const editId = $("txEditId").value;
      const jenis = $("txJenis").value;
      const tanggal = $("txTanggal").value || activeDate;
      const metode = $("txMetode").value;
      const catatan = $("txCatatan").value.trim();

      let entry;
      if (jenis === "Pemasukan") {
        const varian = $("txVarian").value;
        const kanal = $("txKanal").value;
        const qty = Math.max(1, Math.round(Number($("txQty").value) || 0));
        const hargaSatuan = Math.max(
          0,
          Math.round(Number($("txHarga").value) || 0),
        );
        const nominal = qty * hargaSatuan;
        const komisiPct = Number(state.menuConfig.commissions?.[kanal]) || 0;
        const komisiRp = Math.round(nominal * (komisiPct / 100));

        entry = {
          id:
            editId ||
            `TX-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: editId
            ? state.transactions.find((t) => t.id === editId)?.createdAt ||
              Date.now()
            : Date.now(),
          tanggal,
          jenis,
          varian,
          kanal,
          metode,
          kategori: "Penjualan",
          qty,
          hargaSatuan,
          nominal,
          komisiPct,
          komisiRp,
          catatan,
        };
      } else {
        const kategori = $("txKategori").value;
        const nominal = Math.max(
          0,
          Math.round(Number($("txNominal").value) || 0),
        );
        if (nominal <= 0) {
          showToast("Nominal pengeluaran harus lebih dari 0.");
          return;
        }
        entry = {
          id:
            editId ||
            `TX-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: editId
            ? state.transactions.find((t) => t.id === editId)?.createdAt ||
              Date.now()
            : Date.now(),
          tanggal,
          jenis,
          varian: "",
          kanal: "",
          metode,
          kategori,
          qty: 0,
          hargaSatuan: 0,
          nominal,
          komisiPct: 0,
          komisiRp: 0,
          catatan,
        };
      }

      if (editId) {
        const idx = state.transactions.findIndex((item) => item.id === editId);
        if (idx >= 0) state.transactions[idx] = entry;
      } else {
        state.transactions.push(entry);
      }

      activeDate = tanggal;
      $("globalDate").value = activeDate;
      resetTxForm();
      renderDashboard();
      renderTransactionsTable();
      renderClosingView();
      await persistState(
        editId ? "Transaksi diperbarui." : "Transaksi tersimpan.",
      );
    });

    $("txTableBody").addEventListener("click", async (e) => {
      const editBtn = e.target.closest("[data-edit]");
      if (editBtn) {
        startEditTx(editBtn.dataset.edit);
        return;
      }

      const delBtn = e.target.closest("[data-delete]");
      if (delBtn) {
        if (!window.confirm("Hapus transaksi ini?")) return;
        const id = delBtn.dataset.delete;
        state.transactions = state.transactions.filter(
          (item) => item.id !== id,
        );
        if ($("txEditId").value === id) resetTxForm();
        renderDashboard();
        renderTransactionsTable();
        renderClosingView();
        await persistState("Transaksi dihapus.");
      }
    });

    ["filterJenis", "filterKanal", "filterAllDates"].forEach((id) => {
      $(id).addEventListener("change", renderTransactionsTable);
    });
    $("filterSearch").addEventListener("input", renderTransactionsTable);
    $("btnExportCsv").addEventListener("click", exportCsv);

    $("stockTableBody").addEventListener("input", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const awal = Number(tr.querySelector(".stock-awal").value) || 0;
      const sold = Number(tr.querySelector(".stock-sold").dataset.sold) || 0;
      const rusak = Number(tr.querySelector(".stock-rusak").value) || 0;
      const sisa = awal - sold - rusak;
      const sisaEl = tr.querySelector(".stock-sisa");
      sisaEl.textContent = sisa;
      sisaEl.classList.toggle("text-negative", sisa < 0);
    });

    $("btnSaveStock").addEventListener("click", async () => {
      const record = ensureDateStock(activeDate);
      document.querySelectorAll("#stockTableBody tr").forEach((tr) => {
        const v = tr.dataset.varian;
        record[v] = {
          awal: Math.max(
            0,
            Math.round(Number(tr.querySelector(".stock-awal").value) || 0),
          ),
          rusak: Math.max(
            0,
            Math.round(Number(tr.querySelector(".stock-rusak").value) || 0),
          ),
        };
      });
      await persistState("Stok harian disimpan.");
    });

    $("drawerOpening").addEventListener("input", recalcCashDrawerUI);
    $("drawerClosing").addEventListener("input", recalcCashDrawerUI);

    $("btnSaveDrawer").addEventListener("click", async () => {
      state.cashDrawers[activeDate] = {
        opening: Math.max(0, Math.round(Number($("drawerOpening").value) || 0)),
        closing: Math.max(0, Math.round(Number($("drawerClosing").value) || 0)),
        saved: true,
      };
      renderClosingView();
      await persistState("Tutup buku kas tunai disimpan.");
    });

    $("priceMatrixBody").addEventListener("input", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const gerobakInput = tr.querySelector('.cfg-price[data-kanal="Gerobak"]');
      const hppInput = tr.querySelector(".cfg-hpp");
      const margin =
        (Number(gerobakInput.value) || 0) - (Number(hppInput.value) || 0);
      const marginEl = tr.querySelector(".cfg-margin");
      marginEl.textContent = formatRp(margin);
      marginEl.className = `cfg-margin ${margin < 0 ? "text-negative" : "text-positive"}`;
    });

    $("btnSaveSettings").addEventListener("click", async () => {
      document.querySelectorAll("#priceMatrixBody tr").forEach((tr) => {
        const v = tr.dataset.varian;
        state.menuConfig.prices[v] = state.menuConfig.prices[v] || {};
        tr.querySelectorAll(".cfg-price").forEach((inp) => {
          state.menuConfig.prices[v][inp.dataset.kanal] = Math.max(
            0,
            Math.round(Number(inp.value) || 0),
          );
        });
        state.menuConfig.hpp[v] = Math.max(
          0,
          Math.round(Number(tr.querySelector(".cfg-hpp").value) || 0),
        );
      });

      document.querySelectorAll(".cfg-comm").forEach((inp) => {
        const pct = Math.min(100, Math.max(0, Number(inp.value) || 0));
        state.menuConfig.commissions[inp.dataset.kanal] = pct;
      });

      syncSalePriceFromConfig();
      renderDashboard();
      await persistState("Pengaturan menu dan komisi disimpan.");
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    loadState().then(() => {
      resetTxForm();
    });
  });
})();
