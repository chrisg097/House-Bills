// ============================================================================
// CONFIGURATION — PASTE YOUR SUPABASE CREDENTIALS HERE
// ============================================================================
const SUPABASE_URL = 'https://mgflypgvzpranslgihdj.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_IboVqgtnyQmLwbWgcFkUrw_JWycaEzO';
const CURRENCY = '£';

// ============================================================================
// APP STATE
// ============================================================================
let db = null;
let users = [];
let balances = [];
let expenses = [];
let settlements = [];
let activeUserId = localStorage.getItem('active_user_id') || null;
let currentPeriod = 'week';
let splitMode = 'equal';
let pendingReceiptBlob = null;
let pendingReceiptPreviewUrl = null;
let activeScanToken = 0;
let activeLightboxUrl = null;
let editingExpenseId = null;
let existingReceiptPath = null;
let removeExistingReceipt = false;
let filterCategory = 'all';
let filterPayer = 'all';
let filterSearch = '';

// ============================================================================
// INITIALIZATION & AUTH FLOW
// ============================================================================
function createClientWithPin(pin) {
  return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      headers: { 'x-household-pin': pin || '' }
    }
  });
}

async function init() {
  bindEvents();
  const savedPin = localStorage.getItem('household_pin');
  if (savedPin) {
    const valid = await verifyAndConnect(savedPin);
    if (valid) return;
  }
  showAuthScreen();
}

async function verifyAndConnect(pin) {
  const tempClient = createClientWithPin(pin);
  const { data, error } = await tempClient.rpc('check_pin', { input_pin: pin });

  if (error) {
    console.error('RPC check_pin error:', error);
    return { ok: false, reason: `Connection/API error: ${error.message}` };
  }

  if (data !== true) {
    localStorage.removeItem('household_pin');
    return { ok: false, reason: 'Invalid PIN. Please try again.' };
  }

  localStorage.setItem('household_pin', pin);
  db = tempClient;

  const { data: userRows, error: userErr } = await db
    .from('users')
    .select('*')
    .order('created_at', { ascending: true });

  if (userErr) {
    console.error('Users fetch error:', userErr);
    return { ok: false, reason: `Database error: ${userErr.message}` };
  }

  if (!userRows || userRows.length === 0) {
    return { ok: false, reason: 'No users found in public.users table.' };
  }

  users = userRows;

  if (activeUserId && users.some((u) => u.id === activeUserId)) {
    await enterDashboard();
  } else {
    showUserPicker();
  }
  return { ok: true };
}

function showAuthScreen() {
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('pin-form').classList.remove('hidden');
  document.getElementById('user-picker').classList.add('hidden');
  document.getElementById('auth-subtitle').textContent = 'Enter your shared household PIN';
}

function showUserPicker() {
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('pin-form').classList.add('hidden');
  document.getElementById('user-picker').classList.remove('hidden');
  document.getElementById('auth-subtitle').textContent = 'Who are you?';

  const list = document.getElementById('user-picker-list');
  list.innerHTML = users
    .map(
      (u) => `
      <button
        type="button"
        data-select-user="${u.id}"
        class="w-full flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 hover:border-slate-900 hover:bg-slate-50 transition text-left"
      >
        <span class="w-9 h-9 rounded-full flex items-center justify-center text-white font-bold text-sm" style="background:${u.avatar_color}">
          ${escapeHtml(u.name.charAt(0).toUpperCase())}
        </span>
        <span class="font-semibold text-slate-900">${escapeHtml(u.name)}</span>
      </button>
    `
    )
    .join('');
}

async function enterDashboard() {
  const activeUser = users.find((u) => u.id === activeUserId) || users[0];
  activeUserId = activeUser.id;
  localStorage.setItem('active_user_id', activeUserId);

  document.getElementById('active-user-name').textContent = activeUser.name;
  document.getElementById('active-user-dot').style.background = activeUser.avatar_color;

  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');

  const payerFilter = document.getElementById('filter-payer');
  payerFilter.innerHTML =
    `<option value="all">All Payers</option>` +
    users.map((u) => `<option value="${u.id}">${escapeHtml(u.name)}</option>`).join('');

  await refreshAllData();
}

// ============================================================================
// DATA FETCHING & RENDERING
// ============================================================================
async function refreshAllData() {
  const [balRes, expRes, setRes] = await Promise.all([
    db.from('user_balances').select('*'),
    db
      .from('expenses')
      .select('*, expense_splits(user_id, owed_amount, percentage)')
      .order('expense_date', { ascending: false })
      .order('created_at', { ascending: false }),
    db
      .from('settlements')
      .select('*')
      .order('settled_date', { ascending: false })
      .order('created_at', { ascending: false })
  ]);

  if (!balRes.error) balances = balRes.data || [];
  if (!expRes.error) expenses = expRes.data || [];
  if (!setRes.error) settlements = setRes.data || [];

  renderBalances();
  renderConciliation();
  renderFeedAndSummary();
}

function renderBalances() {
  const grid = document.getElementById('balances-grid');
  // Preserve user creation order
  const ordered = users.map(
    (u) => balances.find((b) => b.user_id === u.id) || { ...u, user_id: u.id, net_balance: 0, total_paid: 0 }
  );

  grid.innerHTML = ordered
    .map((b) => {
      const net = Number(b.net_balance || 0);
      const isPos = net > 0.005;
      const isNeg = net < -0.005;
      const colorClass = isPos
        ? 'text-emerald-600'
        : isNeg
        ? 'text-rose-600'
        : 'text-slate-600';
      const statusText = isPos ? 'is owed' : isNeg ? 'owes' : 'settled';
      const prefix = isPos ? '+' : isNeg ? '-' : '';

      return `
        <div class="bg-white rounded-2xl border border-slate-200 p-3 shadow-2xs">
          <div class="flex items-center gap-1.5 mb-1.5">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${b.avatar_color}"></span>
            <span class="text-xs font-semibold text-slate-800 truncate">${escapeHtml(b.name)}</span>
          </div>
          <div class="text-base font-bold ${colorClass}">
            ${prefix}${CURRENCY}${Math.abs(net).toFixed(2)}
          </div>
          <div class="text-[11px] text-slate-400 mt-0.5">${statusText}</div>
        </div>
      `;
    })
    .join('');
}

