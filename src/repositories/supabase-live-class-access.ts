import type { JsonValue } from '../clients/json.js';
import type { LiveClassAccess } from '../domain/live-classes.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/** The catalogue page of the live classes (access v1). */
export const LIVE_CLASS_PAGE = 'academia.aula-ao-vivo';

/** `access_decide` of `20261208140300`, called under the service role on every request, never cached. */
export class SupabaseLiveClassAccess implements LiveClassAccess {
  public constructor(private readonly functions: AccessFunctions) {}

  public async mayView(userId: string, deadline: Deadline): Promise<boolean> {
    const allowed: JsonValue | undefined = objectOf(
      await this.functions.rpc(
        'access_decide',
        { p_user: userId, p_target: LIVE_CLASS_PAGE, p_action: 'view' },
        deadline,
      ),
    )['allowed'];

    if (typeof allowed !== 'boolean') {
      throw new SupabaseResponseError();
    }

    return allowed;
  }
}
