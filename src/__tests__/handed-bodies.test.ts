import { HandedBodies } from '../handed-bodies.js';

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start: (controller) => {
      controller.enqueue(Buffer.from(text));
      controller.close();
    },
  });
}

describe('HandedBodies', () => {
  it('puts the kept stream in the app\'s answer, with its length and every other header', async () => {
    const bodies = new HandedBodies();
    const headers = new Headers({ ...bodies.keep(streamOf('abcdef'), 6), 'Content-Type': 'video/mp4', 'Content-Length': '0' });
    const answer: Response = bodies.complete(new Response(null, { status: 206, headers }));

    expect(answer.status).toBe(206);
    expect([...answer.headers]).toEqual([
      ['content-length', '6'],
      ['content-type', 'video/mp4'],
    ]);
    await expect(answer.text()).resolves.toBe('abcdef');
  });

  it('tells two answers apart, whichever ends first', async () => {
    const bodies = new HandedBodies();
    const [first, second] = ['first', 'second'].map((text) => new Headers(bodies.keep(streamOf(text), text.length)));

    await expect(bodies.complete(new Response(null, { headers: second ?? {} })).text()).resolves.toBe('second');
    await expect(bodies.complete(new Response(null, { headers: first ?? {} })).text()).resolves.toBe('first');
  });

  it('leaves every other answer as it is, and gives a stream only once', () => {
    const bodies = new HandedBodies();
    const plain = new Response('{}');

    expect(bodies.complete(plain)).toBe(plain);

    const answer = new Response(null, { headers: bodies.keep(streamOf('a'), 1) });

    expect(bodies.complete(answer)).not.toBe(answer);
    expect(bodies.complete(answer)).toBe(answer);
  });
});
