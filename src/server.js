const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const engine = require('./core/financeEngine');
const { loadEnvFile } = require('./config/env');
const { loadLedger, saveLedger, DEFAULT_DATA_PATH } = require('./storage/ledgerStore');
const repo = require('./storage/ledgerRepository');
const tenantStore = require('./storage/tenantStore');
const {
  getPlanCatalog,
  getPackageCatalog,
  getPackageInfo,
  getPackageAllowedModules,
  computeSubscriptionPriceUsd,
  checkPackageFeatureAccess,
  isLicenseActive,
  normalizeTier,
  normalizePackageType
} = require('./core/saasRules');
const {
  signSessionToken,
  verifySessionToken,
  hashPassword,
  generateChallenge,
  verifyWebAuthnRegistration,
  verifyWebAuthnAssertion
} = require('./security/cryptoVault');
const { fetchBcvRate, fetchParallelRate } = require('./services/bcvService');
const { handleBotCommand } = require('./bot/commandParser');
const {
  buildDailyCheckInMessage,
  sendTelegramMessage,
  getTelegramWebhookInfo,
  setTelegramWebhook
} = require('./bot/telegramScaffold');
const security = require('./security/securityStore');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const INDEX_HTML_PATH = path.join(__dirname, '..', 'public', 'index.html');
const webhookHandler = require('../api/webhook');
const cronHandler = require('../api/cron');

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function parseCookies(req) {
  const header = req && req.headers && req.headers.cookie;
  if (!header) return {};
  const out = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch (_) {
        out[key] = val;
      }
    }
  }
  return out;
}

