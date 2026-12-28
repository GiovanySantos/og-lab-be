import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import {
  CLOSE,
  MAX_AUDIBLE,
  MAX_REFUSALS_PER_MINUTE,
  MIC_TRACK,
  VoiceRoom,
  audibleOf,
  newPerson,
  occupancyOf,
  parseClientMessage,
  stateOf,
  type MessageValue,
  type RoomMember,
  type RoomPerson,
  type ServerMessage,
  type VoiceSfu,
} from '../voice-room.js';

class FakeMember implements RoomMember {
  public readonly sent: ServerMessage[] = [];
  public closed: readonly [number, string] | null = null;

  public constructor(public person: RoomPerson) {}

  public save(person: RoomPerson): void {
    this.person = person;
  }

  public send(message: ServerMessage): void {
    this.sent.push(message);
  }

  public close(code: number, reason: string): void {
    this.closed = [code, reason];
  }

  public last(): ServerMessage | undefined {
    return this.sent[this.sent.length - 1];
  }
}

function person(id: number, overrides: Partial<RoomPerson> = {}): RoomPerson {
  const hex = id.toString(16).padStart(8, '0');

  return {
    ...newPerson(`p-${hex}`, { account: `account-${String(id)}`, nickname: `pessoa${String(id)}`, moderator: false }, id),
    ...overrides,
  };
}

function sfuDouble(): MockOf<VoiceSfu> {
  let sessions = 0;
  let mids = 0;

  return {
    newSession: jest.fn<Promise<string>, []>(() => {
      sessions += 1;
      return Promise.resolve(`session-${String(sessions)}`);
    }),
    publish: jest.fn<Promise<string>, Parameters<VoiceSfu['publish']>>(() => Promise.resolve('answer-sdp')),
    pull: jest.fn<ReturnType<VoiceSfu['pull']>, Parameters<VoiceSfu['pull']>>(() => {
      mids += 1;
      return Promise.resolve({ mid: String(mids), sdp: 'offer-sdp' });
    }),
    renegotiate: jest.fn<Promise<void>, Parameters<VoiceSfu['renegotiate']>>(() => Promise.resolve()),
    close: jest.fn<Promise<void>, Parameters<VoiceSfu['close']>>(() => Promise.resolve()),
  };
}

function roomWith(people: FakeMember[] = []) {
  const clock = new ManualClock(1_000_000);
  const sfu = sfuDouble();
  const all: FakeMember[] = [...people];
  const onOccupancy = jest.fn();
  const room = new VoiceRoom({
    sfu,
    clock,
    members: () => all.filter((member) => member.closed === null),
    onOccupancy,
  });
  const enter = (member: FakeMember): FakeMember => {
    all.push(member);
    room.enter(member, 'boteco', 50);
    return member;
  };
  const say = (member: FakeMember, message: MessageValue): Promise<void> => room.receive(member, message);

  return { clock, sfu, all, room, enter, say, onOccupancy };
}

/** A member who entered, published and turned the microphone on. */
async function speaker(
  setup: ReturnType<typeof roomWith>,
  member: FakeMember,
): Promise<FakeMember> {
  setup.enter(member);
  await setup.say(member, { type: 'publish', sdp: 'offer', mid: '0' });
  await setup.say(member, { type: 'mic', on: true });
  setup.clock.skip(1_000);
  return member;
}

