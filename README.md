# hello-world.
This repository is for practicing the GitHub Flow. Here's my first change to this document.

## Astrocartography module

Self-contained Supabase module (portable into the production Human Design repo):

- `supabase/migrations/20260702000000_astro_lines.sql` — `astro_lines` table + RLS
- `supabase/functions/astro-lines/` — Edge Function (anon key + RLS, entitlement-gated)
- `supabase/functions/_shared/` — pure compute core (`astronomy-engine`) + city list
- `docs/astro-lines-api.md` — API contract for the frontend
- `tests/` — run with `npm install && npm test` (Node 22+)
