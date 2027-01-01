import capUpdated from '../../../contracts/academy-live/v1/cap.updated.json';
import classCancelled from '../../../contracts/academy-live/v1/class.cancelled.json';
import classCreated from '../../../contracts/academy-live/v1/class.created.json';
import classReleased from '../../../contracts/academy-live/v1/class.released.json';
import courseNotFound from '../../../contracts/academy-live/v1/course-not-found.json';
import forbidden from '../../../contracts/academy-live/v1/forbidden.json';
import hostNotFound from '../../../contracts/academy-live/v1/host-not-found.json';
import invalidInput from '../../../contracts/academy-live/v1/invalid-input.json';
import liveEmpty from '../../../contracts/academy-live/v1/live.empty.json';
import liveNext from '../../../contracts/academy-live/v1/live.next.json';
import liveNow from '../../../contracts/academy-live/v1/live.now.json';
import manageDefault from '../../../contracts/academy-live/v1/manage.default.json';
import manageEmpty from '../../../contracts/academy-live/v1/manage.empty.json';
import nicknameRequired from '../../../contracts/academy-live/v1/nickname-required.json';
import notFound from '../../../contracts/academy-live/v1/not-found.json';
import notPending from '../../../contracts/academy-live/v1/not-pending.json';
import notifyNextCleared from '../../../contracts/academy-live/v1/notify-next.cleared.json';
import notifyNextSet from '../../../contracts/academy-live/v1/notify-next.set.json';
import previewFits from '../../../contracts/academy-live/v1/preview.fits.json';
import previewOver from '../../../contracts/academy-live/v1/preview.over.json';
import rateLimited from '../../../contracts/academy-live/v1/rate-limited.json';
import reminderCleared from '../../../contracts/academy-live/v1/reminder.cleared.json';
import reminderSet from '../../../contracts/academy-live/v1/reminder.set.json';
import roomClosed from '../../../contracts/academy-live/v1/room-closed.json';
import roomFull from '../../../contracts/academy-live/v1/room-full.json';
import roomPaused from '../../../contracts/academy-live/v1/room-paused.json';
import socketAnswer from '../../../contracts/academy-live/v1/socket.answer.json';
import socketDrop from '../../../contracts/academy-live/v1/socket.drop.json';
import socketDropped from '../../../contracts/academy-live/v1/socket.dropped.json';
import socketEnd from '../../../contracts/academy-live/v1/socket.end.json';
import socketHand from '../../../contracts/academy-live/v1/socket.hand.json';
import socketLayer from '../../../contracts/academy-live/v1/socket.layer.json';
import socketLower from '../../../contracts/academy-live/v1/socket.lower.json';
import socketMedia from '../../../contracts/academy-live/v1/socket.media.json';
import socketPublish from '../../../contracts/academy-live/v1/socket.publish.json';
import socketPublished from '../../../contracts/academy-live/v1/socket.published.json';
import socketPull from '../../../contracts/academy-live/v1/socket.pull.json';
import socketPulled from '../../../contracts/academy-live/v1/socket.pulled.json';
import socketRefused from '../../../contracts/academy-live/v1/socket.refused.json';
import socketRemove from '../../../contracts/academy-live/v1/socket.remove.json';
import socketRenegotiated from '../../../contracts/academy-live/v1/socket.renegotiated.json';
import socketSpeaking from '../../../contracts/academy-live/v1/socket.speaking.json';
import socketState from '../../../contracts/academy-live/v1/socket.state.json';
import socketStop from '../../../contracts/academy-live/v1/socket.stop.json';
import socketStopped from '../../../contracts/academy-live/v1/socket.stopped.json';
import socketWelcome from '../../../contracts/academy-live/v1/socket.welcome.json';
import startsInPast from '../../../contracts/academy-live/v1/starts-in-past.json';
import ticketDefault from '../../../contracts/academy-live/v1/ticket.default.json';
import unavailable from '../../../contracts/academy-live/v1/unavailable.json';

// The academy-live v1 fixtures (contracts/academy-live/v1, written in og-lab-fe
// on 2026-12-31 and copied byte for byte); only tests import them.

/** Every fixture of academy-live v1, by a camelCase name of its file. */
export const liveFixtures = {
  capUpdated,
  classCancelled,
  classCreated,
  classReleased,
  courseNotFound,
  forbidden,
  hostNotFound,
  invalidInput,
  liveEmpty,
  liveNext,
  liveNow,
  manageDefault,
  manageEmpty,
  nicknameRequired,
  notFound,
  notPending,
  notifyNextCleared,
  notifyNextSet,
  previewFits,
  previewOver,
  rateLimited,
  reminderCleared,
  reminderSet,
  roomClosed,
  roomFull,
  roomPaused,
  socketAnswer,
  socketDrop,
  socketDropped,
  socketEnd,
  socketHand,
  socketLayer,
  socketLower,
  socketMedia,
  socketPublish,
  socketPublished,
  socketPull,
  socketPulled,
  socketRefused,
  socketRemove,
  socketRenegotiated,
  socketSpeaking,
  socketState,
  socketStop,
  socketStopped,
  socketWelcome,
  startsInPast,
  ticketDefault,
  unavailable,
};

/** Every fixture by its file name, so a test can tell none is left unchecked. */
export const LIVE_FIXTURE_FILES: ReadonlyMap<string, object> = new Map<string, object>([
  ['cap.updated.json', capUpdated],
  ['class.cancelled.json', classCancelled],
  ['class.created.json', classCreated],
  ['class.released.json', classReleased],
  ['course-not-found.json', courseNotFound],
  ['forbidden.json', forbidden],
  ['host-not-found.json', hostNotFound],
  ['invalid-input.json', invalidInput],
  ['live.empty.json', liveEmpty],
  ['live.next.json', liveNext],
  ['live.now.json', liveNow],
  ['manage.default.json', manageDefault],
  ['manage.empty.json', manageEmpty],
  ['nickname-required.json', nicknameRequired],
  ['not-found.json', notFound],
  ['not-pending.json', notPending],
  ['notify-next.cleared.json', notifyNextCleared],
  ['notify-next.set.json', notifyNextSet],
  ['preview.fits.json', previewFits],
  ['preview.over.json', previewOver],
  ['rate-limited.json', rateLimited],
  ['reminder.cleared.json', reminderCleared],
  ['reminder.set.json', reminderSet],
  ['room-closed.json', roomClosed],
  ['room-full.json', roomFull],
  ['room-paused.json', roomPaused],
  ['socket.answer.json', socketAnswer],
  ['socket.drop.json', socketDrop],
  ['socket.dropped.json', socketDropped],
  ['socket.end.json', socketEnd],
  ['socket.hand.json', socketHand],
  ['socket.layer.json', socketLayer],
  ['socket.lower.json', socketLower],
  ['socket.media.json', socketMedia],
  ['socket.publish.json', socketPublish],
  ['socket.published.json', socketPublished],
  ['socket.pull.json', socketPull],
  ['socket.pulled.json', socketPulled],
  ['socket.refused.json', socketRefused],
  ['socket.remove.json', socketRemove],
  ['socket.renegotiated.json', socketRenegotiated],
  ['socket.speaking.json', socketSpeaking],
  ['socket.state.json', socketState],
  ['socket.stop.json', socketStop],
  ['socket.stopped.json', socketStopped],
  ['socket.welcome.json', socketWelcome],
  ['starts-in-past.json', startsInPast],
  ['ticket.default.json', ticketDefault],
  ['unavailable.json', unavailable],
]);
