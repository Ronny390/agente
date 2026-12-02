const engine = require('../core/financeEngine');
const repo = require('../storage/ledgerRepository');
const { appendSecurityLog } = require('../security/securityStore');
const { fetchBcvRate, fetchParallelRate } = require('../services/bcvService');
const { interpretMessage, askFinancialAdvisor } = require('../services/geminiService');
const { handleBotCommand } = require('./commandParser');
const {
  buildDailyCheckInMessage,
  sendTelegramMessage,
  editTelegramMessage,
  answerCallbackQuery,
  downloadTelegramFile
} = require('./telegramScaffold');

const ACCOUNT_LABELS = {
  efectivo_usd: '💵 Efectivo $',
  bdv_bs: '🏛️ Banco de Venezuela',
  banesco_bs: '🟢 Banesco',
  mercantil_bs: '🔵 Mercantil',
  binance_usd: '🟡 Binance (USDT)'
};

const recentUpdateIds = new Set();

function isAuthorizedChat(incomingChatId, allowedChatId) {
  if (!allowedChatId) return true;
  return String(incomingChatId) === String(allowedChatId).trim();
}

function escapeMd(text) {
  return String(text == null ? '' : text).replace(/([_*`\[])/g, '\\$1');
}

function createDraftId() {
  const rand = Math.random().toString(36).slice(2, 7);
  return `dr_${Date.now()}_${rand}`;
}

function formatDateDisplay(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || 'Hoy';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

function formatDraftPreview(draft) {
  const f = engine.formatMoneyVE;
  const accLabel = draft.accountId ? (ACCOUNT_LABELS[draft.accountId] || draft.accountId) : '⚠️ Por elegir';
  const cur = draft.inputCurrency || draft.currency || '';

  if (draft.action === 'set_bcv_rate') {
    return [
      '📝 *Confirmar actualización de tasa BCV*',
      `• Nueva tasa: *${f(draft.rate)} Bs/$*`,
      '',
      '¿Aplicar este cambio?'
    ].join('\n');
  }

  if (draft.action === 'add_goal') {
    return [
      '🎯 *Confirmar nueva meta de ahorro*',
      `• Meta: *${escapeMd(draft.name)}*`,
      `• Objetivo: *$${f(draft.targetUsd)}*`,
      `• Fecha límite: *${draft.deadline ? formatDateDisplay(draft.deadline) : 'Sin fecha definida'}*`,
      '',
      '¿Confirmas crear esta meta?'
    ].join('\n');
  }

  if (draft.action === 'add_fixed_expense') {
    return [
      '📅 *Confirmar gasto fijo mensual*',
      `• Concepto: *${escapeMd(draft.description)}*`,
      `• Monto mensual: *$${f(draft.amountUsd)}*`,
      `• Categoría: ${escapeMd(draft.category || 'Casa')}`,
      `• Día estimado del mes: *${draft.dueDay || 1}*`,
      '',
      '¿Confirmas agregar este gasto fijo?'
    ].join('\n');
  }

  if (draft.action === 'add_cashea') {
    const debts = Array.isArray(draft.debts) ? draft.debts : [];
    const lines = ['🧾 *Confirmar cuotas de Cashea*'];
    let totalUsd = 0;
    let count = 0;
    for (const d of debts) {
      for (const q of d.installments || []) {
        count += 1;
        totalUsd = engine.round2(totalUsd + Number(q.amountUsd || 0));
        lines.push(`${count}. ${formatDateDisplay(q.dueDate)}: *${escapeMd(d.description)}* (Cuota #${q.number}) → *$${f(q.amountUsd)}*`);
      }
    }
    lines.push(`• Total pendiente: *$${f(totalUsd)}*`);
    if (draft.skippedCount > 0) {
      lines.push(`ℹ️ Omitidas ${draft.skippedCount} cuota(s) ya registradas.`);
    }
    lines.push('');
    lines.push(`¿Confirmas registrar estas ${count} cuota(s) de Cashea?`);
    return lines.join('\n');
  }

  if (draft.action === 'ambiguous_movement') {
    const items = Array.isArray(draft.items) ? draft.items : [];
    const lines = ['🤔 *¿Es ingreso o gasto?*'];
    items.forEach((it, idx) => {
      const prefix = items.length > 1 ? `${idx + 1}. ` : '• ';
      lines.push(`${prefix}*${f(it.amount)} ${it.inputCurrency || ''}* — ${escapeMd(it.description)}`);
    });
    lines.push(`• Cuenta: *${accLabel}*`);
    if (draft.date) lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
    lines.push('');
    lines.push('👇 Elige si entró o salió dinero:');
    return lines.join('\n');
  }

  if (draft.action === 'batch') {
    const items = Array.isArray(draft.items) ? draft.items : [];
    const allIncome = items.every(it => it.action === 'income');
    const allExpense = items.every(it => it.action === 'expense');
    const title = allIncome
      ? `💰 *Confirmar ${items.length} ingresos*`
      : (allExpense ? `💸 *Confirmar ${items.length} gastos*` : `📝 *Confirmar ${items.length} movimientos*`);
    const lines = [title];
    const totalsByCur = {};
    items.forEach((it, idx) => {
      const itemCur = it.inputCurrency || cur || '';
      totalsByCur[itemCur] = engine.round2((totalsByCur[itemCur] || 0) + Number(it.amount || 0));
      lines.push(`${idx + 1}. *${f(it.amount)} ${itemCur}* — ${escapeMd(it.description)}`);
    });
    const totalParts = Object.entries(totalsByCur).map(([c, val]) => `*${f(val)} ${c}*`.trim());
    if (totalParts.length > 0) {
      lines.push(`• Total: ${totalParts.join(' + ')}`);
    }
    lines.push(`• Cuenta: *${accLabel}*`);
    if (draft.date) lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
    lines.push('');
    lines.push(draft.accountId ? `¿Confirmas registrar estos ${items.length} movimientos?` : '👇 Elige en qué cuenta registrarlos:');
    return lines.join('\n');
  }

  const titleByAction = {
    expense: '💸 *Confirmar gasto*',
    income: draft.isChpaReturn ? '🌽 *Confirmar retorno Cachapa*' : '💰 *Confirmar ingreso*',
    chpa_investment: '🌽 *Confirmar inversión en Cachapa*',
    loan: '🤝 *Confirmar préstamo dado*',
    set_balance: '🏦 *Confirmar saldo de cuenta*'
  };

  const lines = [
    titleByAction[draft.action] || '📝 *Confirmar movimiento*',
    `• Monto: *${f(draft.amount)} ${cur}*`,
    `• Cuenta: *${accLabel}*`
  ];

  if (draft.date && draft.action !== 'set_balance') {
    lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
  }
  if (draft.action === 'expense') {
    lines.push(`• Categoría: ${escapeMd(draft.category)}`);
  }
  if (draft.action === 'income' && draft.payScheduleId) {
    const tramoLabels = {
      tramo_15_17: 'Tramo 15–17 (aparta $50 Casa)',
      tramo_21_24: 'Tramo 21–24 (aparta $100 Casa)',
      tramo_30_05: 'Tramo 30–05 (aparta $75 Casa)'
    };
    lines.push(`• Reparto: ${tramoLabels[draft.payScheduleId] || escapeMd(draft.payScheduleId)}`);
  }
  if (draft.action === 'loan') {
    lines.push(`• Persona: ${escapeMd(draft.personName)}`);
  }
  if (draft.description && draft.action !== 'set_balance' && draft.action !== 'loan') {
    lines.push(`• Detalle: ${escapeMd(draft.description)}`);
  } else if (draft.note) {
    lines.push(`• Nota: ${escapeMd(draft.note)}`);
  }

  lines.push('');
  lines.push(draft.accountId ? '¿Confirmas registrar este movimiento?' : '👇 Elige en qué cuenta registrarlo:');
  return lines.join('\n');
}

function buildAccountPickerRows(draftId) {
  return [
    [
      { text: '💵 Efectivo $', callback_data: `draft:set_account:${draftId}:efectivo_usd` },
      { text: '🏛️ BDV', callback_data: `draft:set_account:${draftId}:bdv_bs` }
    ],
    [
      { text: '🟢 Banesco', callback_data: `draft:set_account:${draftId}:banesco_bs` },
      { text: '🔵 Mercantil', callback_data: `draft:set_account:${draftId}:mercantil_bs` }
    ],
    [
      { text: '🟡 Binance (USDT)', callback_data: `draft:set_account:${draftId}:binance_usd` }
    ]
  ];
}

function draftRequiresAccount(action) {
  return action !== 'set_bcv_rate' && action !== 'add_goal' && action !== 'add_fixed_expense' && action !== 'add_cashea';
}

function buildDraftKeyboard(draft, forceAccountPicker = false) {
  if (forceAccountPicker) {
    const rows = buildAccountPickerRows(draft.id);
    const footer = [{ text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }];
    if (draft.accountId || draft.action === 'ambiguous_movement') {
      footer.unshift({ text: '⬅️ Volver', callback_data: `draft:back:${draft.id}` });
    }
    rows.push(footer);
    return { inline_keyboard: rows };
  }

  if (draft.action === 'ambiguous_movement') {
    return {
      inline_keyboard: [
        [
          { text: '💰 Es Ingreso', callback_data: `draft:set_type:${draft.id}:income` },
          { text: '💸 Es Gasto', callback_data: `draft:set_type:${draft.id}:expense` }
        ],
        [
          { text: '🔄 Cambiar cuenta', callback_data: `draft:pick_account:${draft.id}` },
          { text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }
        ]
      ]
    };
  }

  if (draftRequiresAccount(draft.action) && !draft.accountId) {
    const rows = buildAccountPickerRows(draft.id);
    rows.push([{ text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }]);
    return { inline_keyboard: rows };
  }

  const rows = [
    [
      { text: '✅ Confirmar', callback_data: `draft:confirm:${draft.id}` },
      { text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }
    ]
  ];

  if (draftRequiresAccount(draft.action)) {
    rows.push([{ text: '🔄 Cambiar cuenta', callback_data: `draft:pick_account:${draft.id}` }]);
  }

  return { inline_keyboard: rows };
}

function buildIncomeAdviceSuffix(state) {
  const f = engine.formatMoneyVE;
  const proj = engine.getFinancialProjection(state);
  const parts = [];
  if (proj.fixedPendingThisMonthUsd > 0) {
    const bsTxt = proj.bcvRate > 0 ? ` (~${f(engine.round2(proj.fixedPendingThisMonthUsd * proj.bcvRate))} Bs)` : '';
    parts.push(`tienes *$${f(proj.fixedPendingThisMonthUsd)}*${bsTxt} en gastos fijos pendientes este mes`);
  }
  if (proj.casheaDueNext30DaysUsd > 0) {
    parts.push(`*$${f(proj.casheaDueNext30DaysUsd)}* de Cashea en los próximos 30 días`);
  }
  if (proj.totalGoalsMonthlyUsd > 0) {
    const perCobro = engine.round2(proj.totalGoalsMonthlyUsd / 3);
    parts.push(`meta mensual *$${f(proj.totalGoalsMonthlyUsd)}* (~$${f(perCobro)} por cobro)`);
  }
  if (parts.length === 0) return '';
  return `\n\n💡 *Deberías considerar:* ${parts.join(', ')}.`;
}

function executeDraftAction(state, draft) {
  const f = engine.formatMoneyVE;
  if (draft.action === 'set_bcv_rate') {
    const next = engine.setBcvRate(state, draft.rate, 'telegram_gemini');
    return { next, message: `✅ Tasa BCV actualizada a *${f(next.bcvRate)} Bs/$*.` };
  }

  if (draft.action === 'add_goal') {
    const next = engine.addSavingsGoal(state, {
      name: draft.name,
      targetUsd: draft.targetUsd,
      deadline: draft.deadline || null
    });
    const dateTxt = draft.deadline ? ` (meta al ${formatDateDisplay(draft.deadline)})` : '';
    return {
      next,
      message: `🎯 Meta creada: *${escapeMd(draft.name)}* por *$${f(draft.targetUsd)}*${dateTxt}.`
    };
  }

  if (draft.action === 'add_fixed_expense') {
    const next = engine.addFixedExpense(state, {
      description: draft.description,
      amountUsd: draft.amountUsd,
      category: draft.category || 'Casa',
      dueDay: draft.dueDay || 1
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `📅 Gasto fijo agregado: *${escapeMd(draft.description)}* ($${f(draft.amountUsd)}/mes).\nTotal fijos mensuales: *$${f(summary.fixedMonthlyTotalUsd)}*.`
    };
  }

  if (draft.action === 'add_cashea') {
    let current = state;
    let totalCount = 0;
    const { addedDebts, skippedCount } = engine.filterNewCasheaDebts(current, draft.debts);
    for (const d of addedDebts) {
      totalCount += (d.installments || []).length;
      current = engine.addExistingCasheaDebt(current, {
        description: d.description,
        installments: d.installments
      });
    }
    const summary = engine.getFinancialSummary(current);
    const skipNote = skippedCount > 0 ? `\nℹ️ ${skippedCount} cuota(s) duplicada(s) omitida(s).` : '';
    return {
      next: current,
      message: `🧾 ${totalCount} cuota(s) nueva(s) de Cashea registradas.\nDeuda Cashea total: *$${f(summary.casheaPendingUsd)}*\nDisponible libre real ahora: *$${f(summary.realAvailableUsd)}*.${skipNote}`
    };
  }

  if (draft.action === 'set_balance') {
    const next = engine.setAccountInitialBalance(state, {
      accountId: draft.accountId,
      balance: draft.amount
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `✅ Saldo actualizado en *${ACCOUNT_LABELS[draft.accountId] || draft.accountId}*.\nDisponible libre real: *$${f(summary.realAvailableUsd)}*.`
    };
  }

  if (draft.action === 'expense') {
    const next = engine.recordExpense(state, {
      accountId: draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      category: draft.category,
      description: draft.description,
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `✅ Gasto registrado (${formatDateDisplay(draft.date)}): ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).\nDisponible libre real: *$${f(summary.realAvailableUsd)}*.`
    };
  }

  if (draft.action === 'income') {
    const next = engine.recordIncome(state, {
      accountId: draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      description: draft.description,
      isChpaReturn: Boolean(draft.isChpaReturn),
      payScheduleId: draft.payScheduleId || null,
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `✅ Ingreso registrado (${formatDateDisplay(draft.date)}): ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).\nDisponible libre real: *$${f(summary.realAvailableUsd)}*.${buildIncomeAdviceSuffix(next)}`
    };
  }

  if (draft.action === 'chpa_investment') {
    const next = engine.recordChpaInvestment(state, {
      accountId: draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      description: draft.description,
      stockUnitsAdded: draft.stockUnitsAdded || 0,
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `🌽 Inversión en Cachapa registrada (${formatDateDisplay(draft.date)}).\nCapital pendiente por recuperar: *$${f(summary.chpa.capitalInvestedPendingUsd)}*.`
    };
  }

  if (draft.action === 'loan') {
    const next = engine.recordLoan(state, {
      personName: draft.personName,
      accountId: draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      note: draft.note || '',
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `🤝 Préstamo registrado (${formatDateDisplay(draft.date)}) a ${escapeMd(draft.personName)}.\nTotal por cobrar: *~$${f(summary.receivablesUsd)}*.`
    };
  }

  if (draft.action === 'batch') {
    let current = state;
    const items = Array.isArray(draft.items) ? draft.items : [];
    for (const item of items) {
      const targetAcc = item.accountId || draft.accountId;
      const res = executeDraftAction(current, { ...item, accountId: targetAcc });
      current = res.next;
    }
    const summary = engine.getFinancialSummary(current);
    const hasIncome = items.some(it => it.action === 'income');
    return {
      next: current,
      message: `✅ ${items.length} movimientos registrados (${formatDateDisplay(draft.date)}).\nDisponible libre real: *$${f(summary.realAvailableUsd)}*.${hasIncome ? buildIncomeAdviceSuffix(current) : ''}`
    };
  }

  throw new Error('Acción de borrador no soportada.');
}

async function sendDashboardLink(botToken, chatId, config, sendMessage) {
  const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '').trim();
  const vercelUrl = vercelHost
    ? (vercelHost.startsWith('https://') ? vercelHost : `https://${vercelHost}`)
    : '';
  const rawUrl = (config.dashboardUrl || process.env.DASHBOARD_URL || vercelUrl).trim();
  const dashboardUrl = rawUrl || `http://127.0.0.1:${process.env.PORT || 3000}`;
  const pinActive = Boolean(config.hasDashboardPin ?? (process.env.DASHBOARD_PIN || '').trim());
  const isHttps = dashboardUrl.startsWith('https://');

  const lines = [
    '📊 *Panel Web (Dashboard)*',
    isHttps
      ? 'Toca el botón de abajo para abrirlo en tu teléfono o PC:'
      : `Enlace local (solo abre en tu laptop):\n${dashboardUrl}`
  ];
  if (pinActive) {
    lines.push('🔒 Protegido con tu PIN de acceso.');
  }
  if (!isHttps) {
    lines.push('ℹ️ Cuando subamos el bot a Vercel tendrás un enlace `https://` para abrirlo desde tu teléfono.');
  }

  const reply = lines.join('\n');
  const options = isHttps
    ? { replyMarkup: { inline_keyboard: [[{ text: '📊 Abrir Dashboard', url: dashboardUrl }]] } }
    : {};
  const sent = await sendMessage(botToken, chatId, reply, options);
  return { ignored: false, sent, reply };
}

async function handleGeminiIntent({
  draftIntent,
  state,
  chatId,
  allowedChatId,
  botToken,
  localLedgerPath,
  config,
  storage,
  sendMessage,
  adviseFn
}) {
  if (draftIntent.action === 'advise') {
    const summary = engine.getFinancialSummary(state);
    const projection = engine.getFinancialProjection(state);
    const reply = await adviseFn({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      question: draftIntent.question,
      summary,
      projection
    });
    const sent = await sendMessage(botToken, chatId, reply, { parseMode: null });
    return { ignored: false, sent, reply };
  }

  if (draftIntent.action === 'query') {
    if (draftIntent.queryType === 'dashboard') {
      return sendDashboardLink(botToken, chatId, config, sendMessage);
    }
    const queryMap = {
      saldo: '/saldo',
      cashea: 'cashea',
      cachapa: 'cachapa',
      prestamos: 'quien me debe',
      ayuda: '/ayuda'
    };
    const res = handleBotCommand(state, queryMap[draftIntent.queryType] || '/saldo');
    let reply = res.reply;
    if (!allowedChatId) {
      reply += `\n\n🔒 Tu \`TELEGRAM_CHAT_ID\` es: \`${chatId}\``;
    }
    const sent = await sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (draftIntent.action === 'unknown') {
    const sent = await sendMessage(botToken, chatId, draftIntent.reply);
    return { ignored: false, sent, reply: draftIntent.reply };
  }

  let effectiveIntent = draftIntent;
  if (draftIntent.action === 'add_cashea') {
    const { addedDebts, skippedCount } = engine.filterNewCasheaDebts(state, draftIntent.debts);
    if (addedDebts.length === 0) {
      const reply = `✅ Todas las cuotas de esa captura (${skippedCount}) ya estaban registradas en Cashea (sin duplicar nada).`;
      const sent = await sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply, skippedAll: true };
    }
    effectiveIntent = { ...draftIntent, debts: addedDebts, skippedCount };
  }

  const draft = {
    id: createDraftId(),
    chatId: String(chatId),
    ...effectiveIntent,
    createdAt: new Date().toISOString()
  };

  await storage.saveDraftAsync(draft, localLedgerPath);
  const text = formatDraftPreview(draft);
  const replyMarkup = buildDraftKeyboard(draft, false);
  const sent = await sendMessage(botToken, chatId, text, { replyMarkup });
  return { ignored: false, sent, reply: text, draft };
}

async function handleCallbackQuery(callbackQuery, config, deps) {
  const { botToken, allowedChatId, localLedgerPath } = config;
  const chatId = callbackQuery.message && callbackQuery.message.chat && callbackQuery.message.chat.id;
  const messageId = callbackQuery.message && callbackQuery.message.message_id;

  if (!chatId || !isAuthorizedChat(chatId, allowedChatId)) {
    if (chatId) await deps.securityLog('TELEGRAM_UNAUTHORIZED', `Botón ignorado de chat_id=${chatId}`);
    return { ignored: true, reason: 'UNAUTHORIZED_CHAT' };
  }

  const parts = String(callbackQuery.data || '').split(':');
  if (parts[0] !== 'draft') {
    await deps.answerCallbackQuery(botToken, callbackQuery.id);
    return { ignored: false };
  }

  const action = parts[1];
  const draftId = parts[2];
  const extra = parts[3];

  const draft = await deps.storage.getDraftAsync(draftId, localLedgerPath);
  if (!draft) {
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Este borrador ya expiró o fue procesado.');
    await deps.editMessage(botToken, chatId, messageId, '⌛ Este borrador ya fue procesado o expiró.');
    return { ignored: false, expired: true };
  }

  if (action === 'cancel') {
    await deps.storage.deleteDraftAsync(draftId, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cancelado');
    await deps.editMessage(botToken, chatId, messageId, '❌ Operación cancelada. No se modificó ningún saldo.');
    return { ignored: false, cancelled: true };
  }

  if (action === 'pick_account') {
    await deps.answerCallbackQuery(botToken, callbackQuery.id);
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft), {
      replyMarkup: buildDraftKeyboard(draft, true)
    });
    return { ignored: false };
  }

  if (action === 'back') {
    await deps.answerCallbackQuery(botToken, callbackQuery.id);
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft), {
      replyMarkup: buildDraftKeyboard(draft, false)
    });
    return { ignored: false };
  }

  if (action === 'set_type') {
    if (extra !== 'income' && extra !== 'expense') {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Tipo no válido');
      return { ignored: false };
    }
    const items = Array.isArray(draft.items) ? draft.items : [];
    const converted = items.map(it => ({
      action: extra,
      accountId: it.accountId || draft.accountId || null,
      amount: it.amount,
      inputCurrency: it.inputCurrency || (extra === 'income' ? 'Bs' : undefined),
      category: extra === 'expense' ? 'Personal / Salidas' : undefined,
      description: it.description || (extra === 'income' ? 'Ingreso' : 'Gasto'),
      date: it.date || draft.date
    }));
    let updatedDraft;
    if (converted.length === 1) {
      updatedDraft = {
        id: draft.id,
        chatId: draft.chatId,
        createdAt: draft.createdAt,
        ...converted[0]
      };
    } else {
      updatedDraft = {
        id: draft.id,
        chatId: draft.chatId,
        createdAt: draft.createdAt,
        action: 'batch',
        accountId: draft.accountId || converted[0].accountId || null,
        date: draft.date,
        items: converted
      };
    }
    await deps.storage.saveDraftAsync(updatedDraft, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, extra === 'income' ? 'Marcado como ingreso' : 'Marcado como gasto');
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(updatedDraft), {
      replyMarkup: buildDraftKeyboard(updatedDraft, false)
    });
    return { ignored: false, draft: updatedDraft };
  }

  if (action === 'set_account') {
    if (!ACCOUNT_LABELS[extra]) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cuenta no válida');
      return { ignored: false, invalidAccount: true };
    }
    draft.accountId = extra;
    if (!draft.inputCurrency) {
      draft.inputCurrency = extra === 'efectivo_usd' ? 'USD' : 'Bs';
    }
    if (Array.isArray(draft.items)) {
      draft.items = draft.items.map(it => ({
        ...it,
        accountId: extra,
        inputCurrency: it.inputCurrency || (extra === 'efectivo_usd' ? 'USD' : 'Bs')
      }));
    }
    await deps.storage.saveDraftAsync(draft, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cuenta actualizada');
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft), {
      replyMarkup: buildDraftKeyboard(draft, false)
    });
    return { ignored: false, draft };
  }

  if (action === 'confirm') {
    if (draftRequiresAccount(draft.action) && !draft.accountId) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Primero elige una cuenta');
      await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft), {
        replyMarkup: buildDraftKeyboard(draft, true)
      });
      return { ignored: false };
    }

    let state = await deps.storage.loadLedgerAsync(localLedgerPath);

    if (state.bcvRate <= 0 && draftRequiresAccount(draft.action) && draft.action !== 'set_balance') {
      const bcv = await deps.fetchBcvRate();
      if (bcv.ok) {
        state = engine.setBcvRate(state, bcv.rate, bcv.source);
      }
    }

    try {
      const result = executeDraftAction(state, draft);
      const claimed = await deps.storage.deleteDraftAsync(draftId, localLedgerPath);
      if (claimed === false) {
        await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Ya había sido procesado.');
        return { ignored: false, duplicate: true };
      }
      await deps.storage.saveLedgerAsync(result.next, localLedgerPath);
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Registrado');
      await deps.editMessage(botToken, chatId, messageId, result.message);
      return { ignored: false, confirmed: true, reply: result.message };
    } catch (err) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'No se pudo registrar');
      await deps.editMessage(
        botToken,
        chatId,
        messageId,
        `${formatDraftPreview(draft)}\n\n⚠️ *No se pudo registrar:* ${escapeMd(err.message)}`,
        { replyMarkup: buildDraftKeyboard(draft, false) }
      );
      return { ignored: false, error: err.message };
    }
  }

  await deps.answerCallbackQuery(botToken, callbackQuery.id);
  return { ignored: false };
}

