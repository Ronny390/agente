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

const STOPWORDS = new Set([
  'a', 'al', 'con', 'de', 'del', 'el', 'en', 'hacia', 'la', 'las', 'lo', 'los',
  'me', 'mi', 'para', 'por', 'se', 'su', 'te', 'tu', 'un', 'una', 'y'
]);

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
  if (!norm || STOPWORDS.has(norm)) return null;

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

function formatSummaryText(summary, projection = null) {
  const f = engine.formatMoneyVE;
  const parTxt = summary.parallelRate > 0 ? ` | Paralelo: ${f(summary.parallelRate)} Bs/$` : '';
  const lines = [
    `📊 *Resumen Financiero — Billetera $ / Bs* (BCV: ${summary.bcvRate > 0 ? `${f(summary.bcvRate)} Bs/$` : 'Sin definir'}${parTxt})`,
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
  lines.push(`💵 Liquidez total equivalente: $${f(summary.totalLiquidUsdEquivalent)}${totalPar}`);
  if (projection) {
    const netPeriod = engine.round2(projection.incomeThisMonthUsd - projection.expensesThisMonthUsd);
    const periodLabel = netPeriod >= 0 ? 'Excedente del período' : 'Déficit del período';
    lines.push(`📥 Ingresos totales (${projection.currentMonth}): $${f(projection.incomeThisMonthUsd)}`);
    lines.push(`📤 Egresos totales (${projection.currentMonth}): $${f(projection.expensesThisMonthUsd)} (${periodLabel}: $${f(Math.abs(netPeriod))})`);
  }
  const commitmentsTotal = engine.round2(
    summary.casheaPendingUsd + summary.plannedPendingUsd + summary.houseReservedUsd + (summary.fixedPendingThisMonthUsd || 0)
  );
  lines.push(`🧾 Obligaciones por pagar (Cashea): $${f(summary.casheaPendingUsd)}`);
  lines.push(`📌 Compromisos pendientes: $${f(commitmentsTotal)} (Plan: $${f(summary.plannedPendingUsd)} | Reserva: $${f(summary.houseReservedUsd)}${summary.fixedPendingThisMonthUsd > 0 ? ` | Fijos: $${f(summary.fixedPendingThisMonthUsd)}` : ''})`);
  lines.push(`🎯 Fondo de reserva / Metas: $${f(summary.goalsSavedUsd)}`);
  lines.push(`✅ *Saldo disponible:* $${f(summary.realAvailableUsd)}`);
  if (summary.fixedMonthlyTotalUsd > 0) {
    lines.push(`📅 Compromisos fijos mensuales: $${f(summary.fixedPendingThisMonthUsd)} pend. (de $${f(summary.fixedMonthlyTotalUsd)}/mes)`);
  }
  lines.push('');
  lines.push(`🤝 Cuentas por cobrar: ~$${f(summary.receivablesUsd)}`);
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
  if (/(gasolina|caucho|moto|aceite|balanceo|taller|repuesto|uber|pasaje)/.test(t)) return 'Moto / Gasolina';
  if (/(casa|mercado|luz|agua|internet|alquiler|condominio|gas)/.test(t)) return 'Casa';
  if (/(jugo|caramelo|chucheria|chucher[ií]a|refresco|helado|dulce|cafe|caf[eé]|snack|delivery|antojo)/.test(t)) return 'Gastos discrecionales';
  if (/(comida|almuerzo|cena|desayuno|pan|harina|pollo|carne|arepa)/.test(t)) return 'Comida';
  if (/(farmacia|medico|médico|medicina|salud|consulta|examen)/.test(t)) return 'Salud / Imprevistos';
  if (/(nube|servidor|claude|gemini|hosting|suscripci|netflix|spotify)/.test(t)) return 'Suscripciones / Cloud';
  return 'Personal / Salidas';
}

function extractAmountAndAccount(tokens, accounts) {
  if (!Array.isArray(tokens) || tokens.length < 2) return null;
  let tok0 = tokens[0];
  let idxAfterAmt = 1;
  let parsed = parseAmountToken(tok0);
  if (!parsed.inputCurrency && tokens[1]) {
    const unit = String(tokens[1]).toLowerCase();
    if (unit === 'bs' || unit === 'bolivares' || unit === 'bolívar' || unit === 'bolivar') {
      parsed = { amount: engine.parseMoney(tok0), inputCurrency: 'Bs' };
      idxAfterAmt = 2;
    } else if (unit === '$' || unit === 'usd' || unit === 'dolar' || unit === 'dolares' || unit === 'dólar' || unit === 'dólares') {
      parsed = { amount: engine.parseMoney(tok0), inputCurrency: 'USD' };
      idxAfterAmt = 2;
    }
  }
  if (!(parsed.amount > 0)) return null;

  let accIdx = idxAfterAmt;
  while (accIdx < tokens.length && STOPWORDS.has(normalizeToken(tokens[accIdx]))) {
    accIdx += 1;
  }
  if (accIdx >= tokens.length) return null;

  let accountId = resolveAccountAlias(tokens[accIdx], accounts);
  let nextIdx = accIdx + 1;
  if (!accountId && accIdx + 1 < tokens.length) {
    accountId = resolveAccountAlias(`${tokens[accIdx]} ${tokens[accIdx + 1]}`, accounts);
    if (accountId) nextIdx = accIdx + 2;
  }
  if (!accountId) return null;

  return {
    amount: parsed.amount,
    inputCurrency: parsed.inputCurrency,
    accountId,
    restTokens: tokens.slice(nextIdx)
  };
}

function handleNaturalQuery(state, text) {
  const lower = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const summary = engine.getFinancialSummary(state);
  const projection = engine.getFinancialProjection(state);
  const f = engine.formatMoneyVE;

  if (/(ayuda|comandos|que puedes hacer|menu)/.test(lower)) {
    return {
      state,
      reply: [
        '📌 *Comandos rápidos (sin necesidad de IA)*',
        '',
        'Puedes escribir directo sin `/` indicando cuenta:',
        '• `gaste 500bs bdv almuerzo` o `/gasto 500bs bdv almuerzo`',
        '• `ingreso 20$ binance venta` o `/ingreso 20$ binance venta`',
        '• `cambiar 20$ binance a bdv` o `/transferir 20$ binance bdv`',
        '• `preste 10$ efectivo Carlos` o `/preste 10$ efectivo Carlos`',
        '',
        'Consultas rápidas:',
        '• `saldo`, `egresos del mes`, `compromisos`, `tasa bcv`, `cuentas`, `cashea`, `cuentas por cobrar`',
        '• `/proyeccion` · `/bcv` · `/tasa monto` · `/paralelo monto` · `/dashboard`',
        '',
        `Cuentas disponibles: ${formatAccountsHint(summary.accounts)}`
      ].join('\n')
    };
  }

  if (/(cuanto gaste|que gaste|mis egresos|egresos del mes|mis ingresos|ingresos del mes|excedente|deficit|compromisos fijos|proyeccion|fondo de reserva)/.test(lower) && !/\d/.test(lower)) {
    const netPeriod = engine.round2(projection.incomeThisMonthUsd - projection.expensesThisMonthUsd);
    const netLabel = netPeriod >= 0 ? 'Excedente del período' : 'Déficit del período';
    const lines = [
      `📈 *Resumen del período (${projection.currentMonth})*`,
      `• Ingresos totales: *$${f(projection.incomeThisMonthUsd)}*`,
      `• Egresos totales: *$${f(projection.expensesThisMonthUsd)}*`,
      `• ${netLabel}: *$${f(Math.abs(netPeriod))}*`,
      `• Compromisos fijos pendientes: *$${f(projection.fixedPendingThisMonthUsd)}* (de $${f(projection.fixedMonthlyTotalUsd)}/mes)`,
      `• Fondo de reserva / Metas: *$${f(summary.goalsSavedUsd)}*`,
      `• Saldo disponible: *$${f(summary.realAvailableUsd)}*`
    ];
    return { state, reply: lines.join('\n') };
  }

  if (/\d/.test(lower) || /(agregar|registrar|nueva compra|pagaron|cobre|gaste|compre|pague|deposite|transferi|recibi|preste|inverti|ahorrar|guardar|financiamiento|consejo|recomiendas|me alcanza|apartar|cuanto tengo que)/.test(lower)) {
    return null;
  }

  if (/(tasa|bcv|paralelo|a como esta|dolar)/.test(lower)) {
    const parTxt = summary.parallelRate > 0 ? `\n• Paralelo: *${f(summary.parallelRate)} Bs/$*` : '';
    return {
      state,
      reply: `💱 *Tasas registradas*\n• BCV Oficial: *${summary.bcvRate > 0 ? `${f(summary.bcvRate)} Bs/$` : 'Sin definir'}*${parTxt}\n\nPara actualizar en vivo escribe \`/bcv\`.`
    };
  }

  if (/(mis cuentas|cuentas reales|bancos|saldos por cuenta|cuanto hay en)/.test(lower)) {
    const accLines = summary.accounts.map(a => {
      const eq = a.currency === 'Bs' && summary.bcvRate > 0 ? ` (~$${f(a.equivalentUsd)})` : '';
      return `• *${a.name}*: ${f(a.balance)} ${a.currency}${eq}`;
    });
    return {
      state,
      reply: `🏦 *Saldos por cuenta*\n${accLines.join('\n')}\n\n✅ *Saldo disponible:* $${f(summary.realAvailableUsd)}`
    };
  }

  if (/(cuanto gaste|egresos|ingresos|excedente|deficit|compromisos|fijos|proyeccion|metas|fondo de reserva)/.test(lower)) {
    const netPeriod = engine.round2(projection.incomeThisMonthUsd - projection.expensesThisMonthUsd);
    const netLabel = netPeriod >= 0 ? 'Excedente del período' : 'Déficit del período';
    const lines = [
      `📈 *Resumen del período (${projection.currentMonth})*`,
      `• Ingresos totales: *$${f(projection.incomeThisMonthUsd)}*`,
      `• Egresos totales: *$${f(projection.expensesThisMonthUsd)}*`,
      `• ${netLabel}: *$${f(Math.abs(netPeriod))}*`,
      `• Compromisos fijos pendientes: *$${f(projection.fixedPendingThisMonthUsd)}* (de $${f(projection.fixedMonthlyTotalUsd)}/mes)`,
      `• Fondo de reserva / Metas: *$${f(summary.goalsSavedUsd)}*`,
      `• Saldo disponible: *$${f(summary.realAvailableUsd)}*`
    ];
    return { state, reply: lines.join('\n') };
  }

  if (/(cashea|cuota|obligaciones|pasivos|debo|deuda)/.test(lower)) {
    if (summary.pendingInstallments.length === 0) {
      return { state, reply: '✅ No tienes obligaciones de Cashea/créditos pendientes.' };
    }
    const list = summary.pendingInstallments
      .slice(0, 6)
      .map(q => `• ${q.dueDate}: ${q.debtDescription} (#${q.number}) → $${f(q.amountUsd)}`)
      .join('\n');
    return {
      state,
      reply: `🧾 Obligaciones por pagar (Cashea): $${f(summary.casheaPendingUsd)} (${f(summary.casheaPendingBs)} Bs).\n${list}`
    };
  }

  if (/(emprendimiento|negocio|cachapa|chpa|jojoto|ganancia)/.test(lower)) {
    const biz = summary.businessConfig || { name: 'Emprendimiento', unitLabel: 'unidades' };
    return {
      state,
      reply: `💼 ${biz.name} → Capital por recuperar: $${f(summary.chpa.capitalInvestedPendingUsd)} | Ganancia neta: $${f(summary.chpa.netProfitUsd)} | Stock: ${summary.chpa.stockUnits} ${biz.unitLabel}`
    };
  }

  if (/(quien me debe|prestamo|cobrar|cuentas por cobrar)/.test(lower)) {
    if (summary.openLoans.length === 0) {
      return { state, reply: '🤝 No tienes cuentas por cobrar abiertas en este momento.' };
    }
    const list = summary.openLoans
      .map(l => `• ${l.personName}: ${f(l.remainingAccount)} ${l.currency}`)
      .join('\n');
    return { state, reply: `🤝 Cuentas por cobrar (~$${f(summary.receivablesUsd)}):\n${list}` };
  }

  if (/(saldo|cuanto tengo|disponible|resumen|libre|liquidez|balance|flujo|como voy)/.test(lower)) {
    return { state, reply: formatSummaryText(summary, projection) };
  }

  return null;
}

/**
 * Procesa comandos rápidos estilo Telegram y frases estructuradas sin API contra el motor determinista.
 */
function handleBotCommand(state, rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { state, reply: 'Escribe una consulta (ej. "saldo", "egresos del mes") o movimiento (ej. `gaste 500bs bdv almuerzo`).' };
  }

  const parts = text.split(/\s+/);
  const firstNorm = normalizeToken(parts[0]);
  const startsWithSlash = text.startsWith('/');

  if (!startsWithSlash) {
    const natural = handleNaturalQuery(state, text);
    if (natural) return natural;

    // Sin barra "/": solo interpretamos directo si empieza por verbo explícito y trae cuenta válida
    if (/^(gasto|gaste|egreso|pague|compre)$/.test(firstNorm)) {
      const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
      if (parsed && parsed.inputCurrency) {
        const desc = parsed.restTokens.join(' ').trim() || 'Egreso rápido';
        const next = engine.recordExpense(state, {
          accountId: parsed.accountId,
          amount: parsed.amount,
          inputCurrency: parsed.inputCurrency,
          category: guessCategory(desc),
          description: desc
        });
        const summary = engine.getFinancialSummary(next);
        return {
          state: next,
          reply: `✅ Egreso registrado: ${desc}.\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
        };
      }
    }

    if (/^(ingreso|ingrese|cobre|recibi)$/.test(firstNorm)) {
      const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
      if (parsed && parsed.inputCurrency) {
        const desc = parsed.restTokens.join(' ').trim() || 'Ingreso registrado';
        const next = engine.recordIncome(state, {
          accountId: parsed.accountId,
          amount: parsed.amount,
          inputCurrency: parsed.inputCurrency,
          description: desc
        });
        const summary = engine.getFinancialSummary(next);
        return {
          state: next,
          reply: `✅ Ingreso registrado (${desc}).\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
        };
      }
    }

    if (/^(transferir|transferi|traspaso|cambiar|cambie|pase)$/.test(firstNorm)) {
      const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
      if (parsed && parsed.inputCurrency) {
        const rest = parsed.restTokens.filter(t => !STOPWORDS.has(normalizeToken(t)));
        const toAccountId = rest[0] ? resolveAccountAlias(rest[0], state.accounts) : null;
        if (toAccountId && toAccountId !== parsed.accountId) {
          const desc = rest.slice(1).join(' ').trim() || 'Traspaso entre cuentas';
          const next = engine.transferBetweenAccounts(state, {
            fromAccountId: parsed.accountId,
            toAccountId,
            amount: parsed.amount,
            inputCurrency: parsed.inputCurrency,
            description: desc
          });
          const summary = engine.getFinancialSummary(next);
          return {
            state: next,
            reply: `🔄 Traspaso registrado (${desc}).\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
          };
        }
      }
    }

    if (firstNorm === 'preste') {
      const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
      const personName = parsed ? parsed.restTokens.filter(t => !STOPWORDS.has(normalizeToken(t))).join(' ').trim() : '';
      if (parsed && parsed.inputCurrency && personName) {
        const next = engine.recordLoan(state, {
          personName,
          accountId: parsed.accountId,
          amount: parsed.amount,
          inputCurrency: parsed.inputCurrency
        });
        const summary = engine.getFinancialSummary(next);
        return {
          state: next,
          reply: `🤝 Cuenta por cobrar registrada (${personName}).\nTotal por cobrar: ~$${engine.formatMoneyVE(summary.receivablesUsd)}.`
        };
      }
    }

    if ((firstNorm === 'tasa' || firstNorm === 'bcv') && parts.length === 2) {
      const rate = engine.parseMoney(parts[1]);
      if (rate > 0) {
        const next = engine.setBcvRate(state, rate, 'telegram_manual');
        return { state: next, reply: `✅ Tasa BCV actualizada a ${engine.formatMoneyVE(next.bcvRate)} Bs/$.` };
      }
    }

    return {
      state,
      matched: false,
      reply: 'Para registrar sin IA indica monto y cuenta (ej: `gaste 500bs bdv cafe` o `/gasto 500bs bdv cafe`). Para consultar escribe "saldo", "egresos del mes", "cashea" o /ayuda.'
    };
  }

  const cmd = parts[0].toLowerCase();

  if (cmd === '/start') {
    const bizName = (state.businessConfig && state.businessConfig.name) || 'Emprendimiento';
    return {
      state,
      reply: [
        '👋 *Billetera $ / Bs*',
        '',
        'Pregúntame directo:',
        '• Saldo disponible',
        '• Egresos del mes',
        '• Obligaciones Cashea',
        `• Estado de ${bizName}`,
        '• Cuentas por cobrar',
        '',
        'O escribe /ayuda para ver los formatos rápidos.'
      ].join('\n')
    };
  }

  if (cmd === '/ayuda' || cmd === '/help' || cmd === '/comandos') {
    return handleNaturalQuery(state, 'ayuda');
  }

  if (cmd === '/saldo') {
    return {
      state,
      reply: formatSummaryText(engine.getFinancialSummary(state), engine.getFinancialProjection(state))
    };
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

  if (cmd === '/gasto' || cmd === '/egreso') {
    const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
    if (!parsed) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const desc = parsed.restTokens.join(' ').trim() || 'Egreso rápido';
    const next = engine.recordExpense(state, {
      accountId: parsed.accountId,
      amount: parsed.amount,
      inputCurrency: parsed.inputCurrency || undefined,
      category: guessCategory(desc),
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `✅ Egreso registrado: ${desc}.\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
    };
  }

  if (cmd === '/ingreso') {
    const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
    if (!parsed) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const maybeSchedule = parsed.restTokens[0] && parsed.restTokens[0].startsWith('tramo_') ? parsed.restTokens[0] : null;
    const descParts = maybeSchedule ? parsed.restTokens.slice(1) : parsed.restTokens;
    const desc = descParts.join(' ').trim() || 'Ingreso registrado';
    const next = engine.recordIncome(state, {
      accountId: parsed.accountId,
      amount: parsed.amount,
      inputCurrency: parsed.inputCurrency || undefined,
      payScheduleId: maybeSchedule,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `✅ Ingreso registrado (${desc}).\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
    };
  }

  if (cmd === '/transferir' || cmd === '/traspaso' || cmd === '/cambiar') {
    const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
    const rest = parsed ? parsed.restTokens.filter(t => !STOPWORDS.has(normalizeToken(t))) : [];
    const toAccountId = rest[0] ? resolveAccountAlias(rest[0], state.accounts) : null;
    if (!parsed || !toAccountId || toAccountId === parsed.accountId) {
      return { state, reply: `Uso: /transferir 20$ binance bdv [motivo] (Cuentas: ${formatAccountsHint(state.accounts)})` };
    }
    const desc = rest.slice(1).join(' ').trim() || 'Traspaso entre cuentas';
    const next = engine.transferBetweenAccounts(state, {
      fromAccountId: parsed.accountId,
      toAccountId,
      amount: parsed.amount,
      inputCurrency: parsed.inputCurrency || undefined,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `🔄 Traspaso registrado (${desc}).\nSaldo disponible: $${engine.formatMoneyVE(summary.realAvailableUsd)}.`
    };
  }

  if (cmd === '/negocio' || cmd === '/emprendimiento' || cmd === '/cachapa' || cmd === '/chpa') {
    const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
    if (!parsed) {
      return { state, reply: `Indica una cuenta válida después del monto (${formatAccountsHint(state.accounts)}).` };
    }
    const bizName = (state.businessConfig && state.businessConfig.name) || 'Emprendimiento';
    const desc = parsed.restTokens.join(' ').trim() || `Inversión capital ${bizName}`;
    const next = engine.recordChpaInvestment(state, {
      accountId: parsed.accountId,
      amount: parsed.amount,
      inputCurrency: parsed.inputCurrency || undefined,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `💼 Capital invertido en ${bizName} registrado.\nCapital pendiente por recuperar: $${engine.formatMoneyVE(summary.chpa.capitalInvestedPendingUsd)}.`
    };
  }

  if (cmd === '/preste') {
    const parsed = extractAmountAndAccount(parts.slice(1), state.accounts);
    const personName = parsed ? parsed.restTokens.filter(t => !STOPWORDS.has(normalizeToken(t))).join(' ').trim() : '';
    if (!parsed || !personName) {
      return { state, reply: `Uso: /preste 10$ efectivo NombrePersona (Cuentas: ${formatAccountsHint(state.accounts)})` };
    }
    const next = engine.recordLoan(state, {
      personName,
      accountId: parsed.accountId,
      amount: parsed.amount,
      inputCurrency: parsed.inputCurrency || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `🤝 Cuenta por cobrar registrada a ${personName}.\nTotal por cobrar: ~$${engine.formatMoneyVE(summary.receivablesUsd)}.`
    };
  }

  return {
    state,
    reply: 'No reconocí ese comando aún. Usa /ayuda para ver los formatos disponibles.'
  };
}

module.exports = {
  handleBotCommand,
  formatSummaryText
};
