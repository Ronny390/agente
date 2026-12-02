/**
 * Motor determinista de finanzas personales bimoneda ($ USD y Bs VES).
 * Regla central: toda matemática, conversión y validación de saldo ocurre aquí,
 * nunca dentro de un modelo de IA.
 */

const CATEGORIES = [
  'Casa',
  'Moto / Gasolina',
  'Comida',
  'Otros / Antojos',
  'Personal / Salidas',
  'Cuotas Cashea',
  'Capital Cachapa',
  'Préstamos dados',
  'Salud / Imprevistos',
  'Suscripciones / Cloud'
];

const DEFAULT_PAY_SCHEDULE = [
  { id: 'tramo_15_17', label: '15 al 17 de cada mes', expectedUsd: 150, houseContributionUsd: 50 },
  { id: 'tramo_21_24', label: '21 al 24 de cada mes', expectedUsd: 250, houseContributionUsd: 100 },
  { id: 'tramo_30_05', label: '30 al 05 de cada mes', expectedUsd: 300, houseContributionUsd: 75 }
];

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function formatMoneyVE(value) {
  const num = round2(value);
  const fixed = num.toFixed(2);
  const sign = fixed.startsWith('-') ? '-' : '';
  const unsigned = sign ? fixed.slice(1) : fixed;
  const [intPart, decPart] = unsigned.split('.');
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${withDots},${decPart}`;
}

function createId(prefix) {
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${Date.now()}_${rand}`;
}

function todayISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10); // Hora Venezuela (UTC-4)
}

function addDaysISO(dateStr, days) {
  const base = dateStr || todayISO();
  const parts = base.split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return dt.toISOString().slice(0, 10);
}

function parseMoney(value) {
  if (typeof value === 'number') return value;
  const raw = String(value == null ? '' : value).trim().replace(/\s+/g, '');
  if (!raw) return NaN;

  let normalized = raw;
  const hasDot = raw.includes('.');
  const hasComma = raw.includes(',');

  if (hasDot && hasComma) {
    if (raw.lastIndexOf(',') > raw.lastIndexOf('.')) {
      normalized = raw.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = raw.replace(/,/g, '');
    }
  } else if (hasComma) {
    const commaCount = (raw.match(/,/g) || []).length;
    normalized = commaCount > 1 ? raw.replace(/,/g, '') : raw.replace(',', '.');
  } else if (hasDot) {
    if (/^-?\d{1,3}(\.\d{3})+$/.test(raw)) {
      normalized = raw.replace(/\./g, '');
    }
  }

  return Number(normalized);
}

function assertPositiveAmount(amount, fieldName = 'monto') {
  const num = parseMoney(amount);
  if (!Number.isFinite(num) || num <= 0) {
    const err = new Error(`El ${fieldName} debe ser un número mayor a 0.`);
    err.code = 'INVALID_AMOUNT';
    throw err;
  }
  return round2(num);
}

function assertValidRate(bcvRate) {
  const rate = parseMoney(bcvRate);
  if (!Number.isFinite(rate) || rate <= 0) {
    const err = new Error('La tasa BCV debe ser mayor a 0 antes de operar entre $ y Bs.');
    err.code = 'INVALID_BCV_RATE';
    throw err;
  }
  return round2(rate);
}

function createDefaultLedger(options = {}) {
  const initialBcvRate = options.bcvRate ? assertValidRate(options.bcvRate) : 0;
  return {
    version: 1,
    bcvRate: initialBcvRate,
    bcvUpdatedAt: initialBcvRate > 0 ? new Date().toISOString() : null,
    bcvSource: initialBcvRate > 0 ? (options.bcvSource || 'manual') : null,
    accounts: [
      { id: 'efectivo_usd', name: 'Efectivo $', currency: 'USD', balance: 0 },
      { id: 'bdv_bs', name: 'Banco de Venezuela', currency: 'Bs', balance: 0 },
      { id: 'banesco_bs', name: 'Banesco', currency: 'Bs', balance: 0 },
      { id: 'mercantil_bs', name: 'Mercantil', currency: 'Bs', balance: 0 },
      { id: 'binance_usd', name: 'Binance (USDT / $)', currency: 'USD', balance: 0 }
    ],
    paySchedule: cloneState(DEFAULT_PAY_SCHEDULE),
    houseReservedUsd: 0,
    chpa: {
      stockUnits: 0,
      capitalInvestedPendingUsd: 0,
      totalInvestedUsd: 0,
      totalRecoveredUsd: 0,
      netProfitUsd: 0
    },
    casheaDebts: [],
    plannedExpenses: [],
    fixedExpenses: [],
    loans: [],
    goals: [],
    transactions: []
  };
}

/**
 * Garantiza que ledgers antiguos (ej. ya guardados en Firestore) incorporen Binance y fixedExpenses sin perder datos.
 */
function normalizeLedger(state) {
  if (!state || typeof state !== 'object') return createDefaultLedger();
  const next = cloneState(state);
  if (!Array.isArray(next.accounts)) next.accounts = [];
  if (!next.accounts.some(a => a.id === 'binance_usd')) {
    next.accounts.push({ id: 'binance_usd', name: 'Binance (USDT / $)', currency: 'USD', balance: 0 });
  }
  if (!Array.isArray(next.fixedExpenses)) next.fixedExpenses = [];
  if (!Array.isArray(next.casheaDebts)) next.casheaDebts = [];
  if (!Array.isArray(next.plannedExpenses)) next.plannedExpenses = [];
  if (!Array.isArray(next.loans)) next.loans = [];
  if (!Array.isArray(next.goals)) next.goals = [];
  if (!Array.isArray(next.transactions)) next.transactions = [];
  return next;
}

