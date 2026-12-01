type AudioContextConstructor = typeof AudioContext;
type OfflineAudioContextConstructor = typeof OfflineAudioContext;

interface WindowWithWebkitAudio extends Window {
  AudioContext?: AudioContextConstructor;
  webkitAudioContext?: AudioContextConstructor;
  OfflineAudioContext?: OfflineAudioContextConstructor;
  webkitOfflineAudioContext?: OfflineAudioContextConstructor;
}

export interface DecodedAudioEntry {
  buffer: AudioBuffer;
  trimOffset: number;
}

const GESTURE_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;
const SILENCE_THRESHOLD = 1e-4;
const MAX_TRIM_SECONDS = 0.1;
const OFFLINE_DECODE_SAMPLE_RATE = 48000;

let sharedContext: AudioContext | null = null;
let offlineDecodeContext: BaseAudioContext | null = null;
let gestureListenersAttached = false;
let detachGestureListeners: (() => void) | null = null;

const rawBufferCache = new Map<string, Promise<ArrayBuffer>>();
const decodedBufferCache = new Map<string, Promise<DecodedAudioEntry>>();
const resolvedBufferCache = new Map<string, DecodedAudioEntry>();

export function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function getAudioContextConstructor(): AudioContextConstructor | undefined {
  if (!isBrowser()) {
    return undefined;
  }
  const win = window as WindowWithWebkitAudio;
  return win.AudioContext ?? win.webkitAudioContext;
}

function getOrCreateOfflineDecodeContext(): BaseAudioContext | null {
  if (offlineDecodeContext) {
    return offlineDecodeContext;
  }
  if (!isBrowser()) {
    return null;
  }
  const win = window as WindowWithWebkitAudio;
  const OfflineCtor = win.OfflineAudioContext ?? win.webkitOfflineAudioContext;
  if (!OfflineCtor) {
    return null;
  }
  try {
    offlineDecodeContext = new OfflineCtor(1, 1, OFFLINE_DECODE_SAMPLE_RATE);
    return offlineDecodeContext;
  } catch {
    return null;
  }
}

export function getOrCreateAudioContext(): AudioContext | null {
  if (sharedContext && sharedContext.state !== "closed") {
    return sharedContext;
  }

  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    return null;
  }

  try {
    sharedContext = new Ctor({ latencyHint: "interactive" });
  } catch {
    sharedContext = new Ctor();
  }
  return sharedContext;
}

export function resumeAudioContext(ctx: AudioContext): void {
  if (ctx.state === "running") {
    if (detachGestureListeners) {
      detachGestureListeners();
    }
    return;
  }
  if (ctx.state !== "closed") {
    try {
      const maybePromise = ctx.resume();
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          () => {
            if (ctx.state === "running" && detachGestureListeners) {
              detachGestureListeners();
            }
          },
          () => {
            // Ignore gesture/autoplay rejection here; subsequent user gestures will retry resume().
          }
        );
      }
    } catch {
      // Ignore synchronous resume errors in restricted environments.
    }
  }
}

export function preloadAudioBytes(file: string): Promise<ArrayBuffer> | null {
  if (!isBrowser() || typeof fetch !== "function") {
    return null;
  }

  const existing = rawBufferCache.get(file);
  if (existing) {
    return existing;
  }

  const request = fetch(file)
    .then(response => {
      if (!response.ok) {
        throw new Error(
          `Failed to load audio file "${file}" (HTTP ${response.status})`
        );
      }
      return response.arrayBuffer();
    })
    .catch(err => {
      if (rawBufferCache.get(file) === request) {
        rawBufferCache.delete(file);
      }
      throw err;
    });

  // Prevent unhandled promise rejections during background preloading;
  // callers of play() still observe and report any rejection via onError.
  request.catch(() => {});

  rawBufferCache.set(file, request);
  return request;
}

function decodeAudioDataCompat(
  ctx: BaseAudioContext,
  bytes: ArrayBuffer
): Promise<AudioBuffer> {
  let resolveCb!: (buffer: AudioBuffer) => void;
  let rejectCb!: (err: Error) => void;

  const callbackPromise = new Promise<AudioBuffer>((resolve, reject) => {
    resolveCb = resolve;
    rejectCb = reject;
  });

  try {
    // Clone slice(0) so cached ArrayBuffer is never detached across decodes.
    const maybePromise = ctx.decodeAudioData(
      bytes.slice(0),
      buffer => resolveCb(buffer),
      err =>
        rejectCb(
          err instanceof Error
            ? err
            : new Error(err ? String(err) : "Failed to decode audio data")
        )
    );

    if (maybePromise && typeof maybePromise.then === "function") {
      callbackPromise.catch(() => {});
      return maybePromise;
    }
  } catch (err) {
    return Promise.reject(
      err instanceof Error
        ? err
        : new Error(err ? String(err) : "Failed to decode audio data")
    );
  }

  return callbackPromise;
}

