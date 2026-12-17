const engine = require('../core/financeEngine');
const repo = require('../storage/ledgerRepository');
const tenantStore = require('../storage/tenantStore');
const {
  isLicenseActive,
  resolveAiAccess,
  todayCaracasISO,
  normalizePackageType,
  getPackageInfo,
  getPackageAllowedModules,
  checkPackageFeatureAccess
} = require('../core/saasRules');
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

function resolveAccountLabel(accountId, accounts = null) {
  if (!accountId) return '⚠️ Por elegir';
  if (Array.isArray(accounts)) {
    const found = accounts.find(a => a.id === accountId);
    if (found) return `${found.name} (${found.currency})`;
  }
  return ACCOUNT_LABELS[accountId] || accountId;
}

function resolveAccountCurrency(accountId, accounts = null) {
  if (!accountId) return null;
  if (Array.isArray(accounts)) {
    const found = accounts.find(a => a.id === accountId);
    if (found) return found.currency;
  }
  return (accountId === 'efectivo_usd' || accountId === 'binance_usd' || String(accountId).endsWith('_usd')) ? 'USD' : 'Bs';
}

function resolveExpenseFeeBs(item, state) {
  if (!item || !item.isPagoMovil || item.waiveFee) return 0;
  const accounts = state && state.accounts ? state.accounts : null;
  const accId = item.accountId;
  if (accId && resolveAccountCurrency(accId, accounts) !== 'Bs') return 0;
  const cur = item.inputCurrency || (accId ? resolveAccountCurrency(accId, accounts) : 'Bs');
  let amountBs = Number(item.amount || 0);
  if (cur === 'USD') {
    const bcv = Number(state && state.bcvRate || 0);
    if (!(bcv > 0)) return 0;
    amountBs = engine.round2(amountBs * bcv);
  }
  return engine.calculatePagoMovilFee(state || {}, {
    amountBs,
    accountId: accId || undefined,
    isSameBank: Boolean(item.isSameBank),
    explicitFeeBs: item.explicitFeeBs,
    waiveFee: Boolean(item.waiveFee)
  });
}

function isPagoMovilFeeActiveOnDraft(draft, accounts = null) {
  if (!draft) return false;
  if (draft.action === 'expense') {
    const accCur = resolveAccountCurrency(draft.accountId, accounts);
    return accCur === 'Bs' && Boolean(draft.isPagoMovil) && !draft.waiveFee;
  }
  if (draft.action === 'batch' && Array.isArray(draft.items)) {
    return draft.items.some(it => {
      if (it.action !== 'expense') return false;
      const accCur = resolveAccountCurrency(it.accountId || draft.accountId, accounts);
      return accCur === 'Bs' && Boolean(it.isPagoMovil) && !it.waiveFee;
    });
  }
  return false;
}

