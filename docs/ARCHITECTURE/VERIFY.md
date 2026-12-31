# Verificación de tokens: decisiones de diseño

Por qué `GatewardServer.verifyToken` y `JwtVerifier` se comportan así. El uso está en el
[README](../../README.md#server-to-server-api-key). Código en `src/jwt/`.

---

## La audiencia es obligatoria

Todas las apps de un Core firman con las mismas llaves, así que una firma válida solo dice que el
token salió de ese Core, no para qué app. Sin comprobar `aud`, el token de un usuario de otra app
pasa como bueno.

`verifyToken(token)` usa el `appId` del cliente. Si no hay `appId` ni audiencia, lanza: un error de
configuración visible es mejor que aceptar tokens ajenos. Una cadena vacía cuenta como ausente, que
es lo que deja una variable de entorno sin definir con `?? ""`. Un backend que atiende varias apps
pasa la lista.

## El issuer sigue siendo opcional

No se toma de `baseUrl`. El `iss` sale de `JWT_ISSUER`, que el operador configura aparte: un Core
detrás de un proxy, en local o con una URL interna tiene un `baseUrl` distinto, y suponerlo
rechazaría tokens válidos.

Tampoco cierra un hueco como el de la audiencia. Las llaves se bajan de `baseUrl`, así que un token
que verifica ya fue firmado por ese Core. Pasar `issuer` sirve si dos ambientes comparten llaves, y
se recomienda cuando conoces el valor.

## `requireMfa` falla cerrado

`{ requireMfa: true }` exige `mfa` en `amr`. Un token sin `amr` (de un Core anterior), con la lista vacía
o con algo que no es una lista se rechaza: no saber cómo entró alguien cuenta como que no usó el factor.

El error es el mismo tipo que el de `aud`, con `claim: "amr"`. Así un backend distingue "falta el segundo
factor" (403) de "token inválido" (401). Se comprueba después de la firma y la audiencia, para no decir
nada de un token ajeno.

## Cuándo se pide el JWKS

`JwksCache` (`src/jwt/jwks.ts`) decide. El `kid` de un token lo escribe quien lo manda, así que no
puede costar una petición al Core cada vez.

| Situación | Qué hace |
|---|---|
| Llaves con menos de 1 h | No pide nada |
| Varias verificaciones a la vez sin llaves | Comparten una petición |
| `kid` desconocido | Vuelve a pedir, como mucho cada 30 s; mientras tanto el token se rechaza |
| El Core no responde en 5 s, o falla | Sigue con las últimas llaves hasta 24 h más, y reintenta cada 30 s |
| Falla y nunca hubo llaves | Lanza, y la siguiente verificación lo intenta de nuevo |

**La espera de 30 s no afecta a una rotación normal**: el Core publica la llave nueva al menos 15
minutos antes de firmar con ella.

**Las 24 h son un límite a propósito.** Sin tope, quien pudiera cortar el acceso al JWKS mantendría
viva una llave ya retirada. `staleIfErrorSec: 0` lo desactiva, en `JwtVerifier` o
en `verify` de `GatewardServer`.

## Un id nunca cambia la ruta

Los ids que van en la ruta se codifican (`route` en `src/core/route.ts`): un `userId` que llega de
fuera como `../x` no puede apuntar a otro endpoint con tu API key. Codificar no alcanza para `.` y
`..`, porque el parser de URL los resuelve hasta escritos `%2e%2e`; `HttpClient` rechaza la petición.