function computeLeadingSilenceOffset(buffer: AudioBuffer): number {
  if (
    typeof buffer.getChannelData !== "function" ||
    buffer.numberOfChannels <= 0 ||
    buffer.sampleRate <= 0 ||
    buffer.length <= 0
  ) {
    return 0;
  }

  const maxSamples = Math.min(
    buffer.length,
    Math.floor(buffer.sampleRate * MAX_TRIM_SECONDS)
  );
  let earliest = maxSamples;

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    const limit = Math.min(earliest, data.length);
    for (let i = 0; i < limit; i++) {
      if (Math.abs(data[i]) > SILENCE_THRESHOLD) {
        earliest = i;
        break;
      }
    }
    if (earliest === 0) {
      return 0;
    }
  }

  // If the entire scan window is silent, do not skip into a deliberate pause or silent clip.
  if (earliest >= maxSamples || earliest <= 1) {
    return 0;
  }

  return earliest / buffer.sampleRate;
}

export function getResolvedBuffer(file: string): DecodedAudioEntry | undefined {
  return resolvedBufferCache.get(file);
}

export function loadAndDecodeAudio(
  file: string,
  ctx: BaseAudioContext
): Promise<DecodedAudioEntry> {
  const alreadyResolved = resolvedBufferCache.get(file);
  if (alreadyResolved) {
    return Promise.resolve(alreadyResolved);
  }

  const inFlight = decodedBufferCache.get(file);
  if (inFlight) {
    return inFlight;
  }

  const bytesPromise = preloadAudioBytes(file);
  if (!bytesPromise) {
    return Promise.reject(
      new Error(`Fetch API is not available to load "${file}"`)
    );
  }

  const decodePromise = bytesPromise
    .then(bytes => decodeAudioDataCompat(ctx, bytes))
    .then(audioBuffer => {
      const entry: DecodedAudioEntry = {
        buffer: audioBuffer,
        trimOffset: computeLeadingSilenceOffset(audioBuffer),
      };
      resolvedBufferCache.set(file, entry);
      rawBufferCache.delete(file);
      decodedBufferCache.delete(file);
      return entry;
    })
    .catch(err => {
      if (decodedBufferCache.get(file) === decodePromise) {
        decodedBufferCache.delete(file);
      }
      throw err;
    });

  decodePromise.catch(() => {});
  decodedBufferCache.set(file, decodePromise);
  return decodePromise;
}

export function registerPreload(file: string): void {
  if (!isBrowser()) {
    return;
  }

  if (resolvedBufferCache.has(file)) {
    if (!sharedContext || sharedContext.state === "closed") {
      ensureGestureUnlockRegistered();
    }
    return;
  }

  preloadAudioBytes(file);

  // If the shared AudioContext has already been created by a previous gesture,
  // decode directly on it.
  if (sharedContext && sharedContext.state !== "closed") {
    loadAndDecodeAudio(file, sharedContext);
    return;
  }

  // Otherwise decode ahead of the first gesture using an OfflineAudioContext so
  // the AudioBuffer is ready in RAM without opening hardware audio or triggering
  // browser autoplay warnings.
  const offlineCtx = getOrCreateOfflineDecodeContext();
  if (offlineCtx) {
    loadAndDecodeAudio(file, offlineCtx);
  }

  ensureGestureUnlockRegistered();
}

function ensureGestureUnlockRegistered(): void {
  if (
    gestureListenersAttached ||
    !isBrowser() ||
    typeof window.addEventListener !== "function"
  ) {
    return;
  }

  gestureListenersAttached = true;

  const unlockOnGesture = () => {
    cleanup();
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      return;
    }
    resumeAudioContext(ctx);

    for (const file of rawBufferCache.keys()) {
      if (!resolvedBufferCache.has(file)) {
        loadAndDecodeAudio(file, ctx);
      }
    }
  };

  const cleanup = () => {
    if (!gestureListenersAttached) {
      return;
    }
    gestureListenersAttached = false;
    detachGestureListeners = null;
    for (const eventName of GESTURE_EVENTS) {
      window.removeEventListener(eventName, unlockOnGesture, true);
    }
  };

  detachGestureListeners = cleanup;

  for (const eventName of GESTURE_EVENTS) {
    window.addEventListener(eventName, unlockOnGesture, {
      capture: true,
      passive: true,
    });
  }
}

export function getCacheSizesForTests(): {
  raw: number;
  decodedInFlight: number;
  resolved: number;
} {
  return {
    raw: rawBufferCache.size,
    decodedInFlight: decodedBufferCache.size,
    resolved: resolvedBufferCache.size,
  };
}

export function resetAudioEngineForTests(): void {
  if (detachGestureListeners) {
    detachGestureListeners();
  }
  gestureListenersAttached = false;
  sharedContext = null;
  offlineDecodeContext = null;
  rawBufferCache.clear();
  decodedBufferCache.clear();
  resolvedBufferCache.clear();
}
