const https = require('https');
const { CATEGORIES, parseMoney } = require('../core/financeEngine');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite'
];

const VALID_ACTIONS = new Set([
  'expense',
  'income',
  'chpa_investment',
  'business_sale',
  'loan',
  'add_reminder',
  'batch',
  'ambiguous_movement',
  'add_goal',
  'add_fixed_expense',
  'add_cashea',
  'set_bcv_rate',
  'set_balance',
  'advise',
  'query',
  'unknown'
]);

const ACCOUNT_MAP = {
  efectivo_usd: 'efectivo_usd',
  efectivo: 'efectivo_usd',
  cash: 'efectivo_usd',
  usd: 'efectivo_usd',
  bdv_bs: 'bdv_bs',
  bdv: 'bdv_bs',
  banco_de_venezuela: 'bdv_bs',
  venezuela: 'bdv_bs',
  '0102': 'bdv_bs',
  banesco_bs: 'banesco_bs',
  banesco: 'banesco_bs',
  '0134': 'banesco_bs',
  mercantil_bs: 'mercantil_bs',
  mercantil: 'mercantil_bs',
  '0105': 'mercantil_bs',
  binance_usd: 'binance_usd',
  binance: 'binance_usd',
  usdt: 'binance_usd'
};

function todayCaracasISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeDateISO(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const candidate = `${iso[1]}-${iso[2]}-${iso[3]}`;
    const dt = new Date(`${candidate}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === candidate) {
      return candidate;
    }
  }
  const latam = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (latam) {
    const dd = latam[1].padStart(2, '0');
    const mm = latam[2].padStart(2, '0');
    const yyyy = latam[3];
    const candidate = `${yyyy}-${mm}-${dd}`;
    const dt = new Date(`${candidate}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === candidate) {
      return candidate;
    }
  }
  return null;
}

function normalizeAccountId(raw, allowedAccounts = null) {
  if (!raw) return null;
  const key = String(raw)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '_');
  if (Array.isArray(allowedAccounts)) {
    const customMatch = allowedAccounts.find(a => a.id.toLowerCase() === key || a.name.toLowerCase() === String(raw).trim().toLowerCase());
    if (customMatch) return customMatch.id;
  }
  return ACCOUNT_MAP[key] || null;
}

function normalizeCurrency(raw, accountId) {
  if (raw) {
    const c = String(raw).trim().toUpperCase();
    if (c === 'USD' || c === '$' || c === 'DOLARES' || c === 'DÓLARES') return 'USD';
    if (c === 'BS' || c === 'VES' || c === 'BOLIVARES' || c === 'BOLÍVARES') return 'Bs';
  }
  if (accountId === 'efectivo_usd' || accountId === 'binance_usd' || String(accountId || '').endsWith('_usd')) return 'USD';
  if (accountId) return 'Bs';
  return null;
}

function normalizeCategory(raw, allowedCategories = null) {
  const list = Array.isArray(allowedCategories) && allowedCategories.length > 0 ? allowedCategories : CATEGORIES;
  const fallback = list[0] || 'Personal / Salidas';
  if (!raw) return list.includes('Personal / Salidas') ? 'Personal / Salidas' : fallback;
  const found = list.find(c => c.toLowerCase() === String(raw).trim().toLowerCase());
  return found || (list.includes('Personal / Salidas') ? 'Personal / Salidas' : fallback);
}

function extractJsonFromText(rawText) {
  const cleaned = String(rawText || '').trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  return JSON.parse(candidate);
}

/**
 * Valida y normaliza el borrador devuelto por Gemini.
 * Nunca calcula ni modifica saldos.
 */
