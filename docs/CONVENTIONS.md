# Convenciones

Reglas para escribir y revisar código del SDK. Cómo se corre y se entrega está en [DEVELOPMENT.md](./DEVELOPMENT.md).

## Código

- Archivos de 400 a 500 líneas como tope. El que se acerca se parte por responsabilidad, como `src/core/` o `src/server/`. `src/generated/api.ts`
  es generado y queda fuera.
- Comentarios: de 1 a 3 líneas de por qué; lo largo va a `docs/ARCHITECTURE/`. Código en inglés, docs en español.
- Cada arreglo lleva una prueba que falla sin él.
- `pnpm lint` corre las reglas recomendadas de Biome y un aviso cuenta como error. Una regla que no sirve aquí se apaga en `biome.json`; una
  excepción puntual lleva su motivo en la misma línea.

## API pública

- Lo que exportan `src/index.ts`, `src/server.ts`, `src/react.ts` y `src/next.ts` es la API: cambiarla sigue
  [RELEASING.md](./GUIDES/RELEASING.md) y va al `CHANGELOG.md`.
- El navegador no carga código de servidor. Lo que necesita la sesión no importa la verificación de tokens: por eso `src/jwt/decode.ts` está
  aparte de `src/jwt/verify.ts`.
- `src/server.ts` reúne los métodos con API key. Un grupo nuevo va en `src/server/` y su lógica en `src/core/`.
- Los tipos salen de `openapi.json`. No se copian a mano.
- Sin dependencias nuevas en `dependencies`: hoy solo está `jose`.

## Hablar con el Core

- Toda petición al API pasa por `HttpClient`, que pone cabeceras, reintentos, tiempo límite y errores. Solo las llaves públicas van aparte
  (`src/jwt/jwks.ts`).
- Las rutas con datos se escriben con `route` (`src/core/route.ts`). Un id nunca se pega a mano.
- Un método con sesión usa `authedRequest` o `withToken`, para que un 401 renueve el token y se repita una sola vez.
- Un error del Core llega como `GatewardError` o una de sus subclases. No se devuelve `null` en su lugar.

## Seguridad

- `decodeClaims` no verifica nada: sirve para programar el refresh, no para decidir permisos.
- Lo que no se puede comprobar falla: sin audiencia, sin llaves o sin fecha de vencimiento no hay token válido.
- La API key vive en el servidor. Ningún ejemplo la pone en código de navegador.
- El repo es público: sin nombres de proyectos internos, hosts ni credenciales reales.

## Dependencias y CI

- Las herramientas salen del lockfile. Las acciones de GitHub se fijan por SHA.
- `engines.node` dice lo mismo que la matriz de `ci.yml`.
