import {
  COHORT_ROLE_ID,
  DURING_LIVE_CLASS,
  ENDED_CLASS,
  LIVE_CLASS,
  MENTORING_ROLE_ID,
  SCHEDULED_CLASS,
  STUDENT,
} from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  DisplayNameRejectedError,
  joinLiveClass,
  RegistrantDeniedError,
  type JoinLiveClassDependencies,
  type MeetingServices,
  type Registration,
} from '../join-live-class.js';
import type { ContentKind } from '../content-views.js';
import type { LiveClass } from '../live-classes.js';
import type { Deadline } from '../time.js';

type Doubles = {
  dependencies: JoinLiveClassDependencies;
  findById: jest.Mock<Promise<LiveClass | null>, [string, Deadline]>;
  check: jest.Mock<Promise<{ passcode: string }>, [string]>;
  ensureRegistered: jest.Mock<Promise<Registration>>;
  sign: jest.Mock<Promise<string>, [string]>;
  openMeetingServices: jest.Mock<MeetingServices, [Deadline]>;
  record: jest.Mock<Promise<void>, [string, ContentKind, string, number | null, Deadline]>;
  nicknameOf: jest.Mock<Promise<string | null>, [string, Deadline]>;
};

function doubles(liveClass: LiveClass | null): Doubles {
  const findById = jest.fn<Promise<LiveClass | null>, [string, Deadline]>(() =>
    Promise.resolve(liveClass),
  );
  const check = jest.fn<Promise<{ passcode: string }>, [string]>(() =>
    Promise.resolve({ passcode: 'k3P9wz' }),
  );
  const ensureRegistered = jest.fn<Promise<Registration>, []>(() =>
    Promise.resolve({
      registrantToken: 'registrant-token',
      userEmail: '279b7fab3d63050d2177ab2cab46bf7d@registrants.example.com',
    }),
  );
  const sign = jest.fn<Promise<string>, [string]>(() => Promise.resolve('signed.join.token'));
  const record = jest.fn<Promise<void>, [string, ContentKind, string, number | null, Deadline]>(() =>
    Promise.resolve(),
  );
  const nicknameOf = jest.fn<Promise<string | null>, [string, Deadline]>(() => Promise.resolve('aninha'));
  const openMeetingServices = jest.fn<MeetingServices, [Deadline]>(() => ({
    gate: { check },
    registrar: { ensureRegistered },
  }));

  return {
    dependencies: {
      nicknames: { nicknameOf },
      catalog: { findById, listNotEndedAt: jest.fn() },
      clock: new ManualClock(DURING_LIVE_CLASS),
      signer: { sign },
      views: { record },
      openMeetingServices,
    },
    findById,
    check,
    ensureRegistered,
    sign,
    openMeetingServices,
    record,
    nicknameOf,
  };
}

