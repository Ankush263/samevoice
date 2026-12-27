/*
 * Translates a recording and saves the result, to judge quality, voice and delay.
 *
 *   npm run translate-file -- samples/bn.wav en
 *   npm run translate-file -- samples/en.wav bn hi kn te
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isLang, LANGUAGES, type Lang } from "@samevoice/shared/languages.ts";
import { readWav, writeWav } from "../src/audio/wav.ts";
import { loadGeminiConfig } from "../src/config.ts";
import { GeminiTranslator } from "../src/translate/GeminiTranslator.ts";
import { translatePcm } from "../src/translate/translatePcm.ts";

async function main() {
  const [file, ...targets] = process.argv.slice(2);
  if (!file || targets.length === 0 || !targets.every(isLang)) {
    throw new Error(
      `Usage: npm run translate-file -- <file.wav> <language...>\nLanguages: ${Object.keys(LANGUAGES).join(", ")}`,
    );
  }

  const wav = readWav(readFileSync(file));
  if (wav.sampleRate !== 16000 || wav.channels !== 1) {
    throw new Error(
      `${file} must be 16 kHz mono. Convert it with:\n  ffmpeg -i "${file}" -ar 16000 -ac 1 -c:a pcm_s16le converted.wav`,
    );
  }

  if (existsSync(".env")) process.loadEnvFile(".env");
  const config = loadGeminiConfig(process.env);

  // One at a time, so the runs cannot slow each other down and spoil the delay figures.
  for (const target of targets as Lang[]) {
    console.log(`\n=== ${basename(file)} -> ${LANGUAGES[target].name} (runs at normal speaking speed)`);
    const result = await translatePcm(new GeminiTranslator({ ...config, target }), wav.pcm);

    console.log(`Original:    ${result.originalText.trim() || "(none)"}`);
    console.log(`Translated:  ${result.translatedText.trim() || "(none)"}`);
    if (result.firstAudioMs === null) {
      console.log("No translated speech came back.");
      process.exitCode = 1;
      continue;
    }
    console.log(`First audio: ${(result.firstAudioMs / 1000).toFixed(2)} s (${rate(result.firstAudioMs)})`);

    mkdirSync("out", { recursive: true });
    const output = join("out", `${basename(file, ".wav")}.${target}.wav`);
    writeFileSync(output, writeWav(result.audio, 24000));
    console.log(`Saved:       ${output}`);
  }
}

function rate(ms: number): string {
  if (ms <= 2000) return "good";
  return ms <= 4000 ? "slower than we want" : "TOO SLOW: stop and review the plan";
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
