# Sesión: decisiones de diseño

Por qué el ciclo de sesión del SDK está armado así. La guía de uso está en el
[README](../../README.md); esto es el rationale que no cabe en un comentario.

Las decisiones salieron de auditar cómo resuelven login varias aplicaciones
reales antes de diseñar el SDK.

---

## `session_expired` separado de `signed_out`

`AuthSession` emite cuatro eventos: `signed_in`, `token_refreshed`,
`signed_out`, `session_expired`.

Los dos últimos podrían haber sido uno solo. No lo son porque las apps
reaccionan distinto:

- `signed_out` — el usuario pidió irse. Va al home, con calma.
- `session_expired` — el server tiró la sesión bajo los pies de la app (refresh
  token muerto o rotado). Hay que sacar al usuario de donde está, ya.

Antes de esto, un refresh token muerto limpiaba el storage **en silencio** y la
app seguía pintando una shell autenticada sobre una sesión que ya no existía.
Más de una app auditada había tenido que armarse su propio bus de forced-logout
justo para tapar eso.

Un fallo de refresh que **no** sea 401 no emite nada: la sesión puede seguir
siendo válida y no hay razón para tirarla por un 500 o un blip de red.

Un listener que tira error queda aislado, mismo criterio que los `hooks` de
observabilidad: instrumentar no puede romper el pipeline de tokens.

## Cache de `getUser()`

La identidad es estable mientras dure la sesión, así que `/v1/auth/me` se
cachea y las llamadas concurrentes comparten un solo request.

La invalidación no es simétrica a propósito:

| Evento | Cache |
|---|---|
| `signed_in` | se tira — puede ser **otro** usuario |
| `token_refreshed` | se conserva — mismo usuario, tokens nuevos |
| `signed_out` / `session_expired` | se tira |

## Claims sin verificar

`getClaims()` decodifica el access token sin round-trip y **sin verificar la
firma**. Es deliberado: el token sale del storage de este mismo cliente, así que
verificarlo contra el JWKS no prueba nada que no sepamos ya.

Sirve como pista de UI. Un backend que **recibe** un token de afuera lo verifica
con `GatewardServer.verifyToken`, que sí valida ES256 contra el JWKS.

## `createFetch()` y el alcance del token

`authedRequest()` solo pega contra el Core. Las apps también necesitan el token
en llamadas a **su propio** backend, y todas las auditadas habían escrito el
mismo interceptor a mano: middleware de openapi-fetch, interceptor de axios, o
pasar el token a mano en cada llamada.

Tres decisiones:

1. **Sin sesión pasa sin firmar, no tira.** Los endpoints públicos siguen
   andando y tu API responde su propio 401. Solo un 401 de `getAccessToken` se
   trata así — un fallo de red o un 5xx durante el refresh sí propaga, porque
   eso no significa "no estoy logueado".
2. **Si el refresh falla, se devuelve el 401 original de tu API.** Enmascararlo
   con el error del refresh esconde por qué falló la llamada de verdad.
3. **`origins` acota a qué hosts se manda el token.** Sin lista se firma todo lo
   que pase por ese `fetch`. Correcto si se lo das a un solo cliente de API;
   peligroso como reemplazo global de `fetch`, donde estarías mandando tu access
   token a terceros.

Un `Request` como input se clona antes de firmar, para que el reintento pueda
reproducir su body — `openapi-fetch` llama `fetch(request)`, no
`fetch(url, init)`.

## Cookie marcadora para SSR

Los tokens viven en Web Storage, que el server nunca ve. Sin ayuda, un framework
SSR no distingue un request logueado de uno que no, y toda ruta protegida
renderiza una shell que redirige desde el cliente. Varias apps Next auditadas ya
se habían inventado una cookie marcadora propia para esto.

`withSessionMarker()` mantiene una cookie **no secreta** pegada al ciclo de
tokens: se escribe en cada `set`, se borra en cada `clear`. Una sesión expirada
limpia su propio marcador sin que la app haga nada.

> **No es autenticación.** Es una optimización de render: decide si el server se
> molesta en pintar el layout autenticado. La cookie es falsificable y no
> contiene credencial, así que falsificarla solo consigue una shell vacía — toda
> llamada a datos sigue necesitando un token real y responde 401 sin él.

Detalles que muerden, cada uno con test:

- `clear()` escribe el nombre con valor vacío. Leer eso como "logueado" dejaría
  a un usuario deslogueado varado en una shell que no puede cargar nada.
