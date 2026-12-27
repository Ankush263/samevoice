/**
 * Turns one person's speech into another language.
 * Audio goes in at 16 kHz and comes out at 24 kHz, both 16-bit mono.
 *
 * Set the on... callbacks before calling open().
 */
export interface Translator {
  open(): Promise<void>;
  sendAudio(pcm16k: Buffer): void;
  close(): void;
  onAudio: (pcm24k: Buffer) => void;
  onOriginalText: (text: string) => void;
  onTranslatedText: (text: string) => void;
  onError: (err: Error) => void;
}
