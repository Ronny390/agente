const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('./core/financeEngine');
const { loadEnvFile } = require('./config/env');
const { loadLedger, saveLedger, DEFAULT_DATA_PATH } = require('./storage/ledgerStore');
const repo = require('./storage/ledgerRepository');
const { fetchBcvRate, fetchParallelRate } = require('./services/bcvService');
const { handleBotCommand } = require('./bot/commandParser');
const { buildDailyCheckInMessage } = require('./bot/telegramScaffold');
const security = require('./security/securityStore');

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
    projection: engine.getFinancialProjection(normalized),
    charts: engine.getDashboardCharts(normalized)
  };
}

function isValidPin(expectedPin, providedPin) {
  if (!expectedPin) return true;
  if (!providedPin || typeof providedPin !== 'string') return false;
  const h1 = crypto.createHash('sha256').update(String(expectedPin)).digest();
  const h2 = crypto.createHash('sha256').update(String(providedPin)).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function getClientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  const real = req.headers && req.headers['x-real-ip'];
  if (real) return String(real).trim();
  return (req.socket && req.socket.remoteAddress) || 'local';
}

function createRequestHandler(dataFilePath = null, options = {}) {
  const forceLocalFile = Boolean(dataFilePath);
  const targetPath = dataFilePath || DEFAULT_DATA_PATH;
  const securityOpts = {
    forceLocal: forceLocalFile,
    securityDir: options.securityDir || (forceLocalFile ? path.dirname(targetPath) : undefined)
  };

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
    '/api/parallel': (state, body) => engine.setParallelRate(state, body.rate, 'manual'),
    '/api/accounts/balance': (state, body) => engine.setAccountInitialBalance(state, body),
    '/api/accounts/reconcile': (state, body) => engine.reconcileAccount(state, body),
    '/api/accounts/add': (state, body) => engine.addAccount(state, body),
    '/api/accounts/rename': (state, body) => engine.renameAccount(state, body),
    '/api/accounts/delete': (state, body) => engine.removeAccount(state, body),
    '/api/categories/add': (state, body) => engine.addCategory(state, body),
    '/api/categories/rename': (state, body) => engine.renameCategory(state, body),
    '/api/categories/delete': (state, body) => engine.removeCategory(state, body),
    '/api/planning/config': (state, body) => engine.setPlanningConfig(state, body),
    '/api/planning/schedule/add': (state, body) => engine.addPayScheduleItem(state, body),
    '/api/planning/schedule/delete': (state, body) => engine.removePayScheduleItem(state, body),
    '/api/modules/config': (state, body) => engine.setModulesConfig(state, body),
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
    '/api/business/config': (state, body) => engine.setBusinessConfig(state, body),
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
        const clientIp = getClientIp(req);
        const rate = await security.checkPinRateLimit(clientIp, securityOpts);
        if (!rate.allowed) {
          const mins = Math.max(1, Math.ceil(rate.retryAfterSec / 60));
          return sendJson(res, 429, {
            error: `Demasiados intentos fallidos. Espera ${mins} min para volver a intentar.`,
            code: 'PIN_LOCKED'
          });
        }
        const body = await readJsonBody(req);
        const headerPin = req.headers && req.headers['x-dashboard-pin'];
        const candidate = body.pin !== undefined ? String(body.pin) : String(headerPin || '');
        if (!isValidPin(activePin, candidate)) {
          const failInfo = await security.recordPinFailure(clientIp, securityOpts);
          if (failInfo.locked) {
            return sendJson(res, 429, {
              error: 'Demasiados intentos fallidos. Bloqueado por 15 minutos.',
              code: 'PIN_LOCKED'
            });
          }
          return sendJson(res, 401, {
            error: `PIN incorrecto. Te quedan ${failInfo.remainingAttempts} intento(s).`,
            code: 'INVALID_PIN'
          });
        }
        await security.resetPinFailures(clientIp, securityOpts);
        return sendJson(res, 200, { ok: true });
      }

      if (activePin) {
        const incomingPin = req.headers && req.headers['x-dashboard-pin'];
        const clientIp = getClientIp(req);
        if (!isValidPin(activePin, incomingPin ? String(incomingPin) : '')) {
          if (incomingPin) {
            const rate = await security.checkPinRateLimit(clientIp, securityOpts);
            if (!rate.allowed) {
              return sendJson(res, 429, { error: 'Bloqueado temporalmente por intentos fallidos.', code: 'PIN_LOCKED' });
            }
            await security.recordPinFailure(clientIp, securityOpts);
          }
          return sendJson(res, 401, {
            error: 'Se requiere PIN para acceder al panel.',
            code: 'PIN_REQUIRED'
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/security/logs') {
        const logs = await security.getSecurityLogs(securityOpts);
        return sendJson(res, 200, { events: logs });
      }

      if (req.method === 'GET' && pathname === '/api/backup') {
        const state = await readState();
        const normalized = engine.normalizeLedger(state);
        await security.appendSecurityLog('BACKUP_EXPORTED', 'Respaldo JSON descargado desde el Dashboard.', securityOpts);
        const today = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
        const body = JSON.stringify({ exportedAt: new Date().toISOString(), state: normalized }, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="asistente-financiero-backup-${today}.json"`,
          'Cache-Control': 'no-store'
        });
        return res.end(body);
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

      if (req.method === 'POST' && pathname === '/api/parallel/sync') {
        const result = await fetchParallelRate();
        if (!result.ok) {
          return sendJson(res, 502, {
            error: `No se pudo consultar la tasa paralela (${result.error}). Puedes ingresarla manualmente.`,
            code: 'PARALLEL_API_UNAVAILABLE'
          });
        }
        const current = await readState();
        const next = engine.setParallelRate(current, result.rate, result.source);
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
