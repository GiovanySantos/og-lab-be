import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { AdminGate } from '../accounts.js';
import type { AccessContext } from '../students.js';
import {
  DEFAULT_CEILING_BYTES,
  MAX_CEILING_BYTES,
  MIN_CEILING_BYTES,
  MediaSpaceService,
  PAUSE_PERCENT,
  WARNING_PERCENT,
  mediaEnvironmentOf,
  parseCeilingBytes,
  spaceOf,
  spaceStateOf,
  uploadsPaused,
  type MediaSpaceStore,
  type SpaceDecision,
  type SpaceReading,
} from '../media-space.js';

const ADMIN: AccessContext = { ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true };
const DECISION: SpaceDecision = { by: 'Bruno Lima', at: '2026-12-22T13:12:00.000Z', ceilingBytes: 9_000_000_000, held: false };

describe('the media space rules (media v1, reading 8)', () => {
  it('keeps the defaults, the range and the thresholds of the contract', () => {
    expect(DEFAULT_CEILING_BYTES).toEqual({ prod: 9_000_000_000, beta: 1_000_000_000 });
    expect([MIN_CEILING_BYTES, MAX_CEILING_BYTES]).toEqual([1_000_000_000, 100_000_000_000]);
    expect([WARNING_PERCENT, PAUSE_PERCENT]).toEqual([80, 90]);
  });

  it('reads prod as prod and anything else as beta', () => {
    expect(mediaEnvironmentOf('prod')).toBe('prod');
    expect(mediaEnvironmentOf('beta')).toBe('beta');
    expect(mediaEnvironmentOf('local')).toBe('beta');
  });

  it('accepts a whole ceiling within the range alone', () => {
    expect(parseCeilingBytes(MIN_CEILING_BYTES)).toBe(MIN_CEILING_BYTES);
    expect(parseCeilingBytes(MAX_CEILING_BYTES)).toBe(MAX_CEILING_BYTES);
    expect(parseCeilingBytes(MIN_CEILING_BYTES - 1)).toBeNull();
    expect(parseCeilingBytes(MAX_CEILING_BYTES + 1)).toBeNull();
    expect(parseCeilingBytes(1_500_000_000.5)).toBeNull();
    expect(parseCeilingBytes(Number.NaN)).toBeNull();
  });

  it('is open below 80 %, warning from 80 %, paused from 90 % or while held', () => {
    expect(spaceStateOf(7_199_999_999, 9_000_000_000, false)).toBe('open');
    expect(spaceStateOf(7_200_000_000, 9_000_000_000, false)).toBe('warning');
    expect(spaceStateOf(8_099_999_999, 9_000_000_000, false)).toBe('warning');
    expect(spaceStateOf(8_100_000_000, 9_000_000_000, false)).toBe('paused');
    expect(spaceStateOf(0, 9_000_000_000, true)).toBe('paused');
  });

  it('answers the default ceiling before any decision, and the decision after', () => {
    expect(spaceOf('prod', { usedBytes: 2_400_000_000, decision: null })).toEqual({
      env: 'prod',
      usedBytes: 2_400_000_000,
      ceilingBytes: 9_000_000_000,
      state: 'open',
      held: false,
      lastDecision: null,
    });
    expect(spaceOf('beta', { usedBytes: 8_200_000_000, decision: DECISION })).toEqual({
      env: 'beta',
      usedBytes: 8_200_000_000,
      ceilingBytes: 9_000_000_000,
      state: 'paused',
      held: false,
      lastDecision: DECISION,
    });
  });

  it('pauses the uploads from the same rule', () => {
    expect(uploadsPaused('beta', { usedBytes: 899_999_999, decision: null })).toBe(false);
    expect(uploadsPaused('beta', { usedBytes: 900_000_000, decision: null })).toBe(true);
    expect(uploadsPaused('prod', { usedBytes: 900_000_000, decision: null })).toBe(false);
    expect(uploadsPaused('prod', { usedBytes: 0, decision: { ceilingBytes: 9_000_000_000, held: true } })).toBe(true);
  });
});

function setup() {
  const admit = jest.fn<Promise<AdminGate>, [string | null, 'read' | 'write', ReturnType<typeof fixedDeadline>]>(() =>
    Promise.resolve({ kind: 'admitted', actor: ADMIN }),
  );
  const store: MockOf<MediaSpaceStore> = {
    usage: jest.fn<ReturnType<MediaSpaceStore['usage']>, Parameters<MediaSpaceStore['usage']>>(),
    read: jest.fn<ReturnType<MediaSpaceStore['read']>, Parameters<MediaSpaceStore['read']>>(() =>
      Promise.resolve({ usedBytes: 7_500_000_000, decision: null }),
    ),
    decide: jest.fn<ReturnType<MediaSpaceStore['decide']>, Parameters<MediaSpaceStore['decide']>>(() =>
      Promise.resolve({ usedBytes: 2_400_000_000, decision: DECISION } satisfies SpaceReading),
    ),
  };

  return { admit, store, service: new MediaSpaceService({ admission: { admit }, store, environment: 'prod' }) };
}

describe('MediaSpaceService', () => {
  it('admits through the staff gate', async () => {
    const { admit, service } = setup();
    const deadline = fixedDeadline();

    await expect(service.admit('token', 'write', deadline)).resolves.toEqual({ kind: 'admitted', actor: ADMIN });
    expect(admit).toHaveBeenCalledWith('token', 'write', deadline);
  });

  it("reads the environment's space for the admin", async () => {
    const { store, service } = setup();
    const deadline = fixedDeadline();

    await expect(service.read(ADMIN, deadline)).resolves.toEqual({
      env: 'prod',
      usedBytes: 7_500_000_000,
      ceilingBytes: 9_000_000_000,
      state: 'warning',
      held: false,
      lastDecision: null,
    });
    expect(store.read).toHaveBeenCalledWith(ADMIN.id, deadline);
  });

  it('records a decision with the pause threshold and answers the space after it', async () => {
    const { store, service } = setup();
    const deadline = fixedDeadline();

    await expect(service.decide(ADMIN, { ceilingBytes: 9_000_000_000, held: false }, deadline)).resolves.toEqual({
      kind: 'decided',
      space: { env: 'prod', usedBytes: 2_400_000_000, ceilingBytes: 9_000_000_000, state: 'open', held: false, lastDecision: DECISION },
    });
    expect(store.decide).toHaveBeenCalledWith(ADMIN.id, { ceilingBytes: 9_000_000_000, held: false }, PAUSE_PERCENT, deadline);
  });

  it('answers ceiling-too-low when the decision would not release anything', async () => {
    const { store, service } = setup();

    store.decide.mockResolvedValue('ceiling-too-low');

    await expect(service.decide(ADMIN, { ceilingBytes: 1_000_000_000, held: false }, fixedDeadline())).resolves.toEqual({
      kind: 'ceiling-too-low',
    });
  });
});
