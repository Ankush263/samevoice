# SameVoice Architecture

SameVoice is a live translated call. Two people each speak their own language, and each hears the other in the language they chose, in a voice that sounds like the speaker. One person is always in a browser. The other is in a browser or on a **real phone, reached through Twilio**.

> **Status: design, not yet built.** This describes the target system defined in [PLAN.md](PLAN.md). `PLAN.md` says what to build and in what order. This file explains how the parts fit together and what happens at runtime. Items marked **(proposed)** are not in the plan; they fill a gap and are collected in [section 13](#13-open-decisions).

## Contents

1. [The system in one minute](#1-the-system-in-one-minute)
2. [System overview](#2-system-overview)
3. [Components](#3-components)
4. [Program flow: from opening the site to a call](#4-program-flow-from-opening-the-site-to-a-call)
5. [Program flow: browser to browser call](#5-program-flow-browser-to-browser-call)
6. [Program flow: browser to phone call](#6-program-flow-browser-to-phone-call)
7. [The audio pipeline](#7-the-audio-pipeline)
8. [Call states and ending a call](#8-call-states-and-ending-a-call)
9. [When things go wrong](#9-when-things-go-wrong)
10. [Interfaces and protocol](#10-interfaces-and-protocol)
11. [Data, security and privacy](#11-data-security-and-privacy)
12. [Configuration and deployment](#12-configuration-and-deployment)
13. [Open decisions](#13-open-decisions)

---

## 1. The system in one minute

Suppose Ankush speaks Bengali and calls Ravi, who speaks English.

1. Ankush's browser captures the mic and sends small pieces of audio to our server.
2. The server forwards them to a Gemini session whose target language is English.
3. Gemini sends back English speech that imitates Ankush's voice, plus text of both languages.
4. The server sends the speech to Ravi, and captions to every browser in the call.
5. A **second, separate** Gemini session does the same from Ravi to Ankush.

Five ideas explain most of the design:

| Idea | Why |
|---|---|
| **Two translators per call, one per direction** | Each session has one target language: the listener's |
| **The server owns the call** | Browsers send requests and display what the server reports, so the two sides cannot disagree |
| **A phone is just another participant** | Call logic is the same for browsers and phones; only the adapter at the edge differs |
| **Every call ends through one function** | A forgotten Gemini session or Twilio call keeps costing money |
| **Gemini provides the voice** | It copies the speaker by default, so there is no recording step. Setting a preset voice would turn this off |

Supported languages: Bengali, English, Hindi, Kannada and Telugu. They live in one shared list, and no code is written for a specific pair.

---

## 2. System overview

```mermaid
flowchart LR
    A["Person A<br/>browser"]
    B["Person B<br/>browser"]
    P["Person B<br/>real phone"]
    T["Twilio<br/>Voice + Media Streams"]
    S["Node server<br/>Express + WebSocket<br/>one process"]
    G["Gemini<br/>Live Translate"]
    D[("PostgreSQL")]
    E["ElevenLabs<br/>fallback only"]

    A <-->|"HTTPS + WebSocket"| S
    B <-->|"HTTPS + WebSocket"| S
    P <-->|"phone network"| T
    T <-->|"webhooks, REST,<br/>media WebSocket"| S
    S <-->|"two live sessions<br/>per call"| G
    S <--> D
    S -.->|"phase 7"| E
```

In any one call, Person B is either a browser **or** a phone. All traffic passes through the server; people never connect to each other directly.

| Part | Technology | Responsibility |
|---|---|---|
| Client | React, Vite, Web Audio API | Mic, playback, captions, call screens |
| Server | Node 22+, Express, `ws` | Identity, presence, call rules, audio routing |
| Translation and voice | Gemini, via `@google/genai` | Speech in, translated speech and transcripts out |
| Telephony | Twilio | Rings real phones and streams their audio |
| Storage | PostgreSQL, `pg` | Users and call history |
| Shared code | TypeScript, `zod` | Languages and message formats used by both sides |

**Why a single process?** This is a demo with at most five simultaneous calls. Keeping active calls and online users in memory avoids Redis and coordination between servers. The trade-off is that a restart ends all active calls.

---

## 3. Components

### Inside the server

```mermaid
flowchart TB
    subgraph Edge["Edge: talks to the outside"]
        HTTP["index.ts<br/>HTTP API"]
        WS["ws/connection.ts<br/>browser sockets"]
        TW["twilio/routes.ts<br/>twilio/mediaStream.ts"]
    end

    subgraph Core["Core: knows nothing about Twilio or Gemini"]
        CM["CallManager<br/>states, timers, rules"]
        AR["AudioRouter<br/>moves audio"]
        ME["metrics<br/>delay"]
    end

    subgraph Part["Participants"]
        PI["Participant interface"]
        BP["BrowserParticipant"]
        PP["PhoneParticipant"]
    end

    subgraph Tr["Translators"]
        TI["Translator interface"]
        GT["GeminiTranslator"]
        PT["PassthroughTranslator"]
        MT["MockTranslator"]
    end

    DB[("db.ts")]

    HTTP --> DB
    WS --> CM
    TW --> CM
    CM --> AR
    CM --> DB
    AR --> ME
    CM --> PI
    AR --> PI
    CM --> TI
    AR --> TI
    BP -.->|implements| PI
    PP -.->|implements| PI
    GT -.->|implements| TI
    PT -.->|implements| TI
    MT -.->|implements| TI
```

| Component | Does | Does not |
|---|---|---|
| `ws/connection.ts` | Checks identity, validates messages, runs the heartbeat, routes messages | Decide call rules |
| `CallManager` | Owns call state, timers, busy checks and `endCall()` | Process audio |
| `AudioRouter` | Sends each person's audio to the right translator and the output to the other person | Decide when a call starts or ends |
| `Participant` | Hides whether a person is on a browser or a phone | Know the other person's details |
| `Translator` | Hides how audio is translated | Know who is listening |
| `metrics.ts` | Measures delay and computes the median | Affect the call |
| `twilio/` | Webhooks, media stream messages, mulaw conversion | Hold call state |
| `db.ts` | Reads and writes users and call records | Store active calls |

The two interfaces matter most:

- **`Participant`** lets phone calls be added without changing `CallManager`.
- **`Translator`** lets the whole call system be built and tested with a free mock before paying for Gemini.

### Inside the client

| Component | Does |
|---|---|
| `pages/Setup` | Name, "I speak", "I want to hear", consent |
| `pages/Home` | Online users, call link, QR code, "Call a phone" form |
| `pages/Call` | Ringing, in-call, reconnecting and ended screens |
| `audio/mic-worklet.ts`, `mic.ts` | Capture the mic as 16 kHz PCM, off the main thread |
| `audio/player.ts` | Play 24 kHz audio smoothly |
| `lib/socket.ts` | The single WebSocket: handshake, reconnecting, sending and receiving |

### Folder layout

```
shared/src/      languages.ts, protocol.ts
server/src/
  index.ts       start-up            config.ts   env validation
  db.ts          PostgreSQL          ws/         browser connections
  calls/         CallManager, AudioRouter, metrics, participants/
  translate/     Translator + Gemini, Passthrough, Mock
  twilio/        routes, mediaStream, mulaw
  voice/         ElevenLabs, phase 7 only
server/scripts/  translate-file.ts, twilio-echo.ts
client/src/      pages/, audio/, lib/
```

---

## 4. Program flow: from opening the site to a call

### Server start-up

1. `config.ts` validates the environment. If an enabled feature has no key, the server exits with a clear message.
2. `db.ts` connects to PostgreSQL and creates the tables if needed. If it cannot connect, the server exits with a clear message.
3. Express and the WebSocket server start on the same port.

### First visit and going online

```mermaid
sequenceDiagram
    actor U as User
    participant C as Browser
    participant S as Server
    participant D as PostgreSQL

    U->>C: Enter name, languages, accept consent
    C->>S: POST /api/users
    S->>D: Save user with a hash of the token
    S-->>C: Public id + secret token
    C->>C: Keep both in localStorage

    C->>S: Open WebSocket
    C->>S: hello (userId, token)
    S->>D: Look up user, compare token hash
    S-->>C: ready (user, activeCall)
    S-->>C: presence (online users)
```

There is no login. The `id` is public and appears in call links; the `token` is secret and proves who you are. On later visits the browser goes straight to `hello`.

**Call link:** opening `/call/:userId` on a new device runs setup first, then shows the "Call" button for that person.

---

## 5. Program flow: browser to browser call

```mermaid
sequenceDiagram
    participant A as Browser A
    participant S as Server
    participant G as Gemini
    participant B as Browser B

    A->>S: call.start (calleeId)
    S->>S: Check offline, busy, self-call
    S-->>B: call.incoming
    S-->>A: call.state ringing
    Note over S: 30 second no-answer timer

    B->>S: call.accept
    S-->>A: call.state connecting
    S-->>B: call.state connecting
    par One session per direction
        S->>G: Open A to B, target is B's language
    and
        S->>G: Open B to A, target is A's language
    end
    G-->>S: Both ready, within 10 seconds
    S-->>A: call.state connected
    S-->>B: call.state connected

    loop While connected, in both directions
        A->>S: Mic audio, 100 ms chunk
        S->>G: Same audio
        G-->>S: Translated audio + transcripts
        S-->>B: Translated audio
        S-->>A: caption
        S-->>B: caption
    end

    A->>S: call.hangup
    S->>G: Close both sessions
    S-->>A: call.state ended (hangup)
    S-->>B: call.state ended (hangup)
    S->>S: Save end time, reason, median delay
```

Step by step:

1. **Checks.** The server rejects the call at once if the callee is offline, either person is busy, or someone is calling themselves. If two people call each other at once, the first request wins.
2. **Ringing.** No Gemini session is open yet, so unanswered calls cost nothing.
3. **Connecting.** After the callee accepts, the server chooses a translator for each direction and opens both.
4. **Connected.** Only now does the server accept audio.
5. **Ended.** Everything is released through `endCall()`, and both screens show the reason and duration.

### Choosing a translator

This is decided **separately for each direction**:

```mermaid
flowchart TD
    Q0{"TRANSLATOR = mock?"} -->|yes| M["MockTranslator<br/>echo after 1 second"]
    Q0 -->|no| Q1{"Does the speaker speak ONLY<br/>the language the listener wants?"}
    Q1 -->|yes| P["PassthroughTranslator<br/>original audio, no captions"]
    Q1 -->|no| G["GeminiTranslator<br/>target = listener's language"]
```

| Speaker speaks | Listener hears | Translator |
|---|---|---|
| Bengali | English | Gemini |
| English | English | Passthrough |
| Bengali, English | English | Gemini, because they may switch to Bengali |

Gemini detects the spoken language itself. "I speak" is used only for the UI and this decision. `echoTargetLanguage: true` ensures that speech already in the listener's language is still heard, which matters because people mix English into Indian languages.

---

## 6. Program flow: browser to phone call

The core is the same. The differences are how the phone is rung, how it "accepts", and the audio format.

```mermaid
sequenceDiagram
    participant A as Browser A
    participant S as Server
    participant T as Twilio
    participant P as Phone
    participant G as Gemini

    A->>S: call.startPhone (number, language)
    S->>S: Is the number in the allowed list?
    S->>T: REST: create call
    T->>P: Ring
    T->>S: Status webhook: ringing
    S-->>A: call.state ringing

    P->>T: Answer
    T->>S: Request call instructions (TwiML)
    S-->>T: Play notice, then connect stream
    S-->>A: call.state connecting
    T->>P: "This call is translated by AI..."
    T->>S: Open /twilio/media WebSocket
    T->>S: start (callId, one-time token)
    S->>S: Verify token
    S->>G: Open both sessions
    G-->>S: Ready
    S-->>A: call.state connected

    loop While connected
        P->>T: Speech
        T->>S: mulaw 8 kHz, 20 ms frames
        S->>G: PCM 16 kHz, 100 ms chunks
        G-->>S: Translated PCM 24 kHz
        S-->>A: Translated audio + captions
        A->>S: Mic audio
        S->>G: Same audio
        G-->>S: Translated PCM 24 kHz
        S->>T: mulaw 8 kHz
        T->>P: Translated speech
    end

    alt Browser hangs up
        A->>S: call.hangup
        S->>T: REST: end the call
    else Phone hangs up
        T->>S: Stream closes or status completed
    end
    S->>G: Close both sessions
    S-->>A: call.state ended (hangup)
```

The diagram opens Gemini when the stream starts, after the notice. The plan does not specify this timing; see [section 13](#13-open-decisions).

What is different about a phone:

- **Answering counts as accepting.** A phone has no Accept button.
- **One language.** The caller picks a single language that the phone user both speaks and hears.
- **No screen.** The phone user gets no captions or call states, so the notice is spoken.
- **"Declined" is unknown.** Twilio reports a rejected call as `busy` or `no-answer`, so the UI says "Busy or declined" or "No answer".

| Twilio status | Our result |
|---|---|
| `ringing` | `ringing` |
| `in-progress` | `connecting`, then `connected` once the stream and translators are ready |
| `busy` | End: `busy` |
| `no-answer` | End: `no_answer` |
| `failed` / `canceled` | End: `failed` / `cancelled` |
| `completed`, or the stream closes | End: `hangup` |

Several Twilio events can report the same ending. That is safe because `endCall()` can be called more than once.

---

## 7. The audio pipeline

### Formats

All PCM is 16-bit little-endian, mono.

| Path | Format | Chunk |
|---|---|---|
| Browser → server → Gemini | PCM 16 kHz | 100 ms = 1,600 samples = 3,200 bytes |
| Gemini → server → browser | PCM 24 kHz | As Gemini sends it |
| Twilio ↔ server | mulaw 8 kHz, base64 | About 20 ms = 160 bytes before base64, incoming |

### One direction, end to end

```mermaid
flowchart LR
    subgraph In["Speaker side"]
        M["Browser mic<br/>PCM 16 kHz"]
        PH["Phone via Twilio<br/>mulaw 8 kHz"]
        CV["Decode, upsample,<br/>group 5 frames"]
    end
    R["AudioRouter"]
    G["Translator"]
    subgraph Out["Listener side"]
        BP["Browser player<br/>PCM 24 kHz"]
        DS["Low-pass filter,<br/>downsample, encode"]
        PO["Phone via Twilio<br/>mulaw 8 kHz"]
    end

    M --> R
    PH --> CV --> R
    R -->|"PCM 16 kHz"| G
    G -->|"PCM 24 kHz"| BP
    G -->|"PCM 24 kHz"| DS --> PO
```

The core only ever handles two formats: **16 kHz going into a translator and 24 kHz coming out**. Phone conversion stays inside `PhoneParticipant`. The low-pass filter removes sounds that 8 kHz audio cannot represent, which would otherwise become harsh noise.

`PassthroughTranslator` and `MockTranslator` follow the same contract, so they resample 16 kHz to 24 kHz.

### Browser capture

- Echo cancellation and automatic gain are on; noise suppression is off, because it can reduce accuracy and remove emotion.
- An AudioWorklet collects 1,600 samples, converts them to 16-bit and sends them. If the device does not really run at 16 kHz, the worklet resamples.
- Audio contexts are created or resumed inside a button click, because browsers block sound otherwise.

### Browser playback

Network audio arrives unevenly, so chunks are scheduled back to back on a running clock. The player waits for about 120 ms of audio before starting, and again after a gap.

### Never fall behind

If audio queues up, the conversation drifts further from real time. Each queue has a limit:

| Queue | Limit | Action |
|---|---|---|
| Browser player | More than 3 seconds queued | Play at up to 1.08x speed |
| Server to a slow browser | `bufferedAmount` keeps growing | Drop the oldest audio |
| Twilio playback, tracked with `mark` | More than 3 seconds waiting | Send `clear`, continue from the newest audio |

### Captions

Transcripts arrive in pieces. The server appends them to the current segment, and closes it when the turn completes or after 1.2 seconds without new text. `segmentId` tells the browser which caption to update, and `kind` says whether it is original or translated.

### Measuring delay

```
silence of 700 ms or more ─► speech starts ─────────► first translated audio
                             └────── measured delay ──────┘
```

The server detects speech from volume. Each value is sent to browsers as `metrics`, and the median is saved with the call. Under about 2 seconds is good; over 4 means the approach needs review. This is a server-side figure, so it excludes the network and playback buffer on the listener's side.

### Phase 8: original voice underneath

Browser listeners can also receive the speaker's original 16 kHz audio, played at about 12% volume under the translation. The type byte on each binary message keeps the two streams apart.

### Phase 7: fallback voice

Built only if Gemini's voice does not sound enough like the speaker:

```mermaid
flowchart LR
    G["Gemini<br/>translated text"] --> F["Split into phrases<br/>punctuation, 8 words, or 400 ms"]
    F --> E["ElevenLabs<br/>speaker's cloned voice"] --> L["Listener"]
    G -.->|"ElevenLabs fails or takes over 1.5 s:<br/>use Gemini audio for the rest of the call"| L
```

Phone users have no recording, so their voice still comes from Gemini.

---

## 8. Call states and ending a call

```mermaid
stateDiagram-v2
    [*] --> ringing: call started
    ringing --> connecting: accepted or phone answered
    ringing --> ended: declined, cancelled, no_answer, connection_lost, or busy or failed from Twilio
    connecting --> connected: both translators ready
    connecting --> ended: translation_failed, hangup, connection_lost
    connected --> reconnecting: a browser drops
    reconnecting --> connected: back within 10 seconds
    reconnecting --> ended: connection_lost or hangup
    connected --> ended: hangup, time_limit, translation_failed
    ended --> [*]
```

A person with no call is `idle`. Calls refused up front (`offline`, already in a call, self-call) never reach ringing. A phone can still report `busy` or `failed` after dialling starts.

| Timer | Length | When it fires |
|---|---|---|
| No answer | 30 s | End: `no_answer` |
| Translators ready | 10 s | End: `translation_failed` |
| Reconnect grace | 10 s | End: `connection_lost` |
| Call limit | `MAX_CALL_MINUTES`, default 20 | Warn 1 minute before, then end: `time_limit` |

### One way out: `endCall(callId, reason)`

```mermaid
flowchart LR
    X["Any reason to end"] --> E{"Already<br/>ended?"}
    E -->|yes| N["Do nothing"]
    E -->|no| S["Mark ended"] --> T["Clear timers"] --> C["Close both<br/>translators"] --> H["End the Twilio call,<br/>if there is one"] --> I["Tell browsers"] --> D["Save the record"]
```

- It marks the call as ended **first**, so a second call does nothing.
- One failing step must not prevent the others from running.
- After every call, the log should show zero open translators.

---

## 9. When things go wrong

| Problem | What the system does | What people notice |
|---|---|---|
| Browser network drops while connected | Keeps the call, and any phone leg, for 10 seconds | "Reconnecting..." |
| Browser drops while ringing or connecting | Ends immediately | Call ended |
| User opens a second tab | New tab takes over | Old tab: "Opened in another tab" |
| Gemini announces a disconnect (`goAway`) | Opens a new session, moves new audio to it, lets the old one finish | Ideally nothing |
| Gemini drops suddenly | Retries after 0, 500 and 1,500 ms, then sends the last 2 seconds of audio | A short gap |
| Gemini fails 3 times in a row | Ends the call | An explanation |
| Someone is muted for a long time | Sends silence to Gemini, which would otherwise close after 120 seconds | Muted icon |
| Mic permission is blocked | Call audio cannot start | A message explaining how to fix it |
| Server restarts | Active calls are lost, since they live in memory | Call ends |

### Reconnecting

```mermaid
sequenceDiagram
    participant A as Browser A
    participant S as Server
    participant B as Browser B

    A--xS: Connection lost
    Note over S: Socket closes, or 2 pongs are missed
    S-->>B: call.state reconnecting
    Note over S: 10 second timer starts
    alt A returns in time
        A->>S: hello (userId, token)
        S-->>A: ready (with activeCall)
        S-->>B: call.state connected
    else Timer fires
        S->>S: endCall(connection_lost)
        S-->>B: call.state ended
    end
```

The server pings every 5 seconds, so a silent network loss takes roughly 10 seconds to notice before the 10-second wait begins.

### Replacing a Gemini session

```mermaid
sequenceDiagram
    participant S as GeminiTranslator
    participant O as Old session
    participant N as New session

    O-->>S: goAway
    S->>N: Open, preferably during a pause
    N-->>S: Ready
    S->>N: All new audio
    O-->>S: Remaining translated audio
    S->>O: Close
```

This stays inside `GeminiTranslator`. `CallManager` hears about it only if recovery fails.

---

## 10. Interfaces and protocol

### Core interfaces

```ts
interface Translator {
  open(): Promise<void>;
  sendAudio(pcm16k: Buffer): void;
  close(): void;
  onAudio: (pcm24k: Buffer) => void;
  onOriginalText: (text: string) => void;
  onTranslatedText: (text: string) => void;
  onError: (err: Error) => void;
}
```

`Participant` has four operations: `sendAudio`, `sendState`, `sendCaption` and `close`. For a phone, `sendState` and `sendCaption` do nothing, and `close` ends the Twilio call **(proposed)**.

### HTTP and WebSocket endpoints

| Endpoint | Used by | Purpose |
|---|---|---|
| `POST /api/users` | Browser | Create a user |
| `PATCH /api/users/me` | Browser | Change name or languages |
| `GET /call/:userId` | Browser | Personal call link (client page) |
| `GET /health` | Operations | Health check |
| `GET /notices/:lang.mp3` | Twilio | Spoken notice |
| `WS /twilio/media` | Twilio | Phone audio |
| `WS /ws` **(proposed path)** | Browser | Control messages and audio |
| `POST /twilio/voice`, `POST /twilio/status` **(proposed paths)** | Twilio | Call instructions and status updates |

### Browser messages

Each user has one WebSocket: JSON for control, binary for audio.

| Browser → server | Fields |
|---|---|
| `hello` | `userId`, `token`; must be first |
| `call.start` | `calleeId` |
| `call.startPhone` | `phoneNumber`, `hears` |
| `call.accept`, `call.decline`, `call.cancel`, `call.hangup` | `callId` |
| `mute` | `callId`, `muted` |
| *binary* | PCM 16 kHz |

| Server → browser | Fields |
|---|---|
| `ready` | `user`, `activeCall` |
| `presence` | Users: `id`, `name`, `speaks`, `hears`, `busy` |
| `call.incoming` | `callId`, `from` |
| `call.state` | `callId`, `state`, `peer`, `reason?` |
| `caption` | `callId`, `speakerId`, `kind`, `segmentId`, `text`, `final` |
| `peer.mute` | `muted` |
| `metrics` | `latencyMs`, `medianMs` |
| `error` | `code`, `message` |
| *binary* | 1 type byte + PCM: `0x01` translated 24 kHz, `0x02` original 16 kHz |

`shared/src/protocol.ts` defines these with zod, so client and server use the same types.

---

## 11. Data, security and privacy

### What is stored

There are two tables, linked by `calls.caller_id` and `calls.callee_id`:

| Table | Holds |
|---|---|
| `users` | Public id, token **hash**, name, languages, consent time, optional `voice_id` |
| `calls` | Who called, browser or phone, last 4 digits for phones, timestamps, end reason, median delay |

| Kept in memory only | Never stored or logged |
|---|---|
| Online users, active calls, timers, audio buffers | Audio, transcripts, raw tokens, full phone numbers |

### Trust boundaries

Everything arriving from outside is untrusted until checked:

| Entry point | Check |
|---|---|
| Browser WebSocket | `Origin` matches `PUBLIC_URL`; valid `hello` within 5 seconds |
| Every JSON message | zod validation |
| Browser audio | Sender is in a `connected` call; oversized messages are dropped |
| Twilio webhooks | Twilio signature |
| Twilio media stream | One-time token in the `start` message |
| Phone numbers to dial | Must be in `TWILIO_ALLOWED_NUMBERS` |

The browser `Origin` check should not apply to `/twilio/media`: Twilio is not a browser on our site, and that socket relies on its token instead.

API keys stay on the server. During a call, voice audio goes to Google, and to Twilio for phone calls. Browser users accept a consent notice at setup; phone users hear one when they answer.

### Limits on cost

- No Gemini session opens before the call is answered.
- Calls have a maximum length, and at most 5 run at once.
- `endCall()` always closes sessions and the Twilio call.
- Estimated cost: $0.04-0.07 per minute for a browser call, $0.10-0.13 for a call to an Indian mobile. These are the plan's estimates; check them against a real bill.

---

## 12. Configuration and deployment

```mermaid
flowchart LR
    U["Browsers"] -->|"HTTPS / WSS"| T["Tunnel<br/>Cloudflare or ngrok"]
    W["Twilio"] -->|"HTTPS / WSS"| T
    T --> N["Node server :3000<br/>API + WebSocket + built client"]
    N --> F[("PostgreSQL :5432<br/>local")]
```

The tunnel is needed because phone browsers allow the mic only over HTTPS, and Twilio must be able to reach the server. For Twilio testing, `PUBLIC_URL` must be the tunnel address, not `localhost`.

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY`, `GEMINI_TRANSLATE_MODEL` | Translation |
| `TRANSLATOR` | `gemini`, or `mock` for free development |
| `PORT`, `PUBLIC_URL`, `DATABASE_URL` | Server basics |
| `MAX_CALL_MINUTES` | Call limit |
| `ENABLE_TWILIO`, `TWILIO_*` | Phone calls |
| `ENABLE_VOICE_CLONE`, `ELEVENLABS_*` | Fallback voice |

Twilio and ElevenLabs sit behind flags, so either can be switched off without breaking browser calls.

### How each part is tested

| Part | Method |
|---|---|
| `CallManager` | Unit tests for every call rule, with a fake clock and `MockTranslator` |
| Protocol | Bad, oversized and out-of-order messages |
| Audio helpers | Unit tests for resampling and mulaw conversion |
| Session replacement | Fake translator |
| Translation and voice quality | By hand, with native speakers where possible |

---

## 13. Open decisions

`PLAN.md` leaves these open. The suggestions are defaults, not settled choices.

| # | Question | Suggestion |
|---|---|---|
| 1 | **Voicemail.** Answering counts as accepting, so a voicemail greeting would start a paid, translated call. | Accept for the demo, since the caller can hang up. Consider Twilio's answering machine detection later. |
| 2 | **Notice and the 10-second timer.** The spoken notice plays before the stream connects and could use up the "translators ready" time. | For phones, open Gemini and start the timer when the stream starts. Use a separate, longer limit for the stream to arrive. |
| 3 | **Ring time.** Our no-answer limit is 30 seconds, but Twilio has its own. | Set Twilio's ring timeout to match, and keep our timer as a backup. |
| 4 | **Too many calls.** No end reason is defined for a sixth call. | Return an `error` with code `server_busy`. |
| 5 | **Repeated Gemini failure.** No reason is given for ending after 3 failures. | Use `translation_failed`, as the diagrams here do. |
| 6 | **"Delete my data".** It is required, but has no endpoint. | Add `DELETE /api/users/me`. |
| 7 | **Origin in development.** Vite usually runs on a different port, so its `Origin` will not match `PUBLIC_URL`. | Allow the Vite address in development only. |
| 8 | **Endpoint paths.** The browser socket and Twilio webhooks are unnamed. | Use the proposed paths in section 10. |