describe('joinLiveClass', () => {
  it('joins a live class: checks the meeting, registers the student and signs the join', async () => {
    const subject = doubles(LIVE_CLASS);
    const deadline = fixedDeadline();

    await expect(
      joinLiveClass(subject.dependencies, LIVE_CLASS.id, STUDENT, deadline),
    ).resolves.toEqual({
      kind: 'joined',
      join: {
        meetingNumber: LIVE_CLASS.meetingNumber,
        passcode: 'k3P9wz',
        signature: 'signed.join.token',
        userName: '@aninha',
        userEmail: '279b7fab3d63050d2177ab2cab46bf7d@registrants.example.com',
        registrantToken: 'registrant-token',
      },
    });
    expect(subject.findById).toHaveBeenCalledWith(LIVE_CLASS.id, deadline);
    expect(subject.openMeetingServices).toHaveBeenCalledWith(deadline);
    expect(subject.check).toHaveBeenCalledWith(LIVE_CLASS.meetingNumber);
    expect(subject.ensureRegistered).toHaveBeenCalledWith({
      classId: LIVE_CLASS.id,
      meetingNumber: LIVE_CLASS.meetingNumber,
      studentId: STUDENT.id,
      displayName: '@aninha',
    });
    expect(subject.nicknameOf).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(subject.sign).toHaveBeenCalledWith(LIVE_CLASS.meetingNumber);
    expect(subject.record).toHaveBeenCalledWith(STUDENT.id, 'live_class', LIVE_CLASS.id, null, deadline);
  });

  it('joins even when the view cannot be recorded', async () => {
    const subject = doubles(LIVE_CLASS);
    subject.record.mockRejectedValue(new Error('database down'));

    await expect(
      joinLiveClass(subject.dependencies, LIVE_CLASS.id, STUDENT, fixedDeadline()),
    ).resolves.toMatchObject({ kind: 'joined' });
  });

  it.each([
    { label: 'an unknown class', liveClass: null, kind: 'not-found' },
    { label: 'a scheduled class', liveClass: SCHEDULED_CLASS, kind: 'not-live' },
    { label: 'an ended class', liveClass: ENDED_CLASS, kind: 'not-live' },
  ])('refuses $label with no meeting call', async ({ liveClass, kind }) => {
    const subject = doubles(liveClass);

    await expect(
      joinLiveClass(subject.dependencies, 'lvc_any', STUDENT, fixedDeadline()),
    ).resolves.toEqual({ kind });
    expect(subject.openMeetingServices).not.toHaveBeenCalled();
    expect(subject.sign).not.toHaveBeenCalled();
    expect(subject.record).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'no nickname', nickname: null },
    { label: 'an empty nickname', nickname: '' },
    { label: 'a blank nickname', nickname: '   ' },
  ])('forbids an account with $label before any meeting call', async ({ nickname }) => {
    const subject = doubles(LIVE_CLASS);
    subject.nicknameOf.mockResolvedValue(nickname);

    await expect(
      joinLiveClass(
        subject.dependencies,
        LIVE_CLASS.id,
        { id: STUDENT.id, roleIds: [] },
        fixedDeadline(),
      ),
    ).resolves.toEqual({ kind: 'forbidden' });
    expect(subject.openMeetingServices).not.toHaveBeenCalled();
  });

  it.each<{ readonly label: string; readonly error: RegistrantDeniedError | DisplayNameRejectedError }>([
    { label: 'whose registration was denied', error: new RegistrantDeniedError() },
    { label: 'whose display name the meeting cannot take', error: new DisplayNameRejectedError() },
  ])('forbids a student $label, without signing', async ({ error }) => {
    const subject = doubles(LIVE_CLASS);
    subject.ensureRegistered.mockRejectedValue(error);

    await expect(
      joinLiveClass(subject.dependencies, LIVE_CLASS.id, STUDENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'forbidden' });
    expect(subject.sign).not.toHaveBeenCalled();
  });

  it('gives the rejected display name a fixed text with no name', () => {
    expect(new DisplayNameRejectedError().message).toBe('The display name cannot be registered.');
  });

  it('rethrows any other registration failure', async () => {
    const subject = doubles(LIVE_CLASS);
    const failure = new Error('Zoom unavailable');
    subject.ensureRegistered.mockRejectedValue(failure);

    await expect(
      joinLiveClass(subject.dependencies, LIVE_CLASS.id, STUDENT, fixedDeadline()),
    ).rejects.toBe(failure);
  });

  describe('a restricted class (M1, criterion 31)', () => {
    it.each([
      { label: 'live', liveClass: { ...LIVE_CLASS, roleIds: [COHORT_ROLE_ID] } },
      { label: 'scheduled', liveClass: { ...SCHEDULED_CLASS, roleIds: [COHORT_ROLE_ID] } },
      { label: 'ended', liveClass: { ...ENDED_CLASS, roleIds: [COHORT_ROLE_ID] } },
    ])('answers not-found to a non-holder while $label, as an unknown id does', async ({ liveClass }) => {
      const subject = doubles(liveClass);

      await expect(
        joinLiveClass(subject.dependencies, liveClass.id, STUDENT, fixedDeadline()),
      ).resolves.toEqual({ kind: 'not-found' });
      expect(subject.openMeetingServices).not.toHaveBeenCalled();
    });

    it('answers not-found to a non-holder with no nickname, not forbidden', async () => {
      const subject = doubles({ ...LIVE_CLASS, roleIds: [COHORT_ROLE_ID] });
      subject.nicknameOf.mockResolvedValue(null);

      await expect(
        joinLiveClass(
          subject.dependencies,
          LIVE_CLASS.id,
          { id: STUDENT.id, roleIds: [MENTORING_ROLE_ID] },
          fixedDeadline(),
        ),
      ).resolves.toEqual({ kind: 'not-found' });
    });

    it('answers a holder as any open class: not-live while scheduled', async () => {
      const subject = doubles({ ...SCHEDULED_CLASS, roleIds: [COHORT_ROLE_ID] });

      await expect(
        joinLiveClass(
          subject.dependencies,
          SCHEDULED_CLASS.id,
          { ...STUDENT, roleIds: [COHORT_ROLE_ID] },
          fixedDeadline(),
        ),
      ).resolves.toEqual({ kind: 'not-live' });
    });

    it('joins a holder while live', async () => {
      const subject = doubles({ ...LIVE_CLASS, roleIds: [COHORT_ROLE_ID, MENTORING_ROLE_ID] });

      const outcome = await joinLiveClass(
        subject.dependencies,
        LIVE_CLASS.id,
        { ...STUDENT, roleIds: [MENTORING_ROLE_ID] },
        fixedDeadline(),
      );

      expect(outcome.kind).toBe('joined');
    });
  });

  it('does not register when the meeting check fails', async () => {
    const subject = doubles(LIVE_CLASS);
    const failure = new Error('setting mismatch');
    subject.check.mockRejectedValue(failure);

    await expect(
      joinLiveClass(subject.dependencies, LIVE_CLASS.id, STUDENT, fixedDeadline()),
    ).rejects.toBe(failure);
    expect(subject.ensureRegistered).not.toHaveBeenCalled();
  });
});
