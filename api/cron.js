const engine = require('../src/core/financeEngine');
const { loadEnvFile } = require('../src/config/env');
const repo = require('../src/storage/ledgerRepository');
const { fetchBcvRate, fetchParallelRate } = require('../src/services/bcvService');
const { buildDailyCheckInMessage, sendTelegramMessage } = require('../src/bot/telegramScaffold');
const { appendSecurityLog } = require('../src/security/securityStore');

function todayCaracasISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

async function cronHandler(req, res, customDeps = {}) {
  loadEnvFile();

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (cronSecret) {
    const authHeader = (req.headers && req.headers.authorization) || '';
    if (authHeader !== `Bearer ${cronSecret}`) {
      if (!customDeps.skipSecurityLog) {
        await appendSecurityLog('CRON_UNAUTHORIZED', 'Petición a /api/cron sin CRON_SECRET válido.');
      }
      res.statusCode = 401;
      res.end('Unauthorized');
      return;
    }
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!botToken || !chatId) {
    res.statusCode = 500;
    res.end('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
    return;
  }

  const deps = {
    storage: customDeps.storage || repo,
    fetchBcvRate: customDeps.fetchBcvRate || fetchBcvRate,
    fetchParallelRate: customDeps.fetchParallelRate || fetchParallelRate,
    sendTelegramMessage: customDeps.sendTelegramMessage || sendTelegramMessage
  };

  try {
    let state = await deps.storage.loadLedgerAsync();
    let changed = false;
    const bcv = await deps.fetchBcvRate();
    if (bcv && bcv.ok) {
      state = engine.setBcvRate(state, bcv.rate, bcv.source);
      changed = true;
    }
    if (Number(state.parallelRate) > 0 && deps.fetchParallelRate) {
      const par = await deps.fetchParallelRate();
      if (par && par.ok) {
        state = engine.setParallelRate(state, par.rate, par.source);
        changed = true;
      }
    }
    if (changed) {
      await deps.storage.saveLedgerAsync(state);
    }

    const message = buildDailyCheckInMessage(state, todayCaracasISO());
    const sent = await deps.sendTelegramMessage(botToken, chatId, message);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, bcvSynced: Boolean(bcv && bcv.ok), sent: Boolean(sent && sent.ok) }));
  } catch (err) {
    console.error('Error en cron diario:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
}

module.exports = cronHandler;