function formatDraftPreview(draft, accounts = null, state = null) {
  const f = engine.formatMoneyVE;
  const accLabel = resolveAccountLabel(draft.accountId, accounts);
  const bizLabel = draft.businessName || 'Emprendimiento';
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

  if (draft.action === 'add_reminder') {
    const typeMap = { collect: 'Cobrar / Por cobrar', pay: 'Pagar / Compromiso', general: 'Recordatorio general' };
    const lines = [
      '⏰ *Confirmar recordatorio*',
      `• Qué recordar: *${escapeMd(draft.title || 'Recordatorio')}*`,
      `• Fecha: *${formatDateDisplay(draft.dueDate)}*`,
      `• Tipo: ${typeMap[draft.type] || typeMap.general}`
    ];
    if (Number(draft.amount || 0) > 0) {
      lines.push(`• Monto ref.: *${f(draft.amount)} ${draft.currency || 'USD'}*`);
    }
    if (draft.note) {
      lines.push(`• Nota: ${escapeMd(draft.note)}`);
    }
    lines.push('');
    lines.push('¿Confirmas agendar este recordatorio?');
    return lines.join('\n');
  }

  if (draft.action === 'business_sale') {
    const lines = [
      `🏪 *Venta de ${escapeMd(bizLabel)}*`,
      `• Monto: *${f(draft.amount)} ${cur}*`,
      `• Producto / Detalle: *${escapeMd(draft.description || `Venta ${bizLabel}`)}*`
    ];
    if (Number(draft.stockUnitsSold || 0) > 0) {
      lines.push(`• Unidades descontadas del stock: *${draft.stockUnitsSold}*`);
    }
    if (draft.paidNow === true) {
      lines.push('• Pago: *Ahora (Contado)*');
      lines.push(`• Cuenta destino: *${accLabel}*`);
    } else if (draft.paidNow === false) {
      lines.push('• Pago: *Paga después (Fiado / Por cobrar)*');
      lines.push(`• Cliente: *${escapeMd(draft.personName || 'Cliente')}*`);
      if (draft.dueDate) {
        lines.push(`• Fecha de cobro: *${formatDateDisplay(draft.dueDate)}*`);
      }
    } else {
      lines.push('• Pago: _Por definir (¿Contado o Fiado?)_');
      if (draft.personName) {
        lines.push(`• Cliente: ${escapeMd(draft.personName)}`);
      }
    }
    if (draft.date) {
      lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
    }
    if (draft.note) {
      lines.push(`• Nota: ${escapeMd(draft.note)}`);
    }
    lines.push('');
    if (draft.paidNow === null || draft.paidNow === undefined) {
      lines.push('👇 ¿Pagó ahora o paga después (fiado)?');
    } else if (draft.paidNow === true && !draft.accountId) {
      lines.push('👇 Elige en qué cuenta entró el pago:');
    } else {
      lines.push('¿Confirmas registrar esta venta?');
    }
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
    const batchFeeTotal = items.reduce((sum, it) => {
      if (it.action !== 'expense') return sum;
      return engine.round2(sum + resolveExpenseFeeBs({ ...it, accountId: it.accountId || draft.accountId }, state));
    }, 0);
    if (batchFeeTotal > 0) {
      lines.push(`• 📲 Comisión Pago Móvil: *${f(batchFeeTotal)} Bs*`);
    }
    lines.push(`• Cuenta: *${accLabel}*`);
    if (draft.date) lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
    lines.push('');
    lines.push(draft.accountId ? `¿Confirmas registrar estos ${items.length} movimientos?` : '👇 Elige en qué cuenta registrarlos:');
    return lines.join('\n');
  }

  const isPayableLoan = draft.action === 'loan' && draft.direction === 'payable';
  const titleByAction = {
    expense: '💸 *Confirmar gasto*',
    income: draft.isChpaReturn ? `🌽 *Confirmar retorno ${escapeMd(bizLabel)}*` : '💰 *Confirmar ingreso*',
    chpa_investment: `🌽 *Confirmar inversión en ${escapeMd(bizLabel)}*`,
    loan: isPayableLoan ? '🧾 *Confirmar deuda (Me prestaron)*' : '🤝 *Confirmar préstamo dado*',
    set_balance: '🏦 *Confirmar saldo de cuenta*'
  };

  const loanAccText = isPayableLoan && draft.noAccount
    ? 'Sin mover cuenta (solo anotar deuda)'
    : accLabel;

  const lines = [
    titleByAction[draft.action] || '📝 *Confirmar movimiento*',
    `• Monto: *${f(draft.amount)} ${cur}*`,
    `• Cuenta: *${draft.action === 'loan' ? loanAccText : accLabel}*`
  ];

  if (draft.date && draft.action !== 'set_balance') {
    lines.push(`• Fecha: *${formatDateDisplay(draft.date)}*`);
  }
  if (draft.action === 'expense') {
    lines.push(`• Categoría: ${escapeMd(draft.category)}`);
    const accCur = resolveAccountCurrency(draft.accountId, accounts);
    if (draft.isPagoMovil) {
      if (draft.waiveFee) {
        lines.push('• 📲 Pago Móvil: *Sin comisión (0,00 Bs)*');
      } else if (!draft.accountId || accCur === 'Bs') {
        const feeBs = resolveExpenseFeeBs(draft, state);
        const cfg = (state && state.pagoMovilConfig) || engine.DEFAULT_PAGO_MOVIL_CONFIG;
        if (feeBs > 0) {
          lines.push(`• 📲 Pago Móvil: *Sí* (comisión BCV ${f(cfg.ratePct)}%, mín. ${f(cfg.minFeeBs)} Bs)`);
          lines.push(`• Comisión bancaria: *${f(feeBs)} Bs*`);
          if (cur === 'Bs') {
            lines.push(`• Total a descontar: *${f(engine.round2(Number(draft.amount) + feeBs))} Bs*`);
          }
        } else {
          lines.push('• 📲 Pago Móvil: *Sí* (sin comisión aplicable)');
        }
      }
    }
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
    lines.push(`• ${draft.direction === 'payable' ? 'Acreedor' : 'Persona'}: ${escapeMd(draft.personName)}`);
    if (draft.dueDate) {
      lines.push(`• Fecha límite: *${formatDateDisplay(draft.dueDate)}*`);
    }
  }
  if (draft.description && draft.action !== 'set_balance' && draft.action !== 'loan') {
    lines.push(`• Detalle: ${escapeMd(draft.description)}`);
  } else if (draft.note) {
    lines.push(`• Nota: ${escapeMd(draft.note)}`);
  }

  lines.push('');
  const needsAccNow = draftRequiresAccount(draft) && !draft.accountId;
  lines.push(!needsAccNow ? '¿Confirmas registrar este movimiento?' : '👇 Elige en qué cuenta registrarlo:');
  return lines.join('\n');
}

