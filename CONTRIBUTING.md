# Contributing

1. Branch from `main`. Keep commits small and focused; the build must stay green.
2. Run `pnpm lint && pnpm typecheck && pnpm test` before pushing.
3. Database changes: edit `apps/api/prisma/schema.prisma`, then `pnpm db:migrate --name <change>`
   and commit the generated migration.
4. Any new tenant-owned table needs a `workspaceId` column and an entry in
   `TENANT_MODELS` (`apps/api/src/lib/tenant.ts`). Route handlers query through `req.ctx.db`.
5. New permissions go in `packages/shared/src/rbac.ts`, with a test.
6. Record non-obvious choices in `docs/DECISIONS.md`.
7. UI must be keyboard accessible; E2E tests run axe on key pages.
