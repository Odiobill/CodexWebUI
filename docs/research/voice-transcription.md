# VO1 · Dictation into an editable draft

**Owner decision, 2026-12-29 — shelve dictation.** The benefit does not justify adding whisper.cpp or another transcription service. No VO2 work is planned. The findings below are retained for reference.

**Original research recommendation.** Prefer short, push-to-record clips processed on the existing private Linux server by an offline multilingual whisper.cpp worker. This keeps audio away from third-party speech services, works before a Codex thread exists and lets the user edit every word. Audio **leaves the device** when the user finishes recording. If that is unacceptable, keep typing or use independently configured device dictation. Never fall back to a cloud recognizer silently.

Research on 2026-12-29 at `69cf1898664a0c73dc740007645713d5192b2b8f`, Web UI 0.4.0, Codex CLI 0.172.0, Node 24.24.0, npm 11.21.3, Playwright 1.66.1. No microphone opened, speech service called, model installed, account used or production setting changed.

## Decisions only if dictation is reopened

1. **Destination.** Accept a bounded recording sent over HTTPS to this server for volatile processing, or require device-only recognition. The latter needs separate feasibility work on the intended devices and languages.
2. **Resources and languages.** Approve a pinned local runtime and model download, CPU and memory use, and specify target languages, code-switching needs and representative phones. Suggested starting point is multilingual `base`, one clip at a time, 30 seconds maximum. Benchmark before committing to a model. No performance or accuracy claim yet.
3. **External service.** Default off. Any new provider, credentials or expense requires explicit agreement before VO2, including destination, retention terms, billing owner and spend ceiling. No API key is needed for the preferred offline worker.

Until those prerequisites are met, IM1 is next eligible. VO1 authorizes no installation or rollout.

## Native capability first

In an empty CLI profile, `codex features list` showed `in_app_voice` stable and enabled. The default generated App Server client methods contained no standalone dictation or transcription operation. Both schema sets permit `audio` (URL or file ID) and `localAudio` (path) as user input to a turn. That would submit audio to Codex before the user reviewed the text. Model support, retention and entitlement were not tested.

The experimental set adds `thread/realtime/{start,appendAudio,appendText,appendSpeech,stop,list,listVoices}`. Start requires `threadId` and `outputModality`. Transcript notifications do not establish an independent draft-only API. Starting a session needs a thread and stopping one cannot retract audio. Avoid CLI internals, private endpoints, session files and credential reuse. Reconsider if a supported thread-free transcription method documents consent, cancellation, processing destination and cost.

## Route comparison

