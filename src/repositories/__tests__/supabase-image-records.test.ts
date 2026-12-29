import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { CleanImage } from '../../domain/media.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseImageCleanupReadings, SupabaseImageRecords } from '../supabase-image-records.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const IMAGE: CleanImage = { bytes: new Uint8Array(482_113), contentType: 'image/jpeg', width: 2048, height: 1536 };
const STORED: JsonObject = {
  id: ID,
  use: 'message',
  contentType: 'image/jpeg',
  bytes: 482_113,
  width: 2048,
  height: 1536,
  expiresAt: '2026-12-22T15:00:00.000Z',
};

function recordsAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { records: new SupabaseImageRecords({ rpc }), rpc };
}

describe('SupabaseImageRecords', () => {
  it('creates a pending image with media_image_create', async () => {
    const { records, rpc } = recordsAnswering(STORED);
    const deadline = fixedDeadline();

    await expect(records.create(USER, ID, 'message', IMAGE, deadline)).resolves.toEqual(STORED);
    expect(rpc).toHaveBeenCalledWith(
      'media_image_create',
      { p_user: USER, p_id: ID, p_use: 'message', p_content_type: 'image/jpeg', p_bytes: 482_113, p_width: 2048, p_height: 1536 },
      deadline,
    );
  });

  it.each([
    null,
    [],
    { ...STORED, use: 'cover' },
    { ...STORED, id: '' },
    { ...STORED, id: 3 },
    { ...STORED, contentType: 'image/gif' },
    { ...STORED, bytes: 0 },
    { ...STORED, width: 1.5 },
    { ...STORED, height: '2' },
    { ...STORED, expiresAt: null },
  ])('fails a created image off its shape: %p', async (value) => {
    await expect(recordsAnswering(value).records.create(USER, ID, 'message', IMAGE, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads whether the account may read an image', async () => {
    const { records, rpc } = recordsAnswering('image/png');

    await expect(records.readable(USER, ID, fixedDeadline())).resolves.toBe('image/png');
    expect(rpc).toHaveBeenCalledWith('media_image_readable', { p_user: USER, p_id: ID }, expect.anything());
    await expect(recordsAnswering(null).records.readable(USER, ID, fixedDeadline())).resolves.toBeNull();
    await expect(recordsAnswering('text/html').records.readable(USER, ID, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads whether the account may send library images', async () => {
    const { records, rpc } = recordsAnswering(true);

    await expect(records.allowsLibrary(USER, fixedDeadline())).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('media_library_allowed', { p_user: USER }, expect.anything());
    await expect(recordsAnswering(false).records.allowsLibrary(USER, fixedDeadline())).resolves.toBe(false);
    await expect(recordsAnswering(null).records.allowsLibrary(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('discards a pending image, and fails when no row changed', async () => {
    const { records, rpc } = recordsAnswering(1);

    await records.discard(USER, ID, fixedDeadline());
    expect(rpc).toHaveBeenCalledWith('media_image_discard', { p_user: USER, p_id: ID }, expect.anything());
    await expect(recordsAnswering(0).records.discard(USER, ID, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('lists the due ids', async () => {
    const { records, rpc } = recordsAnswering([ID]);

    await expect(records.due(200, fixedDeadline())).resolves.toEqual([ID]);
    expect(rpc).toHaveBeenCalledWith('media_images_due', { p_limit: 200 }, expect.anything());
  });

  it.each([null, {}, [3], [ID, null]])('fails a due list off its shape: %p', async (value) => {
    await expect(recordsAnswering(value).records.due(200, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('forgets removed images and answers how many rows went', async () => {
    const { records, rpc } = recordsAnswering(2);

    await expect(records.forget([ID, USER], fixedDeadline())).resolves.toBe(2);
    expect(rpc).toHaveBeenCalledWith('media_image_forget', { p_ids: [ID, USER] }, expect.anything());
    await expect(recordsAnswering(0).records.forget([], fixedDeadline())).resolves.toBe(0);
  });

  it.each([null, '2', 1.5, -1])('fails a forget count off its shape: %p', async (value) => {
    await expect(recordsAnswering(value).records.forget([ID], fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});

describe('SupabaseImageCleanupReadings', () => {
  function readingsAnswering(value: JsonValue | null) {
    const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

    return { readings: new SupabaseImageCleanupReadings({ rpc }), rpc };
  }

  it('reads media_cleanup_counts', async () => {
    const { readings, rpc } = readingsAnswering({ awaitingRemoval: 0, expiredPending: 4 });
    const deadline = fixedDeadline();

    await expect(readings.counts(deadline)).resolves.toEqual({ awaitingRemoval: 0, expiredPending: 4 });
    expect(rpc).toHaveBeenCalledWith('media_cleanup_counts', {}, deadline);
  });

  it.each([null, [], { awaitingRemoval: 0 }, { awaitingRemoval: -1, expiredPending: 0 }, { awaitingRemoval: 0, expiredPending: '2' }, { awaitingRemoval: 0.5, expiredPending: 0 }])(
    'fails counts off their shape: %p',
    async (value) => {
      await expect(readingsAnswering(value).readings.counts(fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
    },
  );
});
