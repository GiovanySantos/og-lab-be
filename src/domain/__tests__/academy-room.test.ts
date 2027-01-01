import { liveFixtures } from '../../__tests__/support/academy-live-contracts.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { LiveRole } from '../academy-live.js';
import {
  AcademyRoom,
  LIVE_CLOSE,
  MAX_DROP,
  MAX_FORWARDED,
  MAX_REFUSALS_PER_MINUTE,
  liveStateOf,
  newLivePerson,
  parseLiveMessage,
  sampleOf,
  type AcademySfu,
  type LiveRoomMember,
  type LiveRoomPerson,
  type LiveServerMessage,
} from '../academy-room.js';
import type { MessageObject, MessageValue } from '../voice-room.js';

class FakeMember implements LiveRoomMember {
  public readonly sent: LiveServerMessage[] = [];
  public closed: readonly [number, string] | null = null;

  public constructor(public person: LiveRoomPerson) {}

  public save(person: LiveRoomPerson): void {
    this.person = person;
  }

  public send(message: LiveServerMessage): void {
    this.sent.push(message);
  }

  public close(code: number, reason: string): void {
    this.closed = [code, reason];
  }

  public last(): LiveServerMessage | undefined {
    return this.sent[this.sent.length - 1];
  }

  public ofType<T extends LiveServerMessage['type']>(type: T): Extract<LiveServerMessage, { type: T }>[] {
    return this.sent.filter((message): message is Extract<LiveServerMessage, { type: T }> => message.type === type);
  }
}

function pid(id: number): string {
  return `p-${id.toString(16).padStart(8, '0')}`;
}

function person(id: number, role: LiveRole = 'member', overrides: Partial<LiveRoomPerson> = {}): LiveRoomPerson {
  return {
    ...newLivePerson(pid(id), { account: `account-${String(id)}`, nickname: `pessoa${String(id)}`, role, canEnd: role === 'host' }, id),
    ...overrides,
  };
}

function sfuDouble(): MockOf<AcademySfu> {
  let sessions = 0;
  let mids = 0;

  return {
    newSession: jest.fn<Promise<string>, []>(() => {
      sessions += 1;
      return Promise.resolve(`session-${String(sessions)}`);
    }),
    publish: jest.fn<Promise<string>, Parameters<AcademySfu['publish']>>(() => Promise.resolve('answer-sdp')),
    pull: jest.fn<ReturnType<AcademySfu['pull']>, Parameters<AcademySfu['pull']>>(() => {
      mids += 1;
      return Promise.resolve({ mid: String(mids + 10), sdp: 'offer-sdp' });
    }),
    setLayer: jest.fn<Promise<void>, Parameters<AcademySfu['setLayer']>>(() => Promise.resolve()),
    renegotiate: jest.fn<Promise<void>, Parameters<AcademySfu['renegotiate']>>(() => Promise.resolve()),
    close: jest.fn<Promise<void>, Parameters<AcademySfu['close']>>(() => Promise.resolve()),
  };
}

const ROOM = {
  classId: 'lc-3f9a1c2b7d4e',
  title: 'Plantão de dúvidas: Floração',
  capacity: 30,
  openedAt: Date.parse('2027-01-08T21:45:00Z'),
  closesAt: Date.parse('2027-01-09T00:00:00Z'),
};

function roomWith() {
  const clock = new ManualClock(1_000_000);
  const sfu = sfuDouble();
  const all: FakeMember[] = [];
  const onPeople = jest.fn<undefined, [number]>();
  const end = jest.fn<Promise<void>, []>(() => Promise.resolve());
  const room = new AcademyRoom({
    sfu,
    clock,
    members: () => all.filter((member) => member.closed === null),
    onPeople,
    end,
  });
  const enter = (member: FakeMember): FakeMember => {
    all.push(member);
    room.enter(member, ROOM);
    return member;
  };
  const say = (member: FakeMember, message: MessageValue | null): Promise<void> => room.receive(member, message);

  return { clock, sfu, all, room, enter, say, onPeople, end };
}