function buildSessionCookie(token, maxAgeSec = 60 * 60 * 24 * 14) {
  const parts = [
    `fin_session=${encodeURIComponent(token || '')}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function defaultTestGeminiKey(apiKey) {
  return new Promise((resolve) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const req = https.get(url, { timeout: 8000 }, (resp) => {
      let raw = '';
      resp.on('data', (c) => { raw += c; });
      resp.on('end', () => {
        if (resp.statusCode === 200) return resolve({ ok: true });
        let msg = `HTTP ${resp.statusCode}`;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.error && parsed.error.message) msg = parsed.error.message;
        } catch (_) {}
        resolve({ ok: false, error: msg });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'Tiempo de espera agotado conectando a Gemini.' });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
  });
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
  const safePath = (reqPath === '/' || reqPath === '/index.html')
    ? 'index.html'
    : reqPath.replace(/^\/+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('No encontrado');
  }
  const ext = path.extname(fullPath).toLowerCase();
  const mimeMap = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml; charset=utf-8',
    '.ico': 'image/x-icon'
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  const headers = { 'Content-Type': mime };
  if (safePath === 'sw.js' || ext === '.webmanifest') {
    headers['Cache-Control'] = 'no-cache';
  }
  const buf = fs.readFileSync(fullPath);
  res.writeHead(200, headers);
  return res.end(buf);
}

function buildStateResponse(state, extra = {}) {
  const normalized = engine.normalizeLedger(state);
  return {
    state: normalized,
    summary: engine.getFinancialSummary(normalized),
    projection: engine.getFinancialProjection(normalized),
    charts: engine.getDashboardCharts(normalized),
    ...extra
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
  const saasMode = options.saasMode !== undefined
    ? Boolean(options.saasMode)
    : String(process.env.SAAS_MODE || '').trim().toLowerCase() === 'true';
  const allowPublicRegister = options.allowPublicRegister !== undefined
    ? Boolean(options.allowPublicRegister)
    : String(process.env.ALLOW_PUBLIC_REGISTER || '').trim().toLowerCase() === 'true';

  const securityOpts = {
    forceLocal: forceLocalFile,
    securityDir: options.securityDir || (forceLocalFile ? path.dirname(targetPath) : undefined)
  };
  const tenantOpts = {
    forceLocal: forceLocalFile || options.forceLocalTenants,
    baseDir: options.saasDir || (forceLocalFile ? path.join(path.dirname(targetPath), 'saas') : undefined)
  };

  const resolveAuthSecret = () => {
    if (options.authSecret !== undefined) return String(options.authSecret || '').trim();
    const envSecret = (process.env.AUTH_SECRET || '').trim();
    if (envSecret) return envSecret;
    if (!process.env.VERCEL) return 'local-dev-auth-secret-no-prod';
    return '';
  };

  const resolveEncryptionSecret = () => {
    if (options.encryptionSecret !== undefined) return String(options.encryptionSecret || '').trim();
    const envEnc = (process.env.ENCRYPTION_SECRET || process.env.AUTH_SECRET || '').trim();
    if (envEnc) return envEnc;
    if (!process.env.VERCEL) return 'local-dev-enc-secret-no-prod';
    return '';
  };

  const resolveAdminPin = () => {
    if (options.adminPin !== undefined) return String(options.adminPin || '').trim();
    return (process.env.ADMIN_PIN || process.env.DASHBOARD_PIN || '').trim();
  };

  const resolveAdminContact = () => {
    const rawPhoneStr = String(options.adminPhone !== undefined ? options.adminPhone : (process.env.ADMIN_PHONE || '')).trim();
    const rawEmailStr = String(options.adminEmail !== undefined ? options.adminEmail : (process.env.ADMIN_EMAIL || '')).trim();
    const adminPhones = [];
    const adminEmails = [];
    for (const part of rawPhoneStr.split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      try { adminPhones.push(tenantStore.normalizePhone(clean)); } catch (_) {}
    }
    for (const part of rawEmailStr.split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      try { adminEmails.push(tenantStore.normalizeEmail(clean)); } catch (_) {}
    }
    return {
      adminPhone: adminPhones[0] || '',
      adminEmail: adminEmails[0] || '',
      adminPhones,
      adminEmails
    };
  };

  const isEnvProtectedAdmin = (user) => {
    if (!user) return false;
    const { adminPhones, adminEmails } = resolveAdminContact();
    if (user.phone && adminPhones.includes(String(user.phone))) return true;
    if (user.email && adminEmails.some(e => e.toLowerCase() === String(user.email).toLowerCase())) return true;
    return false;
  };

  const isUserAdminAccount = (user) => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return isEnvProtectedAdmin(user);
  };

  const isAdminIdentifierMatch = (rawIdentifier) => {
    const raw = String(rawIdentifier || '').trim();
    if (!raw) return false;
    const { adminPhones, adminEmails } = resolveAdminContact();
    if (raw.includes('@')) {
      try {
        const em = tenantStore.normalizeEmail(raw).toLowerCase();
        return adminEmails.some(e => e.toLowerCase() === em);
      } catch (_) {
        return false;
      }
    }
    try {
      const ph = tenantStore.normalizePhone(raw);
      return adminPhones.includes(ph);
    } catch (_) {
      return false;
    }
  };

  const withUserAdminFlag = (safeUser) => {
    if (!safeUser) return null;
    const adminFlag = isUserAdminAccount(safeUser);
    const envProtected = isEnvProtectedAdmin(safeUser);
    return {
      ...safeUser,
      role: adminFlag ? 'admin' : (safeUser.role || 'user'),
      isAdmin: adminFlag,
      isEnvAdmin: envProtected
    };
  };

  const notifyOwnerSafely = async (text, payload) => {
    try {
      if (typeof options.notifyOwnerFn === 'function') {
        await options.notifyOwnerFn(text, payload);
        return;
      }
      const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
      const rawChats = (process.env.OWNER_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || '').trim();
      const chatIds = rawChats.split(',').map(s => s.trim()).filter(Boolean);
      if (botToken && chatIds.length > 0) {
        for (const cid of chatIds) {
          await sendTelegramMessage(botToken, cid, text).catch(() => null);
        }
      }
    } catch (_) {}
  };

  const notifyUserTelegramSafely = async (user, text) => {
    try {
      const chatIds = Array.isArray(user && user.telegramChatIds) ? user.telegramChatIds : [];
      if (!chatIds.length) return;
      if (typeof options.notifyUserFn === 'function') {
        for (const cid of chatIds) await options.notifyUserFn(cid, text, user);
        return;
      }
      const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
      if (!botToken) return;
      for (const cid of chatIds) {
        await sendTelegramMessage(botToken, cid, text);
      }
    } catch (_) {}
  };

  const resolvePin = () => {
    if (options.dashboardPin !== undefined) return String(options.dashboardPin || '').trim();
    if (forceLocalFile) return '';
    return (process.env.DASHBOARD_PIN || '').trim();
  };

  const readTokenFromReq = (req) => {
    const hdrs = (req && req.headers) || {};
    const authHdr = hdrs.authorization || hdrs.Authorization;
    if (authHdr && String(authHdr).startsWith('Bearer ')) {
      return String(authHdr).slice(7).trim();
    }
    const headerTok = hdrs['x-session-token'] || hdrs['X-Session-Token'];
    if (headerTok) return String(headerTok).trim();
    const cookies = parseCookies(req);
    return cookies.fin_session || '';
  };

  const testGeminiKey = options.testGeminiKeyFn || defaultTestGeminiKey;

  const mutationRoutes = {
    '/api/bcv': (state, body) => engine.setBcvRate(state, body.rate, 'manual'),
    '/api/parallel': (state, body) => engine.setParallelRate(state, body.rate, 'manual'),
    '/api/accounts/balance': (state, body) => engine.setAccountInitialBalance(state, body),
    '/api/accounts/reconcile': (state, body) => engine.reconcileAccount(state, body),
    '/api/accounts/transfer': (state, body) => engine.transferBetweenAccounts(state, body),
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
    '/api/pagomovil/config': (state, body) => engine.setPagoMovilConfig(state, body),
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
    '/api/business/sale': (state, body) => engine.recordBusinessSale(state, body),
    '/api/business/config': (state, body) => engine.setBusinessConfig(state, body),
    '/api/business/products/save': (state, body) => engine.upsertBusinessProduct(state, body),
    '/api/business/products/delete': (state, body) => engine.deleteBusinessProduct(state, body),
    '/api/loans': (state, body) => engine.recordLoan(state, body),
    '/api/loans/repay': (state, body) => engine.recordLoanRepayment(state, body),
    '/api/reminders/add': (state, body) => engine.addReminder(state, body),
    '/api/reminders/done': (state, body) => engine.completeReminder(state, body.reminderId),
    '/api/reminders/delete': (state, body) => engine.removeReminder(state, body.reminderId),
    '/api/bot/preferences': (state, body) => engine.setBotPreferences(state, body),
    '/api/goals': (state, body) => engine.addSavingsGoal(state, body),
    '/api/goals/contribute': (state, body) => engine.contributeToGoal(state, body)
  };

  return async (req, res) => {
    try {
      const safeRawUrl = String((req && req.url) || '/').replace(/^\/+/, '/');
      let pathname = '/';
      try {
        pathname = new URL(safeRawUrl, 'http://127.0.0.1').pathname.replace(/^\/+/, '/') || '/';
      } catch (_) {
        pathname = safeRawUrl.split('?')[0].split('#')[0] || '/';
      }
      if (pathname === '/api/webhook' || pathname === '/api/webhook.js') {
        return await webhookHandler(req, res);
      }

      if (pathname === '/api/cron' || pathname === '/api/cron.js') {
        return await cronHandler(req, res);
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, saasMode });
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStatic(res, pathname);
      }

      if (saasMode) {
        const authSecret = resolveAuthSecret();
        const encSecret = resolveEncryptionSecret();
        const adminPin = resolveAdminPin();
        const botUsername = (options.botUsername !== undefined ? options.botUsername : (process.env.TELEGRAM_BOT_USERNAME || '')).trim();
        const plans = getPlanCatalog();
        const packages = getPackageCatalog();

        const sessionToken = readTokenFromReq(req);
        const session = sessionToken && authSecret ? verifySessionToken(sessionToken, authSecret) : null;

        if (req.method === 'GET' && pathname === '/api/auth/status') {
          let user = null;
          if (session && session.role === 'user' && session.userId) {
            user = withUserAdminFlag(await tenantStore.getUserById(session.userId, tenantOpts));
          }
          const isAdmin = Boolean(session && (session.role === 'admin' || (user && user.isAdmin)));
          const billingInfo = await tenantStore.getBillingSettings(tenantOpts);
          return sendJson(res, 200, {
            saasMode: true,
            allowPublicRegister,
            authenticated: Boolean(user),
            isAdmin,
            user,
            adminConfigured: Boolean(adminPin),
            plans,
            packages,
            botUsername,
            billingInfo
          });
        }

        if (req.method === 'POST' && pathname === '/api/auth/logout') {
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0) });
        }

        if (req.method === 'POST' && pathname === '/api/auth/request-access') {
          const clientIp = getClientIp(req);
          const rate = await security.checkAndRecordRequestRate(`req_${clientIp}`, { maxAttempts: 5, ...securityOpts });
          if (!rate.allowed) {
            return sendJson(res, 429, { error: 'Demasiadas solicitudes seguidas. Intenta en unos minutos.', code: 'RATE_LIMITED' });
          }
          const body = await readJsonBody(req);
          const requestDoc = await tenantStore.createAccessRequest({
            name: body.name,
            phone: body.phone,
            email: body.email,
            pin: body.pin,
            requestedTier: body.requestedTier,
            requestedPackage: body.requestedPackage,
            requestedCycle: body.requestedCycle,
            paymentMethod: body.paymentMethod,
            reference: body.reference,
            note: body.note
          }, tenantOpts);

          const cycleLabel = requestDoc.requestedCycle === 'annual'
            ? '1 año'
            : (requestDoc.requestedCycle === 'monthly' ? '1 mes' : '7 días gratis');
          const planInfo = plans[requestDoc.requestedTier] || plans.basic;
          const reqPkgInfo = getPackageInfo(requestDoc.requestedPackage);
          const notifyText = [
            '🆕 *Nueva solicitud de acceso*',
            `• Nombre: *${requestDoc.name}*`,
            `• Contacto: ${requestDoc.phone || requestDoc.email}`,
            `• Paquete: *${reqPkgInfo.label}* · Plan: *${planInfo.label}* · Tiempo: *${cycleLabel}*`,
            requestDoc.reference ? `• Pago (${requestDoc.paymentMethod}): Ref \`${requestDoc.reference}\`` : '• Sin comprobante previo (revisar)',
            requestDoc.note ? `• Nota: ${requestDoc.note}` : '',
            'Entra al *Panel Admin* para aprobar con un toque.'
          ].filter(Boolean).join('\n');
          await notifyOwnerSafely(notifyText, requestDoc);
          await security.appendSecurityLog('ACCESS_REQUESTED', `Solicitud de ${requestDoc.name} (${requestDoc.phone || requestDoc.email})`, securityOpts);
          return sendJson(res, 200, { ok: true, request: requestDoc });
        }

        if (req.method === 'POST' && pathname === '/api/auth/register') {
          if (!allowPublicRegister) {
            return sendJson(res, 403, {
              error: 'El registro abierto está deshabilitado. Solicita tu cuenta al administrador.',
              code: 'PUBLIC_REGISTER_DISABLED'
            });
          }
          const clientIp = getClientIp(req);
          const rate = await security.checkPinRateLimit(`reg_${clientIp}`, securityOpts);
          if (!rate.allowed) {
            return sendJson(res, 429, { error: 'Demasiados registros seguidos. Intenta en unos minutos.', code: 'RATE_LIMITED' });
          }
          const body = await readJsonBody(req);
          const user = await tenantStore.createUser({
            name: body.name,
            email: body.email,
            phone: body.phone,
            pin: body.pin,
            planTier: 'basic',
            planStatus: 'trial',
            trialDays: 7,
            starterMode: true,
            bcvRate: Number(body.bcvRate) || 0
          }, tenantOpts);
          const token = signSessionToken({ userId: user.id, role: 'user' }, authSecret);
          await security.appendSecurityLog('USER_REGISTERED', `Nuevo usuario: ${user.name} (${user.id})`, securityOpts);
          return sendJson(res, 200, { ok: true, token, user }, {
            'Set-Cookie': buildSessionCookie(token)
          });
        }

        if (req.method === 'POST' && pathname === '/api/auth/login') {
          const clientIp = getClientIp(req);
          const rate = await security.checkPinRateLimit(`login_${clientIp}`, securityOpts);
          if (!rate.allowed) {
            const mins = Math.max(1, Math.ceil(rate.retryAfterSec / 60));
            return sendJson(res, 429, {
              error: `Demasiados intentos fallidos. Espera ${mins} min.`,
              code: 'PIN_LOCKED'
            });
          }
          const body = await readJsonBody(req);
          let user = await tenantStore.authenticateUser({
            identifier: body.identifier,
            pin: body.pin
          }, tenantOpts);
          if (!user && adminPin && isAdminIdentifierMatch(body.identifier) && isValidPin(adminPin, String(body.pin || ''))) {
            const existingAdminUser = await tenantStore.getRawUserByIdentifier(body.identifier, tenantOpts);
            if (existingAdminUser) {
              user = tenantStore.sanitizeUser(existingAdminUser);
            } else {
              const { adminPhone, adminEmail } = resolveAdminContact();
              user = await tenantStore.createUser({
                name: 'Administrador',
                phone: adminPhone,
                email: adminEmail,
                pinHash: hashPassword(adminPin, { skipStrengthCheck: true }),
                role: 'admin',
                planTier: 'pro_byok',
                planStatus: 'active',
                activeDays: 3650,
                starterMode: true
              }, tenantOpts);
              await security.appendSecurityLog('ADMIN_AUTO_PROVISIONED', `Cuenta Admin auto-creada para ${adminPhone || adminEmail}`, securityOpts);
            }
          }
          if (!user) {
            const latestReq = await tenantStore.findLatestAccessRequestByIdentifier(body.identifier, tenantOpts);
            if (latestReq && latestReq.status === 'pending') {
              return sendJson(res, 403, {
                error: 'Tu solicitud de acceso sigue pendiente por aprobación del administrador. Apenas la apruebe podrás entrar.',
                code: 'ACCESS_REQUEST_PENDING'
              });
            }
            if (latestReq && latestReq.status === 'rejected') {
              return sendJson(res, 403, {
                error: latestReq.adminNote
                  ? `Tu solicitud de acceso fue rechazada (${latestReq.adminNote}). Contacta al administrador.`
                  : 'Tu solicitud de acceso fue rechazada. Contacta al administrador.',
                code: 'ACCESS_REQUEST_REJECTED'
              });
            }
            const failInfo = await security.recordPinFailure(`login_${clientIp}`, securityOpts);
            if (failInfo.locked) {
              return sendJson(res, 429, { error: 'Bloqueado 15 minutos por intentos fallidos.', code: 'PIN_LOCKED' });
            }
            return sendJson(res, 401, {
              error: `Datos o clave incorrectos. Te quedan ${failInfo.remainingAttempts} intento(s).`,
              code: 'INVALID_CREDENTIALS'
            });
          }
          await security.resetPinFailures(`login_${clientIp}`, securityOpts);
          const safeLogged = withUserAdminFlag(user);
          const token = signSessionToken({ userId: safeLogged.id, role: 'user' }, authSecret);
          return sendJson(res, 200, { ok: true, token, user: safeLogged, isAdmin: safeLogged.isAdmin }, {
            'Set-Cookie': buildSessionCookie(token)
          });
        }

        if (req.method === 'POST' && pathname === '/api/auth/webauthn/login/options') {
          const hdrs = (req && req.headers) || {};
          const hostRaw = String(hdrs['x-forwarded-host'] || hdrs.host || 'localhost').split(',')[0].trim();
          const rpId = hostRaw.split(':')[0];
          const challenge = generateChallenge(32);
          const challengeToken = signSessionToken({ typ: 'wa_login', challenge, rpId }, authSecret, 180);
          return sendJson(res, 200, {
            challenge,
            challengeToken,
            rpId,
            timeout: 60000,
            userVerification: 'preferred'
          });
        }

        if (req.method === 'POST' && pathname === '/api/auth/webauthn/login/verify') {
          const body = await readJsonBody(req);
          const tokenData = verifySessionToken(body.challengeToken, authSecret);
          if (!tokenData || tokenData.typ !== 'wa_login') {
            return sendJson(res, 400, { error: 'Desafío biométrico expirado. Intenta otra vez.', code: 'EXPIRED_CHALLENGE' });
          }
          const found = await tenantStore.getPasskeyOwnerAndRecord(body.credentialId, tenantOpts);
          if (!found) {
            return sendJson(res, 401, { error: 'Huella / dispositivo no registrado en ninguna cuenta.', code: 'PASSKEY_NOT_FOUND' });
          }
          const hdrs = (req && req.headers) || {};
          const expectedOrigin = options.expectedWebAuthnOrigin !== undefined
            ? options.expectedWebAuthnOrigin
            : (hdrs.origin || '');
          if (!expectedOrigin) {
            return sendJson(res, 400, { error: 'Falta encabezado Origin para validar biometría.', code: 'INVALID_WEBAUTHN_ORIGIN' });
          }
          const check = verifyWebAuthnAssertion({
            clientDataJSON: body.clientDataJSON,
            authenticatorData: body.authenticatorData,
            signature: body.signature,
            publicKeySpki: found.passkey.publicKeySpki,
            expectedChallenge: tokenData.challenge,
            expectedOrigin,
            expectedRpId: tokenData.rpId,
            previousCounter: Number(found.passkey.counter || 0)
          });
          await tenantStore.updatePasskeyCounter(found.user.id, found.passkey.id, check.counter, tenantOpts);
          const safeUser = withUserAdminFlag(tenantStore.sanitizeUser(found.user));
          const token = signSessionToken({ userId: safeUser.id, role: 'user' }, authSecret);
          return sendJson(res, 200, { ok: true, token, user: safeUser, isAdmin: safeUser.isAdmin }, {
            'Set-Cookie': buildSessionCookie(token)
          });
        }

        if (req.method === 'POST' && pathname === '/api/admin/login') {
          if (!adminPin) {
            return sendJson(res, 503, {
              error: 'Configura ADMIN_PIN en .env para usar el Panel Administrador.',
              code: 'ADMIN_NOT_CONFIGURED'
            });
          }
          const clientIp = getClientIp(req);
          const rate = await security.checkPinRateLimit(`admin_${clientIp}`, securityOpts);
          if (!rate.allowed) {
            return sendJson(res, 429, { error: 'Acceso admin bloqueado temporalmente por intentos fallidos.', code: 'PIN_LOCKED' });
          }
          const body = await readJsonBody(req);
          if (!isValidPin(adminPin, String(body.pin || ''))) {
            const failInfo = await security.recordPinFailure(`admin_${clientIp}`, securityOpts);
            return sendJson(res, failInfo.locked ? 429 : 401, {
              error: failInfo.locked ? 'Bloqueado por 15 minutos.' : `Clave admin incorrecta (${failInfo.remainingAttempts} intentos restantes).`,
              code: failInfo.locked ? 'PIN_LOCKED' : 'INVALID_PIN'
            });
          }
          await security.resetPinFailures(`admin_${clientIp}`, securityOpts);
          const token = signSessionToken({ userId: 'admin', role: 'admin' }, authSecret, 60 * 60 * 12);
          await security.appendSecurityLog('ADMIN_LOGIN', `Sesión admin iniciada desde ${clientIp}`, securityOpts);
          return sendJson(res, 200, { ok: true, token }, {
            'Set-Cookie': buildSessionCookie(token, 60 * 60 * 12)
          });
        }

        if (pathname.startsWith('/api/admin/')) {
          let adminAuthorized = Boolean(session && session.role === 'admin');
          if (!adminAuthorized && session && session.role === 'user' && session.userId) {
            const callerRaw = await tenantStore.getRawUserById(session.userId, tenantOpts);
            adminAuthorized = isUserAdminAccount(callerRaw);
          }
          if (!adminAuthorized) {
            return sendJson(res, 403, { error: 'Se requiere sesión de administrador.', code: 'ADMIN_REQUIRED' });
          }
          if (req.method === 'GET' && pathname === '/api/admin/overview') {
            const [users, payments, accessRequests, billingInfo, securityLogs] = await Promise.all([
              tenantStore.listUsers(tenantOpts),
              tenantStore.listPaymentRequests(tenantOpts),
              tenantStore.listAccessRequests(tenantOpts),
              tenantStore.getBillingSettings(tenantOpts),
              security.getSecurityLogs(securityOpts)
            ]);
            return sendJson(res, 200, {
              users: users.map(withUserAdminFlag),
              payments,
              accessRequests,
              securityLogs: (securityLogs || []).slice(0, 50),
              plans,
              packages,
              botUsername,
              billingInfo
            });
          }
          if (req.method === 'GET' && pathname === '/api/admin/security-logs') {
            const events = await security.getSecurityLogs(securityOpts);
            return sendJson(res, 200, { events: (events || []).slice(0, 80) });
          }
          if (req.method === 'POST' && pathname === '/api/admin/billing-settings') {
            const body = await readJsonBody(req);
            const billingInfo = await tenantStore.saveBillingSettings(body, tenantOpts);
            await security.appendSecurityLog('ADMIN_BILLING_UPDATED', 'Datos de pago y WhatsApp actualizados.', securityOpts);
            return sendJson(res, 200, { ok: true, billingInfo });
          }
          if (req.method === 'POST' && pathname === '/api/admin/users/create') {
            const body = await readJsonBody(req);
            const created = await tenantStore.createUser({
              name: body.name,
              email: body.email,
              phone: body.phone,
              pin: body.pin,
              planTier: body.planTier || 'basic',
              packageType: body.packageType || 'full',
              planStatus: body.activeDays > 0 ? 'active' : 'trial',
              activeDays: Number(body.activeDays) || 0,
              trialDays: Number(body.trialDays) || 7,
              starterMode: true
            }, tenantOpts);
            await security.appendSecurityLog('ADMIN_CREATE_USER', `Cliente creado por admin: ${created.name} (${created.id})`, securityOpts);
            return sendJson(res, 200, { ok: true, user: created });
          }
          if (req.method === 'POST' && pathname === '/api/admin/users/update') {
            const body = await readJsonBody(req);
            if (body.role !== undefined) {
              const targetRaw = await tenantStore.getRawUserById(body.userId, tenantOpts);
              if (!targetRaw) {
                return sendJson(res, 404, { error: 'Usuario no encontrado.', code: 'USER_NOT_FOUND' });
              }
              if (session.role !== 'admin' && adminPin && !isValidPin(adminPin, String(body.adminPin || ''))) {
                return sendJson(res, 403, { error: 'Ingresa tu ADMIN_PIN para otorgar o quitar permisos de Administrador.', code: 'INVALID_ADMIN_PIN' });
              }
              if (String(body.role).toLowerCase() === 'user') {
                if (isEnvProtectedAdmin(targetRaw)) {
                  return sendJson(res, 400, { error: 'Este usuario está protegido por ADMIN_PHONE/ADMIN_EMAIL en variables de entorno.', code: 'ENV_ADMIN_PROTECTED' });
                }
                if (session.userId && session.userId === targetRaw.id) {
                  return sendJson(res, 400, { error: 'No puedes quitarte el rol de Administrador a ti mismo.', code: 'SELF_DEMOTE_BLOCKED' });
                }
              }
            }
            const updated = await tenantStore.adminUpdateUser(body.userId, {
              name: body.name,
              phone: body.phone,
              email: body.email,
              role: body.role,
              planTier: body.planTier,
              packageType: body.packageType,
              planStatus: body.planStatus,
              addDays: body.addDays,
              expiresAt: body.expiresAt,
              newPin: body.newPin
            }, tenantOpts);
            const flagged = withUserAdminFlag(updated);
            const logType = body.role !== undefined ? 'ADMIN_ROLE_CHANGED' : 'ADMIN_UPDATE_USER';
            await security.appendSecurityLog(logType, `Usuario ${flagged.name} (${flagged.id}): ${flagged.role} · ${flagged.planTier}/${flagged.planStatus}`, securityOpts);
            return sendJson(res, 200, { ok: true, user: flagged });
          }
          if (req.method === 'POST' && pathname === '/api/admin/users/delete') {
            const body = await readJsonBody(req);
            const targetRaw = await tenantStore.getRawUserById(body.userId, tenantOpts);
            if (!targetRaw) {
              return sendJson(res, 404, { error: 'Usuario no encontrado.', code: 'USER_NOT_FOUND' });
            }
            if (isEnvProtectedAdmin(targetRaw) || (session.userId && session.userId === targetRaw.id)) {
              return sendJson(res, 400, { error: 'No puedes eliminar la cuenta del administrador principal ni tu propia sesión.', code: 'DELETE_PROTECTED_ADMIN' });
            }
            const deleted = await tenantStore.deleteUser(body.userId, tenantOpts);
            await security.appendSecurityLog('ADMIN_DELETE_USER', `Cliente eliminado: ${deleted.name} (${deleted.id})`, securityOpts);
            return sendJson(res, 200, { ok: true, user: deleted });
          }
          if (req.method === 'POST' && pathname === '/api/admin/payments/approve') {
            const body = await readJsonBody(req);
            const resolvedDays = Math.max(1, Math.round(Number(body.days) || 365));
            const result = await tenantStore.approvePaymentRequest(body.requestId, {
              adminNote: body.adminNote,
              days: resolvedDays
            }, tenantOpts);
            await security.appendSecurityLog('ADMIN_PAYMENT_APPROVED', `Pago ${body.requestId} aprobado (+${resolvedDays}d) para ${result.user.id}`, securityOpts);
            const periodTxt = resolvedDays >= 360 ? '1 año' : (resolvedDays >= 28 ? '1 mes' : `${resolvedDays} días`);
            await notifyUserTelegramSafely(
              result.user,
              `✅ *¡Pago confirmado!*\nSe activó tu acceso por *${periodTxt}* (${getPackageInfo(result.user.packageType).label} · ${(plans[result.user.planTier] || plans.basic).label}).\nVence el: ${String(result.user.expiresAt || '').slice(0, 10)}`
            );
            return sendJson(res, 200, { ok: true, ...result });
          }
          if (req.method === 'POST' && pathname === '/api/admin/payments/reject') {
            const body = await readJsonBody(req);
            const payment = await tenantStore.rejectPaymentRequest(body.requestId, {
              adminNote: body.adminNote
            }, tenantOpts);
            return sendJson(res, 200, { ok: true, payment });
          }
          if (req.method === 'POST' && pathname === '/api/admin/requests/approve') {
            const body = await readJsonBody(req);
            const resolvedDays = Number(body.days) || undefined;
            const result = await tenantStore.approveAccessRequest(body.requestId, {
              days: resolvedDays,
              planTier: body.planTier,
              packageType: body.packageType,
              adminNote: body.adminNote
            }, tenantOpts);
            await security.appendSecurityLog('ADMIN_ACCESS_APPROVED', `Solicitud ${body.requestId} aprobada (+${result.request.approvedDays}d) -> ${result.user.id}`, securityOpts);
            return sendJson(res, 200, { ok: true, ...result });
          }
          if (req.method === 'POST' && pathname === '/api/admin/requests/reject') {
            const body = await readJsonBody(req);
            const request = await tenantStore.rejectAccessRequest(body.requestId, {
              adminNote: body.adminNote
            }, tenantOpts);
            return sendJson(res, 200, { ok: true, request });
          }
          if (req.method === 'POST' && pathname === '/api/admin/requests/delete') {
            const body = await readJsonBody(req);
            await tenantStore.deleteAccessRequest(body.requestId, tenantOpts);
            return sendJson(res, 200, { ok: true });
          }
          if (req.method === 'POST' && pathname === '/api/admin/payments/delete') {
            const body = await readJsonBody(req);
            await tenantStore.deletePaymentRequest(body.requestId, tenantOpts);
            return sendJson(res, 200, { ok: true });
          }
          const resolvePublicWebhookUrl = (incomingReq, overrideUrl = '') => {
            const explicit = String(overrideUrl || '').trim();
            if (explicit) return explicit;
            const hdrs = (incomingReq && incomingReq.headers) || {};
            const fwdHost = String(hdrs['x-forwarded-host'] || hdrs.host || '').split(',')[0].trim();
            const hostGuess = fwdHost && !fwdHost.startsWith('127.') && !fwdHost.startsWith('localhost')
              ? `https://${fwdHost}`
              : '';
            const renderUrl = String(process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
            const dashUrl = String(process.env.DASHBOARD_URL || '').trim().replace(/\/+$/, '');
            const baseUrl = (renderUrl.startsWith('https://') ? renderUrl : '')
              || hostGuess
              || (dashUrl.startsWith('https://') ? dashUrl : '');
            return baseUrl ? `${baseUrl}/api/webhook` : '';
          };
          if (req.method === 'GET' && pathname === '/api/admin/telegram/webhook') {
            const admBotToken = String(options.botToken !== undefined ? options.botToken : (process.env.TELEGRAM_BOT_TOKEN || '')).trim();
            const admWebhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
            const expectedUrl = resolvePublicWebhookUrl(req);
            const getInfoFn = options.getWebhookInfoFn || getTelegramWebhookInfo;
            const infoRes = admBotToken ? await getInfoFn(admBotToken) : { ok: false, error: 'Falta TELEGRAM_BOT_TOKEN' };
            return sendJson(res, 200, {
              configured: Boolean(admBotToken),
              botUsername,
              expectedUrl,
              secretConfigured: Boolean(admWebhookSecret),
              cronSecretConfigured: Boolean((process.env.CRON_SECRET || '').trim()),
              info: infoRes
            });
          }
          if (req.method === 'POST' && pathname === '/api/admin/telegram/webhook/sync') {
            const body = await readJsonBody(req);
            const admBotToken = String(options.botToken !== undefined ? options.botToken : (process.env.TELEGRAM_BOT_TOKEN || '')).trim();
            if (!admBotToken) {
              return sendJson(res, 400, { error: 'Falta TELEGRAM_BOT_TOKEN en el servidor.', code: 'MISSING_BOT_TOKEN' });
            }
            const admWebhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
            const targetUrl = resolvePublicWebhookUrl(req, body.url);
            if (!targetUrl.startsWith('https://')) {
              return sendJson(res, 400, { error: 'La URL pública del webhook debe comenzar por https://', code: 'INVALID_WEBHOOK_URL' });
            }
            const setFn = options.setWebhookFn || setTelegramWebhook;
            const getInfoFn = options.getWebhookInfoFn || getTelegramWebhookInfo;
            const setRes = await setFn(admBotToken, targetUrl, admWebhookSecret);
            if (!setRes || !setRes.ok) {
              return sendJson(res, 502, { error: (setRes && (setRes.description || setRes.error)) || 'Telegram rechazó el webhook.', code: 'WEBHOOK_SYNC_FAILED' });
            }
            const infoRes = await getInfoFn(admBotToken);
            await security.appendSecurityLog('ADMIN_WEBHOOK_SYNCED', `Webhook de Telegram sincronizado a ${targetUrl}`, securityOpts);
            return sendJson(res, 200, { ok: true, targetUrl, info: infoRes });
          }
          if (req.method === 'POST' && pathname === '/api/admin/cron/test') {
            const body = await readJsonBody(req);
            const dryRun = body.dryRun !== false;
            const cronSec = (process.env.CRON_SECRET || '').trim();
            const mockReq = {
              method: 'GET',
              url: dryRun ? '/api/cron?dryRun=1' : '/api/cron',
              headers: cronSec ? { authorization: `Bearer ${cronSec}` } : {}
            };
            let capturedRaw = '';
            const mockRes = {
              statusCode: 200,
              setHeader() {},
              end(chunk) { if (chunk) capturedRaw += String(chunk); }
            };
            await cronHandler(mockReq, mockRes, {
              multiTenant: true,
              tenantOpts,
              dryRun,
              ...(options.fetchBcvRateFn ? { fetchBcvRate: options.fetchBcvRateFn } : {}),
              ...(options.sendTelegramFn ? { sendTelegramMessage: options.sendTelegramFn } : {}),
              skipSecurityLog: true
            });
            let parsed = { ok: mockRes.statusCode === 200 };
            try { parsed = JSON.parse(capturedRaw || '{}'); } catch (_) {}
            await security.appendSecurityLog(
              dryRun ? 'ADMIN_CRON_SIMULATED' : 'ADMIN_CRON_SENT',
              `Cron ${dryRun ? 'simulado' : 'enviado'} desde Panel Admin (status ${mockRes.statusCode})`,
              securityOpts
            );
            return sendJson(res, mockRes.statusCode, parsed);
          }
          return sendJson(res, 404, { error: 'Ruta de administrador no encontrada.' });
        }

        // Rutas de usuario autenticado (aislamiento estricto por session.userId)
        if (!session || session.role !== 'user' || !session.userId) {
          return sendJson(res, 401, { error: 'Inicia sesión para continuar.', code: 'AUTH_REQUIRED' });
        }

        const rawUser = await tenantStore.getRawUserById(session.userId, tenantOpts);
        if (!rawUser) {
          return sendJson(res, 401, { error: 'Tu sesión expiró o la cuenta no existe.', code: 'AUTH_REQUIRED' });
        }
        const safeUser = withUserAdminFlag(tenantStore.sanitizeUser(rawUser));
        const license = isLicenseActive(rawUser);

        const userPkgType = normalizePackageType(rawUser.packageType, 'full');
        const userPkgInfo = getPackageInfo(userPkgType);
        const userAllowedModules = getPackageAllowedModules(userPkgType);
        const buildTenantStateResponse = (st) => {
          const constrained = engine.applyPackageConstraints(st, userAllowedModules);
          return buildStateResponse(constrained, { packageType: userPkgType, packageInfo: userPkgInfo });
        };

        const readTenantState = () => tenantStore.loadUserLedger(rawUser.id, tenantOpts);
        const writeTenantState = (next) => tenantStore.saveUserLedger(rawUser.id, next, tenantOpts);

        if (req.method === 'GET' && pathname === '/api/auth/me') {
          const billingInfo = await tenantStore.getBillingSettings(tenantOpts);
          return sendJson(res, 200, { user: safeUser, isAdmin: safeUser.isAdmin, license, plans, packages, botUsername, billingInfo });
        }

        if (req.method === 'GET' && pathname === '/api/security/logs') {
          return sendJson(res, 200, { events: [] });
        }

        if (req.method === 'GET' && pathname === '/api/backup') {
          const state = await readTenantState();
          const normalized = engine.normalizeLedger(state);
          const today = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
          const body = JSON.stringify({ exportedAt: new Date().toISOString(), user: safeUser.name, state: normalized }, null, 2);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="asistente-financiero-${safeUser.id}-${today}.json"`,
            'Cache-Control': 'no-store'
          });
          return res.end(body);
        }

        if (req.method === 'POST' && pathname === '/api/billing/report') {
          const body = await readJsonBody(req);
          const tier = normalizeTier(body.requestedTier || 'basic');
          const reqPackage = body.requestedPackage
            ? normalizePackageType(body.requestedPackage, 'personal')
            : 'personal';
          const reqPackageInfo = getPackageInfo(reqPackage);
          const billingCycle = String(body.billingCycle || 'annual').toLowerCase() === 'monthly' ? 'monthly' : 'annual';
          const planInfo = plans[tier] || plans.basic;
          const userState = await readTenantState();
          const bcvRate = Number(userState.bcvRate) || 0;
          const amountUsd = computeSubscriptionPriceUsd({ tier, packageType: reqPackage, billingCycle });
          const amountBs = bcvRate > 0 ? engine.round2(amountUsd * bcvRate) : 0;
          const payment = await tenantStore.createPaymentRequest({
            userId: rawUser.id,
            requestedTier: tier,
            requestedPackage: body.requestedPackage ? reqPackage : userPkgType,
            billingCycle,
            requestedDays: billingCycle === 'monthly' ? 30 : 365,
            amountUsd,
            amountBs,
            bcvRate,
            paymentMethod: body.paymentMethod,
            reference: body.reference,
            note: body.note
          }, tenantOpts);

          const notifyText = [
            '💳 *Nuevo pago reportado*',
            `• Cliente: *${safeUser.name}* (${safeUser.phone || safeUser.email})`,
            `• Paquete: *${reqPackageInfo.label}* · Plan: *${planInfo.label}* (${billingCycle === 'monthly' ? '1 mes' : '1 año'} · $${amountUsd}${amountBs > 0 ? ` / ${amountBs} Bs` : ''})`,
            `• Método: ${payment.paymentMethod} · Ref: \`${payment.reference}\``,
            payment.note ? `• Nota: ${payment.note}` : ''
          ].filter(Boolean).join('\n');

          await notifyOwnerSafely(notifyText, payment);
          return sendJson(res, 200, { ok: true, payment });
        }

        if (req.method === 'GET' && pathname === '/api/state') {
          const [state, billingInfo] = await Promise.all([
            readTenantState(),
            tenantStore.getBillingSettings(tenantOpts)
          ]);
          return sendJson(res, 200, { ...buildTenantStateResponse(state), user: safeUser, isAdmin: safeUser.isAdmin, license, billingInfo });
        }

        if (req.method === 'POST' && pathname === '/api/auth/webauthn/register/options') {
          const hdrs = (req && req.headers) || {};
          const hostRaw = String(hdrs['x-forwarded-host'] || hdrs.host || 'localhost').split(',')[0].trim();
          const rpId = hostRaw.split(':')[0];
          const challenge = generateChallenge(32);
          const challengeToken = signSessionToken({ typ: 'wa_reg', userId: rawUser.id, challenge, rpId }, authSecret, 180);
          return sendJson(res, 200, {
            challenge,
            challengeToken,
            rp: { name: 'Asistente Financiero ($ / Bs)', id: rpId },
            user: {
              id: Buffer.from(rawUser.id).toString('base64url'),
              name: rawUser.phone || rawUser.email || rawUser.id,
              displayName: rawUser.name
            },
            pubKeyCredParams: [
              { type: 'public-key', alg: -7 },
              { type: 'public-key', alg: -257 }
            ],
            authenticatorSelection: {
              userVerification: 'preferred',
              residentKey: 'required',
              requireResidentKey: true
            },
            timeout: 60000
          });
        }

        if (req.method === 'POST' && pathname === '/api/auth/webauthn/register/verify') {
          const body = await readJsonBody(req);
          const tokenData = verifySessionToken(body.challengeToken, authSecret);
          if (!tokenData || tokenData.typ !== 'wa_reg' || tokenData.userId !== rawUser.id) {
            return sendJson(res, 400, { error: 'Desafío biométrico expirado. Intenta de nuevo.', code: 'EXPIRED_CHALLENGE' });
          }
          const hdrs = (req && req.headers) || {};
          const expectedOrigin = options.expectedWebAuthnOrigin !== undefined
            ? options.expectedWebAuthnOrigin
            : (hdrs.origin || '');
          if (!expectedOrigin) {
            return sendJson(res, 400, { error: 'Falta encabezado Origin para validar biometría.', code: 'INVALID_WEBAUTHN_ORIGIN' });
          }
          const verified = verifyWebAuthnRegistration({
            clientDataJSON: body.clientDataJSON,
            publicKeySpki: body.publicKeySpki,
            credentialId: body.credentialId,
            expectedChallenge: tokenData.challenge,
            expectedOrigin
          });
          const updated = await tenantStore.addUserPasskey(rawUser.id, {
            credentialId: verified.credentialId,
            publicKeySpki: verified.publicKeySpki,
            label: body.label || 'Huella / Face ID'
          }, tenantOpts);
          return sendJson(res, 200, { ok: true, user: updated });
        }

        if (req.method === 'POST' && pathname === '/api/auth/webauthn/delete') {
          const body = await readJsonBody(req);
          const updated = await tenantStore.removeUserPasskey(rawUser.id, body.credentialId, tenantOpts);
          return sendJson(res, 200, { ok: true, user: updated });
        }

        if (!license.active) {
          return sendJson(res, 403, {
            error: 'Tu suscripción venció o está suspendida. Reporta tu pago o contacta al administrador para reactivarla.',
            code: license.reason || 'LICENSE_EXPIRED'
          });
        }

        if (req.method === 'POST' && pathname === '/api/user/telegram/regenerate') {
          const updated = await tenantStore.regenerateLinkCode(rawUser.id, tenantOpts);
          return sendJson(res, 200, { ok: true, user: updated });
        }

        if (req.method === 'POST' && pathname === '/api/user/telegram/unlink') {
          const body = await readJsonBody(req);
          const updated = await tenantStore.unlinkTelegramChat(rawUser.id, body.chatId, tenantOpts);
          return sendJson(res, 200, { ok: true, user: updated });
        }

        if (req.method === 'POST' && pathname === '/api/user/gemini') {
          const body = await readJsonBody(req);
          const wantsSave = Boolean(String(body.apiKey || '').trim());
          if (wantsSave && normalizeTier(rawUser.planTier) !== 'pro_byok') {
            return sendJson(res, 403, {
              error: 'Para usar tu propia API Key de Gemini primero activa o solicita el Plan Pro (Tu API Gemini).',
              code: 'PLAN_PRO_REQUIRED'
            });
          }
          const updated = await tenantStore.setUserGeminiKey(rawUser.id, body.apiKey || '', encSecret, tenantOpts);
          return sendJson(res, 200, { ok: true, user: updated });
        }

        if (req.method === 'POST' && pathname === '/api/user/gemini/test') {
          const userKey = tenantStore.decryptUserGeminiKey(rawUser, encSecret);
          if (!userKey) {
            return sendJson(res, 400, { error: 'No tienes ninguna API Key de Gemini guardada.', code: 'MISSING_KEY' });
          }
          const result = await testGeminiKey(userKey);
          if (!result.ok) {
            return sendJson(res, 400, { error: `La clave de Gemini falló: ${result.error}`, code: 'INVALID_GEMINI_KEY' });
          }
          return sendJson(res, 200, { ok: true, message: 'Tu API Key de Gemini responde correctamente.' });
        }

        if (req.method === 'GET' && pathname === '/api/bot/checkin') {
          const state = await readTenantState();
          const constrained = engine.applyPackageConstraints(state, userAllowedModules);
          return sendJson(res, 200, { message: buildDailyCheckInMessage(constrained, undefined, { packageType: userPkgType }) });
        }

        if (req.method === 'POST' && pathname === '/api/bcv/sync') {
          const result = await fetchBcvRate();
          if (!result.ok) {
            return sendJson(res, 502, {
              error: `No se pudo consultar la API del BCV (${result.error}). Puedes ingresarla manualmente.`,
              code: 'BCV_API_UNAVAILABLE'
            });
          }
          const current = await readTenantState();
          const next = engine.setBcvRate(current, result.rate, result.source);
          await writeTenantState(next);
          return sendJson(res, 200, buildTenantStateResponse(next));
        }

        if (req.method === 'POST' && pathname === '/api/parallel/sync') {
          const result = await fetchParallelRate();
          if (!result.ok) {
            return sendJson(res, 502, {
              error: `No se pudo consultar la tasa paralela (${result.error}). Puedes ingresarla manualmente.`,
              code: 'PARALLEL_API_UNAVAILABLE'
            });
          }
          const current = await readTenantState();
          const next = engine.setParallelRate(current, result.rate, result.source);
          await writeTenantState(next);
          return sendJson(res, 200, buildTenantStateResponse(next));
        }

        if (req.method === 'POST' && pathname === '/api/bot/command') {
          const body = await readJsonBody(req);
          const current = await readTenantState();
          const { state: next, reply } = handleBotCommand(current, body.text, { packageType: userPkgType });
          if (next !== current) {
            await writeTenantState(next);
          }
          return sendJson(res, 200, {
            reply,
            ...buildTenantStateResponse(next)
          });
        }

        if (req.method === 'POST' && mutationRoutes[pathname]) {
          const body = await readJsonBody(req);
          const featureMap = {
            '/api/chpa/invest': 'business',
            '/api/business/sale': 'business',
            '/api/business/config': 'business',
            '/api/business/products/save': 'business',
            '/api/business/products/delete': 'business',
            '/api/cashea': 'credits',
            '/api/cashea/existing': 'credits',
            '/api/cashea/pay': 'credits',
            '/api/goals': 'goals',
            '/api/goals/contribute': 'goals',
            '/api/fixed': 'fixed',
            '/api/fixed/pay': 'fixed',
            '/api/fixed/delete': 'fixed',
            '/api/planning/schedule/add': 'planning',
            '/api/planning/schedule/delete': 'planning'
          };
          const requiredFeature = featureMap[pathname];
          if (requiredFeature) {
            const check = checkPackageFeatureAccess(userPkgType, requiredFeature);
            if (!check.allowed) {
              return sendJson(res, 403, { error: check.message, code: check.code, packageType: userPkgType });
            }
          }
          if (pathname === '/api/planning/config' && body.enabled !== false) {
            const check = checkPackageFeatureAccess(userPkgType, 'planning');
            if (!check.allowed) {
              return sendJson(res, 403, { error: check.message, code: check.code, packageType: userPkgType });
            }
          }
          if (pathname === '/api/modules/config') {
            if (body.businessEnabled === true) {
              const check = checkPackageFeatureAccess(userPkgType, 'business');
              if (!check.allowed) {
                return sendJson(res, 403, { error: check.message, code: check.code, packageType: userPkgType });
              }
            }
            if (body.creditsEnabled === true) {
              const check = checkPackageFeatureAccess(userPkgType, 'credits');
              if (!check.allowed) {
                return sendJson(res, 403, { error: check.message, code: check.code, packageType: userPkgType });
              }
            }
          }
          const current = await readTenantState();
          let next = mutationRoutes[pathname](current, body);
          if (pathname === '/api/modules/config') {
            next = engine.applyPackageConstraints(next, userAllowedModules);
          }
          await writeTenantState(next);
          return sendJson(res, 200, buildTenantStateResponse(next));
        }

        return sendJson(res, 404, { error: 'Ruta no encontrada' });
      }

      // Modo clásico monousuario (retrocompatible)
      const readState = async () => (
        forceLocalFile ? loadLedger(targetPath) : repo.loadLedgerAsync(targetPath)
      );
      const writeState = async (state) => (
        forceLocalFile ? saveLedger(state, targetPath) : repo.saveLedgerAsync(state, targetPath)
      );

      const activePin = resolvePin();

      if (req.method === 'GET' && pathname === '/api/auth/status') {
        return sendJson(res, 200, { saasMode: false, pinRequired: Boolean(activePin) });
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

async function ensureRenderTelegramWebhook() {
  const renderUrl = String(process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!renderUrl.startsWith('https://') || !botToken) return;
  const expectedUrl = `${renderUrl}/api/webhook`;
  const secret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  try {
    const info = await getTelegramWebhookInfo(botToken);
    const current = info && info.ok && info.data && info.data.result ? info.data.result : null;
    if (current && current.url === expectedUrl && !current.last_error_message) {
      console.log(`Telegram Webhook verificado: ${expectedUrl}`);
      return;
    }
    const res = await setTelegramWebhook(botToken, expectedUrl, secret);
    if (res && res.ok) {
      console.log(`Telegram Webhook sincronizado automáticamente: ${expectedUrl}`);
    } else {
      console.warn('No se pudo auto-sincronizar Telegram Webhook:', res && (res.error || res.body));
    }
  } catch (err) {
    console.warn('Error verificando Telegram Webhook al iniciar:', err.message);
  }
}

if (require.main === module) {
  loadEnvFile();
  const port = Number(process.env.PORT) || 3000;
  const host = (process.env.HOST || '0.0.0.0').trim();
  const server = createAppServer();
  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log(`Asistente Financiero escuchando en http://${displayHost}:${port} (host ${host})`);
    ensureRenderTelegramWebhook().catch(() => {});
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
