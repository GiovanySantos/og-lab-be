import type { AccountAdmission } from '../domain/join-request.js';
import type { Admission } from '../domain/limits.js';
import type { AccountLimiterOptions } from './in-memory-account-limiter.js';
import type { LimiterFactory } from './in-process-limiters.js';
import type { RateLimit } from './in-memory-rate-limiter.js';

/** The RPC methods of `RateLimiterObject`, as its stub exposes them. */
export interface RateLimiterRpc {
  take(rate: RateLimit, key: string): Promise<Admission>;
  check(rate: RateLimit, key: string): Promise<Admission>;
  record(rate: RateLimit, key: string): Promise<void>;
}

/** A join the object admitted is released by the account's id. */
export type RemoteJoinAdmission =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly retryAfterSeconds: number };

/** The RPC methods of `JoinLimiterObject`, as its stub exposes them. */
export interface JoinLimiterRpc {
  admit(options: AccountLimiterOptions, studentId: string): Promise<RemoteJoinAdmission>;
  release(studentId: string): Promise<void>;
}

/** The part of a Durable Object namespace binding this module uses. */
export interface ObjectNamespace<Id, Stub> {
  idFromName(name: string): Id;
  get(id: Id): Stub;
}

/**
 * The Workers runtime's limiters: one Durable Object per environment and
 * limiter (`prod:signInPerAddress`, `beta:joins`, …), so every isolate of
 * an environment shares one count and the two environments never share
 * one. A stub is opened per call, never kept across requests. A failed call
 * rejects, and the route answers 503 (fail closed).
 */
export function durableObjectLimiters<RateId, JoinId>(
  environment: string,
  rates: ObjectNamespace<RateId, RateLimiterRpc>,
  joins: ObjectNamespace<JoinId, JoinLimiterRpc>,
): LimiterFactory {
  return {
    attempts: (name, rate) => {
      const stub = (): RateLimiterRpc => rates.get(rates.idFromName(`${environment}:${name}`));

      return {
        take: (key) => stub().take(rate, key),
        check: (key) => stub().check(rate, key),
        record: (key) => stub().record(rate, key),
      };
    },
    joins: (options) => {
      const stub = (): JoinLimiterRpc => joins.get(joins.idFromName(`${environment}:joins`));

      return {
        admit: async (studentId): Promise<AccountAdmission> => {
          const admission: RemoteJoinAdmission = await stub().admit(options, studentId);

          if (!admission.admitted) {
            return admission;
          }

          let released = false;

          return {
            admitted: true,
            release: () => {
              if (!released) {
                released = true;
                // A lost release frees itself at the join deadline, inside the object.
                stub()
                  .release(studentId)
                  .catch(() => undefined);
              }
            },
          };
        },
      };
    },
  };
}
