# Guía Completa del Proyecto — Cómo funciona tu Asistente Financiero

Este documento explica, en lenguaje sencillo y sin asumir conocimientos previos, **qué es cada tecnología que conectamos**, **qué hace cada archivo dentro de la carpeta** y **cómo se comunican entre sí**.

---

## 1. ¿Qué es cada pieza o servicio que conectamos?

### Node.js
Es el **motor** que permite ejecutar código JavaScript directamente en una computadora o servidor (sin necesidad de abrir un navegador web). Todo el cerebro de tu asistente —cálculos, servidor web y conexión con Telegram/Gemini/Firebase— corre sobre Node.js (versión 16 o superior, sin paquetes pesados externos obligatorios).

### `npm` (y por qué usamos `npm.cmd` en tu Windows)
Es la herramienta de consola que acompaña a Node.js para ejecutar los atajos definidos en `package.json` (como `test`, `start`, `bot`, `webhook:set`).
En tu Windows, PowerShell bloquea `npm.ps1` por seguridad del sistema, por eso ejecutamos **`npm.cmd test`** (que hace exactamente lo mismo usando el ejecutable `.cmd`).

### Git y GitHub
* **Git** es el sistema que guarda el historial de cambios de tu código en tu laptop.
* **GitHub** (`github.com/Ronny390/agente`) es la copia de ese código en la nube.
* **`.gitignore`** es la lista de archivos **prohibidos para subir a GitHub** (como tus claves secretas en `.env` o los datos locales en `data/`).

### Variables de entorno y `.env`
Son los datos secretos o configuraciones que cambian según dónde corre el programa (tu token de Telegram, tu clave de Gemini, las credenciales de Firebase, tu `DASHBOARD_PIN`).
* En tu laptop viven en el archivo **`.env`** (ignorado por Git).
* En internet viven dentro de **Vercel → Environment Variables**.
* Nunca se escriben dentro del código ni se suben a GitHub.

### Vercel (Plan Hobby, \$0/mes sin tarjeta)
Es la plataforma en la nube conectada a tu GitHub. Cada vez que subes cambios a GitHub (`git push`), Vercel los publica automáticamente en tu dirección `https://...vercel.app` para que:
1. Tu **Dashboard Web** abra desde cualquier teléfono o PC.
2. El **bot de Telegram** responda 24/7 aunque apagues tu laptop.
3. Una alarma automática (**Cron**) te escriba cada noche.

### Firebase Firestore (Plan Spark, \$0/mes sin tarjeta)
Es tu **base de datos en la nube** (en un proyecto propio separado de Gestorapp). Ahí se guardan de forma permanente tus saldos reales en las 5 cuentas, tus movimientos con fecha, tus deudas de Cashea, préstamos, capital de Cachapa, metas, gastos fijos mensuales y los borradores pendientes de confirmación.

### Telegram Bot API (Polling vs Webhook)
Es la vía oficial para que tu bot reciba y envíe mensajes y botones:
* **Polling (`runPolling.js`):** Tu laptop pregunta cada pocos segundos a Telegram *"¿hay mensajes nuevos?"*. Solo funciona mientras tu laptop esté encendida.
* **Webhook (`api/webhook.js`):** Es el modo **24/7**. Telegram ya sabe tu dirección de Vercel y, apenas envías un mensaje o foto, Telegram se lo envía al instante a Vercel. *(Ambos modos no se usan a la vez; por eso apagamos el polling local al activar el webhook).*

### Gemini API (Google AI Studio)
Es la inteligencia artificial de Google (`gemini-3.5-flash-lite` con respaldo automático de otros modelos Flash).
En este sistema cumple **2 roles estrictos**:
1. **Traductor de frases y fotos:** Lee mensajes libres (*"gasté 500 bs en pan"*, *"cobré 150$ en binance"*) o fotos de facturas/captures de Pago Móvil y devuelve un **borrador estructurado**, que luego tú apruebas con botones.
2. **Asesor financiero:** Cuando haces preguntas de planificación (*"¿cómo voy para mi meta?"*, *"¿puedo sacar otro financiamiento?"*), primero el motor determinista calcula las cifras exactas y Gemini las explica en lenguaje humano **sin inventar ni calcular números por su cuenta**.

