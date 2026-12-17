/**
 * Motor determinista de finanzas personales bimoneda ($ USD y Bs VES).
 * Regla central: toda matemática, conversión y validación de saldo ocurre aquí,
 * nunca dentro de un modelo de IA.
 */

const BANK_FEE_CATEGORY = 'Comisiones Bancarias';

const DEFAULT_PAGO_MOVIL_CONFIG = {
  ratePct: 0.3,
  minFeeBs: 14,
  sameBankFree: false
};

const DEFAULT_BOT_PREFERENCES = {
  dailyCheckinEnabled: true,
  reminderAlertsEnabled: true,
  casheaAlertsEnabled: true
};

const CATEGORIES = [
  'Casa',
  'Moto / Gasolina',
  'Comida',
  'Gastos discrecionales',
  'Personal / Salidas',
  'Comisiones Bancarias',
  'Cuotas Cashea',
  'Capital Emprendimiento',
  'Cuentas por cobrar',
  'Salud / Imprevistos',
  'Suscripciones / Cloud'
];

const STARTER_CATEGORIES = [
  'Hogar / Alquiler',
  'Transporte / Combustible',
  'Comida / Mercado',
  'Servicios / Internet',
  'Salud',
  'Gastos discrecionales',
  'Mascota',
  'Comisiones Bancarias',
  'Créditos / Cuotas',
  'Capital Emprendimiento',
  'Cuentas por cobrar',
  'Otros'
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

function assertValidRate(rateValue, label = 'BCV') {
  const rate = parseMoney(rateValue);
  if (!Number.isFinite(rate) || rate <= 0) {
    const err = new Error(`La tasa ${label} debe ser mayor a 0 antes de operar entre $ y Bs.`);
    err.code = label === 'paralela' ? 'INVALID_PARALLEL_RATE' : 'INVALID_BCV_RATE';
    throw err;
  }
  return round2(rate);
}

function createDefaultLedger(options = {}) {
  const starterMode = Boolean(options.starterMode);
  const initialBcvRate = options.bcvRate ? assertValidRate(options.bcvRate, 'BCV') : 0;
  const initialParallelRate = options.parallelRate ? assertValidRate(options.parallelRate, 'paralela') : 0;
  const defaultAccounts = starterMode
    ? [{ id: 'efectivo_usd', name: 'Efectivo $', currency: 'USD', balance: 0 }]
    : [
        { id: 'efectivo_usd', name: 'Efectivo $', currency: 'USD', balance: 0 },
        { id: 'bdv_bs', name: 'Banco de Venezuela', currency: 'Bs', balance: 0 },
        { id: 'banesco_bs', name: 'Banesco', currency: 'Bs', balance: 0 },
        { id: 'mercantil_bs', name: 'Mercantil', currency: 'Bs', balance: 0 },
        { id: 'binance_usd', name: 'Binance (USDT / $)', currency: 'USD', balance: 0 }
      ];
  const planningEnabled = options.planningEnabled !== undefined
    ? Boolean(options.planningEnabled)
    : !starterMode;

  return {
    version: 1,
    bcvRate: initialBcvRate,
    bcvUpdatedAt: initialBcvRate > 0 ? new Date().toISOString() : null,
    bcvSource: initialBcvRate > 0 ? (options.bcvSource || 'manual') : null,
    parallelRate: initialParallelRate,
    parallelUpdatedAt: initialParallelRate > 0 ? new Date().toISOString() : null,
    parallelSource: initialParallelRate > 0 ? (options.parallelSource || 'manual') : null,
    accounts: defaultAccounts,
    categories: cloneState(starterMode ? STARTER_CATEGORIES : CATEGORIES),
    paySchedule: starterMode ? [] : cloneState(DEFAULT_PAY_SCHEDULE),
    planningConfig: {
      enabled: planningEnabled,
      reserveLabel: String(options.reserveLabel || (starterMode ? 'Apartado' : 'Casa')).trim() || 'Apartado'
    },
    modulesConfig: {
      creditsEnabled: options.creditsEnabled !== undefined ? Boolean(options.creditsEnabled) : true,
      creditLabel: String(options.creditLabel || 'Créditos / Cashea').trim() || 'Créditos / Cashea',
      businessEnabled: options.businessEnabled !== undefined ? Boolean(options.businessEnabled) : true
    },
    pagoMovilConfig: cloneState(DEFAULT_PAGO_MOVIL_CONFIG),
    houseReservedUsd: 0,
    businessConfig: {
      name: String(options.businessName || 'Emprendimiento').trim() || 'Emprendimiento',
      unitLabel: String(options.unitLabel || 'unidades').trim() || 'unidades'
    },
    chpa: {
      stockUnits: 0,
      capitalInvestedPendingUsd: 0,
      totalInvestedUsd: 0,
      totalRecoveredUsd: 0,
      netProfitUsd: 0
    },
    products: [],
    casheaDebts: [],
    plannedExpenses: [],
    fixedExpenses: [],
    loans: [],
    goals: [],
    reminders: [],
    botPreferences: cloneState(DEFAULT_BOT_PREFERENCES),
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
  next.loans = next.loans.map(l => ({
    ...l,
    direction: l && l.direction === 'payable' ? 'payable' : 'receivable',
    kind: l && l.kind === 'business_credit' ? 'business_credit' : 'money',
    dueDate: (l && l.dueDate) || null
  }));
  if (!Array.isArray(next.goals)) next.goals = [];
  if (!Array.isArray(next.reminders)) next.reminders = [];
  if (!next.botPreferences || typeof next.botPreferences !== 'object') {
    next.botPreferences = cloneState(DEFAULT_BOT_PREFERENCES);
  } else {
    next.botPreferences = {
      dailyCheckinEnabled: next.botPreferences.dailyCheckinEnabled !== false,
      reminderAlertsEnabled: next.botPreferences.reminderAlertsEnabled !== false,
      casheaAlertsEnabled: next.botPreferences.casheaAlertsEnabled !== false
    };
  }
  if (!Array.isArray(next.transactions)) next.transactions = [];
  if (!Number.isFinite(Number(next.parallelRate)) || Number(next.parallelRate) < 0) {
    next.parallelRate = 0;
  }
  if (next.parallelUpdatedAt === undefined) next.parallelUpdatedAt = null;
  if (next.parallelSource === undefined) next.parallelSource = null;
  if (!next.businessConfig || typeof next.businessConfig !== 'object') {
    next.businessConfig = { name: 'Emprendimiento', unitLabel: 'unidades' };
  } else {
    next.businessConfig.name = String(next.businessConfig.name || 'Emprendimiento').trim() || 'Emprendimiento';
    next.businessConfig.unitLabel = String(next.businessConfig.unitLabel || 'unidades').trim() || 'unidades';
  }
  if (!Array.isArray(next.categories) || next.categories.length === 0) {
    next.categories = cloneState(CATEGORIES);
  }
  if (!Array.isArray(next.paySchedule)) {
    next.paySchedule = cloneState(DEFAULT_PAY_SCHEDULE);
  }
  if (!next.planningConfig || typeof next.planningConfig !== 'object') {
    next.planningConfig = { enabled: true, reserveLabel: 'Casa' };
  } else {
    next.planningConfig.enabled = Boolean(next.planningConfig.enabled);
    next.planningConfig.reserveLabel = String(next.planningConfig.reserveLabel || 'Casa').trim() || 'Casa';
  }
  if (!next.modulesConfig || typeof next.modulesConfig !== 'object') {
    next.modulesConfig = { creditsEnabled: true, creditLabel: 'Créditos / Cashea', businessEnabled: true };
  } else {
    next.modulesConfig.creditsEnabled = next.modulesConfig.creditsEnabled !== false;
    next.modulesConfig.creditLabel = String(next.modulesConfig.creditLabel || 'Créditos / Cashea').trim() || 'Créditos / Cashea';
    next.modulesConfig.businessEnabled = next.modulesConfig.businessEnabled !== false;
  }
  if (!next.pagoMovilConfig || typeof next.pagoMovilConfig !== 'object') {
    next.pagoMovilConfig = cloneState(DEFAULT_PAGO_MOVIL_CONFIG);
  } else {
    const pct = Number(next.pagoMovilConfig.ratePct);
    const minBs = Number(next.pagoMovilConfig.minFeeBs);
    next.pagoMovilConfig = {
      ratePct: Number.isFinite(pct) && pct >= 0 ? round2(pct) : DEFAULT_PAGO_MOVIL_CONFIG.ratePct,
      minFeeBs: Number.isFinite(minBs) && minBs >= 0 ? round2(minBs) : DEFAULT_PAGO_MOVIL_CONFIG.minFeeBs,
      sameBankFree: Boolean(next.pagoMovilConfig.sameBankFree)
    };
  }
  if (!Array.isArray(next.products)) {
    next.products = [];
  } else {
    next.products = next.products
      .filter(p => p && typeof p === 'object' && String(p.name || '').trim())
      .map(p => ({
        id: String(p.id || createId('prod')),
        name: String(p.name).trim().slice(0, 50),
        kind: p.kind === 'supply' ? 'supply' : 'sale',
        unit: String(p.unit || 'unid').trim().slice(0, 16) || 'unid',
        costUsd: round2(Math.max(0, Number(p.costUsd) || 0)),
        priceUsd: round2(Math.max(0, Number(p.priceUsd) || 0)),
        stock: round2(Math.max(0, Number(p.stock) || 0)),
        minStock: round2(Math.max(0, Number(p.minStock) || 0)),
        createdAt: p.createdAt || todayISO()
      }));
  }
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
 * a la moneda nativa de la cuenta, manteniendo trazabilidad en ambas monedas
 * y guardando la foto de tasa BCV y tasa paralela opcional.
 */
function resolveCurrencyConversion({
  amount,
  inputCurrency,
  accountCurrency,
  bcvRate,
  parallelRate = 0,
  rateType = 'bcv'
}) {
  const cleanAmount = assertPositiveAmount(amount);
  const src = inputCurrency === 'Bs' ? 'Bs' : 'USD';
  const dst = accountCurrency === 'Bs' ? 'Bs' : 'USD';
  const bcv = Number(bcvRate) > 0 ? round2(bcvRate) : 0;
  const par = Number(parallelRate) > 0 ? round2(parallelRate) : 0;
  const useParallel = rateType === 'parallel';

  if (src === dst) {
    if (src === 'USD') {
      const infoRate = useParallel && par > 0 ? par : bcv;
      return {
        amountAccount: cleanAmount,
        amountUsd: cleanAmount,
        amountBs: infoRate > 0 ? round2(cleanAmount * infoRate) : 0,
        bcvRateUsed: bcv,
        parallelRateUsed: par,
        amountUsdParallel: par > 0 ? cleanAmount : 0,
        rateTypeUsed: useParallel ? 'parallel' : 'bcv'
      };
    }
    // Ambas son Bs: amountUsd siempre se ancla a BCV (paralelo es informativo)
    const activeRate = assertValidRate(bcv, 'BCV');
    if (useParallel) assertValidRate(par, 'paralela');
    return {
      amountAccount: cleanAmount,
      amountUsd: round2(cleanAmount / activeRate),
      amountBs: cleanAmount,
      bcvRateUsed: bcv,
      parallelRateUsed: par,
      amountUsdParallel: par > 0 ? round2(cleanAmount / par) : 0,
      rateTypeUsed: useParallel ? 'parallel' : 'bcv'
    };
  }

  const activeRate = useParallel ? assertValidRate(par, 'paralela') : assertValidRate(bcv, 'BCV');
  if (src === 'USD' && dst === 'Bs') {
    const convertedBs = round2(cleanAmount * activeRate);
    return {
      amountAccount: convertedBs,
      amountUsd: bcv > 0 ? round2(convertedBs / bcv) : cleanAmount,
      amountBs: convertedBs,
      bcvRateUsed: bcv,
      parallelRateUsed: par,
      amountUsdParallel: par > 0 ? round2(convertedBs / par) : 0,
      rateTypeUsed: useParallel ? 'parallel' : 'bcv'
    };
  }

  // src === 'Bs' && dst === 'USD'
  const convertedUsd = round2(cleanAmount / activeRate);
  return {
    amountAccount: convertedUsd,
    amountUsd: convertedUsd,
    amountBs: cleanAmount,
    bcvRateUsed: bcv,
    parallelRateUsed: par,
    amountUsdParallel: par > 0 ? round2(cleanAmount / par) : 0,
    rateTypeUsed: useParallel ? 'parallel' : 'bcv'
  };
}

function buildTxRateSnapshot(conv) {
  return {
    bcvRateUsed: conv.bcvRateUsed || 0,
    parallelRateUsed: conv.parallelRateUsed || 0,
    amountUsdParallel: conv.amountUsdParallel || 0,
    rateTypeUsed: conv.rateTypeUsed || 'bcv'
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
  next.bcvRate = assertValidRate(newRate, 'BCV');
  next.bcvUpdatedAt = new Date().toISOString();
  next.bcvSource = source;
  return next;
}

function setParallelRate(state, newRate, source = 'manual') {
  const next = cloneState(state);
  const raw = String(newRate == null ? '' : newRate).trim();
  const parsed = parseMoney(raw);
  if (raw === '' || parsed === 0) {
    next.parallelRate = 0;
    next.parallelUpdatedAt = null;
    next.parallelSource = null;
    return next;
  }
  next.parallelRate = assertValidRate(newRate, 'paralela');
  next.parallelUpdatedAt = new Date().toISOString();
  next.parallelSource = source;
  return next;
}

function setBusinessConfig(state, { name, unitLabel } = {}) {
  const next = normalizeLedger(state);
  const cleanName = String(name || '').trim();
  const cleanUnit = String(unitLabel || '').trim();
  if (!cleanName) {
    const err = new Error('Debes indicar un nombre para tu negocio o emprendimiento.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  next.businessConfig = {
    name: cleanName.slice(0, 40),
    unitLabel: (cleanUnit || 'unidades').slice(0, 24)
  };
  return next;
}

function slugifyAccountId(name, currency) {
  const base = String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'cuenta';
  const suffix = currency === 'Bs' ? 'bs' : 'usd';
  return `${base}_${suffix}`;
}

function addAccount(state, { name, currency = 'USD', initialBalance = 0 } = {}) {
  const next = normalizeLedger(state);
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('Debes indicar el nombre de la cuenta o banco.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const cleanCurrency = currency === 'Bs' ? 'Bs' : 'USD';
  const bal = parseMoney(initialBalance === '' || initialBalance == null ? 0 : initialBalance);
  if (!Number.isFinite(bal) || bal < 0) {
    const err = new Error('El saldo inicial debe ser mayor o igual a 0.');
    err.code = 'INVALID_AMOUNT';
    throw err;
  }
  if (next.accounts.some(a => a.name.toLowerCase() === cleanName.toLowerCase())) {
    const err = new Error(`Ya existe una cuenta llamada "${cleanName}".`);
    err.code = 'DUPLICATE_ACCOUNT';
    throw err;
  }
  let id = slugifyAccountId(cleanName, cleanCurrency);
  while (next.accounts.some(a => a.id === id)) {
    id = `${slugifyAccountId(cleanName, cleanCurrency)}_${Math.random().toString(36).slice(2, 5)}`;
  }
  next.accounts.push({
    id,
    name: cleanName.slice(0, 40),
    currency: cleanCurrency,
    balance: round2(bal)
  });
  return next;
}

function renameAccount(state, { accountId, name } = {}) {
  const next = normalizeLedger(state);
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('El nuevo nombre de la cuenta no puede estar vacío.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const account = findAccount(next, accountId);
  if (next.accounts.some(a => a.id !== accountId && a.name.toLowerCase() === cleanName.toLowerCase())) {
    const err = new Error(`Ya existe otra cuenta llamada "${cleanName}".`);
    err.code = 'DUPLICATE_ACCOUNT';
    throw err;
  }
  account.name = cleanName.slice(0, 40);
  return next;
}

function removeAccount(state, { accountId } = {}) {
  const next = normalizeLedger(state);
  if (next.accounts.length <= 1) {
    const err = new Error('Debes mantener al menos una cuenta activa.');
    err.code = 'LAST_ACCOUNT';
    throw err;
  }
  const idx = next.accounts.findIndex(a => a.id === accountId);
  if (idx === -1) {
    const err = new Error(`La cuenta "${accountId}" no existe.`);
    err.code = 'ACCOUNT_NOT_FOUND';
    throw err;
  }
  if (round2(next.accounts[idx].balance) > 0) {
    const err = new Error('Deja la cuenta en 0 antes de eliminarla.');
    err.code = 'NON_ZERO_BALANCE';
    throw err;
  }
  next.accounts.splice(idx, 1);
  return next;
}

function addCategory(state, { name } = {}) {
  const next = normalizeLedger(state);
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('Debes indicar el nombre de la categoría.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  if (next.categories.some(c => c.toLowerCase() === cleanName.toLowerCase())) {
    const err = new Error(`La categoría "${cleanName}" ya existe.`);
    err.code = 'DUPLICATE_CATEGORY';
    throw err;
  }
  next.categories.push(cleanName.slice(0, 36));
  return next;
}

function renameCategory(state, { oldName, newName } = {}) {
  const next = normalizeLedger(state);
  const cleanOld = String(oldName || '').trim();
  const cleanNew = String(newName || '').trim();
  if (!cleanOld || !cleanNew) {
    const err = new Error('Debes indicar la categoría actual y el nuevo nombre.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const idx = next.categories.findIndex(c => c === cleanOld);
  if (idx === -1) {
    const err = new Error('Categoría no encontrada.');
    err.code = 'CATEGORY_NOT_FOUND';
    throw err;
  }
  if (next.categories.some((c, i) => i !== idx && c.toLowerCase() === cleanNew.toLowerCase())) {
    const err = new Error(`Ya existe una categoría llamada "${cleanNew}".`);
    err.code = 'DUPLICATE_CATEGORY';
    throw err;
  }
  next.categories[idx] = cleanNew.slice(0, 36);
  return next;
}

function removeCategory(state, { name } = {}) {
  const next = normalizeLedger(state);
  if (next.categories.length <= 1) {
    const err = new Error('Debes mantener al menos una categoría.');
    err.code = 'LAST_CATEGORY';
    throw err;
  }
  const idx = next.categories.findIndex(c => c === name);
  if (idx === -1) {
    const err = new Error('Categoría no encontrada.');
    err.code = 'CATEGORY_NOT_FOUND';
    throw err;
  }
  next.categories.splice(idx, 1);
  return next;
}

function setPlanningConfig(state, { enabled, reserveLabel } = {}) {
  const next = normalizeLedger(state);
  if (enabled !== undefined) next.planningConfig.enabled = Boolean(enabled);
  if (reserveLabel !== undefined) {
    const clean = String(reserveLabel || '').trim();
    if (clean) next.planningConfig.reserveLabel = clean.slice(0, 30);
  }
  return next;
}

function addPayScheduleItem(state, { label, expectedUsd, reserveUsd = 0 } = {}) {
  const next = normalizeLedger(state);
  const cleanLabel = String(label || '').trim();
  if (!cleanLabel) {
    const err = new Error('Debes indicar el nombre o fechas del cobro (ej. Quincena 15).');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const exp = assertPositiveAmount(expectedUsd, 'monto esperado');
  const resVal = parseMoney(reserveUsd === '' || reserveUsd == null ? 0 : reserveUsd);
  if (!Number.isFinite(resVal) || resVal < 0 || resVal > exp) {
    const err = new Error('El monto a apartar debe ser entre 0 y el monto esperado.');
    err.code = 'INVALID_AMOUNT';
    throw err;
  }
  next.paySchedule.push({
    id: createId('tramo'),
    label: cleanLabel.slice(0, 40),
    expectedUsd: exp,
    houseContributionUsd: round2(resVal),
    reserveUsd: round2(resVal)
  });
  return next;
}

function removePayScheduleItem(state, { scheduleId } = {}) {
  const next = normalizeLedger(state);
  next.paySchedule = next.paySchedule.filter(s => s.id !== scheduleId);
  return next;
}

function setModulesConfig(state, { creditsEnabled, creditLabel, businessEnabled } = {}) {
  const next = normalizeLedger(state);
  if (creditsEnabled !== undefined) next.modulesConfig.creditsEnabled = Boolean(creditsEnabled);
  if (businessEnabled !== undefined) next.modulesConfig.businessEnabled = Boolean(businessEnabled);
  if (creditLabel !== undefined) {
    const clean = String(creditLabel || '').trim();
    if (clean) next.modulesConfig.creditLabel = clean.slice(0, 32);
  }
  return next;
}

function applyPackageConstraints(state, allowedModules = {}) {
  const next = normalizeLedger(state);
  if (allowedModules.creditsEnabled === false) {
    next.modulesConfig.creditsEnabled = false;
  }
  if (allowedModules.businessEnabled === false) {
    next.modulesConfig.businessEnabled = false;
  }
  if (allowedModules.planningEnabled === false) {
    next.planningConfig.enabled = false;
  }
  return next;
}

function setPagoMovilConfig(state, { ratePct, minFeeBs, sameBankFree } = {}) {
  const next = normalizeLedger(state);
  if (ratePct !== undefined && ratePct !== null && String(ratePct).trim() !== '') {
    const pct = parseMoney(ratePct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 10) {
      const err = new Error('El porcentaje de comisión debe estar entre 0 y 10%.');
      err.code = 'INVALID_AMOUNT';
      throw err;
    }
    next.pagoMovilConfig.ratePct = round2(pct);
  }
  if (minFeeBs !== undefined && minFeeBs !== null && String(minFeeBs).trim() !== '') {
    const minVal = parseMoney(minFeeBs);
    if (!Number.isFinite(minVal) || minVal < 0) {
      const err = new Error('La comisión mínima en Bs debe ser mayor o igual a 0.');
      err.code = 'INVALID_AMOUNT';
      throw err;
    }
    next.pagoMovilConfig.minFeeBs = round2(minVal);
  }
  if (sameBankFree !== undefined) {
    next.pagoMovilConfig.sameBankFree = Boolean(sameBankFree);
  }
  return next;
}

/**
 * Calcula la comisión determinista de Pago Móvil (tarifario BCV por defecto: 0,30%, mín. 14 Bs).
 */
function calculatePagoMovilFee(state, {
  amountBs,
  accountId,
  isSameBank = false,
  explicitFeeBs = null,
  waiveFee = false
} = {}) {
  if (waiveFee) return 0;
  const next = normalizeLedger(state);
  if (accountId) {
    const account = findAccount(next, accountId);
    if (account.currency !== 'Bs') return 0;
  }
  const cfg = next.pagoMovilConfig || DEFAULT_PAGO_MOVIL_CONFIG;
  if (isSameBank && cfg.sameBankFree) return 0;

  if (explicitFeeBs !== null && explicitFeeBs !== undefined && String(explicitFeeBs).trim() !== '') {
    const parsed = parseMoney(explicitFeeBs);
    if (!Number.isFinite(parsed) || parsed < 0) {
      const err = new Error('La comisión bancaria debe ser un monto válido mayor o igual a 0.');
      err.code = 'INVALID_AMOUNT';
      throw err;
    }
    return round2(parsed);
  }

  const baseBs = Number(amountBs);
  if (!Number.isFinite(baseBs) || baseBs <= 0) return 0;
  const pctFee = round2((baseBs * Number(cfg.ratePct || 0)) / 100);
  return round2(Math.max(pctFee, Number(cfg.minFeeBs || 0)));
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
  const next = normalizeLedger(state);
  const account = findAccount(next, accountId);
  const prev = round2(account.balance);
  account.balance = round2(num);
  const diff = round2(num - prev);
  const pRate = Number(next.parallelRate) > 0 ? round2(next.parallelRate) : 0;

  next.transactions.unshift({
    id: createId('tx'),
    type: 'balance_adjustment',
    date: date || todayISO(),
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    amountAccount: diff,
    amountUsd: account.currency === 'USD'
      ? diff
      : (next.bcvRate > 0 ? round2(diff / next.bcvRate) : 0),
    amountBs: account.currency === 'Bs' ? diff : 0,
    bcvRateUsed: next.bcvRate || 0,
    parallelRateUsed: pRate,
    amountUsdParallel: account.currency === 'USD'
      ? (pRate > 0 ? diff : 0)
      : (pRate > 0 ? round2(diff / pRate) : 0),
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

  const next = normalizeLedger(state);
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
  const pRate = Number(next.parallelRate) > 0 ? round2(next.parallelRate) : 0;
  const amountUsd = account.currency === 'USD'
    ? absDiff
    : (rate > 0 ? round2(absDiff / rate) : 0);
  const amountBs = account.currency === 'Bs'
    ? absDiff
    : (rate > 0 ? round2(absDiff * rate) : 0);
  const amountUsdParallel = account.currency === 'USD'
    ? (pRate > 0 ? absDiff : 0)
    : (pRate > 0 ? round2(absDiff / pRate) : 0);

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
    parallelRateUsed: pRate,
    amountUsdParallel,
    category: isLoss ? 'Descuadre / Faltante' : 'Ajuste / Sobrante',
    description: cleanNote || defaultDesc,
    createdAt: new Date().toISOString()
  });

  return next;
}
function applyChpaRecovery(next, amountUsd) {
  const pendingCapital = round2(next.chpa.capitalInvestedPendingUsd);
  const recovered = Math.min(round2(amountUsd), pendingCapital);
  const profit = round2(amountUsd - recovered);

  next.chpa.capitalInvestedPendingUsd = round2(pendingCapital - recovered);
  next.chpa.totalRecoveredUsd = round2(next.chpa.totalRecoveredUsd + recovered);
  next.chpa.netProfitUsd = round2(next.chpa.netProfitUsd + profit);
  return { chpaCapitalRecoveredUsd: recovered, chpaProfitUsd: profit };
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
    stockUnitsSold = 0,
    productMeta = null,
    rateType = 'bcv',
    date
  } = payload;

  const next = normalizeLedger(state);
  const account = findAccount(next, accountId);
  const businessName = next.businessConfig.name;
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate,
    parallelRate: next.parallelRate,
    rateType
  });

  creditAccount(account, conv.amountAccount);

  let houseReservedAdded = 0;
  if (payScheduleId) {
    const schedule = next.paySchedule.find(s => s.id === payScheduleId);
    if (schedule) {
      const targetReserve = Number(schedule.reserveUsd !== undefined ? schedule.reserveUsd : schedule.houseContributionUsd) || 0;
      houseReservedAdded = Math.min(conv.amountUsd, targetReserve);
      next.houseReservedUsd = round2(next.houseReservedUsd + houseReservedAdded);
    }
  }

  let chpaCapitalRecoveredUsd = 0;
  let chpaProfitUsd = 0;
  let unitsSold = 0;
  if (isChpaReturn) {
    const rec = applyChpaRecovery(next, conv.amountUsd);
    chpaCapitalRecoveredUsd = rec.chpaCapitalRecoveredUsd;
    chpaProfitUsd = rec.chpaProfitUsd;
    unitsSold = Number(stockUnitsSold) > 0 ? parseInt(stockUnitsSold, 10) : 0;
    if (unitsSold > 0) {
      next.chpa.stockUnits = Math.max(0, next.chpa.stockUnits - unitsSold);
    }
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
    ...buildTxRateSnapshot(conv),
    category: isChpaReturn ? `Retorno ${businessName}` : 'Ingreso',
    description,
    meta: {
      payScheduleId,
      houseReservedAdded,
      chpaCapitalRecoveredUsd,
      chpaProfitUsd,
      stockUnitsSold: unitsSold,
      ...(productMeta && typeof productMeta === 'object' ? productMeta : {})
    },
    createdAt: new Date().toISOString()
  });

  return next;
}

/**
 * Registra un traspaso o cambio de moneda entre dos cuentas propias.
 * No cuenta como gasto ni como ingreso en métricas/gráficas.
 */
function transferBetweenAccounts(state, payload) {
  const {
    fromAccountId,
    toAccountId,
    amount,
    inputCurrency,
    rateType = 'bcv',
    customRate = null,
    description = '',
    date
  } = payload || {};

  const next = normalizeLedger(state);
  const fromAcc = findAccount(next, fromAccountId);
  const toAcc = findAccount(next, toAccountId);
  if (fromAcc.id === toAcc.id) {
    const err = new Error('Elige dos cuentas distintas para transferir.');
    err.code = 'SAME_ACCOUNT';
    throw err;
  }

  const effectiveInputCurrency = inputCurrency || fromAcc.currency;
  const parsedCustom = (customRate !== null && customRate !== undefined && String(customRate).trim() !== '')
    ? parseMoney(customRate)
    : 0;
  const useCustom = Number.isFinite(parsedCustom) && parsedCustom > 0;
  const effBcv = useCustom ? parsedCustom : next.bcvRate;
  const effPar = useCustom ? 0 : next.parallelRate;
  const effRateType = useCustom ? 'bcv' : rateType;

  const outConv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveInputCurrency,
    accountCurrency: fromAcc.currency,
    bcvRate: effBcv,
    parallelRate: effPar,
    rateType: effRateType
  });

  const inConv = fromAcc.currency === toAcc.currency
    ? outConv
    : resolveCurrencyConversion({
        amount,
        inputCurrency: effectiveInputCurrency,
        accountCurrency: toAcc.currency,
        bcvRate: effBcv,
        parallelRate: effPar,
        rateType: effRateType
      });

  debitAccount(fromAcc, outConv.amountAccount);
  toAcc.balance = round2(toAcc.balance + inConv.amountAccount);

  const txDate = date || todayISO();
  const nowIso = new Date().toISOString();
  const transferGroupId = createId('trf');
  const outTxId = createId('tx');
  const inTxId = createId('tx');
  const noteSuffix = description && String(description).trim() ? ` (${String(description).trim()})` : '';

  next.transactions.unshift({
    id: inTxId,
    type: 'transfer_in',
    date: txDate,
    accountId: toAcc.id,
    accountName: toAcc.name,
    currency: toAcc.currency,
    inputCurrency: effectiveInputCurrency,
    amountAccount: inConv.amountAccount,
    amountUsd: inConv.amountUsd,
    amountBs: inConv.amountBs,
    ...buildTxRateSnapshot(inConv),
    category: 'Traspaso / Cambio',
    description: `Recibido de ${fromAcc.name}${noteSuffix}`,
    meta: {
      transferGroupId,
      peerTxId: outTxId,
      peerAccountId: fromAcc.id,
      peerAccountName: fromAcc.name,
      customRate: useCustom ? parsedCustom : 0
    },
    createdAt: nowIso
  });

  next.transactions.unshift({
    id: outTxId,
    type: 'transfer_out',
    date: txDate,
    accountId: fromAcc.id,
    accountName: fromAcc.name,
    currency: fromAcc.currency,
    inputCurrency: effectiveInputCurrency,
    amountAccount: -outConv.amountAccount,
    amountUsd: outConv.amountUsd,
    amountBs: outConv.amountBs,
    ...buildTxRateSnapshot(outConv),
    category: 'Traspaso / Cambio',
    description: `Enviado a ${toAcc.name}${noteSuffix}`,
    meta: {
      transferGroupId,
      peerTxId: inTxId,
      peerAccountId: toAcc.id,
      peerAccountName: toAcc.name,
      customRate: useCustom ? parsedCustom : 0
    },
    createdAt: nowIso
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
    rateType = 'bcv',
    date,
    plannedExpenseId = null,
    isPagoMovil = false,
    isSameBank = false,
    explicitFeeBs = null,
    feeBs = null,
    waiveFee = false
  } = payload;

  if (!description || !String(description).trim()) {
    const err = new Error('Debes indicar una descripción del gasto.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }

  const next = normalizeLedger(state);
  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate,
    parallelRate: next.parallelRate,
    rateType
  });

  const rawFeeOverride = explicitFeeBs !== undefined && explicitFeeBs !== null ? explicitFeeBs : feeBs;
  const resolvedFeeBs = (isPagoMovil && !waiveFee && account.currency === 'Bs')
    ? calculatePagoMovilFee(next, {
        amountBs: conv.amountAccount,
        accountId: account.id,
        isSameBank: Boolean(isSameBank),
        explicitFeeBs: rawFeeOverride,
        waiveFee: Boolean(waiveFee)
      })
    : 0;

  let feeConv = null;
  if (resolvedFeeBs > 0) {
    feeConv = resolveCurrencyConversion({
      amount: resolvedFeeBs,
      inputCurrency: 'Bs',
      accountCurrency: account.currency,
      bcvRate: next.bcvRate,
      parallelRate: next.parallelRate,
      rateType
    });
    debitAccount(account, round2(conv.amountAccount + feeConv.amountAccount));
  } else {
    debitAccount(account, conv.amountAccount);
  }

  let houseDeductedUsd = 0;
  const reserveLabel = (next.planningConfig && next.planningConfig.reserveLabel) || 'Casa';
  if ((category === 'Casa' || category === reserveLabel) && next.houseReservedUsd > 0) {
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

  const txDate = date || todayISO();
  const cleanDesc = String(description).trim();
  const mainTxId = createId('tx');
  const feeTxId = feeConv ? createId('tx') : null;
  const nowIso = new Date().toISOString();

  if (feeConv) {
    if (!next.categories.some(c => c.toLowerCase() === BANK_FEE_CATEGORY.toLowerCase())) {
      next.categories.push(BANK_FEE_CATEGORY);
    }
    next.transactions.unshift({
      id: feeTxId,
      type: 'expense',
      date: txDate,
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      inputCurrency: 'Bs',
      amountAccount: -feeConv.amountAccount,
      amountUsd: feeConv.amountUsd,
      amountBs: feeConv.amountBs,
      ...buildTxRateSnapshot(feeConv),
      category: BANK_FEE_CATEGORY,
      description: `Comisión Pago Móvil (${cleanDesc})`,
      meta: {
        houseDeductedUsd: 0,
        isBankFee: true,
        parentTxId: mainTxId
      },
      createdAt: nowIso
    });
  }

  next.transactions.unshift({
    id: mainTxId,
    type: 'expense',
    date: txDate,
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: -conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    ...buildTxRateSnapshot(conv),
    category,
    description: cleanDesc,
    meta: {
      houseDeductedUsd,
      pagoMovil: Boolean(isPagoMovil),
      isSameBank: Boolean(isSameBank),
      feeTxId,
      feeBs: feeConv ? feeConv.amountBs : 0
    },
    createdAt: nowIso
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
      bcvRate: next.bcvRate,
      parallelRate: next.parallelRate,
      rateType: payload.rateType || 'bcv'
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
      ...buildTxRateSnapshot(conv),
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
    provider: String(payload.provider || 'Cashea').trim() || 'Cashea',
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
    provider = 'Cashea',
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
    provider: String(provider || 'Cashea').trim() || 'Cashea',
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

function payCasheaInstallment(state, { debtId, installmentId, accountId = null, markOnly = false, rateType = 'bcv', date }) {
  const next = normalizeLedger(state);
  const debt = next.casheaDebts.find(d => d.id === debtId);
  if (!debt) {
    const err = new Error('No se encontró esa compra o crédito.');
    err.code = 'DEBT_NOT_FOUND';
    throw err;
  }

  const installment = debt.installments.find(q => q.id === installmentId);
  if (!installment || installment.status === 'paid') {
    const err = new Error('La cuota indicada no existe o ya fue pagada.');
    err.code = 'INSTALLMENT_INVALID';
    throw err;
  }

  if (markOnly) {
    installment.status = 'paid';
    installment.paidAt = date || todayISO();
    installment.markedOnly = true;
    if (debt.installments.every(q => q.status === 'paid')) debt.status = 'paid';
    return next;
  }

  const account = findAccount(next, accountId);
  const conv = resolveCurrencyConversion({
    amount: installment.amountUsd,
    inputCurrency: 'USD',
    accountCurrency: account.currency,
    bcvRate: next.bcvRate,
    parallelRate: next.parallelRate,
    rateType
  });

  debitAccount(account, conv.amountAccount);

  installment.status = 'paid';
  installment.paidAt = date || todayISO();
  installment.markedOnly = false;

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
    ...buildTxRateSnapshot(conv),
    category: 'Cuotas Cashea',
    description: `Cuota #${installment.number} ${debt.provider || 'Cashea'}: ${debt.description}`,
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
 * Crea o actualiza un producto o insumo del inventario corto del negocio.
 */
function upsertBusinessProduct(state, {
  id = null,
  name,
  kind = 'sale',
  unit = 'unid',
  costUsd = 0,
  priceUsd = 0,
  stock = 0,
  minStock = 2
} = {}) {
  const cleanName = String(name || '').trim().slice(0, 50);
  if (!cleanName) {
    const err = new Error('Debes indicar el nombre del producto o insumo.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const parsedCost = costUsd === '' || costUsd == null ? 0 : parseMoney(costUsd);
  const parsedPrice = priceUsd === '' || priceUsd == null ? 0 : parseMoney(priceUsd);
  const parsedStock = stock === '' || stock == null ? 0 : parseMoney(stock);
  const parsedMin = minStock === '' || minStock == null ? 0 : parseMoney(minStock);
  if (!Number.isFinite(parsedCost) || parsedCost < 0 || !Number.isFinite(parsedPrice) || parsedPrice < 0 ||
      !Number.isFinite(parsedStock) || parsedStock < 0 || !Number.isFinite(parsedMin) || parsedMin < 0) {
    const err = new Error('Costo, precio y cantidades del producto no pueden ser negativos.');
    err.code = 'INVALID_AMOUNT';
    throw err;
  }

  const next = normalizeLedger(state);
  const cleanUnit = String(unit || next.businessConfig.unitLabel || 'unid').trim().slice(0, 16) || 'unid';
  const normKind = kind === 'supply' ? 'supply' : 'sale';
  const dup = next.products.find(p => p.name.toLowerCase() === cleanName.toLowerCase() && p.id !== id);
  if (dup) {
    const err = new Error(`Ya existe un artículo llamado "${dup.name}" en tu inventario.`);
    err.code = 'DUPLICATE_PRODUCT';
    throw err;
  }

  const existing = id ? next.products.find(p => p.id === id) : null;
  if (existing) {
    existing.name = cleanName;
    existing.kind = normKind;
    existing.unit = cleanUnit;
    existing.costUsd = round2(parsedCost);
    existing.priceUsd = round2(parsedPrice);
    existing.stock = round2(parsedStock);
    existing.minStock = round2(parsedMin);
  } else {
    next.products.push({
      id: createId('prod'),
      name: cleanName,
      kind: normKind,
      unit: cleanUnit,
      costUsd: round2(parsedCost),
      priceUsd: round2(parsedPrice),
      stock: round2(parsedStock),
      minStock: round2(parsedMin),
      createdAt: todayISO()
    });
  }
  return next;
}

function deleteBusinessProduct(state, { productId } = {}) {
  const next = normalizeLedger(state);
  const idx = next.products.findIndex(p => p.id === productId);
  if (idx === -1) {
    const err = new Error('Producto no encontrado en el inventario.');
    err.code = 'PRODUCT_NOT_FOUND';
    throw err;
  }
  next.products.splice(idx, 1);
  return next;
}

/**
 * Registra capital que sale de tu cuenta para mercancía o insumos del negocio.
 */
function recordChpaInvestment(state, {
  accountId,
  amount,
  inputCurrency,
  description,
  stockUnitsAdded = 0,
  productId = null,
  quantity = 0,
  updateUnitCost = true,
  rateType = 'bcv',
  date
}) {
  const next = normalizeLedger(state);
  const account = findAccount(next, accountId);
  const businessName = next.businessConfig.name;
  const prod = productId ? next.products.find(p => p.id === productId) : null;
  if (productId && !prod) {
    const err = new Error('El producto seleccionado no existe en tu inventario.');
    err.code = 'PRODUCT_NOT_FOUND';
    throw err;
  }

  const rawQty = Number(quantity) > 0 ? Number(quantity) : (Number(stockUnitsAdded) > 0 ? Number(stockUnitsAdded) : 0);
  const addedQty = prod ? round2(rawQty) : (rawQty > 0 ? parseInt(rawQty, 10) : 0);
  const finalDesc = description && String(description).trim()
    ? String(description).trim()
    : (prod
        ? `Compra de ${addedQty > 0 ? `${addedQty} ${prod.unit} ` : ''}${prod.name}`
        : `Compra de insumo (${businessName})`);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate,
    parallelRate: next.parallelRate,
    rateType
  });

  debitAccount(account, conv.amountAccount);

  next.chpa.capitalInvestedPendingUsd = round2(next.chpa.capitalInvestedPendingUsd + conv.amountUsd);
  next.chpa.totalInvestedUsd = round2(next.chpa.totalInvestedUsd + conv.amountUsd);
  let unitCostUsd = 0;
  if (addedQty > 0) {
    next.chpa.stockUnits = round2(next.chpa.stockUnits + addedQty);
    unitCostUsd = round2(conv.amountUsd / addedQty);
  }
  if (prod) {
    if (addedQty > 0) {
      prod.stock = round2(prod.stock + addedQty);
      if (updateUnitCost !== false && unitCostUsd > 0) {
        prod.costUsd = unitCostUsd;
      }
    }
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
    ...buildTxRateSnapshot(conv),
    category: `Capital ${businessName}`,
    description: finalDesc,
    meta: {
      stockUnitsAdded: addedQty,
      ...(prod ? { productId: prod.id, productName: prod.name, unitCostUsd } : {})
    },
    createdAt: new Date().toISOString()
  });

  return next;
}

function normalizeOptionalDueDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const err = new Error('La fecha de recordatorio/vencimiento debe tener formato YYYY-MM-DD.');
  err.code = 'INVALID_DATE';
  throw err;
}

function resolveUnbankedAmount(state, amount, inputCurrency) {
  const cleanAmt = assertPositiveAmount(amount);
  const cur = inputCurrency === 'Bs' ? 'Bs' : 'USD';
  const rate = Number(state.bcvRate) > 0 ? round2(state.bcvRate) : 0;
  const pRate = Number(state.parallelRate) > 0 ? round2(state.parallelRate) : 0;
  if (cur === 'USD') {
    const amountBs = rate > 0 ? round2(cleanAmt * rate) : 0;
    return {
      currency: 'USD',
      amountAccount: cleanAmt,
      amountUsd: cleanAmt,
      amountBs,
      bcvRateUsed: rate,
      parallelRateUsed: pRate,
      rateType: 'bcv',
      amountUsdParallel: pRate > 0 ? cleanAmt : 0
    };
  }
  return {
    currency: 'Bs',
    amountAccount: cleanAmt,
    amountUsd: rate > 0 ? round2(cleanAmt / rate) : 0,
    amountBs: cleanAmt,
    bcvRateUsed: rate,
    parallelRateUsed: pRate,
    rateType: 'bcv',
    amountUsdParallel: pRate > 0 ? round2(cleanAmt / pRate) : 0
  };
}

/**
 * Registra una venta del negocio (contado, abono parcial o fiado / paga después).
 */
function recordBusinessSale(state, {
  accountId = null,
  amount,
  inputCurrency = 'USD',
  description = 'Venta',
  stockUnitsSold = 0,
  productId = null,
  quantity = 0,
  paidNow = true,
  paidAmount = 0,
  personName = '',
  dueDate = null,
  note = '',
  rateType = 'bcv',
  date
} = {}) {
  let next = normalizeLedger(state);
  const prod = productId ? next.products.find(p => p.id === productId) : null;
  if (productId && !prod) {
    const err = new Error('El producto seleccionado no existe en tu inventario.');
    err.code = 'PRODUCT_NOT_FOUND';
    throw err;
  }

  const rawQty = Number(quantity) > 0 ? Number(quantity) : (Number(stockUnitsSold) > 0 ? Number(stockUnitsSold) : (prod ? 1 : 0));
  const soldQty = prod ? round2(rawQty) : (rawQty > 0 ? parseInt(rawQty, 10) : 0);
  const cur = inputCurrency === 'Bs' ? 'Bs' : 'USD';

  let effectiveAmount = amount;
  if ((effectiveAmount === undefined || effectiveAmount === null || effectiveAmount === '' || Number(effectiveAmount) === 0) && prod && prod.priceUsd > 0) {
    if (cur === 'Bs') {
      const rate = assertValidRate(next.bcvRate);
      effectiveAmount = round2(prod.priceUsd * soldQty * rate);
    } else {
      effectiveAmount = round2(prod.priceUsd * soldQty);
    }
  }

  const cleanTotal = assertPositiveAmount(effectiveAmount, 'monto de venta');
  const rawPaid = paidAmount === '' || paidAmount == null ? 0 : parseMoney(paidAmount);
  const hasPartial = paidNow === 'partial' || (paidNow !== false && Number.isFinite(rawPaid) && rawPaid > 0 && rawPaid < cleanTotal);
  const cleanPaid = hasPartial ? assertPositiveAmount(rawPaid, 'abono inicial') : 0;
  if (hasPartial && cleanPaid >= cleanTotal) {
    paidNow = true;
  }

  const finalDesc = (description && String(description).trim() && String(description).trim() !== 'Venta')
    ? String(description).trim()
    : (prod ? `${soldQty} ${prod.unit} ${prod.name}` : 'Venta de negocio');

  let productMeta = null;
  if (prod) {
    prod.stock = Math.max(0, round2(prod.stock - soldQty));
    const totalSaleUsd = cur === 'Bs' && next.bcvRate > 0 ? round2(cleanTotal / next.bcvRate) : cleanTotal;
    const cogsUsd = round2(prod.costUsd * soldQty);
    productMeta = {
      productId: prod.id,
      productName: prod.name,
      quantitySold: soldQty,
      unitCostUsd: prod.costUsd,
      cogsUsd,
      estimatedMarginUsd: round2(totalSaleUsd - cogsUsd)
    };
  }

  if (hasPartial) {
    const cleanClient = String(personName || '').trim();
    if (!cleanClient) {
      const err = new Error('Para un abono parcial debes indicar el nombre del cliente que queda debiendo el resto.');
      err.code = 'MISSING_PERSON';
      throw err;
    }
    const remainingAmt = round2(cleanTotal - cleanPaid);
    next = recordIncome(next, {
      accountId,
      amount: cleanPaid,
      inputCurrency: cur,
      description: `${finalDesc} (Abono ${cleanClient})`,
      isChpaReturn: true,
      stockUnitsSold: soldQty,
      productMeta,
      rateType,
      date
    });
    return recordLoan(next, {
      direction: 'receivable',
      kind: 'business_credit',
      personName: cleanClient,
      accountId: null,
      amount: remainingAmt,
      inputCurrency: cur,
      note: String(note || `${finalDesc} · Resto de venta`).trim(),
      dueDate,
      stockUnitsSold: 0,
      rateType,
      date
    });
  }

  if (paidNow !== false) {
    return recordIncome(next, {
      accountId,
      amount: cleanTotal,
      inputCurrency: cur,
      description: finalDesc,
      isChpaReturn: true,
      stockUnitsSold: soldQty,
      productMeta,
      rateType,
      date
    });
  }

  const cleanClient = String(personName || '').trim() || 'Cliente fiado';
  const cleanNote = String(note || finalDesc || '').trim();
  return recordLoan(next, {
    direction: 'receivable',
    kind: 'business_credit',
    personName: cleanClient,
    accountId: null,
    amount: cleanTotal,
    inputCurrency: cur,
    note: cleanNote,
    dueDate,
    stockUnitsSold: soldQty,
    rateType,
    date
  });
}

/**
 * Registra un préstamo dado (Me deben), venta fiada de negocio (Me deben sin sacar saldo),
 * o préstamo recibido (Me prestaron / Yo debo).
 */
function recordLoan(state, {
  direction = 'receivable',
  kind = 'money',
  personName,
  accountId = null,
  amount,
  inputCurrency = 'USD',
  note = '',
  dueDate = null,
  stockUnitsSold = 0,
  rateType = 'bcv',
  date
}) {
  const dir = direction === 'payable' ? 'payable' : 'receivable';
  const loanKind = (dir === 'receivable' && kind === 'business_credit') ? 'business_credit' : 'money';

  if (!personName || !String(personName).trim()) {
    const err = new Error(
      dir === 'payable'
        ? 'Debes indicar a quién le debes el dinero.'
        : 'Debes indicar a quién le prestaste o fiaste.'
    );
    err.code = 'MISSING_PERSON';
    throw err;
  }

  const next = normalizeLedger(state);
  const cleanPerson = String(personName).trim();
  const cleanNote = String(note || '').trim();
  const cleanDueDate = normalizeOptionalDueDate(dueDate);
  const txDate = date || todayISO();
  const unitsSold = Number(stockUnitsSold) > 0 ? parseInt(stockUnitsSold, 10) : 0;
  const businessName = (next.businessConfig && next.businessConfig.name) || 'Emprendimiento';

  let account = null;
  let effectiveCurrency = inputCurrency === 'Bs' ? 'Bs' : 'USD';
  let conv = null;

  if (loanKind === 'money' && dir === 'receivable') {
    account = findAccount(next, accountId);
    effectiveCurrency = inputCurrency || account.currency;
    conv = resolveCurrencyConversion({
      amount,
      inputCurrency: effectiveCurrency,
      accountCurrency: account.currency,
      bcvRate: next.bcvRate,
      parallelRate: next.parallelRate,
      rateType
    });
    debitAccount(account, conv.amountAccount);
  } else if (dir === 'payable' && accountId) {
    account = findAccount(next, accountId);
    effectiveCurrency = inputCurrency || account.currency;
    conv = resolveCurrencyConversion({
      amount,
      inputCurrency: effectiveCurrency,
      accountCurrency: account.currency,
      bcvRate: next.bcvRate,
      parallelRate: next.parallelRate,
      rateType
    });
    creditAccount(account, conv.amountAccount);
  } else {
    conv = resolveUnbankedAmount(next, amount, effectiveCurrency);
  }

  if (loanKind === 'business_credit' && unitsSold > 0) {
    next.chpa.stockUnits = Math.max(0, next.chpa.stockUnits - unitsSold);
  }

  const loanCurrency = account ? account.currency : conv.currency;
  const loanId = createId('loan');
  next.loans.push({
    id: loanId,
    direction: dir,
    kind: loanKind,
    personName: cleanPerson,
    currency: loanCurrency,
    principalAccount: conv.amountAccount,
    remainingAccount: conv.amountAccount,
    principalUsdSnapshot: conv.amountUsd,
    note: cleanNote,
    unitsSold,
    date: txDate,
    dueDate: cleanDueDate,
    status: 'open'
  });

  if (loanKind === 'business_credit') {
    next.transactions.unshift({
      id: createId('tx'),
      type: 'business_credit_sale',
      date: txDate,
      accountId: null,
      accountName: businessName,
      currency: loanCurrency,
      inputCurrency: effectiveCurrency,
      amountAccount: 0,
      amountUsd: conv.amountUsd,
      amountBs: conv.amountBs,
      ...buildTxRateSnapshot(conv),
      category: `Cuentas por cobrar (${businessName})`,
      description: `Fiado ${businessName} a ${cleanPerson}${cleanNote ? ` (${cleanNote})` : ''}`,
      meta: { loanId, unitsSold, dueDate: cleanDueDate },
      createdAt: new Date().toISOString()
    });
  } else if (dir === 'payable') {
    next.transactions.unshift({
      id: createId('tx'),
      type: account ? 'loan_received' : 'debt_recorded',
      date: txDate,
      accountId: account ? account.id : null,
      accountName: account ? account.name : 'Deuda directa',
      currency: loanCurrency,
      inputCurrency: effectiveCurrency,
      amountAccount: account ? conv.amountAccount : 0,
      amountUsd: conv.amountUsd,
      amountBs: conv.amountBs,
      ...buildTxRateSnapshot(conv),
      category: 'Deudas personales',
      description: `Me prestó ${cleanPerson}${cleanNote ? ` (${cleanNote})` : ''}`,
      meta: { loanId, dueDate: cleanDueDate },
      createdAt: new Date().toISOString()
    });
  } else {
    next.transactions.unshift({
      id: createId('tx'),
      type: 'loan_given',
      date: txDate,
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      inputCurrency: effectiveCurrency,
      amountAccount: -conv.amountAccount,
      amountUsd: conv.amountUsd,
      amountBs: conv.amountBs,
      ...buildTxRateSnapshot(conv),
      category: 'Cuentas por cobrar',
      description: `Préstamo a ${cleanPerson}${cleanNote ? ` (${cleanNote})` : ''}`,
      meta: { loanId, dueDate: cleanDueDate },
      createdAt: new Date().toISOString()
    });
  }

  return next;
}

/**
 * Registra abono/cobro de un préstamo dado o fiado, o abono/pago de una deuda que debes.
 */
function recordLoanRepayment(state, { loanId, accountId, amount, inputCurrency, isChpaReturn = null, rateType = 'bcv', date }) {
  const next = normalizeLedger(state);
  const loan = next.loans.find(l => l.id === loanId && l.status === 'open');
  if (!loan) {
    const err = new Error('Préstamo o deuda no encontrada o ya saldada.');
    err.code = 'LOAN_NOT_FOUND';
    throw err;
  }

  const account = findAccount(next, accountId);
  const effectiveCurrency = inputCurrency || account.currency;
  const conv = resolveCurrencyConversion({
    amount,
    inputCurrency: effectiveCurrency,
    accountCurrency: account.currency,
    bcvRate: next.bcvRate,
    parallelRate: next.parallelRate,
    rateType
  });

  // Se descuenta del saldo pendiente en la moneda original
  const repayInLoanCurrency = loan.currency === account.currency
    ? conv.amountAccount
    : (loan.currency === 'USD' ? conv.amountUsd : conv.amountBs);

  if (repayInLoanCurrency > round2(loan.remainingAccount + 0.01)) {
    const err = new Error(
      `El pago (${round2(repayInLoanCurrency)} ${loan.currency}) supera el saldo pendiente (${loan.remainingAccount} ${loan.currency}).`
    );
    err.code = 'OVERPAYMENT';
    throw err;
  }

  const isPayable = loan.direction === 'payable';
  const txDate = date || todayISO();

  if (isPayable) {
    debitAccount(account, conv.amountAccount);
    loan.remainingAccount = round2(Math.max(0, loan.remainingAccount - repayInLoanCurrency));
    if (loan.remainingAccount === 0) loan.status = 'closed';

    next.transactions.unshift({
      id: createId('tx'),
      type: 'loan_payment',
      date: txDate,
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      inputCurrency: effectiveCurrency,
      amountAccount: -conv.amountAccount,
      amountUsd: conv.amountUsd,
      amountBs: conv.amountBs,
      ...buildTxRateSnapshot(conv),
      category: 'Deudas personales',
      description: `Pago a ${loan.personName}${loan.note ? ` (${loan.note})` : ''}`,
      meta: { loanId: loan.id },
      createdAt: new Date().toISOString()
    });
    return next;
  }

  creditAccount(account, conv.amountAccount);
  loan.remainingAccount = round2(Math.max(0, loan.remainingAccount - repayInLoanCurrency));
  if (loan.remainingAccount === 0) loan.status = 'closed';

  const countAsBizReturn = isChpaReturn !== null ? Boolean(isChpaReturn) : loan.kind === 'business_credit';
  const businessName = (next.businessConfig && next.businessConfig.name) || 'Emprendimiento';
  let chpaCapitalRecoveredUsd = 0;
  let chpaProfitUsd = 0;
  if (countAsBizReturn) {
    const rec = applyChpaRecovery(next, conv.amountUsd);
    chpaCapitalRecoveredUsd = rec.chpaCapitalRecoveredUsd;
    chpaProfitUsd = rec.chpaProfitUsd;
  }

  next.transactions.unshift({
    id: createId('tx'),
    type: countAsBizReturn ? 'chpa_income' : 'loan_repayment',
    date: txDate,
    accountId: account.id,
    accountName: account.name,
    currency: account.currency,
    inputCurrency: effectiveCurrency,
    amountAccount: conv.amountAccount,
    amountUsd: conv.amountUsd,
    amountBs: conv.amountBs,
    ...buildTxRateSnapshot(conv),
    category: countAsBizReturn ? `Retorno ${businessName}` : 'Cuentas por cobrar',
    description: countAsBizReturn
      ? `Cobro fiado de ${loan.personName}${loan.note ? ` (${loan.note})` : ''}`
      : `Pago recibido de ${loan.personName}`,
    meta: {
      loanId: loan.id,
      chpaCapitalRecoveredUsd,
      chpaProfitUsd,
      stockUnitsSold: 0
    },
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
      `No tienes saldo disponible suficiente ($${summary.realAvailableUsd}) para apartar $${amount} a esta meta.`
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

function addReminder(state, { title, dueDate, type = 'general', amount = 0, currency = 'USD', note = '' } = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    const err = new Error('Debes indicar qué quieres que te recuerde el bot.');
    err.code = 'MISSING_DESCRIPTION';
    throw err;
  }
  const cleanDate = normalizeOptionalDueDate(dueDate) || todayISO();
  const allowedTypes = new Set(['collect', 'pay', 'general']);
  const remType = allowedTypes.has(type) ? type : 'general';
  let amt = 0;
  if (amount !== undefined && amount !== null && String(amount).trim() !== '' && Number(amount) !== 0) {
    const parsed = parseMoney(amount);
    if (!Number.isFinite(parsed) || parsed < 0) {
      const err = new Error('El monto del recordatorio debe ser mayor o igual a 0.');
      err.code = 'INVALID_AMOUNT';
      throw err;
    }
    amt = round2(parsed);
  }
  const next = normalizeLedger(state);
  next.reminders.push({
    id: createId('rem'),
    title: cleanTitle.slice(0, 100),
    dueDate: cleanDate,
    type: remType,
    amount: amt,
    currency: currency === 'Bs' ? 'Bs' : 'USD',
    note: String(note || '').trim().slice(0, 120),
    status: 'pending',
    createdAt: todayISO()
  });
  return next;
}

function completeReminder(state, reminderId) {
  const next = normalizeLedger(state);
  const rem = next.reminders.find(r => r.id === reminderId);
  if (!rem) {
    const err = new Error('Recordatorio no encontrado.');
    err.code = 'REMINDER_NOT_FOUND';
    throw err;
  }
  rem.status = 'done';
  rem.completedAt = todayISO();
  return next;
}

function removeReminder(state, reminderId) {
  const next = normalizeLedger(state);
  const idx = next.reminders.findIndex(r => r.id === reminderId);
  if (idx === -1) {
    const err = new Error('Recordatorio no encontrado.');
    err.code = 'REMINDER_NOT_FOUND';
    throw err;
  }
  next.reminders.splice(idx, 1);
  return next;
}

function setBotPreferences(state, { dailyCheckinEnabled, reminderAlertsEnabled, casheaAlertsEnabled } = {}) {
  const next = normalizeLedger(state);
  if (dailyCheckinEnabled !== undefined) next.botPreferences.dailyCheckinEnabled = Boolean(dailyCheckinEnabled);
  if (reminderAlertsEnabled !== undefined) next.botPreferences.reminderAlertsEnabled = Boolean(reminderAlertsEnabled);
  if (casheaAlertsEnabled !== undefined) next.botPreferences.casheaAlertsEnabled = Boolean(casheaAlertsEnabled);
  return next;
}

function getDueAlerts(state, referenceDate = null) {
  const next = normalizeLedger(state);
  const refDate = referenceDate || todayISO();
  const horizon = addDaysISO(refDate, 1);
  const alerts = [];

  for (const r of next.reminders || []) {
    if (r.status !== 'pending' || !r.dueDate) continue;
    if (r.dueDate <= horizon) {
      alerts.push({
        source: 'reminder',
        id: r.id,
        type: r.type || 'general',
        title: r.title,
        dueDate: r.dueDate,
        overdue: r.dueDate < refDate,
        dueToday: r.dueDate === refDate,
        amount: round2(r.amount || 0),
        currency: r.currency || 'USD'
      });
    }
  }

  for (const l of next.loans || []) {
    if (l.status !== 'open' || !l.dueDate) continue;
    if (l.dueDate <= horizon) {
      const label = l.direction === 'payable'
        ? `Pagar a ${l.personName}${l.note ? ` (${l.note})` : ''}`
        : `Cobrar a ${l.personName}${l.note ? ` (${l.note})` : ''}`;
      alerts.push({
        source: 'loan',
        id: l.id,
        type: l.direction === 'payable' ? 'pay' : 'collect',
        title: label,
        dueDate: l.dueDate,
        overdue: l.dueDate < refDate,
        dueToday: l.dueDate === refDate,
        amount: round2(l.remainingAccount || 0),
        currency: l.currency || 'USD'
      });
    }
  }

  alerts.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  return alerts;
}

function buildSmartAdviceText(state, referenceDate = null) {
  const refDate = referenceDate || todayISO();
  const summary = getFinancialSummary(state, refDate);
  const proj = getFinancialProjection(state, refDate);
  const f = formatMoneyVE;
  const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
  const lines = ['💡 *Diagnóstico Rápido y Consejos*'];

  if (summary.commitmentShortfallUsd > 0) {
    lines.push(`⚠️ Hoy tienes *$${f(summary.totalLiquidUsdEquivalent)}* líquidos, pero tus compromisos superan eso por *$${f(summary.commitmentShortfallUsd)}*. Prioriza cubrir cuotas próximas antes de gastar extra.`);
  } else {
    lines.push(`✅ Tienes *$${f(summary.realAvailableUsd)}* libres reales cubriendo tus compromisos actuales.`);
  }

  if (summary.receivablesUsd > 0) {
    lines.push(`🤝 Tienes *~$${f(summary.receivablesUsd)}* por cobrar (${summary.openReceivables.length} registro(s)). Cobra eso para sumar liquidez sin endeudarte.`);
  }
  if (summary.payablesUsd > 0) {
    lines.push(`🔴 Debes *~$${f(summary.payablesUsd)}* en préstamos personales (${summary.openPayables.length}). Aparta para saldarlo en fecha.`);
  }
  if (summary.chpa && (summary.chpa.totalInvestedUsd > 0 || summary.chpa.netProfitUsd > 0)) {
    if (summary.chpa.capitalInvestedPendingUsd > 0) {
      lines.push(`💼 *${bizName}:* falta recuperar *$${f(summary.chpa.capitalInvestedPendingUsd)}* de capital antes de ver ganancia neta.`);
    } else {
      lines.push(`💼 *${bizName}:* capital 100% recuperado · Ganancia neta: *$${f(summary.chpa.netProfitUsd)}*.`);
    }
  }
  if (proj.casheaDueNext30DaysUsd > 0) {
    lines.push(`🧾 Cuotas próximas (30 días): *$${f(proj.casheaDueNext30DaysUsd)}*.`);
  }
  const alerts = summary.dueAlerts || [];
  if (alerts.length > 0) {
    lines.push(`⏰ Tienes *${alerts.length}* alerta(s) de cobro/pago vencida(s) o para hoy/mañana.`);
  }
  if (lines.length === 2 && summary.totalLiquidUsdEquivalent === 0) {
    lines.push('📌 Empieza fijando el saldo real de tus cuentas y tu tasa BCV para darte recomendaciones exactas.');
  }
  return lines.join('\n');
}

function getFinancialSummary(state, referenceDate = null) {
  const normalized = normalizeLedger(state);
  const refDate = referenceDate || todayISO();
  const currentMonth = refDate.slice(0, 7);
  state = normalized;
  const rate = Number(state.bcvRate) > 0 ? round2(state.bcvRate) : 0;
  const parallelRate = Number(state.parallelRate) > 0 ? round2(state.parallelRate) : 0;

  let totalUsdCash = 0;
  let totalBs = 0;
  let totalLiquidUsdEquivalent = 0;
  let totalLiquidUsdParallelEquivalent = 0;

  const accountsBreakdown = (state.accounts || []).map(acc => {
    const bal = round2(acc.balance);
    let eqUsd = 0;
    let eqUsdParallel = 0;
    if (acc.currency === 'USD') {
      totalUsdCash = round2(totalUsdCash + bal);
      eqUsd = bal;
      eqUsdParallel = parallelRate > 0 ? bal : 0;
    } else {
      totalBs = round2(totalBs + bal);
      eqUsd = rate > 0 ? round2(bal / rate) : 0;
      eqUsdParallel = parallelRate > 0 ? round2(bal / parallelRate) : 0;
    }
    totalLiquidUsdEquivalent = round2(totalLiquidUsdEquivalent + eqUsd);
    if (parallelRate > 0) {
      totalLiquidUsdParallelEquivalent = round2(totalLiquidUsdParallelEquivalent + eqUsdParallel);
    }
    return {
      id: acc.id,
      name: acc.name,
      currency: acc.currency,
      balance: bal,
      equivalentUsd: eqUsd,
      equivalentUsdParallel: eqUsdParallel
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
          provider: debt.provider || 'Cashea',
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
  const openReceivables = openLoans.filter(l => l.direction !== 'payable');
  const openPayables = openLoans.filter(l => l.direction === 'payable');
  let receivablesUsd = 0;
  for (const loan of openReceivables) {
    if (loan.currency === 'USD') {
      receivablesUsd = round2(receivablesUsd + loan.remainingAccount);
    } else if (rate > 0) {
      receivablesUsd = round2(receivablesUsd + (loan.remainingAccount / rate));
    }
  }
  let payablesUsd = 0;
  for (const loan of openPayables) {
    if (loan.currency === 'USD') {
      payablesUsd = round2(payablesUsd + loan.remainingAccount);
    } else if (rate > 0) {
      payablesUsd = round2(payablesUsd + (loan.remainingAccount / rate));
    }
  }

  const goalsSavedUsd = round2(
    (state.goals || []).filter(g => g.status === 'active').reduce((s, g) => s + g.savedUsd, 0)
  );

  const houseReservedUsd = round2(state.houseReservedUsd || 0);
  const committedUsd = round2(casheaPendingUsd + plannedPendingUsd + houseReservedUsd + goalsSavedUsd);
  const totalCommittedWithPayables = round2(committedUsd + payablesUsd);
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
  const realAvailableUsd = round2(Math.max(0, totalLiquidUsdEquivalent - totalCommittedWithPayables));
  const commitmentShortfallUsd = round2(Math.max(0, totalCommittedWithPayables - totalLiquidUsdEquivalent));
  const afterFixedThisMonthUsd = round2(realAvailableUsd - fixedPendingThisMonthUsd);
  const pendingReminders = (state.reminders || []).filter(r => r.status === 'pending')
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  const dueAlerts = getDueAlerts(state, refDate);
  const products = (normalized.products || []).map(p => ({
    ...p,
    costBs: rate > 0 ? round2(p.costUsd * rate) : 0,
    priceBs: rate > 0 ? round2(p.priceUsd * rate) : 0,
    marginUsd: p.kind === 'sale' && p.priceUsd > 0 ? round2(p.priceUsd - p.costUsd) : 0,
    marginPct: p.kind === 'sale' && p.costUsd > 0 && p.priceUsd > 0
      ? round2(((p.priceUsd - p.costUsd) / p.costUsd) * 100)
      : 0,
    isLowStock: p.stock <= p.minStock,
    stockValueCostUsd: round2(p.stock * p.costUsd),
    stockValueSaleUsd: p.kind === 'sale' ? round2(p.stock * p.priceUsd) : 0
  }));
  const inventoryCostUsd = round2(products.reduce((s, p) => s + p.stockValueCostUsd, 0));
  const inventoryRetailUsd = round2(products.reduce((s, p) => s + p.stockValueSaleUsd, 0));
  const lowStockCount = products.filter(p => p.isLowStock).length;

  return {
    bcvRate: rate,
    bcvUpdatedAt: state.bcvUpdatedAt,
    parallelRate,
    parallelUpdatedAt: state.parallelUpdatedAt || null,
    parallelSource: state.parallelSource || null,
    accounts: accountsBreakdown,
    totalUsdCash,
    totalBs,
    totalLiquidUsdEquivalent,
    totalLiquidUsdParallelEquivalent,
    casheaPendingUsd,
    casheaPendingBs: rate > 0 ? round2(casheaPendingUsd * rate) : 0,
    pendingInstallments,
    plannedPendingUsd,
    pendingPlannedExpenses: pendingPlanned,
    houseReservedUsd,
    goalsSavedUsd,
    committedUsd,
    payablesUsd,
    realAvailableUsd,
    commitmentShortfallUsd,
    fixedMonthlyTotalUsd,
    fixedPendingThisMonthUsd,
    fixedExpensesStatus,
    afterFixedThisMonthUsd,
    currentMonth,
    receivablesUsd,
    openLoans,
    openReceivables,
    openPayables,
    reminders: pendingReminders,
    botPreferences: cloneState(state.botPreferences),
    dueAlerts,
    categories: cloneState(state.categories),
    paySchedule: cloneState(state.paySchedule),
    planningConfig: cloneState(state.planningConfig),
    modulesConfig: cloneState(state.modulesConfig),
    pagoMovilConfig: cloneState(state.pagoMovilConfig),
    businessConfig: cloneState(state.businessConfig),
    products,
    inventoryCostUsd,
    inventoryRetailUsd,
    lowStockCount,
    chpa: {
      ...cloneState(state.chpa),
      inventoryCostUsd,
      inventoryRetailUsd,
      totalProductsCount: products.length,
      lowStockCount
    }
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
    'cashea_payment',
    'transfer_out',
    'transfer_in'
  ]);

  if (!reversibleTypes.has(tx.type)) {
    const err = new Error(
      'Este movimiento pertenece a un Préstamo con historial propio; no se puede borrar directo para evitar descuadres.'
    );
    err.code = 'REVERT_NOT_SUPPORTED';
    throw err;
  }

  const account = findAccount(next, tx.accountId);
  let totalDelta = -Number(tx.amountAccount || 0);
  const linkedFeeId = tx.type === 'expense' && tx.meta && tx.meta.feeTxId ? tx.meta.feeTxId : null;
  const linkedFeeTx = linkedFeeId
    ? next.transactions.find(t => t.id === linkedFeeId && t.accountId === tx.accountId)
    : null;
  if (linkedFeeTx) {
    totalDelta = round2(totalDelta - Number(linkedFeeTx.amountAccount || 0));
  }

  const reversedBalance = round2(account.balance + totalDelta);
  if (reversedBalance < 0) {
    const err = new Error(
      `No se puede anular este movimiento porque ${account.name} quedaría con saldo negativo (${reversedBalance} ${account.currency}).`
    );
    err.code = 'INSUFFICIENT_FUNDS';
    throw err;
  }

  let peerTransferTx = null;
  let peerTransferAccount = null;
  let peerReversedBalance = 0;
  if ((tx.type === 'transfer_out' || tx.type === 'transfer_in') && tx.meta && tx.meta.peerTxId) {
    peerTransferTx = next.transactions.find(t => t.id === tx.meta.peerTxId);
    if (peerTransferTx) {
      peerTransferAccount = findAccount(next, peerTransferTx.accountId);
      peerReversedBalance = round2(peerTransferAccount.balance - Number(peerTransferTx.amountAccount || 0));
      if (peerReversedBalance < 0) {
        const err = new Error(
          `No se puede anular este traspaso porque ${peerTransferAccount.name} quedaría con saldo negativo (${peerReversedBalance} ${peerTransferAccount.currency}).`
        );
        err.code = 'INSUFFICIENT_FUNDS';
        throw err;
      }
    }
  }

  account.balance = reversedBalance;
  if (peerTransferAccount) {
    peerTransferAccount.balance = peerReversedBalance;
  }

  if (tx.type === 'cashea_payment') {
    revertCasheaInstallmentFromTx(next, tx);
  }

  if (tx.type === 'expense' && tx.meta && tx.meta.houseDeductedUsd > 0) {
    next.houseReservedUsd = round2(next.houseReservedUsd + tx.meta.houseDeductedUsd);
  }

  if (tx.type === 'expense' && tx.meta && tx.meta.parentTxId) {
    const parentTx = next.transactions.find(t => t.id === tx.meta.parentTxId);
    if (parentTx && parentTx.meta) {
      parentTx.meta.feeTxId = null;
      parentTx.meta.feeBs = 0;
    }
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
      const sold = Number(tx.meta.stockUnitsSold) || 0;
      if (sold > 0) {
        next.chpa.stockUnits = round2(next.chpa.stockUnits + sold);
      }
      if (tx.meta.productId && Number(tx.meta.quantitySold) > 0) {
        const prod = next.products.find(p => p.id === tx.meta.productId);
        if (prod) prod.stock = round2(prod.stock + Number(tx.meta.quantitySold));
      }
    }
  }

  if (tx.type === 'chpa_investment') {
    next.chpa.capitalInvestedPendingUsd = round2(Math.max(0, next.chpa.capitalInvestedPendingUsd - tx.amountUsd));
    next.chpa.totalInvestedUsd = round2(Math.max(0, next.chpa.totalInvestedUsd - tx.amountUsd));
    const units = tx.meta && Number(tx.meta.stockUnitsAdded) > 0 ? tx.meta.stockUnitsAdded : 0;
    if (units > 0) {
      next.chpa.stockUnits = Math.max(0, round2(next.chpa.stockUnits - units));
    }
    if (tx.meta && tx.meta.productId && units > 0) {
      const prod = next.products.find(p => p.id === tx.meta.productId);
      if (prod) prod.stock = Math.max(0, round2(prod.stock - units));
    }
  }

  next.transactions.splice(idx, 1);
  if (linkedFeeTx) {
    const feeIdx = next.transactions.findIndex(t => t.id === linkedFeeTx.id);
    if (feeIdx !== -1) next.transactions.splice(feeIdx, 1);
  }
  if (peerTransferTx) {
    const peerIdx = next.transactions.findIndex(t => t.id === peerTransferTx.id);
    if (peerIdx !== -1) next.transactions.splice(peerIdx, 1);
  }
  return next;
}

/**
 * Calcula las series deterministas para los gráficos visuales del Dashboard:
 * 1) Gastos por día del mes actual
 * 2) Distribución por categoría del mes actual
 * 3) Comparativa Ingresos vs Gastos de los últimos 6 meses
 */
function getDashboardCharts(state, referenceDate = null) {
  const normalized = normalizeLedger(state);
  const refDate = referenceDate || todayISO();
  const currentMonth = refDate.slice(0, 7);
  const [yNum, mNum, dNum] = refDate.split('-').map(Number);

  // Semana actual: Lunes (0) .. Domingo (6)
  const refUtc = new Date(Date.UTC(yNum, mNum - 1, dNum));
  const dayOfWeek = (refUtc.getUTCDay() + 6) % 7; // Lun=0 .. Dom=6
  const weekStartDate = addDaysISO(refDate, -dayOfWeek);
  const weekEndDate = addDaysISO(weekStartDate, 6);
  const weekDayNames = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const weekMap = new Map();
  for (let i = 0; i < 7; i++) {
    const dtStr = addDaysISO(weekStartDate, i);
    weekMap.set(dtStr, {
      dayLabel: weekDayNames[i],
      date: dtStr,
      amountUsd: 0,
      amountBs: 0,
      count: 0
    });
  }

  const expenseTypes = new Set(['expense', 'cashea_payment', 'cashea_downpayment', 'reconcile_loss']);
  const incomeTypes = new Set(['income', 'chpa_income']);

  const dailyMap = new Map();
  const categoryMap = new Map();
  const monthMap = new Map();

  for (let i = 5; i >= 0; i--) {
    const dt = new Date(Date.UTC(yNum, mNum - 1 - i, 1));
    const mk = dt.toISOString().slice(0, 7);
    monthMap.set(mk, { month: mk, incomeUsd: 0, expenseUsd: 0 });
  }

  let totalMonthExpenseUsd = 0;
  let weeklyTotalExpenseUsd = 0;
  let weeklyTotalIncomeUsd = 0;
  let weeklyTxCount = 0;

  for (const tx of normalized.transactions || []) {
    const dateStr = String(tx.date || '');
    const mk = dateStr.slice(0, 7);
    const usd = round2(Number(tx.amountUsd) || 0);
    const bs = round2(Number(tx.amountBs) || 0);
    const inWeek = dateStr >= weekStartDate && dateStr <= weekEndDate;

    if (incomeTypes.has(tx.type)) {
      if (monthMap.has(mk)) {
        const m = monthMap.get(mk);
        m.incomeUsd = round2(m.incomeUsd + usd);
      }
      if (inWeek) {
        weeklyTotalIncomeUsd = round2(weeklyTotalIncomeUsd + usd);
        weeklyTxCount += 1;
      }
    }

    if (expenseTypes.has(tx.type)) {
      if (monthMap.has(mk)) {
        const m = monthMap.get(mk);
        m.expenseUsd = round2(m.expenseUsd + usd);
      }
      if (inWeek && weekMap.has(dateStr)) {
        const w = weekMap.get(dateStr);
        w.amountUsd = round2(w.amountUsd + usd);
        w.amountBs = round2(w.amountBs + bs);
        w.count += 1;
        weeklyTotalExpenseUsd = round2(weeklyTotalExpenseUsd + usd);
        weeklyTxCount += 1;
      }
      if (mk === currentMonth && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        totalMonthExpenseUsd = round2(totalMonthExpenseUsd + usd);

        const dayNum = parseInt(dateStr.slice(8, 10), 10);
        const dayEntry = dailyMap.get(dateStr) || { day: dayNum, date: dateStr, amountUsd: 0, amountBs: 0 };
        dayEntry.amountUsd = round2(dayEntry.amountUsd + usd);
        dayEntry.amountBs = round2(dayEntry.amountBs + bs);
        dailyMap.set(dateStr, dayEntry);

        const cat = tx.category || 'Gastos discrecionales';
        const catEntry = categoryMap.get(cat) || { category: cat, amountUsd: 0, amountBs: 0 };
        catEntry.amountUsd = round2(catEntry.amountUsd + usd);
        catEntry.amountBs = round2(catEntry.amountBs + bs);
        categoryMap.set(cat, catEntry);
      }
    }
  }

  const weeklyExpenses = Array.from(weekMap.values());
  const dailyExpenses = Array.from(dailyMap.values()).sort((a, b) => a.day - b.day);
  const categoryBreakdown = Array.from(categoryMap.values())
    .sort((a, b) => b.amountUsd - a.amountUsd)
    .map(c => ({
      ...c,
      percentage: totalMonthExpenseUsd > 0 ? Math.round((c.amountUsd / totalMonthExpenseUsd) * 1000) / 10 : 0
    }));

  const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const monthlyComparison = Array.from(monthMap.values()).map(m => {
    const mm = parseInt(m.month.slice(5, 7), 10);
    return {
      month: m.month,
      label: `${monthNames[mm - 1] || m.month} ${m.month.slice(2, 4)}`,
      incomeUsd: m.incomeUsd,
      expenseUsd: m.expenseUsd,
      netUsd: round2(m.incomeUsd - m.expenseUsd)
    };
  });

  return {
    currentMonth,
    totalMonthExpenseUsd,
    weekStartDate,
    weekEndDate,
    weeklyTotalExpenseUsd,
    weeklyTotalIncomeUsd,
    weeklyTxCount,
    weeklyExpenses,
    dailyExpenses,
    categoryBreakdown,
    monthlyComparison
  };
}

module.exports = {
  BANK_FEE_CATEGORY,
  DEFAULT_PAGO_MOVIL_CONFIG,
  CATEGORIES,
  STARTER_CATEGORIES,
  DEFAULT_PAY_SCHEDULE,
  round2,
  formatMoneyVE,
  parseMoney,
  createDefaultLedger,
  normalizeLedger,
  setBcvRate,
  setParallelRate,
  setBusinessConfig,
  addAccount,
  renameAccount,
  removeAccount,
  addCategory,
  renameCategory,
  removeCategory,
  setPlanningConfig,
  addPayScheduleItem,
  removePayScheduleItem,
  setModulesConfig,
  applyPackageConstraints,
  setPagoMovilConfig,
  calculatePagoMovilFee,
  setAccountInitialBalance,
  reconcileAccount,
  transferBetweenAccounts,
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
  upsertBusinessProduct,
  deleteBusinessProduct,
  recordBusinessSale,
  recordLoan,
  recordLoanRepayment,
  addReminder,
  completeReminder,
  removeReminder,
  setBotPreferences,
  getDueAlerts,
  buildSmartAdviceText,
  addSavingsGoal,
  contributeToGoal,
  getFinancialSummary,
  getFinancialProjection,
  getDashboardCharts
};
