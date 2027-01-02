# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/), versionado
según [SemVer](https://semver.org/).

El SDK versiona **su propia API**, no la del Core. Un endpoint nuevo en el Core
que el SDK expone es `minor`; cambiar la firma de un método existente es
`major`. Ver [docs/GUIDES/RELEASING.md](./docs/GUIDES/RELEASING.md).

## [Unreleased]

## [0.15.0] - 2027-01-02

### Seguridad

- `GatewardServer` pide un `baseUrl` con `https`, salvo en `localhost`: la API key viaja en cada petición. **Puede romper** a quien llega al Core por
  una red privada sin TLS; se permite con `allowHttp: true` (SDK-134).
- `GatewardServer` no sigue redirecciones: `fetch` le pasaba la API key al host de destino. Ahora lanza un `GatewardError` con el 3xx (SDK-134).
- El token de una baja ya no llega a los `hooks` ni a los mensajes de error: ven `/v1/lists/unsubscribe/:token`. Un error de red tampoco repite el
  correo que se buscaba con `findAccounts` (SDK-134).

### Corregido

- `createFetch()` firma también un `Request` que llega con `headers` aparte. Antes salía sin `Authorization` y tu API contestaba 401 (SDK-134).
- Un id vacío lanza, como `"."` y `".."`. Antes, `deleteForm(appId, "")` pedía otra ruta (SDK-134).
- `createWebStorage()` dice que no hay Web Storage cuando el navegador lo bloquea, en vez de dejar pasar su `SecurityError` (SDK-134).

### Cambiado

- `GatewardClaims.app_id` es `string | null`: los tokens de un admin de plataforma lo traen en `null`, no ausente. **Puede romper** la
  compilación de quien lo asigna a `string | undefined` (SDK-134).
- Que otra pestaña renueve la sesión ya no borra al usuario en caché: con varias abiertas, cada renovación volvía a pedir `/v1/auth/me` (SDK-134).
- Tipos al día con el Core 0.20.0: el evento `api_key_issued` lleva `owner_id` y ya no el correo de la cuenta de servicio (SDK-135). Un campo que
  puede ser nulo se escribe `X | null` y ya no `null | X`; es el mismo tipo (SDK-133).

## [0.14.0] - 2027-01-01

### Cambiado

- Pide Node 22 o posterior: Node 20 dejó de recibir parches el 2026-04-30. En el navegador no cambia nada (SDK-131).
- El CI prueba Node 22, 24 y 26 (SDK-131).
- Contrato al día con el Core 0.19.1: invitar la dirección de una llave de API contesta 400. Los métodos no cambian.

## [0.13.0] - 2026-12-31

### Cambiado

- Toda petición tiene límite de tiempo: 30 s en `GatewardAuth` y 65 s en `GatewardServer`. Antes, un Core que no contestaba dejaba la app en
  `loading` para siempre. Se cambia con `timeoutMs`; `0` lo quita (SDK-095).
- `join`, `subscribe` y `submit` de los hooks mandan una sola petición aunque haya doble clic: la segunda llamada resuelve `false` (SDK-095).
- `setSubscription()` resuelve con el estado nuevo de la lista, y `useSubscriptions().set` lo muestra sin volver a pedir las listas (SDK-095).
- El CI prueba también Node 24 y React 18, el más viejo que acepta el paquete (CI-005).
- Los hooks devuelven el mismo objeto mientras nada cambie: se pueden poner en las dependencias de un efecto (SDK-095).

- Contrato al día con el Core 0.19.0: un código equivocado trae `code: "wrong_code"` y un enlace vencido o usado, `code: "invalid_token"`.
  Léelo en `error.code` en vez del texto. Esta versión también funciona con el Core 0.18.0, que no los manda.

### Corregido

- Un `updateProfile()` que contesta tarde ya no deja en caché, ni en pantalla, a quien ya salió (SDK-095).
- Si el navegador no puede guardar el par renovado (almacenamiento lleno o bloqueado), la sesión sigue con él en memoria (SDK-095).
- `GatewardError.message` cita solo el principio de una página que no es del Core, como la de un proxy. Entera está en `body` (SDK-095).
- La espera entre reintentos ya no deja un `listener` en el `signal` de quien llama, y `createFetch()` solo copia un `Request` cuando lo puede
  tener que reenviar (SDK-095).

## [0.12.0] - 2026-12-31

### Cambiado

- `verifyEmail(token, password)`: el Core 0.18.0 pide la contraseña de la cuenta la primera vez que se prueba un correo, y sin ella responde
  400. Con un Core anterior se ignora. **Tu página de verificación tiene que mandarla**; el código que agrega tu app a una cuenta que ya
  existe va sin ella. Así el código solo no abre una cuenta que registró otra persona (SDK-094).
- `verifyEmailChange(token, password)`: lo mismo para confirmar un cambio de correo (SDK-094).
- Contrato al día con el Core 0.18.0.

### Corregido

- `docs/GUIDES/MIGRATION.md` mandaba el rol de la app a `metadata.role`, que el propio usuario puede escribir con `updateProfile()`. **Si seguiste
  esa guía, mueve el rol a tu base de datos o usa `membership_role`** (DOCS-093).
- La misma guía: cómo ligar usuarios en Convex sin remapear datos, `customJwt` en vez de `domain`, cómo migrar hashes que el import no acepta, y
  que el import sí devuelve el `sub` (DOCS-093).

## [0.11.0] - 2026-12-31

### Cambiado

- **Rompe:** `JwtVerifier`, `VerifyOptions` y `VerifyTokenOptions` se importan de `@gateward/sdk/server` y ya no de `@gateward/sdk`. Verificar
  tokens es cosa del backend, y así ese código no llega al navegador: la entrada principal pesa 4.9 kB menos sin comprimir.

## [0.10.0] - 2026-12-30

### Agregado

- `authedRequest` acepta `signal`: cancela la petición y sus reintentos, y termina con un `AbortError`.

### Cambiado

- Contrato al día con el Core 0.17.0: las apps de una persona (`GET /v1/admin/users/{id}/apps`) y el filtro `owner_id` de las API keys. Solo
  tipos: el SDK no agrega métodos.

### Corregido

- Si otra pestaña cierra la sesión mientras se renueva y la red falla, el error dice que no hay sesión (401) y no que falló la red.

## [0.9.0] — 2026-12-30

### Añadido

- `idempotencyKey` en `broadcast` y `broadcastSlice`: repetir la llamada con la misma no escribe dos veces a nadie. Pide el Core 0.16.0.
- `GatewardError.needsNewPassword`, para quien entra con una contraseña más débil que la que pide la app, y `GatewardError.code`, que distingue
  errores con el mismo status. Piden el Core 0.16.0.

- `timeoutMs` en `GatewardAuth`, `GatewardServer` y `HttpClient`: cuánto espera cada intento, con la lectura de la respuesta incluida. Sin él,
  como hasta ahora, una llamada a un Core colgado puede esperar para siempre.
- `verify` en `GatewardServer`: `jwksUrl`, `cacheMaxAgeSec`, `clockToleranceSec` y los demás tiempos de `JwtVerifier`, que antes no se podían
  cambiar desde ahí.
- `watchTabs()`, para volver a seguir a las otras pestañas después de `dispose()`.

### Cambiado

- Pide Node 20 o superior. El 18 ya no recibe parches y nunca se probó en CI.

### Corregido

- Un refresh cuya respuesta se pierde (red cortada, `timeoutMs` vencido, 502, 503 o 504) se pide otra vez. Antes la sesión se podía cerrar
  sola más tarde, porque el Core ya había cambiado el token.
- `<GatewardProvider config={{ … }}>` con el objeto escrito dentro del componente creaba un cliente, un oyente en `window` y una llamada a
  `/v1/auth/me` en cada render. Ahora hay uno por `baseUrl` y `appId`, y se cierra al desmontar. Cambiar otra opción de `config` después del
  primer render ya no tiene efecto.
- `listMembers`, `getMember` y `setMemberRole` de `GatewardAuth` renuevan el token y repiten la llamada una vez tras un 401, como el resto.
- `submitForm` mandaba el formulario sin nombre si la sesión no se podía comprobar (sin red, 5xx). Ahora falla con ese error, y solo va
  anónimo cuando no hay sesión. También renueva el token y repite tras un 401.
- `createFetch` soltaba tarde la conexión de una respuesta 401 antes de repetir la petición, y volvía a mandar un cuerpo que es un
  `ReadableStream` ya gastado. Ahora devuelve ese 401 con el token ya renovado.
- Cancelar una petición de `HttpClient` da siempre `AbortError`, sin reintentos ni `onError`. Una respuesta que se corta a la mitad cuenta como
  fallo de red.
- `getAppConfig({ force: true })` podía terminar con la respuesta vieja si otra lectura seguía en curso.
- Una respuesta de llaves sin ninguna llave ya no sustituye a las que se conocían. `verifyToken(token, "")` o con una lista vacía falla, en
  vez de usar la app del cliente sin decirlo.
- Una sesión guardada sin fecha de vencimiento cuenta como que no hay sesión.
- `turnstile()` rechaza si el reto vence sin respuesta, y vuelve a intentar la carga si el script llegó vacío.
- En React, al terminar la sesión no quedan en pantalla el reto del segundo factor, el del correo ni el último error. Los códigos de
  recuperación siguen ahí si la sesión venció, porque no se vuelven a mostrar.

## [0.8.0] — 2026-12-27

### Añadido

- `blockAccount`, `unblockAccount`, `getAccountHistory`, `findAccounts` y `getAccount` en `GatewardServer`, para sacar de la app a quien hace mal
  uso de su cuenta y dejar escrito por qué. Pide el Core 0.15.0 y una key con `accounts:moderate`; si varias apps comparten el identity pool,
  la key va sin app.

## [0.7.0] — 2026-12-27

### Añadido

- `EmailCodeRequiredError` y `confirmLogin(confirmToken, code)`, para las apps que piden un código por correo cuando la entrada no parece del
  dueño. En React, `emailCodeChallenge` y `confirmLogin(code)`. Pide el Core 0.14.0; si ninguna app del identity pool lo activa, nada
  cambia.
- `getMetrics(appId, { days, timezone })` en `GatewardServer`: entradas, altas, rechazos y usuarios activos de una app por día. Pide el Core
  0.14.0.

## [0.6.0] — 2026-12-26

### Añadido

- `broadcastSlice` escribe a una parte de una lista de más de 5000 personas y dice por dónde seguir. Pide el Core 0.13.0. `broadcast`
  sigue igual.

## [0.5.1] — 2026-12-26

### Seguridad

- `createFetch({ origins })` tomaba `//otro.com/x` por una ruta de tu propio sitio y le mandaba el token a `otro.com`. Solo pasaba si tu
  app armaba la dirección con texto de alguien más, por ejemplo `"/" + entrada`. Ahora la resuelve igual que `fetch`.

### Corregido

- `localStorage.clear()` en otra pestaña no cerraba la sesión en esta: la pantalla seguía como dentro y cada llamada fallaba con 401.
- Un par de tokens dañado en el almacenamiento hacía fallar todas las llamadas. Ahora cuenta como sesión cerrada.
- `setMemberRole` sobre uno mismo fallaba si después no podía renovar el token, aunque el rol ya había cambiado.
- `useSubscriptions` conservaba las listas de la persona anterior cuando otra pestaña entraba con otra cuenta.

## [0.5.0] — 2026-12-26

Lo nuevo pide el Core 0.11.0; lo demás funciona también con 0.3.0.

### Añadido

- `listMyApps()`, con el Core 0.11.0: en qué apps del mismo pool tiene cuenta la persona, con su rol, el estado y cuál es esta.
- El tipo de plantilla `app_join`: el correo con el que alguien usa en tu app la cuenta que ya tenía en otra.

## [0.4.0] — 2026-12-26

El reto contra bots pide el Core 0.9.0; lo demás funciona también con 0.3.0.

### Añadido

- Reto contra bots, con el Core 0.9.0: `onCaptcha` en las opciones del cliente y `turnstile("#captcha")` para dibujar el widget de
  Cloudflare solo cuando el Core lo pide. También `captchaToken` en `register`, `login`, `forgotPassword`, `submitForm`,
  `subscribeToList` y `joinWaitlist`, y `CaptchaRequiredError`. Con un Core anterior nada cambia.

### Corregido

- El comentario de `register` mandaba a revisar `isAuthenticated`, que solo existe en `useAuth()`. Con el cliente solo, mira si la respuesta trae `access_token`.

## [0.3.1] — 2026-12-25

### Corregido

- Con `retry`, un 429 cuyo `Retry-After` pasa de `maxDelayMs` ya no se reintenta. Esperaba 2 segundos de los 600 que pedía el Core y gastaba dos intentos más del mismo límite.

## [0.3.0] — 2026-12-24

Pide el Core 0.3.0 para el segundo factor; lo demás funciona también con 0.2.0.

### Al actualizar

- **React: un error de red o 5xx al cargar ya no da `status: "unauthenticated"`.** Queda en
  `"loading"` con el motivo en `sessionError`. Muestra un reintento (`refreshUser()`) cuando
  `sessionError` no sea `null`; si no, tu app se queda en el spinner hasta recargar.
- **`verifyToken` exige una audiencia.** Sin el segundo argumento usa el `appId` del
  `GatewardServer`, y si tampoco hay, lanza. Antes aceptaba el token de cualquier app del Core.
  - Si llamas `verifyToken(token)`: configura `appId` en el `GatewardServer`.
  - Si aceptas tokens de varias apps a propósito: pasa la lista, `verifyToken(token, [APP_A, APP_B])`.
  - Si verificas tokens de admin: `verifyToken(token, "gateward:platform")`, como antes.
  - `JwtVerifier` cambia igual: pasa `audience` al constructor o a `verify()`.
- **Un 403 de `login()` o `register()` puede ser `MfaRequiredError`.** Compruébalo antes de mostrar
  "verifica tu correo". Puede llegar aunque tu app no use MFA, si comparte identity pool con otra que sí.
- **`CreatedInvitation.token` puede faltar o ser `null`** (solo tipos): el Core no lo devuelve cuando
  mandó el correo y la app comparte su identity pool.

- **`deleteAccount()` puede responder 409** desde el Core 0.3.0: es la última persona con `app_admin` en la app.

### Añadido

- Segundo factor en `GatewardAuth` y `AuthSession`: `login()` y `register()` lanzan `MfaRequiredError`
  (`mfaToken`, `enrolled`) y se termina con `verifyMfa`, o con `enrollMfa` y `confirmMfa`. Con sesión:
  `getMfaStatus`, `replaceRecoveryCodes` y `disableMfa`.
- Segundo factor en React: `useAuth()` trae `mfaChallenge`, `verifyMfa`, `enrollMfa`, `confirmMfa`,
  `cancelMfa`, `recoveryCodes` y `dismissRecoveryCodes`.
- `verifyToken(token, { requireMfa: true })` y `JwtVerifier.verify` rechazan una sesión sin segundo
  factor, también si el token no trae `amr`. El segundo argumento acepta `{ audience, requireMfa }`.
- `mfa_policy` en `getAppConfig()` y `amr` en `GatewardClaims`.
- `sessionError` en `useAuth()`: por qué no se pudo comprobar la sesión. `AuthStatus` no cambia.
- `safeNext(next, fallback)` en `@gateward/sdk` y `@gateward/sdk/next`: valida el `?next=` del
  login antes de navegar.
- `verifyToken` y `JwtVerifier` aceptan una lista de audiencias.
- `JwtVerifier`: `refetchCooldownSec` (30), `fetchTimeoutSec` (5) y `staleIfErrorSec` (86400).
- `logout({ onRevokeError })`: avisa cuando la sesión local se cerró pero el Core no pudo
  revocarla (sin red, 5xx). En React ese fallo queda en `error`.
- `TokenStorage.lockName` (opcional): define uno si tu storage propio lo comparten varias pestañas.

### Corregido

- Con `require()`, `err instanceof GatewardError` ya reconoce un error de `/server` o `/react`: cada entrada
  trae su copia de la clase y antes daba `false`. TypeScript en CommonJS ya recibe los tipos `.d.cts`.
- `GatewardAuth` y `GatewardServer` funcionan en el navegador sin pasar `fetch`. Antes la primera
  petición fallaba con "Illegal invocation" y se veía como un error de red.
- El middleware de `/next` ya no redirige `loginPath` a sí mismo con `protect: ["/"]`, y el
  `?next=` de una ruta como `//evil.com/x` ya no apunta a otro sitio.
- Una cookie marcadora que sobrevive a sus tokens se borra al leer el storage: antes el
  middleware y la app se mandaban de `/login` al home sin fin.
- El provider de React ya no muestra al usuario anterior si falla la carga del nuevo, ni si su
  respuesta llega tarde.
- La verificación ya no deja que tokens con un `kid` inventado disparen una petición al Core cada
  uno: el JWKS se pide como mucho cada 30 s y las verificaciones simultáneas comparten la petición.
- Si el Core no responde, la verificación sigue con las últimas llaves (hasta 24 h) y corta la
  petición a los 5 s. Antes fallaba todo al vencer la cache.
- Los ids se codifican en la ruta: uno como `../x` ya no puede cambiar el endpoint de una petición
  con API key. `"."` y `".."` lanzan.
- Varias pestañas que despiertan a la vez refrescan una sola vez (`navigator.locks`). Antes
  mandaban el mismo refresh token, el Core daba la sesión por comprometida y todas salían.
- `logout()` revoca la sesión en el Core aunque el access token haya expirado. Antes la petición
  daba 401 en silencio y la sesión seguía activa.
- Si otra pestaña entra con otro usuario se emite `signed_in`, no `token_refreshed`, y una
  petición del usuario anterior ya no se reintenta con el token del nuevo.
- Un refresh que termina después de cerrar sesión ya no la restaura.
- Un dispositivo con el reloj adelantado ya no refresca en cada llamada: `expiresAt` sale de
  `expires_in` y del reloj local.

## [0.2.0] — 2026-11-05

- `GatewardServer`: `getWaitlistEntry`, `confirmWaitlistEntry` y `exportWaitlist` (CSV), y
  `updatedSince` en `listWaitlist`, para entregar la lista de espera a un servicio de correo
  externo (Core `WAITLIST-INT-001`). `WaitlistEntry` suma `updated_at`; contrato regenerado.

## [0.1.0] — 2026-11-05

Primera superficie completa de cliente/integrador.

### Añadido

- **Hooks de React** `useWaitlist`, `useSubscription`, `useSubscriptions` y `useForm` en
  `@gateward/sdk/react`: estado de la petición y errores por campo, sin JSX.
- **Acceso controlado, listas y formularios** (headless): `register` con `inviteToken`,
  `joinWaitlist`/`confirmWaitlist`, `subscribeToList` y compañía, `getForm`/`submitForm`,
  `GatewardError.fieldErrors`, y en `GatewardServer` invitaciones, lista de espera,
  notificaciones, plantillas, listas, supresiones y formularios. Requiere un Core con
  ACCESS-001, WAITLIST-001, LIST-001, FORMS-001 y NOTIF-001.
- **Distribución pública** — el paquete deja de ser `private` (MIT). Cada tag crea un GitHub
  Release con el tarball instalable; npm queda para cuando exista la org (DIST-001).
- Este CHANGELOG y la política de releases.

### Corregido

- Un segundo 401 que llega cuando otra petición ya rotó el token reintenta con el token guardado en vez de lanzar otro `POST /v1/auth/refresh` (nuevo `refreshIfStale` en la sesión; `createFetch` y `authedRequest` lo usan).

### Auth de usuario

- `GatewardAuth`: `register`, `login`, `logout`, refresh automático
  single-flight con reintento tras 401, y storage pluggable (#1-#5).
- `register()` persiste tokens y emite `signed_in` cuando la app corre con
  `require_email_verification: false` (#15).
- `getUser()` — `GET /v1/auth/me`, cacheado por sesión, llamadas concurrentes
  comparten un request (#9).
- `getClaims()` — decodifica el access token sin round-trip. **No verificado**:
  pistas de UI, no autorización (#9).
- `updateProfile()`, `changePassword()`, `revokeAllSessions()` (#9, #15).
- `listSessions()` / `revokeSession()` (#1).
- Recuperación de cuenta: `forgotPassword`, `resetPassword`, `verifyEmail`,
  `resendVerificationEmail` (#4).

### Estado de sesión

- `onAuthStateChange()` con cuatro eventos. `session_expired` está separado de
  `signed_out` a propósito: antes, un refresh token muerto limpiaba el storage
  en silencio y la UI seguía pintando una sesión inexistente (#9).
- Sincronización entre pestañas vía el evento `storage`; un logout en una
  pestaña se propaga a las demás. `syncTabs: false` lo apaga (#13).

### Roles de app

- `listMembers` / `getMember` / `setMemberRole` en ambos clientes. Cambiar el
  **propio** rol fuerza un refresh, porque los scopes solo se re-derivan ahí y
  la UI gatearía con permisos viejos hasta 15 min (#16).

### Llamadas a tu propia API

- `createFetch()` — adjunta el bearer, refresca cerca de la expiración,
  reintenta una vez tras 401. Sin sesión pasa sin firmar; si el refresh falla
  devuelve el 401 original. `origins` acota a qué hosts va el token (#11).

### SSR

- `@gateward/sdk/next` — cookie marcadora no secreta + middleware. No importa
  nada de `next`: sirve en Remix, SvelteKit o Hono (#12).

### React

- `@gateward/sdk/react` — `<GatewardProvider>`, `useAuth()`, `useUser()`.
  `react` es peer dependency opcional (#10).

### Server-to-server

- `@gateward/sdk/server` — `sendEvent`, `listEvents`, `getUserMetadata` /
  `updateUserMetadata`, y `verifyToken` local vía JWKS con cache y refetch al
  ver un `kid` desconocido (#1-#8).

### Transporte

- Retry idempotency-aware: 429 en cualquier método, red y 502/503/504 solo en
  idempotentes — nunca POST/PATCH (#5).
- Hooks de observabilidad; un hook que tira error no rompe el request (#4).
- `X-Gateward-Device-Id` estable y `X-Gateward-Timezone` automáticos (#3, #7).
- `X-Total-Count` expuesto en listados paginados (#16).

### Tipos

- Generados del contrato OpenAPI del Core, nunca a mano (`pnpm gen:contract`).
