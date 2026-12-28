import type { Admission, AttemptLimiter } from './limits.js';
import type { ClientAddress } from './sessions.js';
import { authenticate, type AccessContext, type AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** What the tester picked under «O que aconteceu». */
export const BETA_REPORT_KINDS = ['broken', 'confusing', 'idea'] as const;

export type BetaReportKind = (typeof BETA_REPORT_KINDS)[number];

/** The kinds of a step of the «caixa-preta», the app's own journal (beta v1). */
export const BETA_STEP_KINDS = ['page', 'tap', 'request', 'error', 'notice', 'network', 'visibility'] as const;

export type BetaStepKind = (typeof BETA_STEP_KINDS)[number];

export type BetaStep = {
  /** Milliseconds since the first step kept (the journal survives a reload). */
  readonly at: number;
  readonly kind: BetaStepKind;
  readonly text: string;
  /** A failed request, an error or a failure notice on screen. */
  readonly bad: boolean;
};

export type BetaDeviceFact = {
  readonly label: string;
  readonly value: string;
};

/** What the app read when the tester pressed «Enviar relato». */
export type BetaReportContext = {
  /** The app's build, as the app names it. */
  readonly appVersion: string;
  readonly device: readonly BetaDeviceFact[];
  readonly steps: readonly BetaStep[];
};

/** One report as the app sends it (beta v1), checked by `betaReportProblem`. */
export type BetaReportInput = {
  /** The id the app gave the report, so a retry from the outbox is stored once. */
  readonly clientId: string;
  readonly kind: BetaReportKind;
  /** «Você conseguiu continuar?»: `true` when not; `null` when not answered. */
  readonly blocked: boolean | null;
  readonly text: string;
  /** The tester's own pending `message` image, or `null`. */
  readonly imageId: string | null;
  /** The page's path, without its query string. */
  readonly page: string;
  readonly context: BetaReportContext;
};

/** The report as it is stored: the input plus what the backend adds. */
export type BetaReportRecord = BetaReportInput & {
  /** `null` for a report sent without a session. */
  readonly author: { readonly userId: string; readonly sessionId: string } | null;
  readonly fingerprint: string;
};

export type StoredBetaReport = {
  /** `R-0042`. */
  readonly reference: string;
  /** `false` when the client id was already stored. */
  readonly created: boolean;
};

/** The database refused to attach the image: not the account's own pending message image. */
export class BetaImageRefusedError extends Error {
  public constructor() {
    super('The image cannot be attached to the report.');
  }
}

export interface BetaReportStore {
  /** Throws `BetaImageRefusedError` when the image cannot be attached. */
  create(report: BetaReportRecord, deadline: Deadline): Promise<StoredBetaReport>;
}

export const MAX_TEXT = 4000;
export const MAX_PAGE = 200;
export const MAX_STEPS = 80;
export const MAX_STEP_TEXT = 200;
export const MAX_DEVICE_FACTS = 20;
export const MAX_FACT_LABEL = 40;
export const MAX_FACT_VALUE = 200;
export const MAX_APP_VERSION = 40;
/** A day, in milliseconds: a step later than this after the first one is off its shape. */
export const MAX_STEP_AT = 86_400_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A path: no query string, no fragment, no space. */
const PAGE = /^\/[A-Za-z0-9\-._~/%@:+]*$/;
/** Text the tester can read: no control character but none at all. */
const PRINTABLE = /^[^\p{Cc}]*$/u;
const VERSION = /^[A-Za-z0-9._+-]*$/;

function length(text: string): number {
  return Array.from(text).length;
}

function printable(text: string, max: number, min = 0): boolean {
  const size: number = length(text);
  return size >= min && size <= max && PRINTABLE.test(text);
}

/** The text as stored: NFC, trimmed, line breaks kept. */
export function normalizeText(text: string): string {
  return text.normalize('NFC').trim();
}

/** Whether `text` fits once normalized: 1 to 4000 code points, no control character but line breaks and tabs. */
function isReportText(text: string): boolean {
  const size: number = length(text);
  return size >= 1 && size <= MAX_TEXT && /^[^\p{Cc}]*$/u.test(text.replace(/[\n\r\t]/g, ''));
}

/** `null` when the report fits beta v1; otherwise why not, for the logs of the tests. */
export function betaReportProblem(input: BetaReportInput): string | null {
  const { context } = input;

  if (!UUID.test(input.clientId)) {
    return 'clientId';
  }
  if (!isReportText(normalizeText(input.text))) {
    return 'text';
  }
  if (input.imageId !== null && !UUID.test(input.imageId)) {
    return 'imageId';
  }
  if (input.page.length > MAX_PAGE || !PAGE.test(input.page)) {
    return 'page';
  }
  if (context.appVersion.length > MAX_APP_VERSION || !VERSION.test(context.appVersion)) {
    return 'appVersion';
  }
  if (
    context.device.length > MAX_DEVICE_FACTS ||
    !context.device.every((fact) => printable(fact.label, MAX_FACT_LABEL, 1) && printable(fact.value, MAX_FACT_VALUE))
  ) {
    return 'device';
  }
  if (
    context.steps.length > MAX_STEPS ||
    !context.steps.every(
      (step) => Number.isSafeInteger(step.at) && step.at >= 0 && step.at <= MAX_STEP_AT && printable(step.text, MAX_STEP_TEXT),
    )
  ) {
    return 'steps';
  }

  return null;
}

/** A path as a route template: every segment that is not a plain word becomes `:id`. */
export function pageTemplate(page: string): string {
  const segments: string[] = page
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => (/^[a-z][a-z-]{0,39}$/.test(segment) ? segment : ':id'));

  return `/${segments.join('/')}`;
}

