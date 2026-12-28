import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { BetaImageRefusedError, type BetaReportInput, type BetaReportRecord } from '../../domain/beta-reports.js';
import type { Deadline } from '../../domain/time.js';
import { betaReportOf } from '../../routes/beta-routes.js';
import { SupabaseBetaReportStore } from '../supabase-beta-report-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const DEADLINE: Deadline = fixedDeadline();
const PARSED: BetaReportInput | null = betaReportOf(fixtures.betaReportRequest.body);

if (PARSED === null) {
  throw new Error('The contract\'s request does not parse.');
}

const INPUT: BetaReportInput = PARSED;
const RECORD: BetaReportRecord = {
  ...INPUT,
  author: { userId: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55', sessionId: '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c' },
  fingerprint: '/diarios/:id GET /diaries 503',
};

function storeAnswering(answer: JsonValue | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );

  return { store: new SupabaseBetaReportStore({ rpc }), rpc };
}

describe('SupabaseBetaReportStore', () => {
  it('calls beta_report_create with the author and reads the reference', async () => {
    const { store, rpc } = storeAnswering({ reference: 'R-0042', created: true });

    await expect(store.create(RECORD, DEADLINE)).resolves.toEqual({ reference: 'R-0042', created: true });
    expect(rpc).toHaveBeenCalledWith(
      'beta_report_create',
      {
        p_user: RECORD.author?.userId,
        p_session: RECORD.author?.sessionId,
        p_client: INPUT.clientId,
        p_kind: 'broken',
        p_blocked: true,
        p_body: INPUT.text,
        p_image: null,
        p_page: INPUT.page,
        p_fingerprint: RECORD.fingerprint,
        p_context: INPUT.context,
      },
      DEADLINE,
    );
  });

  it('sends nulls for a report without an account', async () => {
    const { store, rpc } = storeAnswering({ reference: 'R-0043', created: false });

    await expect(store.create({ ...RECORD, author: null }, DEADLINE)).resolves.toEqual({ reference: 'R-0043', created: false });
    expect(rpc).toHaveBeenCalledWith('beta_report_create', expect.objectContaining({ p_user: null, p_session: null }), DEADLINE);
  });

  it('refuses an answer off its shape', async () => {
    await expect(storeAnswering({ reference: 'x', created: true }).store.create(RECORD, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('turns OGB01 into BetaImageRefusedError and passes other failures on', async () => {
    await expect(storeAnswering(new SupabaseRestError(400, 'OGB01')).store.create(RECORD, DEADLINE)).rejects.toBeInstanceOf(
      BetaImageRefusedError,
    );

    const other = new SupabaseRestError(500, 'XX000');

    await expect(storeAnswering(other).store.create(RECORD, DEADLINE)).rejects.toBe(other);
  });
});