// Minimum-transfer debt simplification for 3 users (produces 0, 1, or 2 transfers)
function calculateMinTransfers(balanceRows) {
  const debtors = [];
  const creditors = [];

  balanceRows.forEach((b) => {
    const net = Math.round(Number(b.net_balance || 0) * 100);
    if (net < 0) debtors.push({ id: b.user_id, name: b.name, amount: -net });
    if (net > 0) creditors.push({ id: b.user_id, name: b.name, amount: net });
  });

  debtors.sort((a, b) => b.amount - a.amount);
  creditors.sort((a, b) => b.amount - a.amount);

  const transfers = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const payCents = Math.min(debtors[i].amount, creditors[j].amount);
    if (payCents > 0) {
      transfers.push({
        from_id: debtors[i].id,
        from_name: debtors[i].name,
        to_id: creditors[j].id,
        to_name: creditors[j].name,
        amount: (payCents / 100).toFixed(2)
      });
    }
    debtors[i].amount -= payCents;
    creditors[j].amount -= payCents;
    if (debtors[i].amount === 0) i++;
    if (creditors[j].amount === 0) j++;
  }

  return transfers;
}

function renderConciliation() {
  const container = document.getElementById('conciliation-list');
  const transfers = calculateMinTransfers(balances);

  if (transfers.length === 0) {
    container.innerHTML = `
      <div class="text-sm text-emerald-700 bg-emerald-50 rounded-xl px-3.5 py-2.5 font-medium">
        Everyone is settled up to ${CURRENCY}0.00.
      </div>
    `;
    return;
  }

  container.innerHTML = transfers
    .map(
      (t) => `
      <div class="flex items-center justify-between gap-2 bg-slate-50 rounded-xl px-3 py-2.5 border border-slate-200/80">
        <div class="text-xs sm:text-sm text-slate-800">
          <span class="font-semibold">${escapeHtml(t.from_name)}</span>
          <span class="text-slate-400 mx-1">→</span>
          <span class="font-semibold">${escapeHtml(t.to_name)}</span>
          <span class="ml-1.5 font-bold text-slate-900">${CURRENCY}${t.amount}</span>
        </div>
        <button
          type="button"
          data-settle-from="${t.from_id}"
          data-settle-to="${t.to_id}"
          data-settle-amount="${t.amount}"
          data-settle-label="${escapeHtml(t.from_name)} to ${escapeHtml(t.to_name)}"
          class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shrink-0 transition"
        >
          Settle
        </button>
      </div>
    `
    )
    .join('');
}

function getDateRangeForPeriod(period) {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  if (period === 'all') return { start: '1970-01-01', end: '2999-12-31', label: 'All-time' };

  if (period === 'week') {
    const day = now.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    const monday = new Date(now);
    monday.setDate(now.getDate() + diffToMon);
    return { start: monday.toISOString().slice(0, 10), end: '2999-12-31', label: 'This week' };
  }

  if (period === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: first.toISOString().slice(0, 10), end: '2999-12-31', label: 'This month' };
  }

  if (period === 'last_month') {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const last = new Date(now.getFullYear(), now.getMonth(), 0);
    return {
      start: first.toISOString().slice(0, 10),
      end: last.toISOString().slice(0, 10),
      label: 'Last month'
    };
  }

  return { start: '1970-01-01', end: todayStr, label: '' };
}