function buildAccountPickerRows(draftId, accounts = null) {
  if (Array.isArray(accounts) && accounts.length > 0) {
    const rows = [];
    for (let i = 0; i < accounts.length; i += 2) {
      const pair = accounts.slice(i, i + 2).map(a => ({
        text: ACCOUNT_LABELS[a.id] || `${a.name} (${a.currency})`,
        callback_data: `draft:set_account:${draftId}:${a.id}`
      }));
      rows.push(pair);
    }
    return rows;
  }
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

function draftRequiresAccount(draftOrAction) {
  const action = typeof draftOrAction === 'string'
    ? draftOrAction
    : (draftOrAction && draftOrAction.action);
  if (
    !action ||
    action === 'set_bcv_rate' ||
    action === 'add_goal' ||
    action === 'add_fixed_expense' ||
    action === 'add_cashea' ||
    action === 'add_reminder'
  ) {
    return false;
  }
  if (typeof draftOrAction === 'object' && draftOrAction) {
    if (action === 'business_sale') {
      return draftOrAction.paidNow === true;
    }
    if (action === 'loan' && draftOrAction.direction === 'payable' && draftOrAction.noAccount) {
      return false;
    }
  }
  return true;
}

function buildDraftKeyboard(draft, forceAccountPicker = false, accounts = null) {
  if (forceAccountPicker) {
    const rows = buildAccountPickerRows(draft.id, accounts);
    if (draft.action === 'loan' && draft.direction === 'payable') {
      rows.push([{ text: '📝 Sin mover cuenta (solo deuda)', callback_data: `draft:no_account:${draft.id}` }]);
    }
    const footer = [{ text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }];
    if (draft.accountId || draft.noAccount || draft.action === 'ambiguous_movement') {
      footer.unshift({ text: '⬅️ Volver', callback_data: `draft:back:${draft.id}` });
    }
    rows.push(footer);
    return { inline_keyboard: rows };
  }

  if (draft.action === 'business_sale' && (draft.paidNow === null || draft.paidNow === undefined)) {
    return {
      inline_keyboard: [
        [
          { text: '💵 Pagó ahora', callback_data: `draft:biz_paid:${draft.id}:now` },
          { text: '📝 Paga después (Fiado)', callback_data: `draft:biz_paid:${draft.id}:later` }
        ],
        [
          { text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }
        ]
      ]
    };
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

  if (draftRequiresAccount(draft) && !draft.accountId) {
    const rows = buildAccountPickerRows(draft.id, accounts);
    if (draft.action === 'loan' && draft.direction === 'payable') {
      rows.push([{ text: '📝 Sin mover cuenta (solo deuda)', callback_data: `draft:no_account:${draft.id}` }]);
    }
    rows.push([{ text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }]);
    return { inline_keyboard: rows };
  }

  const rows = [
    [
      { text: '✅ Confirmar', callback_data: `draft:confirm:${draft.id}` },
      { text: '❌ Cancelar', callback_data: `draft:cancel:${draft.id}` }
    ]
  ];

  if (draft.action === 'business_sale') {
    rows.push([{
      text: draft.paidNow ? '📝 Cambiar a Paga después (Fiado)' : '💵 Cambiar a Pagó ahora',
      callback_data: `draft:biz_paid:${draft.id}:${draft.paidNow ? 'later' : 'now'}`
    }]);
  }

  const hasBsExpense = (
    (draft.action === 'expense' && resolveAccountCurrency(draft.accountId, accounts) === 'Bs') ||
    (draft.action === 'batch' && Array.isArray(draft.items) && draft.items.some(it => it.action === 'expense' && resolveAccountCurrency(it.accountId || draft.accountId, accounts) === 'Bs'))
  );
  if (hasBsExpense) {
    const feeOn = isPagoMovilFeeActiveOnDraft(draft, accounts);
    rows.push([{
      text: feeOn ? '💸 Quitar comisión (0 Bs)' : '📲 Marcar Pago Móvil (+comisión)',
      callback_data: `draft:toggle_pm_fee:${draft.id}`
    }]);
  }

  if (draftRequiresAccount(draft) || (draft.action === 'loan' && draft.direction === 'payable')) {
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
    parts.push(`tienes *$${f(proj.fixedPendingThisMonthUsd)}*${bsTxt} en compromisos fijos pendientes este mes`);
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
      message: `✅ Saldo actualizado en *${escapeMd(resolveAccountLabel(draft.accountId, next.accounts))}*.\nDisponible libre real: *$${f(summary.realAvailableUsd)}*.`
    };
  }

  if (draft.action === 'expense') {
    const next = engine.recordExpense(state, {
      accountId: draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      category: draft.category,
      description: draft.description,
      date: draft.date || undefined,
      isPagoMovil: Boolean(draft.isPagoMovil),
      isSameBank: Boolean(draft.isSameBank),
      explicitFeeBs: draft.explicitFeeBs,
      waiveFee: Boolean(draft.waiveFee)
    });
    const recordedMain = next.transactions[0];
    const recordedFeeBs = recordedMain && recordedMain.meta ? Number(recordedMain.meta.feeBs || 0) : 0;
    const feeLine = recordedFeeBs > 0 ? `\n📲 Comisión Pago Móvil (${engine.BANK_FEE_CATEGORY}): *${f(recordedFeeBs)} Bs*` : '';
    const summary = engine.getFinancialSummary(next);
    return {
      next,
      message: `✅ Egreso registrado (${formatDateDisplay(draft.date)}): ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).${feeLine}\nSaldo disponible: *$${f(summary.realAvailableUsd)}*.`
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
      message: `✅ Ingreso registrado (${formatDateDisplay(draft.date)}): ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).\nSaldo disponible: *$${f(summary.realAvailableUsd)}*.${buildIncomeAdviceSuffix(next)}`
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
    const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
    return {
      next,
      message: `📦 Inversión en *${escapeMd(bizName)}* registrada (${formatDateDisplay(draft.date)}).\nCapital pendiente por recuperar: *$${f(summary.chpa.capitalInvestedPendingUsd)}*.`
    };
  }

  if (draft.action === 'add_reminder') {
    const next = engine.addReminder(state, {
      title: draft.title,
      dueDate: draft.dueDate,
      type: draft.type || 'general',
      amount: draft.amount || 0,
      currency: draft.currency || 'USD',
      note: draft.note || ''
    });
    const amtTxt = Number(draft.amount || 0) > 0 ? ` (*${f(draft.amount)} ${draft.currency || 'USD'}*)` : '';
    return {
      next,
      message: `⏰ Recordatorio agendado para el *${formatDateDisplay(draft.dueDate)}*: ${escapeMd(draft.title)}${amtTxt}.`
    };
  }

  if (draft.action === 'business_sale') {
    const next = engine.recordBusinessSale(state, {
      accountId: draft.paidNow ? draft.accountId : null,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      description: draft.description,
      stockUnitsSold: draft.stockUnitsSold || 0,
      paidNow: Boolean(draft.paidNow),
      personName: draft.personName || 'Cliente',
      dueDate: draft.dueDate || null,
      note: draft.note || '',
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Emprendimiento';
    if (draft.paidNow) {
      return {
        next,
        message: `🏪 Venta de *${escapeMd(bizName)}* registrada de contado (${formatDateDisplay(draft.date)}): ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).\nCapital pendiente: *$${f(summary.chpa.capitalInvestedPendingUsd)}* · Ganancia neta: *$${f(summary.chpa.netProfitUsd)}*.`
      };
    }
    return {
      next,
      message: `📝 Fiado de *${escapeMd(bizName)}* anotado (${formatDateDisplay(draft.date)}) para *${escapeMd(draft.personName || 'Cliente')}*: ${escapeMd(draft.description)} (${f(draft.amount)} ${draft.inputCurrency || ''}).\nTotal por cobrar: *~$${f(summary.receivablesUsd)}*.`
    };
  }

  if (draft.action === 'loan') {
    const direction = draft.direction === 'payable' ? 'payable' : 'receivable';
    const next = engine.recordLoan(state, {
      direction,
      personName: draft.personName,
      accountId: draft.noAccount ? null : draft.accountId,
      amount: draft.amount,
      inputCurrency: draft.inputCurrency || undefined,
      note: draft.note || '',
      dueDate: draft.dueDate || null,
      date: draft.date || undefined
    });
    const summary = engine.getFinancialSummary(next);
    if (direction === 'payable') {
      return {
        next,
        message: `🧾 Deuda registrada (${formatDateDisplay(draft.date)}) con ${escapeMd(draft.personName)}.\nTotal que debes: *~$${f(summary.payablesUsd)}*.`
      };
    }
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
    const parsed = handleBotCommand(state, queryMap[draftIntent.queryType] || '/saldo', { packageType: config.packageType || 'full' });
    let reply = parsed.reply;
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

  const draftFeatureMap = {
    add_cashea: 'credits',
    cashea_purchase: 'credits',
    add_goal: 'goals',
    add_fixed_expense: 'fixed',
    chpa_investment: 'business',
    business_sale: 'business'
  };
  const draftPkgType = normalizePackageType(config.packageType, 'full');
  const reqFeat = draftFeatureMap[draftIntent.action];
  if (reqFeat) {
    const featCheck = checkPackageFeatureAccess(draftPkgType, reqFeat);
    if (!featCheck.allowed) {
      const reply = `🔒 ${featCheck.message}`;
      const sent = await sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply, blockedByPackage: true };
    }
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
    userId: config.userId || null,
    businessName: (state.businessConfig && state.businessConfig.name) || 'Emprendimiento',
    ...effectiveIntent,
    createdAt: new Date().toISOString()
  };

  await storage.saveDraftAsync(draft, localLedgerPath);
  const text = formatDraftPreview(draft, state.accounts, state);
  const replyMarkup = buildDraftKeyboard(draft, false, state.accounts);
  const sent = await sendMessage(botToken, chatId, text, { replyMarkup });
  return { ignored: false, sent, reply: text, draft };
}

function createTenantStorageAdapter(tenantStoreApi, userId, tenantOpts) {
  return {
    loadLedgerAsync: () => tenantStoreApi.loadUserLedger(userId, tenantOpts),
    saveLedgerAsync: (next) => tenantStoreApi.saveUserLedger(userId, next, tenantOpts),
    saveDraftAsync: (draft) => tenantStoreApi.saveTenantDraft(draft, tenantOpts),
    getDraftAsync: (id) => tenantStoreApi.getTenantDraft(id, tenantOpts),
    deleteDraftAsync: (id) => tenantStoreApi.deleteTenantDraft(id, tenantOpts)
  };
}

async function handleCallbackQuery(callbackQuery, config, deps) {
  const { botToken, allowedChatId, localLedgerPath, multiTenant, tenantOpts } = config;
  const chatId = callbackQuery.message && callbackQuery.message.chat && callbackQuery.message.chat.id;
  const messageId = callbackQuery.message && callbackQuery.message.message_id;

  if (!chatId) return { ignored: true, reason: 'NO_CHAT' };

  let activeStorage = deps.storage;
  let tenantUser = null;
  if (multiTenant) {
    tenantUser = await deps.tenantStore.getRawUserByChatId(chatId, tenantOpts);
    if (!tenantUser) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Tu Telegram no está vinculado.');
      return { ignored: true, reason: 'UNLINKED_CHAT' };
    }
    const license = isLicenseActive(tenantUser);
    if (!license.active) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Suscripción vencida o suspendida.');
      return { ignored: true, reason: license.reason };
    }
    activeStorage = createTenantStorageAdapter(deps.tenantStore, tenantUser.id, tenantOpts);
  } else if (!isAuthorizedChat(chatId, allowedChatId)) {
    await deps.securityLog('TELEGRAM_UNAUTHORIZED', `Botón ignorado de chat_id=${chatId}`);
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

  const draft = await activeStorage.getDraftAsync(draftId, localLedgerPath);
  if (!draft) {
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Este borrador ya expiró o fue procesado.');
    await deps.editMessage(botToken, chatId, messageId, '⌛ Este borrador ya fue procesado o expiró.');
    return { ignored: false, expired: true };
  }

  if (multiTenant && (draft.userId !== tenantUser.id || String(draft.chatId) !== String(chatId))) {
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'No autorizado para este borrador.');
    return { ignored: true, reason: 'CROSS_TENANT_DRAFT_BLOCKED' };
  }

  let tenantAccounts = null;
  let loadedState = null;
  if ((multiTenant || action !== 'cancel') && typeof activeStorage.loadLedgerAsync === 'function') {
    loadedState = await activeStorage.loadLedgerAsync(localLedgerPath);
    tenantAccounts = loadedState && loadedState.accounts ? loadedState.accounts : null;
  }

  if (action === 'cancel') {
    await activeStorage.deleteDraftAsync(draftId, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cancelado');
    await deps.editMessage(botToken, chatId, messageId, '❌ Operación cancelada. No se modificó ningún saldo.');
    return { ignored: false, cancelled: true };
  }

  if (action === 'pick_account') {
    await deps.answerCallbackQuery(botToken, callbackQuery.id);
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, true, tenantAccounts)
    });
    return { ignored: false };
  }

  if (action === 'back') {
    await deps.answerCallbackQuery(botToken, callbackQuery.id);
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
    });
    return { ignored: false };
  }

  if (action === 'toggle_pm_fee') {
    const currentlyActive = isPagoMovilFeeActiveOnDraft(draft, tenantAccounts);
    if (draft.action === 'expense') {
      if (currentlyActive) {
        draft.waiveFee = true;
      } else {
        draft.isPagoMovil = true;
        draft.waiveFee = false;
      }
    } else if (draft.action === 'batch' && Array.isArray(draft.items)) {
      draft.items = draft.items.map(it => {
        if (it.action !== 'expense') return it;
        return currentlyActive
          ? { ...it, waiveFee: true }
          : { ...it, isPagoMovil: true, waiveFee: false };
      });
    }
    await activeStorage.saveDraftAsync(draft, localLedgerPath);
    await deps.answerCallbackQuery(
      botToken,
      callbackQuery.id,
      currentlyActive ? 'Comisión quitada (0 Bs)' : 'Marcado como Pago Móvil'
    );
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
    });
    return { ignored: false, draft };
  }

  if (action === 'biz_paid') {
    draft.paidNow = extra === 'now';
    if (!draft.paidNow) {
      draft.accountId = null;
    }
    await activeStorage.saveDraftAsync(draft, localLedgerPath);
    await deps.answerCallbackQuery(
      botToken,
      callbackQuery.id,
      draft.paidNow ? 'Pagó ahora (elige cuenta si falta)' : 'Anotado como fiado (paga después)'
    );
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
    });
    return { ignored: false, draft };
  }

  if (action === 'no_account') {
    draft.noAccount = true;
    draft.accountId = null;
    await activeStorage.saveDraftAsync(draft, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Sin mover cuenta bancaria');
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
    });
    return { ignored: false, draft };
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
      category: extra === 'expense' ? ((tenantAccounts && loadedState && loadedState.categories && loadedState.categories[0]) || 'Personal / Salidas') : undefined,
      description: it.description || (extra === 'income' ? 'Ingreso' : 'Gasto'),
      date: it.date || draft.date,
      ...(extra === 'expense' ? {
        isPagoMovil: Boolean(it.isPagoMovil),
        isSameBank: typeof it.isSameBank === 'boolean' ? it.isSameBank : null,
        explicitFeeBs: it.explicitFeeBs !== undefined ? it.explicitFeeBs : null
      } : {})
    }));
    let updatedDraft;
    if (converted.length === 1) {
      updatedDraft = {
        id: draft.id,
        chatId: draft.chatId,
        userId: draft.userId || null,
        businessName: draft.businessName || 'Emprendimiento',
        createdAt: draft.createdAt,
        ...converted[0]
      };
    } else {
      updatedDraft = {
        id: draft.id,
        chatId: draft.chatId,
        userId: draft.userId || null,
        businessName: draft.businessName || 'Emprendimiento',
        createdAt: draft.createdAt,
        action: 'batch',
        accountId: draft.accountId || converted[0].accountId || null,
        date: draft.date,
        items: converted
      };
    }
    await activeStorage.saveDraftAsync(updatedDraft, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, extra === 'income' ? 'Marcado como ingreso' : 'Marcado como gasto');
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(updatedDraft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(updatedDraft, false, tenantAccounts)
    });
    return { ignored: false, draft: updatedDraft };
  }

  if (action === 'set_account') {
    const matchedAcc = Array.isArray(tenantAccounts)
      ? tenantAccounts.find(a => a.id === extra)
      : (ACCOUNT_LABELS[extra] ? { id: extra, currency: extra === 'efectivo_usd' || extra === 'binance_usd' ? 'USD' : 'Bs' } : null);
    if (!matchedAcc) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cuenta no válida');
      return { ignored: false, invalidAccount: true };
    }
    draft.accountId = extra;
    draft.noAccount = false;
    if (!draft.inputCurrency) {
      draft.inputCurrency = matchedAcc.currency === 'USD' ? 'USD' : 'Bs';
    }
    if (Array.isArray(draft.items)) {
      draft.items = draft.items.map(it => ({
        ...it,
        accountId: extra,
        inputCurrency: it.inputCurrency || (matchedAcc.currency === 'USD' ? 'USD' : 'Bs')
      }));
    }
    await activeStorage.saveDraftAsync(draft, localLedgerPath);
    await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Cuenta actualizada');
    await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
      replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
    });
    return { ignored: false, draft };
  }

  if (action === 'confirm') {
    if (draft.action === 'business_sale' && (draft.paidNow === null || draft.paidNow === undefined)) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Indica si pagó ahora o paga después');
      await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
        replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts)
      });
      return { ignored: false };
    }

    if (draftRequiresAccount(draft) && !draft.accountId) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Primero elige una cuenta');
      await deps.editMessage(botToken, chatId, messageId, formatDraftPreview(draft, tenantAccounts, loadedState), {
        replyMarkup: buildDraftKeyboard(draft, true, tenantAccounts)
      });
      return { ignored: false };
    }

    let state = loadedState || await activeStorage.loadLedgerAsync(localLedgerPath);

    if (state.bcvRate <= 0 && draftRequiresAccount(draft) && draft.action !== 'set_balance') {
      const bcv = await deps.fetchBcvRate();
      if (bcv.ok) {
        state = engine.setBcvRate(state, bcv.rate, bcv.source);
      }
    }

    try {
      const result = executeDraftAction(state, draft);
      const claimed = await activeStorage.deleteDraftAsync(draftId, localLedgerPath);
      if (claimed === false) {
        await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Ya había sido procesado.');
        return { ignored: false, duplicate: true };
      }
      await activeStorage.saveLedgerAsync(result.next, localLedgerPath);
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'Registrado');
      await deps.editMessage(botToken, chatId, messageId, result.message);
      return { ignored: false, confirmed: true, reply: result.message };
    } catch (err) {
      await deps.answerCallbackQuery(botToken, callbackQuery.id, 'No se pudo registrar');
      await deps.editMessage(
        botToken,
        chatId,
        messageId,
        `${formatDraftPreview(draft, tenantAccounts, state)}\n\n⚠️ *No se pudo registrar:* ${escapeMd(err.message)}`,
        { replyMarkup: buildDraftKeyboard(draft, false, tenantAccounts) }
      );
      return { ignored: false, error: err.message };
    }
  }

  await deps.answerCallbackQuery(botToken, callbackQuery.id);
  return { ignored: false };
}

