import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import {
  INACTIVITY_BATCH,
  inactivityWarningKey,
  warnInactiveAccounts,
  type InactiveAccount,
  type InactiveAccountRecords,
  type InactivityNotices,
} from '../inactive-accounts.js';
import type { Deadline } from '../time.js';

const ANA: InactiveAccount = { userId: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55', email: 'ana@example.com' };
const BETO: InactiveAccount = { userId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', email: 'beto@example.com' };

function doubles(due: readonly InactiveAccount[], warned = true) {
  const records = {
    due: jest.fn<Promise<readonly InactiveAccount[]>, [number, Deadline]>(() => Promise.resolve(due)),
    warned: jest.fn<Promise<boolean>, [string, Deadline]>(() => Promise.resolve(warned)),
  } satisfies InactiveAccountRecords;
  const notices = {
    warn: jest.fn<Promise<void>, [string, string, Deadline]>(() => Promise.resolve()),
  } satisfies InactivityNotices;

  return { records, notices };
}

describe('warnInactiveAccounts', () => {
  it('warns each due account and records the warning only after the e-mail went out', async () => {
    const { records, notices } = doubles([ANA, BETO]);
    const deadline = fixedDeadline();
    const order: string[] = [];

    notices.warn.mockImplementation((email) => {
      order.push(`warn ${email}`);
      return Promise.resolve();
    });
    records.warned.mockImplementation((userId) => {
      order.push(`record ${userId}`);
      return Promise.resolve(true);
    });

    await expect(warnInactiveAccounts({ records, notices }, deadline)).resolves.toEqual({ warned: 2, failed: 0 });
    expect(records.due).toHaveBeenCalledWith(INACTIVITY_BATCH, deadline);
    expect(INACTIVITY_BATCH).toBe(20);
    expect(notices.warn).toHaveBeenCalledWith('ana@example.com', `inactivity-warning/${ANA.userId}`, deadline);
    expect(order).toEqual([
      'warn ana@example.com',
      `record ${ANA.userId}`,
      'warn beto@example.com',
      `record ${BETO.userId}`,
    ]);
  });

  it('leaves an account whose e-mail failed due for the next run, and goes on', async () => {
    const { records, notices } = doubles([ANA, BETO]);

    notices.warn.mockRejectedValueOnce(new Error('down'));

    await expect(warnInactiveAccounts({ records, notices }, fixedDeadline())).resolves.toEqual({ warned: 1, failed: 1 });
    expect(records.warned.mock.calls.map(([userId]) => userId)).toEqual([BETO.userId]);
  });

  it('does not count an account that was no longer due', async () => {
    const { records, notices } = doubles([ANA], false);

    await expect(warnInactiveAccounts({ records, notices }, fixedDeadline())).resolves.toEqual({ warned: 0, failed: 0 });
  });

  it('keys every attempt at one account the same', () => {
    expect(inactivityWarningKey(ANA.userId)).toBe(`inactivity-warning/${ANA.userId}`);
  });
});
