const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('./core/financeEngine');
const { loadEnvFile } = require('./config/env');
const { loadLedger, saveLedger, DEFAULT_DATA_PATH } = require('./storage/ledgerStore');
const repo = require('./storage/ledgerRepository');
const { fetchBcvRate } = require('./services/bcvService');
const { handleBotCommand } = require('./bot/commandParser');
const { buildDailyCheckInMessage } = require('./bot/telegramScaffold');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const INDEX_HTML_PATH = path.join(__dirname, '..', 'public', 'index.html');
const webhookHandler = require('../api/webhook');
const cronHandler = require('../api/cron');

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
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
  if (reqPath === '/' || reqPath === '/index.html') {
    if (!fs.existsSync(INDEX_HTML_PATH)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No encontrado');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(INDEX_HTML_PATH).pipe(res);
  }
  const safePath = reqPath.replace(/^\/+/, '');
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
  const normalized = engine.normalizeLedger(state);
  return {
    state: normalized,
    summary: engine.getFinancialSummary(normalized),
    projection: engine.getFinancialProjection(normalized)
  };
}

function isValidPin(expectedPin, providedPin) {
  if (!expectedPin) return true;
  if (!providedPin || typeof providedPin !== 'string') return false;
  const h1 = crypto.createHash('sha256').update(String(expectedPin)).digest();
  const h2 = crypto.createHash('sha256').update(String(providedPin)).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function createRequestHandler(dataFilePath = null, options = {}) {
  const forceLocalFile = Boolean(dataFilePath);
  const targetPath = dataFilePath || DEFAULT_DATA_PATH;

  const resolvePin = () => {
    if (options.dashboardPin !== undefined) return String(options.dashboardPin || '').trim();
    if (forceLocalFile) return '';
    return (process.env.DASHBOARD_PIN || '').trim();
  };

  const readState = async () => (
    forceLocalFile ? loadLedger(targetPath) : repo.loadLedgerAsync(targetPath)
  );
  const writeState = async (state) => (
    forceLocalFile ? saveLedger(state, targetPath) : repo.saveLedgerAsync(state, targetPath)
  );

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
    '/api/fixed': (state, body) => engine.addFixedExpense(state, body),
    '/api/fixed/pay': (state, body) => engine.payFixedExpense(state, body),
    '/api/fixed/delete': (state, body) => engine.removeFixedExpense(state, body.fixedExpenseId),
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
      if (pathname === '/api/webhook' || pathname === '/api/webhook.js') {
        return await webhookHandler(req, res);
      }

      if (pathname === '/api/cron' || pathname === '/api/cron.js') {
        return await cronHandler(req, res);
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStatic(res, pathname);
      }

      const activePin = resolvePin();

      if (req.method === 'GET' && pathname === '/api/auth/status') {
        return sendJson(res, 200, { pinRequired: Boolean(activePin) });
      }

      if (req.method === 'POST' && pathname === '/api/auth/check') {
        const body = await readJsonBody(req);
        const headerPin = req.headers && req.headers['x-dashboard-pin'];
        const candidate = body.pin !== undefined ? String(body.pin) : String(headerPin || '');
        if (!isValidPin(activePin, candidate)) {
          return sendJson(res, 401, { error: 'PIN incorrecto.', code: 'INVALID_PIN' });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (activePin) {
        const incomingPin = req.headers && req.headers['x-dashboard-pin'];
        if (!isValidPin(activePin, incomingPin ? String(incomingPin) : '')) {
          return sendJson(res, 401, {
            error: 'Se requiere PIN para acceder al panel.',
            code: 'PIN_REQUIRED'
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const state = await readState();
        return sendJson(res, 200, buildStateResponse(state));
      }

      if (req.method === 'GET' && pathname === '/api/bot/checkin') {
        const state = await readState();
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
        const current = await readState();
        const next = engine.setBcvRate(current, result.rate, result.source);
        await writeState(next);
        return sendJson(res, 200, buildStateResponse(next));
      }

      if (req.method === 'POST' && pathname === '/api/bot/command') {
        const body = await readJsonBody(req);
        const current = await readState();
        const { state: next, reply } = handleBotCommand(current, body.text);
        if (next !== current) {
          await writeState(next);
        }
        return sendJson(res, 200, {
          reply,
          ...buildStateResponse(next)
        });
      }

      if (req.method === 'POST' && mutationRoutes[pathname]) {
        const body = await readJsonBody(req);
        const current = await readState();
        const next = mutationRoutes[pathname](current, body);
        await writeState(next);
        return sendJson(res, 200, buildStateResponse(next));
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

function createAppServer(dataFilePath = null, options = {}) {
  return http.createServer(createRequestHandler(dataFilePath, options));
}

if (require.main === module) {
  loadEnvFile();
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Asistente Financiero escuchando en http://127.0.0.1:${port}`);
  });
}

let cachedDefaultHandler = null;
function defaultServerHandler(req, res) {
  if (!cachedDefaultHandler) {
    loadEnvFile();
    cachedDefaultHandler = createRequestHandler();
  }
  return cachedDefaultHandler(req, res);
}

defaultServerHandler.createAppServer = createAppServer;
defaultServerHandler.createRequestHandler = createRequestHandler;

module.exports = defaultServerHandler;