function renderFeedAndSummary() {
  const range = getDateRangeForPeriod(currentPeriod);
  const periodExpenses = expenses.filter(
    (e) => e.expense_date >= range.start && e.expense_date <= range.end
  );
  const periodSettlements = settlements.filter(
    (s) => s.settled_date >= range.start && s.settled_date <= range.end
  );

  // Header total (always reflects full period spend)
  const periodSum = periodExpenses.reduce((acc, e) => acc + Number(e.total_amount), 0);
  document.getElementById('period-total-label').textContent =
    `${range.label} spend: ${CURRENCY}${periodSum.toFixed(2)}`;

  // Category summary cards (clickable to toggle category filter)
  const cats = [
    { key: 'groceries', label: 'Groceries' },
    { key: 'utilities', label: 'Utilities' },
    { key: 'household', label: 'Household' },
    { key: 'other', label: 'Other' }
  ];
  document.getElementById('category-summary').innerHTML = cats
    .map((c) => {
      const sum = periodExpenses
        .filter((e) => e.category === c.key)
        .reduce((acc, e) => acc + Number(e.total_amount), 0);
      const isSelected = filterCategory === c.key;
      return `
        <button
          type="button"
          data-quick-category="${c.key}"
          class="rounded-xl border py-2 px-1 text-center transition ${
            isSelected
              ? 'bg-slate-900 border-slate-900 text-white'
              : 'bg-white border-slate-200/80 text-slate-800 hover:border-slate-300'
          }"
        >
          <div class="text-[10px] uppercase font-medium ${isSelected ? 'text-slate-300' : 'text-slate-400'}">${c.label}</div>
          <div class="text-xs font-bold mt-0.5">${CURRENCY}${sum.toFixed(2)}</div>
        </button>
      `;
    })
    .join('');

  const userMap = Object.fromEntries(users.map((u) => [u.id, u]));
  const query = filterSearch.trim().toLowerCase();
  const hasActiveFilters = filterCategory !== 'all' || filterPayer !== 'all' || query !== '';

  document.getElementById('clear-filters-btn').classList.toggle('hidden', !hasActiveFilters);

  // Apply category, payer, and text filters to expenses
  const filteredExpenses = periodExpenses.filter((e) => {
    if (filterCategory !== 'all' && e.category !== filterCategory) return false;
    if (filterPayer !== 'all' && e.paid_by !== filterPayer) return false;
    if (query) {
      const payerName = (userMap[e.paid_by]?.name || '').toLowerCase();
      const haystack = `${e.title} ${e.notes || ''} ${e.category} ${payerName}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  // Apply payer/search filters to settlements (hide settlements when filtering by expense category)
  const filteredSettlements = periodSettlements.filter((s) => {
    if (filterCategory !== 'all') return false;
    if (filterPayer !== 'all' && s.from_user !== filterPayer && s.to_user !== filterPayer) return false;
    if (query) {
      const fromName = (userMap[s.from_user]?.name || '').toLowerCase();
      const toName = (userMap[s.to_user]?.name || '').toLowerCase();
      const haystack = `settlement ${fromName} ${toName} ${s.notes || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const combined = [
    ...filteredExpenses.map((e) => ({ type: 'expense', date: e.expense_date, created: e.created_at, data: e })),
    ...filteredSettlements.map((s) => ({ type: 'settlement', date: s.settled_date, created: s.created_at, data: s }))
  ].sort((a, b) => (b.date !== a.date ? b.date.localeCompare(a.date) : b.created.localeCompare(a.created)));

  const filteredSum = filteredExpenses.reduce((acc, e) => acc + Number(e.total_amount), 0);
  document.getElementById('activity-count').textContent = hasActiveFilters
    ? `${combined.length} matching · ${CURRENCY}${filteredSum.toFixed(2)}`
    : `${combined.length} items`;

  const feed = document.getElementById('activity-feed');

  if (combined.length === 0) {
    feed.innerHTML = `
      <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-400">
        ${hasActiveFilters ? 'No matching expenses found for these filters.' : 'No expenses or settlements in this period.'}
      </div>
    `;
    return;
  }

  feed.innerHTML = combined
    .map((item) => {
      if (item.type === 'settlement') {
        const s = item.data;
        const fromName = userMap[s.from_user]?.name || 'User';
        const toName = userMap[s.to_user]?.name || 'User';
        return `
          <div class="bg-emerald-50/70 rounded-2xl border border-emerald-200 px-4 py-3 flex items-center justify-between">
            <div>
              <div class="text-xs font-semibold text-emerald-800">
                Settlement: ${escapeHtml(fromName)} paid ${escapeHtml(toName)}
              </div>
              <div class="text-[11px] text-emerald-600 mt-0.5">${s.settled_date}</div>
            </div>
            <div class="flex items-center gap-3">
              <span class="font-bold text-sm text-emerald-800">${CURRENCY}${Number(s.amount).toFixed(2)}</span>
              <button
                type="button"
                data-delete-settlement="${s.id}"
                class="text-xs text-emerald-600 hover:text-rose-600"
                title="Delete settlement"
              >✕</button>
            </div>
          </div>
        `;
      }

      const e = item.data;
      const payer = userMap[e.paid_by]?.name || 'User';
      const splitSummary = (e.expense_splits || [])
        .filter((sp) => Number(sp.owed_amount) > 0)
        .map((sp) => `${escapeHtml(userMap[sp.user_id]?.name || '?')}: ${CURRENCY}${Number(sp.owed_amount).toFixed(2)}`)
        .join(' · ');

      return `
        <div class="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-semibold text-sm text-slate-900">${escapeHtml(e.title)}</span>
                <span class="text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">
                  ${escapeHtml(e.category)}
                </span>
              </div>
              <div class="text-xs text-slate-500 mt-1">
                Paid by <span class="font-medium text-slate-700">${escapeHtml(payer)}</span> · ${e.expense_date}
              </div>
              ${e.notes ? `<div class="text-[11px] text-slate-400 mt-1 truncate">${escapeHtml(e.notes)}</div>` : ''}
            </div>
            <div class="text-right shrink-0 flex flex-col items-end">
              <div class="font-bold text-sm text-slate-900">${CURRENCY}${Number(e.total_amount).toFixed(2)}</div>
              <div class="flex items-center gap-2.5 mt-1">
                ${
                  e.receipt_path
                    ? `<button
                        type="button"
                        data-view-receipt="${escapeHtml(e.receipt_path)}"
                        data-receipt-title="${escapeHtml(e.title)}"
                        class="text-[11px] font-medium text-blue-600 hover:text-blue-800"
                      >Receipt</button>`
                    : ''
                }
                <button
                  type="button"
                  data-edit-expense="${e.id}"
                  class="text-[11px] font-medium text-slate-600 hover:text-slate-900"
                >Edit</button>
                <button
                  type="button"
                  data-delete-expense="${e.id}"
                  data-delete-receipt="${escapeHtml(e.receipt_path || '')}"
                  class="text-[11px] text-slate-400 hover:text-rose-600"
                >Delete</button>
              </div>
            </div>
          </div>
          <div class="mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span>${splitSummary}</span>
            <span class="uppercase text-[10px] text-slate-400">${e.split_mode}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// FLEXIBLE SPLIT CALCULATOR & EXPENSE MODAL
// ============================================================================
function openExpenseModal() {
  editingExpenseId = null;
  existingReceiptPath = null;
  removeExistingReceipt = false;

  const modal = document.getElementById('expense-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');

  document.getElementById('expense-modal-title').textContent = 'New Shared Expense';
  document.getElementById('save-expense-btn').textContent = 'Save Expense';
  document.getElementById('expense-form').reset();
  resetReceiptState();
  document.getElementById('exp-date').value = new Date().toISOString().slice(0, 10);

  const paidBySelect = document.getElementById('exp-paid-by');
  paidBySelect.innerHTML = users
    .map(
      (u) => `<option value="${u.id}" ${u.id === activeUserId ? 'selected' : ''}>${escapeHtml(u.name)}</option>`
    )
    .join('');

  setSplitMode('equal');
}

function openEditExpenseModal(expenseId) {
  const exp = expenses.find((item) => item.id === expenseId);
  if (!exp) return;

  editingExpenseId = exp.id;
  existingReceiptPath = exp.receipt_path || null;
  removeExistingReceipt = false;

  const modal = document.getElementById('expense-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');

  document.getElementById('expense-modal-title').textContent = 'Edit Expense';
  document.getElementById('save-expense-btn').textContent = 'Update Expense';
  document.getElementById('expense-form').reset();
  resetReceiptState();

  document.getElementById('exp-title').value = exp.title;
  document.getElementById('exp-amount').value = Number(exp.total_amount).toFixed(2);
  document.getElementById('exp-category').value = exp.category;
  document.getElementById('exp-date').value = exp.expense_date;
  document.getElementById('exp-notes').value = exp.notes || '';

  const paidBySelect = document.getElementById('exp-paid-by');
  paidBySelect.innerHTML = users
    .map(
      (u) => `<option value="${u.id}" ${u.id === exp.paid_by ? 'selected' : ''}>${escapeHtml(u.name)}</option>`
    )
    .join('');

  setSplitMode(exp.split_mode, exp.expense_splits || []);
}

function closeExpenseModal() {
  editingExpenseId = null;
  existingReceiptPath = null;
  removeExistingReceipt = false;
  resetReceiptState();

  const modal = document.getElementById('expense-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function resetReceiptState() {
  activeScanToken++;
  pendingReceiptBlob = null;
  if (pendingReceiptPreviewUrl) {
    URL.revokeObjectURL(pendingReceiptPreviewUrl);
    pendingReceiptPreviewUrl = null;
  }

  const slot = document.getElementById('receipt-upload-slot');
  if (!slot) return;

  const hasSavedReceipt = Boolean(existingReceiptPath && !removeExistingReceipt);

  slot.innerHTML = `
    <div class="bg-slate-50 rounded-2xl border border-dashed border-slate-300 p-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-medium text-slate-600">
          ${hasSavedReceipt ? 'Replace Receipt Photo' : 'Receipt Photo (optional)'}
        </span>
        <div class="flex items-center gap-2">
          <label class="cursor-pointer px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition">
            Camera
            <input id="receipt-camera-input" type="file" accept="image/*" capture="environment" class="hidden" />
          </label>
          <label class="cursor-pointer px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-100 transition">
            Upload
            <input id="receipt-file-input" type="file" accept="image/*" class="hidden" />
          </label>
        </div>
      </div>

      ${
        hasSavedReceipt
          ? `<div id="existing-receipt-bar" class="mt-3 pt-3 border-t border-slate-200 flex items-center justify-between text-xs">
              <span class="text-slate-700 font-medium">Current receipt attached</span>
              <div class="flex items-center gap-3">
                <button type="button" id="view-existing-receipt-btn" class="text-blue-600 hover:text-blue-800 font-semibold">View</button>
                <button type="button" id="remove-existing-receipt-btn" class="text-rose-600 hover:text-rose-700 font-medium">Remove</button>
              </div>
            </div>`
          : ''
      }

      <div id="receipt-attached-box" class="hidden mt-3 pt-3 border-t border-slate-200 flex items-center gap-3">
        <img id="receipt-thumb" alt="Receipt thumbnail" class="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0" />
        <div class="flex-1 min-w-0">
          <div id="ocr-status-text" class="text-xs font-semibold text-slate-800 truncate">Compressing image...</div>
          <div id="ocr-sub-text" class="text-[11px] text-slate-500 mt-0.5">Scanning for total and date</div>
        </div>
        <button
          type="button"
          id="remove-receipt-btn"
          class="text-xs text-rose-600 hover:text-rose-700 font-medium px-2 py-1"
        >
          Remove
        </button>
      </div>
    </div>
  `;

  document.getElementById('receipt-camera-input').addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleReceiptSelected(e.target.files[0]);
  });
  document.getElementById('receipt-file-input').addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleReceiptSelected(e.target.files[0]);
  });
  document.getElementById('remove-receipt-btn').addEventListener('click', resetReceiptState);

  if (hasSavedReceipt) {
    document.getElementById('view-existing-receipt-btn').addEventListener('click', () => {
      openReceiptLightbox(existingReceiptPath, document.getElementById('exp-title').value || 'Receipt');
    });
    document.getElementById('remove-existing-receipt-btn').addEventListener('click', () => {
      removeExistingReceipt = true;
      resetReceiptState();
    });
  }
}

// Scales image to max 1400px longest side and compresses to JPEG (~150-250 KB)
async function compressImageToCanvas(file, maxDimension = 1400, quality = 0.78) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;

  if (width > maxDimension || height > maxDimension) {
    if (width >= height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  return { canvas, blob };
}

async function handleReceiptSelected(file) {
  const scanToken = ++activeScanToken;
  const attachedBox = document.getElementById('receipt-attached-box');
  const thumbImg = document.getElementById('receipt-thumb');
  const statusText = document.getElementById('ocr-status-text');
  const subText = document.getElementById('ocr-sub-text');

  attachedBox.classList.remove('hidden');
  statusText.textContent = 'Compressing receipt...';
  subText.textContent = 'Preparing upload & OCR';

  try {
    const { canvas, blob } = await compressImageToCanvas(file);
    if (scanToken !== activeScanToken) return;

    pendingReceiptBlob = blob;
    if (pendingReceiptPreviewUrl) URL.revokeObjectURL(pendingReceiptPreviewUrl);
    pendingReceiptPreviewUrl = URL.createObjectURL(blob);
    thumbImg.src = pendingReceiptPreviewUrl;

    const kb = Math.round(blob.size / 1024);
    statusText.textContent = `Ready (${kb} KB) · Scanning text...`;

    if (!window.Tesseract) {
      statusText.textContent = `Receipt attached (${kb} KB)`;
      subText.textContent = 'OCR library unavailable offline';
      return;
    }

    const result = await window.Tesseract.recognize(canvas, 'eng', {
      logger: (m) => {
        if (scanToken === activeScanToken && m.status === 'recognizing text') {
          const pct = Math.round((m.progress || 0) * 100);
          statusText.textContent = `Scanning receipt... ${pct}%`;
        }
      }
    });

    if (scanToken !== activeScanToken) return;

    const parsed = parseReceiptText(result.data.text || '');
    applyOcrToForm(parsed);

    const summaryParts = [];
    if (parsed.total) summaryParts.push(`Total: ${CURRENCY}${parsed.total}`);
    if (parsed.date) summaryParts.push(`Date: ${parsed.date}`);

    statusText.textContent =
      summaryParts.length > 0
        ? `Auto-filled (${summaryParts.join(' · ')})`
        : `Receipt attached (${kb} KB)`;
    subText.textContent =
      summaryParts.length > 0
        ? 'Verify fields below before saving'
        : 'Could not auto-detect total — enter manually';
  } catch (err) {
    console.error('Receipt processing error:', err);
    if (scanToken === activeScanToken) {
      statusText.textContent = 'Could not process image';
      subText.textContent = 'Try another photo or enter details manually';
    }
  }
}

function parseReceiptText(rawText) {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Extract Total Amount (prioritize lines near bottom with total keywords)
  let detectedTotal = null;
  const totalKeywordRegex = /\b(grand\s*total|total\s*due|amount\s*due|to\s*pay|balance\s*due|total|card|visa|mastercard|contactless)\b/i;
  const excludeKeywordRegex = /\b(subtotal|sub-total|vat|tax|change|cashback|points|clubcard|nectar)\b/i;
  const moneyRegex = /(?:£|\$|€)?\s*(\d{1,4}[.,]\d{2})\b/g;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (totalKeywordRegex.test(line) && !excludeKeywordRegex.test(line)) {
      const matches = [...line.matchAll(moneyRegex)];
      if (matches.length > 0) {
        const val = parseFloat(matches[matches.length - 1][1].replace(',', '.'));
        if (val > 0 && val < 10000) {
          detectedTotal = val.toFixed(2);
          break;
        }
      }
    }
  }

  // Fallback: largest plausible decimal amount on receipt
  if (!detectedTotal) {
    let maxVal = 0;
    for (const line of lines) {
      if (excludeKeywordRegex.test(line)) continue;
      for (const m of line.matchAll(moneyRegex)) {
        const val = parseFloat(m[1].replace(',', '.'));
        if (val > maxVal && val < 5000) maxVal = val;
      }
    }
    if (maxVal > 0) detectedTotal = maxVal.toFixed(2);
  }

  // 2. Extract Date (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YY, or DD Mon YYYY)
  let detectedDate = null;
  const isoMatch = rawText.match(/\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  const ukMatch = rawText.match(/\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](20\d{2}|\d{2})\b/);
  const textMonthMatch = rawText.match(
    /\b(0?[1-9]|[12]\d|3[01])\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(20\d{2}|\d{2})\b/i
  );

  if (isoMatch) {
    detectedDate = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  } else if (ukMatch) {
    const year = ukMatch[3].length === 2 ? `20${ukMatch[3]}` : ukMatch[3];
    detectedDate = `${year}-${ukMatch[2].padStart(2, '0')}-${ukMatch[1].padStart(2, '0')}`;
  } else if (textMonthMatch) {
    const months = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
    };
    const mon = months[textMonthMatch[2].slice(0, 3).toLowerCase()];
    const year = textMonthMatch[3].length === 2 ? `20${textMonthMatch[3]}` : textMonthMatch[3];
    detectedDate = `${year}-${mon}-${textMonthMatch[1].padStart(2, '0')}`;
  }

  // 3. Extract Merchant Name from top lines if clean
  let detectedMerchant = null;
  for (const line of lines.slice(0, 4)) {
    const cleaned = line.replace(/[^a-zA-Z0-9 &'()-]/g, '').trim();
    if (cleaned.length >= 3 && cleaned.length <= 28 && /[a-zA-Z]{3,}/.test(cleaned)) {
      detectedMerchant = cleaned
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase());
      break;
    }
  }

  return { total: detectedTotal, date: detectedDate, merchant: detectedMerchant };
}

function applyOcrToForm({ total, date, merchant }) {
  const amountInput = document.getElementById('exp-amount');
  const dateInput = document.getElementById('exp-date');
  const titleInput = document.getElementById('exp-title');

  if (total && !amountInput.value) {
    amountInput.value = total;
    recalculateSplits();
  }
  if (date && !editingExpenseId) {
    dateInput.value = date;
  }
  if (merchant && !titleInput.value.trim()) {
    titleInput.value = merchant;
  }
}

function setSplitMode(mode, prefillSplits = null) {
  splitMode = mode;
  document.querySelectorAll('.split-mode-btn').forEach((btn) => {
    const active = btn.dataset.splitMode === mode;
    btn.className = active
      ? 'split-mode-btn px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-2xs'
      : 'split-mode-btn px-2.5 py-1 rounded-md text-slate-600';
  });

  const rowsContainer = document.getElementById('split-rows');
  const defaultPct = (100 / users.length).toFixed(2);
  const splitMap = prefillSplits
    ? Object.fromEntries(prefillSplits.map((s) => [s.user_id, s]))
    : null;
  const totalForPct = Number(document.getElementById('exp-amount').value || 0);

  rowsContainer.innerHTML = users
    .map((u, idx) => {
      const existing = splitMap ? splitMap[u.id] : null;

      if (mode === 'equal') {
        const isChecked = splitMap ? Number(existing?.owed_amount || 0) > 0 : true;
        return `
          <label class="flex items-center justify-between bg-white px-3 py-2 rounded-xl border border-slate-200 cursor-pointer">
            <div class="flex items-center gap-2.5">
              <input type="checkbox" class="split-equal-cb rounded text-slate-900" data-user-id="${u.id}" ${isChecked ? 'checked' : ''} />
              <span class="text-sm font-medium text-slate-800">${escapeHtml(u.name)}</span>
            </div>
            <span class="split-preview-amt text-xs font-semibold text-slate-600" data-preview-user="${u.id}">${CURRENCY}0.00</span>
          </label>
        `;
      }

      if (mode === 'percentage') {
        let initPct;
        if (existing) {
          initPct =
            existing.percentage !== null && existing.percentage !== undefined
              ? Number(existing.percentage).toFixed(2)
              : totalForPct > 0
              ? ((Number(existing.owed_amount) / totalForPct) * 100).toFixed(2)
              : '0.00';
        } else {
          initPct =
            idx === users.length - 1
              ? (100 - Number(defaultPct) * (users.length - 1)).toFixed(2)
              : defaultPct;
        }

        return `
          <div class="flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200">
            <span class="text-sm font-medium text-slate-800">${escapeHtml(u.name)}</span>
            <div class="flex items-center gap-2">
              <span class="split-preview-amt text-xs text-slate-400" data-preview-user="${u.id}">${CURRENCY}0.00</span>
              <div class="relative w-24">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value="${initPct}"
                  data-split-pct="${u.id}"
                  class="w-full pr-6 pl-2 py-1 text-right text-sm rounded-lg border border-slate-300"
                />
                <span class="absolute right-2 top-1.5 text-xs text-slate-400">%</span>
              </div>
            </div>
          </div>
        `;
      }

      // exact mode
      const initExact = existing ? Number(existing.owed_amount).toFixed(2) : '';
      return `
        <div class="flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200">
          <span class="text-sm font-medium text-slate-800">${escapeHtml(u.name)}</span>
          <div class="relative w-28">
            <span class="absolute left-2.5 top-1.5 text-xs text-slate-400">${CURRENCY}</span>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value="${initExact}"
              data-split-exact="${u.id}"
              class="w-full pl-6 pr-2 py-1 text-right text-sm rounded-lg border border-slate-300"
            />
          </div>
        </div>
      `;
    })
    .join('');

  recalculateSplits();
}

function recalculateSplits() {
  const total = Math.max(0, Number(document.getElementById('exp-amount').value || 0));
  const totalCents = Math.round(total * 100);
  const statusEl = document.getElementById('split-status');
  const saveBtn = document.getElementById('save-expense-btn');

  if (splitMode === 'equal') {
    const checkedIds = Array.from(document.querySelectorAll('.split-equal-cb:checked')).map(
      (cb) => cb.dataset.userId
    );
    const results = {};
    users.forEach((u) => (results[u.id] = 0));

    if (checkedIds.length > 0 && totalCents > 0) {
      const baseCents = Math.floor(totalCents / checkedIds.length);
      let remainder = totalCents - baseCents * checkedIds.length;
      checkedIds.forEach((id) => {
        const extra = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        results[id] = (baseCents + extra) / 100;
      });
    }

    users.forEach((u) => {
      const el = document.querySelector(`[data-preview-user="${u.id}"]`);
      if (el) el.textContent = `${CURRENCY}${results[u.id].toFixed(2)}`;
    });

    const valid = checkedIds.length > 0 && totalCents > 0;
    statusEl.innerHTML = valid
      ? `<span class="text-emerald-600">Split across ${checkedIds.length} ${checkedIds.length === 1 ? 'person' : 'people'}</span>`
      : `<span class="text-rose-600">Select at least 1 person and enter an amount</span>`;
    saveBtn.disabled = !valid;
    return { valid, splits: users.map((u) => ({ user_id: u.id, owed_amount: results[u.id], percentage: null })) };
  }

  if (splitMode === 'percentage') {
    const inputs = Array.from(document.querySelectorAll('[data-split-pct]'));
    const rawPcts = inputs.map((inp) => ({
      user_id: inp.dataset.splitPct,
      pct: Number(inp.value || 0)
    }));
    const pctSum = rawPcts.reduce((acc, r) => acc + r.pct, 0);
    const validPct = Math.abs(pctSum - 100) < 0.01;

    // Convert percentages to exact cents summing to totalCents
    let allocatedCents = 0;
    const activeRows = rawPcts.filter((r) => r.pct > 0);
    const splits = rawPcts.map((r) => {
      if (r.pct <= 0 || totalCents === 0) return { user_id: r.user_id, owed_amount: 0, percentage: r.pct };
      const isLastActive = activeRows[activeRows.length - 1].user_id === r.user_id;
      const cents = isLastActive
        ? Math.max(0, totalCents - allocatedCents)
        : Math.round((totalCents * r.pct) / 100);
      allocatedCents += cents;
      return { user_id: r.user_id, owed_amount: cents / 100, percentage: r.pct };
    });

    splits.forEach((s) => {
      const el = document.querySelector(`[data-preview-user="${s.user_id}"]`);
      if (el) el.textContent = `${CURRENCY}${s.owed_amount.toFixed(2)}`;
    });

    const valid = validPct && totalCents > 0;
    statusEl.innerHTML = validPct
      ? `<span class="text-emerald-600">Total: 100%</span>`
      : `<span class="text-rose-600">Total: ${pctSum.toFixed(2)}% (must equal 100%)</span>`;
    saveBtn.disabled = !valid;
    return { valid, splits };
  }

  // Exact mode
  const inputs = Array.from(document.querySelectorAll('[data-split-exact]'));
  const splits = inputs.map((inp) => ({
    user_id: inp.dataset.splitExact,
    owed_amount: Math.round(Number(inp.value || 0) * 100) / 100,
    percentage: null
  }));
  const assignedCents = splits.reduce((acc, s) => acc + Math.round(s.owed_amount * 100), 0);
  const diffCents = totalCents - assignedCents;
  const valid = totalCents > 0 && diffCents === 0;

  statusEl.innerHTML = valid
    ? `<span class="text-emerald-600">Assigned: ${CURRENCY}${(assignedCents / 100).toFixed(2)} ✓</span>`
    : `<span class="text-rose-600">Remaining to assign: ${CURRENCY}${(diffCents / 100).toFixed(2)}</span>`;
  saveBtn.disabled = !valid;
  return { valid, splits };
}

async function handleSaveExpense(e) {
  e.preventDefault();
  const calc = recalculateSplits();
  if (!calc.valid) return;

  const isEditing = Boolean(editingExpenseId);
  const saveBtn = document.getElementById('save-expense-btn');
  saveBtn.disabled = true;
  saveBtn.textContent = pendingReceiptBlob ? 'Uploading receipt...' : 'Saving...';

  let finalReceiptPath = removeExistingReceipt ? null : existingReceiptPath;
  let oldReceiptToDelete = removeExistingReceipt && existingReceiptPath ? existingReceiptPath : null;

  if (pendingReceiptBlob) {
    const folder = new Date().toISOString().slice(0, 7);
    const filePath = `${folder}/${crypto.randomUUID()}.jpg`;

    const { error: uploadErr } = await db.storage
      .from('receipts')
      .upload(filePath, pendingReceiptBlob, {
        contentType: 'image/jpeg',
        upsert: false
      });

    if (uploadErr) {
      alert('Receipt upload failed: ' + uploadErr.message);
      saveBtn.disabled = false;
      saveBtn.textContent = isEditing ? 'Update Expense' : 'Save Expense';
      return;
    }

    if (existingReceiptPath) oldReceiptToDelete = existingReceiptPath;
    finalReceiptPath = filePath;
  }

  saveBtn.textContent = isEditing ? 'Updating expense...' : 'Saving expense...';

  const payload = {
    title: document.getElementById('exp-title').value.trim(),
    total_amount: Number(document.getElementById('exp-amount').value),
    category: document.getElementById('exp-category').value,
    paid_by: document.getElementById('exp-paid-by').value,
    expense_date: document.getElementById('exp-date').value,
    split_mode: splitMode,
    receipt_path: finalReceiptPath,
    notes: document.getElementById('exp-notes').value.trim() || null
  };

  let targetExpenseId = editingExpenseId;

  if (isEditing) {
    const { error: updErr } = await db
      .from('expenses')
      .update(payload)
      .eq('id', editingExpenseId);

    if (updErr) {
      alert('Failed to update expense: ' + updErr.message);
      saveBtn.disabled = false;
      saveBtn.textContent = 'Update Expense';
      return;
    }

    // Replace split rows cleanly
    await db.from('expense_splits').delete().eq('expense_id', editingExpenseId);
  } else {
    const { data: insertedExp, error: expErr } = await db
      .from('expenses')
      .insert(payload)
      .select('id')
      .single();

    if (expErr || !insertedExp) {
      alert('Failed to save expense: ' + (expErr?.message || 'Unknown error'));
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Expense';
      return;
    }
    targetExpenseId = insertedExp.id;
  }

  const splitRows = calc.splits.map((s) => ({
    expense_id: targetExpenseId,
    user_id: s.user_id,
    owed_amount: s.owed_amount,
    percentage: s.percentage
  }));

  const { error: splitErr } = await db.from('expense_splits').insert(splitRows);
  if (splitErr) {
    alert('Expense saved, but splits failed: ' + splitErr.message);
  }

  if (oldReceiptToDelete) {
    await db.storage.from('receipts').remove([oldReceiptToDelete]);
  }

  saveBtn.textContent = 'Save Expense';
  closeExpenseModal();
  await refreshAllData();
}

// ============================================================================
// EVENT LISTENERS
// ============================================================================
function bindEvents() {
  // PIN submit
document.getElementById('pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = document.getElementById('pin-input').value.trim();
    const errEl = document.getElementById('pin-error');
    const btn = document.getElementById('pin-submit-btn');

    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Checking...';

    const res = await verifyAndConnect(pin);
    btn.disabled = false;
    btn.textContent = 'Unlock Household';

    if (!res.ok) {
      errEl.textContent = res.reason;
      errEl.classList.remove('hidden');
    }
  });

  // Select user card
  document.getElementById('user-picker-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-select-user]');
    if (!btn) return;
    activeUserId = btn.dataset.selectUser;
    enterDashboard();
  });

  // Switch user / lock buttons
  document.getElementById('switch-user-btn').addEventListener('click', showUserPicker);
  document.getElementById('reset-pin-btn').addEventListener('click', () => {
    localStorage.removeItem('household_pin');
    localStorage.removeItem('active_user_id');
    showAuthScreen();
  });
  document.getElementById('lock-app-btn').addEventListener('click', () => {
    localStorage.removeItem('household_pin');
    showAuthScreen();
  });

  // Period filter tabs
  document.querySelectorAll('.period-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      currentPeriod = tab.dataset.period;
      document.querySelectorAll('.period-tab').forEach((t) => {
        const active = t === tab;
        t.className = active
          ? 'period-tab px-3 py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs'
          : 'period-tab px-3 py-1.5 rounded-lg text-slate-600';
      });
      renderFeedAndSummary();
    });
  });

  // Conciliation settle button
  document.getElementById('conciliation-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-settle-from]');
    if (!btn) return;
    const label = btn.dataset.settleLabel;
    const amount = btn.dataset.settleAmount;
    if (!confirm(`Record settlement of ${CURRENCY}${amount} (${label})?`)) return;

    btn.disabled = true;
    const { error } = await db.from('settlements').insert({
      from_user: btn.dataset.settleFrom,
      to_user: btn.dataset.settleTo,
      amount: Number(amount),
      settled_date: new Date().toISOString().slice(0, 10)
    });

    if (error) alert('Could not record settlement: ' + error.message);
    await refreshAllData();
  });

  // View / Edit / Delete expense or settlement
  document.getElementById('activity-feed').addEventListener('click', async (e) => {
    const viewBtn = e.target.closest('[data-view-receipt]');
    if (viewBtn) {
      openReceiptLightbox(viewBtn.dataset.viewReceipt, viewBtn.dataset.receiptTitle);
      return;
    }

    const editBtn = e.target.closest('[data-edit-expense]');
    if (editBtn) {
      openEditExpenseModal(editBtn.dataset.editExpense);
      return;
    }

    const expBtn = e.target.closest('[data-delete-expense]');
    if (expBtn) {
      if (!confirm('Delete this expense?')) return;
      const receiptPath = expBtn.dataset.deleteReceipt;
      await db.from('expenses').delete().eq('id', expBtn.dataset.deleteExpense);
      if (receiptPath) {
        await db.storage.from('receipts').remove([receiptPath]);
      }
      await refreshAllData();
      return;
    }

    const setBtn = e.target.closest('[data-delete-settlement]');
    if (setBtn) {
      if (!confirm('Delete this settlement record?')) return;
      await db.from('settlements').delete().eq('id', setBtn.dataset.deleteSettlement);
      await refreshAllData();
    }
  });

  // Activity feed filters
  document.getElementById('filter-search').addEventListener('input', (e) => {
    filterSearch = e.target.value;
    renderFeedAndSummary();
  });

  document.getElementById('filter-category').addEventListener('change', (e) => {
    filterCategory = e.target.value;
    renderFeedAndSummary();
  });

  document.getElementById('filter-payer').addEventListener('change', (e) => {
    filterPayer = e.target.value;
    renderFeedAndSummary();
  });

  document.getElementById('category-summary').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-category]');
    if (!btn) return;
    const cat = btn.dataset.quickCategory;
    filterCategory = filterCategory === cat ? 'all' : cat;
    document.getElementById('filter-category').value = filterCategory;
    renderFeedAndSummary();
  });

  document.getElementById('clear-filters-btn').addEventListener('click', () => {
    filterCategory = 'all';
    filterPayer = 'all';
    filterSearch = '';
    document.getElementById('filter-category').value = 'all';
    document.getElementById('filter-payer').value = 'all';
    document.getElementById('filter-search').value = '';
    renderFeedAndSummary();
  });

  document.getElementById('close-receipt-modal-btn').addEventListener('click', closeReceiptLightbox);

  // Modal open/close & split recalculation
  document.getElementById('open-expense-modal-btn').addEventListener('click', openExpenseModal);
  document.getElementById('close-expense-modal-btn').addEventListener('click', closeExpenseModal);
  document.getElementById('expense-form').addEventListener('submit', handleSaveExpense);

  document.querySelectorAll('.split-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => setSplitMode(btn.dataset.splitMode));
  });

  document.getElementById('exp-amount').addEventListener('input', recalculateSplits);
  document.getElementById('split-rows').addEventListener('input', recalculateSplits);
  document.getElementById('split-rows').addEventListener('change', recalculateSplits);
}

async function openReceiptLightbox(receiptPath, title) {
  const modal = document.getElementById('receipt-modal');
  const imgEl = document.getElementById('receipt-preview-img');
  const loadingEl = document.getElementById('receipt-loading-text');
  const dlLink = document.getElementById('receipt-download-link');

  document.getElementById('receipt-modal-title').textContent = title || 'Receipt';
  imgEl.classList.add('hidden');
  loadingEl.classList.remove('hidden');
  loadingEl.textContent = 'Loading receipt...';
  modal.classList.remove('hidden');
  modal.classList.add('flex');

  // Uses authenticated Supabase client so x-household-pin header satisfies bucket RLS
  const { data, error } = await db.storage.from('receipts').download(receiptPath);
  if (error || !data) {
    loadingEl.textContent = 'Could not load receipt: ' + (error?.message || 'Not found');
    return;
  }

  if (activeLightboxUrl) URL.revokeObjectURL(activeLightboxUrl);
  activeLightboxUrl = URL.createObjectURL(data);
  imgEl.src = activeLightboxUrl;
  dlLink.href = activeLightboxUrl;
  dlLink.download = `${(title || 'receipt').replace(/[^a-z0-9_-]/gi, '_')}.jpg`;

  loadingEl.classList.add('hidden');
  imgEl.classList.remove('hidden');
}

function closeReceiptLightbox() {
  const modal = document.getElementById('receipt-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  if (activeLightboxUrl) {
    URL.revokeObjectURL(activeLightboxUrl);
    activeLightboxUrl = null;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();