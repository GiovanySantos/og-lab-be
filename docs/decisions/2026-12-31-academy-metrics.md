# 2026-12-31: The Academia's costs in «Saúde»: Realtime per app and Durable Object requests

Decided by: the owner, approving the Academia plan (`plano-academia.html`, «Métricas: o que vamos medir») on 2026-12-31 («aprovado, pode fazer»); the shape below by the Tech Lead. The owner can reverse it.

- **The Academia's live classes use a Realtime app of their own.** Cloudflare's `callsUsageAdaptiveGroups` splits egress only by app, so «Canais» keeps `REALTIME_APP_ID` and the live classes get `REALTIME_ACADEMY_APP_ID` (and their own token, set by the live classes' work). Both apps share the account's 1,000 GB of free egress a month.
- **`GET /admin/data/health/voice` reads both apps.** It keeps «Canais»' `egressBytes` and `forecastBytes`, adds `academy` (the same reading for the Academia's app, `null` while `REALTIME_ACADEMY_APP_ID` is unset) and `total`, and `costUsd` now prices the total past the free tier, since the tier is the account's. Contract: `contracts/data/v1/` (additive fields; `costUsd` only changes once the Academia's app has egress).
- **`GET /admin/data/health/usage` adds `durableObjectRequests`**: today's Durable Object invocations of the account (`durableObjectsInvocationsAdaptiveGroups`) against Workers Free's 100,000 a day. The voice rooms hibernate, so their incoming WebSocket messages are counted there one for one; Cloudflare bills them 20 to 1, so the reading errs high.
- **Next**, once the live classes' and the recorded courses' tables are in `dev`: the person-hours of the month (used and scheduled, from `academy_month_person_hours`) against `academy_live_budget`, the real GB per person-hour, the video bytes and hours stored against `academy_video_limits`, and the Academia's usage in «Insights», aggregates only, from signals kept 120 days.

Later: see 2027-01-01-academy-live-metrics.md.
