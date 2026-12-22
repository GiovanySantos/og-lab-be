import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseInactiveAccounts } from '../supabase-inactive-accounts.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';

function recordsAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { records: new SupabaseInactiveAccounts({ rpc }), rpc };
}

describe('SupabaseInactiveAccounts', () => {
  it('reads the due accounts with account_inactivity_due', async () => {
    const { records, rpc } = recordsAnswering([{ userId: USER, email: 'ana@example.com' }]);
    const deadline = fixedDeadline();

    await expect(records.due(20, deadline)).resolves.toEqual([{ userId: USER, email: 'ana@example.com' }]);
    expect(rpc).toHaveBeenCalledWith('account_inactivity_due', { p_limit: 20 }, deadline);
  });

  it.each([
    { label: 'not a list', value: { userId: USER } },
    { label: 'null', value: null },
    { label: 'an entry without an e-mail', value: [{ userId: USER }] },
    { label: 'an empty e-mail', value: [{ userId: USER, email: '' }] },
    { label: 'an empty id', value: [{ userId: '', email: 'ana@example.com' }] },
    { label: 'an entry that is not an object', value: [USER] },
  ])('refuses a due list that is $label', async ({ value }) => {
    await expect(recordsAnswering(value).records.due(20, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('records the warning with account_inactivity_warned', async () => {
    const { records, rpc } = recordsAnswering({ warned: true });
    const deadline = fixedDeadline();

    await expect(records.warned(USER, deadline)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('account_inactivity_warned', { p_user: USER }, deadline);
    await expect(recordsAnswering({ warned: false }).records.warned(USER, deadline)).resolves.toBe(false);
  });

  it.each([{}, { warned: 'yes' }, null, [true]])('refuses a warning answer off its shape (%j)', async (value) => {
    await expect(recordsAnswering(value).records.warned(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
