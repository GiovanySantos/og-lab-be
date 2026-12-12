import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseContentViews } from '../supabase-content-views.js';
import { SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';

function viewsAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { views: new SupabaseContentViews({ rpc }), rpc };
}

describe('SupabaseContentViews', () => {
  it('records a view through content_view_record', async () => {
    const { views, rpc } = viewsAnswering(null);
    const deadline: Deadline = fixedDeadline();

    await expect(views.record(USER, 'live_class', 'rega-e-ec', null, deadline)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith(
      'content_view_record',
      { p_user: USER, p_kind: 'live_class', p_item: 'rega-e-ec', p_progress: null },
      deadline,
    );
  });

  it('passes the progress of content with an end', async () => {
    const { views, rpc } = viewsAnswering(null);

    await views.record(USER, 'pdf', 'cultivo-101', 40, fixedDeadline());

    expect(rpc).toHaveBeenCalledWith(
      'content_view_record',
      { p_user: USER, p_kind: 'pdf', p_item: 'cultivo-101', p_progress: 40 },
      expect.anything(),
    );
  });

  it('fails as the database fails', async () => {
    const failure = new SupabaseRestError(503);

    await expect(viewsAnswering(failure).views.record(USER, 'diary', 'd', null, fixedDeadline())).rejects.toBe(failure);
  });
});
