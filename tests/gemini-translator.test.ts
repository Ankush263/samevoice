import { Modality, type LiveConnectParameters, type LiveServerMessage } from "@google/genai";
import { expect, test, vi } from "vitest";
import { GeminiTranslator, type LiveConnect } from "../server/src/translate/GeminiTranslator.ts";

/** Stands in for Google: records what we send and lets a test reply. */
function setup() {
  const sent: unknown[] = [];
  const close = vi.fn();
  let params!: LiveConnectParameters;
  const connect: LiveConnect = async (p) => {
    params = p;
    return { sendRealtimeInput: (input) => void sent.push(input), close };
  };
  const translator = new GeminiTranslator({ apiKey: "k", model: "test-model", target: "bn" }, connect);
  const reply = (message: object) => params.callbacks.onmessage(message as LiveServerMessage);
  const drop = (code: number, reason: string) => params.callbacks.onclose?.({ code, reason } as CloseEvent);
  return { translator, sent, close, reply, drop, params: () => params };
}

test("opens a session for the listener's language and sets no preset voice", async () => {
  const s = setup();
  await s.translator.open();
  expect(s.params().model).toBe("test-model");
  expect(s.params().config).toEqual({
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    translationConfig: { targetLanguageCode: "bn", echoTargetLanguage: true },
  });
});

test("sends audio as base64 16 kHz PCM", async () => {
  const s = setup();
  await s.translator.open();
  s.translator.sendAudio(Buffer.from([1, 2, 3, 4]));
  expect(s.sent).toEqual([{ audio: { data: "AQIDBA==", mimeType: "audio/pcm;rate=16000" } }]);
});

test("passes on every audio part and both transcripts from one message", async () => {
  const s = setup();
  const audio: Buffer[] = [];
  const texts: string[] = [];
  s.translator.onAudio = (pcm) => audio.push(pcm);
  s.translator.onOriginalText = (t) => texts.push(`original:${t}`);
  s.translator.onTranslatedText = (t) => texts.push(`translated:${t}`);
  await s.translator.open();
  s.reply({
    serverContent: {
      inputTranscription: { text: "hello" },
      outputTranscription: { text: "নমস্কার" },
      modelTurn: { parts: [{ inlineData: { data: "AQI=" } }, { text: "x" }, { inlineData: { data: "AwQ=" } }] },
    },
  });
  expect(audio).toEqual([Buffer.from([1, 2]), Buffer.from([3, 4])]);
  expect(texts).toEqual(["original:hello", "translated:নমস্কার"]);
});

test("an unexpected disconnect is reported once, with Google's reason", async () => {
  const s = setup();
  const errors: Error[] = [];
  s.translator.onError = (e) => errors.push(e);
  await s.translator.open();
  s.drop(1008, "Session closed due to client inactivity.");
  s.drop(1008, "Session closed due to client inactivity.");
  expect(errors).toHaveLength(1);
  expect(errors[0]?.message).toMatch(/1008.*inactivity/);
});

test("closing on purpose is safe to repeat, silent, and stops all traffic", async () => {
  const s = setup();
  const onError = vi.fn();
  const onAudio = vi.fn();
  s.translator.onError = onError;
  s.translator.onAudio = onAudio;
  await s.translator.open();
  s.translator.close();
  s.translator.close();
  s.drop(1000, "");
  s.translator.sendAudio(Buffer.from([1, 2]));
  s.reply({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AQI=" } }] } } });
  expect(s.close).toHaveBeenCalledTimes(1);
  expect(onError).not.toHaveBeenCalled();
  expect(onAudio).not.toHaveBeenCalled();
  expect(s.sent).toEqual([]);
});

test("closing while still connecting does not leak the session", async () => {
  const close = vi.fn();
  let finish!: () => void;
  const connect: LiveConnect = () =>
    new Promise((resolve) => {
      finish = () => resolve({ sendRealtimeInput: () => {}, close });
    });
  const translator = new GeminiTranslator({ apiKey: "k", model: "m", target: "en" }, connect);
  const opening = translator.open();
  translator.close();
  finish();
  await expect(opening).rejects.toThrow(/closed/i);
  expect(close).toHaveBeenCalledTimes(1);
});

test("a failed connection rejects open() without also calling onError", async () => {
  const onError = vi.fn();
  const connect: LiveConnect = async (p) => {
    p.callbacks.onclose?.({ code: 1007, reason: "bad key" } as CloseEvent);
    throw new Error("Live connection closed before setup completed");
  };
  const translator = new GeminiTranslator({ apiKey: "k", model: "m", target: "en" }, connect);
  translator.onError = onError;
  await expect(translator.open()).rejects.toThrow(/before setup/);
  expect(onError).not.toHaveBeenCalled();
});
