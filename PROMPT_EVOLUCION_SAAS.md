# Prompt Maestro — Evolución de Asistente Financiero a Plataforma Vendible (SaaS)

Usa este prompt cuando quieras construir las siguientes mejoras sobre el repositorio `Agente` respetando las reglas estrictas de `AGENTS.md` (toda la matemática en `src/core/financeEngine.js`, cero saldos negativos silenciosos, Node.js v16+, y validación con pruebas).

---

## Prompt listo para copiar y pegar

> Quiero evolucionar mi proyecto `Asistente Financiero ($ / Bs)` manteniendo los candados estrictos de `AGENTS.md`, para implementar estas **3 grandes mejoras** y dejarlo listo como producto vendible por suscripción anual (ej. \$7/año):
>
> ### Mejora 1 — Tasa paralela opcional junto a la tasa BCV
> 1. En `src/services/bcvService.js` (o servicio de tasas) y `src/core/financeEngine.js`:
>    - Mantener la tasa oficial **BCV** como referencia principal, y agregar soporte opcional para guardar también la **tasa paralela** (`parallelRate`, `parallelUpdatedAt`).
>    - Al registrar un movimiento (gasto, ingreso, pago Cashea, préstamo), guardar la foto de la tasa BCV usada y, si existe tasa paralela activa, el equivalente informativo en `$ paralelo` (`amountUsdParallel`) para que el historial refleje exactamente el valor de ese día sin alterarse después.
>    - En el Dashboard (`public/index.html`) y en el bot de Telegram (`src/bot/updateProcessor.js` / `src/bot/commandParser.js`), mostrar de forma limpia ambos equivalentes (`$ BCV` y opcionalmente `$ Paralelo`) cuando la tasa paralela esté configurada, y permitir elegir en un movimiento si el monto fue calculado a tasa BCV o paralela.
>
> ### Mejora 2 — Gráficos visuales en el Dashboard
> 1. En `public/index.html` (sin depender de librerías pesadas o usando gráficos ligeros en SVG/Canvas puros):
>    - Gráfico de **gasto por día** del mes actual (en USD y/o Bs).
>    - Gráfico de **distribución por categoría** (Comida, Casa, Moto / Gasolina, Cuotas Cashea, Personal / Salidas, etc.).
>    - Comparativa visual **Ingresos vs Gastos** de los últimos meses usando datos calculados por `src/core/financeEngine.js`.
>    - Todo responsivo para móvil y manteniendo el tema oscuro actual.
>
> ### Mejora 3 — Modo Multi-Usuario Vendible (SaaS \$7/año por cliente)
> Quiero poder vender esta app (por ejemplo a Alexly u otros clientes) cobrando **\$7/año** (pagados en Bs a tasa BCV o en \$) y que cada comprador tenga su propia cuenta, su propio espacio y su bot de Telegram funcionando de forma independiente:
>
> 1. **Arquitectura Multi-Tenant (datos aislados por usuario):**
>    - Pasar de un único documento `ledgers/primary` en `src/storage/ledgerRepository.js` a un modelo por cliente:
>      - Colección `users` (ej. `userId`, nombre, teléfono/WhatsApp, correo, `pinHash` o clave de acceso, `planStatus`: `trial | active | expired`, `expiresAt`, `telegramChatIds` vinculados).
>      - Colección `ledgers/{userId}` donde cada usuario tiene su propio ledger aislado (cuentas, tasa, movimientos, Cashea, metas, gastos fijos, préstamos, emprendimientos).
>      - Colección `pending_confirmations` asociada a `userId` y `chatId`.
>    - Autenticación real por usuario en el Dashboard (teléfono/correo + PIN o contraseña con hash seguro y rate limit anti-fuerza bruta), reemplazando el único `DASHBOARD_PIN` global para clientes.
>
> 2. **Bot de Telegram personalizable por cliente (sin crear un bot manual por cada comprador):**
>    - Usar un **único bot oficial centralizado** (o arquitectura escalable) con webhook en `api/webhook.js`, donde cada cliente al registrarse recibe un **código de vinculación único** (ej. `/vincular ABC123`).
>    - Al enviar `/vincular ABC123` al bot de Telegram desde su teléfono, su `chatId` queda enlazado a su `userId` (permitiendo incluso vincular más de un Telegram si quiere modo pareja/familia).
>    - Si un `chatId` no está vinculado o su licencia anual venció (`expiresAt`), el bot le responde con instrucciones para vincular o renovar sin tocar datos de nadie más ni gastar cuota de Gemini innecesariamente.
>    - El Cron diario (`api/cron.js`) actualiza las tasas una sola vez y envía el check-in diario personalizado a cada usuario activo que tenga Telegram vinculado.
>
> 3. **Personalización total de cuentas, emprendimiento y metas por cada cliente:**
>    - Quitar nombres fijos exclusivos míos en los módulos visibles para nuevos usuarios y hacerlos configurables desde un asistente inicial (*Onboarding*):
>      - **Cuentas propias:** cada usuario crea/edita sus propias cuentas (`Efectivo $`, `Banesco`, `Mercantil`, `BDV`, `Zelle`, `Binance`, `Pago Móvil`, etc.) con su moneda (`USD` o `Bs`).
>      - **Emprendimiento propio (antes "Cachapa"):** permitir que el usuario nombre su propio emprendimiento o negocio (ej. *"Alexly"*, *"Tienda"*, *"Barbería"*, *"Cachapas"*), o incluso manejar más de uno, conservando la lógica exacta de separar **Capital invertido por recuperar**, **Stock**, y **Ganancia neta**.
>      - **Apartado / Reserva configurable (antes "Aporte a la Casa"):** permitir elegir el nombre y regla de apartado por cobro o desactivarlo si no lo usa.
>      - **Metas de ahorro, Gastos Fijos, Préstamos y Cashea:** totalmente propios por usuario.
>
> 4. **Panel de Administrador (para mí como dueño del servicio):**
>    - Vista protegida de administrador para crear clientes, aprobar pagos anuales de \$7 (a tasa BCV del día), activar o extender `expiresAt` (+1 año), suspender cuentas vencidas y monitorear uso básico (sin exponer los detalles privados financieros de cada usuario si no hace falta, o respetando privacidad).
>    - Flujo de registro/solicitud para nuevos clientes donde ingresan su nombre, teléfono/WhatsApp y correo, ven el monto del año en Bs a tasa BCV, reportan el pago y quedan listos para activar.
>
> 5. **Planes: Modo Básico vs Modo Pro (con Gemini propio del usuario o cuota administrada):**
>    - **`planTier`: `'basic'` (ej. \$7/año — costo \$0 de IA para mí):**
>      - Incluye todo el Panel Web (cuentas reales, BCV + paralelo, gráficos, Cashea manual, emprendimiento propio, metas, gastos fijos, préstamos, respaldo JSON), el Check-in diario por Telegram y comandos rápidos/consultas locales en `src/bot/commandParser.js` (`/gasto`, `/ingreso`, `/tasa`, `/saldo`, `/preste`, `/ayuda`, `"cuanto tengo"`, `"cashea"`) sin consumir Gemini.
>    - **`planTier`: `'pro_byok'` (Pro con Gemini propio del cliente, ej. \$10–\$12/año o desbloqueado al ingresar su clave):**
>      - Aprovecha que `src/services/geminiService.js` (`interpretMessage` y `askFinancialAdvisor`) ya recibe `apiKey` como parámetro.
>      - El cliente pega su propia `GEMINI_API_KEY` gratuita de Google AI Studio (con guía de 3 pasos en el panel). Se guarda **cifrada** en Firestore (`crypto` nativo de Node.js con `ENCRYPTION_SECRET` en Vercel), nunca se devuelve completa al frontend y la app la usa para todas sus peticiones de IA **sin gastar mi cuota ni bloquear a otros clientes**.
>      - Desbloquea: lectura de fotos/capturas (Pago Móvil, facturas, capturas de Cashea), frases libres en lenguaje natural en Telegram y Asesor Financiero IA.
>      - Si la clave del cliente falla o alcanza su límite, avisarle claro y nunca hacer fallback automático a mi clave personal; los comandos `/` del Modo Básico siguen funcionando sin interrupción.
>    - **`planTier`: `'pro_managed'` (Pro Todo Incluido con mi API, opcional a mayor precio ej. \$18–\$24/año):**
>      - Usa mi `GEMINI_API_KEY` para clientes que no quieran configurar nada técnico, con tope diario estricto por usuario (ej. 15–20 análisis IA/día).
>
> 6. **Pruebas obligatorias:**
>    - Pruebas automáticas que validen **aislamiento total entre usuarios** (que el Usuario A jamás pueda leer, modificar ni revertir datos del Usuario B ni por Web ni por Telegram), cifrado/aislamiento de la clave Gemini por usuario, límites entre Modo Básico vs Modo Pro, vencimiento de licencia anual y todas las reglas de `financeEngine.js`.

---

## Notas técnicas importantes antes de construir la Fase SaaS
- **Por qué 1 bot con vinculación (`/vincular CODIGO`) y no 1 bot por cliente:** Telegram exige crear cada bot manualmente en `@BotFather` con su propio token y webhook. Con un solo bot inteligente que identifica el `chatId` en Firestore, para el cliente la experiencia es exactamente igual a tener su bot propio privado, y tú puedes activar clientes nuevos en segundos sin tocar código ni variables de entorno en Vercel.
- **Por qué separar Modo Básico y Modo Pro:** El plan gratis de **Firebase Firestore (Spark)** y **Vercel Hobby** soportan decenas de usuarios personales sin costo, mientras que el cuello de botella real es la cuota de **Gemini API**. Con el Modo Básico (\$7/año) a costo \$0 de IA y el Modo Pro con clave propia del cliente (`pro_byok`), puedes escalar ventas sin que un usuario agote o pegue el servicio de los demás.
- **Seguridad al guardar claves de Gemini de clientes:** Cifrar la `geminiApiKey` en reposo en Firestore (AES-256-GCM con `crypto` nativo) y mostrar en el panel solo un estado enmascarado (`Configurada ••••1234`) con botón para probar o eliminar.
