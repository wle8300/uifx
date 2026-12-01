import {
  getOrCreateAudioContext,
  getResolvedBuffer,
  isBrowser,
  loadAndDecodeAudio,
  registerPreload,
  resumeAudioContext,
} from "./engine";

export interface UIfxConfig {
  volume?: number;
  throttleMs?: number;
  interrupt?: boolean;
  onError?: (error: Error) => void;
}

interface ActivePlayback {
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  context: AudioContext;
}

const URI_ERROR = 'Requires valid URI path for "file"';
const VOLUME_ERROR = '"Volume" must be a number between 0.0 and 1.0';
const THROTTLE_ERROR = '"throttleMs" must be a number greater than or equal to zero';
const INTERRUPT_ERROR = '"interrupt" must be a boolean';
const ON_ERROR_ERROR = '"onError" must be a function';
const ANTI_CLICK_RAMP_SECONDS = 0.005;

function validateURI(file: unknown): string {
  if (typeof file !== "string" || file.trim().length === 0) {
    throw new Error(URI_ERROR);
  }
  return file;
}

function validateRequiredVolume(volume: unknown): number {
  if (
    typeof volume !== "number" ||
    Number.isNaN(volume) ||
    volume < 0 ||
    volume > 1
  ) {
    throw new Error(VOLUME_ERROR);
  }
  return volume === 0 ? 0 : volume;
}

function validateOptionalVolume(volume: unknown, fallback: number): number {
  if (volume === undefined) {
    return fallback;
  }
  return validateRequiredVolume(volume);
}

function validateThrottleMs(throttleMs: unknown): number {
  if (throttleMs === undefined) {
    return 0;
  }
  if (
    typeof throttleMs !== "number" ||
    !Number.isFinite(throttleMs) ||
    throttleMs < 0
  ) {
    throw new Error(THROTTLE_ERROR);
  }
  return throttleMs === 0 ? 0 : throttleMs;
}

function validateInterrupt(interrupt: unknown): boolean {
  if (interrupt === undefined) {
    return false;
  }
  if (typeof interrupt !== "boolean") {
    throw new Error(INTERRUPT_ERROR);
  }
  return interrupt;
}

function validateOnError(
  onError: unknown
): ((error: Error) => void) | undefined {
  if (onError === undefined) {
    return undefined;
  }
  if (typeof onError !== "function") {
    throw new Error(ON_ERROR_ERROR);
  }
  return onError as (error: Error) => void;
}

export class UIfx {
  public readonly file: string;
  public volume: number;
  public readonly throttleMs: number;
  public readonly interrupt: boolean;

  private readonly onError?: (error: Error) => void;
  private lastPlayedAt = -Infinity;
  private activePlayback: ActivePlayback | null = null;
  private playSequence = 0;

  constructor(file: string, config?: UIfxConfig) {
    this.file = validateURI(file);
    this.volume = validateOptionalVolume(config?.volume, 1.0);
    this.throttleMs = validateThrottleMs(config?.throttleMs);
    this.interrupt = validateInterrupt(config?.interrupt);
    this.onError = validateOnError(config?.onError);

    registerPreload(this.file);
  }

  public play = (volume?: number): this => {
    const targetVolume = validateOptionalVolume(volume, this.volume);

    if (this.throttleMs > 0) {
      const now = Date.now();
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

    // Resume synchronously inside the user-gesture stack frame so Safari/iOS
    // unlocks the AudioContext even if buffer decoding is still finishing.
    resumeAudioContext(ctx);

    const seq = ++this.playSequence;
    if (this.interrupt) {
      this.stopActivePlayback();
    }

    const cachedBuffer = getResolvedBuffer(this.file);
    if (cachedBuffer) {
      this.startBuffer(ctx, cachedBuffer, targetVolume);
      return this;
    }

    loadAndDecodeAudio(this.file, ctx)
      .then(audioBuffer => {
        if (this.interrupt && seq !== this.playSequence) {
          return;
        }
        this.startBuffer(ctx, audioBuffer, targetVolume);
      })
      .catch(err => {
        this.reportError(
          err instanceof Error
            ? err
            : new Error(`Had a problem playing file: ${this.file}`)
        );
      });

    return this;
  };

  public setVolume = (volume: number): this => {
    this.volume = validateRequiredVolume(volume);
    return this;
  };

  private startBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    playbackVolume: number
  ): void {
    try {
      if (this.interrupt) {
        this.stopActivePlayback();
      }

      const source = ctx.createBufferSource();
      const gainNode = ctx.createGain();

      source.buffer = buffer;
      gainNode.gain.value = playbackVolume;

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      const playbackRecord: ActivePlayback = {
        source,
        gainNode,
        context: ctx,
      };

      if (this.interrupt) {
        this.activePlayback = playbackRecord;
      }

      source.onended = () => {
        if (this.activePlayback === playbackRecord) {
          this.activePlayback = null;
        }
        try {
          source.disconnect();
        } catch {
          // Ignore if already disconnected
        }
        try {
          gainNode.disconnect();
        } catch {
          // Ignore if already disconnected
        }
      };

      source.start(0);
    } catch (err) {
      this.reportError(
        err instanceof Error
          ? err
          : new Error(`Had a problem playing file: ${this.file}`)
      );
    }
  }

  private stopActivePlayback(): void {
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
      if (
        typeof gainParam.setValueAtTime === "function" &&
        typeof gainParam.linearRampToValueAtTime === "function"
      ) {
        gainParam.setValueAtTime(gainParam.value, now);
        gainParam.linearRampToValueAtTime(0, now + ANTI_CLICK_RAMP_SECONDS);
        source.stop(now + ANTI_CLICK_RAMP_SECONDS);
      } else {
        source.stop();
      }
    } catch {
      // Ignore InvalidStateError if source already ended
    }
  }

  private reportError(error: Error): void {
    if (this.onError) {
      this.onError(error);
    } else if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`UIfx: ${error.message}`);
    }
  }
}

export type UIFx = UIfx;
export default UIfx;