function findAccount(state, accountId) {
  const account = (state.accounts || []).find(a => a.id === accountId);
  if (!account && accountId === 'binance_usd' && Array.isArray(state.accounts)) {
    const binanceAcc = { id: 'binance_usd', name: 'Binance (USDT / $)', currency: 'USD', balance: 0 };
    state.accounts.push(binanceAcc);
    return binanceAcc;
  }
  if (!account) {
    const err = new Error(`La cuenta "${accountId}" no existe.`);
    err.code = 'ACCOUNT_NOT_FOUND';
    throw err;
  }
  return account;
}

/**
 * Convierte un monto expresado en inputCurrency ('USD' o 'Bs')
 * a la moneda nativa de la cuenta, manteniendo trazabilidad en ambas monedas.
 */
function resolveCurrencyConversion({ amount, inputCurrency, accountCurrency, bcvRate }) {
  const cleanAmount = assertPositiveAmount(amount);
  const src = inputCurrency === 'Bs' ? 'Bs' : 'USD';
  const dst = accountCurrency === 'Bs' ? 'Bs' : 'USD';

  if (src === dst) {
    if (src === 'USD') {
      const rate = Number(bcvRate) > 0 ? round2(bcvRate) : 0;
      return {
        amountAccount: cleanAmount,
        amountUsd: cleanAmount,
        amountBs: rate > 0 ? round2(cleanAmount * rate) : 0,
        bcvRateUsed: rate
      };
    }
    // Ambas son Bs
    const rate = assertValidRate(bcvRate);
    return {
      amountAccount: cleanAmount,
      amountUsd: round2(cleanAmount / rate),
      amountBs: cleanAmount,
      bcvRateUsed: rate
    };
  }

  const rate = assertValidRate(bcvRate);
  if (src === 'USD' && dst === 'Bs') {
    const convertedBs = round2(cleanAmount * rate);
    return {
      amountAccount: convertedBs,
      amountUsd: cleanAmount,
      amountBs: convertedBs,
      bcvRateUsed: rate
    };
  }

  // src === 'Bs' && dst === 'USD'
  const convertedUsd = round2(cleanAmount / rate);
  return {
    amountAccount: convertedUsd,
    amountUsd: convertedUsd,
    amountBs: cleanAmount,
    bcvRateUsed: rate
  };
}

function debitAccount(account, amountInAccountCurrency) {
  const debit = assertPositiveAmount(amountInAccountCurrency);
  if (round2(account.balance) < debit) {
    const err = new Error(
      `Saldo insuficiente en ${account.name}: tienes ${round2(account.balance)} ${account.currency} y necesitas ${debit} ${account.currency}.`
    );
    err.code = 'INSUFFICIENT_FUNDS';
    throw err;
  }
  account.balance = round2(account.balance - debit);
}

function creditAccount(account, amountInAccountCurrency) {
  const credit = assertPositiveAmount(amountInAccountCurrency);
  account.balance = round2(account.balance + credit);
}

function setBcvRate(state, newRate, source = 'manual') {
  const next = cloneState(state);
  next.bcvRate = assertValidRate(newRate);
  next.bcvUpdatedAt = new Date().toISOString();
  next.bcvSource = source;
  return next;
}

/**
 * Establece o ajusta el saldo inicial de una cuenta (ej. al arrancar la app).
 */
