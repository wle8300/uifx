"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  UIfx: () => UIfx,
  default: () => index_default
});
module.exports = __toCommonJS(index_exports);

// src/engine.ts
var GESTURE_EVENTS = ["pointerdown", "touchstart", "keydown"];
var SILENCE_THRESHOLD = 1e-4;
var MAX_TRIM_SECONDS = 0.1;
var OFFLINE_DECODE_SAMPLE_RATE = 48e3;
var sharedContext = null;
var offlineDecodeContext = null;
var gestureListenersAttached = false;
var detachGestureListeners = null;
var rawBufferCache = /* @__PURE__ */ new Map();
var decodedBufferCache = /* @__PURE__ */ new Map();
var resolvedBufferCache = /* @__PURE__ */ new Map();
function isBrowser() {
  return typeof window !== "undefined";
}
function getAudioContextConstructor() {
  if (!isBrowser()) {
    return void 0;
  }
  const win = window;
  return win.AudioContext ?? win.webkitAudioContext;
}
function getOrCreateOfflineDecodeContext() {
  if (offlineDecodeContext) {
    return offlineDecodeContext;
  }
  if (!isBrowser()) {
    return null;
  }
  const win = window;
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
function getOrCreateAudioContext() {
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
function resumeAudioContext(ctx) {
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
          }
        );
      }
    } catch {
    }
  }
}
function preloadAudioBytes(file) {
  if (!isBrowser() || typeof fetch !== "function") {
    return null;
  }
  const existing = rawBufferCache.get(file);
  if (existing) {
    return existing;
  }
  const request = fetch(file).then((response) => {
    if (!response.ok) {
      throw new Error(
        `Failed to load audio file "${file}" (HTTP ${response.status})`
      );
    }
    return response.arrayBuffer();
  }).catch((err) => {
    if (rawBufferCache.get(file) === request) {
      rawBufferCache.delete(file);
    }
    throw err;
  });
  request.catch(() => {
  });
  rawBufferCache.set(file, request);
  return request;
}
function decodeAudioDataCompat(ctx, bytes) {
  let resolveCb;
  let rejectCb;
  const callbackPromise = new Promise((resolve, reject) => {
    resolveCb = resolve;
    rejectCb = reject;
  });
  try {
    const maybePromise = ctx.decodeAudioData(
      bytes.slice(0),
      (buffer) => resolveCb(buffer),
      (err) => rejectCb(
        err instanceof Error ? err : new Error(err ? String(err) : "Failed to decode audio data")
      )
    );
    if (maybePromise && typeof maybePromise.then === "function") {
      callbackPromise.catch(() => {
      });
      return maybePromise;
    }
  } catch (err) {
    return Promise.reject(
      err instanceof Error ? err : new Error(err ? String(err) : "Failed to decode audio data")
    );
  }
  return callbackPromise;
}
function computeLeadingSilenceOffset(buffer) {
  if (typeof buffer.getChannelData !== "function" || buffer.numberOfChannels <= 0 || buffer.sampleRate <= 0 || buffer.length <= 0) {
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
  if (earliest >= maxSamples || earliest <= 1) {
    return 0;
  }
  return earliest / buffer.sampleRate;
}
function getResolvedBuffer(file) {
  return resolvedBufferCache.get(file);
}
function loadAndDecodeAudio(file, ctx) {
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
  const decodePromise = bytesPromise.then((bytes) => decodeAudioDataCompat(ctx, bytes)).then((audioBuffer) => {
    const entry = {
      buffer: audioBuffer,
      trimOffset: computeLeadingSilenceOffset(audioBuffer)
    };
    resolvedBufferCache.set(file, entry);
    rawBufferCache.delete(file);
    decodedBufferCache.delete(file);
    return entry;
  }).catch((err) => {
    if (decodedBufferCache.get(file) === decodePromise) {
      decodedBufferCache.delete(file);
    }
    throw err;
  });
  decodePromise.catch(() => {
  });
  decodedBufferCache.set(file, decodePromise);
  return decodePromise;
}
function registerPreload(file) {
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
  if (sharedContext && sharedContext.state !== "closed") {
    loadAndDecodeAudio(file, sharedContext);
    return;
  }
  const offlineCtx = getOrCreateOfflineDecodeContext();
  if (offlineCtx) {
    loadAndDecodeAudio(file, offlineCtx);
  }
  ensureGestureUnlockRegistered();
}
function ensureGestureUnlockRegistered() {
  if (gestureListenersAttached || !isBrowser() || typeof window.addEventListener !== "function") {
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
      passive: true
    });
  }
}

