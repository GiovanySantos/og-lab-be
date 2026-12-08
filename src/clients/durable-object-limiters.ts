import { createHash } from 'node:crypto';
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

/** Each rate limiter of an environment is spread over this many Durable Objects (M-1). */
export const LIMITER_SHARDS = 8;

/**
 * A limiter key as an object sees it: the SHA-256 of the key, in hex, so no
 * address or e-mail is ever stored in a Durable Object (L-6), and the shard
 * that holds it, from the hash's first four bytes.
 */
export function shardedKey(key: string, shards: number): { readonly hash: string; readonly shard: number } {
  const digest: Buffer = createHash('sha256').update(key, 'utf8').digest();

  return { hash: digest.toString('hex'), shard: digest.readUInt32BE(0) % shards };
}

/**
 * The Workers runtime's limiters: each rate limiter of an environment is
 * `shards` Durable Objects (`prod:signInPerAddress:0` … `:7`), and a key goes
 * to the shard its hash picks, so every isolate of an environment shares one
 * count per key, the two environments never share one, and the key cap of
 * one object holds per shard (M-1). The join limiter is one object per
 * environment (`beta:joins`). A stub is opened per call, never kept across
 * requests. A failed call rejects, and the route answers 503 (fail closed).
 */
export function durableObjectLimiters<RateId, JoinId>(
  environment: string,
  rates: ObjectNamespace<RateId, RateLimiterRpc>,
  joins: ObjectNamespace<JoinId, JoinLimiterRpc>,
  shards: number = LIMITER_SHARDS,
): LimiterFactory {
  return {
    attempts: (name, rate) => {
      const call = <T>(key: string, method: (stub: RateLimiterRpc, hash: string) => Promise<T>): Promise<T> => {
        const { hash, shard } = shardedKey(key, shards);

        return method(rates.get(rates.idFromName(`${environment}:${name}:${String(shard)}`)), hash);
      };

      return {
        take: (key) => call(key, (stub, hash) => stub.take(rate, hash)),
        check: (key) => call(key, (stub, hash) => stub.check(rate, hash)),
        record: (key) => call(key, (stub, hash) => stub.record(rate, hash)),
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
