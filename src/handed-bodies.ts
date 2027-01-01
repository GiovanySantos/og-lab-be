import { randomUUID } from 'node:crypto';

/** Names a kept stream between the app and the entry; it never leaves the Worker. */
export const HANDED_HEADER = 'x-oglab-handed-body';

/**
 * Long bodies that the Worker's entry sends in the place of the app's empty
 * answer (ported from og-lab-be PR #46): a lesson's video. A stream the app
 * reads costs processor time for every block, and the app's answers on
 * Workers do not wait for a slow reader: a whole video would go over the
 * free plan's 10 ms and pile up in memory. Passed on untouched, the engine
 * carries it, at the reader's pace, and stops the source when the reader
 * leaves.
 */
export class HandedBodies {
  private readonly kept = new Map<string, { readonly stream: ReadableStream<Uint8Array>; readonly length: number }>();

  /** Keeps a stream of `length` bytes; the headers go in the app's answer. */
  public readonly keep = (stream: ReadableStream<Uint8Array>, length: number): Readonly<Record<string, string>> => {
    const id: string = randomUUID();

    this.kept.set(id, { stream, length });

    return { [HANDED_HEADER]: id };
  };

  /** The app's answer with the stream it handed over, if any. */
  public complete(answer: Response): Response {
    const id: string = answer.headers.get(HANDED_HEADER) ?? '';
    const body = this.kept.get(id);

    if (body === undefined) {
      return answer;
    }

    const headers = new Headers(answer.headers);

    this.kept.delete(id);
    headers.delete(HANDED_HEADER);
    headers.set('Content-Length', String(body.length));

    return new Response(body.stream, { status: answer.status, headers });
  }
}