/**
 * What groups the same failure (beta v1, «Grouping»): the page's template and
 * the first failing request (method, route template, status) or the first
 * error's class; else the page and the kind. Computed here, never by the app.
 */
export function fingerprintOf(input: BetaReportInput): string {
  const page: string = pageTemplate(input.page);

  for (const step of input.context.steps) {
    if (!step.bad) {
      continue;
    }

    if (step.kind === 'request') {
      const line: string | undefined = /^[A-Z]+ \S+ → (\d{3}|sem resposta)/.exec(step.text)?.[0];

      if (line !== undefined) {
        const failure: string = line.replace(/^(\S+) (\S+) → /, (_all, method: string, path: string) => `${method} ${pageTemplate(path)} `);

        return `${page} ${failure}`.slice(0, 300);
      }
    }

    if (step.kind === 'error') {
      return `${page} ${/^[\w$.]+/.exec(step.text)?.[0] ?? 'Error'}`.slice(0, 300);
    }
  }

  return `${page} ${input.kind}`;
}

export type BetaReportOutcome =
  | { readonly kind: 'stored'; readonly report: StoredBetaReport }
  | { readonly kind: 'invalid-input' }
  | { readonly kind: 'image-refused' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type BetaReportDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: BetaReportStore;
  /** Per account: 10 reports an hour. */
  readonly memberLimiter: AttemptLimiter;
  /** Per address, for a report sent without a session: 5 an hour. */
  readonly addressLimiter: AttemptLimiter;
};

/**
 * `POST /beta/reports` (beta v1): a tester's report, with or without a
 * session. A token that is missing, invalid or refused leaves the report
 * without an account, counted by the address and with no image, so a
 * broken session still reports. The access context's refusals are not
 * told apart here: the report is the same either way.
 */
export class BetaReportService {
  public constructor(private readonly dependencies: BetaReportDependencies) {}

  public async report(
    accessToken: string | null,
    address: ClientAddress | null,
    input: BetaReportInput,
    deadline: Deadline,
  ): Promise<BetaReportOutcome> {
    const { authentication, store, memberLimiter, addressLimiter } = this.dependencies;
    const member: AccessContext | null = await authenticate(authentication, accessToken, deadline);
    let admission: Admission;

    if (member !== null) {
      admission = await memberLimiter.take(member.id);
    } else if (input.imageId !== null) {
      return { kind: 'image-refused' };
    } else if (address === null) {
      return { kind: 'invalid-input' };
    } else {
      admission = await addressLimiter.take(address.key);
    }

    if (!admission.admitted) {
      return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
    }

    if (betaReportProblem(input) !== null) {
      return { kind: 'invalid-input' };
    }

    const record: BetaReportRecord = {
      ...input,
      text: normalizeText(input.text),
      author: member === null ? null : { userId: member.id, sessionId: member.sessionId },
      fingerprint: fingerprintOf(input),
    };

    try {
      return { kind: 'stored', report: await store.create(record, deadline) };
    } catch (error) {
      if (error instanceof BetaImageRefusedError) {
        return { kind: 'image-refused' };
      }

      throw error;
    }
  }
}
