3.0.0 / 2026-12-01
==================
- Replace per-click `HTMLAudioElement` creation and hidden `<audio>` DOM injection with a shared Web Audio `AudioContext` + in-memory `AudioBuffer` cache
- Start playback synchronously inside user-gesture handlers and unlock `AudioContext` automatically for Safari/iOS compatibility
- Fix `volume: 0` being treated as `1.0`, strict `NaN`/type validation on `volume` and `throttleMs`, and `setVolume()` validation
- Preserve method chaining (`return this`) when `play()` is throttled via `throttleMs`
- Add optional `interrupt` (5ms anti-click gain ramp restart) and `onError` configuration options
- Add SSR safety when `window` / `document` are unavailable
- Ship dual CommonJS (`build/index.js`) and ESM (`build/index.mjs`) bundles with generated TypeScript declarations

0.1.0 / 2015-11-22
==================
- Initial release
