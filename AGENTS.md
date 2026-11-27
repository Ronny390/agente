# AGENTS.md — Reglas y Candados del Asistente Financiero

Este proyecto gestiona finanzas personales bimoneda (`$` USD y `Bs` VES), cuentas bancarias reales, cuotas de Cashea, préstamos personales, metas de ahorro y capital invertido en `Chpa`.

## Candados estrictos (Invariantes)
1. **La IA nunca hace matemáticas ni guarda saldos de memoria.** Toda suma, resta, conversión `$`/`Bs`, saldo por cuenta, deuda de Cashea y capital de `Chpa` pasa obligatoriamente por `src/core/financeEngine.js`.
2. **Regla estricta de moneda y saldo (`No gastar lo que no tienes`):**
   - Cada cuenta tiene una moneda nativa (`USD` o `Bs`).
   - No se puede descontar de una cuenta sin saldo suficiente (sin saldos negativos silenciosos).
   - Un gasto cotizado en `$` pagado desde una cuenta en `Bs` debe convertirse usando la tasa BCV registrada y guardar tanto `amountBs`, `amountUsd` como `bcvRate`.
3. **Separación de conceptos:**
   - El dinero invertido en insumos de `Chpa` (ej. saco de jojoto) se registra como **Capital en `Chpa` por recuperar**, no como gasto personal perdido; solo el excedente al recuperar capital es ganancia.
   - El dinero prestado a familia/amigos se registra como **Cuenta por cobrar**, no como gasto.
   - Las compras con **Cashea** descuentan solo la inicial al momento de compra y crean cuotas programadas con fecha en `casheaDebts`.
4. **Compatibilidad de entorno:**
   - El núcleo y las pruebas deben ejecutarse en **Node.js v16+** sin depender de paquetes externos obligatorios para pruebas puras.
5. **Verificación obligatoria:**
   - No dar por terminado ningún cambio sin ejecutar `node tests/financeEngine.test.js` y confirmar que todas las pruebas pasan.
   - Nunca subir credenciales reales (tokens de Telegram, claves de Gemini o datos financieros personales reales) a Git.
