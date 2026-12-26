# Gateward SDK — Task Backlog

> Tracking activo del SDK. Uso en el [README](../README.md), flujo en [DEVELOPMENT.md](./DEVELOPMENT.md), decisiones de
> diseño en [ARCHITECTURE/SESSION.md](./ARCHITECTURE/SESSION.md), integración
> en [GUIDES/MIGRATION.md](./GUIDES/MIGRATION.md). Lo cerrado se archiva por mes
> en [TASK_COMPLETED/](./TASK_COMPLETED/).

---

Cada tarea dice qué, dónde y cuándo está hecha. `Onboarding: si` marca una buena primera
tarea (chica e independiente); DIST-001 y PY-001 las hace el equipo core.

## Estado `updated: 2026-12-24`

Superficie de cliente/integrador **completa contra el contrato** del Core (103 paths en
`openapi.json`, contados el 2026-12-26): auth, perfil propio, password, email, borrado de cuenta,
sesiones, roles de app, config pública con guarda de environment, eventos y verificación de JWT.
`GatewardServer` cubre además la gestión de acceso de una app (invitaciones, lista de espera,
miembros y roles, listas, notificaciones y formularios). Lo no cubierto es el control-plane
(ecosystems, identity pools, apps, api keys, proveedores de email, webhooks), que vive en el
dashboard.

`v0.4.0`: 240 tests en 20 archivos, 4 entries (`index`, `server`,
`react`, `next`). Typecheck, tests y build pasaron el 2026-12-26. CI en Node 20 y 22 (runners
Strongback `sbk-small`; los PRs de forks caen a `ubuntu-latest`).