- Los prefijos de `protect` matchean por segmento: `/dashboard` protege
  `/dashboard/x` pero nunca `/dashboard-public`.
- El `?next=` es path+query, jamás una URL absoluta, o la pantalla de login se
  vuelve un open redirect. Las barras iniciales se colapsan: `//evil.com/x` es una ruta en
  el server y otro sitio al navegar. Quien lo lee usa `safeNext()`, porque el enlace lo pudo
  escribir otro.
- `loginPath` nunca se protege, o `protect: ["/"]` redirige el login a sí mismo.
- Una cookie que sobrevive a sus tokens (el usuario vació el storage) hace bucle: el
  middleware manda `/login` al home, y el home sin sesión vuelve a `/login`. Por eso leer un
  storage vacío la borra.

`@gateward/sdk/next` no importa nada de `next`: habla solo `Request`/`Response`
estándar, así que el mismo helper sirve en Remix, SvelteKit o Hono. Se llama
`/next` porque es donde la gente lo va a buscar.

## Sync entre pestañas

`TokenStorage` tiene un `subscribe` opcional. `createWebStorage()` lo implementa
con el evento `storage` del browser, que dispara **solo en las otras pestañas** —
no hay auto-eco que filtrar.

El mapeo a eventos de sesión usa `oldValue`/`newValue` del evento:

| Transición | Evento |
|---|---|
| algo → nada | `signed_out` |
| nada → algo | `signed_in` |
| `sub` distinto | `signed_in` |
| refresh token distinto, mismo `sub` | `token_refreshed` |
| mismo par reescrito | nada |

Distinguir el refresh del login importa: si un refresh de otra pestaña emitiera
`signed_in`, cada pestaña abierta re-consultaría `/v1/auth/me` cada 15 minutos
sin necesidad.

Está prendido por default (`syncTabs: false` para apagarlo). Un logout que no se
propaga es una sorpresa desagradable, no una optimización opcional.

`withSessionMarker()` reenvía el `subscribe` del storage que envuelve — sin eso,
envolverlo desactivaría el sync en silencio, y las dos cosas están pensadas para
usarse juntas.

`<GatewardProvider config>` empieza a seguir a las otras pestañas en un efecto, no al construir el cliente:
React puede descartar un render, y el oyente de ese cliente se quedaría en `window`. Por eso existe `watchTabs()`,
que también lo vuelve a poner después de `dispose()` (StrictMode desmonta y monta una vez de más).

## Un refresh a la vez entre pestañas

El refresh token es de un solo uso: si el Core ve uno ya rotado, marca la sesión como
comprometida. El single-flight de `AuthSession` solo cubre un cliente, y varias pestañas
restauradas tras 15 minutos mandan el mismo token a la vez.

`src/core/tab-lock.ts` toma un `navigator.locks` con el `lockName` del storage. Quien espera
relee el par al entrar: si otra pestaña ya rotó, usa ese y no refresca. `createWebStorage()`
define el nombre; `MemoryStorage` no lo necesita porque nadie más ve su par.

Lo que el lock no cubre:

- **Sin Web Locks** (`http://` sin localhost, navegadores viejos) no hay exclusión. Tras un
  401 se esperan 500 ms y se relee el storage: si otra pestaña guardó un par nuevo, ese es el
  bueno y la sesión no se borra. El Core sí pudo ver el token repetido.
- **Una pestaña que no suelta el lock** (petición colgada) no bloquea a las demás: a los 10 s
  siguen sin él.
- **La respuesta perdida de un refresh** (la red se corta, vence `timeoutMs`, o contesta 502, 503 o 504): el Core pudo
  rotar y el par nuevo existe solo allá. Durante 30 s repite esa misma respuesta, así que el SDK la pide otra vez, una
  sola, y solo si nadie cambió el par guardado: si otra pestaña ya renovó, usa ese. Si tampoco llega, el par viejo se queda guardado y sirve hasta que pasen esos 30 s; después, usarlo cierra la sesión.

- **Un storage que no acepta el par nuevo** (lleno o bloqueado): el Core ya gastó el viejo, así que el nuevo vive en memoria y
  se guarda en el siguiente refresh que se pueda. Recargar la página antes de eso sí pierde la sesión. Un login que no se puede
  guardar falla a la vista.

Cada intento del refresh espera 20 s como mucho, para que el segundo entre en esos 30 s.

