import type { ContentKind, ContentViews } from '../domain/content-views.js';
import type { Deadline } from '../domain/time.js';
import type { AccessFunctions } from './supabase-access-store.js';

/** `content_view_record` of `20261212140000`, called under the service role. */
export class SupabaseContentViews implements ContentViews {
  public constructor(private readonly functions: AccessFunctions) {}

  public async record(
    userId: string,
    kind: ContentKind,
    itemId: string,
    progress: number | null,
    deadline: Deadline,
  ): Promise<void> {
    await this.functions.rpc(
      'content_view_record',
      { p_user: userId, p_kind: kind, p_item: itemId, p_progress: progress },
      deadline,
    );
  }
}
