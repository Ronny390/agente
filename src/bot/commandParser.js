const engine = require('../core/financeEngine');

const ACCOUNT_ALIASES = {
  efectivo: 'efectivo_usd',
  usd: 'efectivo_usd',
  dolar: 'efectivo_usd',
  dolares: 'efectivo_usd',
  bdv: 'bdv_bs',
  venezuela: 'bdv_bs',
  banesco: 'banesco_bs',
  mercantil: 'mercantil_bs',
  binance: 'binance_usd',
  usdt: 'binance_usd'
};

function normalizeToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function resolveAccountAlias(token, accounts = null) {
  if (!token) return null;
  const raw = String(token).toLowerCase().trim();
  const norm = normalizeToken(raw);

  if (Array.isArray(accounts) && accounts.length > 0) {
    const exactId = accounts.find(a => String(a.id || '').toLowerCase() === raw);
    if (exactId) return exactId.id;

    const exactName = accounts.find(a => normalizeToken(a.name) === norm);
    if (exactName) return exactName.id;

    const mappedId = ACCOUNT_ALIASES[raw];
    if (mappedId && accounts.some(a => a.id === mappedId)) {
      return mappedId;
    }

    if (norm.length >= 2) {
      const wordMatches = accounts.filter(a => normalizeToken(a.name).split(' ').includes(norm));
      if (wordMatches.length === 1) return wordMatches[0].id;

      const partialMatches = accounts.filter(a => normalizeToken(a.name).includes(norm));
      if (partialMatches.length === 1) return partialMatches[0].id;
    }
    return null;
  }

  return ACCOUNT_ALIASES[raw] || null;
}

function formatAccountsHint(accounts) {
  if (!Array.isArray(accounts) || accounts.length === 0) {
    return 'efectivo, bdv, banesco, mercantil, binance';
  }
  return accounts.map(a => a.name).join(', ');
}

function formatSummaryText(summary) {
  const f = engine.formatMoneyVE;
  const parTxt = summary.parallelRate > 0 ? ` | Paralelo: ${f(summary.parallelRate)} Bs/$` : '';
  const lines = [
    `📊 *Resumen Financiero* (BCV: ${summary.bcvRate > 0 ? `${f(summary.bcvRate)} Bs/$` : 'Sin definir'}${parTxt})`,
    '',
    '*Cuentas:*'
  ];

  for (const acc of summary.accounts) {
    let eq = '';
    if (acc.currency === 'Bs' && summary.bcvRate > 0) {
      const parEq = summary.parallelRate > 0 && acc.equivalentUsdParallel > 0
        ? ` / ~$${f(acc.equivalentUsdParallel)} paral.`
        : '';
      eq = ` (~$${f(acc.equivalentUsd)}${parEq})`;
    }
    lines.push(`• ${acc.name}: ${f(acc.balance)} ${acc.currency}${eq}`);
  }

  lines.push('');
  const totalPar = summary.parallelRate > 0 && summary.totalLiquidUsdParallelEquivalent > 0
    ? ` (Paralelo: ~$${f(summary.totalLiquidUsdParallelEquivalent)})`
    : '';
  lines.push(`💵 Total líquido equivalente: $${f(summary.totalLiquidUsdEquivalent)}${totalPar}`);
  lines.push(`🧾 Deuda Cashea pendiente: $${f(summary.casheaPendingUsd)}`);
  lines.push(`🛠️ Gastos planificados pendientes: $${f(summary.plannedPendingUsd)}`);
  lines.push(`🏠 Reservado Casa: $${f(summary.houseReservedUsd)}`);
  lines.push(`✅ *Disponible libre real:* $${f(summary.realAvailableUsd)}`);
  if (summary.fixedMonthlyTotalUsd > 0) {
    lines.push(`📅 Gastos fijos pendientes este mes: $${f(summary.fixedPendingThisMonthUsd)} (de $${f(summary.fixedMonthlyTotalUsd)}/mes)`);
    lines.push(`🧮 Libre tras fijos del mes: $${f(summary.afterFixedThisMonthUsd)}`);
  }
  lines.push('');
  lines.push(`🤝 Te deben (préstamos): ~$${f(summary.receivablesUsd)}`);
  const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
  lines.push(`💼 Capital en ${bizName} por recuperar: $${f(summary.chpa.capitalInvestedPendingUsd)} | Ganancia: $${f(summary.chpa.netProfitUsd)}`);

  return lines.join('\n');
}

function parseAmountToken(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  const isBs = clean.endsWith('BS');
  const isUsd = clean.endsWith('$') || clean.endsWith('USD');
  const numStr = clean.replace(/(BS|USD|\$)$/g, '');
  const amount = engine.parseMoney(numStr);
  return {
    amount,
    inputCurrency: isBs ? 'Bs' : (isUsd ? 'USD' : null)
  };
}

