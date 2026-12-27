# Live Voice Translation Calls: Implementation Plan

Two people talk on a call, browser to browser or **browser to a real phone through Twilio**. Each speaks their own language and hears the other person in the language they chose, in a voice that **sounds like the speaker**.

**Languages:** Bengali, English, Hindi, Kannada, Telugu
**Context:** Twilio hackathon, one person building, about a week. **Real phone calls through Twilio are the centrepiece**, and **sounding like the speaker is a must-have**. The demo is a **recorded video**. It does not need to scale, but calls must behave properly.

---

## 0. Instructions for Claude Code

1. Build **one phase at a time**, in order. Do not start a phase until the previous one passes its "Done when" checks.
2. After each phase: run typecheck and tests, tell me what to test by hand, then **stop and wait for me**.
3. Make small, targeted changes. Do not rewrite working files.
4. Phases 1-6 and 8 are the **core product**. Phase 7 (ElevenLabs) is a **fallback**: build it only if the voice test in phase 1 fails. Twilio and ElevenLabs each sit behind a feature flag, so a fault in one can be switched off without breaking the rest.
5. Before using an external API, read its current docs (links in section 13). If the docs differ from this plan, follow the docs and tell me.
6. Never put API keys in client code, logs or git.
7. Write all the test cases in a separate test folder.
8. Do not add Redis, Docker, Kubernetes, LiveKit, LangGraph, an ORM or a login system.

---

## 1. What we are building

### User journey
1. Open the site. Enter a name, choose **"I speak"** (one or more) and **"I want to hear"** (one). Accept the consent notice.
2. Land on the home page: a list of online people, plus a personal call link and QR code.
3. Call someone online, who sees "Ankush is calling" with Accept and Decline. Or enter a phone number and that person's language, and their **real phone rings**.
4. Both talk. Each hears a translation and sees live captions in both languages.
5. Either person hangs up. Both see a summary with the duration.

### Scope

| Core (phases 1-6 and 8) | Fallback (phase 7) | Not building |
|---|---|---|
| Setup and languages | ElevenLabs cloned voice | OTP or password login |
| Online list, call link, QR | | Group calls |
| Two-way live translation | | Native mobile app |
| **Real phone calls with Twilio** | | Phone-to-phone calls |
| **Speaker's own voice, built into Gemini** | | Call recording in the app |
| Live captions, delay measurement | | Horizontal scaling |
| Proper call handling | | Emotion detection |

---

## 2. Tech stack

| Part | Choice |
|---|---|
| Language | TypeScript everywhere, strict mode, Node 22+ |
| Frontend | React + Vite, plain CSS or Tailwind |
| Browser audio | Web Audio API with an AudioWorklet for the mic |
| Live connection | WebSocket, using `ws` on the server |
| Backend | Node + Express, one process |
| Translation and voice | Gemini `gemini-4-live-translate` via `@google/genai` |
| Phone calls | Twilio Programmable Voice + Media Streams |
| Cloned voice (fallback only) | ElevenLabs `eleven_v4_turbo` |
| Database | PostgreSQL via `pg` (plain SQL, no ORM) |
| Validation | `zod` for env variables and client messages |
| Tests | `vitest` |
| HTTPS for phones | Cloudflare Tunnel or ngrok |

---

## 3. How it works

```
 Person A (browser)                Node server                 Person B (browser)
 mic 16 kHz PCM  ────────►  Gemini session 1 (target: B hears)  ────────►  speaker
 speaker         ◄────────  Gemini session 2 (target: A hears)  ◄────────  mic
```

For a phone call, Person B's browser is replaced by Twilio. Everything in the middle stays the same:

```
 Person A (browser) ◄──► Node server ◄──► Twilio Media Stream ◄──► Person B (phone)
```

Rules that explain the whole design:

- **Each call uses two Gemini sessions**, one per direction.
- **A session is set to the listener's language.** Gemini detects the spoken language itself.
- **The voice comes from Gemini.** By default it copies the speaker's tone, pacing and pitch, with no recording step, including for phone users. Never set a preset voice, because that turns the copying off.
- **"I speak" is not sent to Gemini.** It is used for the UI and to decide whether translation is needed.
- **If each person already speaks the language the other wants to hear, skip Gemini** and pass audio straight through. Decide this **per direction**: skip A → B only if A speaks *only* the language B wants to hear.
- **The server owns the call state.** Browsers only send requests and show what the server reports.
- **Audio goes in raw.** Use the browser's echo cancellation, but no extra noise-removal model. It can reduce accuracy and strip out emotion.

