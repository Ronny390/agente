const https = require('https');
const { formatSummaryText } = require('./commandParser');
const engine = require('../core/financeEngine');

/**
 * Genera el mensaje proactivo diario o de alerta para enviar por Telegram
 * (ej. preguntar si hubo gastos, recordar cuotas Cashea o fechas de cobro).
 */
function buildDailyCheckInMessage(state, referenceDate) {
  const today = referenceDate || new Date().toISOString().slice(0, 10);
  const day = parseInt(today.slice(8, 10), 10);
  const summary = engine.getFinancialSummary(state);

  const lines = [
    '👋 *Check-in Financiero*',
    '¿Tuviste algún gasto hoy (ej. gasolina, comida) o pagaste alguna cuota?'
  ];

  if (day >= 15 && day <= 17) {
    lines.push('💰 Estás en ventana de cobro (15–17). ¿Ya cobraste? Si sí, regístralo para apartar los $50 de la casa.');
  } else if (day >= 21 && day <= 24) {
    lines.push('💰 Estás en ventana de cobro (21–24). ¿Ya cobraste? Recuerda apartar los $100 de la casa.');
  } else if (day >= 30 || day <= 5) {
    lines.push('💰 Estás en ventana de cobro (30–05). ¿Ya cobraste? Recuerda apartar los $75 de la casa.');
  }

  const upcoming = summary.pendingInstallments.slice(0, 3);
  if (upcoming.length > 0) {
    lines.push('');
    lines.push('⏳ *Próximas cuotas Cashea:*');
    for (const q of upcoming) {
      lines.push(`• ${q.dueDate}: ${q.debtDescription} (Cuota #${q.number}) → $${q.amountUsd}`);
    }
  }

  lines.push('');
  lines.push(formatSummaryText(summary));
  return lines.join('\n');
}

/**
 * Envía un mensaje a Telegram usando la API oficial de bots.
 * Requiere TELEGRAM_BOT_TOKEN y chatId configurados en entorno con internet.
 */
function sendTelegramMessage(botToken, chatId, text) {
  if (!botToken || !chatId) {
    return Promise.resolve({ ok: false, error: 'Falta TELEGRAM_BOT_TOKEN o chatId' });
  }

  const payload = JSON.stringify({
    chat_id: chatId,
    text,
    parse_mode: 'Markdown'
  });

  return new Promise((resolve) => {
    const req = https.request(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 5000
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          resolve({ ok: res.statusCode === 200, statusCode: res.statusCode, body });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'Timeout enviando a Telegram' });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });

    req.write(payload);
    req.end();
  });
}

module.exports = {
  buildDailyCheckInMessage,
  sendTelegramMessage
};
