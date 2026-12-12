import type { AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** How a browser error reached the app: a thrown error or an unhandled promise rejection. */
export const CLIENT_ERROR_KINDS = ['error', 'rejection'] as const;

export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

/**
 * One error a member's browser met in the app (telemetry v1, owner,
 * 2026-12-12: the plan's decision 2). It names nobody: the page is a route
 * template, the class a name, the frames the app's own bundle positions; no
 * message, URL, query string or user agent is ever accepted.
 */
export type ClientErrorReport = {
  readonly kind: ClientErrorKind;
  /** `TypeError`, or `NonError` for a thrown value that is not an Error. */
  readonly errorClass: string;
  /** `function@file:line` frames of the app's own bundle, innermost first, joined by ` < `; or empty. */
  readonly frames: string;
  /** The app's route template, such as `/diarios/:id`. */
  readonly page: string;
};

/** Where a report goes: Workers Analytics Engine on Workers, a log line on Node. Never awaited. */
export interface ClientErrorSink {
  record(environment: string, report: ClientErrorReport): void;
}

export type ClientErrorDependencies = {
  readonly authentication: AuthenticationDependencies;
  /** 20 reports per minute per account: a broken page must not spend the day's writes. */
  readonly limiter: AttemptLimiter;
  readonly sink: ClientErrorSink;
  /** The environment the router serves, written with each report. */
  readonly environment: string;
};

const ERROR_CLASS = /^[A-Za-z_$][\w$.]{0,79}$/;
const FRAMES = /^[\w.$<>@: -]{0,400}$/;
const PAGE = /^\/[\w\-/:?*]{0,119}$/;

/** A report off these shapes is refused whole (400): a client cannot slip free text in. */
export function isClientErrorReport(report: ClientErrorReport): boolean {
  return (
    CLIENT_ERROR_KINDS.includes(report.kind) &&
    ERROR_CLASS.test(report.errorClass) &&
    FRAMES.test(report.frames) &&
    PAGE.test(report.page)
  );
}

/**
 * `POST /telemetry/client-errors`: a signed-in member's browser reports an
 * error it met. The gate is a `signed-in` page's, then the account's limit;
 * the report is handed to the sink and the answer never waits for it.
 */
export class ClientErrorService {
  public constructor(private readonly dependencies: ClientErrorDependencies) {}

  public admit(accessToken: string | null, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiter } = this.dependencies;

    return admitMember({ authentication, limiter }, accessToken, false, deadline);
  }

  public record(report: ClientErrorReport): void {
    this.dependencies.sink.record(this.dependencies.environment, report);
  }
}