describe('parseClientMessage', () => {
  it('reads every message of the contract', () => {
    expect(parseClientMessage({ type: 'publish', sdp: 'v=0', mid: '0' })).toEqual({ type: 'publish', sdp: 'v=0', mid: '0' });
    expect(parseClientMessage({ type: 'mic', on: true })).toEqual({ type: 'mic', on: true });
    expect(parseClientMessage({ type: 'speaking', on: false })).toEqual({ type: 'speaking', on: false });
    expect(parseClientMessage({ type: 'pull', participantId: 'p-0000000a' })).toEqual({ type: 'pull', participantId: 'p-0000000a' });
    expect(parseClientMessage({ type: 'mute', participantId: 'p-0000000a' })).toEqual({ type: 'mute', participantId: 'p-0000000a' });
    expect(parseClientMessage({ type: 'remove', participantId: 'p-0000000a' })).toEqual({ type: 'remove', participantId: 'p-0000000a' });
    expect(parseClientMessage({ type: 'answer', sdp: 'v=0' })).toEqual({ type: 'answer', sdp: 'v=0' });
    expect(parseClientMessage({ type: 'drop', mids: ['1', '2'] })).toEqual({ type: 'drop', mids: ['1', '2'] });
  });

  it('refuses anything else', () => {
    for (const message of [
      { type: 'publish', sdp: '', mid: '0' },
      { type: 'publish', sdp: 'x'.repeat(30_001), mid: '0' },
      { type: 'publish', sdp: 'v=0', mid: 'not a mid' },
      { type: 'publish', sdp: 'v=0', mid: 0 },
      { type: 'publish', sdp: 'v=0', mid: '0', extra: 1 },
      { type: 'mic', on: 'yes' },
      { type: 'mic' },
      { type: 'pull', participantId: 'someone' },
      { type: 'pull', participantId: 1 },
      { type: 'answer', sdp: 1 },
      { type: 'drop', mids: [] },
      { type: 'drop', mids: ['1', '1'] },
      { type: 'drop', mids: ['1', 2] },
      { type: 'drop', mids: '1' },
      { type: 'drop', mids: ['1', '2', '3', '4', '5', '6', '7'] },
      { type: 'shout' },
    ]) {
      expect(parseClientMessage(message)).toBeNull();
    }
  });
});

describe('audibleOf', () => {
  const published = (id: number, overrides: Partial<RoomPerson> = {}): RoomPerson =>
    person(id, { micOn: true, micOnAt: id, publishedMid: '0', sessionId: `s${String(id)}`, ...overrides });

  it('transmits only microphones that are on and published, at most six', () => {
    const people = [
      ...Array.from({ length: 8 }, (_, index) => published(index + 1)),
      person(20, { micOn: true }),
      person(21, { publishedMid: '0' }),
    ];

    expect([...audibleOf(people)]).toEqual(['p-00000001', 'p-00000002', 'p-00000003', 'p-00000004', 'p-00000005', 'p-00000006']);
    expect(MAX_AUDIBLE).toBe(6);
  });

  it('fills free places with who speaks, then who spoke last, then who turned the microphone on first', () => {
    const people = [published(1), published(2, { spokeAt: 50 }), published(3, { speaking: true, spokeAt: 10 }), published(4, { spokeAt: 70 })];

    expect([...audibleOf(people, 3)]).toEqual(['p-00000003', 'p-00000004', 'p-00000002']);
  });

  it('keeps who it transmits, and lets a speaker take the place of the one silent the longest', () => {
    const people = [
      published(1, { audible: true, spokeAt: 40 }),
      published(2, { audible: true }),
      published(3, { audible: true, speaking: true, spokeAt: 90 }),
      published(4, { speaking: true, spokeAt: 95 }),
      published(5, { spokeAt: 99 }),
    ];

    expect([...audibleOf(people, 3)].sort()).toEqual(['p-00000001', 'p-00000003', 'p-00000004']);
  });

  it('keeps everyone when everyone it transmits speaks', () => {
    const people = [
      published(1, { audible: true, speaking: true, spokeAt: 1 }),
      published(2, { audible: true, speaking: true, spokeAt: 2 }),
      published(3, { speaking: true, spokeAt: 3 }),
    ];

    expect([...audibleOf(people, 2)].sort()).toEqual(['p-00000001', 'p-00000002']);
  });

  it('reads a missing time as the earliest', () => {
    const people = [published(1, { micOnAt: null }), published(2, { micOnAt: null }), published(3, { micOnAt: null, audible: true }), published(4, { micOnAt: null, audible: true, speaking: true })];

    expect([...audibleOf(people, 2)].sort()).toEqual(['p-00000003', 'p-00000004']);
    expect([...audibleOf([...people, published(5, { speaking: true, micOnAt: null })], 2)].sort()).toEqual(['p-00000004', 'p-00000005']);

    const silent = [published(6, { micOnAt: null, audible: true }), published(7, { micOnAt: null, audible: true }), published(8, { speaking: true })];

    expect(audibleOf(silent, 2).size).toBe(2);
  });

  it('breaks ties of silence by who turned the microphone on first', () => {
    const people = [
      published(1, { audible: true, micOnAt: 9 }),
      published(2, { audible: true, micOnAt: 3 }),
      published(3, { speaking: true, spokeAt: 5 }),
    ];

    expect([...audibleOf(people, 2)].sort()).toEqual(['p-00000001', 'p-00000003']);
  });
});