function guessCategory(text) {
  const t = String(text || '').toLowerCase();
  if (/(gasolina|caucho|moto|aceite|balanceo|taller)/.test(t)) return 'Moto / Gasolina';
  if (/(casa|mercado|luz|agua|internet|alquiler)/.test(t)) return 'Casa';
  if (/(jugo|caramelo|chucheria|chucher[ií]a|refresco|helado|dulce)/.test(t)) return 'Otros / Antojos';
  if (/(comida|almuerzo|cena|desayuno|pan|cafe|café)/.test(t)) return 'Comida';
  if (/(farmacia|medico|médico|medicina|salud)/.test(t)) return 'Salud / Imprevistos';
  if (/(nube|servidor|claude|gemini|hosting|suscripci)/.test(t)) return 'Suscripciones / Cloud';
  return 'Personal / Salidas';
}

function handleNaturalQuery(state, text) {
  const lower = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const summary = engine.getFinancialSummary(state);

  if (/(ayuda|comandos|que puedes hacer)/.test(lower)) {
    return {
      state,
      reply: [
        '📌 *Comandos rápidos*',
        '',
        '• `/saldo` — Ver cuentas y disponible real',
        '• `/dashboard` — Abrir el panel web',
        '• `/proyeccion` — Ver meta mensual y gastos fijos',
        '• `/bcv` — Actualizar tasa BCV en vivo',
        '• `/tasa monto` — Actualizar tasa BCV',
        '• `/paralelo [monto|0]` — Fijar o quitar tasa paralela',
        '• `/gasto monto cuenta motivo` — Registrar gasto',
        '• `/ingreso monto cuenta motivo` — Registrar ingreso',
        '• `/negocio monto cuenta motivo` — Invertir en tu emprendimiento',
        '• `/preste monto cuenta persona` — Registrar préstamo',
        '',
        `Cuentas disponibles: ${formatAccountsHint(summary.accounts)}`,
        `Consultas: "cuanto tengo", "cashea", "${(summary.businessConfig && summary.businessConfig.name) || 'emprendimiento'}", "quien me debe"`
      ].join('\n')
    };
  }

  if (/\d/.test(lower) || /(agregar|registrar|nueva compra|pagaron|cobre|gaste|compre|pague|deposite|transferi|recibi|preste|inverti|ahorrar|guardar|meta|financiamiento|proyeccion|consejo|recomiendas|me alcanza|apartar|cuanto tengo que|gasto fijo|fijos)/.test(lower)) {
    return null;
  }

  if (/(cashea|cuota|debo|deuda)/.test(lower)) {
    if (summary.pendingInstallments.length === 0) {
      return { state, reply: '✅ No tienes cuotas de Cashea pendientes.' };
    }
    const list = summary.pendingInstallments
      .slice(0, 6)
      .map(q => `• ${q.dueDate}: ${q.debtDescription} (#${q.number}) → $${engine.formatMoneyVE(q.amountUsd)}`)
      .join('\n');
    return {
      state,
      reply: `🧾 Deuda Cashea pendiente: $${engine.formatMoneyVE(summary.casheaPendingUsd)} (${engine.formatMoneyVE(summary.casheaPendingBs)} Bs).\n${list}`
    };
  }

  if (/(emprendimiento|negocio|cachapa|chpa|jojoto|ganancia)/.test(lower)) {
    const biz = summary.businessConfig || { name: 'Emprendimiento', unitLabel: 'unidades' };
    return {
      state,
      reply: `💼 ${biz.name} → Capital por recuperar: $${engine.formatMoneyVE(summary.chpa.capitalInvestedPendingUsd)} | Ganancia neta: $${engine.formatMoneyVE(summary.chpa.netProfitUsd)} | Stock: ${summary.chpa.stockUnits} ${biz.unitLabel}`
    };
  }

  if (/(quien me debe|prestamo|cobrar)/.test(lower)) {
    if (summary.openLoans.length === 0) {
      return { state, reply: '🤝 Nadie te debe dinero en este momento.' };
    }
    const list = summary.openLoans
      .map(l => `• ${l.personName}: ${engine.formatMoneyVE(l.remainingAccount)} ${l.currency}`)
      .join('\n');
    return { state, reply: `🤝 Cuentas por cobrar (~$${engine.formatMoneyVE(summary.receivablesUsd)}):\n${list}` };
  }

  if (/(saldo|cuanto tengo|disponible|resumen|libre)/.test(lower)) {
    return { state, reply: formatSummaryText(summary) };
  }

  return null;
}

