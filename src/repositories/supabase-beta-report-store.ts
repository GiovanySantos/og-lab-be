import type { JsonObject } from '../clients/json.js';
import { BetaImageRefusedError, type BetaReportRecord, type BetaReportStore, type StoredBetaReport } from '../domain/beta-reports.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { flagOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

const REFERENCE = /^R-\d{4,}$/;

/**
 * `beta_report_create` of `20261228203117`, called under the service role.
 * OGB01, the image that cannot be attached, is the one refusal.
 */
export class SupabaseBetaReportStore implements BetaReportStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async create(report: BetaReportRecord, deadline: Deadline): Promise<StoredBetaReport> {
    const context: JsonObject = {
      appVersion: report.context.appVersion,
      device: report.context.device.map((fact) => ({ label: fact.label, value: fact.value })),
      steps: report.context.steps.map((step) => ({ at: step.at, kind: step.kind, text: step.text, bad: step.bad })),
    };

    try {
      const answer: JsonObject = objectOf(
        await this.functions.rpc(
          'beta_report_create',
          {
            p_user: report.author?.userId ?? null,
            p_session: report.author?.sessionId ?? null,
            p_client: report.clientId,
            p_kind: report.kind,
            p_blocked: report.blocked,
            p_body: report.text,
            p_image: report.imageId,
            p_page: report.page,
            p_fingerprint: report.fingerprint,
            p_context: context,
          },
          deadline,
        ),
      );
      const reference: string = textOf(answer, 'reference');

      if (!REFERENCE.test(reference)) {
        throw new SupabaseResponseError();
      }

      return { reference, created: flagOf(answer, 'created') };
    } catch (error) {
      if (error instanceof SupabaseRestError && error.code === 'OGB01') {
        throw new BetaImageRefusedError();
      }

      throw error;
    }
  }
}
