const https = require('https');
const { formatSummaryText } = require('./commandParser');
const engine = require('../core/financeEngine');

function buildAlertsSectionLines(alerts) {
  if (!Array.isArray(alerts) || alerts.length === 0) return [];
  const f = engine.formatMoneyVE;
  const lines = ['⏰ *Recordatorios y fechas pendientes:*'];
  for (const a of alerts.slice(0, 6)) {
    const tag = a.overdue ? '🔴 Vencido' : (a.dueToday ? '🟠 Hoy' : '🟡 Mañana');
    const amtTxt = a.amount > 0 ? ` — ${f(a.amount)} ${a.currency || 'USD'}` : '';
    lines.push(`• ${tag} (${a.dueDate}): ${a.title}${amtTxt}`);
  }
  return lines;
}

/**
 * Genera el mensaje proactivo diario o de alerta para enviar por Telegram
 * (ej. preguntar si hubo gastos, recordar cuotas Cashea, fiados o recordatorios).
 */
function buildDailyCheckInMessage(state, referenceDate, options = {}) {
  const today = referenceDate || new Date().toISOString().slice(0, 10);
  const day = parseInt(today.slice(8, 10), 10);
  const summary = engine.getFinancialSummary(state, today);
  const prefs = summary.botPreferences || { dailyCheckinEnabled: true, reminderAlertsEnabled: true, casheaAlertsEnabled: true };
  const packageType = options.packageType || 'full';
  const isBusinessOnly = packageType === 'business';
  const isPersonalOnly = packageType === 'personal';
  const alerts = prefs.reminderAlertsEnabled !== false ? (summary.dueAlerts || []) : [];

  if (options.alertsOnly) {
    const alertLines = buildAlertsSectionLines(alerts);
    if (alertLines.length === 0) return '';
    return ['🔔 *Alertas del día — Billetera $ / Bs*', '', ...alertLines].join('\n');
  }

  const lines = isBusinessOnly
    ? [
        '👋 *Corte diario — Negocio $ / Bs*',
        '¿Registraste ventas, cobranzas de fiados o egresos operativos hoy?'
      ]
    : [
        '👋 *Corte diario — Billetera $ / Bs*',
        isPersonalOnly
          ? '¿Registraste algún ingreso, egreso o cuota hoy?'
          : '¿Registraste algún ingreso, egreso o pago de obligación hoy?'
      ];

  const planning = summary.planningConfig || { enabled: true, reserveLabel: 'Casa' };
  if (planning.enabled && !isBusinessOnly) {
    if (day >= 15 && day <= 17) {
      lines.push(`💰 Estás en ventana de cobro (15–17). Si ya cobraste, regístralo para apartar ${planning.reserveLabel}.`);
    } else if (day >= 21 && day <= 24) {
      lines.push(`💰 Estás en ventana de cobro (21–24). Si ya cobraste, recuerda apartar para ${planning.reserveLabel}.`);
    } else if (day >= 30 || day <= 5) {
      lines.push(`💰 Estás en ventana de cobro (30–05). Si ya cobraste, recuerda apartar para ${planning.reserveLabel}.`);
    }
  }

  if (alerts.length > 0) {
    lines.push('');
    lines.push(...buildAlertsSectionLines(alerts));
  }

  const modules = summary.modulesConfig || { creditsEnabled: true, creditLabel: 'Créditos / Cashea' };
  const upcoming = (prefs.casheaAlertsEnabled !== false && modules.creditsEnabled && !isBusinessOnly)
    ? summary.pendingInstallments.slice(0, 3)
    : [];
  if (upcoming.length > 0) {
    lines.push('');
    lines.push(`⏳ *Obligaciones próximas (${modules.creditLabel}):*`);
    for (const q of upcoming) {
      const prov = q.provider ? `[${q.provider}] ` : '';
      lines.push(`• ${q.dueDate}: ${prov}${q.debtDescription} (Cuota #${q.number}) → $${q.amountUsd}`);
    }
  }

  lines.push('');
  lines.push(formatSummaryText(summary, null, { packageType }));
  return lines.join('\n');
}