async function handleIncomingMessage(msg, config, deps) {
  const { botToken, allowedChatId, geminiApiKey, geminiModel, localLedgerPath, multiTenant, tenantOpts } = config;
  const chatId = msg.chat && msg.chat.id;
  if (!chatId) return { ignored: true, reason: 'NO_CHAT' };

  const text = (msg.text || msg.caption || '').trim();
  const photos = Array.isArray(msg.photo) ? msg.photo : [];
  const hasPhoto = photos.length > 0;
  const lowerCmd = text.toLowerCase();

  let activeStorage = deps.storage;
  let activeAllowedChatId = allowedChatId;
  let tenantUser = null;
  let effectiveConfig = config;

  if (multiTenant) {
    const startDeepMatch = !hasPhoto
      ? text.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{4,24})$/i)
      : null;
    if (startDeepMatch || (!hasPhoto && /^\/vincular(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text))) {
      const code = startDeepMatch ? startDeepMatch[1] : (text.split(/\s+/)[1] || '');
      if (!code) {
        const reply = 'Usa `/vincular TU_CODIGO` (el código de 6 caracteres que ves en tu Panel Web → Bot Telegram).';
        const sent = await deps.sendMessage(botToken, chatId, reply);
        return { ignored: false, sent, reply };
      }
      try {
        const linkedUser = await deps.tenantStore.linkTelegramChatByCode(code, chatId, tenantOpts);
        const linkedPkg = getPackageInfo(linkedUser.packageType).label;
        const allowedLinked = getPackageAllowedModules(linkedUser.packageType);
        const cmdHint = allowedLinked.businessEnabled
          ? '`/gasto`, `/ingreso`, `/saldo`, `/vendi`, `/fie` o `/ayuda`'
          : '`/gasto`, `/ingreso`, `/saldo`, `/cambiar`, `cashea` o `/ayuda`';
        const reply = `✅ *¡Cuenta vinculada automáticamente a ${escapeMd(linkedUser.name)}!*\nPaquete: *${escapeMd(linkedPkg)}* · Plan: *${escapeMd(linkedUser.planTier)}*\nYa puedes usar ${cmdHint}.`;
        const sent = await deps.sendMessage(botToken, chatId, reply);
        return { ignored: false, sent, reply, linkedUserId: linkedUser.id };
      } catch (err) {
        const reply = `❌ ${escapeMd(err.message)}`;
        const sent = await deps.sendMessage(botToken, chatId, reply);
        return { ignored: false, sent, reply };
      }
    }

    tenantUser = await deps.tenantStore.getRawUserByChatId(chatId, tenantOpts);

    if (!hasPhoto && (lowerCmd === '/start' || lowerCmd === 'start')) {
      const reply = tenantUser
        ? `👋 ¡Hola *${escapeMd(tenantUser.name)}*! Tu Telegram ya está conectado a tu cuenta.\nEscribe \`/ayuda\` para ver los comandos o \`/dashboard\` para abrir tu panel.`
        : '👋 ¡Bienvenido a *Billetera $ / Bs*!\n\nPara conectar tu cuenta privada:\n1. Inicia sesión o solicita acceso en el Panel Web.\n2. Copia tu código en *Bot Telegram* y envíalo aquí así:\n`/vincular TU_CODIGO`';
      const sent = await deps.sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply };
    }

    if (!tenantUser) {
      const reply = '🔒 Este chat aún no está vinculado a ninguna cuenta.\nRegístrate o entra al Panel Web y envía `/vincular TU_CODIGO` aquí para comenzar.';
      const sent = await deps.sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply, unlinked: true };
    }

    if (!hasPhoto && lowerCmd === '/desvincular') {
      await deps.tenantStore.unlinkTelegramChat(tenantUser.id, chatId, tenantOpts);
      const reply = '🔓 Este chat fue desvinculado de tu cuenta. Puedes volver a conectarlo en cualquier momento con `/vincular`.';
      const sent = await deps.sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply };
    }

    const license = isLicenseActive(tenantUser);
    if (!license.active) {
      const reply = '⏳ *Tu suscripción o período de prueba venció / está suspendido.*\nAbre el Panel Web para reportar tu pago o renovar y reactivar tu bot al instante.';
      const sent = await deps.sendMessage(botToken, chatId, reply);
      return { ignored: false, sent, reply, licenseExpired: true };
    }

    const activeTenantPkg = normalizePackageType(tenantUser.packageType, 'full');
    activeStorage = createTenantStorageAdapter(deps.tenantStore, tenantUser.id, tenantOpts);
    activeAllowedChatId = String(chatId);
    effectiveConfig = {
      ...config,
      userId: tenantUser.id,
      packageType: activeTenantPkg,
      hasDashboardPin: true
    };
  } else if (!isAuthorizedChat(chatId, allowedChatId)) {
    await deps.securityLog('TELEGRAM_UNAUTHORIZED', `Mensaje ignorado de chat_id=${chatId}`);
    return { ignored: true, reason: 'UNAUTHORIZED_CHAT' };
  }

  if (!hasPhoto && (lowerCmd === '/dashboard' || lowerCmd === '/panel' || lowerCmd === 'dashboard' || lowerCmd === 'panel')) {
    return sendDashboardLink(botToken, chatId, effectiveConfig, deps.sendMessage);
  }

  let state = await activeStorage.loadLedgerAsync(localLedgerPath);
  const activePkgType = effectiveConfig.packageType || 'full';
  if (multiTenant) {
    state = engine.applyPackageConstraints(state, getPackageAllowedModules(activePkgType));
  }

  if (!hasPhoto && lowerCmd === '/checkin') {
    const reply = buildDailyCheckInMessage(state, undefined, { packageType: activePkgType });
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (!hasPhoto && (lowerCmd === '/proyeccion' || lowerCmd === '/proyección' || lowerCmd === '/plan')) {
    const f = engine.formatMoneyVE;
    const proj = engine.getFinancialProjection(state);
    const lines = [
      `📈 *Proyección ${proj.currentMonth}* (Tasa BCV: ${proj.bcvRate > 0 ? `${f(proj.bcvRate)} Bs/$` : 'Sin definir'})`,
      `• Ingresos netos este mes: *$${f(proj.incomeThisMonthUsd)}* (mes anterior: $${f(proj.incomePrevMonthUsd)})`,
      `• Egresos este mes: *$${f(proj.expensesThisMonthUsd)}*`,
      `• Compromisos fijos mensuales: *$${f(proj.fixedMonthlyTotalUsd)}* (pendientes este mes: *$${f(proj.fixedPendingThisMonthUsd)}*)`,
      `• Obligaciones Cashea (30 días): *$${f(proj.casheaDueNext30DaysUsd)}*`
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
      await activeStorage.saveLedgerAsync(next, localLedgerPath);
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
      await activeStorage.saveLedgerAsync(next, localLedgerPath);
      reply = `✅ Tasa paralela sincronizada: *${engine.formatMoneyVE(next.parallelRate)} Bs/$* (${par.source}).`;
    }
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }

  if (!hasPhoto && text) {
    try {
      const parsed = handleBotCommand(state, text, { packageType: activePkgType });
      if (parsed.matched !== false) {
        if (parsed.state !== state) {
          await activeStorage.saveLedgerAsync(parsed.state, localLedgerPath);
        }
        let reply = parsed.reply;
        if (!activeAllowedChatId) {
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

  let activeGeminiKey = geminiApiKey;
  let aiAccess = { allowed: Boolean(geminiApiKey), isOwnKey: false, countTowardsManagedQuota: false };
  if (multiTenant) {
    aiAccess = resolveAiAccess(tenantUser, {
      serverGeminiKey: geminiApiKey,
      encryptionSecret: config.encryptionSecret,
      dailyLimit: config.dailyAiLimit
    });
    if (!aiAccess.allowed) {
      const sent = await deps.sendMessage(botToken, chatId, aiAccess.message);
      return { ignored: false, sent, reply: aiAccess.message, aiBlocked: aiAccess.reason };
    }
    activeGeminiKey = aiAccess.apiKey;
  } else if (!activeGeminiKey) {
    const reply = hasPhoto
      ? '⚠️ Para leer comprobantes o facturas en foto se requiere `GEMINI_API_KEY` (Plan Pro).'
      : 'Sin API Gemini puedes escribir natural indicando cuenta o usar comandos, ej:\n• `gaste 500bs bdv almuerzo`\n• `vendi 15$ binance 3 helados`\n• `fie 10$ maria helados`\n• `recordar 2026-12-20 cobrar maria`\n• `/consejo` o `/saldo` o `/ayuda`';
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
      apiKey: activeGeminiKey,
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

    if (multiTenant && aiAccess.countTowardsManagedQuota) {
      await deps.tenantStore.incrementUserAiUsage(tenantUser.id, todayCaracasISO(), tenantOpts);
    }

    return handleGeminiIntent({
      draftIntent,
      state,
      chatId,
      allowedChatId: activeAllowedChatId,
      botToken,
      localLedgerPath,
      config: { ...effectiveConfig, geminiApiKey: activeGeminiKey },
      storage: activeStorage,
      sendMessage: deps.sendMessage,
      adviseFn: deps.askFinancialAdvisor
    });
  } catch (err) {
    const reply = aiAccess.isOwnKey
      ? `❌ Tu propia clave de Gemini falló o alcanzó su límite (${escapeMd(err.message)}). Revisa tu clave en el Panel Web; mientras tanto los comandos rápidos (\`/gasto\`, \`/ingreso\`, \`/ayuda\`) siguen funcionando.`
      : `❌ No pude procesar el mensaje con Gemini: ${escapeMd(err.message)}`;
    const sent = await deps.sendMessage(botToken, chatId, reply);
    return { ignored: false, sent, reply };
  }
}

async function processTelegramUpdate(update, config = {}, customDeps = {}) {
  const deps = {
    storage: customDeps.storage || repo,
    tenantStore: customDeps.tenantStore || tenantStore,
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
