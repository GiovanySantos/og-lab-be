import { createHmac } from 'node:crypto';
import type { RegistrantPseudonym } from './zoom-registrar.js';

/**
 * The student's opaque e-mail at Zoom: the first 32 hex characters of
 * HMAC-SHA256 of the Supabase user id under a server-only key, at a domain
 * OGLAB controls (Zoom's ISV secondary-id format). Zoom never sees the
 * student's own e-mail.
 */
export class HmacRegistrantPseudonym implements RegistrantPseudonym {
  public constructor(
    private readonly key: string,
    private readonly domain: string,
  ) {}

  public emailFor(studentId: string): string {
    const digest: string = createHmac('sha256', this.key).update(studentId, 'utf8').digest('hex');

    return `${digest.slice(0, 32)}@${this.domain}`;
  }
}