function telegramPostJson(botToken, method, bodyObj, timeoutMs = 6000) {
  if (!botToken) {
    return Promise.resolve({ ok: false, error: 'Falta TELEGRAM_BOT_TOKEN' });
  }

  const payload = JSON.stringify(bodyObj);
  return new Promise((resolve) => {
    const req = https.request(
      `https://api.telegram.org/bot${botToken}/${method}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: timeoutMs
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(body); } catch (_) {}
          resolve({
            ok: res.statusCode === 200 && (!parsed || parsed.ok !== false),
            statusCode: res.statusCode,
            body,
            data: parsed
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: `Timeout en ${method}` });
    });
    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });

    req.write(payload);
    req.end();
  });
}

function sendTelegramMessage(botToken, chatId, text, options = {}) {
  if (!botToken || !chatId) {
    return Promise.resolve({ ok: false, error: 'Falta TELEGRAM_BOT_TOKEN o chatId' });
  }
  const body = {
    chat_id: chatId,
    text
  };
  if (options.parseMode !== null) {
    body.parse_mode = options.parseMode || 'Markdown';
  }
  if (options.replyMarkup) {
    body.reply_markup = options.replyMarkup;
  }
  return telegramPostJson(botToken, 'sendMessage', body);
}

function editTelegramMessage(botToken, chatId, messageId, text, options = {}) {
  if (!botToken || !chatId || !messageId) {
    return Promise.resolve({ ok: false, error: 'Faltan parámetros para editar mensaje' });
  }
  const body = {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: options.parseMode || 'Markdown'
  };
  if (options.replyMarkup) {
    body.reply_markup = options.replyMarkup;
  }
  return telegramPostJson(botToken, 'editMessageText', body);
}

function answerCallbackQuery(botToken, callbackQueryId, text = '') {
  if (!botToken || !callbackQueryId) {
    return Promise.resolve({ ok: false, error: 'Falta callbackQueryId' });
  }
  return telegramPostJson(botToken, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text
  });
}

function httpsGetBuffer(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} descargando archivo de Telegram`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout descargando archivo de Telegram'));
    });
    req.on('error', reject);
  });
}

function guessMimeFromPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

async function downloadTelegramFile(botToken, fileId) {
  const infoRes = await telegramPostJson(botToken, 'getFile', { file_id: fileId }, 8000);
  if (!infoRes.ok || !infoRes.data || !infoRes.data.result || !infoRes.data.result.file_path) {
    throw new Error('No se pudo obtener la ruta de la imagen desde Telegram.');
  }
  const filePath = infoRes.data.result.file_path;
  const fileUrl = `https://api.telegram.org/file/bot${botToken}/${filePath}`;
  const buffer = await httpsGetBuffer(fileUrl);
  return {
    buffer,
    mimeType: guessMimeFromPath(filePath),
    filePath
  };
}

function getTelegramWebhookInfo(botToken) {
  if (!botToken) {
    return Promise.resolve({ ok: false, error: 'Falta TELEGRAM_BOT_TOKEN' });
  }
  return telegramPostJson(botToken, 'getWebhookInfo', {}, 7000);
}

function setTelegramWebhook(botToken, url, secretToken = '') {
  if (!botToken) {
    return Promise.resolve({ ok: false, error: 'Falta TELEGRAM_BOT_TOKEN' });
  }
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl.startsWith('https://')) {
    return Promise.resolve({ ok: false, error: 'La URL del webhook debe iniciar con https://' });
  }
  const body = { url: cleanUrl };
  if (secretToken && String(secretToken).trim()) {
    body.secret_token = String(secretToken).trim();
  }
  return telegramPostJson(botToken, 'setWebhook', body, 8000);
}

module.exports = {
  buildDailyCheckInMessage,
  sendTelegramMessage,
  editTelegramMessage,
  answerCallbackQuery,
  downloadTelegramFile,
  getTelegramWebhookInfo,
  setTelegramWebhook
};
