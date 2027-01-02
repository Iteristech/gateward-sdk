# Gateward SDK (TypeScript)

SDK de **integración** de Gateward para las apps que lo usan como identity provider
(browser + backend). Consume el Core por API y **genera sus tipos desde el contrato
OpenAPI** (`GET /api-docs/openapi.json`), no a mano.

- `@gateward/sdk` — auth de usuario (register/login/refresh automático/logout) y sesiones
  propias.
- `@gateward/sdk/server` — server-to-server con API key (`X-API-Key`): `sendEvent`,
  `listEvents`, `getUserMetadata`/`updateUserMetadata`, y verificación local de tokens (ES256 vía
  JWKS): `verifyToken` o, sin API key, `JwtVerifier`.
- `@gateward/sdk/react` — `<GatewardProvider>` + `useAuth()` / `useUser()`, más los hooks de
  lista de espera, listas y formularios (`useWaitlist`, `useSubscription(s)`, `useForm`).
- `@gateward/sdk/next` — gating SSR por cookie marcadora (Next middleware, Remix,
  SvelteKit: solo usa Request/Response estándar).

> **Alcance:** este SDK cubre la superficie de **cliente/integrador**. Con API key,
> `@gateward/sdk/server` también cubre la gestión de acceso de **una app**: invitaciones, lista
> de espera, miembros y roles, listas de correo, notificaciones, formularios y los eventos de
> esa app. Lo que queda fuera es el **control-plane** (ecosystems, identity pools, apps, api
> keys, proveedores de email, webhooks y los eventos de todos los ecosystems): es del dashboard
> admin, construido sobre el primitivo `AuthSession` que este paquete exporta. Así ningún
> integrador hereda superficie de plataforma.

## Instalación

Todavía **no está publicado en npm** (falta la org `gateward`, DIST-001).
Cada tag `vX.Y.Z` crea un GitHub Release con el tarball ya compilado. Se instala desde la
URL, sin clonar ni compilar. Pide Node 22 o posterior:

```bash
pnpm add https://github.com/Iteristech/gateward-sdk/releases/download/v0.14.0/gateward-sdk-0.14.0.tgz
```

Para desarrollar el SDK junto a una app, el repo clonado al lado, como hacen el dashboard y el demo:

```bash
git clone https://github.com/Iteristech/gateward-sdk ../gateward-sdk
pnpm -C ../gateward-sdk install && pnpm -C ../gateward-sdk build   # genera dist/
# en tu package.json: "@gateward/sdk": "file:../gateward-sdk"
```

Cuando esté en npm será `pnpm add @gateward/sdk` y desaparece el requisito de la URL.

MIT. Publicación y política SemVer en
[`docs/GUIDES/RELEASING.md`](./docs/GUIDES/RELEASING.md); cambios en
[`CHANGELOG.md`](./CHANGELOG.md); backlog en
[`docs/TASK_TODO.md`](./docs/TASK_TODO.md).

## Auth de usuario (browser/backend)

```ts
import { GatewardAuth, createWebStorage } from "@gateward/sdk";

const auth = new GatewardAuth({
  baseUrl: "https://gateward-api.iteris.tech",
  appId: "<APP_ID>", // enviado como X-Gateward-App-Id
  storage: createWebStorage(), // opcional; por defecto en memoria
});

// El perfil de alta viaja en el mismo registro. Devuelve tokens (y loguea)
// solo si la app corre con require_email_verification: false.
await auth.register("user@app.com", "s3cret", {
  metadata: { display_name: "Ana", phone: "+52" },
});
await auth.login("user@app.com", "s3cret");

// Identidad del caller. Cacheada por sesión.
const user = await auth.getUser();

// Perfil propio (merge shallow) y password.
await auth.updateProfile({ display_name: "Ana", locale: "es-MX" });
await auth.changePassword("s3cret", "otra-mas-larga");

// getAccessToken() refresca solo si el token está por expirar (single-flight).
const token = await auth.getAccessToken();

// Helper autenticado: adjunta el Bearer y reintenta 1 vez tras un 401 (refresh).
const sessions = await auth.listSessions();
await auth.revokeSession(sessions[0].id);
await auth.revokeAllSessions(); // cerrar en todos lados, menos acá

// En qué apps del mismo pool tiene cuenta (Core 0.11.0).
const apps = await auth.listMyApps();

await auth.logout(); // revoca en el server y limpia el storage
```

`logout()` renueva el access token si ya expiró, para que el Core pueda revocar la sesión.
Siempre cierra la sesión local y no lanza si el server falla: para saber que la sesión quedó
viva allá (sin red, 5xx), pasa `onRevokeError`. En React ese fallo llega a `error`.

```ts
await auth.logout({ onRevokeError: (err) => report(err) });
```

`GatewardAuth` guarda el par de tokens en un `TokenStorage` pluggable
(`MemoryStorage` por defecto, `createWebStorage()` para `localStorage`, o el tuyo).

### Usuario actual

`getUser()` pega a `GET /v1/auth/me` y devuelve `{ user_id, email,
email_verified, account_status, actor_kind, app_id, membership_role, scopes,
metadata, created_at }` — la identidad más el membership en el app del token.
Se cachea mientras dure la sesión (las llamadas concurrentes comparten un solo
request); `{ force: true }` re-consulta.

`membership_role` es el rol propio de Gateward (`member` / `app_admin`), y es
`null` en un token de platform-admin. El rol de **tu** app, junto con el nombre
visible, vive en `metadata`.

`updateProfile(metadata)` hace merge shallow sobre ese `metadata` (scope
`users:write_own`) y refresca el cache — no hace falta que tu backend proxee
con una API key.

> `metadata` la escribe el propio usuario. Es texto que él eligió: úsala para
> mostrar, **nunca para autorizar**.

`getClaims()` decodifica el access token actual sin round-trip. **No están
verificados** — vienen del storage de este mismo cliente, así que solo sirven
como pista de UI. Un backend que recibe un token lo verifica con
`GatewardServer.verifyToken`.