describe('stateOf and occupancyOf', () => {
  it('lists people in the order they entered, ties by id', () => {
    const members = [new FakeMember(person(3)), new FakeMember(person(2, { enteredAt: 3 })), new FakeMember(person(1, { micOn: true, audible: true }))];

    expect(stateOf(members)).toEqual({
      type: 'state',
      people: [
        { participantId: 'p-00000001', nickname: 'pessoa1', micOn: true, moderator: false },
        { participantId: 'p-00000002', nickname: 'pessoa2', micOn: false, moderator: false },
        { participantId: 'p-00000003', nickname: 'pessoa3', micOn: false, moderator: false },
      ],
      audible: ['p-00000001'],
    });
    expect(occupancyOf(members)).toEqual({ people: 3, micsOn: 1 });
  });
});

describe('VoiceRoom', () => {
  it('welcomes a person, tells everyone, and closes the same account\'s older socket with 4000', () => {
    const setup = roomWith();
    const first = setup.enter(new FakeMember(person(1)));

    expect(first.sent).toEqual([
      { type: 'welcome', participantId: 'p-00000001', channelId: 'boteco', capacity: 50, moderator: false },
      stateOf([first]),
    ]);
    expect(setup.onOccupancy).toHaveBeenLastCalledWith({ people: 1, micsOn: 0 });

    const again = setup.enter(new FakeMember(person(2, { account: 'account-1' })));

    expect(first.closed).toEqual([CLOSE.replaced, 'replaced']);
    expect(again.last()).toEqual(stateOf([again]));
  });

  it('refuses what it cannot read, naming the request when it can', async () => {
    const setup = roomWith();
    const member = setup.enter(new FakeMember(person(1)));

    await setup.say(member, null);
    expect(member.last()).toEqual({ type: 'refused', request: 'unknown', reason: 'invalid' });
    await setup.say(member, ['mic']);
    expect(member.last()).toEqual({ type: 'refused', request: 'unknown', reason: 'invalid' });
    await setup.say(member, { type: 'mic', on: 1 });
    expect(member.last()).toEqual({ type: 'refused', request: 'mic', reason: 'invalid' });
    await setup.say(member, { type: 'NOT A TYPE' });
    expect(member.last()).toEqual({ type: 'refused', request: 'unknown', reason: 'invalid' });
  });

  it('closes a socket past the refusals of a minute with 4003, and counts a new minute afresh', async () => {
    const setup = roomWith();
    const member = setup.enter(new FakeMember(person(1)));

    for (let index = 0; index < MAX_REFUSALS_PER_MINUTE; index += 1) {
      await setup.say(member, null);
    }

    expect(member.closed).toBeNull();
    setup.clock.skip(60_000);
    await setup.say(member, null);
    expect(member.person.refusalWindow[1]).toBe(1);

    for (let index = 0; index < MAX_REFUSALS_PER_MINUTE; index += 1) {
      await setup.say(member, null);
    }

    expect(member.closed).toEqual([CLOSE.refusals, 'too many refused messages']);
  });

  it('publishes the microphone once, opening the session, and transmits it once it is on', async () => {
    const setup = roomWith();
    const member = setup.enter(new FakeMember(person(1)));
    const other = setup.enter(new FakeMember(person(2)));

    await setup.say(member, { type: 'publish', sdp: 'offer', mid: '0' });
    expect(setup.sfu.publish).toHaveBeenCalledWith('session-1', 'offer', '0', MIC_TRACK);
    expect(member.last()).toEqual({ type: 'published', sdp: 'answer-sdp' });
    expect(member.person).toMatchObject({ sessionId: 'session-1', publishedMid: '0', busy: false });

    await setup.say(member, { type: 'publish', sdp: 'offer', mid: '0' });
    expect(member.last()).toEqual({ type: 'refused', request: 'publish', reason: 'invalid' });

    await setup.say(member, { type: 'mic', on: true });
    expect(other.last()).toMatchObject({ type: 'state', audible: ['p-00000001'] });
    expect(setup.onOccupancy).toHaveBeenLastCalledWith({ people: 2, micsOn: 1 });

    const sent = other.sent.length;

    await setup.say(member, { type: 'mic', on: true });
    expect(other.sent).toHaveLength(sent);
  });

  it('answers sfu when the SFU fails, and busy while a negotiation is open', async () => {
    const setup = roomWith();
    const member = setup.enter(new FakeMember(person(1)));

    setup.sfu.publish.mockRejectedValueOnce(new Error('sfu'));
    await setup.say(member, { type: 'publish', sdp: 'offer', mid: '0' });
    expect(member.last()).toEqual({ type: 'refused', request: 'publish', reason: 'sfu' });
    expect(member.person.busy).toBe(false);

    let finish: (answer: string) => void = () => undefined;

    setup.sfu.publish.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );

    const first = setup.say(member, { type: 'publish', sdp: 'offer', mid: '0' });

    await setup.say(member, { type: 'mic', on: true });
    await setup.say(member, { type: 'answer', sdp: 'x' });
    expect(member.last()).toEqual({ type: 'refused', request: 'answer', reason: 'invalid' });
    member.save({ ...member.person, awaitingAnswer: true });
    await setup.say(member, { type: 'answer', sdp: 'x' });
    expect(member.last()).toEqual({ type: 'refused', request: 'answer', reason: 'busy' });
    finish('answer-sdp');
    await first;
    expect(setup.sfu.newSession).toHaveBeenCalledTimes(1);
  });

  it('pulls an audible voice, applies the answer, and drops it', async () => {
    const setup = roomWith();
    const talker = await speaker(setup, new FakeMember(person(1)));
    const listener = setup.enter(new FakeMember(person(2)));

    await setup.say(listener, { type: 'pull', participantId: 'p-00000001' });
    expect(setup.sfu.pull).toHaveBeenCalledWith('session-2', { sessionId: 'session-1', trackName: MIC_TRACK });
    expect(listener.last()).toEqual({ type: 'pulled', participantId: 'p-00000001', mid: '1', sdp: 'offer-sdp' });
    expect(listener.person.awaitingAnswer).toBe(true);

    await setup.say(listener, { type: 'answer', sdp: 'answer' });
    expect(setup.sfu.renegotiate).toHaveBeenCalledWith('session-2', 'answer');
    expect(listener.last()).toEqual({ type: 'renegotiated' });

    await setup.say(listener, { type: 'pull', participantId: 'p-00000001' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'invalid' });

    await setup.say(listener, { type: 'drop', mids: ['9'] });
    expect(listener.last()).toEqual({ type: 'refused', request: 'drop', reason: 'invalid' });

    await setup.say(listener, { type: 'drop', mids: ['1'] });
    expect(setup.sfu.close).toHaveBeenCalledWith('session-2', ['1']);
    expect(listener.last()).toEqual({ type: 'dropped', mids: ['1'] });
    expect(listener.person.pulls).toEqual([]);
    expect(talker.closed).toBeNull();
  });

  it('needs no answer when the SFU sends no offer', async () => {
    const setup = roomWith();

    await speaker(setup, new FakeMember(person(1)));

    const listener = setup.enter(new FakeMember(person(2)));

    setup.sfu.pull.mockResolvedValueOnce({ mid: '4', sdp: null });
    await setup.say(listener, { type: 'pull', participantId: 'p-00000001' });
    expect(listener.last()).toEqual({ type: 'pulled', participantId: 'p-00000001', mid: '4', sdp: null });
    expect(listener.person.awaitingAnswer).toBe(false);
  });

  it('refuses a pull of no one, of oneself, of someone unpublished or silent, and past six', async () => {
    const setup = roomWith();
    const listener = setup.enter(new FakeMember(person(1)));
    const quiet = setup.enter(new FakeMember(person(2)));

    await setup.say(listener, { type: 'pull', participantId: 'p-000000ff' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'unknown-participant' });
    await setup.say(listener, { type: 'pull', participantId: 'p-00000001' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'invalid' });
    await setup.say(listener, { type: 'pull', participantId: 'p-00000002' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'not-published' });
    await setup.say(quiet, { type: 'publish', sdp: 'offer', mid: '0' });
    await setup.say(listener, { type: 'pull', participantId: 'p-00000002' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'not-audible' });

    await setup.say(quiet, { type: 'mic', on: true });
    listener.save({
      ...listener.person,
      pulls: Array.from({ length: 6 }, (_, index) => ({ mid: String(index + 10), participantId: `p-0000010${String(index)}` })),
    });
    await setup.say(listener, { type: 'pull', participantId: 'p-00000002' });
    expect(listener.last()).toEqual({ type: 'refused', request: 'pull', reason: 'limit' });
  });

  it('follows who speaks, ignoring a speaking message past four a second or with the microphone off', async () => {
    const setup = roomWith();
    const first = await speaker(setup, new FakeMember(person(1)));

    for (let index = 2; index <= 6; index += 1) {
      await speaker(setup, new FakeMember(person(index)));
    }

    const seventh = await speaker(setup, new FakeMember(person(7)));

    expect(seventh.person.audible).toBe(false);
    await setup.say(seventh, { type: 'speaking', on: true });
    expect(seventh.person.audible).toBe(true);
    expect(first.person.audible).toBe(false);

    await setup.say(seventh, { type: 'speaking', on: true });
    expect(seventh.person.speakingWindow[1]).toBe(2);
    await setup.say(seventh, { type: 'speaking', on: false });
    await setup.say(seventh, { type: 'speaking', on: true });
    await setup.say(seventh, { type: 'speaking', on: false });
    expect(seventh.person.speaking).toBe(true);
    setup.clock.skip(1_000);
    await setup.say(seventh, { type: 'speaking', on: false });
    expect(seventh.person.speaking).toBe(false);

    const silent = setup.enter(new FakeMember(person(9)));

    await setup.say(silent, { type: 'speaking', on: true });
    expect(silent.person.speaking).toBe(false);
  });

  it('turns the microphone off, ending the speech', async () => {
    const setup = roomWith();
    const member = await speaker(setup, new FakeMember(person(1)));

    await setup.say(member, { type: 'speaking', on: true });
    setup.clock.skip(500);
    await setup.say(member, { type: 'mic', on: false });
    expect(member.person).toMatchObject({ micOn: false, micOnAt: null, speaking: false, spokeAt: 1_001_500, audible: false });

    await setup.say(member, { type: 'mic', on: true });
    await setup.say(member, { type: 'mic', on: false });
    expect(member.person.spokeAt).toBe(1_001_500);
  });

  it('lets a moderator mute and remove anyone, and refuses it to the rest', async () => {
    const setup = roomWith();
    const talker = await speaker(setup, new FakeMember(person(1)));
    const moderator = setup.enter(new FakeMember(person(2, { moderator: true })));
    const member = setup.enter(new FakeMember(person(3)));

    await setup.say(member, { type: 'mute', participantId: 'p-00000001' });
    expect(member.last()).toEqual({ type: 'refused', request: 'mute', reason: 'not-moderator' });
    await setup.say(moderator, { type: 'remove', participantId: 'p-000000ff' });
    expect(moderator.last()).toEqual({ type: 'refused', request: 'remove', reason: 'unknown-participant' });

    await setup.say(moderator, { type: 'mute', participantId: 'p-00000001' });
    expect(talker.person.micOn).toBe(false);
    expect(talker.last()).toEqual({ type: 'muted' });
    await setup.say(moderator, { type: 'mute', participantId: 'p-00000003' });
    expect(member.last()).toEqual({ type: 'muted' });

    setup.sfu.close.mockRejectedValueOnce(new Error('gone'));
    await setup.say(moderator, { type: 'remove', participantId: 'p-00000001' });
    expect(talker.closed).toEqual([CLOSE.removed, 'removed']);
    expect(setup.sfu.close).toHaveBeenCalledWith('session-1', ['0']);
    expect(moderator.last()).toMatchObject({ type: 'state', people: [{ participantId: 'p-00000002' }, { participantId: 'p-00000003' }] });

    await setup.say(moderator, { type: 'remove', participantId: 'p-00000003' });
    expect(member.closed).toEqual([CLOSE.removed, 'removed']);
    expect(setup.sfu.close).toHaveBeenCalledTimes(1);
  });

  it('tells everyone when someone leaves, and nothing when nothing changed', () => {
    const setup = roomWith();
    const first = setup.enter(new FakeMember(person(1)));
    const second = setup.enter(new FakeMember(person(2)));
    const sent = first.sent.length;

    setup.room.leave(second);
    expect(first.sent).toHaveLength(sent);

    second.closed = [1000, 'closed'];
    setup.room.leave(second);
    expect(first.last()).toEqual(stateOf([first]));
    expect(setup.onOccupancy).toHaveBeenLastCalledWith({ people: 1, micsOn: 0 });
  });
});