### API del BCV (`ve.dolarapi.com`)
Es el servicio gratuito en internet que consultamos para obtener la tasa oficial del dólar BCV del día y convertir correctamente entre `$` y `Bs`.

### Cron diario de Vercel
Es una tarea programada automáticamente en `vercel.json` (`0 0 * * *`, equivalente a las **8:00 PM hora de Venezuela** todos los días). A esa hora Vercel despierta `api/cron.js` para actualizar la tasa BCV en Firestore y enviarte tu resumen/recordatorio diario por Telegram.

---

## 2. ¿Cómo se conectan todas las piezas?

### Flujo A — Cuando envías una frase o foto al bot en Telegram
1. Escribes o mandas una foto en Telegram → Telegram la reenvía a **Vercel** (`/api/webhook`).
2. `api/webhook.js` verifica el secreto del webhook y llama a `src/bot/updateProcessor.js`.
3. `updateProcessor.js` verifica el candado **`TELEGRAM_CHAT_ID`** (si no eres tú, lo ignora).
4. Si es un comando rápido (`/saldo`, `/bcv`, `/dashboard`, `/proyeccion`, `/checkin`), responde directo leyendo Firestore.
5. Si es una **frase libre o foto**:
   * Descarga la foto (si aplica) desde Telegram (`telegramScaffold.js`).
   * Se la envía a **Gemini API** (`geminiService.js`) para extraer el borrador (monto, moneda, fecha, cuenta, categoría).
   * Guarda el borrador en Firestore (`pending_confirmations`) y te responde en Telegram con **botones** (`✅ Confirmar`, `🔄 Cambiar cuenta`, `❌ Cancelar`) **sin tocar todavía tus saldos**.
6. Cuando pulsas **`✅ Confirmar`**:
   * `updateProcessor.js` lee tu ledger desde **Firestore**, ejecuta las reglas matemáticas en **`src/core/financeEngine.js`** (validando que no gastes dinero que no tienes y convirtiendo `$` ↔ `Bs` con tasa BCV), guarda el nuevo estado en Firestore y edita el mensaje en Telegram confirmando el saldo real restante.

### Flujo B — Cuando abres el Dashboard Web desde tu teléfono o PC
1. Abres tu URL de Vercel (o `http://127.0.0.1:3000` en local).
2. Vercel / Node entrega la página visual (`public/index.html`).
3. Al intentar cargar `/api/state`, `src/server.js` exige tu **`DASHBOARD_PIN`** (`x-dashboard-pin`).
4. Al ingresar el PIN correcto, `src/server.js` lee el mismo ledger desde **Firestore**, calcula resumen y proyecciones con `financeEngine.js`, y muestra todo en pantalla. Cualquier cambio que hagas en el Dashboard se refleja en Telegram al instante porque comparten la misma base de datos en Firestore.

### Flujo C — Todos los días a las 8:00 PM (Cron)
1. Vercel llama a `GET /api/cron` con `CRON_SECRET`.
2. `api/cron.js` consulta la tasa del día en `ve.dolarapi.com` (`bcvService.js`), la guarda en Firestore (`financeEngine.setBcvRate`) y envía el check-in diario (`buildDailyCheckInMessage`) a tu Telegram.

---

## 3. Qué hace cada carpeta y archivo del proyecto