### Audio formats

| Path | Format |
|---|---|
| Browser → server → Gemini | PCM, 16-bit little-endian, mono, **16 kHz**, 100 ms chunks (3,200 bytes) |
| Gemini → server → browser | PCM, 16-bit little-endian, mono, **24 kHz** |
| Server ↔ Twilio (phone) | mulaw, 8 kHz, mono, base64 |
| ElevenLabs → server (phase 7 only) | PCM, 16-bit, mono, **24 kHz** |

---

## 4. Project structure

```
/
├─ package.json            npm workspaces: shared, server, client
├─ .env.example
├─ shared/src/
│  ├─ languages.ts         the five languages
│  └─ protocol.ts          message types + zod schemas
├─ server/src/
│  ├─ index.ts             Express + WebSocket start-up
│  ├─ config.ts            env validation
│  ├─ db.ts                PostgreSQL pool, table setup and queries
│  ├─ ws/connection.ts     auth, heartbeat, message routing
│  ├─ calls/CallManager.ts call states, timers, busy checks
│  ├─ calls/AudioRouter.ts moves audio between people and translators
│  ├─ calls/metrics.ts     delay measurement
│  ├─ calls/participants/  Participant.ts, BrowserParticipant.ts, PhoneParticipant.ts
│  ├─ twilio/              routes.ts, mediaStream.ts, mulaw.ts
│  ├─ voice/               clone.ts, ClonedVoice.ts, phrases.ts (phase 7 only)
│  └─ translate/
│     ├─ Translator.ts     interface
│     ├─ GeminiTranslator.ts
│     ├─ PassthroughTranslator.ts
│     └─ MockTranslator.ts for building and testing without API cost
├─ server/scripts/          translate-file.ts, twilio-echo.ts
└─ client/src/
   ├─ pages/               Setup, Home, Call
   ├─ audio/mic-worklet.ts, mic.ts, player.ts
   └─ lib/socket.ts
```

### `shared/src/languages.ts`
```ts
export const LANGUAGES = {
  bn: { label: "বাংলা",   name: "Bengali", font: "Noto Sans Bengali" },
  en: { label: "English", name: "English", font: "Noto Sans" },
  hi: { label: "हिन्दी",    name: "Hindi",   font: "Noto Sans Devanagari" },
  kn: { label: "ಕನ್ನಡ",   name: "Kannada", font: "Noto Sans Kannada" },
  te: { label: "తెలుగు",  name: "Telugu",  font: "Noto Sans Telugu" },
} as const;
export type Lang = keyof typeof LANGUAGES;
```

Never write code for a specific language pair. All pairs must work from this list.

---

## 5. Environment variables

```bash
# Core
GEMINI_API_KEY=
GEMINI_TRANSLATE_MODEL=gemini-4-live-translate
TRANSLATOR=gemini              # gemini | mock
PORT=3000
PUBLIC_URL=http://localhost:3000
DATABASE_URL=postgresql://localhost:5432/samevoice
MAX_CALL_MINUTES=20

# Twilio (echo test in phase 1, calls in phase 6)
ENABLE_TWILIO=false
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_FROM_NUMBER=            # non-Indian number, e.g. US
TWILIO_ALLOWED_NUMBERS=        # comma-separated, the only numbers we may call

# Phase 7: ElevenLabs voice (fallback only)
ENABLE_VOICE_CLONE=false
ELEVENLABS_API_KEY=
ELEVENLABS_MODEL=eleven_v4_turbo
```

The server must refuse to start, with a clear message, if a required key for an enabled feature is missing or PostgreSQL cannot be reached.

---

## 6. Data model

```sql
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,      -- public, used in call links
  token_hash  TEXT NOT NULL,         -- hash of the secret kept in the browser
  name        TEXT NOT NULL,
  speaks      TEXT[] NOT NULL,       -- language codes, e.g. {bn,en}
  hears       TEXT NOT NULL,         -- one language code
  consent_at  TIMESTAMPTZ NOT NULL,
  voice_id    TEXT,                  -- phase 7 only
  created_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS calls (
  id                TEXT PRIMARY KEY,
  caller_id         TEXT NOT NULL,
  callee_kind       TEXT NOT NULL,   -- 'browser' or 'phone'
  callee_id         TEXT,            -- null for phone calls
  callee_last4      TEXT,            -- last 4 digits only, phone calls
  started_at        TIMESTAMPTZ NOT NULL,
  connected_at      TIMESTAMPTZ,
  ended_at          TIMESTAMPTZ,
  end_reason        TEXT,
  median_latency_ms INTEGER
);
```

