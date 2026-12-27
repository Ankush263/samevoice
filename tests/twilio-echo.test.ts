import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WebSocket } from "ws";
import { createEchoServer, echoTwiml } from "../server/src/twilio/echo.ts";

let server: ReturnType<typeof createEchoServer>;
let base: string;

beforeEach(async () => {
  server = createEchoServer({ token: "one-time", delayMs: 20 });
  server.listen(0);
  await once(server, "listening");
  base = `localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(() => void server.close());

const start = (token: string) =>
  JSON.stringify({ event: "start", streamSid: "MZ1", start: { streamSid: "MZ1", customParameters: { token } } });
const media = (payload: string) =>
  JSON.stringify({ event: "media", streamSid: "MZ1", media: { track: "inbound", payload } });

async function connect() {
  const ws = new WebSocket(`ws://${base}/twilio/media`);
  await once(ws, "open");
  return ws;
}

test("TwiML connects a two-way stream and carries the token", () => {
  const xml = echoTwiml("https://demo.example.com", "one-time");
  expect(xml).toContain("<Connect><Stream");
  expect(xml).toContain('url="wss://demo.example.com/twilio/media"');
  expect(xml).toContain('<Parameter name="token" value="one-time"/>');
});

test("sends the caller's audio back unchanged and in order", async () => {
  const ws = await connect();
  const received: unknown[] = [];
  ws.on("message", (data) => received.push(JSON.parse(String(data))));
  ws.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
  ws.send(start("one-time"));
  ws.send(media("AAAA"));
  ws.send(media("BBBB"));
  await expect.poll(() => received).toEqual([
    { event: "media", streamSid: "MZ1", media: { payload: "AAAA" } },
    { event: "media", streamSid: "MZ1", media: { payload: "BBBB" } },
  ]);
  ws.close();
});

test("a wrong token closes the stream", async () => {
  const ws = await connect();
  ws.send(start("guess"));
  const [code] = await once(ws, "close");
  expect(code).toBe(1008);
});

test("the token works only once", async () => {
  const first = await connect();
  first.send(start("one-time"));
  first.send(media("AAAA"));
  await once(first, "message");
  const second = await connect();
  second.send(start("one-time"));
  const [code] = await once(second, "close");
  expect(code).toBe(1008);
  first.close();
});

test("audio before a valid start closes the stream", async () => {
  const ws = await connect();
  ws.send(media("AAAA"));
  const [code] = await once(ws, "close");
  expect(code).toBe(1008);
});

test("a message that is not JSON closes the stream instead of crashing", async () => {
  const ws = await connect();
  ws.send("not json");
  const [code] = await once(ws, "close");
  expect(code).toBe(1008);
});

test("other WebSocket paths are refused, and /health answers", async () => {
  const ws = new WebSocket(`ws://${base}/other`);
  const [err] = await once(ws, "error").catch((e) => [e]);
  expect(String(err)).toBeTruthy();
  expect((await fetch(`http://${base}/health`)).status).toBe(200);
});
