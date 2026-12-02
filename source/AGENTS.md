# Architecture rules

- User-facing guarded RPCs execute with the authenticated caller, not service_role; keep database authorization checks because PostgreSQL authenticated is shared by every application role.
- Keep live database permission regression tests in scripts/verify-admin-rpc-permissions.sql and roll back temporary role changes to avoid persistent test data.
- Keep HANDOFF.md and README.md aligned with verified source and execution evidence; this lets an external developer resume without chat history.
- Build source deliveries from a clean staging directory and redact historical account seeds and credentials there; this preserves live migrations and runtime behavior while preventing disclosure.