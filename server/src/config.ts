import { z } from "zod";

type Env = Record<string, string | undefined>;

const phoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/, "use international format, e.g. +919800000001");

const geminiSchema = z.object({
  GEMINI_API_KEY: z.string(),
  GEMINI_TRANSLATE_MODEL: z.string().default("gemini-4-live-translate"),
});

const twilioSchema = z.object({
  TWILIO_ACCOUNT_SID: z.string(),
  TWILIO_AUTH_TOKEN: z.string(),
  TWILIO_FROM_NUMBER: phoneNumber,
  TWILIO_ALLOWED_NUMBERS: z
    .string()
    .transform((list) => list.split(",").map((n) => n.trim()).filter(Boolean))
    .pipe(z.array(phoneNumber).min(1)),
  PUBLIC_URL: z
    .string()
    .regex(/^https:\/\/[^/\s]+\/?$/, "must be your https:// tunnel address, with no path")
    .transform((url) => url.replace(/\/$/, "")),
  PORT: z.coerce.number().int().positive().default(3000),
});

export function loadGeminiConfig(env: Env) {
  const v = check(geminiSchema, env);
  return { apiKey: v.GEMINI_API_KEY, model: v.GEMINI_TRANSLATE_MODEL };
}

export function loadTwilioConfig(env: Env) {
  const v = check(twilioSchema, env);
  return {
    accountSid: v.TWILIO_ACCOUNT_SID,
    authToken: v.TWILIO_AUTH_TOKEN,
    fromNumber: v.TWILIO_FROM_NUMBER,
    allowedNumbers: v.TWILIO_ALLOWED_NUMBERS,
    publicUrl: v.PUBLIC_URL,
    port: v.PORT,
  };
}

/** Checks the settings and reports every problem at once, by name only: never the value. */
function check<T extends z.ZodType>(schema: T, env: Env): z.output<T> {
  // "KEY=" in .env arrives as an empty string. Treat that as not set.
  const filled = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
  const result = schema.safeParse(filled);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    return `  - ${name}: ${name in filled ? issue.message : "missing"}`;
  });
  throw new Error(`Please fix these settings in .env:\n${problems.join("\n")}`);
}