/**
 * Procesa comandos rápidos estilo Telegram y consultas directas contra el motor determinista.
 */
function handleBotCommand(state, rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { state, reply: 'Escribe una pregunta (ej. "cuanto tengo") o un comando (/ayuda).' };
  }

  if (!text.startsWith('/')) {
    const natural = handleNaturalQuery(state, text);
    if (natural) return natural;
    return {
      state,
      matched: false,
      reply: 'Para registrar movimientos usa / (ej: `/gasto 500bs bdv motivo`). Para consultar escribe "cuanto tengo", "cashea", "cachapa" o /ayuda.'
    };
  }

  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === '/start') {
    const bizName = (state.businessConfig && state.businessConfig.name) || 'Emprendimiento';
    return {
      state,
      reply: [
        '👋 *Asistente Financiero ($ / Bs)*',
        '',
        'Pregúntame directo:',
        '• ¿Cuánto tengo?',
        '• ¿Cómo va Cashea?',
        `• ¿Cómo va ${bizName}?`,
        '• ¿Quién me debe?',
        '',
        'O escribe /ayuda para ver los comandos.'
      ].join('\n')
    };
  }

  if (cmd === '/ayuda' || cmd === '/help' || cmd === '/comandos') {
    return handleNaturalQuery(state, 'ayuda');
  }

  if (cmd === '/saldo') {
    return { state, reply: formatSummaryText(engine.getFinancialSummary(state)) };
  }

  if (cmd === '/tasa') {
    const rate = engine.parseMoney(parts[1]);
    const next = engine.setBcvRate(state, rate, 'telegram_manual');
    return { state: next, reply: `✅ Tasa BCV actualizada a ${engine.formatMoneyVE(next.bcvRate)} Bs/$.` };
  }

  if (cmd === '/paralelo') {
    const raw = parts[1];
    const next = engine.setParallelRate(state, raw, 'telegram_manual');
    if (next.parallelRate <= 0) {
      return { state: next, reply: 'ℹ️ Tasa paralela desactivada.' };
    }
    return { state: next, reply: `✅ Tasa paralela actualizada a ${engine.formatMoneyVE(next.parallelRate)} Bs/$.` };
  }

  if (cmd === '/gasto') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2], state.accounts);
    if (!accountId) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const desc = parts.slice(3).join(' ').trim() || 'Gasto rápido';
    const next = engine.recordExpense(state, {
      accountId,
      amount,
      inputCurrency: inputCurrency || undefined,
      category: guessCategory(desc),
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `✅ Gasto registrado: ${desc}.\nDisponible libre real ahora: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
    };
  }

  if (cmd === '/ingreso') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2], state.accounts);
    if (!accountId) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const maybeSchedule = parts[3] && parts[3].startsWith('tramo_') ? parts[3] : null;
    const descParts = maybeSchedule ? parts.slice(4) : parts.slice(3);
    const desc = descParts.join(' ').trim() || 'Ingreso registrado';
    const next = engine.recordIncome(state, {
      accountId,
      amount,
      inputCurrency: inputCurrency || undefined,
      payScheduleId: maybeSchedule,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `✅ Ingreso registrado (${desc}).\nDisponible libre real: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
    };
  }

  if (cmd === '/negocio' || cmd === '/emprendimiento' || cmd === '/cachapa' || cmd === '/chpa') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2], state.accounts);
    if (!accountId) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const bizName = (state.businessConfig && state.businessConfig.name) || 'Emprendimiento';
    const desc = parts.slice(3).join(' ').trim() || `Inversión capital ${bizName}`;
    const next = engine.recordChpaInvestment(state, {
      accountId,
      amount,
      inputCurrency: inputCurrency || undefined,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `💼 Capital invertido en ${bizName} registrado.\nCapital pendiente por recuperar: $${engine.formatMoneyVE(summary.chpa.capitalInvestedPendingUsd)}.`
    };
  }

  if (cmd === '/preste') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2], state.accounts);
    const personName = parts.slice(3).join(' ').trim();
    if (!accountId || !personName) {
      return { state, reply: `Uso: /preste 10$ efectivo NombrePersona (Cuentas: ${formatAccountsHint(state.accounts)})` };
    }
    const next = engine.recordLoan(state, {
      personName,
      accountId,
      amount,
      inputCurrency: inputCurrency || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `🤝 Préstamo registrado a ${personName}.\nTotal por cobrar: ~$${engine.formatMoneyVE(summary.receivablesUsd)}.`
    };
  }

  return {
    state,
    reply: 'No reconocí ese comando aún. Usa /ayuda para ver los formatos soportados (en la fase nube aquí se conecta Gemini para entender frases libres).'
  };
}

module.exports = {
  handleBotCommand,
  formatSummaryText
};