El demo (`gateward-sdk-demo` #2) ejercita **toda** la superficie, incluida la guarda de
environment, el cambio de email en dos pasos y el borrado de cuenta.

Distribución: cada tag, de `v0.1.0` a `v0.4.0`, tiene GitHub Release con el tarball instalable por
URL. Próximo paso: que la app piloto lo aplique y **publicar en npm** (DIST-001, faltan la org y
el token). Su feedback manda sobre el resto del backlog.
---

## Priority 1 — Desbloquear la primera integración

### DIST-001: Distribución pública `added: 2026-08-03`
- [ ] Crear la org `gateward` en npm y el secret `NPM_TOKEN`.
- [ ] Primer `npm publish` — lo corre una persona, no CI (irreversible).
- Verificado 2026-12-01: `npm view @gateward/sdk` sigue en 404 (ya lo era el 2026-10-15). El tarball se instala por URL del GitHub Release (`v0.2.0` es el último), sin npm.
- Onboarding: no (irreversible, lo hace el equipo core).
- Hecho cuando: `npm view @gateward/sdk` devuelve la versión.
- Verificado 2026-10-15: `pnpm publish --dry-run --no-git-checks` pasa typecheck, tests y build, y el tarball solo trae `dist/`, README, LICENSE y CHANGELOG.
- Lo ya hecho (paquete publicable, CHANGELOG, workflow por tag) está en `TASK_COMPLETED/2609.md`.

### PILOT-001: Primera integración real `added: 2026-08-03`
- Onboarding: no (depende del equipo de la app piloto). No verificado: el avance de la piloto no se ve desde este repo.
- [x] Análisis previo: `GUIDES/MIGRATION.md`, sección "Backend Convex: confiar en los tokens de Gateward" (discovery OIDC del Core y `convex/auth.config.ts` con `applicationID` = el UUID del app, remapeo de datos, ambientes), más los patrones A a E. Verificado 2026-12-01 leyendo la guía.
- [ ] La aplica el equipo de la app piloto; nosotros respondemos su feedback.
- [ ] Validar de punta a punta que Convex acepta el token de Gateward (la guía lo marca como no verificado, también con dos proveedores a la vez).
- Hecho cuando: la piloto corre en producción con el SDK y su feedback quedó en el backlog.

---

## Priority 2 — Después del primer feedback

### PY-001: SDK de Python `added: 2026-08-03`
- Onboarding: no (equipo core).
- Hecho cuando: existe el paquete con `verify_token` y `send_event` y la guía de migración deja de listar a Python como bloqueador.
- [ ] Verificado 2026-10-15: no hay código Python en el repo ni tarea hermana en el backlog del Core (no verificado si el equipo core la planea). La hace el equipo core.
- [ ] Verificación de token (JWKS + ES256) y cliente de eventos para backends
  Python (Django/DRF, FastAPI). **Es el único bloqueador que queda en la guía
  de migración.**
- [ ] **Diferido a propósito**: ninguno de sus consumidores está migrando
  todavía, y la app piloto es TypeScript. Se retoma cuando la primera
  integración esté cerrada.
- [ ] Alcance estimado: `verify_token` + `send_event`, ~150 LOC. No necesita
  paridad con el SDK de TS — un backend Python no hace login de usuario.

### E2E-001: Validar contra un Core desplegado `added: 2026-08-03`
- Onboarding: no (necesita acceso al Core de stg). Hecho cuando: el ciclo completo pasa contra el Core de stg con las dos apps.
- [x] Prod ya existe (`https://gateward-api.iteris.tech`) y stg también (Core en `https://stg-gateward-core.fondor.space`; `stg-gateward.fondor.space` es el dashboard). Verificado 2026-12-01: ambos Cores responden `/health` y su `/.well-known/openid-configuration` trae como `issuer` la propia URL pública, así que el riesgo de `JWT_ISSUER` mal puesto no se ve en ellos.
- [x] Prueba manual parcial contra prod el 2026-11-05 (config `production`, guarda de environment, key inválida 401): ver `TASK_COMPLETED/2611.md`, DIST-002. No es un ciclo completo.
- [x] Ciclo completo contra un Core local 0.5.0, con dos apps, una con `require_email_verification` y otra sin: `pnpm test:live` (2026-12-25, 6 de 6).
- [ ] El mismo ciclo contra stg, a mano: necesita una cuenta ahí y que los correos salgan (`SMTP_*` en el Core).
- [ ] Usar como checklist `gateward-core/docs/GUIDES/INTEGRATION_TESTING.md` (en el repo del Core).
- No verificado: que las dos apps de prueba existan en stg.

---

## Bloqueado por el Core

**Nada de contrato.** Los diez pedidos se entregaron y están integrados en el SDK:
SELF-001, APP-POLICY-001, ROLE-001, OIDC-001, HASH-IMPORT-001, SELF-DELETE-001,
REGISTER-PROFILE-001, EMAIL-CHANGE-001, APP-CONFIG-001 y ABUSE-TENANT-001.

Lo que antes era operativo (el recurso de prod en Coolify) ya está resuelto: prod responde en
`https://gateward-api.iteris.tech`. E2E-001 ya no espera al Core, solo a que alguien corra el
ciclo contra stg.

---

## Rendimiento (auditoría 2026-10-22) `added: 2026-10-22`

> Salió de leer `src/` y de los entries de `dist/`. **Inferido del código**, sin medir en navegador.

### PERF-S01: Sacar `JwtVerifier` del entry `index` `added: 2026-10-22`
- Qué: `src/index.ts` exporta `JwtVerifier`, que importa `jose` (`src/jwt/verify.ts`). Vite lo descarta por `sideEffects: false` y en el dashboard solo entran ~8.5 kB de `jose`, pero un bundler que no respete `sideEffects`, o un consumidor CJS (`dist/index.cjs` pesa 36.8 kB), arrastraría la verificación completa al navegador.
- Hecho cuando: `dist/index.js` no importa `jose` desde `GatewardAuth`, `JwtVerifier` vive solo en `/server`, el cambio queda en el CHANGELOG y la versión sigue `RELEASING.md` (es cambio de API).
- [ ] Mover el export de `src/index.ts` a `src/server.ts` (hoy `GatewardServer` ya lo importa de `src/jwt/verify.ts`) y actualizar `test/verify.test.ts`, que lo importa desde `index`.
- [ ] README: la viñeta de `@gateward/sdk` dice que incluye "verificación local de JWT" sin nombrar `JwtVerifier`; mover esa mención a la viñeta de `/server` (`verifyToken`). El README no documenta `JwtVerifier` directamente.
- Verificado 2026-12-01: ni `gateward-sdk-demo/src` ni `gateward-dashboard/src` importan `JwtVerifier`, así que el cambio no los rompe (no verificado: apps externas que lo usen).
- Onboarding: no (cambio de API)

## Backlog

### RBAC-001: Helpers de roles `added: 2026-08-03`
- Onboarding: no (es una decisión de diseño). Hecho cuando: queda escrita la decisión en `docs/ARCHITECTURE/`.
- [x] El Core ya permite asignar `app_admin`, y el SDK expone `listMembers`/`setMemberRole` (`src/core/members.ts`, `src/server.ts`; `test/members.test.ts`).
- [x] Decisión de hecho, solo en `GUIDES/MIGRATION.md` (Patrón B): la matriz RBAC se queda en la app y el SDK solo entrega el rol (`membership_role`, `scopes`). El Patrón A manda los roles propios a `metadata.role`.
- [ ] Escribir esa decisión en `docs/ARCHITECTURE/` (hoy existen `SESSION.md` y `VERIFY.md`) o cambiarla. La reabre el feedback de la piloto: varias apps auditadas tenían matrices casi idénticas.
- Varias apps auditadas tenían matrices RBAC casi idénticas: señal de que hay algo común, pero también de que cada una la quiere suya. Cambiarla solo con datos del primer piloto.

### STORAGE-001: Alternativa a localStorage `added: 2026-08-03`
- Onboarding: no (se evalúa tras el piloto). Código: `createWebStorage` en `src/core/storage.ts`.
- [ ] `createWebStorage()` deja los tokens expuestos a XSS. Documentado, pero no
  hay alternativa por cookie. Evaluar tras el primer piloto en producción.

### PERF-S03: `signal` y totales de lista en los métodos públicos `added: 2026-12-01`
- Qué: `HttpClient` ya acepta `signal` (`RequestOptions` en `src/core/http.ts`), pero ningún método público de `GatewardAuth`, `GatewardServer` ni `AuthSession` lo expone. Solo `listMembers` devuelve el total (`X-Total-Count`, `src/core/members.ts`); las demás listas (lista de espera, invitaciones, suscriptores, bandeja de formularios, eventos) lo descartan.
- Hecho cuando: los métodos públicos aceptan `signal` en sus opciones y abortarlo cancela la petición y su reintento; y, si se decide, las listas paginadas devuelven el total o las cabeceras. Con pruebas en `test/`, entrada en el CHANGELOG y versión según `RELEASING.md` (minor si solo suma opciones).
- [ ] Añadir `signal?: AbortSignal` como opción de los métodos públicos y pasarlo a `HttpClient`
- [ ] Decidir si las listas devuelven `{ data, total }` (cambia la firma: major) o exponen el total en una variante nueva (minor)
- Related: `gateward-dashboard` PERF-D06 (necesita `signal`) y PERF-D07 (totales vía el SDK). Esas dos tareas citan "PERF-S02" del SDK, pero PERF-S02 es otra cosa (comparar el token antes de reintentar un 401, ya archivada en `TASK_COMPLETED/2610.md`); su dependencia real es esta tarea.
- Onboarding: no (decisión de API pública)