**PostgreSQL rules:** run it locally through Homebrew, not Docker, and create the database once with `createdb samevoice`. Use one shared `pg` pool and parameterised queries. Queries are asynchronous, so never wait for one in the audio path. If saving a call record fails, log it; it must not stop `endCall()` from cleaning up.

Do not store audio or transcripts. Active calls and online users live in memory.

**Identity without login:** at setup the server creates a public `id` and a random secret `token`. The browser keeps both in `localStorage`. The secret must never appear in a link or be sent to other users.

---

## 7. Call behaviour

### States

```
idle ─► ringing ─► connecting ─► connected ─► ended
                                   ▲    │
                                   │    ▼
                                reconnecting ─► ended
```

### Rules

These apply to both browser and phone calls. Phase 6 adds how Twilio's events map onto them.

| Situation | What must happen |
|---|---|
| Callee accepts | Move to `connecting`, open the translators, then `connected` when both are ready |
| Callee declines | End for both: `declined` |
| Caller cancels while ringing | Stop the callee's ringing: `cancelled` |
| No answer in 30 seconds | End: `no_answer` |
| Callee offline | Tell the caller immediately: `offline` |
| Either person already in a call | Reject the new call: `busy`. The active call is not affected |
| Two people call each other at once | First request wins, second gets `busy` |
| Someone calls themselves | Reject |
| Either person hangs up | End for both: `hangup` |
| Browser closed or network lost while connected | Show "Reconnecting...", wait 10 seconds, then end: `connection_lost` |
| Browser lost while ringing or connecting | End immediately: `connection_lost` |
| Same user opens a second tab | New tab takes over. Old tab shows "Opened in another tab" |
| Translator not ready within 10 seconds | End: `translation_failed` |
| Gemini session drops mid-call | Open a new one without ending the call. Give up after 3 failures in a row |
| Someone mutes | The call continues. The server sends silence to Gemini, which closes a session after 120 seconds without messages |
| `MAX_CALL_MINUTES` reached | Warn 1 minute before, then end: `time_limit` |

**Cleanup rule:** every path to `ended` calls one `endCall(callId, reason)` function. It must be safe to call twice, and must clear all timers and close both translators. A leaked session keeps costing money.

Open Gemini sessions only **after the callee accepts**, never while ringing.

---

## 8. WebSocket messages

One WebSocket per user. JSON for control messages, binary for audio. Validate every JSON message with zod.