type Setup = ReturnType<typeof roomWith>;

/** A person who entered, published and turned on the given tracks. */
async function publisher(setup: Setup, member: FakeMember, kinds: readonly ('mic' | 'camera' | 'screen')[]): Promise<FakeMember> {
  if (!setup.all.includes(member)) {
    setup.enter(member);
  }

  for (const [index, kind] of kinds.entries()) {
    await setup.say(member, { type: 'publish', kind, sdp: 'offer', mid: String(index) });
    await setup.say(member, { type: 'media', kind, on: true });
  }

  setup.clock.skip(1_000);
  return member;
}

function message(fixture: { readonly message: MessageObject }): MessageObject {
  return fixture.message;
}

describe('parseLiveMessage', () => {
  it('reads every client message of the contract\'s fixtures', () => {
    for (const fixture of [
      liveFixtures.socketPublish,
      liveFixtures.socketMedia,
      liveFixtures.socketSpeaking,
      liveFixtures.socketHand,
      liveFixtures.socketPull,
      liveFixtures.socketLayer,
      liveFixtures.socketAnswer,
      liveFixtures.socketDrop,
      liveFixtures.socketStop,
      liveFixtures.socketLower,
      liveFixtures.socketRemove,
      liveFixtures.socketEnd,
    ]) {
      expect(fixture.direction).toBe('client');
      expect(fixture.endpoint).toBe('WebSocket /academy/live/socket');
      expect(parseLiveMessage(message(fixture))).toEqual(fixture.message);
    }
  });

  it('reads a pull of a voice or a screen with no layer', () => {
    expect(parseLiveMessage({ type: 'pull', participantId: pid(1), kind: 'mic', layer: null })).toEqual({
      type: 'pull',
      participantId: pid(1),
      kind: 'mic',
      layer: null,
    });
    expect(parseLiveMessage({ type: 'drop', mids: Array.from({ length: MAX_DROP }, (_, index) => String(index)) })).not.toBeNull();
  });

  it.each<[string, MessageObject]>([
    ['an unknown type', { type: 'chat', text: 'oi' }],
    ['a publish of an unknown kind', { type: 'publish', kind: 'audio', sdp: 'v=0', mid: '0' }],
    ['a publish without sdp', { type: 'publish', kind: 'mic', sdp: '', mid: '0' }],
    ['a publish with a bad mid', { type: 'publish', kind: 'mic', sdp: 'v=0', mid: '#' }],
    ['a publish with an extra key', { type: 'publish', kind: 'mic', sdp: 'v=0', mid: '0', extra: 1 }],
    ['a media without on', { type: 'media', kind: 'mic' }],
    ['a media of an unknown kind', { type: 'media', kind: 'video', on: true }],
    ['a speaking in text', { type: 'speaking', on: 'yes' }],
    ['a hand in text', { type: 'hand', up: 1 }],
    ['a camera pull without a layer', { type: 'pull', participantId: pid(1), kind: 'camera', layer: null }],
    ['a camera pull with an unknown layer', { type: 'pull', participantId: pid(1), kind: 'camera', layer: 'x' }],
    ['a voice pull with a layer', { type: 'pull', participantId: pid(1), kind: 'mic', layer: 'h' }],
    ['a pull of a bad participant', { type: 'pull', participantId: 'p-1', kind: 'mic', layer: null }],
    ['a pull of an unknown kind', { type: 'pull', participantId: pid(1), kind: 'audio', layer: null }],
    ['a pull without layer', { type: 'pull', participantId: pid(1), kind: 'mic' }],
    ['a layer of a bad mid', { type: 'layer', mid: '', layer: 'h' }],
    ['a layer of no layer', { type: 'layer', mid: '1', layer: null }],
    ['an answer without sdp', { type: 'answer' }],
    ['a drop of nothing', { type: 'drop', mids: [] }],
    ['a drop of too many', { type: 'drop', mids: Array.from({ length: MAX_DROP + 1 }, (_, index) => String(index)) }],
    ['a drop of a bad mid', { type: 'drop', mids: ['1', 'x y'] }],
    ['a drop of a number', { type: 'drop', mids: [1] }],
    ['a drop twice of a mid', { type: 'drop', mids: ['1', '1'] }],
    ['a drop that is no list', { type: 'drop', mids: '1' }],
    ['a stop of an unknown kind', { type: 'stop', participantId: pid(1), kind: 'hand' }],
    ['a stop of a bad participant', { type: 'stop', participantId: 'x', kind: 'mic' }],
    ['a lower of a bad participant', { type: 'lower', participantId: 'x' }],
    ['a remove with an extra key', { type: 'remove', participantId: pid(1), why: 'x' }],
    ['an end with a key', { type: 'end', now: true }],
  ])('refuses %s', (_name, object) => {
    expect(parseLiveMessage(object)).toBeNull();
  });
});

