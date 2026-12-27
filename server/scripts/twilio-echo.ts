/*
 * Calls your phone and plays your own voice back, to prove Twilio can stream audio.
 * Start the HTTPS tunnel first and put its address in PUBLIC_URL.
 *
 *   npm run twilio-echo                    calls the first allowed number
 *   npm run twilio-echo -- +9198...        calls that one, if it is allowed
 */
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import twilio from "twilio";
import { loadTwilioConfig } from "../src/config.ts";
import { createEchoServer, echoTwiml } from "../src/twilio/echo.ts";

const FINISHED = ["completed", "busy", "no-answer", "failed", "canceled"];

async function main() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const config = loadTwilioConfig(process.env);
  const to = process.argv[2] ?? config.allowedNumbers[0]!;
  if (!config.allowedNumbers.includes(to)) {
    throw new Error("That number is not in TWILIO_ALLOWED_NUMBERS, so it will not be called.");
  }

  const token = randomBytes(24).toString("hex");
  const server = createEchoServer({ token, delayMs: 1000 });
  server.listen(config.port);
  await once(server, "listening");

  // Check the tunnel before dialling, so a broken one does not cost a call.
  const health = await fetch(`${config.publicUrl}/health`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!health?.ok) {
    throw new Error(`PUBLIC_URL does not reach this computer. Is the tunnel running and pointing at port ${config.port}?`);
  }

  const client = twilio(config.accountSid, config.authToken);
  const account = await client.api.v2010.accounts(config.accountSid).fetch();
  if (account.type === "Trial") {
    console.warn("Warning: this is a Twilio TRIAL account. Streaming may be blocked until you upgrade.");
  }

  const call = await client.calls.create({
    to,
    from: config.fromNumber,
    twiml: echoTwiml(config.publicUrl, token),
    timeout: 30, // seconds to ring
    timeLimit: 60, // Twilio ends the call after this, even if this script crashes
  });
  console.log(`Calling the number ending in ${to.slice(-4)}. Press Ctrl+C to hang up.`);

  process.once("SIGINT", () => {
    console.log("\nHanging up...");
    client
      .calls(call.sid)
      .update({ status: "completed" })
      .catch((err: Error) => console.error(`Could not hang up: ${err.message}`))
      .finally(() => process.exit());
  });

  let status = "";
  while (!FINISHED.includes(status)) {
    await sleep(1000);
    const latest = await client.calls(call.sid).fetch();
    if (latest.status !== status) console.log(`Call status: ${latest.status}`);
    status = latest.status;
  }
  process.exit(status === "completed" ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
