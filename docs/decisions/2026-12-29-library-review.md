# 2026-12-29: The Biblioteca's review counts cards, on a fixed ladder, in the database

Decided by: the owner (the plan «Biblioteca de estudos», phase 6, the approved canvas, and «bora entregar essa tela inteira» on 2026-12-29); og-lab-fe `contracts/library/v1/README.md` readings 17 to 19 and `docs/decisions/2026-12-29-library-review.md`. The shape below by the Tech Lead. The owner can reverse it.

- **A card is a mark with a hidden word.** `library_marks` gains `hidden` (1 to 60 characters, no white space, a word its passage holds, `OGA06` otherwise), `interval_days` and `due_on`, all three set together or none. New overloads of `library_create_mark` and `library_change_mark` take `p_hidden`; a new hidden word is due tomorrow, another word keeps the schedule, and `null` takes the mark out of review.
- **A fixed ladder.** 1, 3, 7, 14 and 30 days: `forgot` sets 1, `hard` keeps the step, at least 3, and `easy` moves to the step after `hard`'s (`library_review_next`). No per-card ease factor, so each card's state is two columns the reader can read in their export.
- **Days in São Paulo.** `library_today()` is `(now() at time zone 'America/Sao_Paulo')::date`; the week starts on Monday.
- **The reader's own.** `library_reviews`, `library_answer_review` and `library_set_review_goal` read and write `user_id = p_user` only, after `participate`; only cards in texts the reader can open are due (at most 100, the oldest first); a card not due yet is `OGA05` (409).
- **Rhythm in cards, not minutes.** The canvas showed minutes; we count the cards answered each day in `library_review_days` instead, so no reading time is ever recorded. The goal (`library_review_goals`, 1 to 100, 10 until set) is a number of cards.
- **The export and the erasure.** Each mark in `libraryMarks` carries `hidden` and `review`; `libraryReviews` carries the goal and the days. Both new tables go with their account by cascade.
- **Download and listen stay on the device.** The notebook's Markdown and PDF and the chapter's voice are made in the app; og-lab-be adds no route for them.
- **Expand/contract.** `20261229150000` adds nullable columns, two tables, new functions and overloads, and replaces `library_mark_json` and `account_export` with their signatures; the Worker before this one keeps calling the old overloads, which now answer `hidden` too.
