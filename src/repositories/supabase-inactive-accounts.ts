import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { InactiveAccount, InactiveAccountRecords } from '../domain/inactive-accounts.js';
import type { Deadline } from '../domain/time.js';
import type { AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/** The retention functions of `20261223150500`, called under the service role. */
export class SupabaseInactiveAccounts implements InactiveAccountRecords {
  public constructor(private readonly functions: AccessFunctions) {}

  public async due(limit: number, deadline: Deadline): Promise<readonly InactiveAccount[]> {
    const value: JsonValue | null = await this.functions.rpc('account_inactivity_due', { p_limit: limit }, deadline);

    if (!Array.isArray(value)) {
      throw new SupabaseResponseError();
    }

    return value.map(inactiveAccountOf);
  }

  public async warned(userId: string, deadline: Deadline): Promise<boolean> {
    const body: JsonObject | null = asObject(
      await this.functions.rpc('account_inactivity_warned', { p_user: userId }, deadline),
    );
    const warned: JsonValue | undefined = body?.['warned'];

    if (typeof warned !== 'boolean') {
      throw new SupabaseResponseError();
    }

    return warned;
  }
}

function inactiveAccountOf(value: JsonValue): InactiveAccount {
  const object: JsonObject | null = asObject(value);
  const userId: JsonValue | undefined = object?.['userId'];
  const email: JsonValue | undefined = object?.['email'];

  if (typeof userId !== 'string' || typeof email !== 'string' || userId === '' || email === '') {
    throw new SupabaseResponseError();
  }

  return { userId, email };
}
