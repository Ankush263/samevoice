import { isAudible } from "../audio/pcm.ts";
import type { Translator } from "./Translator.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const CHUNK_MS = 100;
const CHUNK_BYTES = 3200; // 100 ms at 16 kHz, 2 bytes per sample

const QUIET_MS = 5_000; // finished once nothing new has arrived for this long
const NO_REPLY_MS = 10_000; // give up if nothing arrives at all
const MAX_EXTRA_MS = 45_000; // never wait longer than this after the recording ends

export interface TranslationResult {
  audio: Buffer;
  originalText: string;
  translatedText: string;
  /** From the first speech sent to the first translated speech heard. Null if none came. */
  firstAudioMs: number | null;
}

/**
 * Plays a recording into a translator at normal speaking speed, like a live mic would,
 * then sends silence until the translation has finished arriving.
 */
export async function translatePcm(translator: Translator, pcm16k: Buffer): Promise<TranslationResult> {
  const audio: Buffer[] = [];
  let originalText = "";
  let translatedText = "";
  let speechAt: number | undefined;
  let firstAudioAt: number | undefined;
  let lastReplyAt: number | undefined;
  let failure: Error | undefined;

  translator.onAudio = (pcm) => {
    audio.push(pcm);
    if (!isAudible(pcm)) return;
    lastReplyAt = Date.now();
    firstAudioAt ??= lastReplyAt;
  };
  translator.onOriginalText = (text) => {
    originalText += text;
    lastReplyAt = Date.now();
  };
  translator.onTranslatedText = (text) => {
    translatedText += text;
    lastReplyAt = Date.now();
  };
  translator.onError = (err) => {
    failure = err;
  };

  try {
    await translator.open();
    const startedAt = Date.now();
    const recordingEndsAt = startedAt + (pcm16k.length / CHUNK_BYTES) * CHUNK_MS;

    for (let i = 0; ; i++) {
      if (failure) throw failure;

      const now = Date.now();
      const waited = now - Math.max(recordingEndsAt, lastReplyAt ?? 0);
      const limit = lastReplyAt === undefined ? NO_REPLY_MS : QUIET_MS;
      if (waited >= limit || now - recordingEndsAt >= MAX_EXTRA_MS) break;

      // Past the end of the recording the slice is empty, which leaves pure silence.
      const chunk = Buffer.alloc(CHUNK_BYTES);
      chunk.set(pcm16k.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
      if (speechAt === undefined && isAudible(chunk)) speechAt = now;
      translator.sendAudio(chunk);

      // Aim for exact clock times, so small timer errors do not add up.
      await sleep(Math.max(0, startedAt + (i + 1) * CHUNK_MS - Date.now()));
    }
  } finally {
    translator.close();
  }

  return {
    audio: Buffer.concat(audio),
    originalText,
    translatedText,
    firstAudioMs: speechAt !== undefined && firstAudioAt !== undefined ? firstAudioAt - speechAt : null,
  };
}
