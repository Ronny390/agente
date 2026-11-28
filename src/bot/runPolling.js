const https = require('https');
const { loadEnvFile } = require('../config/env');
const repo = require('../storage/ledgerRepository');
const { isAuthorizedChat, processTelegramUpdate } = require('./updateProcessor');

function telegramGetUpdates(botToken, offset, timeoutSec = 25) {
  const url = `https://api.telegram.org/bot${botToken}/getUpdates?offset=${offset}&timeout=${timeoutSec}`;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: (timeoutSec + 5) * 1000 }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (!parsed.ok) {
            return reject(new Error(parsed.description || `HTTP ${res.statusCode}`));
          }
          resolve(parsed.result || []);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout consultando getUpdates de Telegram'));
    });
    req.on('error', reject);
  });
}

async function processIncomingMessage({ text, chatId, allowedChatId, botToken }) {
  return processTelegramUpdate(
    { message: { chat: { id: chatId }, text } },
    {
      botToken,
      allowedChatId,
      geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
      geminiModel: (process.env.GEMINI_MODEL || '').trim() || undefined
    }
  );
}

async function startPolling() {
  loadEnvFile();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
  const geminiModel = (process.env.GEMINI_MODEL || '').trim() || undefined;
  const dashboardUrl = (process.env.DASHBOARD_URL || '').trim();
  const hasDashboardPin = Boolean((process.env.DASHBOARD_PIN || '').trim());

  if (!botToken || botToken === 'pega_aqui_tu_token_de_botfather') {
    console.error('❌ Falta TELEGRAM_BOT_TOKEN en tu archivo .env (copia .env.example a .env).');
    process.exit(1);
  }

  console.log('🤖 Bot de Telegram conectado por polling.');
  console.log(repo.isFirestoreEnabled()
    ? '☁️ Almacenamiento: Firebase Firestore activo.'
    : '💾 Almacenamiento: JSON local (data/ledger.json).');
  console.log(geminiApiKey
    ? '🧠 Gemini API: activo para frases libres y fotos.'
    : 'ℹ️ Gemini API: desactivado (solo comandos / y consultas básicas).');

  if (!allowedChatId) {
    console.log('⚠️ TELEGRAM_CHAT_ID aún no está fijado. Abre tu bot en Telegram y envíale /start para ver tu ID.');
  } else {
    console.log(`🔒 Candado activo: solo responde al chat_id ${allowedChatId}.`);
  }

  let offset = 0;
  while (true) {
    try {
      const updates = await telegramGetUpdates(botToken, offset, 25);
      for (const upd of updates) {
        offset = upd.update_id + 1;
        if (!upd.message && !upd.callback_query) continue;

        if (upd.message && upd.message.chat) {
          const preview = upd.message.text || (upd.message.photo ? '[Foto]' : '[Mensaje]');
          console.log(`[Telegram] Mensaje de ${upd.message.chat.id}: ${preview}`);
        } else if (upd.callback_query && upd.callback_query.message) {
          console.log(`[Telegram] Botón de ${upd.callback_query.message.chat.id}: ${upd.callback_query.data}`);
        }

        const res = await processTelegramUpdate(upd, {
          botToken,
          allowedChatId,
          geminiApiKey,
          geminiModel,
          dashboardUrl,
          hasDashboardPin
        });
        if (res.ignored && res.reason === 'UNAUTHORIZED_CHAT') {
          const senderId = upd.message?.chat?.id || upd.callback_query?.message?.chat?.id;
          console.warn(`🚫 Evento ignorado de chat no autorizado: ${senderId}`);
        }
      }
    } catch (err) {
      console.error('Error en polling de Telegram:', err.message);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

if (require.main === module) {
  startPolling();
}

module.exports = {
  isAuthorizedChat,
  processIncomingMessage
};
