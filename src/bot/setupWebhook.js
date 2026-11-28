const https = require('https');
const { loadEnvFile } = require('../config/env');

function callTelegramMethod(botToken, method, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = https.request(
      `https://api.telegram.org/bot${botToken}/${method}`,
      {
        method: payload ? 'POST' : 'GET',
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload)
            }
          : {},
        timeout: 8000
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  loadEnvFile();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!botToken) {
    console.error('❌ Falta TELEGRAM_BOT_TOKEN en .env');
    process.exit(1);
  }

  const arg = (process.argv[2] || '').trim();
  if (!arg || arg === 'status') {
    const info = await callTelegramMethod(botToken, 'getWebhookInfo');
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  if (arg === 'delete') {
    const res = await callTelegramMethod(botToken, 'deleteWebhook', { drop_pending_updates: false });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (!arg.startsWith('https://')) {
    console.error('❌ La URL del webhook debe empezar por https:// (ej. https://tu-app.vercel.app/api/webhook)');
    process.exit(1);
  }

  const body = { url: arg };
  const secret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (secret) {
    body.secret_token = secret;
  }

  const res = await callTelegramMethod(botToken, 'setWebhook', body);
  console.log(JSON.stringify(res, null, 2));
}

main().catch((err) => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
