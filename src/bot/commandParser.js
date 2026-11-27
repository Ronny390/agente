const engine = require('../core/financeEngine');

const ACCOUNT_ALIASES = {
  efectivo: 'efectivo_usd',
  usd: 'efectivo_usd',
  dolar: 'efectivo_usd',
  dolares: 'efectivo_usd',
  bdv: 'bdv_bs',
  venezuela: 'bdv_bs',
  banesco: 'banesco_bs',
  mercantil: 'mercantil_bs'
};

function resolveAccountAlias(token) {
  if (!token) return null;
  const key = String(token).toLowerCase().trim();
  return ACCOUNT_ALIASES[key] || null;
}

function formatSummaryText(summary) {
  const lines = [
    `📊 *Resumen Financiero* (Tasa BCV: ${summary.bcvRate > 0 ? `${summary.bcvRate} Bs/$` : 'Sin definir'})`,
    '',
    '*Cuentas:*'
  ];

  for (const acc of summary.accounts) {
    const eq = acc.currency === 'Bs' && summary.bcvRate > 0 ? ` (~$${acc.equivalentUsd})` : '';
    lines.push(`• ${acc.name}: ${acc.balance} ${acc.currency}${eq}`);
  }

  lines.push('');
  lines.push(`💵 Total líquido equivalente: $${summary.totalLiquidUsdEquivalent}`);
  lines.push(`🧾 Deuda Cashea pendiente: $${summary.casheaPendingUsd}`);
  lines.push(`🛠️ Gastos planificados pendientes: $${summary.plannedPendingUsd}`);
  lines.push(`🏠 Reservado Casa: $${summary.houseReservedUsd}`);
  lines.push(`✅ *Disponible libre real:* $${summary.realAvailableUsd}`);
  lines.push('');
  lines.push(`🤝 Te deben (préstamos): ~$${summary.receivablesUsd}`);
  lines.push(`🌽 Capital en Chpa por recuperar: $${summary.chpa.capitalInvestedPendingUsd} | Ganancia: $${summary.chpa.netProfitUsd}`);

  return lines.join('\n');
}

function parseAmountToken(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  const isBs = clean.endsWith('BS');
  const isUsd = clean.endsWith('$') || clean.endsWith('USD');
  const numStr = clean.replace(/(BS|USD|\$)$/g, '').replace(',', '.');
  const amount = Number(numStr);
  return {
    amount,
    inputCurrency: isBs ? 'Bs' : (isUsd ? 'USD' : null)
  };
}

function guessCategory(text) {
  const t = String(text || '').toLowerCase();
  if (/(gasolina|caucho|moto|aceite|balanceo|taller)/.test(t)) return 'Moto / Gasolina';
  if (/(casa|mercado|luz|agua|internet|alquiler)/.test(t)) return 'Casa';
  if (/(comida|almuerzo|cena|desayuno|pan|cafe|café)/.test(t)) return 'Comida';
  if (/(farmacia|medico|médico|medicina|salud)/.test(t)) return 'Salud / Imprevistos';
  if (/(nube|servidor|claude|gemini|hosting|suscripci)/.test(t)) return 'Suscripciones / Cloud';
  return 'Personal / Salidas';
}

/**
 * Procesa comandos rápidos estilo Telegram contra el motor determinista.
 * Ejemplos:
 *  /saldo
 *  /tasa 46.50
 *  /gasto 3.50$ bdv gasolina moto
 *  /gasto 250bs bdv almuerzo
 *  /chpa 25$ bdv saco de jojoto
 *  /preste 10$ efectivo Pedro
 */
function handleBotCommand(state, rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { state, reply: 'Escribe un comando. Usa /ayuda para ver ejemplos.' };
  }

  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === '/ayuda' || cmd === '/start' || cmd === '/help') {
    return {
      state,
      reply: [
        'Comandos disponibles:',
        '• /saldo — Ver cuentas, Cashea, Chpa y disponible real',
        '• /tasa 46.50 — Actualizar tasa BCV',
        '• /gasto 3.50$ bdv gasolina — Registrar gasto (en $ o Bs)',
        '• /ingreso 150$ bdv tramo_15_17 — Registrar cobro',
        '• /chpa 25$ bdv saco de jojoto — Invertir capital en Chpa',
        '• /preste 10$ efectivo Pedro — Registrar préstamo dado'
      ].join('\n')
    };
  }

  if (cmd === '/saldo') {
    return { state, reply: formatSummaryText(engine.getFinancialSummary(state)) };
  }

  if (cmd === '/tasa') {
    const rate = Number(String(parts[1] || '').replace(',', '.'));
    const next = engine.setBcvRate(state, rate, 'telegram_manual');
    return { state: next, reply: `✅ Tasa BCV actualizada a ${next.bcvRate} Bs/$.` };
  }

  if (cmd === '/gasto') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2]);
    if (!accountId) {
      return { state, reply: 'Indica la cuenta después del monto: efectivo, bdv, banesco o mercantil.' };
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
      reply: `✅ Gasto registrado: ${desc}.\nDisponible libre real ahora: $${summary.realAvailableUsd}.`
    };
  }

  if (cmd === '/ingreso') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2]);
    if (!accountId) {
      return { state, reply: 'Indica la cuenta después del monto: efectivo, bdv, banesco o mercantil.' };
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
      reply: `✅ Ingreso registrado (${desc}).\nDisponible libre real: $${summary.realAvailableUsd}.`
    };
  }

  if (cmd === '/chpa') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2]);
    if (!accountId) {
      return { state, reply: 'Indica la cuenta después del monto: efectivo, bdv, banesco o mercantil.' };
    }
    const desc = parts.slice(3).join(' ').trim() || 'Inversión capital Chpa';
    const next = engine.recordChpaInvestment(state, {
      accountId,
      amount,
      inputCurrency: inputCurrency || undefined,
      description: desc
    });
    const summary = engine.getFinancialSummary(next);
    return {
      state: next,
      reply: `🌽 Capital invertido en Chpa registrado.\nCapital pendiente por recuperar en Chpa: $${summary.chpa.capitalInvestedPendingUsd}.`
    };
  }

  if (cmd === '/preste') {
    const { amount, inputCurrency } = parseAmountToken(parts[1]);
    const accountId = resolveAccountAlias(parts[2]);
    const personName = parts.slice(3).join(' ').trim();
    if (!accountId || !personName) {
      return { state, reply: 'Uso: /preste 10$ efectivo NombrePersona' };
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
      reply: `🤝 Préstamo registrado a ${personName}.\nTotal por cobrar: ~$${summary.receivablesUsd}.`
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