El par se relee también antes de guardar. Si la sesión se cerró mientras el refresh estaba en
vuelo, la respuesta se descarta: guardarla resucitaría la sesión. Y un reintento tras 401 se
cancela si el `sub` guardado cambió, para no mandar la petición de un usuario con el token de otro.

## `logout()` revoca con un token vigente

`POST /v1/auth/logout` exige un access token válido, así que tras 15 minutos sin uso mandar el
guardado daba 401 y la sesión seguía activa en el Core. Ahora pasa por `authedRequest`, que
refresca primero.

La sesión local se cierra siempre. Un fallo se reporta por `onRevokeError` en vez de lanzar:
quien hace `await auth.logout()` y navega no debe quedarse a medias por un 503. Si el Core
rechaza el refresh no hay nada que reportar, porque la sesión ya había terminado, y tampoco se
emite `session_expired`: el usuario pidió salir.

## Segundo factor

`login()` lanza `MfaRequiredError` en vez de devolver un resultado distinto. Quien ya integra espera un
`TokenSet` o un error, y así una app que no conoce el factor falla a la vista en lugar de seguir sin sesión.

- **Los métodos viven en `AuthSession`**, no en `GatewardAuth`: el login de un cliente propio (un panel
  de administración) también puede pedir el factor. `HttpClient` crea el error, así que sirve para cualquier endpoint.
- **`verifyMfa` y `confirmMfa` guardan los tokens con `persist()`**, igual que `login()`: mismo storage,
  misma cookie marcadora, mismo `signed_in`.
- **`mfaToken` no es un campo enumerable del error, ni está en `body`.** Con `enrolled: false` alcanza
  para activar el factor y entrar, y los reportes de errores suelen volcar los campos.
- **`confirmMfa` con sesión renueva el token**, porque `amr` solo cambia al refrescar. Si esa renovación
  falla se ignora: los códigos de recuperación no se vuelven a mostrar y perderlos es peor.

`EmailCodeRequiredError` y `confirmLogin` siguen las mismas reglas: el error lo crea `HttpClient`, `confirmToken` no es enumerable y los
tokens pasan por `persist()`. Son un reto aparte, y no otro valor del primero, porque uno puede venir después del otro: quien confirma el
correo en una app que exige segundo factor recibe `MfaRequiredError` de `confirmLogin`. En React nunca están los dos a la vez.

En React, el reto se quita cuando ya se sabe quién entró, no al recibir los tokens: entre los dos momentos
la app mostraría otra vez la contraseña. `recoveryCodes` vive en el provider porque al confirmar ya hay
sesión y la pantalla de login se desmonta. Sobrevive a `session_expired`, pero no a `signed_out`: quien
sale puede dejarle el equipo a otra persona. Los retos y los errores se quitan en los dos casos.

## Expiración con el reloj del dispositivo

`expiresAt` se calcula al recibir el par, con `expires_in` y el reloj local. El `exp` del token
es hora del server: con el reloj adelantado 15 minutos todo token parecía vencido y cada
llamada refrescaba, hasta chocar con el rate limit del Core.

## Bootstrap del provider de React

`status` arranca en `loading`, no en `unauthenticated`. Tratar "todavía no hay
user" como "deslogueado" hace parpadear la pantalla de login en cada reload
mientras `/v1/auth/me` está en vuelo. Es el mismo `AuthStatus` de tres estados
que las apps auditadas ya modelaban a mano.

Un 401 en el bootstrap es el camino normal de "no hay sesión" y no llena
`error`. Cualquier **otro** fallo (500, red) no dice nada de la sesión: `status` se
queda en `loading` y el motivo va en `sessionError`. Marcarlo `unauthenticated`
mandaba una sesión perfectamente válida a `/login`.

No es un cuarto valor de `AuthStatus` porque rompería los `switch` exhaustivos y los
`Record<AuthStatus, …>` de quien ya integra. `loading` es el valor honesto de los tres:
todavía no se sabe. `refreshUser()` reintenta.

Si ya hay un usuario en pantalla, que falle un `refreshUser()` no lo quita. Que falle la
carga tras un `signed_in` sí: el usuario anterior ya no es el dueño de la sesión. Y solo la
última consulta escribe estado, para que una respuesta tardía no pinte a quien ya salió.

`onSessionExpired` corre solo cuando el server tira la sesión, nunca en un
`logout()` explícito, así que una app que hace hard redirect ahí no navega dos
veces.