### Cambios de estado de sesión

```ts
const off = auth.onAuthStateChange(({ event, tokens }) => {
  if (event === "session_expired") router.push("/login"); // forzado por el server
});
```

| Evento | Cuándo |
|---|---|
| `signed_in` | `login()` persistió un par nuevo, u otra pestaña entró (también con otro usuario) |
| `token_refreshed` | el par rotó (mismo usuario) |
| `signed_out` | `logout()` explícito |
| `session_expired` | el refresh token murió del lado del server — la sesión local ya está borrada |

`session_expired` está separado de `signed_out` a propósito: el primero es el
server tirando la sesión bajo los pies de la app (redirige ya), el segundo es
el usuario yéndose. Sin esta señal el SDK limpia el storage en silencio y la UI
sigue pintando una sesión que no existe.

Un listener que tira error queda aislado: no rompe el pipeline de tokens.

Con `createWebStorage()` los eventos también llegan **desde otras pestañas**:
si el usuario cierra sesión en una, las demás se enteran. Se apaga con
`syncTabs: false`.

Las pestañas también **se turnan para refrescar** (`navigator.locks`): el refresh token
sirve una sola vez, y dos pestañas usando el mismo matarían la sesión. En `http://` sin
localhost el navegador no ofrece locks; ahí el SDK relee el storage antes de dar la sesión por
muerta, pero dos refresh a la vez siguen siendo posibles. Un `TokenStorage` propio que
compartan varias pestañas debe definir `lockName`.

### Llamar a tu propia API

`createFetch()` devuelve un `fetch` firmado con la sesión: adjunta el Bearer,
refresca si el token está por expirar, y reintenta **una** vez tras un 401.
Va a cualquier cliente que acepte un `fetch` (openapi-fetch, ky, un adapter de
axios) — es el interceptor que hoy escribe a mano cada proyecto.

```ts
import createClient from "openapi-fetch";

const api = createClient<paths>({
  baseUrl: "https://api.myapp.com",
  fetch: auth.createFetch({ origins: ["https://api.myapp.com"] }),
});
```

- **Sin sesión no es error**: el request sale sin firmar, así los endpoints
  públicos siguen andando y tu API responde su propio 401.
- Si el refresh falla, devuelve el **401 original** — enmascararlo con el error
  del refresh esconde por qué falló la llamada de verdad.
- `retryOn401: false` desactiva el reintento.

> `origins` acota a qué hosts se manda el token. Sin la lista se firma **todo**
> lo que pase por ese `fetch`: perfecto si se lo das a un solo cliente de API,
> peligroso como reemplazo global de `fetch` — le estarías mandando tu access
> token a terceros.

Manda automáticamente un **`X-Gateward-Device-Id`** estable (generado y persistido
en `localStorage` en el browser) para que el Core reconozca el mismo dispositivo entre
sesiones, y un **`X-Gateward-Timezone`** (IANA, detectado vía `Intl`). Controlables con
`deviceId` / `timezone` (o `false` para desactivar). El Core, además, captura IP real
(behind proxy) + navegador/OS del User-Agent en cada login/refresh.

## React

`react` es un **peer dependency opcional**: solo hace falta si importas este
subpath.

```tsx
import { GatewardProvider, useAuth } from "@gateward/sdk/react";

<GatewardProvider
  config={{ baseUrl, appId, storage: createWebStorage() }}
  onSessionExpired={() => router.push("/login")}
>
  <App />
</GatewardProvider>;

function Nav() {
  const { user, status, isAuthenticated, login, logout, error, sessionError, refreshUser } = useAuth();
  if (sessionError) return <Retry onClick={() => refreshUser().catch(() => {})} />; // sin red o 5xx: no es "sin sesión"
  if (status === "loading") return <Spinner />;      // ver nota abajo
  if (!isAuthenticated) return <LoginForm onSubmit={login} error={error} />;
  return <span>{String(user!.metadata.display_name ?? user!.email)}</span>;
}
```

Pasá `config` (el provider construye el cliente) o `auth` (un `GatewardAuth`
que ya tienes, para compartirlo con código fuera de React).

`config` se lee una vez por `baseUrl` y `appId`: puedes escribirlo dentro del componente, pero cambiar otra opción
después no tiene efecto. El provider cierra el cliente que construyó cuando se desmonta; el que le pasas en `auth` es tuyo.

