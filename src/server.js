const http = require('http');
const fs = require('fs');
const path = require('path');
const engine = require('./core/financeEngine');
const { loadLedger, saveLedger, DEFAULT_DATA_PATH } = require('./storage/ledgerStore');
const { fetchBcvRate } = require('./services/bcvService');
const { handleBotCommand } = require('./bot/commandParser');
const { buildDailyCheckInMessage } = require('./bot/telegramScaffold');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('Payload demasiado grande'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, reqPath) {
  const safePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('No encontrado');
  }
  const ext = path.extname(fullPath);
  const mime = ext === '.html' ? 'text/html; charset=utf-8'
    : ext === '.css' ? 'text/css; charset=utf-8'
    : ext === '.js' ? 'application/javascript; charset=utf-8'
    : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(fullPath).pipe(res);
}

function buildStateResponse(state) {
  return {
    state,
    summary: engine.getFinancialSummary(state)
  };
}

function createRequestHandler(dataFilePath = DEFAULT_DATA_PATH) {
  const mutationRoutes = {
    '/api/bcv': (state, body) => engine.setBcvRate(state, body.rate, 'manual'),
    '/api/accounts/balance': (state, body) => engine.setAccountInitialBalance(state, body),
    '/api/accounts/reconcile': (state, body) => engine.reconcileAccount(state, body),
    '/api/transactions/delete': (state, body) => engine.deleteTransaction(state, body.transactionId),
    '/api/income': (state, body) => engine.recordIncome(state, body),
    '/api/expense': (state, body) => engine.recordExpense(state, body),
    '/api/cashea': (state, body) => engine.recordCasheaPurchase(state, body),
    '/api/cashea/existing': (state, body) => engine.addExistingCasheaDebt(state, body),
    '/api/cashea/pay': (state, body) => engine.payCasheaInstallment(state, body),
    '/api/planned': (state, body) => engine.addPlannedExpense(state, body),
    '/api/chpa/invest': (state, body) => engine.recordChpaInvestment(state, body),
    '/api/loans': (state, body) => engine.recordLoan(state, body),
    '/api/loans/repay': (state, body) => engine.recordLoanRepayment(state, body),
    '/api/goals': (state, body) => engine.addSavingsGoal(state, body),
    '/api/goals/contribute': (state, body) => engine.contributeToGoal(state, body)
  };

  return async (req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/state') {
        const state = loadLedger(dataFilePath);
        return sendJson(res, 200, buildStateResponse(state));
      }

      if (req.method === 'GET' && pathname === '/api/bot/checkin') {
        const state = loadLedger(dataFilePath);
        return sendJson(res, 200, { message: buildDailyCheckInMessage(state) });
      }

      if (req.method === 'POST' && pathname === '/api/bcv/sync') {
        const result = await fetchBcvRate();
        if (!result.ok) {
          return sendJson(res, 502, {
            error: `No se pudo consultar la API del BCV (${result.error}). Puedes ingresarla manualmente.`,
            code: 'BCV_API_UNAVAILABLE'
          });
        }
        const current = loadLedger(dataFilePath);
        const next = engine.setBcvRate(current, result.rate, result.source);
        saveLedger(next, dataFilePath);
        return sendJson(res, 200, buildStateResponse(next));
      }

      if (req.method === 'POST' && pathname === '/api/bot/command') {
        const body = await readJsonBody(req);
        const current = loadLedger(dataFilePath);
        const { state: next, reply } = handleBotCommand(current, body.text);
        if (next !== current) {
          saveLedger(next, dataFilePath);
        }
        return sendJson(res, 200, {
          reply,
          ...buildStateResponse(next)
        });
      }

      if (req.method === 'POST' && mutationRoutes[pathname]) {
        const body = await readJsonBody(req);
        const current = loadLedger(dataFilePath);
        const next = mutationRoutes[pathname](current, body);
        saveLedger(next, dataFilePath);
        return sendJson(res, 200, buildStateResponse(next));
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStatic(res, pathname);
      }

      sendJson(res, 404, { error: 'Ruta no encontrada' });
    } catch (err) {
      const status = err.code ? 400 : 500;
      sendJson(res, status, {
        error: err.message || 'Error interno',
        code: err.code || 'INTERNAL_ERROR'
      });
    }
  };
}

function createAppServer(dataFilePath = DEFAULT_DATA_PATH) {
  return http.createServer(createRequestHandler(dataFilePath));
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Asistente Financiero escuchando en http://127.0.0.1:${port}`);
  });
}

module.exports = { createAppServer, createRequestHandler };
