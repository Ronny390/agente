const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const engine = require('../src/core/financeEngine');
const { encodeDocument, decodeDocument } = require('../src/storage/firestoreStore');
const { normalizeGeminiDraft, extractJsonFromText } = require('../src/services/geminiService');
const { processTelegramUpdate } = require('../src/bot/updateProcessor');
const { handleBotCommand } = require('../src/bot/commandParser');
const webhookHandler = require('../api/webhook');
const cronHandler = require('../api/cron');

function createInMemoryStorage(initialState) {
  let state = JSON.parse(JSON.stringify(initialState));
  const drafts = new Map();
  return {
    getState: () => state,
    loadLedgerAsync: async () => JSON.parse(JSON.stringify(state)),
    saveLedgerAsync: async (next) => {
      state = JSON.parse(JSON.stringify(next));
      return state;
    },
    saveDraftAsync: async (draft) => {
      drafts.set(draft.id, JSON.parse(JSON.stringify(draft)));
      return draft;
    },
    getDraftAsync: async (id) => {
      const d = drafts.get(id);
      return d ? JSON.parse(JSON.stringify(d)) : null;
    },
    deleteDraftAsync: async (id) => {
      if (!drafts.has(id)) return false;
      drafts.delete(id);
      return true;
    }
  };
}

