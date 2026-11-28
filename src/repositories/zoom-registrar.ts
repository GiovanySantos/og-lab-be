import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  DisplayNameRejectedError,
  RegistrantDeniedError,
  type MeetingRegistrar,
  type RegistrantRequest,
  type Registration,
} from '../domain/join-live-class.js';
import { DeadlineExceededError, type Clock, type Deadline } from '../domain/time.js';
import { ZoomResponseError, ZoomUncertainOutcomeError, type ZoomReply } from './zoom-api-port.js';

/** Zoom's cap on registrant POSTs per registrant and meeting per UTC day (`…/api/rate-limits/`). */
export const ZOOM_REGISTRANT_POSTS_PER_DAY = 3;
/**
 * `maxLength` of `first_name` in the body of `meetingRegistrantCreate`
 * (`POST /meetings/{meetingId}/registrants`) in Zoom's Meetings OpenAPI. It
 * is checked in UTF-16 code units, the stricter count: a name within it fits
 * whether Zoom counts code units or code points (confirm which).
 */
export const ZOOM_FIRST_NAME_MAX_LENGTH = 64;
export const ZOOM_REGISTRANTS_PAGE_SIZE = 300;
const LISTED_STATUSES = ['approved', 'pending', 'denied'] as const;

export type RegistrantRecord = {
  /** Zoom's registrant id; `null` while a registration is pending. */
  readonly registrantId: string | null;
  /** The UTC day, `YYYY-MM-DD`, that `postsCount` counts. */
  readonly postsDay: string;
  readonly postsCount: number;
};

/** One row per class and student, written only by the server. */
export interface RegistrantStore {
  find(classId: string, studentId: string, deadline: Deadline): Promise<RegistrantRecord | null>;
  /** Writes the row as pending, with the day's POST count, before a POST. */
  savePending(
    classId: string,
    studentId: string,
    posts: { readonly day: string; readonly count: number },
    deadline: Deadline,
  ): Promise<void>;
  saveRegistrantId(
    classId: string,
    studentId: string,
    registrantId: string,
    deadline: Deadline,
  ): Promise<void>;
  clearRegistrantId(classId: string, studentId: string, deadline: Deadline): Promise<void>;
}

export interface ZoomRegistrantsApi {
  get(path: string): Promise<ZoomReply>;
  post(path: string, body: JsonObject): Promise<ZoomReply>;
}

export interface RegistrantPseudonym {
  /** The opaque e-mail Zoom knows the student by. */
  emailFor(studentId: string): string;
}

export class RegistrationCapError extends Error {
  public constructor() {
    super("The registrant's daily registration cap is spent.");
  }
}

export class RegistrantRecoveryError extends Error {
  public constructor() {
    super('A registration whose outcome is unknown was not found.');
  }
}

export class RegistrantStatusError extends Error {
  public constructor() {
    super('The registrant is neither approved nor denied.');
  }
}

export type ZoomRegistrarDependencies = {
  /** The join's Zoom session. */
  readonly zoom: ZoomRegistrantsApi;
  readonly store: RegistrantStore;
  readonly pseudonym: RegistrantPseudonym;
  readonly clock: Clock;
  /** The join's deadline, for the store's calls. */
  readonly deadline: Deadline;
  readonly postsPerDay?: number;
  readonly pageSize?: number;
};

type FoundRegistrant = {
  readonly id: string;
  readonly status: string;
  readonly joinUrl: string | null;
};

/**
 * Registers the student on the class's meeting under a pseudonymous e-mail
 * with `auto_approve`, and reads the registrant token (`tk`) from its join
 * URL. A POST whose outcome is unknown is never repeated: the registrant is
 * looked up in the meeting's listing instead. A display name longer than
 * Zoom's `first_name` allows is never posted.
 */
export class ZoomRegistrar implements MeetingRegistrar {
  private readonly postsPerDay: number;
  private readonly pageSize: number;

  public constructor(private readonly dependencies: ZoomRegistrarDependencies) {
    this.postsPerDay = dependencies.postsPerDay ?? ZOOM_REGISTRANT_POSTS_PER_DAY;
    this.pageSize = dependencies.pageSize ?? ZOOM_REGISTRANTS_PAGE_SIZE;
  }

  public async ensureRegistered(request: RegistrantRequest): Promise<Registration> {
    const { store, pseudonym, deadline } = this.dependencies;
    const userEmail: string = pseudonym.emailFor(request.studentId);
    const record: RegistrantRecord | null = await store.find(
      request.classId,
      request.studentId,
      deadline,
    );

    if (record !== null && record.registrantId !== null) {
      const known: FoundRegistrant | null = await this.readRegistrant(
        request.meetingNumber,
        record.registrantId,
      );

      if (known !== null) {
        // Just read by id: a missing join URL is not read again.
        return {
          registrantToken: await this.admit(request.meetingNumber, known, false),
          userEmail,
        };
      }

      // Deleted at Zoom: register again, within the day's cap.
      await store.clearRegistrantId(request.classId, request.studentId, deadline);

      return this.register(request, userEmail, record, false);
    }

    // A pending row means an earlier POST may have registered the student.
    return this.register(request, userEmail, record, record !== null);
  }

