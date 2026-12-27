import { createServer, type Server } from "node:http";
import twilio from "twilio";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";

const STREAM_PATH = "/twilio/media";
const REFUSED = 1008; // the standard WebSocket code for "not allowed"

const twilioMessage = z.discriminatedUnion("event", [
  z.object({ event: z.literal("connected") }),
  z.object({
    event: z.literal("start"),
    start: z.object({
      streamSid: z.string(),
      customParameters: z.object({ token: z.string().optional() }),
    }),
  }),
  z.object({ event: z.literal("media"), media: z.object({ payload: z.string() }) }),
  z.object({ event: z.literal("stop") }),
  z.object({ event: z.literal("mark") }),
  z.object({ event: z.literal("dtmf") }),
]);

/** The instructions Twilio follows once the phone is answered. */
export function echoTwiml(publicUrl: string, token: string): string {
  const response = new twilio.twiml.VoiceResponse();
  response.say("Echo test. Please speak after this message, and you will hear yourself.");
  const stream = response.connect().stream({ url: publicUrl.replace(/^https/, "wss") + STREAM_PATH });
  stream.parameter({ name: "token", value: token });
  return response.toString();
}

/**
 * A small server that plays a phone caller's own voice back to them after `delayMs`.
 * Anyone can find the public address, so a stream must first show the one-time token.
 */
export function createEchoServer(options: { token: string; delayMs: number }): Server {
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/health" ? 200 : 404).end();
  });
  const sockets = new WebSocketServer({ server, path: STREAM_PATH, maxPayload: 64 * 1024 });
  let tokenUsed = false;

  sockets.on("connection", (ws: WebSocket) => {
    let streamSid: string | undefined;
    ws.on("error", () => ws.terminate());

    ws.on("message", (raw) => {
      const message = parse(String(raw));
      if (!message) return ws.close(REFUSED, "Bad message");

      if (message.event === "start") {
        if (tokenUsed || message.start.customParameters.token !== options.token) {
          return ws.close(REFUSED, "Bad token");
        }
        tokenUsed = true;
        streamSid = message.start.streamSid;
        console.log("Phone audio connected. Speak now.");
      } else if (message.event === "media") {
        if (!streamSid) return ws.close(REFUSED, "Not started");
        // Same format both ways, so the audio goes back exactly as it came.
        const reply = JSON.stringify({
          event: "media",
          streamSid,
          media: { payload: message.media.payload },
        });
        setTimeout(() => ws.readyState === ws.OPEN && ws.send(reply), options.delayMs);
      }
    });
  });
  return server;
}

function parse(raw: string) {
  try {
    return twilioMessage.parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}
