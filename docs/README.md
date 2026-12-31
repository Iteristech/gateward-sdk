# Gateward SDK: Documentación

> Índice y reglas. El uso está en el [README](../README.md); acá vive el porqué.

## Estructura

> Derivada de [`.doctos.yml`](../.doctos.yml). Edita ese archivo, no esta tabla.

| Carpeta / archivo | Contenido |
|---|---|
| `DEVELOPMENT.md` | Setup, gate, contrato con el Core, ramas, PR y reglas de CI |
| `CONVENTIONS.md` | Reglas de código, API pública y seguridad |
| `ARCHITECTURE/` | Decisiones de diseño del SDK (sesión, refresh, storage, SSR) |
| `GUIDES/` | Migración desde otros patrones de auth, política de releases — solo lo no obvio |
| `TASK_TODO.md` | Backlog activo del SDK |
| `TASK_COMPLETED/` | Tareas cerradas, un archivo por mes (`AAMM.md`) |

## Alcance, para no buscar lo que no está

Este SDK cubre la superficie de **cliente/integrador**, incluida la gestión de acceso de una
app con API key (invitaciones, lista de espera, miembros, listas, formularios en
`@gateward/sdk/server`). El **control-plane** (ecosystems, identity pools, apps, api keys,
proveedores de email, webhooks) vive en el dashboard, sobre el primitivo `AuthSession` que este
paquete exporta. Por eso `openapi.json` trae 88 paths y el SDK envuelve solo los que no son de
control-plane.

## Documentos

| Documento | Para qué |
|---|---|
| [DEVELOPMENT.md](./DEVELOPMENT.md) | Setup, gate, contrato, ramas y CI |
| [CONVENTIONS.md](./CONVENTIONS.md) | Reglas de código, API pública y seguridad |
| [ARCHITECTURE/SESSION.md](./ARCHITECTURE/SESSION.md) | Diseño de sesión, refresh, cookie marcadora y sync entre pestañas |
| [ARCHITECTURE/VERIFY.md](./ARCHITECTURE/VERIFY.md) | Verificación de tokens: audiencia, issuer y cache del JWKS |
| [GUIDES/MIGRATION.md](./GUIDES/MIGRATION.md) | Migrar una app desde otros patrones de auth |
| [GUIDES/RELEASING.md](./GUIDES/RELEASING.md) | SemVer y publicación por tag |
| [TASK_TODO.md](./TASK_TODO.md) | Backlog activo |
| [TASK_COMPLETED/README.md](./TASK_COMPLETED/README.md) | Reglas del archivo mensual: `2609.md`, `2610.md`, `2611.md`, `2612.md` |

## Reglas de escritura

1. Solo `README.md`, `CLAUDE.md`, `CHANGELOG.md` y `LICENSE` en la raíz. `CLAUDE.md` es orientación sin comandos; el flujo vive en `DEVELOPMENT.md`.
2. **UPPERCASE_SNAKE_CASE** para docs y **UPPERCASE** para subcarpetas.
3. Tareas solo en `TASK_TODO.md`; lo cerrado va a `TASK_COMPLETED/AAMM.md`.
4. Archivar, no borrar: lo obsoleto va a `ARCHIVED/` con una nota al inicio.
5. Una guía existe solo si dice algo que el código o el comando no muestran ya.
