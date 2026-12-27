import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Translator } from "../server/src/translate/Translator.ts";
import { translatePcm } from "../server/src/translate/translatePcm.ts";
import { tone } from "./helpers.ts";

class FakeTranslator implements Translator {
  sent: { at: number; pcm: Buffer }[] = [];
  closed = false;
  onAudio = (_: Buffer) => {};
  onOriginalText = (_: string) => {};
  onTranslatedText = (_: string) => {};
  onError = (_: Error) => {};
  async open() {}
  sendAudio(pcm: Buffer) {
    this.sent.push({ at: Date.now(), pcm });
  }
  close() {
    this.closed = true;
  }
}

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

test("sends 100 ms chunks at real-time speed, padding the last one", async () => {
  const t = new FakeTranslator();
  const speech = tone(250, 16000);
  const done = translatePcm(t, speech);
  await vi.advanceTimersByTimeAsync(250);
  expect(t.sent.map((c) => c.at)).toEqual([0, 100, 200]);
  expect(t.sent.map((c) => c.pcm.length)).toEqual([3200, 3200, 3200]);
  expect(Buffer.concat(t.sent.map((c) => c.pcm)).subarray(0, speech.length)).toEqual(speech);
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
});

test("measures delay from the first speech to the first audible translation", async () => {
  const t = new FakeTranslator();
  // Half a second of silence first: it must not count as delay.
  const done = translatePcm(t, Buffer.concat([Buffer.alloc(16000), tone(500, 16000)]));
  setTimeout(() => t.onAudio(Buffer.alloc(4800)), 700); // silent output, ignored
  setTimeout(() => t.onAudio(tone(100, 24000)), 1700);
  await vi.advanceTimersByTimeAsync(60_000);
  expect((await done).firstAudioMs).toBe(1200);
});

test("keeps listening after the file ends, then returns all audio and text and closes", async () => {
  const t = new FakeTranslator();
  const done = translatePcm(t, tone(100, 16000));
  setTimeout(() => t.onOriginalText("hel"), 500);
  setTimeout(() => t.onOriginalText("lo"), 600);
  setTimeout(() => t.onTranslatedText("হ্যালো"), 700);
  setTimeout(() => t.onAudio(tone(100, 24000)), 3000);
  setTimeout(() => t.onAudio(tone(50, 24000)), 6000);
  await vi.advanceTimersByTimeAsync(60_000);
  const result = await done;
  expect(result.originalText).toBe("hello");
  expect(result.translatedText).toBe("হ্যালো");
  expect(result.audio).toEqual(Buffer.concat([tone(100, 24000), tone(50, 24000)]));
  expect(t.closed).toBe(true);
});

test("gives up, rather than hanging, when nothing comes back", async () => {
  const t = new FakeTranslator();
  const done = translatePcm(t, tone(100, 16000));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await done).toMatchObject({ firstAudioMs: null, translatedText: "" });
  expect(t.closed).toBe(true);
});

test("a translator error stops the run and still closes the session", async () => {
  const t = new FakeTranslator();
  const failed = expect(translatePcm(t, tone(5000, 16000))).rejects.toThrow("dropped");
  setTimeout(() => t.onError(new Error("dropped")), 300);
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(t.closed).toBe(true);
  expect(t.sent.length).toBeLessThan(6);
});

test("a failed open still closes the translator", async () => {
  const t = new FakeTranslator();
  t.open = async () => {
    throw new Error("no access");
  };
  await expect(translatePcm(t, tone(100, 16000))).rejects.toThrow("no access");
  expect(t.closed).toBe(true);
});
