import { expect, test } from "vitest";
import { loadGeminiConfig, loadTwilioConfig } from "../server/src/config.ts";

const twilioEnv = {
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "secret-token",
  TWILIO_FROM_NUMBER: "+15550001111",
  TWILIO_ALLOWED_NUMBERS: "+919800000001, +919800000002",
  PUBLIC_URL: "https://demo.example.com/",
  PORT: "4000",
};

test("Gemini config uses the default model when the variable is empty", () => {
  expect(loadGeminiConfig({ GEMINI_API_KEY: "k", GEMINI_TRANSLATE_MODEL: "" })).toEqual({
    apiKey: "k",
    model: "gemini-4-live-translate",
  });
});

test("a missing Gemini key is named in the error", () => {
  expect(() => loadGeminiConfig({ GEMINI_API_KEY: "" })).toThrow(/GEMINI_API_KEY/);
});

test("Twilio config splits the allowed numbers and trims the URL", () => {
  expect(loadTwilioConfig(twilioEnv)).toEqual({
    accountSid: "AC123",
    authToken: "secret-token",
    fromNumber: "+15550001111",
    allowedNumbers: ["+919800000001", "+919800000002"],
    publicUrl: "https://demo.example.com",
    port: 4000,
  });
});

test("Twilio config lists every missing variable at once", () => {
  expect(() => loadTwilioConfig({ PUBLIC_URL: "https://x.example.com" })).toThrow(
    /TWILIO_ACCOUNT_SID[\s\S]*TWILIO_AUTH_TOKEN[\s\S]*TWILIO_FROM_NUMBER[\s\S]*TWILIO_ALLOWED_NUMBERS/,
  );
});

test("Twilio config rejects a non-HTTPS public URL", () => {
  expect(() => loadTwilioConfig({ ...twilioEnv, PUBLIC_URL: "http://localhost:3000" })).toThrow(/PUBLIC_URL/);
});

test("Twilio config rejects a badly formatted number", () => {
  expect(() => loadTwilioConfig({ ...twilioEnv, TWILIO_ALLOWED_NUMBERS: "9800000001" })).toThrow(
    /TWILIO_ALLOWED_NUMBERS/,
  );
});

test("config errors never contain the secret values", () => {
  let message = "";
  try {
    loadTwilioConfig({ ...twilioEnv, PUBLIC_URL: "nope" });
  } catch (err) {
    message = String(err);
  }
  expect(message).toContain("PUBLIC_URL");
  expect(message).not.toContain("secret-token");
});
