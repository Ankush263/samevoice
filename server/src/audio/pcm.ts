/** Average loudness that counts as speech. The largest possible value is 32768. */
const SPEECH_LEVEL = 300;

/** True if this piece of 16-bit audio is loud enough to be speech rather than silence. */
export function isAudible(pcm: Buffer): boolean {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return false;
  let sum = 0;
  for (let i = 0; i < samples; i++) sum += pcm.readInt16LE(i * 2) ** 2;
  return Math.sqrt(sum / samples) > SPEECH_LEVEL;
}
