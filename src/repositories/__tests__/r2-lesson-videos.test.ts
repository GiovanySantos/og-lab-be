import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { WHOLE_VIDEO } from '../../domain/academy-courses.js';
import { R2LessonVideos, R2VideoMismatchError, type VideoBucket } from '../r2-lesson-videos.js';

const KEY = 'vid/6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c03';

function bucketAnswering(answer: { size: number } | null) {
  const body = new ReadableStream<Uint8Array>();
  const cancel = jest.spyOn(body, 'cancel');
  const get = jest.fn<ReturnType<VideoBucket['get']>, Parameters<VideoBucket['get']>>(() =>
    Promise.resolve(answer === null ? null : { size: answer.size, body }),
  );

  return { bucket: { get }, body, cancel };
}

describe('R2LessonVideos', () => {
  it('reads the whole file when no range is asked', async () => {
    const { bucket, body } = bucketAnswering({ size: 100 });

    await expect(new R2LessonVideos(bucket).open(KEY, 100, WHOLE_VIDEO, fixedDeadline())).resolves.toEqual({
      start: 0,
      end: 99,
      size: 100,
      stream: body,
    });
    expect(bucket.get).toHaveBeenCalledWith(KEY, { range: { offset: 0, length: 100 } });
  });

  it('reads the bytes asked, cut at the end of the file', async () => {
    const { bucket } = bucketAnswering({ size: 100 });
    const videos = new R2LessonVideos(bucket);

    await expect(videos.open(KEY, 100, { start: 10, end: 19 }, fixedDeadline())).resolves.toMatchObject({ start: 10, end: 19 });
    expect(bucket.get).toHaveBeenLastCalledWith(KEY, { range: { offset: 10, length: 10 } });
    await expect(videos.open(KEY, 100, { start: 90, end: 500 }, fixedDeadline())).resolves.toMatchObject({ start: 90, end: 99 });
    expect(bucket.get).toHaveBeenLastCalledWith(KEY, { range: { offset: 90, length: 10 } });
    await expect(videos.open(KEY, 100, { start: 50, end: null }, fixedDeadline())).resolves.toMatchObject({ start: 50, end: 99 });
  });

  it('answers null when the file is gone', async () => {
    const { bucket } = bucketAnswering(null);

    await expect(new R2LessonVideos(bucket).open(KEY, 100, WHOLE_VIDEO, fixedDeadline())).resolves.toBeNull();
  });

  it('stops the read and fails when the file is not the one recorded', async () => {
    const { bucket, cancel } = bucketAnswering({ size: 101 });

    await expect(new R2LessonVideos(bucket).open(KEY, 100, WHOLE_VIDEO, fixedDeadline())).rejects.toThrow(R2VideoMismatchError);
    expect(cancel).toHaveBeenCalled();
  });

  it('asks nothing once the time is up', async () => {
    const { bucket } = bucketAnswering({ size: 100 });
    const deadline = fixedDeadline();

    deadline.abort();
    await expect(new R2LessonVideos(bucket).open(KEY, 100, WHOLE_VIDEO, deadline)).rejects.toThrow();
    expect(bucket.get).not.toHaveBeenCalled();
  });
});
