### <img src="logo.png" alt="uifx" width="200" style="display: inline;" />

__uifx__ is a lightweight library for playing UI sound effects on the web.

<br/>

### Demo

https://wle8300.github.io/uifx-demo/

<br/>

### Usage

```shell
npm install --save uifx
```

```js
import UIfx from 'uifx'
import bellAudio from './my-sounds/bell.mp3'

const bell = new UIfx(
  bellAudio,
  {
    volume: 0.4, // number between 0.0 ~ 1.0
    throttleMs: 100
  }
)

// playback
bell.play()

// temporarily change volume
bell.play(0.25)   // plays at 0.25 volume
bell.play()       // reverts to 0.4 volume

// set volume
bell.setVolume(0.5)
bell.play()       // plays at 0.5 volume

// ...also chainable!
bell.setVolume(0.5).play()
```

### Options

`new UIfx(file, config)` accepts an optional `config` object:

- `volume` (`number`, default `1.0`): Playback volume from `0.0` to `1.0`.
- `throttleMs` (`number`, default `0`): Minimum interval in milliseconds between plays (useful for sliders or drag events).
- `interrupt` (`boolean`, default `false`): When `true`, smoothly ramps down and stops the previous clip over `5ms` before restarting on rapid clicks. When `false`, rapid clicks overlap naturally.
- `onError` (`(error: Error) => void`, optional): Callback invoked if loading, decoding, or playback fails.

<br/>

### Technical

`UIfx` uses the [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) (`AudioContext`, `AudioBufferSourceNode`, and `GainNode`):

- **Decode once, play from memory:** Audio bytes are fetched once during construction, decoded into an in-memory `AudioBuffer`, and started synchronously on click without touching the DOM or re-requesting over the network.
- **Mobile & Safari friendly:** Unlocks a single shared `AudioContext` on user interaction, supports real volume control on iOS Safari via `GainNode`, and respects the iOS hardware silent switch.
- **SSR safe:** Safe to instantiate at module scope in Next.js, Remix, and other server-rendered environments.
- **CORS note:** Because audio files are preloaded with `fetch()`, cross-origin audio URLs must be served with `Access-Control-Allow-Origin` headers. Packaging your audio assets locally with your app bundler is recommended.

Zero runtime dependencies. Works out of the box with both plain JavaScript (ESM & CommonJS) and TypeScript.