| Route | Destination and retention | Credentials, cost and cancellation | Decision |
| --- | --- | --- | --- |
| OS keyboard dictation | OS or keyboard vendor controls capture, routing and retention. The page sees ordinary text edits. | Device settings and user account apply. Stop at the keyboard. The app cannot guarantee cancellation or deletion. | Existing user option, no integrated recorder. |
| Browser Web Speech | Default recognition can send audio to a browser service. Routing and retention vary. Require verified local mode and language availability for device-only use. | No app API key by default. Local packs can require a download. Abort recognition and discard late events. Remote processing may already have occurred. | Uneven availability. No automatic remote mode. [SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [local recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally). |
| Bundled on-device inference | A self-hosted model in a browser worker could keep samples in memory on the device. Only model assets might persist. | No paid API or key. Model transfer, phone memory, battery and inference time need measurement. Terminate worker and release buffers. | Alternative if audio must stay on device. Check WebAssembly policy and device limits before adoption. |
| Self-hosted offline worker | Browser → authenticated same-origin server → local worker. Keep samples and returned text out of durable server storage. Reviewed text enters normal Codex history only on send. | No per-minute provider fee or cloud key. Operator maintains software and model. Cancel upload and stop the job. | Preferred conditional route. [whisper.cpp](https://github.com/ggml-org/whisper.cpp) lists base at 142 MiB on disk and about 388 MB memory, excluding other service overhead. Neither `whisper-cli` nor `ffmpeg` was on the development PATH. |
| External file API, e.g. OpenAI | Server forwards the clip to [audio transcriptions](https://developers.openai.com/api/docs/guides/speech-to-text). Published [endpoint table](https://developers.openai.com/api/docs/guides/your-data) lists no training, abuse-monitoring retention or application-state retention for this endpoint. Recheck terms before use. | Separate server-side API credential. [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe) listed $0.0045/minute, about $0.45 per 100 minutes. [API billing is separate](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform). Aborting cannot recall uploaded bytes or guarantee no charge. | Technically suitable for bounded WAV, WebM or MP4 files up to 25 MB, subject to explicit approval. Never forward conversation context or images. |

## Desktop and phone capture evidence

The [synthetic probe](voice-capture.cjs) used a generated oscillator, a loopback page carrying the app’s current content security policy, and a same-origin AudioWorklet. No audio was uploaded. It checked API presence, actual nonzero frames, and recording and decoding where available.

| Playwright target | Mic API / speech API | AudioWorklet | MediaRecorder results |
| --- | --- | --- | --- |
| Chromium 161.0.8219.4 | getUserMedia present, speech and processLocally exposed | 128 samples at 44.1 kHz | WebM/Opus and MP4/Opus recorded and decoded. Ogg/Opus unsupported. |
| Linux WebKit 27.2 with iPhone 13 profile | getUserMedia present, speech absent | 128 samples at 44.1 kHz | MediaRecorder absent in this build. |

Emulation does not establish Safari hardware support. WebKit documents [MP4/AAC](https://webkit.org/blog/11353/mediarecorder-api/) and [WebM/Opus from Safari 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/). MP4 alone does not identify a codec. [isTypeSupported](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static) cannot guarantee a successful recording. Do not select formats from a user agent or filename.

Prefer [AudioWorklet samples](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process) with actual channel count, block length and sample rate. Downmix and resample with anti-aliasing to mono 16 kHz signed 16-bit PCM. A 30-second clip is 960,000 bytes before framing. Validate length and duration independently server-side. Feed a local library through memory or a private pipe, avoiding arbitrary media decoders and persistent WAV files. The probe did not test resampling or inference. Disable dictation with an explanation if capture is unavailable.

## Privacy and draft behavior for VO2

- Explain the destination before a deliberate tap requests [microphone access](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) in a secure top-level context. Request audio only. Handle denial, OS restrictions, an unanswered prompt, missing devices and revocation. Keep sandboxed artifact previews microphone-disabled. Show recording state, timer, Finish and Cancel. Finish releases tracks before upload. Cancel before Finish sends zero bytes.
- Stop every track and close the audio graph on cancellation, interruption, backgrounding, navigation, logout, timeout or failure. Stop late permission grants too. Abort in-flight requests, bound and cancel server work, discard stale results and never auto-retry. Already received bytes cannot be recalled. Avoid body logging, proxy disk buffering, temporary files, telemetry, browser storage, replay and offline caching. Check swap and crash-dump exposure before promising volatile-only handling.
- [Composer](../../src/web/Composer.tsx) shares Send, Retry and Steer with keyboard submission. Dictation must only edit. Pin the [draft](../../src/web/drafts.ts) by project, optional thread, draft revision and capture token. Invalidate on replacement, submission or switching away. Preserve edits, selections, images and reviewer/model choices. For concurrent typing offer explicit insertion into the original draft. Reject late or empty results. Keep New chat local until an explicit nonblank send. Never invoke submit, steer, retry, Stop or an approval from transcription.
- [Routes](../../src/server/routes.ts) accept turn metadata and image files. Keep audio out of that path. A separate bounded same-origin POST would need authentication, origin and CSRF checks, registered project and optional thread membership, session revalidation, concurrency and time limits and no-store responses. No draft text, native thread creation, operation receipt or live broadcast is needed. Keep the existing [service worker](../../public/sw.js) limited to public assets.

## Reproduction and remaining gate

Run from the checkout with installed dependencies and the README browser prerequisites. Use an empty disposable CLI home. The browser probe serves its own loopback page and needs no app build or live endpoint.

```bash
node -v && npm -v && codex --version
lab=$(mktemp -d)
(
  cd "$lab" || exit 1
  export HOME="$lab" CODEX_HOME="$lab"
  codex --help
  codex features list | grep -Ei 'voice|audio|realtime'
  codex app-server generate-json-schema --out stable
  codex app-server generate-json-schema --experimental --out exp
  python3 - <<'PY'
import json
for d in ('stable', 'exp'):
    methods = [m['properties']['method']['enum'][0]
               for m in json.load(open(d+'/ClientRequest.json'))['oneOf']]
    print(d, [m for m in methods if any(k in m.lower() for k in
              ('audio','voice','realtime','transcri','dictat'))])
    print([x['title'] for x in json.load(open(d+'/v2/TurnStartParams.json'))
           ['definitions']['UserInput']['oneOf']])
print(json.load(open('exp/v2/ThreadRealtimeStartParams.json'))['required'])
PY
)
node docs/research/voice-capture.cjs
```

Before VO2, confirm the owner’s preferred boundary and test on intended desktop and physical phone browsers, including installed PWA mode. Use disposable staging and synthetic input first. Verify permission denial and late grants, backgrounding, screen lock, interruptions, offline and cancellation, zero uploads on discard, unchanged drafts after switching and no duplicate insertion. Benchmark short and maximum clips with representative synthetic speech, identifiers and languages. Record latency, memory, CPU contention with Codex, accuracy and cleanup without retaining content. No physical phone, microphone permission, language pack, recognition quality, retention configuration or provider account was verified here.
