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

  if (error || data !== true) {
    localStorage.removeItem('household_pin');
    return false;
  }

  localStorage.setItem('household_pin', pin);
  db = tempClient;

  const { data: userRows, error: userErr } = await db
    .from('users')
    .select('*')
    .order('created_at', { ascending: true });

  if (userErr || !userRows || userRows.length === 0) return false;
  users = userRows;

  if (activeUserId && users.some((u) => u.id === activeUserId)) {
    await enterDashboard();
  } else {
    showUserPicker();
  }
  return true;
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
  const filteredExpenses = expenses.filter(
    (e) => e.expense_date >= range.start && e.expense_date <= range.end
  );
  const filteredSettlements = settlements.filter(
    (s) => s.settled_date >= range.start && s.settled_date <= range.end
  );

  // Header total
  const periodSum = filteredExpenses.reduce((acc, e) => acc + Number(e.total_amount), 0);
  document.getElementById('period-total-label').textContent =
    `${range.label} spend: ${CURRENCY}${periodSum.toFixed(2)}`;

  // Category summary
  const cats = [
    { key: 'groceries', label: 'Groceries' },
    { key: 'utilities', label: 'Utilities' },
    { key: 'household', label: 'Household' },
    { key: 'other', label: 'Other' }
  ];
  document.getElementById('category-summary').innerHTML = cats
    .map((c) => {
      const sum = filteredExpenses
        .filter((e) => e.category === c.key)
        .reduce((acc, e) => acc + Number(e.total_amount), 0);
      return `
        <div class="bg-white rounded-xl border border-slate-200/80 py-2 px-1">
          <div class="text-[10px] text-slate-400 uppercase font-medium">${c.label}</div>
          <div class="text-xs font-bold text-slate-800 mt-0.5">${CURRENCY}${sum.toFixed(2)}</div>
        </div>
      `;
    })
    .join('');

  // Merge expenses and settlements chronologically
  const combined = [
    ...filteredExpenses.map((e) => ({ type: 'expense', date: e.expense_date, created: e.created_at, data: e })),
    ...filteredSettlements.map((s) => ({ type: 'settlement', date: s.settled_date, created: s.created_at, data: s }))
  ].sort((a, b) => (b.date !== a.date ? b.date.localeCompare(a.date) : b.created.localeCompare(a.created)));

  document.getElementById('activity-count').textContent = `${combined.length} items`;
  const feed = document.getElementById('activity-feed');

  if (combined.length === 0) {
    feed.innerHTML = `
      <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-400">
        No expenses or settlements in this period.
      </div>
    `;
    return;
  }

  const userMap = Object.fromEntries(users.map((u) => [u.id, u]));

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
            <div>
              <div class="flex items-center gap-2">
                <span class="font-semibold text-sm text-slate-900">${escapeHtml(e.title)}</span>
                <span class="text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">
                  ${escapeHtml(e.category)}
                </span>
              </div>
              <div class="text-xs text-slate-500 mt-1">
                Paid by <span class="font-medium text-slate-700">${escapeHtml(payer)}</span> · ${e.expense_date}
              </div>
            </div>
            <div class="text-right shrink-0">
              <div class="font-bold text-sm text-slate-900">${CURRENCY}${Number(e.total_amount).toFixed(2)}</div>
              <button
                type="button"
                data-delete-expense="${e.id}"
                class="text-[11px] text-slate-400 hover:text-rose-600 mt-1"
              >Delete</button>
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
  const modal = document.getElementById('expense-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');

  document.getElementById('expense-form').reset();
  document.getElementById('exp-date').value = new Date().toISOString().slice(0, 10);

  const paidBySelect = document.getElementById('exp-paid-by');
  paidBySelect.innerHTML = users
    .map(
      (u) => `<option value="${u.id}" ${u.id === activeUserId ? 'selected' : ''}>${escapeHtml(u.name)}</option>`
    )
    .join('');

  setSplitMode('equal');
}

function closeExpenseModal() {
  const modal = document.getElementById('expense-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function setSplitMode(mode) {
  splitMode = mode;
  document.querySelectorAll('.split-mode-btn').forEach((btn) => {
    const active = btn.dataset.splitMode === mode;
    btn.className = active
      ? 'split-mode-btn px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-2xs'
      : 'split-mode-btn px-2.5 py-1 rounded-md text-slate-600';
  });

  const rowsContainer = document.getElementById('split-rows');
  const defaultPct = (100 / users.length).toFixed(2);

  rowsContainer.innerHTML = users
    .map((u, idx) => {
      if (mode === 'equal') {
        return `
          <label class="flex items-center justify-between bg-white px-3 py-2 rounded-xl border border-slate-200 cursor-pointer">
            <div class="flex items-center gap-2.5">
              <input type="checkbox" class="split-equal-cb rounded text-slate-900" data-user-id="${u.id}" checked />
              <span class="text-sm font-medium text-slate-800">${escapeHtml(u.name)}</span>
            </div>
            <span class="split-preview-amt text-xs font-semibold text-slate-600" data-preview-user="${u.id}">${CURRENCY}0.00</span>
          </label>
        `;
      }

      if (mode === 'percentage') {
        // Make sure initial default sums cleanly to 100.00
        const initPct = idx === users.length - 1
          ? (100 - Number(defaultPct) * (users.length - 1)).toFixed(2)
          : defaultPct;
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

  const saveBtn = document.getElementById('save-expense-btn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const payload = {
    title: document.getElementById('exp-title').value.trim(),
    total_amount: Number(document.getElementById('exp-amount').value),
    category: document.getElementById('exp-category').value,
    paid_by: document.getElementById('exp-paid-by').value,
    expense_date: document.getElementById('exp-date').value,
    split_mode: splitMode,
    notes: document.getElementById('exp-notes').value.trim() || null
  };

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

  const splitRows = calc.splits.map((s) => ({
    expense_id: insertedExp.id,
    user_id: s.user_id,
    owed_amount: s.owed_amount,
    percentage: s.percentage
  }));

  const { error: splitErr } = await db.from('expense_splits').insert(splitRows);
  if (splitErr) {
    alert('Expense created, but splits failed: ' + splitErr.message);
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

    const ok = await verifyAndConnect(pin);
    btn.disabled = false;
    btn.textContent = 'Unlock Household';

    if (!ok) errEl.classList.remove('hidden');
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

  // Delete expense or settlement
  document.getElementById('activity-feed').addEventListener('click', async (e) => {
    const expBtn = e.target.closest('[data-delete-expense]');
    if (expBtn) {
      if (!confirm('Delete this expense?')) return;
      await db.from('expenses').delete().eq('id', expBtn.dataset.deleteExpense);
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

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();