describe('liveStateOf and sampleOf', () => {
  it('writes socket.state.json from the people in the order they entered', () => {
    const at = (text: string): number => Date.parse(text);
    const members = [
      new FakeMember({
        ...person(0x2a3b4c5d, 'moderator', { nickname: 'lu', enteredAt: 4, cameraOn: true, cameraForwarded: true, handRaisedAt: at('2027-01-08T22:33:40Z') }),
        participantId: 'p-2a3b4c5d',
      }),
      new FakeMember({
        ...person(1, 'host', {
          nickname: 'prof_ana',
          enteredAt: 1,
          micOn: true,
          micForwarded: true,
          cameraOn: true,
          cameraForwarded: true,
          screenOn: true,
          screenMid: '2',
        }),
        participantId: 'p-0a1b2c3d',
      }),
      new FakeMember({ ...person(2, 'member', { nickname: 'joao', enteredAt: 2, handRaisedAt: at('2027-01-08T22:31:04Z') }), participantId: 'p-4e5f6a7b' }),
      new FakeMember({
        ...person(3, 'member', { nickname: 'mari', enteredAt: 3, micOn: true, micForwarded: true, cameraOn: true, cameraForwarded: true }),
        participantId: 'p-8c9d0e1f',
      }),
    ];

    expect(liveFixtures.socketState.direction).toBe('server');
    expect(liveStateOf(members)).toEqual(liveFixtures.socketState.message);
    expect(sampleOf(members, 2)).toEqual({ people: 4, sample: ['prof_ana', 'joao'] });
    expect(sampleOf(members.slice(2), 4)).toEqual({ people: 2, sample: ['joao', 'mari'] });
  });

  it('orders people who entered at once by their participant id, and lists no screen when the sharer has no track', () => {
    const a = new FakeMember(person(2, 'member', { enteredAt: 1, screenOn: true }));
    const b = new FakeMember(person(1, 'member', { enteredAt: 1 }));
    const state = liveStateOf([a, b]);

    expect(state).toEqual(expect.objectContaining({ forwarded: { mic: [], camera: [], screen: null } }));
    expect(sampleOf([a, b], 4).sample).toEqual(['pessoa1', 'pessoa2']);
  });
});

