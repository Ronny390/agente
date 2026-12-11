const assert = require('assert');
const { PassThrough } = require('stream');
const fs = require('fs');
const os = require('os');
const path = require('path');
const serverExport = require('../src/server');
const { createRequestHandler } = serverExport;
const { loadEnvFile } = require('../src/config/env');
const { isAuthorizedChat } = require('../src/bot/runPolling');

async function invoke(handler, method, url, body = null, headers = {}) {
  const req = new PassThrough();
  req.method = method;
  req.url = url;
  req.headers = headers;

  const chunks = [];
  let statusCode = 200;
  let resolved = false;

  const resPromise = new Promise((resolve) => {
    const res = new PassThrough();
    res.writeHead = (code) => {
      statusCode = code;
      return res;
    };
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('finish', () => {
      if (!resolved) {
        resolved = true;
        resolve({ status: statusCode, raw: Buffer.concat(chunks).toString('utf8') });
      }
    });
    res.on('end', () => {
      if (!resolved) {
        resolved = true;
        resolve({ status: statusCode, raw: Buffer.concat(chunks).toString('utf8') });
      }
    });

    handler(req, res);
    if (body) {
      req.end(JSON.stringify(body));
    } else {
      req.end();
    }
  });

  return resPromise;
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-test-'));
  const tmpFile = path.join(tmpDir, 'ledger.json');
  const handler = createRequestHandler(tmpFile);

  try {
    const htmlRes = await invoke(handler, 'GET', '/');
    assert.strictEqual(htmlRes.status, 200);
    assert.ok(htmlRes.raw.includes('Billetera $ / Bs'));
    assert.ok(htmlRes.raw.includes('/styles.css'));
    assert.ok(htmlRes.raw.includes('/app.js'));
    assert.ok(htmlRes.raw.includes('Gráficos (Semana, Mes y Categorías)'));
    assert.ok(htmlRes.raw.includes('Esta semana (Lun–Dom)'));

    const cssRes = await invoke(handler, 'GET', '/styles.css');
    assert.strictEqual(cssRes.status, 200);
    assert.ok(cssRes.headers ? true : cssRes.raw.includes('.side-drawer'));

    const jsRes = await invoke(handler, 'GET', '/app.js');
    assert.strictEqual(jsRes.status, 200);
    assert.ok(jsRes.raw.includes('openCasheaPayModal'));
    assert.ok(jsRes.raw.includes("'cashea_payment'"));
    assert.ok(jsRes.raw.includes('showSaasAuthError'));

    const bizRes = await invoke(handler, 'POST', '/api/business/config', {
      name: 'Tienda Demo',
      unitLabel: 'piezas'
    });
    assert.strictEqual(bizRes.status, 200);
    const bizPayload = JSON.parse(bizRes.raw);
    assert.strictEqual(bizPayload.summary.businessConfig.name, 'Tienda Demo');
    assert.strictEqual(bizPayload.summary.businessConfig.unitLabel, 'piezas');

    const bcvRes = await invoke(handler, 'POST', '/api/bcv', { rate: 50 });
    assert.strictEqual(bcvRes.status, 200);
    assert.strictEqual(JSON.parse(bcvRes.raw).summary.bcvRate, 50);

    const parRes = await invoke(handler, 'POST', '/api/parallel', { rate: 62.5 });
    assert.strictEqual(parRes.status, 200);
    const parPayload = JSON.parse(parRes.raw);
    assert.strictEqual(parPayload.summary.parallelRate, 62.5);
    assert.ok(parPayload.charts && Array.isArray(parPayload.charts.monthlyComparison));

    const balRes = await invoke(handler, 'POST', '/api/accounts/balance', {
      accountId: 'bdv_bs',
      balance: 5000
    });
    assert.strictEqual(balRes.status, 200);

    const botRes = await invoke(handler, 'POST', '/api/bot/command', {
      text: '/gasto 3.50$ bdv gasolina moto'
    });
    assert.strictEqual(botRes.status, 200);
    const botData = JSON.parse(botRes.raw);
    assert.ok(botData.reply.includes('Egreso registrado'));
    assert.strictEqual(botData.summary.totalBs, 4825);

    const envFile = path.join(tmpDir, '.env');
    fs.writeFileSync(envFile, 'TEST_TOKEN_KEY="abc123"\nTEST_CHAT_ID=999888\n', 'utf8');
    const loaded = loadEnvFile(envFile);
    assert.strictEqual(loaded.TEST_TOKEN_KEY, 'abc123');
    assert.strictEqual(loaded.TEST_CHAT_ID, '999888');

    assert.strictEqual(isAuthorizedChat(999888, '999888'), true);
    assert.strictEqual(isAuthorizedChat(111222, '999888'), false);
    assert.strictEqual(isAuthorizedChat(111222, ''), true);

    const goalRes = await invoke(handler, 'POST', '/api/goals', {
      name: 'Meta 10 mil',
      targetUsd: 10000,
      deadline: '2031-11-27'
    });
    assert.strictEqual(goalRes.status, 200);
    const goalState = JSON.parse(goalRes.raw).state;
    assert.strictEqual(goalState.goals[0].deadline, '2031-11-27');

    const fixedRes = await invoke(handler, 'POST', '/api/fixed', {
      description: 'Internet',
      amountUsd: 38,
      category: 'Casa',
      dueDay: 5
    });
    assert.strictEqual(fixedRes.status, 200);
    const fixedPayload = JSON.parse(fixedRes.raw);
    assert.strictEqual(fixedPayload.summary.fixedMonthlyTotalUsd, 38);
    assert.ok(fixedPayload.projection);

    const fixedId = fixedPayload.state.fixedExpenses[0].id;
    const payFixedRes = await invoke(handler, 'POST', '/api/fixed/pay', {
      fixedExpenseId: fixedId,
      accountId: 'bdv_bs',
      markOnly: false
    });
    assert.strictEqual(payFixedRes.status, 200);
    assert.strictEqual(JSON.parse(payFixedRes.raw).summary.fixedPendingThisMonthUsd, 0);

    const pinHandler = createRequestHandler(tmpFile, { dashboardPin: 'pin-demo-1234', securityDir: tmpDir });
    const blocked = await invoke(pinHandler, 'GET', '/api/state', null, { 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(blocked.status, 401);
    const wrongPin = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: '0000' }, { 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(wrongPin.status, 401);
    const okPin = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: 'pin-demo-1234' }, { 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(okPin.status, 200);
    const allowed = await invoke(pinHandler, 'GET', '/api/state', null, { 'x-dashboard-pin': 'pin-demo-1234', 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(allowed.status, 200);

    // Fuerza bruta: 5 intentos fallidos desde otra IP activan bloqueo 429
    for (let i = 0; i < 4; i++) {
      const r = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: 'malo' }, { 'x-forwarded-for': '10.0.0.2' });
      assert.strictEqual(r.status, 401);
    }
    const fifth = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: 'malo' }, { 'x-forwarded-for': '10.0.0.2' });
    assert.strictEqual(fifth.status, 429);
    const evenValidBlocked = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: 'pin-demo-1234' }, { 'x-forwarded-for': '10.0.0.2' });
    assert.strictEqual(evenValidBlocked.status, 429);

    // Backup JSON y logs de seguridad persistentes
    const backupRes = await invoke(pinHandler, 'GET', '/api/backup', null, { 'x-dashboard-pin': 'pin-demo-1234', 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(backupRes.status, 200);
    assert.ok(JSON.parse(backupRes.raw).state);

    const logsRes = await invoke(pinHandler, 'GET', '/api/security/logs', null, { 'x-dashboard-pin': 'pin-demo-1234', 'x-forwarded-for': '10.0.0.1' });
    assert.strictEqual(logsRes.status, 200);
    const events = JSON.parse(logsRes.raw).events;
    assert.ok(events.some(e => e.type === 'PIN_LOCKED'));
    assert.ok(events.some(e => e.type === 'BACKUP_EXPORTED'));

    // Flujo completo Cashea: registrar cuota, pagar y anular pago
    const addCasheaRes = await invoke(handler, 'POST', '/api/cashea/existing', {
      description: 'Vip Phone',
      installments: [{ number: 3, amountUsd: 3.82, dueDate: '2026-12-02' }]
    });
    assert.strictEqual(addCasheaRes.status, 200);
    const casheaSummary = JSON.parse(addCasheaRes.raw).summary;
    const quota = casheaSummary.pendingInstallments.find(q => q.debtDescription === 'Vip Phone');
    assert.ok(quota);

    const payCasheaRes = await invoke(handler, 'POST', '/api/cashea/pay', {
      debtId: quota.debtId,
      installmentId: quota.installmentId,
      accountId: 'bdv_bs'
    });
    assert.strictEqual(payCasheaRes.status, 200);
    const paidPayload = JSON.parse(payCasheaRes.raw);
    assert.strictEqual(paidPayload.summary.pendingInstallments.some(q => q.installmentId === quota.installmentId), false);
    const casheaTxId = paidPayload.state.transactions[0].id;

    const revertCasheaRes = await invoke(handler, 'POST', '/api/transactions/delete', { transactionId: casheaTxId });
    assert.strictEqual(revertCasheaRes.status, 200);
    const revertedPayload = JSON.parse(revertCasheaRes.raw);
    assert.strictEqual(revertedPayload.summary.pendingInstallments.some(q => q.installmentId === quota.installmentId), true);

    // Rutas de personalizacion general (cuentas, categorias, planificacion, modulos)
    const addAccRes = await invoke(handler, 'POST', '/api/accounts/add', { name: 'Zelle', currency: 'USD' });
    assert.strictEqual(addAccRes.status, 200);
    const zelleId = JSON.parse(addAccRes.raw).summary.accounts.find(a => a.name === 'Zelle').id;
    const renAccRes = await invoke(handler, 'POST', '/api/accounts/rename', { accountId: zelleId, name: 'Zelle USA' });
    assert.strictEqual(renAccRes.status, 200);
    const delAccRes = await invoke(handler, 'POST', '/api/accounts/delete', { accountId: zelleId });
    assert.strictEqual(delAccRes.status, 200);

    const addCatRes = await invoke(handler, 'POST', '/api/categories/add', { name: 'Gimnasio' });
    assert.strictEqual(addCatRes.status, 200);
    assert.ok(JSON.parse(addCatRes.raw).summary.categories.includes('Gimnasio'));

    const modRes = await invoke(handler, 'POST', '/api/modules/config', {
      creditsEnabled: true,
      creditLabel: 'Créditos y Tarjetas',
      businessEnabled: false
    });
    assert.strictEqual(modRes.status, 200);
    assert.strictEqual(JSON.parse(modRes.raw).summary.modulesConfig.creditLabel, 'Créditos y Tarjetas');

    // Doble slash en URL (ej. //#admin) no debe lanzar ERR_INVALID_URL
    const doubleSlashRes = await invoke(handler, 'GET', '//');
    assert.strictEqual(doubleSlashRes.status, 200);

    // Healthcheck público para Render / Koyeb / Railway
    const healthRes = await invoke(handler, 'GET', '/api/health');
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(JSON.parse(healthRes.raw).ok, true);

    // Rutas de ventas de negocio (fiado + contado), deuda recibida sin cuenta, recordatorios y preferencias de bot
    const bizCreditRes = await invoke(handler, 'POST', '/api/business/sale', {
      paidNow: false,
      amount: 18,
      inputCurrency: 'USD',
      personName: 'Carla',
      description: '3 helados fiados',
      stockUnitsSold: 3,
      dueDate: '2026-12-20'
    });
    assert.strictEqual(bizCreditRes.status, 200);
    assert.ok(JSON.parse(bizCreditRes.raw).summary.openReceivables.some(l => l.personName === 'Carla'));

    const debtRes = await invoke(handler, 'POST', '/api/loans', {
      direction: 'payable',
      personName: 'Juan',
      accountId: null,
      amount: 25,
      inputCurrency: 'USD',
      note: 'Prestamo personal'
    });
    assert.strictEqual(debtRes.status, 200);
    assert.strictEqual(JSON.parse(debtRes.raw).summary.payablesUsd, 25);

    const remAddRes = await invoke(handler, 'POST', '/api/reminders/add', {
      title: 'Cobrar a Carla',
      dueDate: '2026-12-20',
      type: 'collect',
      amount: 18,
      currency: 'USD'
    });
    assert.strictEqual(remAddRes.status, 200);
    const remId = JSON.parse(remAddRes.raw).summary.reminders[0].id;

    const remDoneRes = await invoke(handler, 'POST', '/api/reminders/done', { reminderId: remId });
    assert.strictEqual(remDoneRes.status, 200);
    const remDoneBody = JSON.parse(remDoneRes.raw);
    assert.strictEqual(remDoneBody.summary.reminders.length, 0);
    assert.strictEqual(remDoneBody.state.reminders[0].status, 'done');

    const remDelRes = await invoke(handler, 'POST', '/api/reminders/delete', { reminderId: remId });
    assert.strictEqual(remDelRes.status, 200);
    assert.strictEqual(JSON.parse(remDelRes.raw).state.reminders.length, 0);

    const prefRes = await invoke(handler, 'POST', '/api/bot/preferences', {
      dailyCheckinEnabled: false,
      reminderAlertsEnabled: true,
      casheaAlertsEnabled: true
    });
    assert.strictEqual(prefRes.status, 200);
    assert.strictEqual(JSON.parse(prefRes.raw).summary.botPreferences.dailyCheckinEnabled, false);

    assert.strictEqual(typeof serverExport, 'function');
    console.log('✅ Pruebas del servidor, vista web y seguridad del bot pasaron correctamente.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ Error en prueba de servidor:', err);
  process.exit(1);
});