async function handleIncomingMessage(msg, config, deps) {
  const { botToken, allowedChatId, geminiApiKey, geminiModel, localLedgerPath } = config;
  const chatId = msg.chat && msg.chat.id;
  if (!chatId) return { ignored: true, reason: 'NO_CHAT' };

  if (!isAuthorizedChat(chatId, allowedChatId)) {
    await deps.securityLog('TELEGRAM_UNAUTHORIZED', `Mensaje ignorado de chat_id=${chatId}`);
    return { ignored: true, reason: 'UNAUTHORIZED_CHAT' };
  }

  const text = (msg.text || msg.caption || '').trim();
  const photos = Array.isArray(msg.photo) ? msg.photo : [];
  const hasPhoto = photos.length > 0;
  const lowerCmd = text.toLowerCase();

  if (!hasPhoto && (lowerCmd === '/dashboard' || lowerCmd === '/panel' || lowerCmd === 'dashboard' || lowerCmd === 'panel')) {
    return sendDashboardLink(botToken, chatId, config, deps.sendMessage);
  }

  let state = await deps.storage.loadLedgerAsync(localLedgerPath);

  if (!hasPhoto && lowerCmd === '/checkin') {
    const reply = buildDailyCheckInMessage(state);
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (!hasPhoto && (lowerCmd === '/proyeccion' || lowerCmd === '/proyección' || lowerCmd === '/plan')) {
    const f = engine.formatMoneyVE;
    const proj = engine.getFinancialProjection(state);
    const lines = [
      `📈 *Proyección ${proj.currentMonth}* (Tasa BCV: ${proj.bcvRate > 0 ? `${f(proj.bcvRate)} Bs/$` : 'Sin definir'})`,
      `• Ingresos este mes: *$${f(proj.incomeThisMonthUsd)}* (mes anterior: $${f(proj.incomePrevMonthUsd)})`,
      `• Gastos este mes: *$${f(proj.expensesThisMonthUsd)}*`,
      `• Gastos fijos mensuales: *$${f(proj.fixedMonthlyTotalUsd)}* (pendientes este mes: *$${f(proj.fixedPendingThisMonthUsd)}*)`,
      `• Cashea próximos 30 días: *$${f(proj.casheaDueNext30DaysUsd)}*`
    ];
    if (proj.goalsProjection.length > 0) {
      lines.push('');
      lines.push('🎯 *Metas activas:*');
      for (const g of proj.goalsProjection) {
        const bsTxt = g.requiredMonthlyBs > 0 ? ` (~${f(g.requiredMonthlyBs)} Bs)` : '';
        lines.push(`• ${escapeMd(g.name)}: faltan *$${f(g.remainingUsd)}* → guardar *$${f(g.requiredMonthlyUsd)}/mes*${bsTxt} (~$${f(g.recommendedPerPayWindowUsd)} por cobro)`);
      }
    }
    const sent = await deps.sendMessage(botToken, chatId, lines.join('\n'));
    return { ignored: false, sent, reply: lines.join('\n') };
  }

  if (!hasPhoto && lowerCmd === '/bcv') {
    const bcv = await deps.fetchBcvRate();
    let reply;
    if (!bcv.ok) {
      reply = `⚠️ No pude consultar la tasa BCV (${escapeMd(bcv.error)}). Puedes fijarla manual con \`/tasa 926.36\`.`;
    } else {
      const next = engine.setBcvRate(state, bcv.rate, bcv.source);
      await deps.storage.saveLedgerAsync(next, localLedgerPath);
      reply = `✅ Tasa BCV sincronizada: *${engine.formatMoneyVE(next.bcvRate)} Bs/$* (${bcv.source}).`;
    }
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (!hasPhoto && lowerCmd === '/paralelo') {
    const par = await deps.fetchParallelRate();
    let reply;
    if (!par.ok) {
      reply = `⚠️ No pude consultar la tasa paralela (${escapeMd(par.error)}). Puedes fijarla manual con \`/paralelo 950\`.`;
    } else {
      const next = engine.setParallelRate(state, par.rate, par.source);
      await deps.storage.saveLedgerAsync(next, localLedgerPath);
      reply = `✅ Tasa paralela sincronizada: *${engine.formatMoneyVE(next.parallelRate)} Bs/$* (${par.source}).`;
    }
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (!hasPhoto && text) {
    try {
      const parsed = handleBotCommand(state, text);
      if (parsed.matched !== false) {
        if (parsed.state !== state) {
          await deps.storage.saveLedgerAsync(parsed.state, localLedgerPath);
        }
        let reply = parsed.reply;
        if (!allowedChatId) {
          reply += `\n\n🔒 Tu \`TELEGRAM_CHAT_ID\` es: \`${chatId}\`\nAgrégalo a tu archivo \`.env\` para bloquear el bot solo para ti.`;
        }
        const sent = await deps.sendMessage(botToken, chatId, reply);
        return { ignored: false, sent, reply };
      }
    } catch (err) {
      const reply = `❌ ${escapeMd(err.message)}`;
      const sent = await deps.sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply };
    }
  }

  if (!geminiApiKey) {
    const reply = hasPhoto
      ? '⚠️ Falta `GEMINI_API_KEY` para leer imágenes.'
      : 'Para frases libres falta `GEMINI_API_KEY`. Mientras tanto usa /ayuda para ver los comandos rápidos.';
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  try {
    let imageBuffer = null;
    let mimeType = null;
    if (hasPhoto) {
      const bestPhoto = photos[photos.length - 1];
      const downloaded = await deps.downloadFile(botToken, bestPhoto.file_id);
      imageBuffer = downloaded.buffer;
      mimeType = downloaded.mimeType;
    }

    const draftIntent = await deps.interpretMessage({
      apiKey: geminiApiKey,
      model: geminiModel,
      text,
      imageBuffer,
      mimeType,
      userContext: {
        accounts: state.accounts,
        categories: state.categories,
        paySchedule: state.paySchedule,
        businessName: (state.businessConfig && state.businessConfig.name) || 'Emprendimiento'
      }
    });

    return handleGeminiIntent({
      draftIntent,
      state,
      chatId,
      allowedChatId,
      botToken,
      localLedgerPath,
      config,
      storage: deps.storage,
      sendMessage: deps.sendMessage,
      adviseFn: deps.askFinancialAdvisor
    });
  } catch (err) {
    const reply = `❌ No pude procesar el mensaje con Gemini: ${escapeMd(err.message)}`;
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }
}

async function processTelegramUpdate(update, config = {}, customDeps = {}) {
  const deps = {
    storage: customDeps.storage || repo,
    fetchBcvRate: customDeps.fetchBcvRate || fetchBcvRate,
    fetchParallelRate: customDeps.fetchParallelRate || fetchParallelRate,
    interpretMessage: customDeps.interpretMessage || interpretMessage,
    askFinancialAdvisor: customDeps.askFinancialAdvisor || askFinancialAdvisor,
    sendMessage: customDeps.sendMessage || sendTelegramMessage,
    editMessage: customDeps.editMessage || editTelegramMessage,
    answerCallbackQuery: customDeps.answerCallbackQuery || answerCallbackQuery,
    downloadFile: customDeps.downloadFile || downloadTelegramFile,
    securityLog: customDeps.securityLog || appendSecurityLog
  };

  if (update && update.update_id !== undefined && update.update_id !== null) {
    if (recentUpdateIds.has(update.update_id)) {
      return { ignored: true, reason: 'DUPLICATE_UPDATE' };
    }
    recentUpdateIds.add(update.update_id);
    if (recentUpdateIds.size > 500) {
      const first = recentUpdateIds.values().next().value;
      recentUpdateIds.delete(first);
    }
  }

  if (update && update.callback_query) {
    return handleCallbackQuery(update.callback_query, config, deps);
  }
  if (update && update.message) {
    return handleIncomingMessage(update.message, config, deps);
  }
  return { ignored: true, reason: 'UNSUPPORTED_UPDATE' };
}

module.exports = {
  ACCOUNT_LABELS,
  isAuthorizedChat,
  formatDateDisplay,
  formatDraftPreview,
  buildDraftKeyboard,
  executeDraftAction,
  processTelegramUpdate
};
