# Partners contract v1

> **Status: written on 2026-12-17, ahead of either side's code, from [`docs/specs/partners.md`](../../../docs/specs/partners.md) and the screens the owner approved on 2026-12-14.** The app reads every body with the runtime validator `src/features/parceiros/api/partnersContract.ts`; the MSW mocks are `src/mocks/partnersHandlers.ts`. og-lab-be copies this folder byte for byte. The admins' report queue holds partner reports since 2026-12-18, through `contracts/diaries/v1/` (see readings chosen 7). Amended on 2026-12-20: a space of «Criadores de conteúdo» is a chat room, not a showcase (readings chosen 12): its content has no coupons and no products, and a summary gained `lastMessage`; the room's messages are in `contracts/creator-rooms/v1/`.

The contract between the app and og-lab-be for Parceiros: the three sections of partner spaces, a partner's page with its coupons and showcase, the space its owner edits and sends for review, and the moderation that approves, refuses and pauses. A space is a showcase, not a shop: products have no price and nothing is sold through the app. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here. The members' fixtures are read by Ana (`@aninha`, `aluno` on `basic`, no function); `mine.default.json` and `own-space.*.json` by the owner of the space they show; the review fixtures by a holder of the Moderador function.

## The model

- **Section.** One of three, fixed, each the catalogue page `parceiros.<id>`, in this order: `oficiais` «Parceiros OG Lab», `empreendedores` «Empreendedores», `criadores` «Criadores de conteúdo». A reference is `{ "id", "name" }`.
- **Content.** What a space shows: `{ "name", "headline", "description", "location", "delivery", "tags", "imageUrl", "links", "coupons", "products" }`.
  - `name` (2 to 60 characters), `headline` (2 to 80, the line under the name in the lists), `description` (1 to 600, line breaks kept), `location` and `delivery` (0 to 60 each, `""` when not given), `tags` (0 to 5 distinct strings of 2 to 30 characters).
  - `imageUrl` and each product's `photoUrl` are always `null` in v1: there is no image storage yet, and the app shows a placeholder. They become URLs in a later version, served only after og-lab-be strips every photo of its metadata.
  - `links`: 0 to 6 `{ "label", "url" }` (4 before 2026-12-18), `label` 1 to 30 characters, `url` an `https://` URL of at most 300 characters. The app opens them in a new tab with `rel="noopener noreferrer"` and adds nothing to them.
  - `coupons`: 0 to 10 `{ "id", "percent", "code", "scope", "validUntil" }`: `percent` a whole number from 1 to 100, `code` 3 to 20 characters of `A-Z` and `0-9`, distinct in the space, `scope` 1 to 80 characters («Em todo o site»), `validUntil` a date `YYYY-MM-DD` (the last day it works, in São Paulo time) or `null`.
  - `products`: 0 to 30 `{ "id", "name", "description", "url", "photoUrl" }` in the owner's order, `name` 1 to 60 characters, `description` 0 to 200. No price. `url` (2026-12-18) is `null` or an `https://` URL of at most 300 characters, as a link's: where the item can be seen. The app calls the products «Vitrine»; a space of «Criadores de conteúdo» has none (readings chosen 12).
- **Partner.** A published space as members see it: `{ "id", "section", "publishedAt", "can" }` plus every key of the content, whose `coupons` leave out the expired ones (readings chosen 4). `can` is `{ "report", "edit", "moderate" }` about the reader: `report` for anyone but the owner, `edit` for the owner, `moderate` for a holder of `moderate` on `parceiros`.
- **Summary.** A partner in a list: `{ "id", "section", "name", "headline", "imageUrl", "bestCoupon", "lastMessage" }`; `bestCoupon` is `{ "percent", "code" }` of its unexpired coupon with the highest `percent` (then the first in its order), or `null`. `lastMessage` (2026-12-20) is `{ "text", "createdAt" }` of the newest message of a creator's room (`contracts/creator-rooms/v1/`), `null` for a room with no message and for every space outside `criadores`; `text` is the message's whole text, which the app cuts to fit, and `""` when that message is only an image (`contracts/creator-rooms/v1/`, its readings chosen 9, 2026-12-24).
- **Coupon listing.** A coupon in the coupons list: the coupon's five keys plus `partner`, `{ "id", "name", "section" }`.
- **Own space.** The owner's view: `{ "id", "section", "published", "draft", "reviewState", "submittedAt", "refusalReason", "paused", "pauseReason", "updatedAt" }`.
  - `published` is the content members see, `null` until the first approval; `draft` is the content the owner edits, every coupon kept, expired or not.
  - `reviewState`: `editing` (the draft has changes not sent), `pending` (sent, waiting for the moderation), `refused` (the last sending was refused; `refusalReason` says why) or `approved` (the draft is what is published). `refusalReason` is a string only when `refused`. `submittedAt` is the last sending, `null` if it was never sent.
  - `paused` hides the space from members; `pauseReason` is a string only when `paused`.
  - `updatedAt` is the last change of the space by anyone: the `expectedUpdatedAt` of the next write.
