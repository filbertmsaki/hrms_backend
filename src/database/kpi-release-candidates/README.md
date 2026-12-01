# KPI release migrations

The five forward-only KPI migrations live in `src/database/migrations/` as `1797900000000` through `1797900004000`. On an empty local rehearsal database, `scripts/rehearse-kpi-release-candidates.ts` verifies that normal TypeORM discovery applies all five, a second run applies zero migrations, and the expected KPI tables, constraints and triggers exist.
