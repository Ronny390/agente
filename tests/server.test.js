const assert = require('assert');
const { PassThrough } = require('stream');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequestHandler } = require('../src/server');

async function invoke(handler, method, url, body = null) {
  const req = new PassThrough();
  req.method = method;
  req.url = url;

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

    console.log('✅ Pruebas del servidor y vista web (in-process) pasaron correctamente.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ Error en prueba de servidor:', err);
  process.exit(1);
});
