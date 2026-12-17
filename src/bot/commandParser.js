const engine = require('../core/financeEngine');
const { normalizePackageType, getPackageAllowedModules, checkPackageFeatureAccess } = require('../core/saasRules');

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

function formatSummaryText(summary, projection = null, options = {}) {
  const f = engine.formatMoneyVE;
  const packageType = normalizePackageType(options.packageType, 'full');
  const allowed = getPackageAllowedModules(packageType);
  const creditsOn = allowed.creditsEnabled && (!summary.modulesConfig || summary.modulesConfig.creditsEnabled !== false);
  const bizOn = allowed.businessEnabled && (!summary.modulesConfig || summary.modulesConfig.businessEnabled !== false);
  const goalsOn = allowed.goalsEnabled;
  const fixedOn = allowed.fixedEnabled;
  const parTxt = summary.parallelRate > 0 ? ` | Paralelo: ${f(summary.parallelRate)} Bs/$` : '';
  const brandTitle = packageType === 'business' ? 'Negocio $ / Bs' : 'Billetera $ / Bs';
  const lines = [
    `📊 *Resumen Financiero — ${brandTitle}* (BCV: ${summary.bcvRate > 0 ? `${f(summary.bcvRate)} Bs/$` : 'Sin definir'}${parTxt})`,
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
    (creditsOn ? summary.casheaPendingUsd : 0) +
    summary.plannedPendingUsd +
    summary.houseReservedUsd +
    (fixedOn ? (summary.fixedPendingThisMonthUsd || 0) : 0)
  );
  if (creditsOn) {
    lines.push(`🧾 Obligaciones por pagar (Cashea): $${f(summary.casheaPendingUsd)}`);
  }
  if (commitmentsTotal > 0 || !bizOn) {
    lines.push(`📌 Compromisos pendientes: $${f(commitmentsTotal)} (Plan: $${f(summary.plannedPendingUsd)} | Reserva: $${f(summary.houseReservedUsd)}${fixedOn && summary.fixedPendingThisMonthUsd > 0 ? ` | Fijos: $${f(summary.fixedPendingThisMonthUsd)}` : ''})`);
  }
  if (goalsOn && (summary.goalsSavedUsd > 0 || packageType !== 'business')) {
    lines.push(`🎯 Fondo de reserva / Metas: $${f(summary.goalsSavedUsd)}`);
  }
  lines.push(`✅ *Saldo disponible:* $${f(summary.realAvailableUsd)}`);
  if (summary.commitmentShortfallUsd > 0) {
    lines.push(`⚠️ *Por cubrir para compromisos:* $${f(summary.commitmentShortfallUsd)}`);
  }
  if (fixedOn && summary.fixedMonthlyTotalUsd > 0) {
    lines.push(`📅 Compromisos fijos mensuales: $${f(summary.fixedPendingThisMonthUsd)} pend. (de $${f(summary.fixedMonthlyTotalUsd)}/mes)`);
  }
  lines.push('');
  lines.push(`🤝 Cuentas por cobrar: ~$${f(summary.receivablesUsd)}`);
  if (summary.payablesUsd > 0) {
    lines.push(`🔴 Debes (préstamos): ~$${f(summary.payablesUsd)}`);
  }
  if (bizOn) {
    const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
    lines.push(`💼 Capital en ${bizName} por recuperar: $${f(summary.chpa.capitalInvestedPendingUsd)} | Ganancia: $${f(summary.chpa.netProfitUsd)}`);
  }
  if (Array.isArray(summary.dueAlerts) && summary.dueAlerts.length > 0) {
    lines.push(`⏰ Alertas pendientes (hoy/vencidas): ${summary.dueAlerts.length} (escribe /alertas)`);
  }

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

function handleNaturalQuery(state, text, options = {}) {
  const lower = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const packageType = normalizePackageType(options.packageType, 'full');
  const allowed = getPackageAllowedModules(packageType);
  const summary = engine.getFinancialSummary(state);
  const projection = engine.getFinancialProjection(state);
  const f = engine.formatMoneyVE;

  if (/(ayuda|comandos|que puedes hacer|menu)/.test(lower)) {
    const cmdLines = [
      '📌 *Comandos rápidos (sin necesidad de IA)*',
      '',
      'Puedes escribir directo sin `/` indicando cuenta:',
      '• `gaste 500bs bdv almuerzo` o `/gasto 500bs bdv almuerzo`',
      '• `ingreso 20$ binance venta` o `/ingreso 20$ binance venta`'
    ];
    if (allowed.businessEnabled) {
      cmdLines.push('• `vendi 6$ bdv 3 helados` o `/vendi 6$ bdv 3 helados`');
      cmdLines.push('• `fie 6$ ana 3 helados` o `/fie 6$ ana 3 helados`');
    }
    cmdLines.push('• `cambiar 20$ binance a bdv` o `/transferir 20$ binance bdv`');
    cmdLines.push('• `preste 10$ efectivo Carlos` o `/debo 20$ maria`');
    cmdLines.push('• `/recordar 2026-12-15 cobrar 20$ a Luis`');
    cmdLines.push('');
    cmdLines.push('Consultas y análisis:');
    cmdLines.push(`• \`saldo\`, \`egresos del mes\`, \`cuentas por cobrar\`, \`alertas\`, \`/consejo\`${allowed.creditsEnabled ? ', `cashea`' : ''}${allowed.businessEnabled ? ', `negocio`' : ''}`);
    cmdLines.push('• `/proyeccion` · `/bcv` · `/tasa monto` · `/paralelo monto` · `/dashboard`');
    cmdLines.push('');
    cmdLines.push(`Cuentas disponibles: ${formatAccountsHint(summary.accounts)}`);
    return { state, reply: cmdLines.join('\n') };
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

  if (/\d/.test(lower) || /(agregar|registrar|nueva compra|pagaron|cobre|gaste|compre|pague|deposite|transferi|recibi|preste|vendi|fie|debo|inverti|ahorrar|guardar|financiamiento|consejo|recomiendas|me alcanza|apartar|cuanto tengo que|recuerda|recordar)/.test(lower)) {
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
    const crCheck = checkPackageFeatureAccess(packageType, 'credits');
    if (!crCheck.allowed) {
      return { state, reply: `🔒 ${crCheck.message}` };
    }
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

  if (/(inventario|stock|mercancia|productos)/.test(lower)) {
    const bizCheck = checkPackageFeatureAccess(packageType, 'business');
    if (!bizCheck.allowed) {
      return { state, reply: `🔒 ${bizCheck.message}` };
    }
    const items = summary.products || [];
    const biz = summary.businessConfig || { name: 'Negocio', unitLabel: 'unid' };
    if (items.length === 0) {
      return {
        state,
        reply: `📦 *Inventario de ${biz.name}*\nAún no has creado productos en tu catálogo corto.\nStock global: ${summary.chpa.stockUnits} ${biz.unitLabel} · Capital por recuperar: $${f(summary.chpa.capitalInvestedPendingUsd)}`
      };
    }
    const lines = [`📦 *Inventario corto — ${biz.name}*`];
    for (const p of items.slice(0, 12)) {
      const alert = p.isLowStock ? ' ⚠️ Bajo' : '';
      const priceTxt = p.kind === 'sale' && p.priceUsd > 0 ? ` · Venta: $${f(p.priceUsd)}` : '';
      lines.push(`• ${p.name}: *${p.stock} ${p.unit}*${alert} (Costo: $${f(p.costUsd)}${priceTxt})`);
    }
    lines.push('');
    lines.push(`Valor en mercancía: $${f(summary.inventoryCostUsd)} costo · $${f(summary.inventoryRetailUsd)} venta.`);
    return { state, reply: lines.join('\n') };
  }

  if (/(emprendimiento|negocio|cachapa|chpa|jojoto|ganancia)/.test(lower)) {
    const bizCheck = checkPackageFeatureAccess(packageType, 'business');
    if (!bizCheck.allowed) {
      return { state, reply: `🔒 ${bizCheck.message}` };
    }
    const biz = summary.businessConfig || { name: 'Emprendimiento', unitLabel: 'unidades' };
    const lowCount = Number(summary.lowStockCount || 0);
    const lowTxt = lowCount > 0 ? ` · ⚠️ ${lowCount} producto(s) bajos` : '';
    return {
      state,
      reply: `💼 ${biz.name} → Capital por recuperar: $${f(summary.chpa.capitalInvestedPendingUsd)} | Ganancia neta: $${f(summary.chpa.netProfitUsd)} | Productos: ${(summary.products || []).length} (Stock global: ${summary.chpa.stockUnits} ${biz.unitLabel}${lowTxt})`
    };
  }

  if (/(quien me debe|prestamo|cobrar|cuentas por cobrar|a quien le debo|deudas personales|fiado)/.test(lower)) {
    const rec = summary.openReceivables || [];
    const pay = summary.openPayables || [];
    if (rec.length === 0 && pay.length === 0) {
      return { state, reply: '🤝 No tienes préstamos, fiados ni deudas personales abiertas.' };
    }
    const blocks = [];
    if (rec.length > 0) {
      const recList = rec.map(l => {
        const tag = l.kind === 'business_credit' ? '[Fiado negocio] ' : '';
        const due = l.dueDate ? ` · vence ${l.dueDate}` : '';
        return `• ${tag}${l.personName}: ${f(l.remainingAccount)} ${l.currency}${due}`;
      }).join('\n');
      blocks.push(`🟢 *Te deben (~$${f(summary.receivablesUsd)}):*\n${recList}`);
    }
    if (pay.length > 0) {
      const payList = pay.map(l => {
        const due = l.dueDate ? ` · vence ${l.dueDate}` : '';
        return `• ${l.personName}: ${f(l.remainingAccount)} ${l.currency}${due}`;
      }).join('\n');
      blocks.push(`🔴 *Debes (~$${f(summary.payablesUsd)}):*\n${payList}`);
    }
    return { state, reply: blocks.join('\n\n') };
  }

  if (/(alertas|recordatorios|que toca hoy)/.test(lower)) {
    return { state, reply: formatRemindersReply(summary) };
  }

  if (/(saldo|cuanto tengo|disponible|resumen|libre|liquidez|balance|flujo|como voy)/.test(lower)) {
    return { state, reply: formatSummaryText(summary, projection, { packageType }) };
  }

  return null;
}

function formatRemindersReply(summary) {
  const f = engine.formatMoneyVE;
  const alerts = summary.dueAlerts || [];
  const pending = summary.reminders || [];
  if (alerts.length === 0 && pending.length === 0) {
    return '⏰ No tienes recordatorios ni fechas de cobro/pago próximas. Puedes crear uno así:\n`/recordar 2026-12-15 cobrar 20$ a Luis`';
  }
  const lines = ['⏰ *Recordatorios y Fechas*'];
  for (const r of pending.slice(0, 8)) {
    const amt = r.amount > 0 ? ` (${f(r.amount)} ${r.currency || 'USD'})` : '';
    lines.push(`• ${r.dueDate}: ${r.title}${amt}`);
  }
  const dueLoans = alerts.filter(a => a.source === 'loan');
  for (const l of dueLoans.slice(0, 6)) {
    lines.push(`• ${l.dueDate}: ${l.title} — ${f(l.amount)} ${l.currency}`);
  }
  return lines.join('\n');
}

function parseCommandSalePaidNow(state, tokens) {
  const parsed = extractAmountAndAccount(tokens, state.accounts);
  if (!parsed) return null;
  const bizName = (state.businessConfig && state.businessConfig.name) || 'Emprendimiento';
  const desc = parsed.restTokens.join(' ').trim() || `Venta ${bizName}`;
  const unitsMatch = desc.match(/^(\d+)\s+/);
  const stockUnitsSold = unitsMatch ? parseInt(unitsMatch[1], 10) : 0;
  const next = engine.recordBusinessSale(state, {
    accountId: parsed.accountId,
    amount: parsed.amount,
    inputCurrency: parsed.inputCurrency || undefined,
    description: desc,
    stockUnitsSold,
    paidNow: true
  });
  const summary = engine.getFinancialSummary(next);
  return {
    state: next,
    reply: `✅ Venta en *${bizName}* registrada (${desc}).\nCapital por recuperar: $${engine.formatMoneyVE(summary.chpa.capitalInvestedPendingUsd)} · Ganancia neta: $${engine.formatMoneyVE(summary.chpa.netProfitUsd)}.`
  };
}

function parseCommandCreditSale(state, tokens) {
  if (!Array.isArray(tokens) || tokens.length < 2) return null;
  const amtParsed = parseAmountToken(tokens[0]);
  let idx = 1;
  let amount = amtParsed.amount;
  let inputCurrency = amtParsed.inputCurrency;
  if (!inputCurrency && tokens[1]) {
    const u = String(tokens[1]).toLowerCase();
    if (u === 'bs' || u === 'bolivares') { amount = engine.parseMoney(tokens[0]); inputCurrency = 'Bs'; idx = 2; }
    else if (u === '$' || u === 'usd' || u === 'dolares') { amount = engine.parseMoney(tokens[0]); inputCurrency = 'USD'; idx = 2; }
  }
  if (!(amount > 0)) return null;
  const rest = tokens.slice(idx).filter(t => !STOPWORDS.has(normalizeToken(t)));
  let dueDate = null;
  const last = rest[rest.length - 1];
  if (last && /^\d{4}-\d{2}-\d{2}$/.test(last)) {
    dueDate = rest.pop();
  }
  const personName = rest[0] || '';
  if (!personName) return null;
  const desc = rest.slice(1).join(' ').trim() || 'Venta fiada';
  const unitsMatch = desc.match(/^(\d+)\s+/);
  const stockUnitsSold = unitsMatch ? parseInt(unitsMatch[1], 10) : 0;
  const next = engine.recordBusinessSale(state, {
    amount,
    inputCurrency: inputCurrency || 'USD',
    description: desc,
    personName,
    dueDate,
    stockUnitsSold,
    paidNow: false
  });
  const summary = engine.getFinancialSummary(next);
  const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
  const dueTxt = dueDate ? ` · vence ${dueDate}` : '';
  return {
    state: next,
    reply: `📝 Fiado de *${bizName}* registrado: *${personName}* debe ${engine.formatMoneyVE(amount)} ${inputCurrency || 'USD'} (${desc}${dueTxt}).\nTotal por cobrar: ~$${engine.formatMoneyVE(summary.receivablesUsd)}.`
  };
}

function parseCommandPayable(state, tokens) {
  if (!Array.isArray(tokens) || tokens.length < 2) return null;
  const withAcc = extractAmountAndAccount(tokens, state.accounts);
  if (withAcc) {
    const person = withAcc.restTokens.filter(t => !STOPWORDS.has(normalizeToken(t))).join(' ').trim();
    if (!person) return null;
    const next = engine.recordLoan(state, {
      direction: 'payable',
      personName: person,
      accountId: withAcc.accountId,
      amount: withAcc.amount,
      inputCurrency: withAcc.inputCurrency || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `🔴 Deuda registrada: debes a *${person}* (ingresó a tu cuenta).\nTotal que debes: ~$${engine.formatMoneyVE(summary.payablesUsd)}.`
    };
  }
  const amtParsed = parseAmountToken(tokens[0]);
  if (!(amtParsed.amount > 0)) return null;
  const person = tokens.slice(1).filter(t => !STOPWORDS.has(normalizeToken(t))).join(' ').trim();
  if (!person) return null;
  const next = engine.recordLoan(state, {
    direction: 'payable',
    personName: person,
    accountId: null,
    amount: amtParsed.amount,
    inputCurrency: amtParsed.inputCurrency || 'USD'
  });
  const summary = engine.getFinancialSummary(next);
  return {
    state: next,
    reply: `🔴 Deuda directa registrada: debes *${engine.formatMoneyVE(amtParsed.amount)} ${amtParsed.inputCurrency || 'USD'}* a *${person}*.\nTotal que debes: ~$${engine.formatMoneyVE(summary.payablesUsd)}.`
  };
}

function parseCommandReminder(state, tokens) {
  if (!Array.isArray(tokens) || tokens.length < 2) return null;
  const cleaned = tokens.filter(t => !STOPWORDS.has(normalizeToken(t)));
  const dateTok = cleaned.find(t => /^\d{4}-\d{2}-\d{2}$/.test(t) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t));
  if (!dateTok) return null;
  let dueDate = dateTok;
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateTok)) {
    const [dd, mm, yyyy] = dateTok.split('/');
    dueDate = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }
  const rest = cleaned.filter(t => t !== dateTok);
  let amount = 0;
  let currency = 'USD';
  const titleParts = [];
  for (const tok of rest) {
    const parsedAmt = parseAmountToken(tok);
    if (amount === 0 && parsedAmt.amount > 0 && parsedAmt.inputCurrency) {
      amount = parsedAmt.amount;
      currency = parsedAmt.inputCurrency;
    } else {
      titleParts.push(tok);
    }
  }
  const title = titleParts.join(' ').trim();
  if (!title) return null;
  const lowTitle = title.toLowerCase();
  const remType = /(cobrar|me debe|paga)/.test(lowTitle) ? 'collect' : (/(pagar|debo|vence)/.test(lowTitle) ? 'pay' : 'general');
  const next = engine.addReminder(state, { title, dueDate, type: remType, amount, currency });
  return {
    state: next,
    reply: `⏰ Recordatorio guardado para *${dueDate}*: ${title}${amount > 0 ? ` (${engine.formatMoneyVE(amount)} ${currency})` : ''}.`
  };
}

/**
 * Procesa comandos rápidos estilo Telegram y frases estructuradas sin API contra el motor determinista.
 */
function handleBotCommand(state, rawText, options = {}) {
  const packageType = normalizePackageType(options.packageType, 'full');
  const text = String(rawText || '').trim();
  if (!text) {
    return { state, reply: 'Escribe una consulta (ej. "saldo", "egresos del mes") o movimiento (ej. `gaste 500bs bdv almuerzo`).' };
  }

  const parts = text.split(/\s+/);
  const firstNorm = normalizeToken(parts[0]);
  const startsWithSlash = text.startsWith('/');

  if (!startsWithSlash) {
    const natural = handleNaturalQuery(state, text, { packageType });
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

    if (firstNorm === 'vendi') {
      const bizCheck = checkPackageFeatureAccess(packageType, 'business');
      if (!bizCheck.allowed) return { state, reply: `🔒 ${bizCheck.message}` };
      const res = parseCommandSalePaidNow(state, parts.slice(1));
      if (res) return res;
    }

    if (firstNorm === 'fie') {
      const bizCheck = checkPackageFeatureAccess(packageType, 'business');
      if (!bizCheck.allowed) return { state, reply: `🔒 ${bizCheck.message}` };
      const res = parseCommandCreditSale(state, parts.slice(1));
      if (res) return res;
    }

    if (firstNorm === 'debo' || firstNorm === 'mepresto') {
      const res = parseCommandPayable(state, parts.slice(1));
      if (res) return res;
    }

    if (firstNorm === 'recordar' || firstNorm === 'recuerdame') {
      const res = parseCommandReminder(state, parts.slice(1));
      if (res) return res;
    }

    if (firstNorm === 'consejo') {
      return { state, reply: engine.buildSmartAdviceText(state) };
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
    const allowed = getPackageAllowedModules(packageType);
    const items = ['• Saldo disponible', '• Egresos del mes'];
    if (allowed.creditsEnabled) items.push('• Obligaciones Cashea');
    if (allowed.businessEnabled) items.push(`• Estado de ${bizName}`);
    items.push('• Cuentas por cobrar');
    return {
      state,
      reply: [
        packageType === 'business' ? '👋 *Negocio $ / Bs*' : '👋 *Billetera $ / Bs*',
        '',
        'Pregúntame directo:',
        ...items,
        '',
        'O escribe /ayuda para ver los formatos rápidos.'
      ].join('\n')
    };
  }

  if (cmd === '/ayuda' || cmd === '/help' || cmd === '/comandos') {
    return handleNaturalQuery(state, 'ayuda', { packageType });
  }

  if (cmd === '/saldo') {
    return {
      state,
      reply: formatSummaryText(engine.getFinancialSummary(state), engine.getFinancialProjection(state), { packageType })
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

  if (cmd === '/stock' || cmd === '/inventario') {
    return handleNaturalQuery(state, 'inventario', { packageType });
  }

  if (cmd === '/vendi') {
    const bizCheck = checkPackageFeatureAccess(packageType, 'business');
    if (!bizCheck.allowed) return { state, reply: `🔒 ${bizCheck.message}` };
    const res = parseCommandSalePaidNow(state, parts.slice(1));
    if (res) return res;
    return { state, reply: `Uso: /vendi 6$ bdv 3 helados (Cuentas: ${formatAccountsHint(state.accounts)})` };
  }

  if (cmd === '/fie') {
    const bizCheck = checkPackageFeatureAccess(packageType, 'business');
    if (!bizCheck.allowed) return { state, reply: `🔒 ${bizCheck.message}` };
    const res = parseCommandCreditSale(state, parts.slice(1));
    if (res) return res;
    return { state, reply: 'Uso: /fie 6$ NombreCliente producto [YYYY-MM-DD]' };
  }

  if (cmd === '/debo') {
    const res = parseCommandPayable(state, parts.slice(1));
    if (res) return res;
    return { state, reply: `Uso: /debo 20$ Maria  o  /debo 20$ bdv Maria (si entró a tu cuenta)` };
  }

  if (cmd === '/recordar') {
    const res = parseCommandReminder(state, parts.slice(1));
    if (res) return res;
    return { state, reply: 'Uso: /recordar 2026-12-15 [20$] Cobrar a Luis' };
  }

  if (cmd === '/alertas' || cmd === '/recordatorios') {
    return { state, reply: formatRemindersReply(engine.getFinancialSummary(state)) };
  }

  if (cmd === '/consejo') {
    return { state, reply: engine.buildSmartAdviceText(state) };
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