function normalizeGeminiDraft(raw, userContext = null) {
  if (!raw || typeof raw !== 'object') {
    return { action: 'unknown', reply: 'No pude interpretar ese mensaje.' };
  }
  const allowedAccounts = userContext && Array.isArray(userContext.accounts) ? userContext.accounts : null;
  const allowedCategories = userContext && Array.isArray(userContext.categories) ? userContext.categories : null;
  const bizName = (userContext && userContext.businessName) || 'Emprendimiento';

  const action = VALID_ACTIONS.has(raw.action) ? raw.action : 'unknown';

  if (action === 'query') {
    const allowedQueries = new Set(['saldo', 'cashea', 'cachapa', 'prestamos', 'ayuda', 'dashboard']);
    const queryType = allowedQueries.has(raw.queryType) ? raw.queryType : 'saldo';
    return { action: 'query', queryType };
  }

  if (action === 'unknown') {
    return {
      action: 'unknown',
      reply: String(raw.reply || 'No identifiqué un movimiento financiero claro. Dime monto, motivo o manda una foto de factura/Pago Móvil.')
    };
  }

  if (action === 'set_bcv_rate') {
    const rate = parseMoney(raw.rate ?? raw.amount);
    if (!Number.isFinite(rate) || rate <= 0) {
      return { action: 'unknown', reply: 'No detecté un valor numérico válido para la tasa BCV.' };
    }
    return { action: 'set_bcv_rate', rate };
  }

  if (action === 'add_goal') {
    const name = String(raw.name || raw.description || '').trim();
    const targetUsd = parseMoney(raw.targetUsd ?? raw.amount);
    if (!name || !Number.isFinite(targetUsd) || targetUsd <= 0) {
      return {
        action: 'unknown',
        reply: 'Para crear una meta dime el nombre y el monto objetivo en $ (ej. "meta de 10000$ en 5 años").'
      };
    }
    return {
      action: 'add_goal',
      name,
      targetUsd,
      deadline: normalizeDateISO(raw.deadline || raw.date) || null
    };
  }

  if (action === 'add_fixed_expense') {
    const description = String(raw.description || raw.name || '').trim();
    const amountUsd = parseMoney(raw.amountUsd ?? raw.amount);
    if (!description || !Number.isFinite(amountUsd) || amountUsd <= 0) {
      return {
        action: 'unknown',
        reply: 'Para agregar un gasto fijo mensual dime el concepto y el monto en $ (ej. "gasto fijo de 38$ internet").'
      };
    }
    const dueDay = parseInt(raw.dueDay, 10);
    return {
      action: 'add_fixed_expense',
      description,
      amountUsd,
      category: normalizeCategory(raw.category || 'Casa'),
      dueDay: Number.isFinite(dueDay) && dueDay >= 1 && dueDay <= 31 ? dueDay : 1
    };
  }

  if (action === 'add_cashea') {
    const rawDebts = Array.isArray(raw.debts) && raw.debts.length > 0
      ? raw.debts
      : (raw.description ? [{ description: raw.description, installments: raw.installments }] : []);
    const debts = [];
    for (const d of rawDebts) {
      if (!d || typeof d !== 'object') continue;
      const desc = String(d.description || d.store || '').trim();
      const rawInst = Array.isArray(d.installments) && d.installments.length > 0
        ? d.installments
        : (d.amountUsd !== undefined || d.amount !== undefined
            ? [{ number: d.number, amountUsd: d.amountUsd ?? d.amount, dueDate: d.dueDate || d.date }]
            : []);
      const installments = [];
      for (const q of rawInst) {
        const amt = parseMoney(q && (q.amountUsd ?? q.amount));
        if (!Number.isFinite(amt) || amt <= 0) continue;
        const num = parseInt(q.number, 10);
        installments.push({
          number: Number.isFinite(num) && num > 0 ? num : installments.length + 1,
          amountUsd: amt,
          dueDate: normalizeDateISO(q.dueDate || q.date) || todayCaracasISO()
        });
      }
      if (desc && installments.length > 0) {
        debts.push({ description: desc, installments });
      }
    }
    if (debts.length === 0) {
      return { action: 'unknown', reply: 'No pude leer las cuotas de Cashea. Dime tienda, monto en $ y fecha.' };
    }
    return { action: 'add_cashea', debts };
  }

  if (action === 'advise') {
    return {
      action: 'advise',
      question: String(raw.question || raw.reply || 'Analiza mi situación financiera actual y mi meta.').trim()
    };
  }

  if (action === 'batch') {
    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const fallbackAcc = normalizeAccountId(raw.accountId || raw.account, allowedAccounts);
    const fallbackDate = normalizeDateISO(raw.date);
    const items = [];
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') continue;
      const merged = {
        ...entry,
        accountId: entry.accountId || entry.account || fallbackAcc,
        currency: entry.currency || entry.inputCurrency || raw.currency || raw.inputCurrency,
        date: entry.date || fallbackDate
      };
      const normItem = normalizeGeminiDraft(merged, userContext);
      if (['expense', 'income', 'chpa_investment', 'loan'].includes(normItem.action)) {
        items.push(normItem);
      }
    }
    if (items.length === 0) {
      return { action: 'unknown', reply: 'No pude extraer montos válidos de esa lista o imagen.' };
    }
    if (items.length === 1) return items[0];
    const sharedAcc = fallbackAcc || items.every(i => i.accountId === items[0].accountId) ? (fallbackAcc || items[0].accountId) : null;
    return {
      action: 'batch',
      accountId: sharedAcc || null,
      date: items[0].date || todayCaracasISO(),
      items
    };
  }

  if (action === 'ambiguous_movement') {
    const fallbackAcc = normalizeAccountId(raw.accountId || raw.account, allowedAccounts);
    const fallbackDate = normalizeDateISO(raw.date) || todayCaracasISO();
    const rawItems = Array.isArray(raw.items) && raw.items.length > 0
      ? raw.items
      : [{ amount: raw.amount, currency: raw.currency || raw.inputCurrency, description: raw.description, accountId: fallbackAcc, date: fallbackDate }];
    const items = [];
    for (const entry of rawItems) {
      const amt = parseMoney(entry && entry.amount);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      const acc = normalizeAccountId((entry && (entry.accountId || entry.account)) || fallbackAcc, allowedAccounts);
      const rawFee = entry && (entry.feeBs ?? entry.explicitFeeBs ?? raw.feeBs);
      const parsedFee = (rawFee !== undefined && rawFee !== null && String(rawFee).trim() !== '') ? parseMoney(rawFee) : null;
      items.push({
        amount: amt,
        inputCurrency: normalizeCurrency((entry && (entry.currency || entry.inputCurrency)) || raw.currency, acc),
        accountId: acc,
        description: String((entry && entry.description) || raw.description || 'Movimiento').trim(),
        date: normalizeDateISO((entry && entry.date) || fallbackDate) || fallbackDate,
        isPagoMovil: Boolean(entry && (entry.isPagoMovil !== undefined ? entry.isPagoMovil : raw.isPagoMovil)),
        isSameBank: typeof (entry && entry.isSameBank) === 'boolean' ? entry.isSameBank : (typeof raw.isSameBank === 'boolean' ? raw.isSameBank : null),
        explicitFeeBs: Number.isFinite(parsedFee) && parsedFee >= 0 ? Math.round((parsedFee + Number.EPSILON) * 100) / 100 : null
      });
    }
    if (items.length === 0) {
      return { action: 'unknown', reply: 'No detecté montos válidos mayores a 0.' };
    }
    return {
      action: 'ambiguous_movement',
      accountId: fallbackAcc || items[0].accountId || null,
      date: items[0].date,
      items
    };
  }

  if (action === 'add_reminder') {
    const title = String(raw.title || raw.description || '').trim();
    if (!title) {
      return { action: 'unknown', reply: 'Dime qué quieres que te recuerde y para qué fecha (ej. "recuérdame el 15/12 cobrar $20 a Luis").' };
    }
    const rawAmt = raw.amount !== undefined && raw.amount !== null ? parseMoney(raw.amount) : 0;
    const remTypes = new Set(['collect', 'pay', 'general']);
    return {
      action: 'add_reminder',
      title,
      dueDate: normalizeDateISO(raw.dueDate || raw.date) || todayCaracasISO(),
      type: remTypes.has(raw.type) ? raw.type : 'general',
      amount: Number.isFinite(rawAmt) && rawAmt > 0 ? rawAmt : 0,
      currency: normalizeCurrency(raw.currency || raw.inputCurrency) || 'USD'
    };
  }

  const accountId = normalizeAccountId(raw.accountId || raw.account, allowedAccounts);
  const amount = parseMoney(raw.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      action: 'unknown',
      reply: 'No pude detectar un monto válido mayor a 0. Por favor indícame el monto.'
    };
  }

  const currency = normalizeCurrency(raw.currency || raw.inputCurrency, accountId);
  const description = String(raw.description || '').trim() || 'Movimiento';
  const date = normalizeDateISO(raw.date) || todayCaracasISO();

  if (action === 'set_balance') {
    return {
      action: 'set_balance',
      accountId,
      amount,
      currency
    };
  }

  if (action === 'expense') {
    const rawFee = raw.feeBs ?? raw.explicitFeeBs;
    const parsedFee = (rawFee !== undefined && rawFee !== null && String(rawFee).trim() !== '') ? parseMoney(rawFee) : null;
    return {
      action: 'expense',
      accountId,
      amount,
      inputCurrency: currency,
      category: normalizeCategory(raw.category, allowedCategories),
      description,
      date,
      isPagoMovil: Boolean(raw.isPagoMovil),
      isSameBank: typeof raw.isSameBank === 'boolean' ? raw.isSameBank : null,
      explicitFeeBs: Number.isFinite(parsedFee) && parsedFee >= 0 ? Math.round((parsedFee + Number.EPSILON) * 100) / 100 : null
    };
  }

  if (action === 'income') {
    const customScheduleIds = userContext && Array.isArray(userContext.paySchedule)
      ? userContext.paySchedule.map(s => s.id)
      : [];
    const validSchedules = new Set(['tramo_15_17', 'tramo_21_24', 'tramo_30_05', ...customScheduleIds]);
    return {
      action: 'income',
      accountId,
      amount,
      inputCurrency: currency,
      description,
      isChpaReturn: Boolean(raw.isChpaReturn),
      payScheduleId: validSchedules.has(raw.payScheduleId) ? raw.payScheduleId : null,
      date
    };
  }

  if (action === 'chpa_investment') {
    const units = Number(raw.stockUnitsAdded);
    return {
      action: 'chpa_investment',
      accountId,
      amount,
      inputCurrency: currency,
      description: description === 'Movimiento' ? `Inversión ${bizName}` : description,
      stockUnitsAdded: Number.isFinite(units) && units > 0 ? Math.round(units) : 0,
      date
    };
  }

  if (action === 'business_sale') {
    const unitsSold = Number(raw.stockUnitsSold);
    const paidNow = raw.paidNow === true ? true : (raw.paidNow === false ? false : null);
    return {
      action: 'business_sale',
      accountId,
      amount,
      inputCurrency: currency,
      description: description === 'Movimiento' ? `Venta ${bizName}` : description,
      stockUnitsSold: Number.isFinite(unitsSold) && unitsSold > 0 ? Math.round(unitsSold) : 0,
      paidNow,
      personName: String(raw.personName || '').trim(),
      dueDate: normalizeDateISO(raw.dueDate) || null,
      date
    };
  }

  if (action === 'loan') {
    const personName = String(raw.personName || '').trim();
    const direction = raw.direction === 'payable' ? 'payable' : 'receivable';
    if (!personName) {
      return {
        action: 'unknown',
        reply: direction === 'payable'
          ? 'Detecté una deuda, pero falta el nombre de a quién le debes.'
          : 'Detecté un préstamo, pero falta el nombre de la persona.'
      };
    }
    return {
      action: 'loan',
      direction,
      accountId,
      amount,
      inputCurrency: currency,
      personName,
      note: String(raw.note || raw.description || '').trim(),
      dueDate: normalizeDateISO(raw.dueDate) || null,
      date
    };
  }

  return { action: 'unknown', reply: 'No pude interpretar ese movimiento.' };
}

