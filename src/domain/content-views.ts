import type { Deadline } from './time.js';

/**
 * The content views of «Dados» › «Insights» (the plan's phase 4): one row per
 * account, item and day an account saw a piece of content, read only as
 * aggregates. Milestones only: what was seen, never a click or a route.
 */

/** The kinds of content a view may be of: today a diary, a live class and a recorded lesson; the rest when their features come. */
export const CONTENT_KINDS = ['diary', 'live_class', 'lesson', 'pdf', 'post'] as const;

export type ContentKind = (typeof CONTENT_KINDS)[number];

/** `content_view_record` of `20261212140000`, under the service role. */
export interface ContentViews {
  /** Records that the account saw the item today; `progress` is 0 to 100 for content with an end, else `null`. */
  record(userId: string, kind: ContentKind, itemId: string, progress: number | null, deadline: Deadline): Promise<void>;
}
