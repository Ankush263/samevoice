import {
  GoogleGenAI,
  Modality,
  type LiveConnectParameters,
  type LiveServerMessage,
  type Session,
} from "@google/genai";
import type { Lang } from "@samevoice/shared/languages.ts";
import type { Translator } from "./Translator.ts";

type LiveSession = Pick<Session, "sendRealtimeInput" | "close">;
export type LiveConnect = (params: LiveConnectParameters) => Promise<LiveSession>;

interface Options {
  apiKey: string;
  model: string;
  /** The language the listener wants to hear. */
  target: Lang;
}

/** One live Gemini session, translating one direction of a call. */
export class GeminiTranslator implements Translator {
  onAudio = (_pcm24k: Buffer) => {};
  onOriginalText = (_text: string) => {};
  onTranslatedText = (_text: string) => {};
  onError = (_err: Error) => {};

  private session: LiveSession | undefined;
  private closed = false;
  private readonly options: Options;
  private readonly connect: LiveConnect;

  /** Tests pass their own `connect`, so they never contact Google. */
  constructor(options: Options, connect: LiveConnect = connectToGoogle(options.apiKey)) {
    this.options = options;
    this.connect = connect;
  }

  async open(): Promise<void> {
    const session = await this.connect({
      model: this.options.model,
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // Echo: speech already in the listener's language is still heard, not dropped.
        translationConfig: { targetLanguageCode: this.options.target, echoTargetLanguage: true },
        // No speechConfig on purpose: a preset voice turns off copying the speaker's voice.
      },
      callbacks: {
        onmessage: (message) => this.handleMessage(message),
        onclose: (event) => this.handleDisconnect(event.code, event.reason),
        // No onerror: a close always follows an error, and is handled above.
      },
    });

    if (this.closed) {
      // close() was called while we were connecting. An open session costs money.
      session.close();
      throw new Error("The translator was closed while it was opening");
    }
    this.session = session;
  }

  sendAudio(pcm16k: Buffer): void {
    this.session?.sendRealtimeInput({
      audio: { data: pcm16k.toString("base64"), mimeType: "audio/pcm;rate=16000" },
    });
  }

  close(): void {
    this.closed = true;
    const session = this.session;
    this.session = undefined;
    session?.close();
  }

  private handleMessage(message: LiveServerMessage): void {
    if (this.closed) return;
    const content = message.serverContent;
    if (content?.inputTranscription?.text) this.onOriginalText(content.inputTranscription.text);
    if (content?.outputTranscription?.text) this.onTranslatedText(content.outputTranscription.text);
    // One message can hold several pieces of audio, so check them all.
    for (const part of content?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) this.onAudio(Buffer.from(part.inlineData.data, "base64"));
    }
  }

  private handleDisconnect(code: number, reason: string): void {
    // No session means we closed it ourselves, or open() is about to fail and report it.
    if (!this.session) return;
    this.session = undefined;
    this.onError(new Error(`Gemini disconnected (code ${code}): ${reason || "no reason given"}`));
  }
}

function connectToGoogle(apiKey: string): LiveConnect {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta" } });
  return (params) => ai.live.connect(params);
}