function buildSystemPrompt(userContext = null) {
  const today = todayCaracasISO();
  const customAccounts = userContext && Array.isArray(userContext.accounts) && userContext.accounts.length > 0
    ? userContext.accounts.map(a => `- "${a.id}": ${a.name} (${a.currency})`)
    : [
        '- "efectivo_usd": Efectivo en dólares / cash',
        '- "bdv_bs": Banco de Venezuela / BDV / código 0102',
        '- "banesco_bs": Banesco / código 0134',
        '- "mercantil_bs": Mercantil / código 0105',
        '- "binance_usd": Binance / USDT / cripto'
      ];
  const validCats = userContext && Array.isArray(userContext.categories) && userContext.categories.length > 0
    ? userContext.categories
    : CATEGORIES;
  const bizName = (userContext && userContext.businessName) || 'Emprendimiento';

  return [
    'Eres un extractor estructurado para Billetera $ / Bs (gestión financiera personal bimoneda: $ USD y Bs VES).',
    `Fecha actual: ${today} (YYYY-MM-DD).`,
    'REGLA ESTRICTA: Nunca calcules saldos, nunca inventes montos ni modifiques cuentas. Solo extrae la intención y los datos visibles en JSON.',
    '',
    'Cuentas válidas (accountId):',
    ...customAccounts,
    '- null: si el mensaje o imagen no deja claro qué cuenta/banco se usó',
    '',
    `Categorías válidas para expense: ${validCats.join(', ')}`,
    '',
    'Fechas:',
    '- Si el mensaje menciona una fecha ("ayer", "el 20/11") o la imagen muestra una fecha en la factura/comprobante, conviértela a formato YYYY-MM-DD en el campo "date". Si no hay fecha explícita, usa null.',
    '',
    'Si recibes una foto/capture de Pago Móvil, historial bancario, Cashea/Krece o factura:',
    '- Si la foto es de la app **Cashea** o **Krece** ("Tus pagos", lista de tiendas con "Cuota X de Y", fechas tipo "2 de diciembre" y montos en $): NUNCA devuelvas query; devuelve action: "add_cashea" con TODAS las tiendas/cuotas visibles en "debts": [{"description":"Tienda","installments":[{"number":3,"amountUsd":3.82,"dueDate":"2026-12-02"}]}, ...]. Convierte fechas sin año ("2 de diciembre") usando el año actual o siguiente según la fecha de hoy.',
    '- Si dice Pago Móvil enviado / pagaste / transferencia realizada / débito / factura de compra -> action: "expense". Si es un Pago Móvil enviado (o el usuario menciona "pago móvil" / "pagomovil"), pon "isPagoMovil": true. Si además la foto muestra explícitamente una línea de "Comisión" en Bs (ej. Comisión Bs 14,00), pon su número exacto en "feeBs"; si no aparece impresa en la foto, pon "feeBs": null (nunca calcules la comisión). Si ves banco origen y destino iguales, pon "isSameBank": true; si son distintos, false; si no está claro, null.',
    '- Si dice Pago Móvil recibido / transferencia recibida / abono / Pago de nómina / crédito / monto en verde (+) -> action: "income".',
    '- Si la imagen o el mensaje tiene VARIOS movimientos o varios montos (ej. 3 líneas de "Pago de nómina" o varios montos listados): usa action: "batch" con "items": [ ... ] incluyendo TODOS los movimientos válidos.',
    '- Si el usuario escribe solo monto(s) y cuenta SIN decir si fue ingreso o gasto (ej. "27.173,23 Banco de venezuela"): usa action: "ambiguous_movement" con "items": [{"amount":27173.23,"currency":"Bs","accountId":"bdv_bs","description":"Movimiento"}] (el bot le preguntará con botones si fue Ingreso o Gasto).',
    '- Lee el monto exacto, la moneda ("Bs" o "USD"), la fecha visible en el comprobante ("YYYY-MM-DD"), el banco emisor/receptor si aparece (0102=bdv_bs, 0134=banesco_bs, 0105=mercantil_bs; en apps del Banco de Venezuela usa bdv_bs) y el concepto o comercio en description.',
    '- Si en la imagen no está claro cuál de tus bancos propios se usó, pon accountId: null para que el usuario elija con botones.',
    '',
    'Devuelve ÚNICAMENTE un JSON válido con uno de estos formatos:',
    `1) Gasto: {"action":"expense","amount":1200,"currency":"Bs","accountId":"bdv_bs","category":"Comida","description":"Compra supermercado","date":"${today}","isPagoMovil":false,"isSameBank":null,"feeBs":null}`,
    `2) Ingreso: {"action":"income","amount":150,"currency":"USD","accountId":"bdv_bs","description":"Pago quincena","isChpaReturn":false,"payScheduleId":null,"date":"${today}"}`,
    `   (si menciona venta o retorno de su negocio "${bizName}", pon isChpaReturn:true)`,
    `3) Varios movimientos a la vez: {"action":"batch","accountId":"bdv_bs","date":"${today}","items":[{"action":"income","amount":34046.47,"currency":"Bs","description":"Pago de nómina"},{"action":"income","amount":59.61,"currency":"Bs","description":"Pago de nómina"}]}`,
    `4) Monto(s) sin aclarar si entró o salió: {"action":"ambiguous_movement","accountId":"bdv_bs","date":"${today}","items":[{"amount":27173.23,"currency":"Bs","description":"Banco de Venezuela"}]}`,
    `5) Inversión en ${bizName}: {"action":"chpa_investment","amount":25,"currency":"USD","accountId":"bdv_bs","description":"Compra mercancía o insumos","stockUnitsAdded":0,"date":"${today}"}`,
    `5b) Venta en ${bizName} (ej. "vendí 3 helados en 6$", "fié una cartera de 25$ a Ana para el 20/12"): {"action":"business_sale","amount":6,"currency":"USD","accountId":null,"description":"3 helados","stockUnitsSold":3,"paidNow":null,"personName":"","dueDate":null,"date":"${today}"} (si dijo que pagó pon paidNow:true; si dijo fiado/paga después pon paidNow:false y personName; si NO aclaró si pagó o paga después pon paidNow:null para preguntarle)`,
    `6) Préstamo: si yo presté pon direction:"receivable"; si me prestaron / yo debo ("María me prestó 20$", "le debo 15$ a Carlos") pon direction:"payable": {"action":"loan","direction":"receivable","amount":10,"currency":"USD","accountId":"efectivo_usd","personName":"Nombre","note":"Motivo","dueDate":null,"date":"${today}"}`,
    `6b) Recordatorio/alerta ("recuérdame el 15/12 cobrar 20$ a Luis", "avísame pagar internet el 20/12"): {"action":"add_reminder","title":"Cobrar a Luis","dueDate":"${today}","type":"collect","amount":20,"currency":"USD"} (type: collect | pay | general)`,
    '7) Nueva Meta de ahorro: {"action":"add_goal","name":"Fondo de emergencia","targetUsd":1000,"deadline":"2027-12-31"}',
    '8) Nuevo Gasto Fijo Mensual (internet, alquiler, servicios, suscripción fija): {"action":"add_fixed_expense","description":"Servicio internet","amountUsd":38,"category":"Casa","dueDay":1}',
    '9) Cuotas de Cashea / Krece: {"action":"add_cashea","debts":[{"description":"Tienda","installments":[{"number":3,"amountUsd":3.82,"dueDate":"2026-12-02"}]}]}',
    '10) Tasa BCV: {"action":"set_bcv_rate","rate":926.36}',
    '10) Fijar saldo inicial/real de cuenta: {"action":"set_balance","accountId":"bdv_bs","amount":5000,"currency":"Bs"}',
    '11) Consulta rápida de saldos/estado: {"action":"query","queryType":"saldo"} (queryType: saldo | cashea | cachapa | prestamos | ayuda | dashboard)',
    '12) Pregunta de asesoría / planificación / cuánto ahorrar este mes / financiamiento / meta: {"action":"advise","question":"texto de la pregunta del usuario"}',
    '13) No claro: {"action":"unknown","reply":"Mensaje corto pidiendo el dato que falta"}'
  ].join('\n');
}

