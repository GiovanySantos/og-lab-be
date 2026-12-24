import { asArray, type JsonObject, type JsonValue } from '../clients/json.js';
import type {
  Factor,
  SecondFactorAction,
  SecondFactorLevel,
  SecondFactorStanding,
  SecondFactorStore,
} from '../domain/second-factor.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, refusableRpc, uuidsOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The second factor functions of `20261223190500`, called under the service
 * role. They read Supabase Auth's factors and sessions; every change to a
 * factor goes through GoTrue.
 */
export class SupabaseSecondFactorStore implements SecondFactorStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async standing(userId: string, sessionId: string, deadline: Deadline): Promise<SecondFactorStanding> {
    const object: JsonObject = objectOf(
      await this.functions.rpc('second_factor_standing', { p_user: userId, p_session: sessionId }, deadline),
    );
    const codeAt: JsonValue | undefined = object['codeAt'];
    const requiredFrom: JsonValue | undefined = object['requiredFrom'];

    return {
      factors: factorsOf(object['factors']),
      pendingFactorIds: uuidsOf(object['pendingFactorIds']),
      level: levelOf(object['level']),
      codeAt: codeAt === null ? null : instantOf(codeAt),
      requiredFrom: requiredFrom === null ? null : instantOf(requiredFrom),
    };
  }

  public async factorsOf(actor: string, target: string, deadline: Deadline): Promise<readonly Factor[]> {
    return factorsOf(
      await refusableRpc(this.functions, 'second_factor_of', { p_actor: actor, p_target: target }, deadline),
    );
  }

  public async record(
    actor: string,
    target: string,
    action: SecondFactorAction,
    count: number,
    deadline: Deadline,
  ): Promise<void> {
    const object: JsonObject = objectOf(
      await refusableRpc(
        this.functions,
        'second_factor_record',
        { p_actor: actor, p_target: target, p_action: action, p_count: count },
        deadline,
      ),
    );

    if (object['recorded'] !== true) {
      throw new SupabaseResponseError();
    }
  }
}

function levelOf(value: JsonValue | undefined): SecondFactorLevel {
  if (value !== 'aal1' && value !== 'aal2') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** The confirmed devices, in the database's order, or the read fails. */
function factorsOf(value: JsonValue | null | undefined): readonly Factor[] {
  const items: JsonValue[] | null = asArray(value ?? undefined);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  return items.map((item) => {
    const object: JsonObject = objectOf(item);
    const id: JsonValue | undefined = object['id'];
    const name: JsonValue | undefined = object['name'];

    if (typeof id !== 'string' || !UUID.test(id) || typeof name !== 'string') {
      throw new SupabaseResponseError();
    }

    return { id, name, createdAt: instantOf(object['createdAt']) };
  });
}
