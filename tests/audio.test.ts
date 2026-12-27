import { expect, test } from "vitest";
import { isAudible } from "../server/src/audio/pcm.ts";
import { readWav, writeWav } from "../server/src/audio/wav.ts";
import { tone } from "./helpers.ts";

test("a WAV file survives writing and reading", () => {
  const pcm = tone(100, 24000);
  expect(readWav(writeWav(pcm, 24000))).toEqual({ pcm, sampleRate: 24000, channels: 1 });
});

test("the WAV header has the values other players rely on", () => {
  const wav = writeWav(Buffer.alloc(4800), 24000);
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
  expect(wav.readUInt32LE(28)).toBe(48000); // bytes per second
  expect(wav.readUInt32LE(40)).toBe(4800); // audio bytes
});

test("extra chunks before the audio are skipped", () => {
  const pcm = tone(20, 16000);
  const wav = writeWav(pcm, 16000);
  // An odd-length chunk is followed by one padding byte. ffmpeg adds chunks like this.
  const extra = Buffer.from("LIST\x03\x00\x00\x00abc\x00", "latin1");
  const withExtra = Buffer.concat([wav.subarray(0, 36), extra, wav.subarray(36)]);
  expect(readWav(withExtra).pcm).toEqual(pcm);
});

test("a file that is not a WAV is rejected", () => {
  expect(() => readWav(Buffer.from("this is not audio at all"))).toThrow(/not a WAV/i);
});

test("a WAV that is not 16-bit PCM is rejected", () => {
  const wav = writeWav(Buffer.alloc(100), 16000);
  wav.writeUInt16LE(3, 20); // 3 = floating point
  expect(() => readWav(wav)).toThrow(/16-bit PCM/);
});

test("isAudible tells speech-level sound from silence", () => {
  expect(isAudible(tone(100, 16000))).toBe(true);
  expect(isAudible(Buffer.alloc(3200))).toBe(false);
  expect(isAudible(Buffer.alloc(0))).toBe(false);
});