describe('AcademyRoom', () => {
  it('welcomes a person with socket.welcome.json\'s fields and closes their older socket with 4000', () => {
    const setup = roomWith();
    const first = setup.enter(new FakeMember(person(1)));
    const again = setup.enter(new FakeMember({ ...person(2), account: 'account-1', participantId: 'p-8c9d0e1f' }));

    expect(first.closed).toEqual([LIVE_CLOSE.replaced, 'replaced']);
    expect(again.sent[0]).toEqual({ ...liveFixtures.socketWelcome.message, title: ROOM.title, capacity: ROOM.capacity });
    expect(liveFixtures.socketWelcome.message.classId).toBe(ROOM.classId);
    expect(again.last()).toEqual(expect.objectContaining({ type: 'state' }));
    expect(setup.onPeople).toHaveBeenLastCalledWith(1);
  });

  it('tells the others when someone leaves', () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));
    const b = setup.enter(new FakeMember(person(2)));

    b.closed = [1000, ''];
    setup.room.leave(b);
    expect(a.last()).toEqual(expect.objectContaining({ type: 'state', people: [expect.objectContaining({ participantId: pid(1) })] }));
    expect(setup.onPeople).toHaveBeenLastCalledWith(1);
  });

  it('refuses what is not a message of the contract', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));

    await setup.say(a, null);
    expect(a.last()).toEqual({ type: 'refused', request: 'unknown', reason: 'invalid' });
    await setup.say(a, [1]);
    expect(a.last()).toEqual({ type: 'refused', request: 'unknown', reason: 'invalid' });
    await setup.say(a, { type: 'media', kind: 'mic' });
    expect(a.last()).toEqual({ type: 'refused', request: 'media', reason: 'invalid' });
  });

  it('publishes each track once, a screen anew for each share, answering published', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));

    await setup.say(a, message(liveFixtures.socketPublish));
    expect(a.last()).toEqual({ ...liveFixtures.socketPublished.message, sdp: 'answer-sdp' });
    expect(liveFixtures.socketPublished.direction).toBe('server');
    expect(setup.sfu.newSession).toHaveBeenCalledTimes(1);
    expect(setup.sfu.publish).toHaveBeenLastCalledWith('session-1', liveFixtures.socketPublish.message.sdp, '1', 'camera');
    expect(a.person.cameraMid).toBe('1');

    await setup.say(a, message(liveFixtures.socketPublish));
    expect(a.last()).toEqual({ type: 'refused', request: 'publish', reason: 'invalid' });

    await setup.say(a, { type: 'publish', kind: 'mic', sdp: 'offer', mid: '0' });
    expect(setup.sfu.publish).toHaveBeenLastCalledWith('session-1', 'offer', '0', 'mic');
    expect(setup.sfu.newSession).toHaveBeenCalledTimes(1);

    await setup.say(a, { type: 'publish', kind: 'screen', sdp: 'offer', mid: '2' });
    expect(setup.sfu.publish).toHaveBeenLastCalledWith('session-1', 'offer', '2', 'screen-1');
    await setup.say(a, { type: 'media', kind: 'screen', on: true });
    expect(a.person.sharedScreen).toBe(true);
    await setup.say(a, { type: 'media', kind: 'screen', on: false });
    expect(setup.sfu.close).toHaveBeenLastCalledWith('session-1', ['2']);
    expect(a.person.screenMid).toBeNull();

    await setup.say(a, { type: 'publish', kind: 'screen', sdp: 'offer', mid: '3' });
    expect(setup.sfu.publish).toHaveBeenLastCalledWith('session-1', 'offer', '3', 'screen-2');
  });

  it('turns the microphone and the camera on and off, sending state only on a change', async () => {
    const setup = roomWith();
    const a = await publisher(setup, setup.enter(new FakeMember(person(1))), ['mic', 'camera']);

    expect(a.person).toEqual(expect.objectContaining({ micOn: true, cameraOn: true, openedCamera: true, micForwarded: true, cameraForwarded: true }));
    const sent: number = a.sent.length;

    await setup.say(a, { type: 'media', kind: 'mic', on: true });
    await setup.say(a, { type: 'media', kind: 'camera', on: true });
    expect(a.sent).toHaveLength(sent);

    await setup.say(a, { type: 'speaking', on: true });
    await setup.say(a, { type: 'media', kind: 'mic', on: false });
    expect(a.person).toEqual(expect.objectContaining({ micOn: false, speaking: false, spokeAt: setup.clock.now(), micForwarded: false }));

    setup.clock.skip(1_000);
    await setup.say(a, { type: 'media', kind: 'camera', on: false });
    expect(a.person).toEqual(expect.objectContaining({ cameraOn: false, cameraOnAt: null, openedCamera: true, cameraForwarded: false }));
    await setup.say(a, { type: 'media', kind: 'mic', on: true });
    await setup.say(a, { type: 'media', kind: 'mic', on: false });
    expect(a.person.spokeAt).toBe(setup.clock.now() - 1_000);
  });

  it('shares one screen at a time: a new share stops the one before', async () => {
    const setup = roomWith();
    const a = await publisher(setup, setup.enter(new FakeMember(person(1))), ['screen']);
    const b = setup.enter(new FakeMember(person(2)));

    await setup.say(b, { type: 'media', kind: 'screen', on: true });
    expect(b.last()).toEqual({ type: 'refused', request: 'media', reason: 'not-published' });

    await setup.say(b, { type: 'publish', kind: 'screen', sdp: 'offer', mid: '0' });
    await setup.say(b, { type: 'media', kind: 'screen', on: true });
    expect(a.ofType('stopped')).toEqual([liveFixtures.socketStopped.message]);
    expect(a.person).toEqual(expect.objectContaining({ screenOn: false, screenMid: null, screenTrack: null, sharedScreen: true }));
    expect(setup.sfu.close).toHaveBeenCalledWith('session-1', ['0']);
    expect(liveStateOf(setup.all)).toEqual(expect.objectContaining({ forwarded: { mic: [], camera: [], screen: pid(2) } }));

    const sent: number = b.sent.length;

    await setup.say(b, { type: 'media', kind: 'screen', on: true });
    expect(b.sent).toHaveLength(sent);
  });

  it('turns a screen off quietly when its track is gone or the SFU fails', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1, 'member', { screenOn: true })));

    await setup.say(a, { type: 'media', kind: 'screen', on: false });
    expect(setup.sfu.close).not.toHaveBeenCalled();

    const b = await publisher(setup, setup.enter(new FakeMember(person(2))), ['screen']);

    setup.sfu.close.mockRejectedValueOnce(new Error('down'));
    await setup.say(b, { type: 'media', kind: 'screen', on: false });
    expect(b.person.screenOn).toBe(false);
  });

  it('counts speaking at most 4 times a second, only with the microphone on and only on a change', async () => {
    const setup = roomWith();
    const a = await publisher(setup, setup.enter(new FakeMember(person(1))), ['mic']);
    const quiet = setup.enter(new FakeMember(person(2)));

    await setup.say(quiet, message(liveFixtures.socketSpeaking));
    expect(quiet.person.speaking).toBe(false);

    await setup.say(a, { type: 'speaking', on: true });
    expect(a.person.speaking).toBe(true);
    await setup.say(a, { type: 'speaking', on: true });
    await setup.say(a, { type: 'speaking', on: false });
    await setup.say(a, { type: 'speaking', on: true });
    await setup.say(a, { type: 'speaking', on: false });
    expect(a.person.speaking).toBe(true);
    expect(a.person.speakingWindow[1]).toBe(5);

    setup.clock.skip(1_000);
    await setup.say(a, { type: 'speaking', on: false });
    expect(a.person.speaking).toBe(false);
    expect(a.person.speakingWindow).toEqual([setup.clock.now(), 1]);
  });

  it('forwards the 6 voices and the 6 cameras of who spoke most recently', async () => {
    const setup = roomWith();
    const people: FakeMember[] = [];

    for (let id = 1; id <= MAX_FORWARDED + 1; id += 1) {
      people.push(await publisher(setup, setup.enter(new FakeMember(person(id))), ['mic', 'camera']));
    }

    const last = people[MAX_FORWARDED];

    if (last === undefined) {
      throw new Error('missing');
    }

    expect(last.person).toEqual(expect.objectContaining({ micForwarded: false, cameraForwarded: false }));
    await setup.say(last, { type: 'speaking', on: true });
    expect(last.person).toEqual(expect.objectContaining({ micForwarded: true, cameraForwarded: true }));
    expect(people[0]?.person).toEqual(expect.objectContaining({ micForwarded: false, cameraForwarded: false }));
  });

  it('raises and lowers hands, keeping the first instant', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));

    await setup.say(a, message(liveFixtures.socketHand));
    const raised: number | null = a.person.handRaisedAt;

    expect(raised).toBe(setup.clock.now());
    setup.clock.skip(5_000);
    await setup.say(a, { type: 'hand', up: true });
    expect(a.person.handRaisedAt).toBe(raised);
    await setup.say(a, { type: 'hand', up: false });
    expect(a.person.handRaisedAt).toBeNull();
  });

  it('pulls a forwarded track at a layer, answers, changes the layer and drops it', async () => {
    const setup = roomWith();
    const host = await publisher(setup, setup.enter(new FakeMember(person(1, 'host'))), ['mic', 'camera']);
    const b = setup.enter(new FakeMember(person(2)));

    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'camera', layer: 'm' });
    expect(b.last()).toEqual({ type: 'pulled', participantId: pid(1), kind: 'camera', mid: '11', sdp: 'offer-sdp' });
    expect(setup.sfu.pull).toHaveBeenLastCalledWith('session-2', { sessionId: 'session-1', trackName: 'camera' }, 'm');
    expect(b.person.awaitingAnswer).toBe(true);

    await setup.say(b, message(liveFixtures.socketAnswer));
    expect(b.last()).toEqual(liveFixtures.socketRenegotiated.message);
    expect(setup.sfu.renegotiate).toHaveBeenCalledWith('session-2', liveFixtures.socketAnswer.message.sdp);
    await setup.say(b, message(liveFixtures.socketAnswer));
    expect(b.last()).toEqual({ type: 'refused', request: 'answer', reason: 'invalid' });

    setup.sfu.pull.mockResolvedValueOnce({ mid: '12', sdp: null });
    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'mic', layer: null });
    expect(b.person.awaitingAnswer).toBe(false);
    expect(setup.sfu.pull).toHaveBeenLastCalledWith('session-2', { sessionId: 'session-1', trackName: 'mic' }, null);

    await setup.say(b, { type: 'layer', mid: '11', layer: 'l' });
    expect(b.last()).toEqual(liveFixtures.socketRenegotiated.message);
    expect(setup.sfu.setLayer).toHaveBeenCalledWith('session-2', '11', 'l');
    expect(b.person.pulls).toEqual([
      { mid: '11', participantId: pid(1), kind: 'camera', layer: 'l' },
      { mid: '12', participantId: pid(1), kind: 'mic', layer: null },
    ]);

    await setup.say(b, message(liveFixtures.socketLayer));
    expect(b.last()).toEqual({ type: 'refused', request: 'layer', reason: 'invalid' });
    await setup.say(b, { type: 'layer', mid: '12', layer: 'h' });
    expect(b.last()).toEqual({ type: 'refused', request: 'layer', reason: 'invalid' });

    await setup.say(b, message(liveFixtures.socketDrop));
    expect(b.last()).toEqual({ type: 'refused', request: 'drop', reason: 'invalid' });
    await setup.say(b, { type: 'drop', mids: ['11', '12'] });
    expect(b.last()).toEqual({ ...liveFixtures.socketDropped.message, mids: ['11', '12'] });
    expect(setup.sfu.close).toHaveBeenLastCalledWith('session-2', ['11', '12']);
    expect(b.person.pulls).toEqual([]);
    expect(host.sent.some((each) => each.type === 'refused')).toBe(false);
  });

  it('answers socket.pull.json with socket.pulled.json', async () => {
    const setup = roomWith();
    const { message: pulled } = liveFixtures.socketPulled;

    await publisher(setup, setup.enter(new FakeMember({ ...person(1, 'host'), participantId: 'p-0a1b2c3d' })), ['camera']);
    const b = setup.enter(new FakeMember(person(2)));

    setup.sfu.pull.mockResolvedValueOnce({ mid: pulled.mid, sdp: pulled.sdp });
    await setup.say(b, message(liveFixtures.socketPull));
    expect(b.last()).toEqual(pulled);
  });

  it('pulls the screen being shared under its share\'s track name', async () => {
    const setup = roomWith();

    await publisher(setup, setup.enter(new FakeMember(person(1))), ['screen']);
    const b = setup.enter(new FakeMember(person(2)));

    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'screen', layer: null });
    expect(setup.sfu.pull).toHaveBeenLastCalledWith('session-2', { sessionId: 'session-1', trackName: 'screen-1' }, null);
    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'screen', layer: null });
    expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'invalid' });
  });

  it('refuses a pull of no one, of oneself, of an unpublished or unforwarded track', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));
    const b = setup.enter(new FakeMember(person(2)));

    await setup.say(b, message(liveFixtures.socketPull));
    expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'unknown-participant' });
    await setup.say(b, { type: 'pull', participantId: pid(2), kind: 'mic', layer: null });
    expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'invalid' });

    for (const kind of ['mic', 'camera', 'screen'] as const) {
      await setup.say(b, { type: 'pull', participantId: pid(1), kind, layer: kind === 'camera' ? 'h' : null });
      expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'not-published' });
    }

    a.save({ ...a.person, micMid: '0', cameraMid: '1', screenMid: '2', screenTrack: 'screen-1' });
    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'mic', layer: null });
    expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'not-published' });

    a.save({ ...a.person, sessionId: 'session-9' });

    for (const kind of ['mic', 'camera', 'screen'] as const) {
      await setup.say(b, { type: 'pull', participantId: pid(1), kind, layer: kind === 'camera' ? 'h' : null });
      expect(b.last()).toEqual(kind === 'mic' ? { ...liveFixtures.socketRefused.message, reason: 'not-forwarded' } : { type: 'refused', request: 'pull', reason: 'not-forwarded' });
    }
  });

  it('refuses a pull past the limit of a kind', async () => {
    const setup = roomWith();
    const a = await publisher(setup, setup.enter(new FakeMember(person(1))), ['mic']);

    a.save({ ...a.person, sessionId: 'session-1' });
    const b = setup.enter(new FakeMember(person(2)));

    b.save({
      ...b.person,
      pulls: Array.from({ length: 6 }, (_, index) => ({ mid: String(index + 20), participantId: pid(index + 30), kind: 'mic' as const, layer: null })),
    });
    await setup.say(b, { type: 'pull', participantId: pid(1), kind: 'mic', layer: null });
    expect(b.last()).toEqual({ type: 'refused', request: 'pull', reason: 'limit' });
  });

  it('runs one negotiation at a time and refuses a failed one with sfu', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));
    let release: (answer: string) => void = () => undefined;

    setup.sfu.publish.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const first: Promise<void> = setup.say(a, { type: 'publish', kind: 'mic', sdp: 'offer', mid: '0' });

    await Promise.resolve();
    await Promise.resolve();
    await setup.say(a, { type: 'publish', kind: 'camera', sdp: 'offer', mid: '1' });
    expect(a.last()).toEqual({ type: 'refused', request: 'publish', reason: 'busy' });
    release('answer');
    await first;
    expect(a.last()).toEqual({ type: 'published', kind: 'mic', sdp: 'answer' });

    setup.sfu.publish.mockRejectedValueOnce(new Error('down'));
    await setup.say(a, { type: 'publish', kind: 'camera', sdp: 'offer', mid: '1' });
    expect(a.last()).toEqual({ type: 'refused', request: 'publish', reason: 'sfu' });
    expect(a.person.busy).toBe(false);
  });

  it('lets a moderator stop a track, lower a hand and remove someone; a member may not', async () => {
    const setup = roomWith();
    const mod = setup.enter(new FakeMember(person(1, 'moderator')));
    const b = await publisher(setup, setup.enter(new FakeMember({ ...person(2), participantId: 'p-8c9d0e1f' })), ['mic', 'camera', 'screen']);
    const c = setup.enter(new FakeMember({ ...person(3), participantId: 'p-4e5f6a7b' }));

    await setup.say(c, message(liveFixtures.socketStop));
    expect(c.last()).toEqual({ type: 'refused', request: 'stop', reason: 'not-moderator' });

    await setup.say(mod, message(liveFixtures.socketStop));
    expect(b.person.cameraOn).toBe(false);
    expect(b.last()).toEqual({ type: 'stopped', kind: 'camera' });
    await setup.say(mod, { type: 'stop', participantId: 'p-8c9d0e1f', kind: 'mic' });
    expect(b.person.micOn).toBe(false);
    await setup.say(mod, { type: 'stop', participantId: 'p-8c9d0e1f', kind: 'screen' });
    expect(b.person.screenOn).toBe(false);
    expect(b.last()).toEqual(liveFixtures.socketStopped.message);
    await setup.say(mod, { type: 'stop', participantId: pid(9), kind: 'mic' });
    expect(mod.last()).toEqual({ type: 'refused', request: 'stop', reason: 'unknown-participant' });

    await setup.say(c, { type: 'hand', up: true });
    await setup.say(mod, message(liveFixtures.socketLower));
    expect(c.person.handRaisedAt).toBeNull();

    await setup.say(mod, message(liveFixtures.socketRemove));
    expect(c.closed).toEqual([LIVE_CLOSE.removed, 'removed']);
    expect(setup.sfu.close).not.toHaveBeenCalledWith(null, expect.anything());

    setup.sfu.close.mockRejectedValueOnce(new Error('down'));
    await setup.say(mod, { type: 'remove', participantId: 'p-8c9d0e1f' });
    expect(b.closed).toEqual([LIVE_CLOSE.removed, 'removed']);
    expect(setup.sfu.close).toHaveBeenLastCalledWith('session-1', ['0', '1']);
  });

  it('removes a person with a session but no track without calling the SFU', async () => {
    const setup = roomWith();
    const host = setup.enter(new FakeMember(person(1, 'host')));
    const b = setup.enter(new FakeMember(person(2, 'member', { sessionId: 'session-7' })));

    await setup.say(host, { type: 'remove', participantId: pid(2) });
    expect(b.closed).toEqual([LIVE_CLOSE.removed, 'removed']);
    expect(setup.sfu.close).not.toHaveBeenCalled();
  });

  it('lets the host end the class; anyone else is refused', async () => {
    const setup = roomWith();
    const host = setup.enter(new FakeMember(person(1, 'host')));
    const mod = setup.enter(new FakeMember(person(2, 'moderator')));

    await setup.say(mod, message(liveFixtures.socketEnd));
    expect(mod.last()).toEqual({ type: 'refused', request: 'end', reason: 'not-moderator' });
    expect(setup.end).not.toHaveBeenCalled();

    await setup.say(host, message(liveFixtures.socketEnd));
    expect(setup.end).toHaveBeenCalledTimes(1);
  });

  it('closes a socket with 4003 past 20 refused messages a minute, and counts anew after a minute', async () => {
    const setup = roomWith();
    const a = setup.enter(new FakeMember(person(1)));
    const b = setup.enter(new FakeMember(person(2)));

    for (let count = 0; count < MAX_REFUSALS_PER_MINUTE; count += 1) {
      await setup.say(a, null);
    }

    setup.clock.skip(60_000);
    await setup.say(a, null);
    expect(a.person.refusalWindow).toEqual([setup.clock.now(), 1]);

    for (let count = 0; count < MAX_REFUSALS_PER_MINUTE; count += 1) {
      await setup.say(a, null);
    }

    expect(a.closed).toEqual([LIVE_CLOSE.refusals, 'too many refused messages']);
    expect(b.last()).toEqual(expect.objectContaining({ type: 'state', people: [expect.objectContaining({ participantId: pid(2) })] }));
  });
});
