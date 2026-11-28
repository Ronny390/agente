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
    assert.ok(htmlRes.raw.includes('Asistente Financiero Personal'));

    const bcvRes = await invoke(handler, 'POST', '/api/bcv', { rate: 50 });
    assert.strictEqual(bcvRes.status, 200);
    assert.strictEqual(JSON.parse(bcvRes.raw).summary.bcvRate, 50);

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
    assert.ok(botData.reply.includes('Gasto registrado'));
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

    const pinHandler = createRequestHandler(tmpFile, { dashboardPin: '25390jose' });
    const blocked = await invoke(pinHandler, 'GET', '/api/state');
    assert.strictEqual(blocked.status, 401);
    const wrongPin = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: '0000' });
    assert.strictEqual(wrongPin.status, 401);
    const okPin = await invoke(pinHandler, 'POST', '/api/auth/check', { pin: '25390jose' });
    assert.strictEqual(okPin.status, 200);
    const allowed = await invoke(pinHandler, 'GET', '/api/state', null, { 'x-dashboard-pin': '25390jose' });
    assert.strictEqual(allowed.status, 200);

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
