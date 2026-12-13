import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseLiveClassAccess } from '../supabase-live-class-access.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const deadline = fixedDeadline();

function accessAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { access: new SupabaseLiveClassAccess({ rpc }), rpc };
}

describe('SupabaseLiveClassAccess', () => {
  it.each([true, false])('asks the access rules for the page of the live classes: %p', async (allowed) => {
    const { access, rpc } = accessAnswering({ allowed, mustChangePassword: false, layer: 'area-rule' });

    await expect(access.mayView(USER, deadline)).resolves.toBe(allowed);
    expect(rpc).toHaveBeenCalledWith(
      'access_decide',
      { p_user: USER, p_target: 'academia.aula-ao-vivo', p_action: 'view' },
      deadline,
    );
  });

  it.each([null, {}, { allowed: 'true' }])('fails an answer off its shape: %j', async (value) => {
    await expect(accessAnswering(value).access.mayView(USER, deadline)).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
