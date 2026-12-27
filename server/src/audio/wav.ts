/*
 * A WAV file is a short header followed by raw audio (PCM).
 * The header is made of chunks: a 4-letter name, a length, then that many bytes.
 */

export interface Wav {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
}

export function readWav(file: Buffer): Wav {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE") {
    throw new Error("This is not a WAV file");
  }

  let format: { sampleRate: number; channels: number } | undefined;
  let pos = 12;
  while (pos + 8 <= file.length) {
    const name = file.toString("latin1", pos, pos + 4);
    const size = file.readUInt32LE(pos + 4);
    const body = file.subarray(pos + 8, pos + 8 + size);

    if (name === "fmt ") {
      if (body.readUInt16LE(0) !== 1 || body.readUInt16LE(14) !== 16) {
        throw new Error("The WAV file must be 16-bit PCM");
      }
      format = { channels: body.readUInt16LE(2), sampleRate: body.readUInt32LE(4) };
    } else if (name === "data" && format) {
      return { pcm: Buffer.from(body), ...format };
    }
    pos += 8 + size + (size % 2); // odd-length chunks have one padding byte
  }
  throw new Error("The WAV file contains no audio");
}

/** Puts a WAV header in front of 16-bit mono audio, so any player can open it. */
export function writeWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); // length of the format section
  header.writeUInt16LE(1, 20); // 1 = plain PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // bytes per second
  header.writeUInt16LE(2, 32); // bytes per sample
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
