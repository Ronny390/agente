const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');

const {
  hashPassword,
  verifyPassword,
  encryptSecret,
  decryptSecret,
  signSessionToken,
  verifySessionToken
} = require('../src/security/cryptoVault');
const tenantStore = require('../src/storage/tenantStore');
const { computeSubscriptionPriceUsd, getPackageCatalog } = require('../src/core/saasRules');
const { createRequestHandler } = require('../src/server');
const { processTelegramUpdate } = require('../src/bot/updateProcessor');
const cronHandler = require('../api/cron');

function invoke(handler, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = new PassThrough();
    req.method = method;
    req.url = reqPath;
    req.headers = { ...headers };
    req.socket = { remoteAddress: '127.0.0.1' };
    if (body !== null) {
      const json = JSON.stringify(body);
      req.headers['content-type'] = 'application/json';
      req.end(json);
    } else {
      req.end();
    }

    const chunks = [];
    const resHeaders = {};
    const res = {
      statusCode: 200,
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[String(k).toLowerCase()] = v;
        }
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          raw: Buffer.concat(chunks).toString('utf8')
        });
      }
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-saas-test-'));
  const saasDir = path.join(tmpDir, 'saas');
  const secDir = path.join(tmpDir, 'sec');
  const authSecret = 'test-auth-secret-32-chars-minimum';
  const encSecret = 'test-enc-secret-32-chars-minimum';
  const adminPin = 'Admin9988!';
  const tenantOpts = { forceLocal: true, baseDir: saasDir };

  try {
    // 1. Criptografía: scrypt (exige símbolo especial), AES-256-GCM y tokens HMAC
    assert.throws(() => hashPassword('123456'), { code: 'WEAK_PIN' });
    assert.throws(() => hashPassword('Ab*1'), { code: 'WEAK_PIN' });
    const hashed = hashPassword('Clave*1234');
    assert.ok(verifyPassword('Clave*1234', hashed));
    assert.strictEqual(verifyPassword('MalaClave*', hashed), false);

    const encKey = encryptSecret('AIzaSyTestSecretKey1234567890', encSecret);
    assert.ok(!encKey.includes('AIzaSyTestSecretKey1234567890'));
    assert.strictEqual(decryptSecret(encKey, encSecret), 'AIzaSyTestSecretKey1234567890');

    const tok = signSessionToken({ userId: 'usr_1', role: 'user' }, authSecret, 3600);
    const verifiedTok = verifySessionToken(tok, authSecret);
    assert.strictEqual(verifiedTok.userId, 'usr_1');
    assert.strictEqual(verifySessionToken(tok, 'wrong-secret'), null);
    console.log('✅ Criptografía (scrypt, AES-256-GCM y sesiones HMAC) pasó');

    const ownerNotifs = [];
    const userNotifs = [];
    const handler = createRequestHandler(null, {
      saasMode: true,
      forceLocalTenants: true,
      saasDir,
      securityDir: secDir,
      authSecret,
      encryptionSecret: encSecret,
      adminPin,
      adminPhone: '04147778899,04141110000',
      notifyOwnerFn: async (text, payment) => { ownerNotifs.push({ text, payment }); },
      notifyUserFn: async (chatId, text) => { userNotifs.push({ chatId, text }); },
      testGeminiKeyFn: async (k) => (k.startsWith('AIzaSyValid') ? { ok: true } : { ok: false, error: 'Invalid' })
    });

    // 2. Registro abierto bloqueado por defecto: solo Admin crea clientes
    const blockedReg = await invoke(handler, 'POST', '/api/auth/register', {
      name: 'Intruso',
      phone: '04140000001',
      pin: 'Intruso*1'
    });
    assert.strictEqual(blockedReg.status, 403);
    assert.strictEqual(JSON.parse(blockedReg.raw).code, 'PUBLIC_REGISTER_DISABLED');

    const statusInfo = JSON.parse((await invoke(handler, 'GET', '/api/auth/status')).raw);
    assert.strictEqual(statusInfo.allowPublicRegister, false);

    // Admin inicia sesión y crea Usuario A (Alexly) y Usuario B (Carlos)
    const admLoginRes = await invoke(handler, 'POST', '/api/admin/login', { pin: adminPin });
    assert.strictEqual(admLoginRes.status, 200);
    const admHeaders = { Authorization: `Bearer ${JSON.parse(admLoginRes.raw).token}` };

    const weakCreate = await invoke(handler, 'POST', '/api/admin/users/create', {
      name: 'Debil',
      phone: '04140000001',
      pin: '123456'
    }, admHeaders);
    assert.strictEqual(weakCreate.status, 400);

    const createARes = await invoke(handler, 'POST', '/api/admin/users/create', {
      name: 'Alexly',
      phone: '04141112233',
      pin: 'Alex*1122',
      planTier: 'basic',
      trialDays: 7
    }, admHeaders);
    assert.strictEqual(createARes.status, 200);

    const createBRes = await invoke(handler, 'POST', '/api/admin/users/create', {
      name: 'Carlos',
      phone: '04129998877',
      pin: 'Carl+3344',
      planTier: 'basic',
      trialDays: 7
    }, admHeaders);
    assert.strictEqual(createBRes.status, 200);

    const loginA = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04141112233', pin: 'Alex*1122' });
    assert.strictEqual(loginA.status, 200);
    const dataA = JSON.parse(loginA.raw);
    assert.strictEqual(dataA.user.planTier, 'basic');
    assert.strictEqual(dataA.user.planStatus, 'trial');

    const loginB = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04129998877', pin: 'Carl+3344' });
    assert.strictEqual(loginB.status, 200);
    const dataB = JSON.parse(loginB.raw);

    const authHeadersA = { Authorization: `Bearer ${dataA.token}` };
    const authHeadersB = { Authorization: `Bearer ${dataB.token}` };

    // Usuario A fija saldo y registra gasto; Usuario B no debe ver nada de A
    await invoke(handler, 'POST', '/api/accounts/balance', { accountId: 'efectivo_usd', balance: 100 }, authHeadersA);
    await invoke(handler, 'POST', '/api/expense', {
      accountId: 'efectivo_usd',
      amount: 25,
      inputCurrency: 'USD',
      category: 'Comida',
      description: 'Compra A'
    }, authHeadersA);

    const stateARes = JSON.parse((await invoke(handler, 'GET', '/api/state', null, authHeadersA)).raw);
    const stateBRes = JSON.parse((await invoke(handler, 'GET', '/api/state', null, authHeadersB)).raw);
    assert.strictEqual(stateARes.summary.totalUsdCash, 75);
    assert.strictEqual(stateBRes.summary.totalUsdCash, 0);
    assert.strictEqual(stateBRes.state.accounts.length, 2); // starterMode: solo Efectivo $ y BDV
    assert.strictEqual(stateBRes.summary.planningConfig.enabled, false);

    // Usuario normal no puede entrar al Panel Admin ni usar ruta BYOK estando en Básico
    const userTryAdmin = await invoke(handler, 'GET', '/api/admin/overview', null, authHeadersA);
    assert.strictEqual(userTryAdmin.status, 403);
    const basicTryKey = await invoke(handler, 'POST', '/api/user/gemini', { apiKey: 'AIzaSyValidKeyForAlexly12345' }, authHeadersA);
    assert.strictEqual(basicTryKey.status, 403);
    console.log('✅ Aislamiento multiusuario web y bloqueo de privilegios pasaron');

    // 3. Reporte de pago + Panel Admin aprueba (+1 año) y desbloquea BYOK cifrado
    const payRes = await invoke(handler, 'POST', '/api/billing/report', {
      requestedTier: 'pro_byok',
      paymentMethod: 'Pago Móvil',
      reference: '884411',
      note: 'Pago anual Alexly'
    }, authHeadersA);
    assert.strictEqual(payRes.status, 200);
    const paymentId = JSON.parse(payRes.raw).payment.id;

    const overviewRes = JSON.parse((await invoke(handler, 'GET', '/api/admin/overview', null, admHeaders)).raw);
    assert.strictEqual(overviewRes.users.length, 2);
    assert.strictEqual(overviewRes.payments[0].reference, '884411');

    const approveRes = await invoke(handler, 'POST', '/api/admin/payments/approve', { requestId: paymentId, days: 365 }, admHeaders);
    assert.strictEqual(approveRes.status, 200);
    const approvedUserA = JSON.parse(approveRes.raw).user;
    assert.strictEqual(approvedUserA.planTier, 'pro_byok');
    assert.strictEqual(approvedUserA.planStatus, 'active');

    // Ahora A sí puede guardar y probar su API key de Gemini (sin exponer texto plano al frontend)
    const saveKeyRes = await invoke(handler, 'POST', '/api/user/gemini', { apiKey: 'AIzaSyValidKeyForAlexly12345' }, authHeadersA);
    assert.strictEqual(saveKeyRes.status, 200);
    const savedA = JSON.parse(saveKeyRes.raw).user;
    assert.strictEqual(savedA.hasGeminiKey, true);
    assert.strictEqual(savedA.geminiKeyMask, '••••2345');
    assert.ok(!saveKeyRes.raw.includes('AIzaSyValidKeyForAlexly12345'));

    const testKeyRes = await invoke(handler, 'POST', '/api/user/gemini/test', {}, authHeadersA);
    assert.strictEqual(testKeyRes.status, 200);
    console.log('✅ Panel Admin, aprobación anual y cifrado BYOK de Gemini pasaron');

    // 4. Bot Telegram Multi-Tenant: /vincular, límites Básico/Pro, no-fallback BYOK y aislamiento de borradores
    const sentMsgs = [];
    const editedMsgs = [];
    const geminiCalls = [];
    const botDeps = {
      tenantStore,
      fetchBcvRate: async () => ({ ok: true, rate: 50, source: 'mock' }),
      sendMessage: async (_tok, chatId, text, opts) => { sentMsgs.push({ chatId, text, opts }); return { ok: true }; },
      editMessage: async (_tok, chatId, msgId, text, opts) => { editedMsgs.push({ chatId, msgId, text, opts }); return { ok: true }; },
      answerCallbackQuery: async () => ({ ok: true }),
      downloadFile: async () => ({ buffer: Buffer.from('jpg'), mimeType: 'image/jpeg' }),
      interpretMessage: async ({ apiKey, text }) => {
        geminiCalls.push({ apiKey, text });
        if (apiKey === 'FAIL_ME_KEY') throw new Error('Quota exceeded on user key');
        return {
          action: 'expense',
          amount: 10,
          inputCurrency: 'USD',
          accountId: 'efectivo_usd',
          category: 'Comida',
          description: 'Almuerzo'
        };
      }
    };
    const botCfg = {
      botToken: 'bot-tok',
      multiTenant: true,
      tenantOpts,
      geminiApiKey: 'OWNER_MASTER_KEY',
      encryptionSecret: encSecret,
      dailyAiLimit: 2
    };

    // Chat sin vincular no toca datos ni gasta Gemini
    const unlinkedRes = await processTelegramUpdate(
      { message: { chat: { id: 5001 }, text: 'gaste 10$ comida' } },
      botCfg,
      botDeps
    );
    assert.strictEqual(unlinkedRes.unlinked, true);
    assert.strictEqual(geminiCalls.length, 0);

    // Chat 5001 se vincula a A (pro_byok); Chat 5002 se vincula a B (basic)
    const linkARes = await processTelegramUpdate(
      { message: { chat: { id: 5001 }, text: `/vincular ${dataA.user.linkCode}` } },
      botCfg,
      botDeps
    );
    assert.strictEqual(linkARes.linkedUserId, dataA.user.id);

    const linkBRes = await processTelegramUpdate(
      { message: { chat: { id: 5002 }, text: `/vincular ${dataB.user.linkCode}` } },
      botCfg,
      botDeps
    );
    assert.strictEqual(linkBRes.linkedUserId, dataB.user.id);

    // B en Plan Básico: comandos /saldo funcionan, pero frase libre IA NO gasta la clave del dueño
    const basicAiBlocked = await processTelegramUpdate(
      { message: { chat: { id: 5002 }, text: 'ayer gasté 5 dólares en café' } },
      botCfg,
      botDeps
    );
    assert.strictEqual(basicAiBlocked.aiBlocked, 'PLAN_BASIC_NO_AI');
    assert.strictEqual(geminiCalls.length, 0);

    // A en Pro BYOK usa SU propia clave ('AIzaSyValidKeyForAlexly12345'), jamás 'OWNER_MASTER_KEY'
    const draftARes = await processTelegramUpdate(
      { message: { chat: { id: 5001 }, text: 'gasté 10 dólares en almuerzo' } },
      botCfg,
      botDeps
    );
    assert.strictEqual(geminiCalls.length, 1);
    assert.strictEqual(geminiCalls[0].apiKey, 'AIzaSyValidKeyForAlexly12345');
    assert.ok(draftARes.draft && draftARes.draft.userId === dataA.user.id);

    // B intenta confirmar el borrador de A -> bloqueado por aislamiento
    const crossConfirm = await processTelegramUpdate(
      {
        callback_query: {
          id: 'cb_cross',
          data: `draft:confirm:${draftARes.draft.id}`,
          message: { chat: { id: 5002 }, message_id: 99 }
        }
      },
      botCfg,
      botDeps
    );
    assert.strictEqual(crossConfirm.ignored, true);
    assert.strictEqual(crossConfirm.reason, 'CROSS_TENANT_DRAFT_BLOCKED');

    // B pasa a pro_managed con límite 2/día: 2 análisis pasan, el 3ro queda bloqueado por cuota
    await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: dataB.user.id,
      planTier: 'pro_managed',
      planStatus: 'active',
      addDays: 30
    }, admHeaders);

    await processTelegramUpdate({ message: { chat: { id: 5002 }, text: 'gaste 5$ pan' } }, botCfg, botDeps);
    await processTelegramUpdate({ message: { chat: { id: 5002 }, text: 'gaste 3$ agua' } }, botCfg, botDeps);
    const quotaBlocked = await processTelegramUpdate({ message: { chat: { id: 5002 }, text: 'gaste 2$ te' } }, botCfg, botDeps);
    assert.strictEqual(quotaBlocked.aiBlocked, 'DAILY_AI_QUOTA_REACHED');

    // Suspender a B bloquea tanto API web (excepto backup/billing) como bot Telegram
    await invoke(handler, 'POST', '/api/admin/users/update', { userId: dataB.user.id, planStatus: 'suspended' }, admHeaders);
    const suspendedMut = await invoke(handler, 'POST', '/api/bcv', { rate: 60 }, authHeadersB);
    assert.strictEqual(suspendedMut.status, 403);
    const suspendedBackup = await invoke(handler, 'GET', '/api/backup', null, authHeadersB);
    assert.strictEqual(suspendedBackup.status, 200);
    const suspendedBot = await processTelegramUpdate({ message: { chat: { id: 5002 }, text: '/saldo' } }, botCfg, botDeps);
    assert.strictEqual(suspendedBot.licenseExpired, true);
    console.log('✅ Bot multi-tenant (/vincular, BYOK, cuota Pro, suspensión y bloqueo cruzado) pasó');

    // 5. Cron diario multiusuario envía check-in solo a usuarios activos vinculados (A sí, B suspendido no)
    const cronSent = [];
    process.env.TELEGRAM_BOT_TOKEN = 'bot-tok';
    delete process.env.CRON_SECRET;
    await new Promise((resolve) => {
      const req = { method: 'GET', headers: {} };
      const res = {
        statusCode: 200,
        setHeader() {},
        end(raw) { resolve(JSON.parse(raw)); }
      };
      cronHandler(req, res, {
        multiTenant: true,
        tenantStore,
        tenantOpts,
        fetchBcvRate: async () => ({ ok: true, rate: 95, source: 'mock-bcv' }),
        fetchParallelRate: async () => ({ ok: false }),
        sendTelegramMessage: async (_t, cid, msg) => { cronSent.push({ cid, msg }); return { ok: true }; }
      }).catch(assert.fail);
    });
    assert.strictEqual(cronSent.length, 1);
    assert.strictEqual(cronSent[0].cid, '5001');
    const updatedAState = await tenantStore.loadUserLedger(dataA.user.id, tenantOpts);
    assert.strictEqual(updatedAState.bcvRate, 95);
    console.log('✅ Cron diario multiusuario sincroniza tasa y notifica solo a clientes activos');

    // 6. Admin configura datos de cobro (Telegram/Pago Móvil) y cliente los recibe + aviso al dueño + PWA
    assert.strictEqual(ownerNotifs.length, 1);
    assert.ok(ownerNotifs[0].text.includes('884411'));

    const saveBillRes = await invoke(handler, 'POST', '/api/admin/billing-settings', {
      telegramHandle: '@dueno_demo',
      whatsapp: '584141234567',
      pagoMovil: 'BDV V-12345678 04141234567',
      binance: 'pagos@demo.com'
    }, admHeaders);
    assert.strictEqual(saveBillRes.status, 200);
    const meWithBilling = JSON.parse((await invoke(handler, 'GET', '/api/auth/me', null, authHeadersA)).raw);
    assert.strictEqual(meWithBilling.billingInfo.telegramHandle, 'dueno_demo');
    assert.strictEqual(meWithBilling.billingInfo.whatsapp, '584141234567');
    assert.strictEqual(meWithBilling.billingInfo.pagoMovil, 'BDV V-12345678 04141234567');

    const manifestRes = await invoke(handler, 'GET', '/manifest.webmanifest');
    assert.strictEqual(manifestRes.status, 200);
    assert.ok(manifestRes.headers['content-type'].includes('manifest'));
    const swRes = await invoke(handler, 'GET', '/sw.js');
    assert.strictEqual(swRes.status, 200);
    const iconRes = await invoke(handler, 'GET', '/icon-192.png');
    assert.strictEqual(iconRes.status, 200);
    assert.strictEqual(iconRes.headers['content-type'], 'image/png');

    // 7. Biometría WebAuthn (registro + verificación criptográfica real ES256)
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
    const regOpts = JSON.parse((await invoke(
      handler,
      'POST',
      '/api/auth/webauthn/register/options',
      {},
      { ...authHeadersA, host: 'localhost:3000' }
    )).raw);
    const regClientData = Buffer.from(JSON.stringify({
      type: 'webauthn.create',
      challenge: regOpts.challenge,
      origin: 'http://localhost:3000'
    })).toString('base64url');
    const regVerify = await invoke(handler, 'POST', '/api/auth/webauthn/register/verify', {
      challengeToken: regOpts.challengeToken,
      credentialId: 'cred_demo_1',
      clientDataJSON: regClientData,
      publicKeySpki: spkiB64,
      label: 'Teléfono Demo'
    }, { ...authHeadersA, origin: 'http://localhost:3000' });
    assert.strictEqual(regVerify.status, 200);
    assert.strictEqual(JSON.parse(regVerify.raw).user.passkeys.length, 1);

    const loginOpts = JSON.parse((await invoke(
      handler,
      'POST',
      '/api/auth/webauthn/login/options',
      {},
      { host: 'localhost:3000' }
    )).raw);
    const loginClientDataBuf = Buffer.from(JSON.stringify({
      type: 'webauthn.get',
      challenge: loginOpts.challenge,
      origin: 'http://localhost:3000'
    }));
    const rpHash = crypto.createHash('sha256').update('localhost').digest();
    const authDataBuf = Buffer.concat([rpHash, Buffer.from([0x05, 0, 0, 0, 1])]);
    const signedBuf = Buffer.concat([authDataBuf, crypto.createHash('sha256').update(loginClientDataBuf).digest()]);
    const sigBuf = crypto.sign('sha256', signedBuf, privateKey);
    const loginBioNoOrigin = await invoke(handler, 'POST', '/api/auth/webauthn/login/verify', {
      challengeToken: loginOpts.challengeToken,
      credentialId: 'cred_demo_1',
      clientDataJSON: loginClientDataBuf.toString('base64url'),
      authenticatorData: authDataBuf.toString('base64url'),
      signature: sigBuf.toString('base64url')
    });
    assert.strictEqual(loginBioNoOrigin.status, 400);
    assert.strictEqual(JSON.parse(loginBioNoOrigin.raw).code, 'INVALID_WEBAUTHN_ORIGIN');

    const loginBio = await invoke(handler, 'POST', '/api/auth/webauthn/login/verify', {
      challengeToken: loginOpts.challengeToken,
      credentialId: 'cred_demo_1',
      clientDataJSON: loginClientDataBuf.toString('base64url'),
      authenticatorData: authDataBuf.toString('base64url'),
      signature: sigBuf.toString('base64url')
    }, { origin: 'http://localhost:3000' });
    assert.strictEqual(loginBio.status, 200);
    assert.strictEqual(JSON.parse(loginBio.raw).user.id, dataA.user.id);
    console.log('✅ Datos de cobro/WhatsApp y autenticación biométrica WebAuthn pasaron');

    // 8. Solicitud de acceso propia, aprobación admin (7d / 1 mes), restar tiempo (-1 mes / -1 año) y Modo Admin por teléfono
    const reqRes = await invoke(handler, 'POST', '/api/auth/request-access', {
      name: 'Nuevo Pilot',
      phone: '04147778899',
      pin: 'Pilot*2026',
      requestedTier: 'basic',
      requestedCycle: 'monthly',
      paymentMethod: 'Pago Móvil',
      reference: '551122'
    });
    assert.strictEqual(reqRes.status, 200);
    const reqCreated = JSON.parse(reqRes.raw).request;
    assert.strictEqual(reqCreated.status, 'pending');
    assert.strictEqual(reqCreated.hasChosenPin, true);
    assert.strictEqual(reqCreated.pinHash, undefined);

    const dupReq = await invoke(handler, 'POST', '/api/auth/request-access', {
      name: 'Nuevo Pilot',
      phone: '04147778899',
      pin: 'Pilot*2026'
    });
    assert.strictEqual(dupReq.status, 400);
    assert.strictEqual(JSON.parse(dupReq.raw).code, 'PENDING_EXISTS');

    const admApproveReq = await invoke(handler, 'POST', '/api/admin/requests/approve', {
      requestId: reqCreated.id,
      days: 30
    }, admHeaders);
    assert.strictEqual(admApproveReq.status, 200);
    const createdPilot = JSON.parse(admApproveReq.raw).user;
    assert.strictEqual(createdPilot.planStatus, 'active');

    // Pilot tiene el teléfono configurado en adminPhone -> entra por login normal y ya tiene acceso a Modo Admin
    const pilotLogin = await invoke(handler, 'POST', '/api/auth/login', {
      identifier: '04147778899',
      pin: 'Pilot*2026'
    });
    assert.strictEqual(pilotLogin.status, 200);
    const pilotData = JSON.parse(pilotLogin.raw);
    assert.strictEqual(pilotData.isAdmin, true);
    const pilotHeaders = { Authorization: `Bearer ${pilotData.token}` };
    const pilotAdmOverview = await invoke(handler, 'GET', '/api/admin/overview', null, pilotHeaders);
    assert.strictEqual(pilotAdmOverview.status, 200);
    const pilotPersonalState = await invoke(handler, 'GET', '/api/state', null, pilotHeaders);
    assert.strictEqual(pilotPersonalState.status, 200);

    // Sumar y restar días/meses funciona correctamente
    const subDaysRes = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: createdPilot.id,
      addDays: -40
    }, admHeaders);
    assert.strictEqual(subDaysRes.status, 200);
    const subtractedUser = JSON.parse(subDaysRes.raw).user;
    assert.strictEqual(subtractedUser.planStatus, 'expired');

    // Pago mensual usa monthlyUsd y notifica al cliente por Telegram si está vinculado
    const payMonthlyRes = await invoke(handler, 'POST', '/api/billing/report', {
      requestedTier: 'pro_byok',
      billingCycle: 'monthly',
      paymentMethod: 'Binance USDT',
      reference: 'BIN-9900'
    }, authHeadersA);
    assert.strictEqual(payMonthlyRes.status, 200);
    const monthlyPay = JSON.parse(payMonthlyRes.raw).payment;
    assert.strictEqual(monthlyPay.billingCycle, 'monthly');
    assert.strictEqual(monthlyPay.amountUsd, 2);

    const approveMonthlyRes = await invoke(handler, 'POST', '/api/admin/payments/approve', {
      requestId: monthlyPay.id,
      days: 30
    }, admHeaders);
    assert.strictEqual(approveMonthlyRes.status, 200);
    assert.ok(userNotifs.some(n => String(n.chatId) === '5001' && n.text.includes('1 mes')));
    console.log('✅ Solicitudes de acceso, resta de días, planes mensuales y Modo Admin por teléfono pasaron');

    // 9. Multi-Admin, edición de cliente, borrado seguro y visor de auditoría
    const badPromote = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: dataB.user.id,
      role: 'admin',
      adminPin: 'WrongPin*'
    }, pilotHeaders);
    assert.strictEqual(badPromote.status, 403);

    const goodPromote = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: dataB.user.id,
      role: 'admin',
      adminPin
    }, pilotHeaders);
    assert.strictEqual(goodPromote.status, 200);
    assert.strictEqual(JSON.parse(goodPromote.raw).user.isAdmin, true);

    const carlosLogin2 = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04129998877', pin: 'Carl+3344' });
    const carlosHeaders2 = { Authorization: `Bearer ${JSON.parse(carlosLogin2.raw).token}` };
    const carlosAdminLogs = await invoke(handler, 'GET', '/api/admin/security-logs', null, carlosHeaders2);
    assert.strictEqual(carlosAdminLogs.status, 200);
    assert.ok(JSON.parse(carlosAdminLogs.raw).events.some(e => e.type === 'ADMIN_ROLE_CHANGED'));

    const envDemoteBlocked = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: createdPilot.id,
      role: 'user',
      adminPin
    }, carlosHeaders2);
    assert.strictEqual(envDemoteBlocked.status, 400);
    assert.strictEqual(JSON.parse(envDemoteBlocked.raw).code, 'ENV_ADMIN_PROTECTED');

    const selfDemoteBlocked = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: dataB.user.id,
      role: 'user',
      adminPin
    }, carlosHeaders2);
    assert.strictEqual(selfDemoteBlocked.status, 400);
    assert.strictEqual(JSON.parse(selfDemoteBlocked.raw).code, 'SELF_DEMOTE_BLOCKED');

    // Editar nombre y teléfono de Carlos y verificar login con nuevo teléfono
    const editRes = await invoke(handler, 'POST', '/api/admin/users/update', {
      userId: dataB.user.id,
      name: 'Carlos Modificado',
      phone: '04127776655'
    }, admHeaders);
    assert.strictEqual(editRes.status, 200);
    const oldPhoneLogin = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04129998877', pin: 'Carl+3344' });
    assert.strictEqual(oldPhoneLogin.status, 401);
    const newPhoneLogin = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04127776655', pin: 'Carl+3344' });
    assert.strictEqual(newPhoneLogin.status, 200);
    assert.strictEqual(JSON.parse(newPhoneLogin.raw).user.name, 'Carlos Modificado');

    // Borrar cliente de prueba y solicitud resuelta (pero bloquear borrar ADMIN_PHONE)
    const delProtected = await invoke(handler, 'POST', '/api/admin/users/delete', { userId: createdPilot.id }, admHeaders);
    assert.strictEqual(delProtected.status, 400);
    const delTempRes = await invoke(handler, 'POST', '/api/admin/users/create', {
      name: 'Temp Delete',
      phone: '04241234567',
      pin: 'Temp*1234',
      activeDays: 7
    }, admHeaders);
    const tempUserId = JSON.parse(delTempRes.raw).user.id;
    const delOk = await invoke(handler, 'POST', '/api/admin/users/delete', { userId: tempUserId }, admHeaders);
    assert.strictEqual(delOk.status, 200);
    const delReqOk = await invoke(handler, 'POST', '/api/admin/requests/delete', { requestId: reqCreated.id }, admHeaders);
    assert.strictEqual(delReqOk.status, 200);
    console.log('✅ Multi-Admin, edición de cliente, borrado seguro y visor de auditoría pasaron');

    // 10. Rate limiting en login protege contra fuerza bruta
    for (let i = 0; i < 5; i += 1) {
      await invoke(handler, 'POST', '/api/auth/login', { identifier: '04141112233', pin: 'Mala*0000' });
    }
    const lockedRes = await invoke(handler, 'POST', '/api/auth/login', { identifier: '04141112233', pin: 'Alex*1122' });
    assert.strictEqual(lockedRes.status, 429);
    console.log('✅ Rate limit anti-fuerza bruta en login multiusuario pasó');

    // 10. Auto-provisión invisible de Admin desde login normal (ADMIN_PHONE + ADMIN_PIN) y rate limit en request-access
    const autoHandler = createRequestHandler(null, {
      saasMode: true,
      forceLocalTenants: true,
      saasDir: path.join(tmpDir, 'saas_auto'),
      securityDir: path.join(tmpDir, 'sec_auto'),
      authSecret,
      encryptionSecret: encSecret,
      adminPin: 'AdminAuto*99',
      adminPhone: '04125892149'
    });
    const autoAdmLogin = await invoke(autoHandler, 'POST', '/api/auth/login', {
      identifier: '+584125892149',
      pin: 'AdminAuto*99'
    });
    assert.strictEqual(autoAdmLogin.status, 200);
    const autoAdmData = JSON.parse(autoAdmLogin.raw);
    assert.strictEqual(autoAdmData.isAdmin, true);
    assert.strictEqual(autoAdmData.user.phone, '584125892149');
    const autoAdmHeaders = { Authorization: `Bearer ${autoAdmData.token}` };
    assert.strictEqual((await invoke(autoHandler, 'GET', '/api/admin/overview', null, autoAdmHeaders)).status, 200);
    assert.strictEqual((await invoke(autoHandler, 'GET', '/api/state', null, autoAdmHeaders)).status, 200);

    // 11. Aviso claro en login si solicitud está pendiente o rechazada, y traspaso web /api/accounts/transfer
    const pendingReqRes = await invoke(autoHandler, 'POST', '/api/auth/request-access', {
      name: 'Esperando Aprob',
      phone: '04145550001',
      pin: 'Espera*26'
    }, { 'x-forwarded-for': '203.0.113.77' });
    assert.strictEqual(pendingReqRes.status, 200);
    const pendingReqId = JSON.parse(pendingReqRes.raw).request.id;

    const tryPendingLogin = await invoke(autoHandler, 'POST', '/api/auth/login', {
      identifier: '04145550001',
      pin: 'Espera*26'
    }, { 'x-forwarded-for': '203.0.113.78' });
    assert.strictEqual(tryPendingLogin.status, 403);
    assert.strictEqual(JSON.parse(tryPendingLogin.raw).code, 'ACCESS_REQUEST_PENDING');

    await invoke(autoHandler, 'POST', '/api/admin/requests/reject', {
      requestId: pendingReqId,
      adminNote: 'Falta teléfono correcto'
    }, autoAdmHeaders);
    const tryRejectedLogin = await invoke(autoHandler, 'POST', '/api/auth/login', {
      identifier: '04145550001',
      pin: 'Espera*26'
    }, { 'x-forwarded-for': '203.0.113.78' });
    assert.strictEqual(tryRejectedLogin.status, 403);
    assert.strictEqual(JSON.parse(tryRejectedLogin.raw).code, 'ACCESS_REQUEST_REJECTED');

    // Traspaso / cambio vía API autenticado (en starterMode creamos cuenta Bs y transferimos)
    const addBsRes = await invoke(autoHandler, 'POST', '/api/accounts/add', { name: 'BDV', currency: 'Bs' }, autoAdmHeaders);
    assert.strictEqual(addBsRes.status, 200);
    const bsAcc = JSON.parse(addBsRes.raw).summary.accounts.find(a => a.currency === 'Bs');
    await invoke(autoHandler, 'POST', '/api/accounts/balance', { accountId: 'efectivo_usd', balance: 50 }, autoAdmHeaders);
    await invoke(autoHandler, 'POST', '/api/bcv', { rate: 100 }, autoAdmHeaders);
    const trfApiRes = await invoke(autoHandler, 'POST', '/api/accounts/transfer', {
      fromAccountId: 'efectivo_usd',
      toAccountId: bsAcc.id,
      inputCurrency: 'USD',
      amount: 15,
      description: 'Cambio demo'
    }, autoAdmHeaders);
    assert.strictEqual(trfApiRes.status, 200);
    const trfBody = JSON.parse(trfApiRes.raw);
    assert.strictEqual(trfBody.summary.totalUsdCash, 35);
    assert.strictEqual(trfBody.summary.totalBs, 1500);
    console.log('✅ Aviso de solicitud pendiente/rechazada y traspasos /api/accounts/transfer pasaron');

    // Rate limit real en /api/auth/request-access bloquea al 6to intento desde misma IP
    for (let i = 0; i < 5; i += 1) {
      const r = await invoke(autoHandler, 'POST', '/api/auth/request-access', {
        name: `Spam ${i}`,
        phone: `0414000100${i}`,
        pin: 'Spam*2026'
      }, { 'x-forwarded-for': '203.0.113.9' });
      assert.strictEqual(r.status, 200);
    }
    const sixthReq = await invoke(autoHandler, 'POST', '/api/auth/request-access', {
      name: 'Spam 6',
      phone: '04140001009',
      pin: 'Spam*2026'
    }, { 'x-forwarded-for': '203.0.113.9' });
    assert.strictEqual(sixthReq.status, 429);
    assert.strictEqual(JSON.parse(sixthReq.raw).code, 'RATE_LIMITED');

    // 12. Diagnóstico y sincronización de Webhook de Telegram desde Panel Admin
    let syncedTargetUrl = '';
    const whHandler = createRequestHandler(null, {
      saasMode: true,
      forceLocalTenants: true,
      saasDir: path.join(tmpDir, 'saas_auto'),
      securityDir: path.join(tmpDir, 'sec_auto'),
      authSecret,
      encryptionSecret: encSecret,
      adminPin: 'AdminAuto*99',
      adminPhone: '04125892149',
      botToken: 'bot-token-demo',
      getWebhookInfoFn: async () => ({
        ok: true,
        data: { result: { url: syncedTargetUrl || 'https://viejo.vercel.app/api/webhook', pending_update_count: 2 } }
      }),
      setWebhookFn: async (_tok, url) => {
        syncedTargetUrl = url;
        return { ok: true, result: true };
      }
    });
    const whCheckRes = await invoke(whHandler, 'GET', '/api/admin/telegram/webhook', null, {
      ...autoAdmHeaders,
      host: 'mi-app-finanzas.onrender.com'
    });
    assert.strictEqual(whCheckRes.status, 200);
    const whCheckData = JSON.parse(whCheckRes.raw);
    assert.strictEqual(whCheckData.configured, true);
    assert.strictEqual(whCheckData.expectedUrl, 'https://mi-app-finanzas.onrender.com/api/webhook');
    assert.strictEqual(whCheckData.info.data.result.url, 'https://viejo.vercel.app/api/webhook');

    const whSyncRes = await invoke(whHandler, 'POST', '/api/admin/telegram/webhook/sync', {}, {
      ...autoAdmHeaders,
      host: 'mi-app-finanzas.onrender.com'
    });
    assert.strictEqual(whSyncRes.status, 200);
    const whSyncData = JSON.parse(whSyncRes.raw);
    assert.strictEqual(whSyncData.ok, true);
    assert.strictEqual(whSyncData.targetUrl, 'https://mi-app-finanzas.onrender.com/api/webhook');
    assert.strictEqual(whSyncData.info.data.result.url, 'https://mi-app-finanzas.onrender.com/api/webhook');

    // 13. Vinculación automática de Telegram en 1 toque via /start CODIGO (deep link t.me/bot?start=CODIGO)
    const dlOpts = { forceLocal: true, baseDir: path.join(tmpDir, 'saas_auto') };
    const dlUser = await tenantStore.createUser({
      name: 'DeepLink User',
      phone: '04147778899',
      pin: 'Deep*2026',
      planTier: 'basic',
      planStatus: 'active',
      activeDays: 30
    }, dlOpts);
    const dlRes = await processTelegramUpdate(
      { message: { chat: { id: 88776655 }, text: `/start ${dlUser.linkCode}` } },
      { botToken: 'tok', multiTenant: true, tenantOpts: dlOpts },
      {
        tenantStore,
        sendMessage: async () => ({ ok: true })
      }
    );
    assert.strictEqual(dlRes.linkedUserId, dlUser.id);
    assert.ok(dlRes.reply.includes('vinculada automáticamente'));

    // 14. Simulación segura de Cron desde Panel Admin (dryRun=true por defecto no manda mensajes reales)
    const cronSentLogs = [];
    const cronAdminHandler = createRequestHandler(null, {
      saasMode: true,
      forceLocalTenants: true,
      saasDir: path.join(tmpDir, 'saas_auto'),
      securityDir: path.join(tmpDir, 'sec_auto'),
      authSecret,
      encryptionSecret: encSecret,
      adminPin: 'AdminAuto*99',
      adminPhone: '04125892149',
      fetchBcvRateFn: async () => ({ ok: true, rate: 105, source: 'mock-bcv' }),
      sendTelegramFn: async (_tok, cid, msg) => {
        cronSentLogs.push({ cid, msg });
        return { ok: true };
      }
    });
    const simCronRes = await invoke(cronAdminHandler, 'POST', '/api/admin/cron/test', {}, autoAdmHeaders);
    assert.strictEqual(simCronRes.status, 200);
    const simCronData = JSON.parse(simCronRes.raw);
    assert.strictEqual(simCronData.dryRun, true);
    assert.strictEqual(simCronData.sentMessagesCount, 0);
    assert.strictEqual(cronSentLogs.length, 0);

    console.log('✅ Auto-provisión Admin invisible, deep-link /start CODIGO, Cron dry-run, diagnóstico Webhook y rate limit pasaron');

    // 15. Paquetes comerciales (Pack Personal, Pack Negocio, Suite Completa): precios, candados API, bot y cambio desde Admin
    const pkgCatalog = getPackageCatalog();
    assert.ok(pkgCatalog.personal && pkgCatalog.business && pkgCatalog.full);
    assert.strictEqual(computeSubscriptionPriceUsd({ tier: 'pro_byok', packageType: 'business', billingCycle: 'monthly' }), 3);
    assert.strictEqual(computeSubscriptionPriceUsd({ tier: 'pro_managed', packageType: 'full', billingCycle: 'annual' }), 32);

    const statusWithPkgs = await invoke(cronAdminHandler, 'GET', '/api/auth/status');
    assert.strictEqual(statusWithPkgs.status, 200);
    assert.ok(JSON.parse(statusWithPkgs.raw).packages.business);

    // Usuario Pack Personal creado por Admin -> bloquea negocio/ventas y módulo emprendimiento
    const pUserRes = await invoke(cronAdminHandler, 'POST', '/api/admin/users/create', {
      name: 'Solo Personal',
      phone: '04148880001',
      pin: 'Pers*2026',
      packageType: 'personal',
      planTier: 'basic',
      activeDays: 30
    }, autoAdmHeaders);
    assert.strictEqual(pUserRes.status, 200);
    const pUser = JSON.parse(pUserRes.raw).user;
    assert.strictEqual(pUser.packageType, 'personal');

    const pLoginRes = await invoke(cronAdminHandler, 'POST', '/api/auth/login', {
      identifier: '04148880001',
      pin: 'Pers*2026'
    });
    assert.strictEqual(pLoginRes.status, 200);
    const pHeaders = { Authorization: `Bearer ${JSON.parse(pLoginRes.raw).token}` };

    const pStateRes = await invoke(cronAdminHandler, 'GET', '/api/state', null, pHeaders);
    assert.strictEqual(pStateRes.status, 200);
    const pStateData = JSON.parse(pStateRes.raw);
    assert.strictEqual(pStateData.packageType, 'personal');
    assert.strictEqual(pStateData.summary.modulesConfig.businessEnabled, false);
    assert.strictEqual(pStateData.summary.modulesConfig.creditsEnabled, true);

    const pBlockedSale = await invoke(cronAdminHandler, 'POST', '/api/business/sale', {
      accountId: 'efectivo_usd',
      amount: 10,
      inputCurrency: 'USD',
      paidNow: true,
      description: 'Helado'
    }, pHeaders);
    assert.strictEqual(pBlockedSale.status, 403);
    assert.strictEqual(JSON.parse(pBlockedSale.raw).code, 'PACKAGE_UPGRADE_REQUIRED');

    const pBlockedMod = await invoke(cronAdminHandler, 'POST', '/api/modules/config', {
      businessEnabled: true
    }, pHeaders);
    assert.strictEqual(pBlockedMod.status, 403);
    assert.strictEqual(JSON.parse(pBlockedMod.raw).code, 'PACKAGE_UPGRADE_REQUIRED');

    const pBotBlocked = await invoke(cronAdminHandler, 'POST', '/api/bot/command', {
      text: 'vendi 6$ efectivo 3 helados'
    }, pHeaders);
    assert.strictEqual(pBotBlocked.status, 200);
    assert.ok(JSON.parse(pBotBlocked.raw).reply.includes('Pack Personal'));

    // Usuario Pack Negocio creado por Admin -> bloquea Cashea, Metas y Planificación hogar, pero permite ventas
    const bUserRes = await invoke(cronAdminHandler, 'POST', '/api/admin/users/create', {
      name: 'Bodega Express',
      phone: '04148880002',
      pin: 'Nego*2026',
      packageType: 'business',
      planTier: 'pro_byok',
      activeDays: 30
    }, autoAdmHeaders);
    assert.strictEqual(bUserRes.status, 200);
    const bLoginRes = await invoke(cronAdminHandler, 'POST', '/api/auth/login', {
      identifier: '04148880002',
      pin: 'Nego*2026'
    });
    const bHeaders = { Authorization: `Bearer ${JSON.parse(bLoginRes.raw).token}` };

    const bBlockedCashea = await invoke(cronAdminHandler, 'POST', '/api/cashea', {
      accountId: 'efectivo_usd',
      description: 'Zapatos',
      totalUsd: 40,
      initialUsd: 10,
      installmentsCount: 3
    }, bHeaders);
    assert.strictEqual(bBlockedCashea.status, 403);
    assert.strictEqual(JSON.parse(bBlockedCashea.raw).code, 'PACKAGE_UPGRADE_REQUIRED');

    const bAllowedSale = await invoke(cronAdminHandler, 'POST', '/api/business/sale', {
      accountId: 'efectivo_usd',
      amount: 15,
      inputCurrency: 'USD',
      paidNow: true,
      description: 'Combo café'
    }, bHeaders);
    assert.strictEqual(bAllowedSale.status, 200);
    assert.strictEqual(JSON.parse(bAllowedSale.raw).summary.accounts.find(a => a.id === 'efectivo_usd').balance, 15);

    // Inventario corto en Pack Negocio (y bloqueado en Pack Personal)
    const pBlockedProd = await invoke(cronAdminHandler, 'POST', '/api/business/products/save', {
      name: 'Refresco',
      costUsd: 1,
      priceUsd: 2,
      stock: 5
    }, pHeaders);
    assert.strictEqual(pBlockedProd.status, 403);
    assert.strictEqual(JSON.parse(pBlockedProd.raw).code, 'PACKAGE_UPGRADE_REQUIRED');

    const bSaveProd = await invoke(cronAdminHandler, 'POST', '/api/business/products/save', {
      name: 'Café molido',
      kind: 'sale',
      unit: 'paq',
      costUsd: 3,
      priceUsd: 5,
      stock: 2,
      minStock: 3
    }, bHeaders);
    assert.strictEqual(bSaveProd.status, 200);
    const savedProd = JSON.parse(bSaveProd.raw).summary.products[0];
    assert.strictEqual(savedProd.isLowStock, true);

    const bBotStock = await invoke(cronAdminHandler, 'POST', '/api/bot/command', { text: '/stock' }, bHeaders);
    assert.strictEqual(bBotStock.status, 200);
    assert.ok(JSON.parse(bBotStock.raw).reply.includes('Café molido'));

    const bAutoSale = await invoke(cronAdminHandler, 'POST', '/api/business/sale', {
      accountId: 'efectivo_usd',
      productId: savedProd.id,
      quantity: 1,
      paidNow: true
    }, bHeaders);
    assert.strictEqual(bAutoSale.status, 200);
    const bAutoSummary = JSON.parse(bAutoSale.raw).summary;
    assert.strictEqual(bAutoSummary.accounts.find(a => a.id === 'efectivo_usd').balance, 20);
    assert.strictEqual(bAutoSummary.products[0].stock, 1);

    // Reportar pago para subir de Pack Personal a Suite Completa y aprobar desde Admin
    const upgPayRes = await invoke(cronAdminHandler, 'POST', '/api/billing/report', {
      requestedPackage: 'full',
      requestedTier: 'pro_byok',
      billingCycle: 'monthly',
      paymentMethod: 'Binance USDT',
      reference: 'BIN-FULL-999'
    }, pHeaders);
    assert.strictEqual(upgPayRes.status, 200);
    const upgPay = JSON.parse(upgPayRes.raw).payment;
    assert.strictEqual(upgPay.requestedPackage, 'full');
    assert.strictEqual(upgPay.amountUsd, 4);

    const apprUpgRes = await invoke(cronAdminHandler, 'POST', '/api/admin/payments/approve', {
      requestId: upgPay.id,
      days: 30
    }, autoAdmHeaders);
    assert.strictEqual(apprUpgRes.status, 200);
    assert.strictEqual(JSON.parse(apprUpgRes.raw).user.packageType, 'full');

    const pUnlockedSale = await invoke(cronAdminHandler, 'POST', '/api/business/sale', {
      accountId: 'efectivo_usd',
      amount: 12,
      inputCurrency: 'USD',
      paidNow: true,
      description: 'Venta ya en Suite Completa'
    }, pHeaders);
    assert.strictEqual(pUnlockedSale.status, 200);

    console.log('✅ Paquetes comerciales (Personal, Negocio, Completa), precios, candados y upgrade pasaron');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ Falló tests/saas.test.js:', err);
  process.exit(1);
});
