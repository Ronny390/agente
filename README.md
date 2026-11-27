# Asistente Financiero Personal ($ / Bs)

Sistema bimoneda (`$` USD y `Bs` VES) diseñado para controlar tus cuentas reales (`Efectivo $`, `Banco de Venezuela`, `Banesco`, `Mercantil`), deudas de **Cashea**, préstamos personales, metas de ahorro, gastos pendientes y capital invertido en **Chpa**.

## Arquitectura (Base segura + 0 dependencias obligatorias)
- `src/core/financeEngine.js`: Motor determinista con candados estrictos (no permite gastar `$` desde cuentas sin saldo, convierte `$` ↔ `Bs` usando tasa BCV, separa capital de `Chpa` de la ganancia real).
- `src/services/bcvService.js`: Consulta la API gratuita del BCV (`ve.dolarapi.com`) con respaldo manual si no hay red.
- `src/storage/ledgerStore.js`: Persistencia local en `data/ledger.json` (excluido de Git).
- `src/bot/commandParser.js` y `src/bot/telegramScaffold.js`: Parser de comandos rápidos y plantilla de check-in proactivo para conectar a Telegram + Gemini en la nube.
- `src/server.js` + `public/index.html`: Panel web ("Vista Materializada") y API local.

## Cómo usar y probar en local (Node.js v16+)
1. Ejecutar pruebas automáticas:
   ```powershell
   node tests/financeEngine.test.js
   ```
2. Levantar la vista web local:
   ```powershell
   node src/server.js
   ```
   Luego abre `http://127.0.0.1:3000` en tu navegador.