  private async register(
    request: RegistrantRequest,
    userEmail: string,
    record: RegistrantRecord | null,
    listFirst: boolean,
  ): Promise<Registration> {
    const { zoom, store, clock, deadline } = this.dependencies;

    if (listFirst) {
      const listed: FoundRegistrant | null = await this.findListed(request, userEmail);

      if (listed !== null) {
        return { registrantToken: await this.admit(request.meetingNumber, listed), userEmail };
      }
    }

    // Zoom would refuse the POST, so it is not sent and no POST is counted.
    if (request.displayName.length > ZOOM_FIRST_NAME_MAX_LENGTH) {
      console.warn('[live] display name longer than Zoom first_name allows');
      throw new DisplayNameRejectedError();
    }

    const today: string = new Date(clock.now()).toISOString().slice(0, 10);
    const postsToday: number = record?.postsDay === today ? record.postsCount : 0;

    if (postsToday >= this.postsPerDay) {
      throw new RegistrationCapError();
    }

    await store.savePending(
      request.classId,
      request.studentId,
      { day: today, count: postsToday + 1 },
      deadline,
    );

    let reply: ZoomReply;

    try {
      reply = await zoom.post(`/meetings/${request.meetingNumber}/registrants`, {
        email: userEmail,
        first_name: request.displayName,
        auto_approve: true,
      });
    } catch (error) {
      if (!(error instanceof ZoomUncertainOutcomeError || error instanceof DeadlineExceededError)) {
        throw error;
      }

      const listed: FoundRegistrant | null = await this.findListed(request, userEmail);

      if (listed === null) {
        throw new RegistrantRecoveryError();
      }

      return { registrantToken: await this.admit(request.meetingNumber, listed), userEmail };
    }

    const created: JsonObject | null = reply.status === 201 ? asObject(reply.body) : null;
    const registrantId: string | null =
      created === null ? null : readString(created, 'registrant_id');

    if (created === null || registrantId === null) {
      throw new ZoomResponseError();
    }

    await store.saveRegistrantId(request.classId, request.studentId, registrantId, deadline);

    // Premise (confirm): the 201 is approved and carries join_url.
    return {
      registrantToken: await this.admit(request.meetingNumber, {
        id: registrantId,
        status: 'approved',
        joinUrl: readString(created, 'join_url'),
      }),
      userEmail,
    };
  }

  /** The registrant by id, or `null` when Zoom no longer has it. */
  private async readRegistrant(
    meetingNumber: string,
    registrantId: string,
  ): Promise<FoundRegistrant | null> {
    const reply: ZoomReply = await this.dependencies.zoom.get(
      `/meetings/${meetingNumber}/registrants/${encodeURIComponent(registrantId)}`,
    );

    if (reply.status === 404) {
      return null;
    }

    const registrant: JsonObject | null = reply.status === 200 ? asObject(reply.body) : null;
    const status: string | null = registrant === null ? null : readString(registrant, 'status');

    if (registrant === null || status === null) {
      throw new ZoomResponseError();
    }

    return { id: registrantId, status, joinUrl: readString(registrant, 'join_url') };
  }

  /** Searches every listed status, every page, for the pseudonymous e-mail. */
  private async findListed(
    request: RegistrantRequest,
    userEmail: string,
  ): Promise<FoundRegistrant | null> {
    const wanted: string = userEmail.toLowerCase();

    for (const status of LISTED_STATUSES) {
      let pageToken = '';

      do {
        const query = new URLSearchParams({ status, page_size: String(this.pageSize) });

        if (pageToken !== '') {
          query.set('next_page_token', pageToken);
        }

        const reply: ZoomReply = await this.dependencies.zoom.get(
          `/meetings/${request.meetingNumber}/registrants?${query.toString()}`,
        );
        const page: JsonObject | null = reply.status === 200 ? asObject(reply.body) : null;
        const registrants: JsonValue[] | null =
          page === null ? null : asArray(page['registrants']);

        if (page === null || registrants === null) {
          throw new ZoomResponseError();
        }

        for (const entry of registrants) {
          const registrant: JsonObject | null = asObject(entry);
          const email: string | null =
            registrant === null ? null : readString(registrant, 'email');
          const id: string | null = registrant === null ? null : readString(registrant, 'id');

          if (registrant !== null && id !== null && email?.toLowerCase() === wanted) {
            await this.dependencies.store.saveRegistrantId(
              request.classId,
              request.studentId,
              id,
              this.dependencies.deadline,
            );

            return { id, status, joinUrl: readString(registrant, 'join_url') };
          }
        }

        pageToken = readString(page, 'next_page_token') ?? '';
      } while (pageToken !== '');
    }

    return null;
  }

  /**
   * The registrant token of an approved registrant. Without a join URL, the
   * registrant is read by id once, unless `mayRead` is false because it was
   * just read by id.
   */
  private async admit(
    meetingNumber: string,
    registrant: FoundRegistrant,
    mayRead = true,
  ): Promise<string> {
    if (registrant.status === 'denied') {
      throw new RegistrantDeniedError();
    }

    if (registrant.status !== 'approved') {
      console.warn(`[live] registrant status: ${loggableStatus(registrant.status)}`);
      throw new RegistrantStatusError();
    }

    if (registrant.joinUrl !== null) {
      return registrantTokenOf(registrant.joinUrl);
    }

    const current: FoundRegistrant | null = mayRead
      ? await this.readRegistrant(meetingNumber, registrant.id)
      : null;

    if (current === null) {
      throw new ZoomResponseError();
    }

    return this.admit(meetingNumber, current, false);
  }
}

/** `tk` from the registrant's join URL (confirm); the URL itself goes nowhere. */
function registrantTokenOf(joinUrl: string): string {
  let token: string | null;

  try {
    token = new URL(joinUrl).searchParams.get('tk');
  } catch {
    throw new ZoomResponseError();
  }

  if (token === null || token === '') {
    throw new ZoomResponseError();
  }

  return token;
}

/** Zoom's statuses are short words; anything else is not logged as is. */
function loggableStatus(status: string): string {
  return /^[a-z_]{1,20}$/.test(status) ? status : 'unrecognised';
}
