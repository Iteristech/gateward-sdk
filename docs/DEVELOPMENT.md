# Desarrollo del SDK

Setup, gate, contrato y flujo de trabajo. Uso del paquete en el [README](../README.md).

## Setup

Node 22, 24 o 26, los que prueba CI, y pnpm 10.

```bash
pnpm install --frozen-lockfile
```

## Gate

Lo mismo que corre CI en `.github/workflows/ci.yml`, en este orden.

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

CI lo corre en Node 22, 24 y 26, y repite las pruebas con React 18, el más viejo que acepta el paquete. Un PR no se mergea en rojo. `pnpm dev` y `pnpm test:watch`
son para iterar, no cuentan como gate.

Con [RepoKit](https://github.com/dPeluChe/repokit) instalado, lint y tipos corren solos al hacer push y `repokit gate` corre los cuatro (`.repokit.yml`).

## Contra un Core real

Para integrar una app no hace falta nada de esto: apunta al Core de staging ([README](../README.md#qué-core-usa-cada-ambiente)).

`pnpm test` usa stubs. `pnpm test:live` ejercita el ciclo completo contra un Core en esta máquina: registro con y sin
verificación, login, refresh, logout, reset, segundo factor y verificación del token en un backend. Recibe los correos
él mismo. No corre en CI y se niega a apuntar a otro host, porque crea apps y usuarios.

```bash
GATEWARD_CORE_URL=http://localhost:8080 GATEWARD_DEV_ADMIN_PASSWORD=... pnpm test:live
```

El Core necesita `SECRETS_ENCRYPTION_KEY` para el segundo factor. Correrlo antes de cada release.

## Contrato con el Core

`openapi.json` es el contrato y `src/generated/api.ts` sale de él. El SDK envuelve solo
la superficie de cliente e integrador; el resto de los paths (admin) se ignora a propósito.

Cuando el Core cambia su API, el SDK debe regenerar `openapi.json` y revalidar. Si no,
los tipos y los tests siguen verdes contra un contrato viejo y el desfase aparece en
producción. El gate cubre la revalidación: `pnpm typecheck` es el que avisa de campos
renombrados o desaparecidos.

```bash
pnpm gen:contract
pnpm typecheck && pnpm test && pnpm build
```

`gen:contract` ejecuta el binario `dump_openapi` del Core con cargo, así que necesita
`../gateward-core` clonado al lado y en la rama `main` actualizada. No necesita un Core
corriendo. `pnpm gen:types` regenera solo los tipos a partir del `openapi.json` actual.
Con qué Core se hizo la última vez lo dice el `CHANGELOG.md`. Regenerar no es por sí solo un release: ver
[GUIDES/RELEASING.md](./GUIDES/RELEASING.md).

## Ramas y PR

- Una rama por cambio, desde `main` actualizado.
- PR a `main`, CI verde, squash-merge.
- `main` no despliega. `stg` y `prod` solo se mueven con un PR de promoción (`main` a `stg`, luego `stg` a `prod`) con merge commit, nunca squash: el historial de cada rama tiene que seguir siendo ancestro de la siguiente.
- Commits en el estilo del historial (`feat:`, `fix:`, `docs:`, `ci:`, `test:`).

## Reglas de código

Están en [CONVENTIONS.md](./CONVENTIONS.md).

## CI en repo público

- Los PRs de forks corren en `ubuntu-latest`, nunca en el pool self-hosted. El workflow lo decide con `github.event.pull_request.head.repo.fork`; no se quita.
- El CI de cualquier colaborador externo espera aprobación, no solo el de quien llega por primera vez.
- GitHub no deja fusionar a `main`, `stg` ni `prod` sin `build (22)` y `build (24)` en verde. Si cambia el nombre de un job, hay que cambiarlo
  también en la regla «CI en verde para fusionar». `audit` no está en ella porque solo corre al cambiar dependencias: se revisa a mano.
- Nunca `pull_request_target` con checkout del código del PR: daría secrets y permisos de escritura a código no confiable.
- Los workflows llevan `timeout-minutes` y `concurrency`, y no usan caches en runners efímeros. Leen el repo y nada más; solo el job `github` de `release.yml` puede escribir, y ese no corre código del repo. El checkout no deja guardado el token.
- `release.yml` corre solo con tags `v*.*.*`, y exige que el commit esté en `main` y que el tag coincida con `package.json`.