### Archivos en la raíz
* **`AGENTS.md`**: Las reglas de oro del proyecto (candados de moneda/saldo, prohibición de que la IA haga matemáticas, verificación obligatoria con pruebas, no subir credenciales).
* **`README.md`**: Resumen rápido del proyecto y comandos básicos de arranque.
* **`GUIA_DEL_PROYECTO.md`**: Esta guía explicativa completa.
* **`package.json`**: Ficha del proyecto en Node.js y sus comandos (`start`, `bot`, `webhook:set`, `test`).
* **`vercel.json`**: Configuración de Vercel; hoy define la programación del cron diario (`/api/cron` a las `0 0 * * *` UTC = 8:00 PM Venezuela).
* **`.gitignore`**: Evita que Git/GitHub suban archivos privados (`.env`, `.env.*`, `data/`, llaves JSON de Firebase, `node_modules/`, logs).
* **`.env.example`**: Plantilla vacía de qué variables de entorno necesita el proyecto (esta sí se sube a GitHub como referencia sin secretos).
* **`.env`** *(solo en tu PC)*: Tus variables reales locales (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GEMINI_API_KEY`, `DASHBOARD_PIN`, etc.).
* **`.env.vercel`** *(solo en tu PC)*: Archivo temporal que generamos para copiar y pegar fácil tus variables en Vercel; puedes borrarlo si deseas.

### Carpeta `src/core/` (El corazón matemático)
* **`src/core/financeEngine.js`**: **El archivo más importante.** Es el motor determinista (sin IA) que controla todas las cuentas (`Efectivo $`, `Banco de Venezuela`, `Banesco`, `Mercantil`, `Binance USDT`), tasa BCV en hora Venezuela (UTC-4), gastos, ingresos, tramos, Cashea, gastos planificados, gastos fijos mensuales, capital/ganancia de Cachapa, préstamos, metas de ahorro, anulación de movimientos, conciliación bancaria y proyecciones mensuales (`getFinancialProjection`).

### Carpeta `src/services/` (Conexiones externas)
* **`src/services/bcvService.js`**: Consulta en vivo la tasa oficial del BCV en `https://ve.dolarapi.com/v1/dolares/oficial`.
* **`src/services/geminiService.js`**: Conecta con Google Gemini API (`interpretMessage` para extraer borradores de texto/fotos y `askFinancialAdvisor` para el modo asesor con tus cifras reales calculadas).

### Carpeta `src/storage/` (Dónde se guardan los datos)
* **`src/storage/firestoreStore.js`**: Habla directo con la API REST de Firebase Firestore usando tu cuenta de servicio (firmando tokens OAuth2 con `crypto` nativo de Node.js, sin librerías pesadas).
* **`src/storage/ledgerStore.js`**: Guarda y lee en archivo JSON local (`data/ledger.json`) cuando no hay Firestore configurado (por ejemplo, durante pruebas automáticas offline).
* **`src/storage/ledgerRepository.js`**: Capa intermedia que decide automáticamente si usar **Firestore** (cuando hay credenciales) o **JSON local** (en pruebas), y migra ledgers viejos con `normalizeLedger` para añadir nuevas cuentas o campos sin perder datos.

### Carpeta `src/config/`
* **`src/config/env.js`**: Lee el archivo `.env` local en Node.js sin depender de paquetes externos.

### Carpeta `src/bot/` (Lógica del bot de Telegram)
* **`src/bot/commandParser.js`**: Entiende comandos rápidos con `/` (`/start`, `/ayuda`, `/saldo`, `/tasa`, `/gasto`, `/ingreso`, `/cachapa`, `/preste`) y consultas simples de texto sin gastar cuota de Gemini.
* **`src/bot/telegramScaffold.js`**: Envía mensajes, edita mensajes con botones, responde clics en botones (`answerCallbackQuery`), descarga fotos desde Telegram y arma el texto del Check-in diario (`buildDailyCheckInMessage`).
* **`src/bot/updateProcessor.js`**: Orquesta todo el flujo de Telegram: valida `TELEGRAM_CHAT_ID`, atiende `/dashboard`, `/proyeccion`, `/bcv`, `/checkin`, manda frases libres o fotos a Gemini, crea borradores con botones de confirmación y ejecuta en `financeEngine.js` solo cuando confirmas.
* **`src/bot/runPolling.js`**: Ejecuta el bot en modo **polling** desde tu laptop (`npm.cmd run bot`).
* **`src/bot/setupWebhook.js`**: Script de consola (`npm.cmd run webhook:set <url>`) para decirle a Telegram a qué URL de Vercel debe enviar los mensajes (o consultar `status` / borrar con `delete`).

### Carpeta `src/` y `public/` (Servidor y Panel Web)
* **`src/server.js`**: Servidor HTTP principal. Sirve la página web (`public/index.html`), protege todas las rutas `/api/*` con `DASHBOARD_PIN` cuando está configurado, expone los endpoints del Dashboard y también delega `/api/webhook` y `/api/cron` en Vercel.
* **`public/index.html`**: Toda la interfaz visual del Dashboard (pantalla de PIN, tarjetas KPI, cuentas reales, formularios con fechas, pestañas de Gasto, Ingreso, Cashea, Pendiente, Cachapa, Préstamos, Metas, Fijos/Mes, Bot, bloque de Proyección del Mes y tabla filtrable de movimientos).

### Carpeta `api/` (Puntos de entrada Serverless para Vercel)
* **`api/webhook.js`**: Recibe los mensajes y botones que Telegram envía a Vercel (`POST /api/webhook`), valida `TELEGRAM_WEBHOOK_SECRET` y llama a `updateProcessor.js`.
* **`api/cron.js`**: Ejecuta la rutina diaria automática de Vercel (`GET /api/cron`), valida `CRON_SECRET`, actualiza la tasa BCV y envía el Check-in a Telegram.
* **`api/index.js`**: Puente alternativo para exponer `src/server.js` en Vercel.

### Carpeta `data/` *(privada, excluida de Git)*
* **`data/firebase-service-account.json`**: Tu llave privada descargada de Firebase para que tu laptop pueda conectarse a Firestore. **Nunca se sube a Git.**
* **`data/ledger.json`**: Respaldo o estado local inicial si alguna vez se ejecuta sin credenciales de Firebase. **Nunca se sube a Git.**

### Carpeta `tests/` (Pruebas automáticas)
* **`tests/financeEngine.test.js`**: Prueba las reglas matemáticas y candados de `financeEngine.js` y `commandParser.js` (14 pruebas).
* **`tests/server.test.js`**: Prueba las rutas HTTP de `src/server.js`, la carga de `.env`, `isAuthorizedChat`, metas con fecha y el bloqueo con `DASHBOARD_PIN`.
* **`tests/phase2.test.js`**: Prueba la codificación de Firestore, normalización de Gemini, flujo completo de texto/fotos/botones sin tocar saldos antes de confirmar, `/dashboard`, `/proyeccion`, gastos fijos, modo asesor, webhook secret y cron diario.

---

## 4. Comandos útiles y buenas prácticas

* **Validar que todo funciona después de cualquier cambio (obligatorio):**
  ```powershell
  npm.cmd test
  ```
* **Ver a qué URL apunta actualmente el webhook de Telegram:**
  ```powershell
  node src/bot/setupWebhook.js status
  ```
* **Reglas de seguridad clave:**
  1. Nunca subas `.env`, `.env.vercel`, ni archivos dentro de `data/` a GitHub.
  2. Si alguna vez cambias o revocas tu `TELEGRAM_BOT_TOKEN` o `GEMINI_API_KEY`, recuerda actualizarlos tanto en tu `.env` local como en **Vercel → Settings → Environment Variables** (y hacer **Redeploy**).
  3. No corras `npm.cmd run bot` (polling) en tu laptop mientras el webhook de Vercel esté activo, porque Telegram no permite ambos modos a la vez.
