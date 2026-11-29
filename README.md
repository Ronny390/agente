# Asistente Financiero Personal ($ / Bs)

Sistema bimoneda (`$` USD y `Bs` VES) diseñado para controlar tus cuentas reales (`Efectivo $`, `Banco de Venezuela`, `Banesco`, `Mercantil`, `Binance USDT`), deudas de **Cashea**, préstamos personales, metas de ahorro, gastos fijos/pendientes y capital invertido en **Cachapa**.

> 📖 **¿Quieres entender qué hace cada archivo y cómo se conecta Node.js, Vercel, Firestore, Gemini y Telegram?** Lee [GUIA_DEL_PROYECTO.md](./GUIA_DEL_PROYECTO.md).

## Arquitectura (Base segura + 0 dependencias obligatorias)
- `src/core/financeEngine.js`: Motor determinista con candados estrictos (no permite gastar `$` desde cuentas sin saldo, convierte `$` ↔ `Bs` usando tasa BCV, concilia descuadres con el banco, permite anular movimientos erróneos y separa capital de `Cachapa` de la ganancia real).
- `src/services/bcvService.js`: Consulta la API gratuita del BCV (`ve.dolarapi.com`) con respaldo manual si no hay red.
- `src/storage/ledgerStore.js`: Persistencia local en `data/ledger.json` (excluido de Git).
- `src/bot/commandParser.js`, `src/bot/telegramScaffold.js` y `src/bot/runPolling.js`: Parser de comandos/consultas y runner de Telegram por polling con candado de `TELEGRAM_CHAT_ID`.
- `src/server.js` + `public/index.html`: Panel web ("Vista Materializada") responsivo y API local.

## Cómo usar y probar en local (Node.js v16+)
1. Ejecutar pruebas automáticas:
   ```powershell
   npm test
   ```
2. Levantar la vista web local:
   ```powershell
   node src/server.js
   ```
   Luego abre `http://127.0.0.1:3000` en tu navegador.
3. Conectar tu bot de Telegram en local:
   - Copia `.env.example` a `.env` (nunca subas `.env` a GitHub) y pega tu `TELEGRAM_BOT_TOKEN` de `@BotFather`.
   - En otra consola corre:
     ```powershell
     npm run bot
     ```
   - Abre tu bot en Telegram, envía `/start`, copia el `TELEGRAM_CHAT_ID` que aparece y guárdalo en `.env` para que solo te responda a ti.
