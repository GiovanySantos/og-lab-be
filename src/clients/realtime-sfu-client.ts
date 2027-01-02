import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import type { AcademySfu } from '../domain/academy-room.js';
import type { VoiceSfu } from '../domain/voice-room.js';
import { timedCall, type HttpFetch, type HttpRequest, type HttpResult } from './http.js';
import { asArray, asObject, readString, type JsonObject, type JsonValue } from './json.js';

export const REALTIME_API_URL = 'https://rtc.live.cloudflare.com/v1';
/** Each SFU call's own budget: the API answers in well under a second. */
export const REALTIME_TIMEOUT_MS = 10_000;

export type RealtimeSfuOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** `REALTIME_APP_ID`: the Realtime SFU application's id. */
  readonly appId: string;
  /** `REALTIME_APP_TOKEN`: the application's secret; never logged, never sent to a browser. */
  readonly appToken: string;
  readonly timeoutMs?: number;
  /** Where the API lives; Cloudflare's own when absent. */
  readonly baseUrl?: string;
  /** Told of each call the API refused: which call, its HTTP status and `errorCode`, never an id, SDP or the token. */
  readonly report?: (failure: RealtimeSfuFailure) => void;
};

/** A call the API refused, as `report` hears of it. */
export type RealtimeSfuFailure = {
  /** The call with its session id replaced, such as `sessions/:id/tracks/new`. */
  readonly call: string;
  readonly status: number;
  readonly errorCode: string | null;
};

/** The SFU refused a call or answered something unexpected. Fixed text: no SDP or id reaches a log. */
export class RealtimeSfuError extends Error {
  public constructor() {
    super('The Realtime SFU call failed.');
  }
}

/**
 * Cloudflare Realtime SFU's Connection API (`rtc.live.cloudflare.com/v1`),
 * through `timedCall`, so no redirect is followed and every call has its
 * own timeout. A request-level or per-track `errorCode` rejects.
 */
export class RealtimeSfuClient implements VoiceSfu, AcademySfu {
  public constructor(private readonly options: RealtimeSfuOptions) {}

  public async newSession(): Promise<string> {
    const body: JsonObject = await this.call('POST', 'sessions/new', null);
    const sessionId: string | null = readString(body, 'sessionId');

    if (sessionId === null) {
      throw new RealtimeSfuError();
    }

    return sessionId;
  }

  public async publish(sessionId: string, offerSdp: string, mid: string, trackName: string): Promise<string> {
    const body: JsonObject = await this.call('POST', `sessions/${sessionId}/tracks/new`, {
      sessionDescription: { type: 'offer', sdp: offerSdp },
      tracks: [{ location: 'local', mid, trackName }],
    });

    firstTrackOf(body);

    return sdpOf(body, 'answer');
  }

  /**
   * Adds another session's track. With `preferredRid` (an Academia camera),
   * the SFU forwards that simulcast layer and, when it is not sent, the next
   * one the publisher sends (`ridNotAvailable`); without, voice v1's call.
   */
  public async pull(
    sessionId: string,
    remote: { readonly sessionId: string; readonly trackName: string },
    preferredRid: string | null = null,
  ): Promise<{ readonly mid: string; readonly sdp: string | null }> {
    const track: JsonObject = { location: 'remote', sessionId: remote.sessionId, trackName: remote.trackName };
    const body: JsonObject = await this.call('POST', `sessions/${sessionId}/tracks/new`, {
      tracks: [preferredRid === null ? track : { ...track, simulcast: simulcastOf(preferredRid) }],
    });
    const mid: string | null = readString(firstTrackOf(body), 'mid');

    if (mid === null) {
      throw new RealtimeSfuError();
    }

    return { mid, sdp: body['requiresImmediateRenegotiation'] === true ? sdpOf(body, 'offer') : null };
  }

  /** Changes the simulcast layer of the camera pulled at `mid` (`tracks/update`). */
  public async setLayer(sessionId: string, mid: string, rid: string): Promise<void> {
    const body: JsonObject = await this.call('PUT', `sessions/${sessionId}/tracks/update`, {
      tracks: [{ mid, simulcast: simulcastOf(rid) }],
    });

    if ((asArray(body['tracks']) ?? []).some((track) => readString(asObject(track) ?? {}, 'errorCode') !== null)) {
      throw new RealtimeSfuError();
    }
  }

  public async renegotiate(sessionId: string, answerSdp: string): Promise<void> {
    await this.call('PUT', `sessions/${sessionId}/renegotiate`, {
      sessionDescription: { type: 'answer', sdp: answerSdp },
    });
  }

  public async close(sessionId: string, mids: readonly string[]): Promise<void> {
    const body: JsonObject = await this.call('PUT', `sessions/${sessionId}/tracks/close`, {
      tracks: mids.map((mid) => ({ mid })),
      force: true,
    });

    // A track already closed counts as closed (close_track_error).
    for (const track of asArray(body['tracks']) ?? []) {
      const code: string | null = readString(asObject(track) ?? {}, 'errorCode');

      if (code !== null && code !== 'close_track_error') {
        throw new RealtimeSfuError();
      }
    }
  }

  private async call(method: HttpRequest['method'], path: string, payload: JsonValue | null): Promise<JsonObject> {
    const { appId, appToken } = this.options;
    const deadline: RunningDeadline = startDeadline(this.options.clock, this.options.timeoutMs ?? REALTIME_TIMEOUT_MS);
    let result: HttpResult;

    try {
      result = await timedCall(
        this.options.fetch,
        this.options.clock,
        `${this.options.baseUrl ?? REALTIME_API_URL}/apps/${appId}/${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${appToken}`,
            Accept: 'application/json',
            ...(payload === null ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(payload === null ? {} : { body: JSON.stringify(payload) }),
        },
        deadline,
        this.options.timeoutMs ?? REALTIME_TIMEOUT_MS,
      );
    } finally {
      deadline.stop();
    }

    const body: JsonObject | null = asObject(result.body ?? undefined);

    const errorCode: string | null = body === null ? null : readString(body, 'errorCode');

    if (result.status < 200 || result.status >= 300 || body === null || errorCode !== null) {
      this.options.report?.({ call: path.replace(/^sessions\/[^/]+\//, 'sessions/:id/'), status: result.status, errorCode });
      throw new RealtimeSfuError();
    }

    return body;
  }
}

/**
 * A simulcast choice: the preferred layer, kept under a constrained
 * bandwidth (`priorityOrdering: none`), and the next one in the
 * publisher's order when it is not sent (`ridNotAvailable: asciibetical`).
 */
function simulcastOf(preferredRid: string): JsonObject {
  return { preferredRid, priorityOrdering: 'none', ridNotAvailable: 'asciibetical' };
}

/** The answer's first track, when it has tracks and none has an error, or the call fails. */
function firstTrackOf(body: JsonObject): JsonObject {
  const tracks: JsonObject[] = (asArray(body['tracks']) ?? []).map((track) => asObject(track) ?? {});
  const [first] = tracks;

  if (first === undefined || tracks.some((track) => readString(track, 'errorCode') !== null)) {
    throw new RealtimeSfuError();
  }

  return first;
}

function sdpOf(body: JsonObject, type: 'offer' | 'answer'): string {
  const description: JsonObject = asObject(body['sessionDescription']) ?? {};
  const sdp: string | null = readString(description, 'sdp');

  if (description['type'] !== type || sdp === null) {
    throw new RealtimeSfuError();
  }

  return sdp;
}