// src/index.ts
var URI_ERROR = 'Requires valid URI path for "file"';
var VOLUME_ERROR = '"Volume" must be a number between 0.0 and 1.0';
var THROTTLE_ERROR = '"throttleMs" must be a number greater than or equal to zero';
var INTERRUPT_ERROR = '"interrupt" must be a boolean';
var ON_ERROR_ERROR = '"onError" must be a function';
var ANTI_CLICK_RAMP_SECONDS = 5e-3;
function nowMs() {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}
function validateURI(file) {
  if (typeof file !== "string" || file.trim().length === 0) {
    throw new Error(URI_ERROR);
  }
  return file;
}
function validateRequiredVolume(volume) {
  if (typeof volume !== "number" || Number.isNaN(volume) || volume < 0 || volume > 1) {
    throw new Error(VOLUME_ERROR);
  }
  return volume === 0 ? 0 : volume;
}
function validateOptionalVolume(volume, fallback) {
  if (volume === void 0) {
    return fallback;
  }
  return validateRequiredVolume(volume);
}
function validateThrottleMs(throttleMs) {
  if (throttleMs === void 0) {
    return 0;
  }
  if (typeof throttleMs !== "number" || !Number.isFinite(throttleMs) || throttleMs < 0) {
    throw new Error(THROTTLE_ERROR);
  }
  return throttleMs === 0 ? 0 : throttleMs;
}
function validateInterrupt(interrupt) {
  if (interrupt === void 0) {
    return false;
  }
  if (typeof interrupt !== "boolean") {
    throw new Error(INTERRUPT_ERROR);
  }
  return interrupt;
}
function validateOnError(onError) {
  if (onError === void 0) {
    return void 0;
  }
  if (typeof onError !== "function") {
    throw new Error(ON_ERROR_ERROR);
  }
  return onError;
}
var UIfx = class {
  constructor(file, config) {
    this.lastPlayedAt = -Infinity;
    this.activePlayback = null;
    this.instanceGain = null;
    this.playSequence = 0;
    this.play = (volume) => {
      const targetVolume = validateOptionalVolume(volume, this.volume);
      if (this.throttleMs > 0) {
        const now = nowMs();
        if (now - this.lastPlayedAt < this.throttleMs) {
          return this;
        }
        this.lastPlayedAt = now;
      }
      if (!isBrowser()) {
        return this;
      }
      const ctx = getOrCreateAudioContext();
      if (!ctx) {
        this.reportError(
          new Error("Web Audio API is not supported in this environment")
        );
        return this;
      }
      resumeAudioContext(ctx);
      const seq = ++this.playSequence;
      if (this.interrupt) {
        this.stopActivePlayback();
      }
      if (targetVolume === 0) {
        return this;
      }
      const cachedEntry = getResolvedBuffer(this.file);
      if (cachedEntry) {
        this.startBuffer(ctx, cachedEntry, targetVolume);
        return this;
      }
      loadAndDecodeAudio(this.file, ctx).then((entry) => {
        if (this.interrupt && seq !== this.playSequence) {
          return;
        }
        this.startBuffer(ctx, entry, targetVolume);
      }).catch((err) => {
        this.reportError(
          err instanceof Error ? err : new Error(`Had a problem playing file: ${this.file}`)
        );
      });
      return this;
    };
    this.setVolume = (volume) => {
      this.volume = validateRequiredVolume(volume);
      if (this.instanceGain) {
        this.instanceGain.node.gain.value = this.volume;
      }
      return this;
    };
    this.file = validateURI(file);
    this.volume = validateOptionalVolume(config?.volume, 1);
    this.throttleMs = validateThrottleMs(config?.throttleMs);
    this.interrupt = validateInterrupt(config?.interrupt);
    this.onError = validateOnError(config?.onError);
    registerPreload(this.file);
  }
  getInstanceGainNode(ctx) {
    if (this.instanceGain && this.instanceGain.context === ctx) {
      this.instanceGain.node.gain.value = this.volume;
      return this.instanceGain.node;
    }
    const node = ctx.createGain();
    node.gain.value = this.volume;
    node.connect(ctx.destination);
    this.instanceGain = { node, context: ctx };
    return node;
  }
  startBuffer(ctx, entry, playbackVolume) {
    if (playbackVolume === 0) {
      return;
    }
    try {
      if (this.interrupt) {
        this.stopActivePlayback();
      }
      const source = ctx.createBufferSource();
      source.buffer = entry.buffer;
      let dedicatedGain = null;
      let playbackRecord = null;
      if (!this.interrupt && playbackVolume === 1) {
        source.connect(ctx.destination);
      } else if (!this.interrupt && playbackVolume === this.volume) {
        const sharedGain = this.getInstanceGainNode(ctx);
        source.connect(sharedGain);
      } else {
        dedicatedGain = ctx.createGain();
        dedicatedGain.gain.value = playbackVolume;
        source.connect(dedicatedGain);
        dedicatedGain.connect(ctx.destination);
        if (this.interrupt) {
          playbackRecord = {
            source,
            gainNode: dedicatedGain,
            context: ctx
          };
          this.activePlayback = playbackRecord;
        }
      }
      source.onended = () => {
        if (playbackRecord && this.activePlayback === playbackRecord) {
          this.activePlayback = null;
        }
        try {
          source.disconnect();
        } catch {
        }
        if (dedicatedGain) {
          try {
            dedicatedGain.disconnect();
          } catch {
          }
        }
      };
      if (entry.trimOffset > 0) {
        source.start(0, entry.trimOffset);
      } else {
        source.start(0);
      }
    } catch (err) {
      this.reportError(
        err instanceof Error ? err : new Error(`Had a problem playing file: ${this.file}`)
      );
    }
  }
  stopActivePlayback() {
    const active = this.activePlayback;
    if (!active) {
      return;
    }
    this.activePlayback = null;
    const { source, gainNode, context } = active;
    const now = context.currentTime;
    try {
      const gainParam = gainNode.gain;
      if (typeof gainParam.cancelScheduledValues === "function") {
        gainParam.cancelScheduledValues(now);
      }
      if (typeof gainParam.setValueAtTime === "function" && typeof gainParam.linearRampToValueAtTime === "function") {
        gainParam.setValueAtTime(gainParam.value, now);
        gainParam.linearRampToValueAtTime(0, now + ANTI_CLICK_RAMP_SECONDS);
        source.stop(now + ANTI_CLICK_RAMP_SECONDS);
      } else {
        source.stop();
      }
    } catch {
    }
  }
  reportError(error) {
    if (this.onError) {
      this.onError(error);
    } else if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`UIfx: ${error.message}`);
    }
  }
};
var index_default = UIfx;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  UIfx
});
if (typeof module !== "undefined" && module.exports && module.exports.default) {
  const UIfxExport = module.exports.default;
  UIfxExport.default = UIfxExport;
  UIfxExport.UIfx = UIfxExport;
  Object.defineProperty(UIfxExport, "__esModule", { value: true });
  module.exports = UIfxExport;
}