function callGeminiGenerateContent({ apiKey, model, systemPrompt, parts, responseMimeType = 'application/json', timeoutMs = 9000 }) {
  const targetModel = model || DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = JSON.stringify({
    systemInstruction: {
      parts: [{ text: systemPrompt || buildSystemPrompt() }]
    },
    contents: [
      {
        role: 'user',
        parts
      }
    ],
    generationConfig: {
      temperature: responseMimeType === 'application/json' ? 0.1 : 0.35,
      responseMimeType
    }
  });

  return new Promise((resolve, reject) => {
    const req = https.request(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: timeoutMs
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch (err) {
            return reject(new Error(`Respuesta no JSON de Gemini (HTTP ${res.statusCode})`));
          }
          if (res.statusCode !== 200) {
            const msg = parsed && parsed.error && parsed.error.message ? parsed.error.message : `HTTP ${res.statusCode}`;
            return reject(new Error(`Error Gemini API: ${msg}`));
          }
          const textOut =
            parsed &&
            parsed.candidates &&
            parsed.candidates[0] &&
            parsed.candidates[0].content &&
            parsed.candidates[0].content.parts &&
            parsed.candidates[0].content.parts[0] &&
            parsed.candidates[0].content.parts[0].text;
          if (!textOut) {
            return reject(new Error('Gemini no devolvió texto estructurado.'));
          }
          resolve(textOut);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Tiempo de espera agotado consultando Gemini API'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function callWithModelFallback({ apiKey, model, systemPrompt, parts, responseMimeType = 'application/json' }) {
  const modelsToTry = model ? [model] : FALLBACK_GEMINI_MODELS;
  let lastError = null;
  for (const candidateModel of modelsToTry) {
    try {
      return await callGeminiGenerateContent({ apiKey, model: candidateModel, systemPrompt, parts, responseMimeType });
    } catch (err) {
      lastError = err;
      const msg = String(err.message || '').toLowerCase();
      const isRetryable = msg.includes('high demand') || msg.includes('timeout') || msg.includes('tiempo de espera') || msg.includes('429') || msg.includes('503') || msg.includes('no longer available');
      if (!isRetryable) throw err;
    }
  }
  throw lastError;
}

async function interpretMessage({ apiKey, model, text, imageBuffer, mimeType, userContext = null }) {
  if (!apiKey) {
    throw new Error('Falta GEMINI_API_KEY en la configuración.');
  }

  const parts = [];
  if (text && String(text).trim()) {
    parts.push({ text: `Mensaje del usuario: ${String(text).trim()}` });
  } else if (imageBuffer) {
    parts.push({ text: 'Analiza esta imagen (factura o comprobante de Pago Móvil) y extrae los datos financieros en JSON.' });
  }

  if (imageBuffer) {
    parts.push({
      inline_data: {
        mime_type: mimeType || 'image/jpeg',
        data: Buffer.isBuffer(imageBuffer) ? imageBuffer.toString('base64') : String(imageBuffer)
      }
    });
  }

  if (parts.length === 0) {
    return { action: 'unknown', reply: 'Envía un texto o una foto para analizar.' };
  }

  const rawText = await callWithModelFallback({
    apiKey,
    model,
    systemPrompt: buildSystemPrompt(userContext),
    parts,
    responseMimeType: 'application/json'
  });
  const parsedJson = extractJsonFromText(rawText);
  return normalizeGeminiDraft(parsedJson, userContext);
}

async function askFinancialAdvisor({ apiKey, model, question, summary, projection }) {
  if (!apiKey) {
    throw new Error('Falta GEMINI_API_KEY en la configuración.');
  }
  const systemPrompt = [
    'Eres un asesor financiero personal honesto y práctico para un usuario en Venezuela que maneja $ efectivo, bancos en Bs (BDV, Banesco, Mercantil) y Binance USDT.',
    'REGLA ESTRICTA: Usa ÚNICAMENTE las cifras reales calculadas que te entrego en el JSON. Nunca inventes saldos, ni tasas, ni montos.',
    'Si falta historial de meses pasados o aún hay saldos en 0, dilo honestamente y usa los datos reales disponibles.',
    'Responde en español claro, directo y accionable (máximo 12 líneas), indicando montos en $ / USDT y su equivalente en Bs si la tasa BCV > 0.',
    'Si pregunta por metas o financiamientos (como Cashea), evalúa si tiene holgura después de gastos fijos mensuales y ahorro de meta.'
  ].join('\n');

  const contextPayload = JSON.stringify({
    pregunta: question,
    resumenActual: {
      bcvRate: summary.bcvRate,
      cuentas: summary.accounts,
      totalLiquidoUsd: summary.totalLiquidUsdEquivalent,
      disponibleLibreRealUsd: summary.realAvailableUsd,
      gastosFijosMensualesUsd: summary.fixedMonthlyTotalUsd,
      gastosFijosPendientesMesUsd: summary.fixedPendingThisMonthUsd,
      libreTrasFijosMesUsd: summary.afterFixedThisMonthUsd,
      casheaPendienteUsd: summary.casheaPendingUsd,
      porCobrarUsd: summary.receivablesUsd
    },
    proyeccion: projection
  }, null, 2);

  return callWithModelFallback({
    apiKey,
    model,
    systemPrompt,
    parts: [{ text: contextPayload }],
    responseMimeType: 'text/plain'
  });
}

module.exports = {
  DEFAULT_GEMINI_MODEL,
  normalizeDateISO,
  normalizeAccountId,
  normalizeGeminiDraft,
  extractJsonFromText,
  interpretMessage,
  askFinancialAdvisor
};
