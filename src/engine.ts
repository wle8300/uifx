type AudioContextConstructor = typeof AudioContext;

interface WindowWithWebkitAudio extends Window {
  AudioContext?: AudioContextConstructor;
  webkitAudioContext?: AudioContextConstructor;
}

const GESTURE_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;

let sharedContext: AudioContext | null = null;
let gestureListenersAttached = false;
let detachGestureListeners: (() => void) | null = null;

const rawBufferCache = new Map<string, Promise<ArrayBuffer>>();
const decodedBufferCache = new Map<string, Promise<AudioBuffer>>();
const resolvedBufferCache = new Map<string, AudioBuffer>();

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

export function getOrCreateAudioContext(): AudioContext | null {
  if (sharedContext && sharedContext.state !== "closed") {
    return sharedContext;
  }

  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    return null;
  }

  sharedContext = new Ctor();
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

  const request = fetch(file).then(response => {
    if (!response.ok) {
      throw new Error(
        `Failed to load audio file "${file}" (HTTP ${response.status})`
      );
    }
    return response.arrayBuffer();
  });

  // Prevent unhandled promise rejections during background preloading;
  // callers of play() still observe and report any rejection via onError.
  request.catch(() => {});

  rawBufferCache.set(file, request);
  return request;
}

function decodeAudioDataCompat(
  ctx: AudioContext,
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

export function getResolvedBuffer(file: string): AudioBuffer | undefined {
  return resolvedBufferCache.get(file);
}

export function loadAndDecodeAudio(
  file: string,
  ctx: AudioContext
): Promise<AudioBuffer> {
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
      resolvedBufferCache.set(file, audioBuffer);
      return audioBuffer;
    });

  decodePromise.catch(() => {});
  decodedBufferCache.set(file, decodePromise);
  return decodePromise;
}

export function registerPreload(file: string): void {
  if (!isBrowser()) {
    return;
  }

  preloadAudioBytes(file);

  // If the shared AudioContext has already been created by a previous gesture,
  // warm the decoded AudioBuffer immediately so the first click on this sound is synchronous.
  if (sharedContext && sharedContext.state !== "closed") {
    loadAndDecodeAudio(file, sharedContext);
    return;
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
      loadAndDecodeAudio(file, ctx);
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

export function resetAudioEngineForTests(): void {
  if (detachGestureListeners) {
    detachGestureListeners();
  }
  gestureListenersAttached = false;
  sharedContext = null;
  rawBufferCache.clear();
  decodedBufferCache.clear();
  resolvedBufferCache.clear();
}
