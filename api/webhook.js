const { loadEnvFile } = require('../src/config/env');
const { processTelegramUpdate } = require('../src/bot/updateProcessor');
const { appendSecurityLog } = require('../src/security/securityStore');

function readBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 2e6) {
        reject(new Error('Payload demasiado grande'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function webhookHandler(req, res, customDeps = {}) {
  loadEnvFile();

  if (req.method === 'GET') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, mode: 'telegram-webhook' }));
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (expectedSecret) {
    const incomingSecret = req.headers['x-telegram-bot-api-secret-token'];
    if (incomingSecret !== expectedSecret) {
      if (!customDeps.skipSecurityLog) {
        await appendSecurityLog('WEBHOOK_UNAUTHORIZED', 'Petición a /api/webhook sin secreto válido.');
      }
      res.statusCode = 401;
      res.end('Unauthorized');
      return;
    }
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!botToken) {
    res.statusCode = 500;
    res.end('Missing TELEGRAM_BOT_TOKEN');
    return;
  }

  try {
    const update = await readBody(req);
    const multiTenant = String(process.env.SAAS_MODE || '').trim().toLowerCase() === 'true';
    await processTelegramUpdate(update, {
      botToken,
      multiTenant,
      allowedChatId: multiTenant ? '' : (process.env.TELEGRAM_CHAT_ID || '').trim(),
      geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
      encryptionSecret: (process.env.ENCRYPTION_SECRET || process.env.AUTH_SECRET || '').trim(),
      geminiModel: (process.env.GEMINI_MODEL || '').trim() || undefined,
      dashboardUrl: (process.env.DASHBOARD_URL || '').trim(),
      hasDashboardPin: multiTenant ? true : Boolean((process.env.DASHBOARD_PIN || '').trim())
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true }));
  } catch (err) {
    console.error('Error en webhook:', err);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false }));
  }
}

module.exports = webhookHandler;
