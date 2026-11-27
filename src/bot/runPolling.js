const https = require('https');
const { loadEnvFile } = require('../config/env');
const { loadLedger, saveLedger } = require('../storage/ledgerStore');
const { handleBotCommand } = require('./commandParser');
const { buildDailyCheckInMessage, sendTelegramMessage } = require('./telegramScaffold');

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

function isAuthorizedChat(incomingChatId, allowedChatId) {
  if (!allowedChatId) return true;
  return String(incomingChatId) === String(allowedChatId).trim();
}

async function processIncomingMessage({ text, chatId, allowedChatId, botToken }) {
  if (!isAuthorizedChat(chatId, allowedChatId)) {
    return { ignored: true, reason: 'UNAUTHORIZED_CHAT' };
  }

  let state = loadLedger();
  let reply;

  if (String(text || '').trim().toLowerCase() === '/checkin') {
    reply = buildDailyCheckInMessage(state);
  } else {
    try {
      const result = handleBotCommand(state, text);
      if (result.state !== state) {
        saveLedger(result.state);
      }
      reply = result.reply;
    } catch (err) {
      reply = `❌ ${err.message}`;
    }
  }

  if (!allowedChatId) {
    reply += `\n\n🔒 Tu TELEGRAM_CHAT_ID es: ${chatId}\nAgrégalo a tu archivo .env para bloquear el bot solo para ti.`;
  }

  const sent = await sendTelegramMessage(botToken, chatId, reply);
  return { ignored: false, sent, reply };
}

async function startPolling() {
  loadEnvFile();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!botToken || botToken === 'pega_aqui_tu_token_de_botfather') {
    console.error('❌ Falta TELEGRAM_BOT_TOKEN en tu archivo .env (copia .env.example a .env).');
    process.exit(1);
  }

  console.log('🤖 Bot de Telegram conectado por polling.');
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
        const msg = upd.message;
        if (!msg || !msg.chat || !msg.text) continue;

        const chatId = msg.chat.id;
        console.log(`[Telegram] Mensaje de ${chatId}: ${msg.text}`);
        const res = await processIncomingMessage({
          text: msg.text,
          chatId,
          allowedChatId,
          botToken
        });
        if (res.ignored) {
          console.warn(`🚫 Mensaje ignorado de chat no autorizado: ${chatId}`);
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