### Browser → server
| Type | Fields |
|---|---|
| `hello` | `userId`, `token` (must be the first message) |
| `call.start` | `calleeId` |
| `call.startPhone` | `phoneNumber`, `hears` (the phone user's language) |
| `call.accept`, `call.decline`, `call.cancel`, `call.hangup` | `callId` |
| `mute` | `callId`, `muted` |
| *(binary)* | 16 kHz PCM mic audio |

### Server → browser
| Type | Fields |
|---|---|
| `ready` | `user`, `activeCall` (so a returning browser can resume) |
| `presence` | list of online users: `id`, `name`, `speaks`, `hears`, `busy` |
| `call.incoming` | `callId`, `from` |
| `call.state` | `callId`, `state`, `peer`, `reason?` |
| `caption` | `callId`, `speakerId`, `kind` (`original` or `translated`), `segmentId`, `text`, `final` |
| `peer.mute` | `muted` |
| `metrics` | `latencyMs`, `medianMs` |
| `error` | `code`, `message` |
| *(binary)* | 1 type byte + PCM. `0x01` = translated 24 kHz, `0x02` = original 16 kHz |

### Connection rules
- Close the socket if `hello` is missing or wrong within 5 seconds.
- Ping every 5 seconds. Treat the user as gone after 2 missed pongs.
- Accept audio only from someone in a `connected` call. Drop oversized messages.
- Check the `Origin` header against `PUBLIC_URL`.
- If a browser is too slow to receive audio (`bufferedAmount` keeps growing), drop old audio instead of queueing it forever.

---

## 9. Build phases

### Phase 1: Prove the translation, the voice and Twilio work
**Goal:** find out early whether quality, voice likeness and delay are good enough, and whether the Twilio account can stream audio.

1. Create the workspace, TypeScript config, `.env.example` and `.gitignore`.
2. Write the `Translator` interface:
   ```ts
   export interface Translator {
     open(): Promise<void>;
     sendAudio(pcm16k: Buffer): void;
     close(): void;
     onAudio: (pcm24k: Buffer) => void;
     onOriginalText: (text: string) => void;
     onTranslatedText: (text: string) => void;
     onError: (err: Error) => void;
   }
   ```
3. Write `GeminiTranslator` around this:
   ```ts
   const session = await ai.live.connect({
     model: config.GEMINI_TRANSLATE_MODEL,
     config: {
       responseModalities: [Modality.AUDIO],
       inputAudioTranscription: {},
       outputAudioTranscription: {},
       translationConfig: { targetLanguageCode: listener.hears, echoTargetLanguage: true },
     },
     callbacks: { onopen, onmessage, onerror, onclose },
   });

   session.sendRealtimeInput({
     audio: { data: chunk.toString("base64"), mimeType: "audio/pcm;rate=16000" },
   });

   // In onmessage:
   // message.serverContent?.modelTurn?.parts[i].inlineData?.data  -> 24 kHz PCM, base64
   // message.serverContent?.inputTranscription?.text              -> original text
   // message.serverContent?.outputTranscription?.text             -> translated text
   ```
4. Write `scripts/translate-file.ts`: read a 16 kHz mono WAV, send it in 100 ms chunks **at real-time speed**, save the translated WAV, and print both transcripts and the time to first translated audio.
5. Write `scripts/twilio-echo.ts`: call my phone (only a number in `TWILIO_ALLOWED_NUMBERS`), connect a bidirectional `<Connect><Stream>` through the HTTPS tunnel, and play my own audio back to me.
6. **Voice test:** I listen to the translated WAVs and decide whether each sounds like the speaker. Include a recording with a long pause, because Google says the match can vary after one.

**Why `echoTargetLanguage: true`:** people mix English into Indian languages. With the default `false`, speech already in the listener's language produces silence, so the listener hears nothing.

This model does not support tools. It accepts translation-related system instructions, but we do not need them. It also accepts a preset voice, but **leave it unset** so Gemini copies the speaker's voice.

**Done when**
- [ ] A Bengali WAV becomes understandable English, and English becomes Bengali.
- [ ] All five languages work as a target.
- [ ] I have decided whether the voice sounds like the speaker. If not, phase 7 goes ahead.
- [ ] My phone rings through Twilio and I hear my own voice back.
- [ ] Time to first audio is printed. Under about 2 seconds is good. If it is over 4, stop and tell me.

---

### Phase 2: One person, live in the browser
**Goal:** speak into the mic and hear the translation.

1. Create the React app, and a WebSocket server on the same port as Express.
2. **Mic capture:**
   - `getUserMedia` with `echoCancellation: true`, `noiseSuppression: false`, `autoGainControl: true`, mono.
   - Use an `AudioContext` at 16 kHz. Check the real `sampleRate`, and resample in the worklet if it differs.
   - The worklet collects 1,600 samples (100 ms), converts float to 16-bit with clamping, and sends them.
3. **Playback:**
   - Use a separate `AudioContext` at 24 kHz. Schedule chunks back to back with a running `nextStartTime`.
   - Buffer about 120 ms before starting, and again after a gap.
   - If more than 3 seconds are queued, play at up to 1.08x speed until it catches up.
4. Create or resume both audio contexts inside a button click, because browsers block sound otherwise.
5. Add a temporary `/dev` page: pick a target language, press Start, talk.

**Done when**
- [ ] Speaking Bengali plays English with no clicks or gaps.
- [ ] It works in Chrome on a laptop, and on a phone over HTTPS.
- [ ] Blocking the mic shows a helpful message.

---

### Phase 3: Users and presence
**Goal:** people can set up and see each other.

1. Connect to PostgreSQL, create the tables on start-up, and add `POST /api/users`, plus `PATCH /api/users/me` for changing name and languages.
2. **Setup page:** name, "I speak" (multi-select), "I want to hear" (single), and a required consent checkbox:
   > "This call is translated by AI. Your voice is sent to Google for processing, and the translation is spoken in a voice that imitates yours. Translations can contain mistakes."
3. **Home page:** online users with their languages and a Call button, my call link, and a QR code.
4. **Call link:** `/call/:userId`. A new visitor completes setup first, then sees "Call Ankush".
5. Add the `hello` handshake, heartbeat and presence updates.

**Done when**
- [ ] Two browsers see each other come online and go offline.
- [ ] Refreshing keeps the user logged in.
- [ ] Opening the link on a new phone leads to setup, then the Call button.

---

### Phase 4: Proper calls
**Goal:** correct call handling, built with `MockTranslator` so it costs nothing.

1. `MockTranslator` returns the same audio (resampled to 24 kHz) after 1 second, plus fake captions.
2. Build `CallManager` with every rule in section 7. Pass in the clock and timers so tests run fast.
3. Put `BrowserParticipant` behind a small `Participant` interface (`sendAudio`, `sendState`, `sendCaption`, `close`), so phase 6 can add a phone without changing `CallManager`.
4. Build `AudioRouter`: A's mic → translator A→B → B's speaker, and the reverse.
5. Build the UI: incoming call popup with ringtone, ringing screen, in-call screen (timer, mute, hang up), "Reconnecting..." banner, and an ended screen that explains the reason in plain words.
6. Mute stops the browser sending audio and shows the other person a muted icon. While muted, the server sends silence to the translator so the session stays open.
7. Write unit tests for **every row** of the table in section 7.

**Done when**
- [ ] All `CallManager` tests pass.
- [ ] Turning Wi-Fi off for 5 seconds recovers the call. Turning it off for 15 ends it for both.
- [ ] Closing a tab ends the other person's call after the 10-second wait.
- [ ] A third person calling gets "busy", and the active call continues.
- [ ] After every call, the log shows zero open translators.

---

### Phase 5: Real translated calls
**Goal:** connect phases 1 and 4.

1. Set `TRANSLATOR=gemini`. Open one session per direction, using the listener's `hears`.
2. Add `PassthroughTranslator` for the same-language case in section 3. Show "No translation needed" on screen. There are no captions in that direction.
3. **Handle session changes.** Sessions last up to 60 minutes, longer than `MAX_CALL_MINUTES`, so no planned switch is needed. Google can still send `goAway`, typically about 50 seconds before it disconnects:
   - Open a replacement session, preferably during a pause in speech.
   - Send new audio to the new session, and let the old one finish speaking before closing it.
4. **Handle sudden drops:** reopen with waits of 0, 500 and 1,500 ms. Keep the latest 2 seconds of audio and send it once reconnected.
5. **Captions:** transcripts arrive in pieces. Append to the current segment, and close it after 1.2 seconds without new text or when the turn completes.
6. **Measure delay:** detect speech start on the server from volume after at least 700 ms of silence. Record the time until the next translated audio. Log each value and save the call's median.

**Done when**
- [ ] A 5-minute Bengali ↔ English call works in both directions.
- [ ] A simulated `goAway` switches sessions without ending the call.
- [ ] Muting for 3 minutes and then unmuting still translates.
- [ ] Force-closing a Gemini session mid-call recovers by itself.
- [ ] Kannada ↔ Hindi and Telugu ↔ Bengali work.
- [ ] A Bengali speaker saying a full English sentence is heard by an English listener.

---

### Phase 6: Real phone calls with Twilio
**Goal:** a browser user calls a real phone, and both hear translations.

**Set up the call**
1. Home page: a "Call a phone" form with the number (E.164 format, e.g. `+91...`) and **the phone user's language**. That language is both what they speak and what they hear.
2. Reject any number not in `TWILIO_ALLOWED_NUMBERS`.
3. Start the call with Twilio's REST API. When answered, return TwiML that first plays a short pre-made audio notice in the phone user's language ("This call is translated by AI, in a voice that imitates the speaker"), then connects the stream:
   ```xml
   <Response>
     <Play>https://PUBLIC_URL/notices/bn.mp3</Play>
     <Connect>
       <Stream url="wss://PUBLIC_URL/twilio/media">
         <Parameter name="callId" value="..." />
         <Parameter name="token" value="one-time token" />
       </Stream>
     </Connect>
   </Response>
   ```
   Answering the phone counts as accepting the call.

**Move the audio**

4. Write `PhoneParticipant`. Convert mulaw 8 kHz → PCM 16 kHz coming in, and PCM 24 kHz → mulaw 8 kHz going out. Apply a low-pass filter before reducing the sample rate. Unit test both.
5. Twilio sends small frames (about 20 ms). Group them into 100 ms before sending to Gemini.
6. Use `mark` messages to track how much audio is still waiting to play. If more than 3 seconds is waiting, send `clear` and continue from the newest audio.

**Handle call events**

7. Map Twilio's status to our states:

| Twilio status | Our result |
|---|---|
| `ringing` | `ringing` |
| `in-progress` | `connecting`, then `connected` once the stream and translators are ready |
| `busy` | end: `busy` |
| `no-answer` | end: `no_answer` |
| `failed`, `canceled` | end: `failed` or `cancelled` |
| `completed`, or the media stream closes | end: `hangup` |

Twilio has no separate "declined" status. A rejected call arrives as `busy` or `no-answer`, so show "Busy or declined" and "No answer".

8. When the browser user hangs up or cancels, end the Twilio call through the REST API. `endCall()` must do this for every end reason, or the phone stays connected and keeps billing.
9. If the browser user is reconnecting, keep the phone call up for the same 10 seconds.

**Security**

10. Verify Twilio's signature on every webhook. Check the one-time token when the media stream starts, and close it if it is wrong.
11. Store only the last 4 digits of the number, and never log the full number.

**India note:** Twilio can call Indian numbers only from a **non-Indian** number, so the phone will show a foreign caller. Tell the person to expect it. India calling may also need enabling in the Twilio console's geographic permissions.

**Done when**
- [ ] A real Indian mobile rings, and a Bengali ↔ English conversation works both ways.
- [ ] Hanging up on either side ends both, and the Twilio console shows no call still running.
- [ ] Busy and no answer show the right message, and rejecting the call shows one of the two.
- [ ] The voice still sounds like the speaker on a real phone.
- [ ] A number outside the allowed list is refused.
- [ ] Delay is measured for phone calls too.

---

### Phase 7 (fallback): ElevenLabs cloned voice
**Build this only if the phase 1 voice test fails.** It adds delay, cost and a setup step.

**Goal:** the listener hears a voice that sounds like the speaker.

```
Gemini translated text ─► phrases ─► ElevenLabs (speaker's voice) ─► listener
```

1. Add a voice step to setup, which can be skipped: record 1-2 minutes with calm, happy and serious lines. Reject recordings that are too short, quiet or noisy.
2. Before recording, ask the user to read a **random sentence** aloud, and to tick: "This is my own voice and I agree to it being cloned by ElevenLabs."
3. Create an instant voice clone through ElevenLabs and save only the `voice_id`. Do not keep the recording.
4. Let the user preview it in another language, then keep, redo or delete it. **Delete must also delete it at ElevenLabs.**
5. During calls, split Gemini's translated text into phrases: at punctuation (including `।`), at 8 words, or after 400 ms without new text. Stream each phrase in order with `eleven_v4_turbo`, output PCM 24 kHz. The docs list this model on the **Text to Dialogue websocket**, so confirm streaming and the output format before building.
6. When cloning is on, do not play Gemini's own audio. If ElevenLabs fails or takes over 1.5 seconds, use Gemini's audio for the rest of the call.
7. Send the same cloned audio to phone listeners, converted to mulaw 8 kHz.
8. A phone user has no recording, so the browser user hears Gemini's own version of their voice. Do not clone a phone user from the call.
9. Never let anyone use another user's `voice_id`.

**Done when**
- [ ] The voice is recognisable in another language.
- [ ] Added delay is measured. If it exceeds about 700 ms, tune the phrase size before moving on.
- [ ] Turning the feature off returns to the phase 6 behaviour exactly.
- [ ] The cloned voice is recognisable on a real phone, not only in the browser.

---

### Phase 8: Polish and demo video
**Goal:** it looks good and the video is recorded. **The core product is finished here.**

1. Large, readable captions, with my words and theirs clearly separated, and the right font for each script.
2. "Speaking" and "Translating..." indicators, so people do not talk over each other.
3. **Original voice underneath:** play the speaker's real voice quietly (about 12% volume) under the translation. It carries emotion and fills the silence. Browser listeners only. Add an on/off switch.
4. A small debug panel, opened with `?debug=1`: current and median delay, session count, reconnects.
5. A mobile layout.
6. Serve the built client from Express, add `/health`, and run it through an HTTPS tunnel.
7. A README with setup steps.
8. Record the demo video, using the checklist in section 12.

**Done when**
- [ ] A new person can join by QR code and be in a call within 1 minute.
- [ ] A phone call and a browser call both work in the speaker's own voice.
- [ ] Two full practice runs finish without a restart.
- [ ] The video is recorded, and both sides can be heard.

---

## 10. Testing

**Automated**
- `CallManager`: every rule in section 7
- Protocol: bad, oversized and out-of-order messages are rejected
- Audio helpers: resampling, float to 16-bit
- Session switching, using a fake translator

**By hand, for each language, with a native speaker if possible**
1. A greeting
2. A question
3. Numbers, a date and a price
4. Names of people and places
5. An idiom
6. Something said angrily
7. A sentence mixed with English

Write down meaning (1-5), tone (1-5) and delay for each. Check pairs without English most carefully.

---

## 11. Safety and cost

- Keys stay on the server. `.env` is in `.gitignore`.
- Do not log audio, transcripts or tokens.
- Use the **paid** Gemini tier once other people join. On the free tier, Google uses the data to improve its products.
- Limit call length (`MAX_CALL_MINUTES`) and allow at most 5 calls at once.
- "Delete my data" removes the user row and any cloned voice.

**Rough cost per call minute:** translation $0.04-0.07 for both directions, plus about $0.055 for a call to an Indian mobile ($0.0496 for the call and $0.0044 for Media Streams). A phone call is about $0.10-0.13, plus the monthly cost of the number. Phase 7 would add about $0.04. Check the real bill after a 10-minute test call.

---

## 12. Demo video checklist

- [ ] A short script: the problem, a real phone call through Twilio, a browser call, and how it works.
- [ ] The phone call is the main scene. Show the real phone ringing and both people talking.
- [ ] Both sides can be heard, and the captions are readable. Do a 30-second test recording first.
- [ ] Browser users wear **headphones**. Without them the mic can pick up the translation and translate it again.
- [ ] People sit apart, so each mic hears only one voice.
- [ ] Everyone in the video has agreed to be recorded.
- [ ] No keys, full phone numbers or tokens are visible on screen.
- [ ] English subtitles for the parts judges may not understand.
- [ ] Time left for retakes.

**If time runs short, cut in this order:** debug panel, original voice underneath, mobile layout. Never cut phases 4 or 6.

---

## 13. Docs to read

- Gemini Live Translate: https://ai.google.dev/gemini-api/docs/live-api/live-translate
- Gemini Live sessions: https://ai.google.dev/gemini-api/docs/live-api/session-management
- ElevenLabs models (phase 7 only): https://elevenlabs.io/docs/overview/models
- Eleven v4 (phase 7 only): https://elevenlabs.io/docs/overview/capabilities/text-to-speech/eleven-v4
- Twilio Media Streams: https://www.twilio.com/docs/voice/media-streams
- Twilio stream messages: https://www.twilio.com/docs/voice/media-streams/websocket-messages
- Twilio India voice rules: https://www.twilio.com/en-us/guidelines/in/voice
- Twilio trial limits: https://www.twilio.com/docs/usage/trials

---

## 14. What I (the human) must do

**Before testing phase 1**
1. Buy a paid Gemini API key.
2. Check that the Twilio console no longer says "Trial". Credits alone may not upgrade the account, and trial accounts block `<Stream>`, which phone calls depend on. Upgrade, or ask the organisers.
3. Buy a non-Indian Twilio number with voice, and allow calls to India in geographic permissions.
4. Install a tunnel tool for HTTPS (Cloudflare Tunnel or ngrok).
5. Record a short 16 kHz mono WAV in each language I can, including one with a long pause.
6. Put the keys in `.env`, never in chat or git.

**Later**

7. Before phase 7, only if it is needed: get an ElevenLabs plan and key that allow instant voice cloning.
8. Find a second person for call tests and the video, ideally a native speaker of another language.
9. Check whether the hackathon allows code written before it starts.

---

## 15. Suggested schedule

Written for one person working most of each day.

| Day | Work | You should have |
|---|---|---|
| 1 | Phase 1 | Proof that translation, voice and Twilio streaming work |
| 2 | Phases 2 and 3 | Live translation for one person, users online |
| 3 | Phase 4 | Reliable calls with mock audio |
| 4 | Phase 5 | Real translated browser calls |
| 5 | Phase 6 | Real translated phone calls |
| 6 | Phase 8 and language testing | A finished product (or phase 7, with less polish, if the voice test failed) |
| 7 | Record the video, retakes, submit | A submitted project |

**Stop adding features one full day before recording the video.**
