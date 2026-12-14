import type { JsonValue } from '../clients/json.js';
import { MeetingServiceError } from '../domain/live-schedule.js';

/**
 * What the Zoom repositories expect of a Zoom API session: the reply they
 * read and the failures they tell apart. The Zoom client implements it, so
 * no repository imports the client itself. Every failure is the domain's
 * `MeetingServiceError`, told apart in the logs by its own name.
 */

/** A 2xx or 4xx answer other than 429. The body is never logged. */
export type ZoomReply = {
  readonly status: number;
  readonly body: JsonValue | null;
};

/** A failure after which a sent request may still have taken effect at Zoom. */
export class ZoomUncertainOutcomeError extends MeetingServiceError {}

export class ZoomTimeoutError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('A Zoom call timed out.');
  }
}

export class ZoomNetworkError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('A Zoom call failed before a response arrived.');
  }
}

export class ZoomServerError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('Zoom answered with a server error.');
  }
}

export class ZoomRateLimitError extends MeetingServiceError {
  public constructor() {
    super('Zoom rate-limited the account.');
  }
}

export class ZoomResourceRateLimitError extends MeetingServiceError {
  public constructor() {
    super('Zoom rate-limited this registrant or resource.');
  }
}

export class ZoomCircuitOpenError extends MeetingServiceError {
  public constructor() {
    super('Zoom calls are paused by the circuit breaker.');
  }
}

export class ZoomAuthError extends MeetingServiceError {
  public constructor() {
    super('The Zoom access token request failed.');
  }
}

export class ZoomResponseError extends MeetingServiceError {
  public constructor() {
    super('Zoom returned an unexpected response.');
  }
}
