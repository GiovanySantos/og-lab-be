import type { NicknameDirectory } from '../domain/join-live-class.js';
import type { ProfileStore } from '../domain/profiles.js';
import type { Deadline } from '../domain/time.js';

/** The nickname a live class join gives Zoom, read through `profile_get` (LGPD, 2026-12-22). */
export class SupabaseNicknameDirectory implements NicknameDirectory {
  public constructor(private readonly profiles: Pick<ProfileStore, 'read'>) {}

  public async nicknameOf(userId: string, deadline: Deadline): Promise<string | null> {
    return (await this.profiles.read(userId, deadline)).nickname;
  }
}
