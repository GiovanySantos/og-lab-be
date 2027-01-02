# 2027-01-01: An optional field is never refused, left out, null or empty, and never breaks a read

Decided by: the owner (2027-01-01: «Estamos tendo repetidamente erros referente a campos que eram pra ser opcionais mas faltando eles, ou a app quebra ou um erro desses aparece. … sempre que um campo for OPCIONAL ele deve ser sinalizado como tal e A API NÃO DEVE RECUSAR NEM QUEBRAR, CERTIFIQUE-SE DISSO!»), after a Parceiros OG Lab space could not be sent without a coupon (og-lab-fe, `docs/decisions/2027-01-01-partner-coupon-optional.md`) and a community tab with no description stopped the Comunidade (PR 104).

## The rule

- **Writes.** Every route body with an optional field reads it through `withOptionalFields` (`src/domain/optional-fields.ts`): the body must hold its required keys and no unknown key, and each optional key may be left out, `null` or empty. The field is given to the route's own checks in the one form the database stores: a text stored as `""` gets `""` for a missing key or `null`; a value stored as `null` (a date, a link, an id, a reason) gets `null` for a missing key, `null`, `""` or white space alone; a list gets `[]`. A required field keeps every check it had, and a value of the wrong type is still refused.
- **Reads.** A column the database lets be empty (`""` or `null`) is read as such: a store never reads it with a helper that treats `""` as missing (`readString`, the diaries' `textOf`).

## Where it applies (2027-01-01)

| Route | Optional fields |
|---|---|
| `POST /partners/mine`, `PUT /partners/mine/{id}` | `location`, `delivery`, `tags`, `links`, `coupons`, `products`; a coupon's `id`, `validUntil`; a product's `id`, `description`, `url` |
| `POST /partners/reviews/{id}/decision`, `PUT /partners/reviews/{id}/pause` | `reason` (still required to refuse or to pause) |
| `POST /admin/academy/tracks`, `PATCH …/tracks/{id}` | `description`, `levelId` |
| `POST /admin/academy/courses`, `PATCH …/courses/{id}` | `trackId`, `description`; on the edit also `position`, `teacherId`, `supportTextId`, `audience` |
| `POST /admin/academy/modules/{id}/lessons`, `PATCH …/lessons/{id}` | `summary`, `supportTextId` |
| `POST /academy/video-requests` | `summary`, `acceptTerm` |
| `POST /admin/academy/video-requests/{id}/refuse` | `reason` |
| `POST /academy/live` and `POST /academy/live/preview` | `courseId` |
| `POST /library/texts`, `PUT /library/texts/{textId}` | `author`, `topic`, `description`, `audience` |
| `POST /library/texts/{textId}/marks`, `PUT /library/marks/{markId}` | `note`, `topic`, `hidden` |
| `POST /voice/channels`, `POST /admin/community/tabs` | `description` |
| `POST /discussions`, the messages of diaries, discussions, Comunidade and the creators' rooms | `imageId` (`null` is no image) |
| `PUT /discussions/{id}/status` | `answerMessageId` |
| `POST /beta/reports` | `blocked`, `imageId` |
| `POST /admin/beta/problems`, `PUT /admin/beta/problems/{id}` | `area`, `rootCause`, `reach`, `pullRequests` |
| `POST /admin/accounts` | `roleIds` |
| `PUT /profile/pronoun` | `pronoun` |

The reader of a Discussões forum now takes an empty description, as the Comunidade tabs' readers do since PR 104. Every other empty column was already read as such.

## What does not change

The contracts og-lab-fe owns are unchanged: og-lab-fe keeps sending every key. The server only refuses less, so an older or newer app keeps working. An optional field that a later change adds goes through `withOptionalFields` too, with a test that leaves it out and one that sends it `null`.