function setAccountInitialBalance(state, { accountId, balance, date }) {
  const num = parseMoney(balance);
  if (!Number.isFinite(num) || num < 0) {
    const err = new Error('El saldo inicial debe ser mayor o igual a 0.');
    err.code = 'INVALID_AMOUNT';
    throw err;
  }
  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const prev = round2(account.balance);
  account.balance = round2(num);

  next.transactions.unshift({
    id: createId('tx'),
    type: 'balance_adjustment',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    amountAccount: round2(num - prev),
    amountUsd: account.currency === 'USD'
      ? round2(num - prev)
      : (next.bcvRate > 0 ? round2((num - prev) / next.bcvRate) : 0),
    amountBs: account.currency === 'Bs' ? round2(num - prev) : 0,
    bcvRateUsed: next.bcvRate || 0,
    category: 'Ajuste Inicial',
    description: `Saldo establecido en ${account.name}: ${round2(num)} ${account.currency}`,
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Concilia una cuenta contra el saldo real del banco/efectivo.
 * Si falta dinero (gasto olvidado o pérdida), registra el descuadre explícitamente.
 */
function reconcileAccount(state, { accountId, realBalance, note = '', date }) {
  const num = parseMoney(realBalance);
  if (!Number.isFinite(num) || num < 0) {
    const err = new Error('El saldo real del banco debe ser mayor o igual a 0.');
    err.code = 'INVALID_AMOUNT';
    throw err;
  }

  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const target = round2(num);
  const current = round2(account.balance);
  const diff = round2(target - current);

  if (diff === 0) {
    return next;
  }

  account.balance = target;
  const isLoss = diff < 0;
  const absDiff = round2(Math.abs(diff));
  const rate = Number(next.bcvRate) > 0 ? round2(next.bcvRate) : 0;
  const amountUsd = account.currency === 'USD'
    ? absDiff
    : (rate > 0 ? round2(absDiff / rate) : 0);
  const amountBs = account.currency === 'Bs'
    ? absDiff
    : (rate > 0 ? round2(absDiff * rate) : 0);

  const cleanNote = String(note || '').trim();
  const defaultDesc = isLoss
    ? `Descuadre / Gasto no recordado en ${account.name}`
    : `Sobrante / Ingreso no recordado en ${account.name}`;

  next.transactions.unshift({
    id: createId('tx'),
    type: isLoss ? 'reconcile_loss' : 'reconcile_gain',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    amountAccount: diff,
    amountUsd,
    amountBs,
    bcvRateUsed: rate,
    category: isLoss ? 'Descuadre / Faltante' : 'Ajuste / Sobrante',
    description: cleanNote || defaultDesc,
    createdAt: new Date().toISOString()
  });

  return next;
}
/**
 * Registra un ingreso (salario, cobro por tramo, venta de Cachapa u otro).
 */
function recordIncome(state, payload) {
  const {
    accountId,
    amount,
    inputCurrency,
    description = 'Ingreso registrado',
    payScheduleId = null,
    isChpaReturn = false,
    date
  } = payload;

  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  creditAccount(account, conv.amountAccount);

  let houseReservedAdded = 0;
  if (payScheduleId) {
    const schedule = next.paySchedule.find(s => s.id === payScheduleId);
    if (schedule) {
      houseReservedAdded = Math.min(conv.amountUsd, schedule.houseContributionUsd);
      next.houseReservedUsd = round2(next.houseReservedUsd + houseReservedAdded);
    }
  }

  let chpaCapitalRecoveredUsd = 0;
  let chpaProfitUsd = 0;
  if (isChpaReturn) {
    const pendingCapital = round2(next.chpa.capitalInvestedPendingUsd);
    chpaCapitalRecoveredUsd = Math.min(conv.amountUsd, pendingCapital);
    chpaProfitUsd = round2(conv.amountUsd - chpaCapitalRecoveredUsd);

    next.chpa.capitalInvestedPendingUsd = round2(pendingCapital - chpaCapitalRecoveredUsd);
    next.chpa.totalRecoveredUsd = round2(next.chpa.totalRecoveredUsd + chpaCapitalRecoveredUsd);
    next.chpa.netProfitUsd = round2(next.chpa.netProfitUsd + chpaProfitUsd);
  }

  next.transactions.unshift({
    id: createId('tx'),
    type: isChpaReturn ? 'chpa_income' : 'income',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category: isChpaReturn ? 'Retorno Cachapa' : 'Ingreso',
    description,
    meta: {
      payScheduleId,
      houseReservedAdded,
      chpaCapitalRecoveredUsd,
      chpaProfitUsd
    },
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra un gasto de contado (puede ingresarse en $ o en Bs, pero nunca descuenta $ si la cuenta es Bs sin convertir).
 */
function recordExpense(state, payload) {
  const {
    accountId,
    amount,
    inputCurrency,
    category = 'Personal / Salidas',
    description,
    date,
    plannedExpenseId = null
  } = payload;

  if (!description || !String(description).trim()) {
    const err = new Error('Debes indicar una descripción del gasto.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }

  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  debitAccount(account, conv.amountAccount);

  let houseDeductedUsd = 0;
  if (category === 'Casa' && next.houseReservedUsd > 0) {
    houseDeductedUsd = Math.min(next.houseReservedUsd, conv.amountUsd);
    next.houseReservedUsd = round2(Math.max(0, next.houseReservedUsd - houseDeductedUsd));
  }

  if (plannedExpenseId) {
    const planned = next.plannedExpenses.find(p => p.id === plannedExpenseId && p.status === 'pending');
    if (planned) {
      planned.status = 'completed';
      planned.completedAt = date || todayISO();
    }
  }

  next.transactions.unshift({
    id: createId('tx'),
    type: 'expense',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: -conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category,
    description: String(description).trim(),
    meta: { houseDeductedUsd },
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra una compra financiada con Cashea:
 * descuenta la inicial hoy y crea las cuotas pendientes con sus fechas.
 */
function recordCasheaPurchase(state, payload) {
  const {
    description,
    category = 'Personal / Salidas',
    totalUsd,
    downPaymentUsd,
    downPaymentCurrency = 'USD',
    accountId,
    installmentsCount = 3,
    intervalDays = 14,
    firstDueDate,
    date,
    plannedExpenseId = null
  } = payload;

  if (!description || !String(description).trim()) {
    const err = new Error('Debes indicar qué compraste con Cashea.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }

  const total = assertPositiveAmount(totalUsd, 'total de compra');
  const down = parseMoney(downPaymentUsd);
  if (!Number.isFinite(down) || down < 0 || down > total) {
    const err = new Error('La inicial de Cashea debe ser entre 0 y el total de la compra.');
    err.code = 'INVALID_DOWN_PAYMENT';
    throw err;
  }

  const count = parseInt(installmentsCount, 10);
  const remainingTotal = round2(total - down);
  if (remainingTotal > 0 && (!Number.isFinite(count) || count <= 0)) {
    const err = new Error('Debes indicar al menos 1 cuota para el saldo financiado.');
    err.code = 'INVALID_INSTALLMENTS';
    throw err;
  }

  const next = cloneState(state);
  const purchaseDate = date || todayISO();

  if (down > 0) {
    const account = findAccount(next, accountId);
    const conv = resolveCurrencyConversion({
      amount: down,
      inputCurrency: downPaymentCurrency,
      accountCurrency: account.currency,
      bcvRate: next.bcvRate
    });
    debitAccount(account, conv.amountAccount);

    next.transactions.unshift({
      id: createId('tx'),
      type: 'cashea_downpayment',
      date: purchaseDate,
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      inputCurrency: downPaymentCurrency,
      amountAccount: -conv.amountAccount,
      amountUsd: conv.amountUsd,
      amountBs: conv.amountBs,
      bcvRateUsed: conv.bcvRateUsed,
      category,
      description: `Inicial Cashea: ${String(description).trim()}`,
      createdAt: new Date().toISOString()
    });
  }

  const installments = [];
  if (remainingTotal > 0) {
    const baseQuota = round2(remainingTotal / count);
    let accumulated = 0;
    const startDue = firstDueDate || addDaysISO(purchaseDate, intervalDays);

    for (let i = 0; i < count; i++) {
      const isLast = i === count - 1;
      const quotaAmount = isLast ? round2(remainingTotal - accumulated) : baseQuota;
      accumulated = round2(accumulated + quotaAmount);
      installments.push({
        id: createId('cuota'),
        number: i + 1,
        amountUsd: quotaAmount,
        dueDate: i === 0 ? startDue : addDaysISO(startDue, intervalDays * i),
        status: 'pending',
        paidAt: null
      });
    }
  }

  if (plannedExpenseId) {
    const planned = next.plannedExpenses.find(p => p.id === plannedExpenseId && p.status === 'pending');
    if (planned) {
      planned.status = 'completed';
      planned.completedAt = purchaseDate;
    }
  }

  next.casheaDebts.push({
    id: createId('cashea'),
    description: String(description).trim(),
    category,
    purchaseDate,
    totalUsd: total,
    downPaymentUsd: round2(down),
    financedUsd: remainingTotal,
    status: remainingTotal === 0 ? 'paid' : 'active',
    installments
  });

  return next;
}

/**
 * Registra una deuda existente de Cashea (por ejemplo compras pasadas que ya traes activas).
 */
function addExistingCasheaDebt(state, payload) {
  const {
    description,
    category = 'Cuotas Cashea',
    installments
  } = payload;

  if (!description || !Array.isArray(installments) || installments.length === 0) {
    const err = new Error('Debes indicar descripción y al menos una cuota pendiente.');
    err.code = 'INVALID_CASHEA_DEBT';
    throw err;
  }

  const next = cloneState(state);
  const normalizedInstallments = installments.map((inst, idx) => ({
    id: createId('cuota'),
    number: Number(inst.number) > 0 ? parseInt(inst.number, 10) : (idx + 1),
    amountUsd: assertPositiveAmount(inst.amountUsd, `cuota #${idx + 1}`),
    dueDate: inst.dueDate || todayISO(),
    status: 'pending',
    paidAt: null
  }));

  const financedUsd = round2(normalizedInstallments.reduce((s, q) => s + q.amountUsd, 0));

  next.casheaDebts.push({
    id: createId('cashea'),
    description: String(description).trim(),
    category,
    purchaseDate: todayISO(),
    totalUsd: financedUsd,
    downPaymentUsd: 0,
    financedUsd,
    status: 'active',
    installments: normalizedInstallments
  });

  return next;
}

/**
 * Paga una cuota pendiente de Cashea desde una cuenta real ($ o Bs convertido a BCV).
 */
function normalizeCasheaStoreKey(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildCasheaQuotaKey(description, number, amountUsd) {
  return `${normalizeCasheaStoreKey(description)}|${Number(number) || 1}|${round2(amountUsd)}`;
}

/**
 * Filtra cuotas de Cashea que ya existen en el ledger (por tienda, número de cuota y monto).
 */
function filterNewCasheaDebts(state, debts) {
  const existingKeys = new Set();
  for (const debt of state.casheaDebts || []) {
    for (const q of debt.installments || []) {
      existingKeys.add(buildCasheaQuotaKey(debt.description, q.number, q.amountUsd));
    }
  }

  const addedDebts = [];
  let skippedCount = 0;

  for (const d of debts || []) {
    if (!d || !d.description) continue;
    const newInsts = [];
    for (const q of d.installments || []) {
      const key = buildCasheaQuotaKey(d.description, q.number, q.amountUsd);
      if (existingKeys.has(key)) {
        skippedCount += 1;
      } else {
        existingKeys.add(key);
        newInsts.push(q);
      }
    }
    if (newInsts.length > 0) {
      addedDebts.push({ ...d, installments: newInsts });
    }
  }

  return { addedDebts, skippedCount };
}

function payCasheaInstallment(state, { debtId, installmentId, accountId, date }) {
  const next = cloneState(state);
  const debt = next.casheaDebts.find(d => d.id === debtId);
  if (!debt) {
    const err = new Error('No se encontró esa compra de Cashea.');
    err.code = 'DEBT_NOT_FOUND';
    throw err;
  }

  const installment = debt.installments.find(q => q.id === installmentId);
  if (!installment || installment.status === 'paid') {
    const err = new Error('La cuota indicada no existe o ya fue pagada.');
    err.code = 'INSTALLMENT_INVALID';
    throw err;
  }

  const account = findAccount(next, accountId);
  const conv = resolveCurrencyConversion({
    amount: installment.amountUsd,
    inputCurrency: 'USD',
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  debitAccount(account, conv.amountAccount);

  installment.status = 'paid';
  installment.paidAt = date || todayISO();

  const allPaid = debt.installments.every(q => q.status === 'paid');
  if (allPaid) debt.status = 'paid';

  next.transactions.unshift({
    id: createId('tx'),
    type: 'cashea_payment',
    date: installment.paidAt,
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: 'USD',
    amountAccount: -conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category: 'Cuotas Cashea',
    description: `Cuota #${installment.number} Cashea: ${debt.description}`,
    meta: {
      debtId: debt.id,
      installmentId: installment.id,
      installmentNumber: installment.number
    },
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra un gasto pendiente / planificado (ej. caucho nuevo y balanceo de moto).
 * No saca dinero de la cuenta todavía, pero reserva ese compromiso del Disponible Real.
 */
function addPlannedExpense(state, { description, estimatedUsd, category = 'Moto / Gasolina', dueDate = null }) {
  if (!description || !String(description).trim()) {
    const err = new Error('Debes indicar la descripción del gasto pendiente.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }
  const amount = assertPositiveAmount(estimatedUsd, 'monto estimado');
  const next = cloneState(state);

  next.plannedExpenses.push({
    id: createId('plan'),
    description: String(description).trim(),
    category,
    estimatedUsd: amount,
    dueDate,
    status: 'pending',
    createdAt: todayISO()
  });

  return next;
}

/**
 * Registra capital que sale de tu sueldo/cuentas para insumos de Chpa (ej. saco de jojoto $25).
 */
function recordChpaInvestment(state, { accountId, amount, inputCurrency, description = 'Compra de insumo Cachapa', stockUnitsAdded = 0, date }) {
  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  debitAccount(account, conv.amountAccount);

  const addedUnits = Number(stockUnitsAdded) > 0 ? parseInt(stockUnitsAdded, 10) : 0;
  next.chpa.capitalInvestedPendingUsd = round2(next.chpa.capitalInvestedPendingUsd + conv.amountUsd);
  next.chpa.totalInvestedUsd = round2(next.chpa.totalInvestedUsd + conv.amountUsd);
  if (addedUnits > 0) {
    next.chpa.stockUnits += addedUnits;
  }

  next.transactions.unshift({
    id: createId('tx'),
    type: 'chpa_investment',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: -conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category: 'Capital Cachapa',
    description,
    meta: { stockUnitsAdded: addedUnits },
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra un préstamo dado a un amigo o familiar ($ en efectivo o Bs por transferencia).
 */
function recordLoan(state, { personName, accountId, amount, inputCurrency, note = '', date }) {
  if (!personName || !String(personName).trim()) {
    const err = new Error('Debes indicar a quién le prestaste el dinero.');
    err.code = 'MISSING_PERSON';
    throw err;
  }

  const next = cloneState(state);
  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  debitAccount(account, conv.amountAccount);

  next.loans.push({
    id: createId('loan'),
    personName: String(personName).trim(),
    currency: account.currency,
    principalAccount: conv.amountAccount,
    remainingAccount: conv.amountAccount,
    principalUsdSnapshot: conv.amountUsd,
    note,
    date: date || todayISO(),
    status: 'open'
  });

  next.transactions.unshift({
    id: createId('tx'),
    type: 'loan_given',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: -conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category: 'Préstamos dados',
    description: `Préstamo a ${String(personName).trim()}${note ? ` (${note})` : ''}`,
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra cuando un amigo/familiar te paga total o parcialmente un préstamo.
 */
function recordLoanRepayment(state, { loanId, accountId, amount, inputCurrency, date }) {
  const next = cloneState(state);
  const loan = next.loans.find(l => l.id === loanId && l.status === 'open');
  if (!loan) {
    const err = new Error('Préstamo no encontrado o ya saldado.');
    err.code = 'LOAN_NOT_FOUND';
    throw err;
  }

  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate
  });

  // Se descuenta del saldo pendiente en la moneda original del préstamo
  const repayInLoanCurrency = loan.currency === account.currency
    ? conv.amountAccount
    : (loan.currency === 'USD' ? conv.amountUsd : conv.amountBs);

  if (repayInLoanCurrency > round2(loan.remainingAccount + 0.01)) {
    const err = new Error(
      `El pago (${round2(repayInLoanCurrency)} ${loan.currency}) supera la deuda pendiente (${loan.remainingAccount} ${loan.currency}).`
    );
    err.code = 'OVERPAYMENT';
    throw err;
  }

  creditAccount(account, conv.amountAccount);
  loan.remainingAccount = round2(Math.max(0, loan.remainingAccount - repayInLoanCurrency));
  if (loan.remainingAccount === 0) {
    loan.status = 'closed';
  }

  next.transactions.unshift({
    id: createId('tx'),
    type: 'loan_repayment',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    bcvRateUsed: conv.bcvRateUsed,
    category: 'Préstamos dados',
    description: `Pago recibido de ${loan.personName}`,
    createdAt: new Date().toISOString()
  });

  return next;
}

function addSavingsGoal(state, { name, targetUsd, deadline = null }) {
  if (!name || !String(name).trim()) {
    const err = new Error('Debes indicar el nombre de la meta.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const target = assertPositiveAmount(targetUsd, 'monto objetivo');
  const next = cloneState(state);
  next.goals.push({
    id: createId('goal'),
    name: String(name).trim(),
    targetUsd: target,
    savedUsd: 0,
    deadline,
    createdAt: todayISO(),
    status: 'active'
  });
  return next;
}

function contributeToGoal(state, { goalId, amountUsd }) {
  const amount = assertPositiveAmount(amountUsd, 'aporte a meta');
  const next = cloneState(state);
  const goal = next.goals.find(g => g.id === goalId);
  if (!goal) {
    const err = new Error('Meta de ahorro no encontrada.');
    err.code = 'GOAL_NOT_FOUND';
    throw err;
  }
  const summary = getFinancialSummary(next);
  if (amount > summary.realAvailableUsd) {
    const err = new Error(
      `No tienes suficiente disponible libre ($${summary.realAvailableUsd}) para apartar $${amount} a esta meta.`
    );
    err.code = 'INSUFFICIENT_FREE_BALANCE';
    throw err;
  }
  goal.savedUsd = round2(goal.savedUsd + amount);
  if (goal.savedUsd >= goal.targetUsd) {
    goal.status = 'completed';
  }
  return next;
}

/**
 * Calcula la fotografía financiera exacta y determinista de todo el sistema.
 */
function addFixedExpense(state, { description, amountUsd, category = 'Casa', dueDay = 1 }) {
  if (!description || !String(description).trim()) {
    const err = new Error('Debes indicar la descripción del gasto fijo mensual.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }
  const amount = assertPositiveAmount(amountUsd, 'monto mensual');
  const parsedDay = parseInt(dueDay, 10);
  const safeDay = Number.isFinite(parsedDay) && parsedDay >= 1 && parsedDay <= 31 ? parsedDay : 1;
  const next = normalizeLedger(state);

  next.fixedExpenses.push({
    id: createId('fix'),
    description: String(description).trim(),
    category,
    amountUsd: amount,
    dueDay: safeDay,
    active: true,
    paidMonths: [],
    createdAt: todayISO()
  });

  return next;
}

function payFixedExpense(state, { fixedExpenseId, accountId = null, monthKey = null, markOnly = false, date = null }) {
  const targetDate = date || todayISO();
  const targetMonth = monthKey || targetDate.slice(0, 7);
  let next = normalizeLedger(state);
  const item = next.fixedExpenses.find(f => f.id === fixedExpenseId && f.active !== false);
  if (!item) {
    const err = new Error('Gasto fijo no encontrado.');
    err.code = 'FIXED_NOT_FOUND';
    throw err;
  }
  if (!Array.isArray(item.paidMonths)) item.paidMonths = [];
  if (item.paidMonths.includes(targetMonth)) {
    const err = new Error(`Este gasto fijo ya fue marcado como pagado en ${targetMonth}.`);
    err.code = 'ALREADY_PAID';
    throw err;
  }

  if (!markOnly) {
    if (!accountId) {
      const err = new Error('Elige con qué cuenta pagaste este gasto fijo.');
      err.code = 'ACCOUNT_NOT_FOUND';
      throw err;
    }
    next = recordExpense(next, {
      accountId,
      amount: item.amountUsd,
      inputCurrency: 'USD',
      category: item.category || 'Casa',
      description: `${item.description} (${targetMonth})`,
      date: targetDate
    });
    const updatedItem = next.fixedExpenses.find(f => f.id === fixedExpenseId);
    if (!Array.isArray(updatedItem.paidMonths)) updatedItem.paidMonths = [];
    updatedItem.paidMonths.push(targetMonth);
    return next;
  }

  item.paidMonths.push(targetMonth);
  return next;
}

function removeFixedExpense(state, fixedExpenseId) {
  const next = normalizeLedger(state);
  const idx = next.fixedExpenses.findIndex(f => f.id === fixedExpenseId);
  if (idx === -1) {
    const err = new Error('Gasto fijo no encontrado.');
    err.code = 'FIXED_NOT_FOUND';
    throw err;
  }
  next.fixedExpenses.splice(idx, 1);
  return next;
}

function getFinancialSummary(state, referenceDate = null) {
  const normalized = normalizeLedger(state);
  const refDate = referenceDate || todayISO();
  const currentMonth = refDate.slice(0, 7);
  state = normalized;
  const rate = Number(state.bcvRate) > 0 ? round2(state.bcvRate) : 0;

  let totalUsdCash = 0;
  let totalBs = 0;
  let totalLiquidUsdEquivalent = 0;

  const accountsBreakdown = (state.accounts || []).map(acc => {
    const bal = round2(acc.balance);
    let eqUsd = 0;
    if (acc.currency === 'USD') {
      totalUsdCash = round2(totalUsdCash + bal);
      eqUsd = bal;
    } else {
      totalBs = round2(totalBs + bal);
      eqUsd = rate > 0 ? round2(bal / rate) : 0;
    }
    totalLiquidUsdEquivalent = round2(totalLiquidUsdEquivalent + eqUsd);
    return {
      id: acc.id,
      name: acc.name,
      currency: acc.currency,
      balance: bal,
      equivalentUsd: eqUsd
    };
  });

  const pendingInstallments = [];
  let casheaPendingUsd = 0;
  for (const debt of state.casheaDebts || []) {
    for (const q of debt.installments || []) {
      if (q.status === 'pending') {
        casheaPendingUsd = round2(casheaPendingUsd + q.amountUsd);
        pendingInstallments.push({
          debtId: debt.id,
          debtDescription: debt.description,
          installmentId: q.id,
          number: q.number,
          amountUsd: q.amountUsd,
          amountBs: rate > 0 ? round2(q.amountUsd * rate) : 0,
          dueDate: q.dueDate
        });
      }
    }
  }
  pendingInstallments.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));

  const pendingPlanned = (state.plannedExpenses || []).filter(p => p.status === 'pending');
  const plannedPendingUsd = round2(pendingPlanned.reduce((s, p) => s + p.estimatedUsd, 0));

  const openLoans = (state.loans || []).filter(l => l.status === 'open');
  let receivablesUsd = 0;
  for (const loan of openLoans) {
    if (loan.currency === 'USD') {
      receivablesUsd = round2(receivablesUsd + loan.remainingAccount);
    } else if (rate > 0) {
      receivablesUsd = round2(receivablesUsd + (loan.remainingAccount / rate));
    }
  }

  const goalsSavedUsd = round2(
    (state.goals || []).filter(g => g.status === 'active').reduce((s, g) => s + g.savedUsd, 0)
  );

  const houseReservedUsd = round2(state.houseReservedUsd || 0);
  const committedUsd = round2(casheaPendingUsd + plannedPendingUsd + houseReservedUsd + goalsSavedUsd);
  const activeFixed = (state.fixedExpenses || []).filter(f => f.active !== false);
  const fixedExpensesStatus = activeFixed.map(f => {
    const paidThisMonth = Array.isArray(f.paidMonths) && f.paidMonths.includes(currentMonth);
    return {
      id: f.id,
      description: f.description,
      category: f.category || 'Casa',
      amountUsd: round2(f.amountUsd),
      amountBs: rate > 0 ? round2(f.amountUsd * rate) : 0,
      dueDay: f.dueDay || 1,
      paidThisMonth
    };
  });
  const fixedMonthlyTotalUsd = round2(fixedExpensesStatus.reduce((s, f) => s + f.amountUsd, 0));
  const fixedPendingThisMonthUsd = round2(
    fixedExpensesStatus.filter(f => !f.paidThisMonth).reduce((s, f) => s + f.amountUsd, 0)
  );
  const realAvailableUsd = round2(totalLiquidUsdEquivalent - committedUsd);
  const afterFixedThisMonthUsd = round2(realAvailableUsd - fixedPendingThisMonthUsd);

  return {
    bcvRate: rate,
    bcvUpdatedAt: state.bcvUpdatedAt,
    accounts: accountsBreakdown,
    totalUsdCash,
    totalBs,
    totalLiquidUsdEquivalent,
    casheaPendingUsd,
    casheaPendingBs: rate > 0 ? round2(casheaPendingUsd * rate) : 0,
    pendingInstallments,
    plannedPendingUsd,
    pendingPlannedExpenses: pendingPlanned,
    houseReservedUsd,
    goalsSavedUsd,
    committedUsd,
    realAvailableUsd,
    fixedMonthlyTotalUsd,
    fixedPendingThisMonthUsd,
    fixedExpensesStatus,
    afterFixedThisMonthUsd,
    currentMonth,
    receivablesUsd,
    openLoans,
    chpa: cloneState(state.chpa)
  };
}

/**
 * Anula y elimina un movimiento erróneo, revirtiendo su impacto exacto en la cuenta.
 */
/**
 * Calcula proyección mensual determinista para metas a largo plazo, gastos fijos y capacidad de financiamiento.
 */
function getFinancialProjection(state, referenceDate = null) {
  const normalized = normalizeLedger(state);
  const refDate = referenceDate || todayISO();
  const currentMonth = refDate.slice(0, 7);
  const [yNum, mNum] = currentMonth.split('-').map(Number);
  const prevDt = new Date(Date.UTC(yNum, mNum - 2, 1));
  const previousMonth = prevDt.toISOString().slice(0, 7);

  const summary = getFinancialSummary(normalized, refDate);
  const monthlyStats = {};

  for (const tx of normalized.transactions || []) {
    const mk = String(tx.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(mk)) continue;
    if (!monthlyStats[mk]) monthlyStats[mk] = { incomeUsd: 0, expenseUsd: 0 };
    if (tx.type === 'income' || tx.type === 'chpa_income') {
      monthlyStats[mk].incomeUsd = round2(monthlyStats[mk].incomeUsd + (Number(tx.amountUsd) || 0));
    } else if (tx.type === 'expense' || tx.type === 'cashea_payment' || tx.type === 'reconcile_loss') {
      monthlyStats[mk].expenseUsd = round2(monthlyStats[mk].expenseUsd + (Number(tx.amountUsd) || 0));
    }
  }

  const incomeThisMonthUsd = monthlyStats[currentMonth] ? monthlyStats[currentMonth].incomeUsd : 0;
  const expensesThisMonthUsd = monthlyStats[currentMonth] ? monthlyStats[currentMonth].expenseUsd : 0;
  const incomePrevMonthUsd = monthlyStats[previousMonth] ? monthlyStats[previousMonth].incomeUsd : 0;
  const expensesPrevMonthUsd = monthlyStats[previousMonth] ? monthlyStats[previousMonth].expenseUsd : 0;

  const monthsWithIncome = Object.values(monthlyStats).filter(m => m.incomeUsd > 0);
  const averageMonthlyIncomeUsd = monthsWithIncome.length > 0
    ? round2(monthsWithIncome.reduce((s, m) => s + m.incomeUsd, 0) / monthsWithIncome.length)
    : 0;

  const cutoff30 = addDaysISO(refDate, 30);
  const casheaDueNext30DaysUsd = round2(
    summary.pendingInstallments
      .filter(q => String(q.dueDate) <= cutoff30)
      .reduce((s, q) => s + q.amountUsd, 0)
  );

  const refMs = new Date(`${refDate}T00:00:00Z`).getTime();
  const goalsProjection = (normalized.goals || [])
    .filter(g => g.status === 'active')
    .map(g => {
      const remainingUsd = round2(Math.max(0, Number(g.targetUsd) - Number(g.savedUsd || 0)));
      let monthsRemaining = null;
      let requiredMonthlyUsd = 0;
      if (g.deadline && /^\d{4}-\d{2}-\d{2}$/.test(g.deadline)) {
        const endMs = new Date(`${g.deadline}T00:00:00Z`).getTime();
        monthsRemaining = Math.max(1, Math.round(((endMs - refMs) / (1000 * 60 * 60 * 24 * 30.4375)) * 10) / 10);
        requiredMonthlyUsd = remainingUsd > 0 ? round2(remainingUsd / monthsRemaining) : 0;
      }
      const requiredMonthlyBs = summary.bcvRate > 0 ? round2(requiredMonthlyUsd * summary.bcvRate) : 0;
      const recommendedPerPayWindowUsd = requiredMonthlyUsd > 0 ? round2(requiredMonthlyUsd / 3) : 0;
      return {
        id: g.id,
        name: g.name,
        targetUsd: round2(g.targetUsd),
        savedUsd: round2(g.savedUsd || 0),
        remainingUsd,
        deadline: g.deadline || null,
        monthsRemaining,
        requiredMonthlyUsd,
        requiredMonthlyBs,
        recommendedPerPayWindowUsd
      };
    });

  const totalGoalsMonthlyUsd = round2(goalsProjection.reduce((s, g) => s + g.requiredMonthlyUsd, 0));
  const totalGoalsMonthlyBs = summary.bcvRate > 0 ? round2(totalGoalsMonthlyUsd * summary.bcvRate) : 0;
  const monthlyRequiredTotalUsd = round2(summary.fixedMonthlyTotalUsd + totalGoalsMonthlyUsd);

  const baselineMonthlyIncomeUsd = incomeThisMonthUsd > 0 ? Math.max(incomeThisMonthUsd, averageMonthlyIncomeUsd) : averageMonthlyIncomeUsd;
  const projectedFreeAfterFixedAndGoalsUsd = round2(
    baselineMonthlyIncomeUsd - summary.fixedMonthlyTotalUsd - totalGoalsMonthlyUsd - casheaDueNext30DaysUsd
  );

  return {
    today: refDate,
    currentMonth,
    previousMonth,
    bcvRate: summary.bcvRate,
    incomeThisMonthUsd,
    expensesThisMonthUsd,
    netThisMonthUsd: round2(incomeThisMonthUsd - expensesThisMonthUsd),
    incomePrevMonthUsd,
    expensesPrevMonthUsd,
    averageMonthlyIncomeUsd,
    hasIncomeHistory: monthsWithIncome.length > 0,
    fixedMonthlyTotalUsd: summary.fixedMonthlyTotalUsd,
    fixedPendingThisMonthUsd: summary.fixedPendingThisMonthUsd,
    fixedExpensesStatus: summary.fixedExpensesStatus,
    casheaPendingUsd: summary.casheaPendingUsd,
    casheaDueNext30DaysUsd,
    goalsProjection,
    totalGoalsMonthlyUsd,
    totalGoalsMonthlyBs,
    monthlyRequiredTotalUsd,
    baselineMonthlyIncomeUsd,
    projectedFreeAfterFixedAndGoalsUsd
  };
}

/**
 * Restaura a pendiente una cuota Cashea al anular su movimiento de pago (por meta o descripción).
 */
function revertCasheaInstallmentFromTx(next, tx) {
  const debts = next.casheaDebts || [];
  let targetDebt = null;
  let targetInst = null;

  if (tx.meta && tx.meta.debtId && tx.meta.installmentId) {
    targetDebt = debts.find(d => d.id === tx.meta.debtId) || null;
    if (targetDebt) {
      targetInst = (targetDebt.installments || []).find(q => q.id === tx.meta.installmentId) || null;
    }
  }

  if (!targetInst) {
    const match = /^Cuota #(\d+) Cashea:\s*(.+)$/i.exec(String(tx.description || '').trim());
    if (match) {
      const num = parseInt(match[1], 10);
      const storeKey = normalizeCasheaStoreKey(match[2]);
      const txUsd = round2(tx.amountUsd);
      const candidates = [];

      for (const debt of debts) {
        if (normalizeCasheaStoreKey(debt.description) !== storeKey) continue;
        for (const q of debt.installments || []) {
          if (q.status === 'paid' && Number(q.number) === num) {
            const score = (round2(q.amountUsd) === txUsd ? 2 : 0) + (q.paidAt === tx.date ? 1 : 0);
            candidates.push({ debt, q, score });
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score);
        targetDebt = candidates[0].debt;
        targetInst = candidates[0].q;
      }
    }
  }

  if (targetDebt && targetInst) {
    targetInst.status = 'pending';
    targetInst.paidAt = null;
    targetDebt.status = (targetDebt.installments || []).every(q => q.status === 'paid') ? 'paid' : 'active';
  }
}

function deleteTransaction(state, transactionId) {
  const next = cloneState(state);
  const idx = (next.transactions || []).findIndex(t => t.id === transactionId);
  if (idx === -1) {
    const err = new Error('Movimiento no encontrado.');
    err.code = 'TX_NOT_FOUND';
    throw err;
  }

  const tx = next.transactions[idx];
  const reversibleTypes = new Set([
    'expense',
    'income',
    'chpa_income',
    'chpa_investment',
    'reconcile_loss',
    'reconcile_gain',
    'balance_adjustment',
    'cashea_payment'
  ]);

  if (!reversibleTypes.has(tx.type)) {
    const err = new Error(
      'Este movimiento pertenece a un Préstamo con historial propio; no se puede borrar directo para evitar descuadres.'
    );
    err.code = 'REVERT_NOT_SUPPORTED';
    throw err;
  }

  const account = findAccount(next, tx.accountId);
  const reversedBalance = round2(account.balance - Number(tx.amountAccount || 0));
  if (reversedBalance < 0) {
    const err = new Error(
      `No se puede anular este movimiento porque ${account.name} quedaría con saldo negativo (${reversedBalance} ${account.currency}).`
    );
    err.code = 'INSUFFICIENT_FUNDS';
    throw err;
  }

  account.balance = reversedBalance;

  if (tx.type === 'cashea_payment') {
    revertCasheaInstallmentFromTx(next, tx);
  }

  if (tx.type === 'expense' && tx.meta && tx.meta.houseDeductedUsd > 0) {
    next.houseReservedUsd = round2(next.houseReservedUsd + tx.meta.houseDeductedUsd);
  }

  if ((tx.type === 'income' || tx.type === 'chpa_income') && tx.meta) {
    if (tx.meta.houseReservedAdded > 0) {
      next.houseReservedUsd = round2(Math.max(0, next.houseReservedUsd - tx.meta.houseReservedAdded));
    }
    if (tx.type === 'chpa_income') {
      const rec = Number(tx.meta.chpaCapitalRecoveredUsd) || 0;
      const prof = Number(tx.meta.chpaProfitUsd) || 0;
      next.chpa.capitalInvestedPendingUsd = round2(next.chpa.capitalInvestedPendingUsd + rec);
      next.chpa.totalRecoveredUsd = round2(Math.max(0, next.chpa.totalRecoveredUsd - rec));
      next.chpa.netProfitUsd = round2(next.chpa.netProfitUsd - prof);
    }
  }

  if (tx.type === 'chpa_investment') {
    next.chpa.capitalInvestedPendingUsd = round2(Math.max(0, next.chpa.capitalInvestedPendingUsd - tx.amountUsd));
    next.chpa.totalInvestedUsd = round2(Math.max(0, next.chpa.totalInvestedUsd - tx.amountUsd));
    const units = tx.meta && Number(tx.meta.stockUnitsAdded) > 0 ? tx.meta.stockUnitsAdded : 0;
    if (units > 0) {
      next.chpa.stockUnits = Math.max(0, next.chpa.stockUnits - units);
    }
  }

  next.transactions.splice(idx, 1);
  return next;
}

module.exports = {
  CATEGORIES,
  DEFAULT_PAY_SCHEDULE,
  round2,
  formatMoneyVE,
  parseMoney,
  createDefaultLedger,
  normalizeLedger,
  setBcvRate,
  setAccountInitialBalance,
  reconcileAccount,
  deleteTransaction,
  recordIncome,
  recordExpense,
  recordCasheaPurchase,
  addExistingCasheaDebt,
  filterNewCasheaDebts,
  payCasheaInstallment,
  addPlannedExpense,
  addFixedExpense,
  payFixedExpense,
  removeFixedExpense,
  recordChpaInvestment,
  recordLoan,
  recordLoanRepayment,
  addSavingsGoal,
  contributeToGoal,
  getFinancialSummary,
  getFinancialProjection
};
