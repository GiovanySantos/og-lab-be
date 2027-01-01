# 2027-01-01: The server removes a lesson video's metadata itself, part by part, before R2 sees a byte

Decided by:
- The owner (2027-01-01): OG Lab cleans a lesson video's metadata itself, as it does a photo's; the Mestre is never made responsible for it and never refused for it. Nothing with metadata is ever stored in R2 or served, and nothing is re-encoded. This replaces the "refuse, never rewrite" rule of `docs/decisions/2027-01-01-academy-video-uploads.md` for metadata; the form checks stay.
- The backend worker of that thread settled the technique below. The owner can reverse it.

## The technique

- **Overwrite, never move.** A box the server does not keep becomes `free` with its length kept and its payload zeroed, and a field it does not keep is zeroed in place. No byte moves, so every chunk offset of the index (`stco`, `co64`) stays valid and nothing is re-encoded.
- **Cleaned at the part, not after the join.** The Worker reads each part whole (at most 10 MiB), cleans it and only then hands it to R2's `uploadPart`; a `FixedLengthStream` is no longer needed. Part 1 must hold `ftyp` and the whole `moov` (the app's converter writes faststart with the `moov` reserved first). `cleanFirstPart` (`src/domain/mp4.ts`) walks it, checks the form, cleans it and answers a plan: `mediaAt` (where the one `mdat` starts, right after the `moov`) and at most 4,096 byte ranges of the rest of the file to zero. The plan is stored in `academy_videos.clean_plan` (`20270101165000`, additive) and `applyCleanPlan` applies it to every later part by its offset.
- **Order.** A later part sent before part 1 is stored is `OGK10` → 409 `parts-missing.json`, reused rather than a new error (the app already answers it by sending what is missing). A part 1 sent again with bytes that give another plan forgets the later parts, which were cleaned by the old plan; the same plan keeps them, so a retried part 1 costs nothing.
- **A refusal at part 1.** A file not of the lesson's form (not faststart, a `moov` past 10 MiB, fragmented, no H.264 8-bit track up to 1280×720, a sound track that is not AAC, more than 4,096 ranges, a media part over 4 GiB) is recorded failed, aborted in R2 and answered 422 `video-invalid.json` with its reason; no byte is stored.
- **The final check stays.** On completing, `checkLessonVideo` reads the first 10 MiB of the stored object once and runs the same walk without writing: if it would still change a byte of the index or the `mdat` header, the file is refused as `unreadable` (a bug of ours, since part 1 passed the same walk), deleted and recorded failed. The zeroed ranges are not read again, for the CPU.

## What is cleaned

- **Boxes kept** (every other is freed): under `moov` `mvhd` and `trak` (`mvex` is refused as fragmented); under `trak` `tkhd`, `edts` (`elst`) and `mdia`; under `mdia` `mdhd`, `hdlr` and `minf`; under `minf` `vmhd`, `smhd`, `hdlr`, `dinf` (`dref`, each entry self-contained, the rest of it zeroed) and `stbl`; under `stbl` `stsd`, `stts`, `ctts`, `cslg`, `stss`, `stps`, `sdtp`, `stsc`, `stsz`, `stco`, `co64`, `sgpd`, `sbgp`; in an `avc1`/`avc3` entry `avcC`, `btrt`, `colr` (`nclx`/`nclc` only, never an ICC profile), `pasp`, `clap`, `fiel`; in an `mp4a` entry `esds`, `btrt`. So `udta`, `meta`, `uuid`, `ilst`, `©xyz`, `loci`, `cprt`, `free`/`skip` with content and the like are freed wherever they are; top-level boxes before the `moov` other than `ftyp` are freed too.
- **Fields zeroed**: the creation and modification times of `mvhd`, `tkhd` and `mdhd`; `mdhd`'s language becomes `und`; a handler's name and its QuickTime maker field; a visual entry's vendor, quality and compressor name; a sound entry's vendor.
- **Tracks**: only the first video track (H.264) and the first sound track (AAC) are kept; every other track (a GPS or timecode track, a second camera, a second audio) is freed, and its chunks, read from its own `stsc` and `stsz`, are zeroed.
- **Media**: the 8-byte `mdat` header is rewritten to run to the end of the file, the bytes between it and the first kept chunk are zeroed, and everything after the last kept chunk (a trailing `udta`, `meta` or second `moov`) is zeroed.

## The CPU

The free plan gives 10 ms of CPU per request. Under Node 24, for a synthetic 2-hour 720p file (216,000 video and 337,500 audio samples in 14,400 chunks per track, a 2.5 MB `moov`, 1.28 GB): part 1's walk and cleaning took about 4.9 ms cold (4.4 ms of CPU) and 2.2–2.5 ms warm, with a 47-byte plan; a later part 0.02–0.1 ms; the final check 0.7 ms cold. With a removed extra track of 3,600 chunks: 10.2 ms cold, 5.7 ms warm, 3,601 ranges (an 80 KB plan).

A first version that walked every sample of the kept tracks took 29–34 ms cold (a chunk-sorting one about 25 ms), so the kept tracks are read in O(1): their span runs from the first chunk offset to the last chunk plus its samples. The 4,096-range cap bounds the removed tracks' cost.

## Limits, left open

- **Gaps between kept chunks are not zeroed.** Bytes inside the kept tracks' span that no kept chunk reads (left by a muxer between chunks) stay as they are; the app's converter writes none. Zeroing them would need every chunk of the kept tracks sorted, the 25 ms version.
- **The bitstream is not touched.** The encoder's identity inside the samples (x264's SEI text, an encoder name in the audio) stays; it names software, not the person or the place. Removing it would mean parsing the H.264 NAL units of every sample.
- A real-file check with ffmpeg (title, location, artist, creation time, handler names, a second video and an extra audio track, cleaned in 3 MB parts) left ffprobe with no tag and two streams in `und`, decoded with no error, and the video and audio frames' MD5s equal to the original's.