| Del contexto | Qué es |
|---|---|
| `status` | `"loading"` \| `"authenticated"` \| `"unauthenticated"` |
| `user` | `GatewardUser \| null` |
| `isAuthenticated` | atajo de `status === "authenticated"` |
| `error` | último fallo de `login`/`register`/`logout`; se limpia al reintentar. Incluye `sessionError` |
| `sessionError` | `Error \| null`: no se pudo comprobar la sesión (red, 5xx). `status` sigue en `loading` |
| `login`, `register`, `logout`, `refreshUser` | acciones |
| `mfaChallenge`, `recoveryCodes` y sus acciones | el segundo factor al entrar: [En React](#en-react) |
| `auth` | el cliente, como escape hatch |

**`loading` importa.** Es la ventana de bootstrap: al montar, el provider
consulta `/v1/auth/me`. Tratar "todavía no hay user" como "no logueado" hace
que la pantalla de login parpadee en cada reload.

Un 401 en el bootstrap es el camino normal de "no hay sesión" y **no** llena
`error`. Cualquier otro fallo (500, red) deja `status` en `loading` y el motivo en
`sessionError`: la sesión puede seguir siendo válida, así que no mandes al usuario a
`/login`. Ofrece reintentar con `refreshUser()`; si no miras `sessionError`, tu app se
queda en el spinner hasta recargar.

`onSessionExpired` corre **solo** cuando el server tira la sesión (refresh
token muerto), no en un `logout()` explícito. Es donde una app Next hace su
hard redirect para que el middleware reevalúe.

`register()` no cambia el estado de sesión: el Core no emite tokens hasta que
el email está verificado.
## SSR / Next.js

Los tokens viven en Web Storage, que el server **nunca ve**. Sin ayuda, un
framework SSR no distingue un request logueado de uno que no, y toda ruta
protegida renderiza una shell que redirige desde el cliente.

La solución es una **cookie marcadora no secreta**: no lleva credencial, solo
el hecho de que existe una sesión.

```ts
// donde creas el cliente
const auth = new GatewardAuth({
  baseUrl, appId,
  storage: withSessionMarker(createWebStorage()),
});
```

```ts
// middleware.ts
import { createGatewardMiddleware } from "@gateward/sdk/next";

const gate = createGatewardMiddleware({
  protect: ["/dashboard", "/settings"],
  authenticatedHome: "/dashboard",
});

export function middleware(request: NextRequest) {
  return gate(request) ?? NextResponse.next();
}
```

Devuelve `undefined` cuando el request debe seguir. `protect` acepta una lista
de prefijos (por segmento: `/dashboard` **no** matchea `/dashboard-public`) o
un predicado propio. Un visitante deslogueado en ruta protegida va a
`loginPath` con `?next=<ruta original>`; uno logueado que abre el login va a
`authenticatedHome`. `loginPath` nunca se protege, así que `protect: ["/"]` no entra en
bucle; tus otras pantallas públicas (registro, recuperar contraseña) sí quedan protegidas
con `"/"`: exclúyelas con un predicado.

El `?next=` que llega al login lo puede escribir cualquiera en un enlace. Pásalo por
`safeNext()` antes de navegar: devuelve la ruta si es de tu sitio, o el respaldo si no.

```ts
import { safeNext } from "@gateward/sdk"; // también en "@gateward/sdk/next"

router.push(safeNext(searchParams.get("next"), "/dashboard"));
```

> ⚠ **Esto no es autenticación.** Es una optimización de render: decide si el
> server se molesta en pintar el layout autenticado. La cookie es falsificable
> y no contiene credencial, así que falsificarla solo consigue una shell vacía
> — toda llamada a datos sigue necesitando un token real y responde 401 sin él.
> Autoriza en tu API, nunca acá.

`@gateward/sdk/next` no importa nada de `next`: habla solo `Request`/`Response`
estándar, así que el mismo helper sirve en un loader de Remix, en hooks de
SvelteKit o en Hono. Para casos a mano está `hasSessionMarker(cookieHeader)`.

## Segundo factor (MFA)

`login()` lanza `MfaRequiredError` cuando la contraseña es correcta y falta el segundo factor. Hasta
que lo terminas no se guarda ninguna sesión. Este script de Node completo entra con o sin él:

```js
import { createInterface } from "node:readline/promises";
import { GatewardAuth, MfaRequiredError } from "@gateward/sdk";

const { GATEWARD_URL: baseUrl, GATEWARD_APP_ID: appId } = process.env;
const auth = new GatewardAuth({ baseUrl, appId });
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const ask = (label) => terminal.question(`${label}: `);

try {
  await auth.login(await ask("Correo"), await ask("Contraseña"));
} catch (err) {
  if (!(err instanceof MfaRequiredError)) throw err;
  const { mfaToken, enrolled } = err;
  if (enrolled) {
    await auth.verifyMfa(mfaToken, await ask("Código")); // 6 dígitos o uno de recuperación
  } else {
    // La app lo exige y la cuenta no lo tiene: se activa aquí mismo.
    const { secret } = await auth.enrollMfa({ mfaToken }); // otpauth_uri es lo que va en el QR
    console.log("Agrega esta clave a tu app de códigos:", secret);
    const codes = await auth.confirmMfa(await ask("Código"), { mfaToken });
    console.log("Códigos de recuperación, no se vuelven a mostrar:", codes);
  }
}
console.log("Entraste como", (await auth.getUser()).email);
terminal.close();
```

Si `verifyMfa` o `confirmMfa` fallan, `err.status` dice qué hacer:

| `status` | Qué pasó | Qué hacer |
|---|---|---|
| 400 | Código equivocado o ya usado | Pide otro; el mismo `mfaToken` sirve |
| 401 | El reto venció (10 minutos) o cambió la contraseña | Vuelve a pedir la contraseña |
| 429 | Demasiados intentos | Espera antes de seguir |

- **Maneja `MfaRequiredError` aunque tu app no use MFA.** El factor es de la cuenta: quien lo activa en
  otra app del mismo identity pool también lo necesita en la tuya.
- Un 403 de `login()` que no es ninguno de los errores con nombre propio sigue siendo correo sin verificar.
- `register()` lanza lo mismo en apps que entran sin verificar el correo. La cuenta ya quedó creada:
  sigue desde el error, no registres de nuevo.
- Guarda el `mfaToken` en memoria, nunca en una URL ni en un log. Dibuja el QR en tu app: `otpauth_uri`
  lleva el secreto, así que no lo mandes a un servicio externo.
- `signed_in` se emite antes de que `confirmMfa` devuelva los códigos de recuperación. Si navegas con
  ese evento, espera a que la persona los guarde.

Con la sesión abierta, para tu pantalla de seguridad:

```ts
const { enabled, recovery_codes_left, policy } = await auth.getMfaStatus(); // off | optional | required

const { otpauth_uri } = await auth.enrollMfa({ password }); // 401: contraseña equivocada
const codes = await auth.confirmMfa(code);
const others = await auth.replaceRecoveryCodes(code); // los anteriores dejan de servir
await auth.disableMfa(code); // 403 si la app lo exige
```

`getAppConfig()` trae la política de la app en `mfa_policy`. Cuando pasa a `required`, las sesiones
abiertas sin segundo factor terminan en su siguiente refresh (`session_expired`).

### En React

`login` y `register` siguen rechazando con `MfaRequiredError`, pero no llena `error`: el provider guarda
el reto en `mfaChallenge` y tu app muestra el paso que toca.

```tsx
function Gate({ children }: { children: ReactNode }) {
  const { isAuthenticated, mfaChallenge, recoveryCodes, dismissRecoveryCodes } = useAuth();
  if (recoveryCodes) return <SaveCodes codes={recoveryCodes} onDone={dismissRecoveryCodes} />;
  if (mfaChallenge) return mfaChallenge.enrolled ? <CodeForm /> : <EnrollForm />;
  return isAuthenticated ? children : <LoginForm />;
}

function CodeForm() {
  const { verifyMfa, cancelMfa, error } = useAuth();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("code"));
        verifyMfa(code).catch(() => {}); // el fallo queda en `error`
      }}
    >
      <input name="code" autoComplete="one-time-code" />
      {error && <p>{error.message}</p>}
      <button>Entrar</button>
      <button type="button" onClick={cancelMfa}>Volver</button>
    </form>
  );
}
```

- `EnrollForm` llama `enrollMfa()`, dibuja el QR y termina con `confirmMfa(code)`. Llama `enrollMfa()`
  desde un botón, no desde un efecto: cada llamada cambia el secreto.
- Pon `recoveryCodes` primero, como arriba. Al confirmar ya hay sesión, y sin eso la pantalla de los
  códigos desaparece antes de que alguien los lea.
- Si el reto vence (401), `mfaChallenge` vuelve a `null` y tu app regresa a la contraseña.
- El reto vive en memoria: una recarga vuelve a la contraseña. Con el middleware de
  [Next](#ssr--nextjs), muestra el código en la misma ruta del login: hasta terminar no hay cookie marcadora.
- La pantalla de seguridad de quien ya entró usa el cliente: `auth.getMfaStatus()`, `auth.enrollMfa({ password })`.

### En tu backend

Para una acción delicada, pide que la sesión haya usado el segundo factor:

```ts
try {
  const claims = await gw.verifyToken(token, { requireMfa: true });
} catch (err) {
  const needsMfa = (err as { claim?: string }).claim === "amr"; // token válido, falta el factor
  return new Response(null, { status: needsMfa ? 403 : 401 });
}
```

Un token sin `amr` se rechaza. Responde 403 y no 401: ante un 401, `createFetch()` renueva el token y
reintenta, y eso no agrega el factor. Para otra audiencia, `{ audience: "<APP_ID>", requireMfa: true }`.

## Código por correo cuando la entrada es rara

Una app puede pedirle al Core que confirme las entradas que no parecen del dueño: otro dispositivo, otro país, un viaje imposible.
Viene apagado, y lo enciende un admin de plataforma en el panel. Cuando pasa, `login()` lanza `EmailCodeRequiredError`: la contraseña
era correcta, salió un código de seis dígitos al correo del dueño y no se guardó ninguna sesión.

```ts
import { EmailCodeRequiredError } from "@gateward/sdk";

try {
  await auth.login(email, password);
} catch (err) {
  if (!(err instanceof EmailCodeRequiredError)) throw err;
  const code = await askForTheCode(); // tu pantalla: "Te mandamos un código a tu correo"
  await auth.confirmLogin(err.confirmToken, code);
}
```

- **Maneja el error antes de encenderlo en el panel.** Sin eso, la persona ve un 403 y no puede entrar.
- Los `status` de `confirmLogin` dicen lo mismo que los de `verifyMfa`: 400 código equivocado, 401 venció, 429 espera. Para otro código, vuelve a
  llamar `login()`; son 5 por hora.
- Si la app además exige segundo factor, `confirmLogin` lanza `MfaRequiredError` y sigues con ese paso.
- En React, el reto queda en `emailCodeChallenge`. Muestra el formulario mientras no sea `null`, llama `confirmLogin(code)` y usa `cancelMfa()` para volver
  a la contraseña. Un código equivocado queda en `error`.
- **Si tu app comparte identity pool con una que lo encendió**, también te toca con la gente que está en las dos: con `mfa_policy: "required"`, tu `login()` puede pedir el código
  antes de configurar el segundo factor. Y desde una entrada rara sin confirmar, `changeEmail()` y `enrollMfa()` responden 403.

## Cuando la app pide una contraseña más fuerte

La contraseña es de la cuenta y sirve en todas las apps de un identity pool. Si alguien llega a la tuya con una que no cumple tus reglas,
`login()` lanza un `GatewardError` con `needsNewPassword`: la contraseña era correcta y ya salió un código a su correo.

```ts
try {
  await auth.login(email, password);
} catch (err) {
  if (!(err instanceof GatewardError && err.needsNewPassword)) throw err;
  const { code, password: stronger } = await askForANewOne(); // tu pantalla
  await auth.resetPassword(code, stronger);
  await auth.login(email, stronger);
}
```

Pasa solo en apps que comparten su pool con otra de reglas más débiles. Pide el Core 0.16.0.

## Roles de app (miembros)

`membership_role` es el rol propio de Gateward: `member` o `app_admin`. Se
gestiona desde el backend de la app con su API key (scope `app:user_manage`),
sin pedir prestado un token de platform admin:

```ts
const { members, total } = await gw.listMembers(APP_ID, { limit: 50 });
await gw.setMemberRole(APP_ID, userId, "app_admin");
```

Un usuario `app_admin` puede hacer lo mismo desde el browser:
`auth.listMembers()` / `auth.setMemberRole(userId, role)`, siempre acotado a su
propia app.

Tres cosas que muerden:

- **Bootstrap.** El primer `app_admin` lo promueve un platform admin: dentro de
  la app todavía no hay nadie con `app:user_manage`. Es huevo-gallina inevitable.
- **Desfase de scopes.** Los scopes se re-derivan en `/v1/auth/refresh`, así que
  un recién promovido conserva los viejos hasta 15 min. Si cambias **tu propio**
  rol, `auth.setMemberRole()` fuerza el refresh por ti. Si lo cambia otro, el
  usuario ve el cambio en su próximo refresh.
- **409 al degradar al último admin.** Un `app_admin` no puede dejar la app sin
  administradores; solo un platform admin puede. El SDK propaga el 409.

Cruzar a otra app del mismo ecosistema es **403**, en lectura y escritura.

## Server-to-server (API key)

```ts
import { GatewardServer } from "@gateward/sdk/server";

const gw = new GatewardServer({
  baseUrl: "https://gateward-api.iteris.tech",
  apiKey: process.env.GATEWARD_API_KEY!, // scope events:write / events:read_app
  appId: "<APP_ID>", // audiencia que verifyToken exige
  issuer: "https://gateward-api.iteris.tech",
});

// sendEvent — el event_type debe estar namespaced (contener un ".").
await gw.sendEvent({
  eventType: "app.checkout.completed",
  userId: "<USER_ID>", // opcional; debe pertenecer al pool de la key
  metadata: { amount: 42 },
});

const events = await gw.listEvents({ eventType: "app.checkout.completed", limit: 20 });

// Entradas, altas y rechazos de tu app por día (scope events:read_app).
const { days, active_users } = await gw.getMetrics("<APP_ID>", { days: 30, timezone: "America/Mexico_City" });

// Per-app user metadata (scopes users:read_app / users:write_app).
await gw.updateUserMetadata("<USER_ID>", { tier: "gold" }); // shallow-merge
const meta = await gw.getUserMetadata("<USER_ID>");

// Verificación local del access token (ES256, sin llamar al Core).
// Solo acepta tokens emitidos para tu appId.
const claims = await gw.verifyToken(userAccessToken);
// Otra audiencia: "gateward:platform" para tokens de admin, o una lista si atiendes varias apps.
const any = await gw.verifyToken(userAccessToken, ["<APP_A>", "<APP_B>"]);
```

Sin `appId` ni audiencia, `verifyToken` lanza: aceptaría tokens de cualquier app del Core. `issuer`
es opcional y no se deduce de `baseUrl`; pásalo si conoces el `JWT_ISSUER` de tu Core.

La verificación descarga el JWKS (`/.well-known/jwks.json`) y lo cachea 1 h, igual que el
`Cache-Control` del Core. Un `kid` desconocido (rotación de claves) lo vuelve a pedir, como mucho
una vez cada 30 s. Si el Core no responde, sigue con las últimas llaves hasta 24 h. `verify` cambia esos tiempos o de dónde salen las llaves:
`new GatewardServer({ …, verify: { jwksUrl, cacheMaxAgeSec: 600 } })`. Detalle en
[`docs/ARCHITECTURE/VERIFY.md`](./docs/ARCHITECTURE/VERIFY.md).

Los ids que pasas a los métodos se codifican en la ruta; uno vacío, `"."` y `".."` lanzan.

La API key viaja en cada petición, así que `baseUrl` tiene que ser `https`, salvo en `localhost`. Si tu backend llega al Core por una red
privada sin TLS (dos contenedores en el mismo servidor), dilo con `allowHttp: true`. Una redirección no se sigue: la key acabaría en otro host.
El SDK lanza un `GatewardError` con el 3xx.

## Admin / control-plane

Las operaciones de platform_admin (ecosystems, usuarios, api keys, todos los eventos) **no
están en este SDK** — son del dashboard admin. Se construyen extendiendo el primitivo
`AuthSession` que este paquete exporta (trae el ciclo de tokens: refresh automático
single-flight, reintento 401, storage) y llamando `authedRequest(method, path, opts)`, que acepta un
`signal` para cancelar.
Ver el módulo `src/lib/gateward/` del repo `gateward-dashboard`.

> El browser hablando cross-origin con el Core necesita CORS: configura
> `CORS_ALLOWED_ORIGINS` en el Core (HARDEN-001) con el origen del dashboard.

## Errores y observabilidad

Toda respuesta no-2xx (o fallo de red) lanza `GatewardError` con `.status` y `.body`,
más los helpers `.isUnauthorized` / `.isForbidden` / `.isRateLimited`. `.code` distingue errores con el mismo status: `wrong_password` es un 401
que no cierra la sesión. Tres subclases tienen su sección: `MfaRequiredError`
([Segundo factor](#segundo-factor-mfa)), `EmailCodeRequiredError` ([Código por correo](#código-por-correo-cuando-la-entrada-es-rara)) y `CaptchaRequiredError` ([Reto contra bots](#reto-contra-bots-captcha)).

Para logging/metrics, pasá `hooks` a cualquier cliente. Ni los hooks ni los errores ven el token de una baja: `path` dice
`/v1/lists/unsubscribe/:token`.

```ts
new GatewardServer({
  baseUrl,
  hooks: {
    onRequest: ({ method, path }) => log.debug(`${method} ${path}`),
    onError: ({ path, error }) => metrics.inc("gateward.error", { path, status: error.status }),
  },
});
```

## Retry automático (opcional)

Pasá `retry` a cualquier cliente (`true` para defaults, u objeto para tunear). Es
**idempotency-aware**:

```ts
new GatewardServer({ baseUrl, apiKey, retry: true });
new GatewardAuth({ baseUrl, appId, retry: { maxRetries: 3, baseDelayMs: 200 } });
```

- **429** → reintenta en cualquier método (el server rechazó antes de procesar), respetando `Retry-After`. Si pide esperar más que `maxDelayMs` (2 s), no reintenta: solo gastaría el límite. Con el Core 0.5.0, `error.body.retry_after` trae los segundos.
- **Error de red / 502·503·504** → reintenta **solo** en métodos idempotentes (GET/HEAD/OPTIONS/DELETE/PUT). **Nunca** POST/PATCH — podrían re-ejecutarse (ej. un `sendEvent` duplicado).
- Backoff exponencial con jitter, cortable por `AbortSignal`. Desactivado por default.

Cada intento tiene un límite: 30 s en `GatewardAuth` y 65 s en `GatewardServer`. Se cambia con `timeoutMs`, y `0` lo quita. Al vencer cuenta como error de red: `GatewardError` con `status: 0`, o un reintento si toca.
El refresh de la sesión se vuelve a pedir una vez aunque no actives `retry`: el Core repite la misma respuesta durante 30 s.

## Ambientes y config de la app

`getAppConfig()` lee `GET /v1/apps/current` — público, resuelto por el
`X-Gateward-App-Id`, cacheado. Trae `environment`, `identity_mode`,
`require_email_verification` y `password_policy`.

**No hay un "modo test" en el SDK**, y es a propósito: un flag que no cambia el
comportamiento del server daría falsa sensación de aislamiento. El aislamiento
real es de datos — un identity pool propio y un app con `environment: "test"`,
en el mismo Core.

Lo que el SDK sí hace es **negarse a arrancar contra el ambiente equivocado**:

```ts
const auth = new GatewardAuth({ baseUrl, appId, expectEnvironment: "test" });
await auth.ready(); // tira EnvironmentMismatchError si el app es production
```

Con `expectEnvironment` puesto, `login()` y `register()` verifican antes de
crear nada — un build de QA apuntado a producción falla **antes** del primer
usuario real, no después. Sin la opción, el SDK no pide la config y no cuesta
un request extra.

`validatePassword(pw)` compara contra la política real de esa app y devuelve
las reglas que fallan, sin round-trip. Es pre-chequeo de UX: el Core aplica las
mismas reglas y manda.

> Si el browser corre en un origin que no está en la allowlist del app, este
> endpoint responde **403** como el resto. En desarrollo, registra el puerto
> local o vas a ver un 403 que parece un bug del SDK.

### Qué Core usa cada ambiente

Dos instancias del Core, con bases de datos separadas:

| Ambiente | Core (`baseUrl`) | `environment` del app | `expectEnvironment` |
|---|---|---|---|
| Local, pruebas y staging | El de staging: pídelo a quien administra tu Gateward | `development`, `test` o `staging` | `["development", "test", "staging"]` |
| Producción | `https://gateward-api.iteris.tech` | `production` | `"production"` |

Tu app en local no monta su propio Core: apunta al de stg, así todos prueban sobre los
mismos registros. Producción nunca se mezcla con eso. Solo quien cambia este SDK, o corre el demo, levanta un
Core en su máquina: [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md#contra-un-core-real).

- Cada app se registra en el Core de su ambiente. Un `appId` de stg no existe en
  producción y al revés.
- `baseUrl` y `appId` salen de variables de entorno por ambiente, nunca fijos
  en el código.
- Un build de producción pasa `expectEnvironment: "production"`; uno de local o
  stg pasa la lista de arriba. Así ninguno puede apuntar al otro Core sin que
  el SDK falle.
- Si la app corre en el navegador en `http://localhost:PUERTO`, ese origen va en
  `allowed_origins` del app. Tarda hasta 30 segundos en aplicar y no pide reiniciar
  el Core. Desde servidor no hace falta.
- Stg es compartida: sin datos reales de clientes. Usuarios de prueba con
  prefijo, por ejemplo `test+nombre@`.

## Política de password y alta

> Un app también puede registrar por invitación o con lista de espera: ver
> [Acceso controlado](#acceso-controlado-lista-de-espera-listas-y-formularios).

Cada app define su propia política (`password_policy` en el `AppResponse`), así
que el Core rechaza con mensajes específicos — `password must contain digits
only`, `...at least one uppercase letter`, `...at most 4 characters` — en vez
del viejo "mínimo 8" genérico. Renderiza el mensaje del server, no uno propio:

```ts
try {
  await auth.register(email, password);
} catch (err) {
  if (err instanceof GatewardError && err.status === 400) {
    setError(String((err.body as { error?: string })?.error ?? err.message));
  }
}
```

Si la app corre con `require_email_verification: false`, `register()` recibe el
par de tokens, lo persiste y emite `signed_in` — el usuario queda logueado sin
pasar por el correo. Con la verificación activa no hay sesión hasta que el
email esté confirmado. **No asumas ninguno de los dos**: mira `isAuthenticated`
(o `status` en React) después del registro.

**Quien ya tiene cuenta en otra app del mismo pool** (Core 0.11.0) recibe la misma respuesta y un correo con un código. Tu
página de verificación lo pasa a `verifyEmail(token)`, sin contraseña, y eso agrega tu app a su cuenta. Entra con la
contraseña que ya tenía, no con la que acaba de escribir: ofrécele «olvidé mi contraseña» junto al login. Si nunca probó su
correo, le llega un código para `resetPassword`.

## Email y baja de cuenta

```ts
await auth.changeEmail("nueva@app.com", password); // 202: manda confirmación
await auth.verifyEmailChange(token, password);     // confirma → es un logout
await auth.deleteAccount(password);                // baja de ESTA app
```

Tres cosas que conviene reflejar en la UI:

- **`changeEmail` no dice si la dirección ya está ocupada.** Responde igual que
  si estuviera libre (anti-enumeración), así que un typo que cae en el correo de
  otro se ve como éxito. Dile al usuario que el cambio solo aplica cuando
  confirme **desde esa bandeja**.
- **Confirmar el cambio revoca todas las sesiones del pool.** El SDK lo trata
  como logout y limpia la sesión local: manda al usuario a login con el email
  nuevo.
- **`deleteAccount` es por app.** Darse de baja de una no lo borra de las otras
  del ecosistema; la identidad se anonimiza recién cuando no le queda ninguna
  membership. Responde 409 a quien es el único `app_admin` de la app, que antes
  tiene que nombrar a otra persona, y 403 a una cuenta bloqueada.

Las tres piden el password si la cuenta tiene uno — un access token robado no
alcanza para una acción irreversible. Por eso mismo el SDK **no reintenta** un
401 en estos endpoints: ahí un 401 también significa "password incorrecto", y
reintentar gastaría un refresh y repetiría el intento contra el rate limit sin
poder distinguir los dos casos.

## Recuperación de cuenta

`GatewardAuth` también expone: `forgotPassword(email)`, `resetPassword(token, newPassword)`,
`verifyEmail(token, password)`, `resendVerificationEmail(email)`.

Los códigos miden 43 caracteres y distinguen mayúsculas: son para pegar o para ir en un enlace, no para teclear.

`verifyEmail` lleva la contraseña de la cuenta (Core 0.18.0), así que tu página de verificación la pide si ya no la tiene. Un 401
`wrong_password` dice que otra persona registró antes ese correo: ofrece `forgotPassword()`, que le deja poner la suya. El código no se gasta.

```ts
try {
  await auth.verifyEmail(code, password);
  await auth.login(email, password);
} catch (err) {
  if (err instanceof GatewardError && err.code === "wrong_password") await auth.forgotPassword(email);
}
```

## Reto contra bots (captcha)

Pide el Core 0.9.0. Si tu app tiene encendido el reto de Turnstile, el Core contesta 403 `captcha_required` en los puntos que
elegiste. Di dónde dibujarlo y el SDK hace el resto: lo muestra solo cuando hace falta y repite la petición con el token.

```ts
import { GatewardAuth, turnstile } from "@gateward/sdk";

const auth = new GatewardAuth({
  baseUrl,
  appId,
  onCaptcha: turnstile("#captcha", { theme: "auto" }), // un <div id="captcha"></div> en el formulario
});
await auth.login(email, password); // tras unos intentos fallidos aparece el widget y sigue solo
```

- Vale para `register`, `login`, `forgotPassword`, `submitForm`, `subscribeToList` y `joinWaitlist`, también desde React con
  `<GatewardProvider config={config}>`.
- Tu Content-Security-Policy debe permitir `https://challenges.cloudflare.com` en `script-src` y `frame-src`. Si ya cargas tú el
  script de Turnstile, con un nonce por ejemplo, el SDK usa ese.
- `onCaptcha` puede ser tuyo: una función que recibe `{ provider, site_key, rejected }` y devuelve el token. Si falla, la llamada
  falla con ese error.
- Para dibujarlo junto con el formulario, `getAppConfig()` trae `captcha` con la llave pública y lo que protege. Pasa el token como
  `captchaToken` en las opciones de la llamada. Cada token sirve una vez.
- Sin `onCaptcha`, la llamada lanza `CaptchaRequiredError`, con `.captcha`.

## Acceso controlado, lista de espera, listas y formularios

Todo esto es **headless**: el SDK mueve datos y devuelve estados; tu app dibuja sus pantallas.
La configuración (campos de un formulario, qué pasa al enviarlo, plantillas de correo) vive en
Gateward y se edita por el dashboard o por el cliente de servidor. Diseño completo en el
[doc del Core](https://github.com/Iteristech/gateward-core/blob/main/docs/FEATURES/ACCESS_AND_NOTIFICATIONS.md).

### Qué pantalla mostrar

`getAppConfig()` trae `registration_mode`:

| Modo | Quién crea cuenta | Qué mostrar |
|---|---|---|
| `open` | Cualquiera (default) | Registro normal |
| `invite_only` | Solo con una invitación | Registro con código, y opcionalmente la lista de espera |
| `waitlist` | Solo quien fue liberado de la lista | Formulario de lista de espera |
| `closed` | Nadie | Aviso de registro cerrado |

```ts
const { registration_mode } = await auth.getAppConfig();

// Con una invitación: el correo cuenta como verificado y entra con sesión.
await auth.register(email, password, { inviteToken: code });

// Sin ella, en una app con lista de espera: responde igual exista o no la dirección.
await auth.joinWaitlist(email, { metadata: { ref: "tw" }, consentSource: "landing" });
await auth.confirmWaitlist(codeFromEmail); // doble confirmación
```

Un registro sin código en `invite_only` o `waitlist` responde `403` con
`registration requires an invitation` o `registration is by waitlist`; un código inválido,
vencido, usado o de otro correo responde siempre `400 invalid or expired invitation`.

### Listas de correo

```ts
// Sin cuenta; en una lista de doble confirmación la persona confirma desde su correo.
await auth.subscribeToList("novedades", email, { consentVersion: "2026-10" });
await auth.confirmSubscription(codeFromEmail);
await auth.unsubscribeFromList(tokenFromBroadcast); // un clic, sin login

// Con sesión: preferencias del usuario (una cuenta verificada no necesita confirmar).
const lists = await auth.listSubscriptions(); // subscribed | pending | unsubscribed | none
await auth.setSubscription("novedades", true);
```

Las preferencias piden el correo verificado: sin eso, desde el Core 0.13.0, `listSubscriptions` dice `none` en todas y
`setSubscription` da 400.

Desde tu backend, `broadcast` escribe a listas de hasta 5000 personas. Una más larga va por partes (Core 0.13.0):

```ts
let after = saved; // guarda `next` tras cada parte: empezar de nuevo escribe dos veces a los primeros
do {
  const part = await gw.broadcastSlice(appId, "novedades", { subject, text, limit: 5000, after });
  after = part.next ?? undefined;
} while (after);
```

### Formularios de contacto

```ts
const form = await auth.getForm("contacto"); // campos para que dibujes el formulario
try {
  await auth.submitForm(
    "contacto",
    { email, message },
    { honeypot, startedAt }, // antispam opcional: campo trampa y hora en que se mostró
  );
} catch (e) {
  if (e instanceof GatewardError && e.fieldErrors) {
    // { email: "not a valid email address", message: "required" } — todos a la vez
  }
}
```

`submitForm` va con la sesión si la hay (los formularios `authenticated` la exigen); pasá
`anonymous: true` para enviarlo sin ella. Un envío que el antispam retiene recibe la misma
respuesta que uno bueno.

### Hooks de React

Con `@gateward/sdk/react` (dentro de `<GatewardProvider>`), guardan el estado de la petición y no
devuelven JSX. Cada acción resuelve `true` o `false` en lugar de lanzar:

```tsx
const { join, status, error } = useWaitlist();
const { subscribe } = useSubscription("novedades");
const { lists, set } = useSubscriptions();          // preferencias del usuario con sesión
const { form, submit, fieldErrors, loading } = useForm("contacto");

if (await submit({ email, message })) showThanks();  // fieldErrors nombra todos los campos
```

`status` es `idle | pending | done | error`; `useForm` carga la definición y manda por ti la hora
a la que se mostró el formulario.

### Desde tu backend (API key)

`GatewardServer` suma, con el scope que corresponde en la key y solo sobre su propia app:

| Scope | Métodos |
|---|---|
| `accounts:moderate` | `findAccounts`, `getAccount`, `blockAccount`, `unblockAccount`, `getAccountHistory` |
| `invitations:write` | `createInvitations`, `listInvitations`, `revokeInvitation`, `resendInvitation` |
| `waitlist:manage` | `listWaitlist`, `waitlistStats`, `getWaitlistEntry`, `confirmWaitlistEntry`, `exportWaitlist`, `releaseWaitlist`, `deleteWaitlistEntry` |
| `notifications:send` | `sendNotification`, `listNotifications`, `getNotification`, `listTemplates`, `putTemplate`, `deleteTemplate`, `broadcast`, `broadcastSlice` |
| `lists:manage` | `listMailingLists`, `createMailingList`, `updateMailingList`, `deleteMailingList`, `listSubscribers`, `deleteSubscriber`, `checkSuppression`, `addSuppression`, `removeSuppression` |
| `forms:manage` | `listForms`, `getFormDefinition`, `putForm`, `deleteForm`, `listSubmissions`, `getSubmission`, `updateSubmission`, `deleteSubmission` |

```ts
const gw = new GatewardServer({ baseUrl, apiKey });

await gw.createInvitations(appId, [{ email: "ana@app.com", role: "app_admin" }]);
await gw.releaseWaitlist(appId, { count: 50 }); // por orden de llegada; crea invitaciones

// Alguien hace mal uso de su cuenta: fuera de todas las apps del pool, con sus sesiones cerradas (Core 0.15.0).
await gw.blockAccount(userId, { cause: "abuse", reason: "vende cuentas" }); // suspicious | compromised | abuse | other
await gw.unblockAccount(userId, "fue un error");
const history = await gw.getAccountHistory(userId); // cuándo, por qué y quién

// Lista de espera con el correo en otro servicio (app con `waitlist_confirm_email` en false):
const changed = await gw.listWaitlist(appId, { updatedSince: lastSync }); // inclusivo: deduplica por id y updated_at
const entry = await gw.getWaitlistEntry(appId, entryIdFromWebhook);       // los eventos traen entry_id, no el correo
await gw.confirmWaitlistEntry(appId, entry.id);                          // tras el opt-in del otro servicio
const csv = await gw.exportWaitlist(appId, "confirmed");                 // texto CSV

const { id } = await gw.sendNotification(appId, { to, template: "reporte_listo", variables: { name } });
const sent = await gw.getNotification(appId, id); // pending | sent | failed

await gw.putForm(appId, "contacto", {
  name: "Contacto",
  fields: [
    { name: "email", type: "email", required: true },
    { name: "message", type: "textarea", required: true },
  ],
  actions: [{ type: "notify_team", to: ["equipo@app.com"] }],
});
```

Una plantilla con nombre de tipo de autenticación (`verification`, `password_reset`,
`email_change`, `invitation`, `app_join`, `waitlist_confirm`, `list_confirm`) reemplaza el texto de ese
correo y debe llevar `{{token}}`; cualquier otro nombre se envía por nombre.

## Migrar una app existente

Guía por patrón de auth (Convex singleton, NextAuth, zustand+axios, JWT propio,
gating SSR) con el diff mínimo de cada uno, migración de usuarios y
bloqueadores conocidos: [`docs/GUIDES/MIGRATION.md`](./docs/GUIDES/MIGRATION.md).

## Decisiones de diseño

El *por qué* detrás del ciclo de sesión (eventos, cache de `getUser`, alcance
del token en `createFetch`, cookie marcadora, sync entre pestañas) está en
[`docs/ARCHITECTURE/SESSION.md`](./docs/ARCHITECTURE/SESSION.md); el de la verificación de
tokens, en [`docs/ARCHITECTURE/VERIFY.md`](./docs/ARCHITECTURE/VERIFY.md).

## Regenerar tipos desde el contrato

Los tipos en `src/generated/api.ts` se derivan del contrato real. Para regenerarlos
contra el Core local:

```bash
pnpm gen:contract   # corre el bin dump_openapi del Core → openapi.json → gen:types
# o, si ya tienes openapi.json:
pnpm gen:types
```

## Scripts

| Script | Qué hace |
|---|---|
| `pnpm build` | Bundle ESM+CJS+d.ts con tsup (`index`, `server`, `react`, `next`) |
| `pnpm test` | Suite vitest |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm gen:types` | `openapi.json` → `src/generated/api.ts` |
| `pnpm gen:contract` | Dumpea el contrato del Core y regenera tipos |

## Notas del contrato (validadas en vivo 2026-07-08)

- `POST /v1/admin/api-keys` devuelve el campo **`key`** (no `api_key`), una sola vez.
- `POST /v1/auth/logout` requiere **`Authorization: Bearer <access>`** (no el refresh en body).
- Endpoints con `AppContext` requieren el header **`X-Gateward-App-Id`**.
- `POST /v1/events` (sendEvent) exige scope `events:write` y `event_type` namespaced.

## Cómo se trabaja

Rama por cambio, PR a `main` con squash-merge; `main` no despliega. Se promueve con PR
`main` a `stg` y luego a `prod`, siempre con merge commit. CI corre en Strongback
(`[self-hosted, sbk-small]`; los PRs de forks usan `ubuntu-latest`), sin caches y con
`timeout-minutes` y `concurrency` en cada workflow. Un PR no se mergea en rojo.

## Documentación

Estructura declarada en [`.doctos.yml`](./.doctos.yml), índice en [docs/README.md](./docs/README.md).
El contrato `openapi.json` se regenera con `pnpm gen:contract` (necesita `../gateward-core`
clonado al lado; no necesita un Core corriendo).