async function run() {
  const TEST_CHAT_ID = 999000111;

  // 1. Firestore encode/decode roundtrip
  const sampleLedger = engine.createDefaultLedger({ bcvRate: 926.36 });
  const encoded = encodeDocument({ state: sampleLedger, updatedAt: '2026-11-27T00:00:00Z' });
  const decoded = decodeDocument(encoded);
  assert.strictEqual(decoded.state.bcvRate, 926.36);
  assert.strictEqual(decoded.state.accounts.length, 5);
  assert.strictEqual(decoded.state.chpa.netProfitUsd, 0);
  console.log('✅ Codificación/decodificación de Firestore conserva el ledger intacto');

  // 2. Gemini draft normalizer
  const extracted = extractJsonFromText('```json\n{"action":"expense","amount":"500,50","currency":"Bs","accountId":"0102","category":"Comida","description":"Arepa"}\n```');
  const norm = normalizeGeminiDraft(extracted);
  assert.strictEqual(norm.action, 'expense');
  assert.strictEqual(norm.accountId, 'bdv_bs');
  assert.strictEqual(norm.amount, 500.5);
  assert.strictEqual(norm.inputCurrency, 'Bs');

  const dated = normalizeGeminiDraft({
    action: 'expense',
    amount: 100,
    currency: 'Bs',
    accountId: 'bdv_bs',
    description: 'Factura vieja',
    date: '25/11/2026'
  });
  assert.strictEqual(dated.date, '2026-11-25');

  const goalDraft = normalizeGeminiDraft({
    action: 'add_goal',
    name: 'Ahorro 5 años',
    targetUsd: 10000,
    deadline: '2031-11-27'
  });
  assert.strictEqual(goalDraft.action, 'add_goal');
  assert.strictEqual(goalDraft.deadline, '2031-11-27');

  const badAmount = normalizeGeminiDraft({ action: 'expense', amount: -5, currency: 'USD' });
  assert.strictEqual(badAmount.action, 'unknown');
  console.log('✅ Normalizador de Gemini valida cuentas, montos y bloquea datos inválidos');

  // 3. Flujo frase libre -> borrador con botones -> cancelar no toca saldo -> confirmar sí descuenta
  let baseState = engine.createDefaultLedger({ bcvRate: 50 });
  baseState = engine.setAccountInitialBalance(baseState, { accountId: 'bdv_bs', balance: 5000 });
  const storage = createInMemoryStorage(baseState);
  const sentMessages = [];
  const editedMessages = [];
  const answeredCallbacks = [];
  const securityEvents = [];

  const mockDeps = {
    storage,
    securityLog: async (type, detail) => { securityEvents.push({ type, detail }); },
    fetchBcvRate: async () => ({ ok: true, rate: 50, source: 'mock' }),
    interpretMessage: async ({ text, imageBuffer }) => {
      if (imageBuffer) {
        return normalizeGeminiDraft({
          action: 'expense',
          amount: 1000,
          currency: 'Bs',
          accountId: null,
          category: 'Comida',
          description: 'Pago Móvil Supermercado'
        });
      }
      if (text.includes('caucho')) {
        return normalizeGeminiDraft({
          action: 'expense',
          amount: 20,
          currency: 'USD',
          accountId: null,
          category: 'Moto / Gasolina',
          description: 'Caucho'
        });
      }
      return normalizeGeminiDraft({
        action: 'expense',
        amount: 500,
        currency: 'Bs',
        accountId: 'bdv_bs',
        category: 'Comida',
        description: 'Pan y café'
      });
    },
    sendMessage: async (_tok, chatId, text, opts) => {
      sentMessages.push({ chatId, text, opts });
      return { ok: true };
    },
    editMessage: async (_tok, chatId, msgId, text, opts) => {
      editedMessages.push({ chatId, msgId, text, opts });
      return { ok: true };
    },
    answerCallbackQuery: async (_tok, id, text) => {
      answeredCallbacks.push({ id, text });
      return { ok: true };
    },
    downloadFile: async () => ({ buffer: Buffer.from('fake-jpg'), mimeType: 'image/jpeg' })
  };

  const botConfig = {
    botToken: 'test-token',
    allowedChatId: String(TEST_CHAT_ID),
    geminiApiKey: 'test-gemini-key'
  };

  // Bloqueo de chat no autorizado (mensaje y botón) + registro en securityLog
  const unauthMsg = await processTelegramUpdate(
    { message: { chat: { id: 11111 }, text: 'cuanto tengo' } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(unauthMsg.ignored, true);

  const unauthCb = await processTelegramUpdate(
    { callback_query: { id: 'cb0', data: 'draft:confirm:1', message: { chat: { id: 11111 }, message_id: 1 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(unauthCb.ignored, true);
  assert.strictEqual(securityEvents.filter(e => e.type === 'TELEGRAM_UNAUTHORIZED').length, 2);

  // Frase libre genera borrador sin descontar saldo todavía
  const freeRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'gasté 500 bs en pan y café en bdv' } },
    botConfig,
    mockDeps
  );
  assert.ok(freeRes.draft);
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, 5000);
  assert.strictEqual(sentMessages[0].opts.replyMarkup.inline_keyboard[0][0].text, '✅ Confirmar');

  // Cancelar borrador deja el saldo intacto
  await processTelegramUpdate(
    {
      callback_query: {
        id: 'cb1',
        data: `draft:cancel:${freeRes.draft.id}`,
        message: { chat: { id: TEST_CHAT_ID }, message_id: 10 }
      }
    },
    botConfig,
    mockDeps
  );
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, 5000);
  assert.ok(editedMessages[0].text.includes('cancelada'));

  // Foto de Pago Móvil sin banco claro -> pide elegir cuenta -> valida cuenta inválida -> elige BDV -> confirma -> doble clic no duplica
  const photoRes = await processTelegramUpdate(
    {
      message: {
        chat: { id: TEST_CHAT_ID },
        photo: [{ file_id: 'small' }, { file_id: 'large' }]
      }
    },
    botConfig,
    mockDeps
  );
  assert.strictEqual(photoRes.draft.accountId, null);
  assert.strictEqual(sentMessages[1].opts.replyMarkup.inline_keyboard.length, 4);

  const invalidAccRes = await processTelegramUpdate(
    {
      callback_query: {
        id: 'cb_bad_acc',
        data: `draft:set_account:${photoRes.draft.id}:cuenta_falsa`,
        message: { chat: { id: TEST_CHAT_ID }, message_id: 11 }
      }
    },
    botConfig,
    mockDeps
  );
  assert.strictEqual(invalidAccRes.invalidAccount, true);

  await processTelegramUpdate(
    {
      callback_query: {
        id: 'cb2',
        data: `draft:set_account:${photoRes.draft.id}:bdv_bs`,
        message: { chat: { id: TEST_CHAT_ID }, message_id: 11 }
      }
    },
    botConfig,
    mockDeps
  );

  // Confirmar dos veces concurrentes / seguidas no debe descontar dos veces
  const [conf1, conf2] = await Promise.all([
    processTelegramUpdate(
      {
        callback_query: {
          id: 'cb3',
          data: `draft:confirm:${photoRes.draft.id}`,
          message: { chat: { id: TEST_CHAT_ID }, message_id: 11 }
        }
      },
      botConfig,
      mockDeps
    ),
    processTelegramUpdate(
      {
        callback_query: {
          id: 'cb3_dup',
          data: `draft:confirm:${photoRes.draft.id}`,
          message: { chat: { id: TEST_CHAT_ID }, message_id: 11 }
        }
      },
      botConfig,
      mockDeps
    )
  ]);
  assert.ok(conf1.confirmed || conf2.confirmed);
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, 4000);

  // Deduplicación de update_id
  const firstUpd = await processTelegramUpdate(
    { update_id: 77701, message: { chat: { id: TEST_CHAT_ID }, text: 'cuanto tengo' } },
    botConfig,
    mockDeps
  );
  const dupUpd = await processTelegramUpdate(
    { update_id: 77701, message: { chat: { id: TEST_CHAT_ID }, text: 'cuanto tengo' } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(firstUpd.ignored, false);
  assert.strictEqual(dupUpd.ignored, true);
  assert.strictEqual(dupUpd.reason, 'DUPLICATE_UPDATE');

  // Confirmar gasto que excede saldo no rompe nada y reporta error
  const cauchoRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'compré caucho en 20$' } },
    botConfig,
    mockDeps
  );
  await processTelegramUpdate(
    {
      callback_query: {
        id: 'cb4',
        data: `draft:set_account:${cauchoRes.draft.id}:efectivo_usd`,
        message: { chat: { id: TEST_CHAT_ID }, message_id: 12 }
      }
    },
    botConfig,
    mockDeps
  );
  const failConfirm = await processTelegramUpdate(
    {
      callback_query: {
        id: 'cb5',
        data: `draft:confirm:${cauchoRes.draft.id}`,
        message: { chat: { id: TEST_CHAT_ID }, message_id: 12 }
      }
    },
    botConfig,
    mockDeps
  );
  assert.ok(failConfirm.error);
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'efectivo_usd').balance, 0);

  // Comando /dashboard devuelve link (y botón cuando es https)
  const dashRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: '/dashboard' } },
    { ...botConfig, dashboardUrl: 'https://mi-finanzas.vercel.app', hasDashboardPin: true },
    mockDeps
  );
  assert.ok(dashRes.reply.includes('Panel Web'));
  const lastSent = sentMessages[sentMessages.length - 1];
  assert.strictEqual(lastSent.opts.replyMarkup.inline_keyboard[0][0].url, 'https://mi-finanzas.vercel.app');

  process.env.VERCEL_PROJECT_PRODUCTION_URL = 'mi-app-demo.vercel.app';
  await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: '/dashboard' } },
    botConfig,
    mockDeps
  );
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  assert.strictEqual(sentMessages[sentMessages.length - 1].opts.replyMarkup.inline_keyboard[0][0].url, 'https://mi-app-demo.vercel.app');

  // /proyeccion y modo asesor con cifras deterministas
  const projRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: '/proyeccion' } },
    botConfig,
    mockDeps
  );
  assert.ok(projRes.reply.includes('Proyección'));

  let advisorCalledWith = null;
  const advRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'cuanto debo ahorrar este mes para mi meta?' } },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({ action: 'advise', question: 'cuanto debo ahorrar este mes para mi meta?' }),
      askFinancialAdvisor: async (payload) => {
        advisorCalledWith = payload;
        return 'Según tus números reales, debes apartar $166.67 este mes.';
      }
    }
  );
  assert.ok(advisorCalledWith && advisorCalledWith.projection);
  assert.ok(advRes.reply.includes('166.67'));

  // Gasto fijo por frase libre -> confirmación con botones -> guarda en fixedExpenses
  const fixMsgRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'gasto fijo 100$ comida mama' } },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'add_fixed_expense',
        description: 'Comida mamá',
        amountUsd: 100,
        category: 'Casa',
        dueDay: 1
      })
    }
  );
  assert.strictEqual(fixMsgRes.draft.action, 'add_fixed_expense');
  await processTelegramUpdate(
    { callback_query: { id: 'cb_fix', data: `draft:confirm:${fixMsgRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 20 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(storage.getState().fixedExpenses.length, 1);

  // Batch de 3 depósitos de nómina en BDV -> suma determinista y confirma los 3 en 1 toque
  const batchBefore = storage.getState().accounts.find(a => a.id === 'bdv_bs').balance;
  const batchRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'Me pagaron 34.046,47 / 59,61 / 27.173,23 Banco de venezuela' } },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'batch',
        accountId: 'bdv_bs',
        items: [
          { action: 'income', amount: '34.046,47', currency: 'Bs', description: 'Pago de nómina' },
          { action: 'income', amount: '59,61', currency: 'Bs', description: 'Pago de nómina' },
          { action: 'income', amount: '27.173,23', currency: 'Bs', description: 'Pago de nómina' }
        ]
      })
    }
  );
  assert.strictEqual(batchRes.draft.action, 'batch');
  assert.ok(batchRes.reply.includes('61.279,31'));
  const batchConf = await processTelegramUpdate(
    { callback_query: { id: 'cb_batch', data: `draft:confirm:${batchRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 21 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, engine.round2(batchBefore + 61279.31));
  assert.ok(batchConf.reply.includes('Deberías considerar'));

  // Capture de Cashea ("Pagos de cashea") -> propone cuotas con botones -> confirma -> suma deuda Cashea
  const casheaPhotoRes = await processTelegramUpdate(
    {
      message: {
        chat: { id: TEST_CHAT_ID },
        caption: 'Pagos de cashea',
        photo: [{ file_id: 'c_small' }, { file_id: 'c_large' }]
      }
    },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'add_cashea',
        debts: [
          { description: 'Vip Phone', installments: [{ number: 3, amountUsd: 3.82, dueDate: '2026-12-02' }] },
          { description: 'Damasco', installments: [{ number: 3, amountUsd: 50.64, dueDate: '2026-12-04' }] }
        ]
      })
    }
  );
  assert.strictEqual(casheaPhotoRes.draft.action, 'add_cashea');
  assert.ok(casheaPhotoRes.reply.includes('54,46'));
  await processTelegramUpdate(
    { callback_query: { id: 'cb_cashea', data: `draft:confirm:${casheaPhotoRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 23 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(engine.getFinancialSummary(storage.getState()).casheaPendingUsd, 54.46);

  // Reenviar captura desplazada que repite Damasco (#3 $50.64) + trae cuota nueva -> omite duplicada y solo propone la nueva
  const casheaScrollRes = await processTelegramUpdate(
    {
      message: {
        chat: { id: TEST_CHAT_ID },
        photo: [{ file_id: 'c2_small' }, { file_id: 'c2_large' }]
      }
    },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'add_cashea',
        debts: [
          { description: 'Damasco', installments: [{ number: 3, amountUsd: 50.64, dueDate: '2026-12-01' }] },
          { description: 'ARMOR MARKET 2025 LP', installments: [{ number: 2, amountUsd: 75.11, dueDate: '2026-12-21' }] }
        ]
      })
    }
  );
  assert.strictEqual(casheaScrollRes.draft.skippedCount, 1);
  assert.strictEqual(casheaScrollRes.draft.debts.length, 1);
  assert.ok(casheaScrollRes.reply.includes('Omitidas 1 cuota(s) ya registradas'));
  await processTelegramUpdate(
    { callback_query: { id: 'cb_cashea_2', data: `draft:confirm:${casheaScrollRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 24 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(engine.getFinancialSummary(storage.getState()).casheaPendingUsd, 129.57);

  // Monto + banco sin verbo -> botones Ingreso / Gasto -> elige Ingreso -> confirma
  const ambRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: '27.173,23 Banco de venezuela' } },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'ambiguous_movement',
        accountId: 'bdv_bs',
        items: [{ amount: '27.173,23', currency: 'Bs', description: 'Banco de Venezuela' }]
      })
    }
  );
  assert.strictEqual(ambRes.draft.action, 'ambiguous_movement');
  await processTelegramUpdate(
    { callback_query: { id: 'cb_amb_type', data: `draft:set_type:${ambRes.draft.id}:income`, message: { chat: { id: TEST_CHAT_ID }, message_id: 22 } } },
    botConfig,
    mockDeps
  );
  await processTelegramUpdate(
    { callback_query: { id: 'cb_amb_ok', data: `draft:confirm:${ambRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 22 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, engine.round2(batchBefore + 61279.31 + 27173.23));

  // Pago Móvil desde foto con Gemini + toggle Sin comisión en borrador
  const pmBalanceBefore = storage.getState().accounts.find(a => a.id === 'bdv_bs').balance;
  const pmRes = await processTelegramUpdate(
    {
      message: {
        chat: { id: TEST_CHAT_ID },
        photo: [{ file_id: 'pm_foto_1', width: 800, height: 800 }]
      }
    },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'expense',
        amount: 10000,
        currency: 'Bs',
        accountId: 'bdv_bs',
        category: 'Comida',
        description: 'Almuerzo Pago Móvil',
        isPagoMovil: true
      })
    }
  );
  assert.ok(pmRes.reply.includes('30,00 Bs'));
  assert.ok(pmRes.reply.includes('10.030,00 Bs'));

  // Toggling Sin comisión desactiva la comisión antes de confirmar
  const pmWaiveRes = await processTelegramUpdate(
    { callback_query: { id: 'cb_pm_toggle1', data: `draft:toggle_pm_fee:${pmRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 23 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(pmWaiveRes.draft.waiveFee, true);

  // Volver a activar Pago Móvil y confirmar descuento con comisión
  const pmReEnableRes = await processTelegramUpdate(
    { callback_query: { id: 'cb_pm_toggle2', data: `draft:toggle_pm_fee:${pmRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 23 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(pmReEnableRes.draft.waiveFee, false);
  const pmConfirm = await processTelegramUpdate(
    { callback_query: { id: 'cb_pm_ok', data: `draft:confirm:${pmRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 23 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(pmConfirm.confirmed, true);
  assert.strictEqual(storage.getState().accounts.find(a => a.id === 'bdv_bs').balance, engine.round2(pmBalanceBefore - 10030));

  console.log('✅ Flujo completo de Gemini + fotos + botones + idempotencia + protección de saldo pasó');

  // 4. Verificación de secreto en api/webhook.js
  process.env.TELEGRAM_WEBHOOK_SECRET = 'mi-secreto-test';
  process.env.TELEGRAM_BOT_TOKEN = 'tok';
  const reqUnauthorized = new PassThrough();
  reqUnauthorized.method = 'POST';
  reqUnauthorized.headers = { 'x-telegram-bot-api-secret-token': 'incorrecto' };
  const resUnauthorized = new PassThrough();
  resUnauthorized.statusCode = 200;
  await webhookHandler(reqUnauthorized, resUnauthorized, { skipSecurityLog: true });
  assert.strictEqual(resUnauthorized.statusCode, 401);
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  delete process.env.TELEGRAM_BOT_TOKEN;
  console.log('✅ Webhook de Telegram valida el secret token correctamente');

  // 5. Cron diario actualiza BCV y envía check-in (con protección CRON_SECRET)
  process.env.CRON_SECRET = 'cron-sec-test';
  process.env.TELEGRAM_BOT_TOKEN = 'tok';
  process.env.TELEGRAM_CHAT_ID = String(TEST_CHAT_ID);

  const cronBadReq = new PassThrough();
  cronBadReq.method = 'GET';
  cronBadReq.headers = { authorization: 'Bearer malo' };
  const cronBadRes = new PassThrough();
  cronBadRes.statusCode = 200;
  await cronHandler(cronBadReq, cronBadRes, { storage, skipSecurityLog: true });
  assert.strictEqual(cronBadRes.statusCode, 401);

  const cronMessages = [];
  const cronOkReq = new PassThrough();
  cronOkReq.method = 'GET';
  cronOkReq.headers = { authorization: 'Bearer cron-sec-test' };
  const cronOkRes = new PassThrough();
  cronOkRes.statusCode = 200;
  cronOkRes.setHeader = () => {};
  await cronHandler(cronOkReq, cronOkRes, {
    storage,
    fetchBcvRate: async () => ({ ok: true, rate: 950, source: 'cron_test' }),
    sendTelegramMessage: async (_tok, chatId, msg) => {
      cronMessages.push({ chatId, msg });
      return { ok: true };
    }
  });
  assert.strictEqual(cronOkRes.statusCode, 200);
  assert.strictEqual(storage.getState().bcvRate, 950);
  assert.strictEqual(cronMessages.length, 1);
  assert.ok(cronMessages[0].msg.includes('Corte diario — Billetera $ / Bs'));

  delete process.env.CRON_SECRET;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  console.log('✅ Cron diario sincroniza BCV y envía check-in protegido con CRON_SECRET');

  // 6. Telegram bot sin API: /vendi, /fie, /debo, /recordar, /consejo y flujo de botones business_sale (Pagó ahora vs Fiado)
  let noApiState = engine.createDefaultLedger({ bcvRate: 100 });
  noApiState = engine.setAccountInitialBalance(noApiState, { accountId: 'efectivo_usd', balance: 25 });
  const rVendi = handleBotCommand(noApiState, 'vendi 15$ efectivo 3 helados');
  assert.notStrictEqual(rVendi.matched, false);
  assert.strictEqual(rVendi.state.accounts.find(a => a.id === 'efectivo_usd').balance, 40);

  const rFie = handleBotCommand(rVendi.state, '/fie 20$ luis cartera 2026-12-22');
  assert.notStrictEqual(rFie.matched, false);
  assert.strictEqual(engine.getFinancialSummary(rFie.state).receivablesUsd, 20);

  const rDebo = handleBotCommand(rFie.state, '/debo 12$ carlos pasaje');
  assert.notStrictEqual(rDebo.matched, false);
  assert.strictEqual(engine.getFinancialSummary(rDebo.state).payablesUsd, 12);

  const rRec = handleBotCommand(rDebo.state, '/recordar 2026-12-20 pagar telefono');
  assert.notStrictEqual(rRec.matched, false);
  assert.strictEqual(rRec.state.reminders.length, 1);

  const rCons = handleBotCommand(rRec.state, '/consejo');
  assert.notStrictEqual(rCons.matched, false);
  assert.ok(rCons.reply.includes('Diagnóstico Rápido y Consejos'));

  // Flujo con Gemini: venta ambigua ("vendí 3 helados por $9 a Marta") pregunta Pagó ahora vs Paga después (Fiado)
  const saleRes = await processTelegramUpdate(
    { message: { chat: { id: TEST_CHAT_ID }, text: 'le vendi 3 helados a Marta por 9$' } },
    botConfig,
    {
      ...mockDeps,
      interpretMessage: async () => normalizeGeminiDraft({
        action: 'business_sale',
        amount: 9,
        currency: 'USD',
        paidNow: null,
        personName: 'Marta',
        description: '3 helados',
        stockUnitsSold: 3
      })
    }
  );
  assert.ok(saleRes.draft && saleRes.draft.action === 'business_sale');
  assert.ok(saleRes.reply.includes('¿Pagó ahora o paga después'));

  const salePickLater = await processTelegramUpdate(
    { callback_query: { id: 'cb_biz_later', data: `draft:biz_paid:${saleRes.draft.id}:later`, message: { chat: { id: TEST_CHAT_ID }, message_id: 99 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(salePickLater.draft.paidNow, false);

  const saleConfirmLater = await processTelegramUpdate(
    { callback_query: { id: 'cb_biz_confirm', data: `draft:confirm:${saleRes.draft.id}`, message: { chat: { id: TEST_CHAT_ID }, message_id: 99 } } },
    botConfig,
    mockDeps
  );
  assert.strictEqual(saleConfirmLater.confirmed, true);
  assert.ok(engine.getFinancialSummary(storage.getState()).openReceivables.some(l => l.personName === 'Marta' && l.kind === 'business_credit'));

  // Cron respeta botPreferences.dailyCheckinEnabled = false (omite envío si no hay alertas activas)
  let prefState = engine.setBotPreferences(storage.getState(), {
    dailyCheckinEnabled: false,
    reminderAlertsEnabled: false,
    casheaAlertsEnabled: false
  });
  await storage.saveLedgerAsync(prefState);
  process.env.CRON_SECRET = 'cron-sec-test';
  process.env.TELEGRAM_BOT_TOKEN = 'tok';
  process.env.TELEGRAM_CHAT_ID = String(TEST_CHAT_ID);
  const cronSkippedMsgs = [];
  const cronSkipReq = new PassThrough();
  cronSkipReq.method = 'GET';
  cronSkipReq.headers = { authorization: 'Bearer cron-sec-test' };
  const cronSkipRes = new PassThrough();
  cronSkipRes.statusCode = 200;
  cronSkipRes.setHeader = () => {};
  await cronHandler(cronSkipReq, cronSkipRes, {
    storage,
    fetchBcvRate: async () => ({ ok: true, rate: 950, source: 'cron_test' }),
    sendTelegramMessage: async (_tok, chatId, msg) => {
      cronSkippedMsgs.push({ chatId, msg });
      return { ok: true };
    }
  });
  assert.strictEqual(cronSkipRes.statusCode, 200);
  assert.strictEqual(cronSkippedMsgs.length, 0);
  delete process.env.CRON_SECRET;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  console.log('✅ Ventas negocio con botones, comandos sin API y preferencias del Cron pasaron');

  const tmpCheck = path.join(os.tmpdir(), 'unused-phase2-check');
  assert.ok(!fs.existsSync(tmpCheck));
}

run().catch((err) => {
  console.error('❌ Error en pruebas Fase 2:', err);
  process.exit(1);
});