- **Changes.** What a sending changes against the published content: `{ "isNew", "profile", "links", "coupons", "products" }`. `isNew` when nothing is published yet; `profile` when any of name, headline, description, location, delivery, tags or image changed; `links` when the links changed; `coupons` and `products` are `{ "added", "changed", "removed" }` counts, matched by `id` (a product's `url` counts as a change).
- **Review.** The moderation's view of one space: `{ "id", "section", "owner", "reviewState", "submittedAt", "paused", "pauseReason", "updatedAt", "published", "proposed", "changes" }`. `owner` is `{ "nickname" }`; `proposed` (the draft sent) and `changes` are present only when `pending`, `null` otherwise. A **review item** in the queue is `{ "id", "section", "name", "owner", "reviewState", "submittedAt", "paused", "updatedAt", "changes" }`, with `name` from `proposed` when pending, else from `published`.

Nothing about an account other than its nickname is ever in a partners body, and the nickname only in the moderation's bodies.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Access is decided on the catalogue (`contracts/access/v1/`): `view` on a section's page `parceiros.<section>`, `create-space` on it to own a space there, and `moderate` on the page `parceiros`. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Access |
|---|---|---|
| `GET /partners/overview` | none | `view` on each section listed |
| `GET /partners?section=&q=&cursor=` | none | `view` on each section listed |
| `GET /partners/coupons?section=&cursor=` | none | `view` on each section listed |
| `GET /partners/{id}` | none | `view` on its section |
| `POST /partners/{id}/reports` | `{ "text" }` | `view` on its section, not the owner |
| `GET /partners/mine` | none | signed in |
| `POST /partners/mine` | `{ "section", "content" }` | `create-space` on the section |
| `PUT /partners/mine/{id}` | `{ "content", "expectedUpdatedAt" }` | owner, with `create-space` on its section |
| `POST /partners/mine/{id}/submission` | `{ "expectedUpdatedAt" }` | owner, with `create-space` on its section |
| `DELETE /partners/mine/{id}/draft` | none | owner |
| `GET /partners/reviews?filter=&cursor=` | none | `moderate` on `parceiros` |
| `GET /partners/reviews/{id}` | none | `moderate` on `parceiros` |
| `POST /partners/reviews/{id}/decision` | `{ "decision", "reason", "expectedUpdatedAt" }` | `moderate` on `parceiros` |
| `PUT /partners/reviews/{id}/pause` | `{ "paused", "reason", "expectedUpdatedAt" }` | `moderate` on `parceiros` |

The `content` of a request is the content without `imageUrl`, with `photoUrl` left out of each product, and with `id` `null` on a coupon or product that is new: `{ "name", "headline", "description", "location", "delivery", "tags", "links", "coupons": [{ "id", "percent", "code", "scope", "validUntil" }], "products": [{ "id", "name", "description", "url" }] }`. og-lab-be gives each new one an id; an `id` that names nothing of this space is `invalid-input.json`.

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`: a UUID. `section`: `oficiais`, `empreendedores` or `criadores`. `filter`: `pending` (the default when absent), `paused` or `all`. `q`: 0 to 80 characters after NFC and trimming. `cursor`: an opaque string from a previous response, at most 200 characters. Each query key at most once; no other key.
- Every text NFC and trimmed, with the lengths of «The model»; only `description` keeps line breaks. `text` of a report and `reason`: 1 to 500 characters, no line break. `decision`: `approve` (with `reason` `null`) or `refuse` (with a `reason`). `paused`: a boolean; `true` needs a `reason`, `false` takes `null`. `expectedUpdatedAt`: the instant the reader last saw, as `toISOString()` writes it.
- No text may hold a character of the Unicode categories Cc (other than line feed in `description`) or Cf. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /partners/overview` | `overview.default.json`, `overview.empty.json` (200) | |
| `GET /partners` | `partners.default.json`, `partners.empty.json` (200) | |
| `GET /partners/coupons` | `coupons.default.json` (200) | |
| `GET /partners/{id}` | `partner.default.json` (200) | |
| `POST /partners/{id}/reports`, `DELETE /partners/mine/{id}/draft` | `no-content.json` (204) | |
| `GET /partners/mine` | `mine.default.json`, `mine.none.json` (200) | |
| `POST /partners/mine` | `own-space.created.json` (201) | `nickname-required.json`, `space-exists.json` (409) |
| `PUT /partners/mine/{id}` | `own-space.default.json` (200) | `stale.json` (409) |
| `POST /partners/mine/{id}/submission` | `own-space.default.json` (200) | `stale.json`, `nothing-to-submit.json` (409) |
| `GET /partners/reviews` | `reviews.default.json`, `reviews.empty.json` (200) | |
| `GET /partners/reviews/{id}`, `PUT .../pause` | `review.default.json` (200) | `stale.json` (409) on the pause |
| `POST /partners/reviews/{id}/decision` | `review.default.json` (200) | `stale.json`, `not-pending.json` (409) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 64 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The access action is not allowed, the reader is not the owner a route needs, the owner reports their own space, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{id}` names no space the reader may reach: unknown, in a section without `view`, not published, or paused (for members); not the reader's (for `mine`); never sent (for reviews). |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **Sections are fixed.** Created by og-lab-be's migrations with the catalogue pages, never from a screen. A section without `view` is left out of `GET /partners/overview` and answers `not-found.json` when named.
2. **One space per account and section.** An account holding `create-space` on two sections may have two spaces. `POST /partners/mine` in a section where the reader already has one answers `space-exists.json`. A space is created only by an account with a nickname (owner, 2026-12-18): `POST /partners/mine` from an account that still has none answers `nickname-required.json` (409), after the access check and before `space-exists.json`, as `POST /diaries` does. The review's `owner.nickname` therefore always names one; a space created before this rule may still read `sem-apelido` there. `GET /partners/mine` lists the reader's spaces in section order and `canCreateIn`, the sections where the reader holds `create-space` and has no space yet. A space whose owner lost `create-space` stays, read-only to them: its writes answer `forbidden.json` until an admin gives the function back.
3. **Every change goes through review** (owner, 2026-12-14). `POST /partners/mine` creates the space with the content as its draft, `editing`, unpublished. `PUT /partners/mine/{id}` replaces the draft and makes it `editing`; a save while `pending` takes the sending back out of the queue. `POST .../submission` sends the draft: `pending`; a draft with no change from the published content answers `nothing-to-submit.json`, and a sending while `pending` changes nothing and answers the space. `DELETE .../draft` drops the draft's changes: back to the published content and `approved`, or, when nothing was ever published, the space itself is deleted. The published content stays on the app through all of it.
4. **Coupons expire on their own.** A coupon past its `validUntil` (the day ends at 23:59:59 in São Paulo) leaves the members' bodies and `bestCoupon`, and stays in the owner's draft until they remove it. The moderation sees it as the owner does.
5. **Lists.** The overview gives each viewable section with `partnerCount` (its published, unpaused spaces) and up to 4 of them, newest `publishedAt` first, then `id`; and `couponCount` with up to 4 coupon listings, highest `percent` first, then the partner's name, then the code. `GET /partners` and `GET /partners/coupons` page the same orders, 20 at a time, the partners by name (pt-BR, case- and accent-insensitive) then `id`; `section` keeps one section, `q` matches name, headline and tags, case- and accent-insensitively. `nextCursor` is `null` on the last page.
6. **Moderation.** The queue `GET /partners/reviews` lists, with `pending` (the default), the spaces waiting, oldest `submittedAt` first; with `paused`, the paused spaces, most recently paused first; with `all`, every space ever sent, by name. `counts` holds the three totals whatever the filter. `POST .../decision` with `approve` publishes the draft (`published` takes it, `publishedAt` is now, `approved`); with `refuse` keeps the published content, records the `reason` and makes it `refused`. A decision on a space not `pending` answers `not-pending.json`. `PUT .../pause` pauses with a reason, or unpauses; a paused space can still be edited and sent, and its review decided, but members see it only once unpaused. Each decision and each pause writes an audit row (`partner_approved`, `partner_refused`, `partner_paused`, `partner_unpaused`) with who, when and the reason. Suspending the owner stays with admins, in «Gestão».
7. **Reports.** «Reportar um problema com o parceiro» sends a `text` (what went wrong: a coupon that does not work, a broken link). At most one open report per reader and space: a repeat while one is open succeeds and changes nothing. Reports are stored from v1, and from 2026-12-18 they are in «Gestão» › «Denúncias», through `contracts/diaries/v1/` (its readings chosen 17): one entry per space with open reports, its reporters' texts, and two actions, `ignore` and `pause` (the moderation's pause, with a reason, writing `partner_paused`), each closing the space's open reports.
8. **What the owner sees of the moderation.** Only `reviewState`, `refusalReason`, `paused` and `pauseReason`: never who decided.
9. **The proxies.** `/partners` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, and no app route may start with it. The app's own page is `/parceiros`.
10. **The same people as admin v1.** Ana Souza is `@aninha`; `@growboxsul`, `@lampadacerta`, `@canal.do.cultivo`, `@marcenaria.raiz` and `@tabacaria.ponto` are fictitious owners, and every partner, coupon and product is fictitious.
11. **A space per section, by function** (owner, 2026-12-18). A person may hold all three functions and keep one space in each section. The app offers «Criar meu espaço» on each section's card only where `canCreateIn` names it, and each section has its own form: the content is the same, the words and the fields shown differ. A product's `url` and the sixth link came with it, for the creators' channels and highlighted content; a request from an older app without `url` is `invalid-input.json`, so the app and og-lab-be ship together.
12. **Creators keep a chat room, not a showcase** (owner, 2026-12-18; built 2026-12-20). A space of `criadores` has no coupons and no products: a `content` there whose `coupons` or `products` is not empty answers `invalid-input.json`, and og-lab-be emptied those of every creator's draft and published content when the rule came. Its published page is a room where the creator and the members talk, with its messages in `contracts/creator-rooms/v1/`; the room is open while the space is published and not paused, as the page is. The overview and `GET /partners` keep their orders; a creator's summary carries its room's `lastMessage`. The coupons, the showcase and a product's `url` stay for the other two sections.
