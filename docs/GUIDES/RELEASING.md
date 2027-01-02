# Publicar una versión

`@gateward/sdk` se publica en npm público, bajo MIT, con
[provenance](https://docs.npmjs.com/generating-provenance-statements) — npm
firma el paquete con la identidad del workflow, así cualquiera puede verificar
que salió de este repo y no de la laptop de alguien.

## Qué versiona el SDK

**Su propia API, no la del Core.** El Core tiene su ciclo aparte.

| Cambio | Bump |
|---|---|
| Endpoint nuevo del Core expuesto como método nuevo | `minor` |
| Campo nuevo en un tipo de respuesta | `minor` |
| Cambia la firma de un método existente | `major` |
| Un campo desaparece del contrato | `major` |
| Arreglo sin cambiar la API | `patch` |

Regenerar tipos (`pnpm gen:contract`) **no** es de por sí un release: lo que
cuenta es si la superficie pública cambió. `pnpm typecheck` es el que avisa —
ya cazó una vez que el contrato traía `user_id`/`membership_role` donde el SDK
asumía `id`/`role`.

Antes de 1.0.0 (`0.x`), un `minor` puede romper. Al llegar a 1.0.0 aplica SemVer
estricto.

## Sin npm todavía

El workflow crea el GitHub Release con el `.tgz` y salta la publicación en npm mientras la variable
`NPM_PUBLISH` del repo no valga `true`. Instalación por URL: [README](../../README.md#instalación).

## Primer release

Una sola vez, antes del primer tag:

1. Crear la org `gateward` en npm y agregar a quien vaya a publicar.
2. Verificar que `pnpm build` deja un `dist/` completo: es lo único que se
   publica, junto con README, LICENSE y CHANGELOG.
3. Publicar la primera versión a mano, con segundo factor.
4. En GitHub, crear el environment `npm` con una persona que apruebe cada publicación. Va antes que los dos pasos
   que siguen: si no existe, GitHub lo crea solo y sin aprobación.
5. En npm, dar de alta el *trusted publisher* del paquete: repo `Iteristech/gateward-sdk`, workflow `release.yml`,
   environment `npm`. Vence si no publica en 2 días, así que se hace al sacar la versión siguiente.
6. En GitHub, poner la variable `NPM_PUBLISH` en `true`.

No hay token de npm que guardar: el paquete se publica con la identidad del workflow
([documentación](https://docs.npmjs.com/trusted-publishers)). **No verificado**: el job no ha corrido nunca, porque el
paquete todavía no existe.

Un dry run sin publicar nada:

```bash
pnpm publish --dry-run --no-git-checks
```

Revisa la lista de archivos que imprime: no debe aparecer `src/`, `test/`, ni
`openapi.json`.

## Cada release

```bash
# 1. Mover lo de [Unreleased] a su versión en CHANGELOG.md, con fecha, y poner la
#    versión nueva en la URL de instalación (README.md y docs/GUIDES/MIGRATION.md).
# 2. Subir la versión (sin tag: lo crea el paso siguiente a mano).
pnpm version 0.2.0 --no-git-tag-version

# 3. Commit + PR + merge.
git commit -am "release: 0.2.0"

# 4. Ya en main, tag y push.
git tag v0.2.0 && git push origin v0.2.0
```

El tag dispara `.github/workflows/release.yml`, que **falla antes de tocar npm**
si el commit no está en `main` o el tag no coincide con `package.json`, y luego corre
typecheck, lint, tests y build antes de publicar. Son tres jobs: el que instala y compila no
puede escribir en el repo ni publicar, y los que publican reciben el tarball ya hecho.
El de npm corre en un runner de GitHub porque npm no acepta la identidad de uno propio.

## Si algo sale mal

npm no permite despublicar después de 72 horas, y ni siquiera dentro de ese
plazo si alguien ya depende del paquete. La salida real es publicar un `patch`
que arregle, y marcar la versión mala:

```bash
npm deprecate @gateward/sdk@0.2.0 "rota: usar 0.2.1"
```

Por eso el workflow corre toda la suite antes de publicar, y por eso el primer
`npm publish` lo hace una persona, no un bot.
