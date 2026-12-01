import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UIfx, { UIfx as NamedUIfx, type UIFx, type UIfxConfig } from "../src/index";
import { resetAudioEngineForTests } from "../src/engine";

interface MockGainParam {
  value: number;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
}

interface MockGainNode {
  gain: MockGainParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockBufferSourceNode {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

class MockAudioContext {
  public static instances: MockAudioContext[] = [];

  public state: AudioContextState = "suspended";
  public currentTime = 10;
  public destination = { kind: "destination" } as unknown as AudioDestinationNode;
  public createdSources: MockBufferSourceNode[] = [];
  public createdGains: MockGainNode[] = [];

  public resume = vi.fn(() => {
    this.state = "running";
    return Promise.resolve();
  });

  public decodeAudioData = vi.fn(
    (bytes: ArrayBuffer): Promise<AudioBuffer> => {
      const mockBuffer = {
        duration: 0.12,
        length: bytes.byteLength,
        numberOfChannels: 2,
        sampleRate: 48000,
      } as unknown as AudioBuffer;
      return Promise.resolve(mockBuffer);
    }
  );

  public createBufferSource = vi.fn((): MockBufferSourceNode => {
    const source: MockBufferSourceNode = {
      buffer: null,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.createdSources.push(source);
    return source;
  });

  public createGain = vi.fn((): MockGainNode => {
    const gainNode: MockGainNode = {
      gain: {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    this.createdGains.push(gainNode);
    return gainNode;
  });

  constructor() {
    MockAudioContext.instances.push(this);
  }
}

function createFakeBrowserEnv(options?: {
  webkitOnly?: boolean;
  noAudioContext?: boolean;
}) {
  const listeners = new Map<string, Set<EventListener>>();

  const fakeWindow = {
    AudioContext:
      options?.noAudioContext || options?.webkitOnly
        ? undefined
        : MockAudioContext,
    webkitAudioContext: options?.noAudioContext
      ? undefined
      : options?.webkitOnly
      ? MockAudioContext
      : undefined,
    addEventListener: vi.fn((type: string, handler: EventListener) => {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type)!.add(handler);
    }),
    removeEventListener: vi.fn((type: string, handler: EventListener) => {
      listeners.get(type)?.delete(handler);
    }),
    dispatchGesture(type = "pointerdown") {
      const handlers = Array.from(listeners.get(type) ?? []);
      for (const fn of handlers) {
        fn({ type } as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };

  vi.stubGlobal("window", fakeWindow);
  return fakeWindow;
}

function mockFetchSuccess(byteLength = 64) {
  const fetchMock = vi.fn((_url: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(byteLength)),
    } as Response)
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe("UIfx", () => {
  beforeEach(() => {
    MockAudioContext.instances = [];
    resetAudioEngineForTests();
  });

  afterEach(() => {
    resetAudioEngineForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe("argument validation & v2 bug fixes", () => {
    beforeEach(() => {
      createFakeBrowserEnv();
      mockFetchSuccess();
    });

    it("throws if file URI is missing, empty, or not a string", () => {
      expect(() => new UIfx("" as string)).toThrow(/Requires valid URI/);
      expect(() => new UIfx("   ")).toThrow(/Requires valid URI/);
      expect(() => new UIfx(undefined as unknown as string)).toThrow(
        /Requires valid URI/
      );
      expect(() => new UIfx(123 as unknown as string)).toThrow(
        /Requires valid URI/
      );
    });

    it("treats volume: 0 as valid 0.0 instead of defaulting to 1.0", async () => {
      const fakeWin = createFakeBrowserEnv();
      mockFetchSuccess();

      const muted = new UIfx("/click.mp3", { volume: 0 });
      expect(muted.volume).toBe(0);

      fakeWin.dispatchGesture("pointerdown");
      await flushMicrotasks();

      muted.play();
      const ctx = MockAudioContext.instances[0];
      expect(ctx.createdGains).toHaveLength(1);
      expect(ctx.createdGains[0].gain.value).toBe(0);
    });

    it("supports play(0) temporary mute and restores default volume on next play()", async () => {
      const fakeWin = createFakeBrowserEnv();
      mockFetchSuccess();

      const bell = new UIfx("/bell.mp3", { volume: 0.4 });
      fakeWin.dispatchGesture("pointerdown");
      await flushMicrotasks();

      bell.play(0);
      bell.play(0.25);
      bell.play();

      const ctx = MockAudioContext.instances[0];
      expect(ctx.createdGains.map(g => g.gain.value)).toEqual([0, 0.25, 0.4]);
    });

    it("supports setVolume(0) and rejects invalid volumes including NaN and undefined", () => {
      const bell = new UIfx("/bell.mp3", { volume: 0.6 });

      expect(bell.setVolume(0)).toBe(bell);
      expect(bell.volume).toBe(0);

      expect(() => bell.setVolume(NaN)).toThrow(/Volume/);
      expect(() => bell.setVolume(-0.1)).toThrow(/Volume/);
      expect(() => bell.setVolume(1.1)).toThrow(/Volume/);
      expect(() => bell.setVolume(undefined as unknown as number)).toThrow(
        /Volume/
      );
      expect(() => bell.setVolume("0.5" as unknown as number)).toThrow(/Volume/);
      expect(() => bell.setVolume(false as unknown as number)).toThrow(/Volume/);
      expect(bell.volume).toBe(0);

      expect(() => new UIfx("/bell.mp3", { volume: NaN })).toThrow(/Volume/);
      expect(() => bell.play(NaN)).toThrow(/Volume/);
      expect(() => bell.play(-1)).toThrow(/Volume/);
      expect(() => bell.play(2)).toThrow(/Volume/);
    });

    it("validates throttleMs, interrupt, and onError options", () => {
      expect(new UIfx("/a.mp3", { throttleMs: 0 }).throttleMs).toBe(0);
      expect(new UIfx("/a.mp3", { throttleMs: 100 }).throttleMs).toBe(100);

      expect(() => new UIfx("/a.mp3", { throttleMs: -5 })).toThrow(/throttleMs/);
      expect(() => new UIfx("/a.mp3", { throttleMs: NaN })).toThrow(
        /throttleMs/
      );
      expect(() => new UIfx("/a.mp3", { throttleMs: Infinity })).toThrow(
        /throttleMs/
      );
      expect(
        () => new UIfx("/a.mp3", { throttleMs: "50" as unknown as number })
      ).toThrow(/throttleMs/);

      expect(() =>
        new UIfx("/a.mp3", { interrupt: "yes" as unknown as boolean })
      ).toThrow(/interrupt/);

      expect(() =>
        new UIfx("/a.mp3", {
          onError: "notAFunction" as unknown as (e: Error) => void,
        })
      ).toThrow(/onError/);
    });

    it("never touches document.body or appends hidden <audio> elements", () => {
      const appendChild = vi.fn();
      vi.stubGlobal("document", {
        createElement: vi.fn(),
        body: { appendChild },
      });

      const a = new UIfx("/same.mp3");
      const b = new UIfx("/same.mp3");
      expect(a.file).toBe("/same.mp3");
      expect(b.file).toBe("/same.mp3");
      expect(appendChild).not.toHaveBeenCalled();
    });
  });

  describe("preload caching, gesture unlock, & synchronous buffer playback", () => {
    it("fetches and decodes once across multiple instances and starts synchronously on click", async () => {
      const fakeWin = createFakeBrowserEnv();
      const fetchMock = mockFetchSuccess(128);

      const softClick = new UIfx("/tap.mp3", { volume: 0.2 });
      const loudClick = new UIfx("/tap.mp3", { volume: 0.9 });

      // Preloaded once at construction; AudioContext is NOT created before gesture
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(MockAudioContext.instances).toHaveLength(0);

      // Simulate pointerdown before click: unlocks shared AudioContext and decodes once
      fakeWin.dispatchGesture("pointerdown");
      expect(MockAudioContext.instances).toHaveLength(1);
      const ctx = MockAudioContext.instances[0];
      expect(ctx.resume).toHaveBeenCalledTimes(1);
      expect(fakeWin.listenerCount("pointerdown")).toBe(0);

      await flushMicrotasks();
      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);

      // Now inside a click handler, play() starts synchronously before play() even returns!
      const chained = softClick.play();
      expect(chained).toBe(softClick);
      expect(ctx.createdSources).toHaveLength(1);
      expect(ctx.createdSources[0].start).toHaveBeenCalledWith(0);
      expect(ctx.createdGains[0].gain.value).toBe(0.2);

      loudClick.play();
      expect(ctx.createdSources).toHaveLength(2);
      expect(ctx.createdSources[1].start).toHaveBeenCalledWith(0);
      expect(ctx.createdGains[1].gain.value).toBe(0.9);

      // Still only 1 network fetch, 1 decode, and 1 shared AudioContext
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
      expect(MockAudioContext.instances).toHaveLength(1);

      // Disconnects nodes cleanly on ended
      ctx.createdSources[0].onended?.();
      expect(ctx.createdSources[0].disconnect).toHaveBeenCalledTimes(1);
      expect(ctx.createdGains[0].disconnect).toHaveBeenCalledTimes(1);
    });

    it("resumes AudioContext synchronously inside play() even when clicked before decode finishes", async () => {
      createFakeBrowserEnv();
      const fetchMock = mockFetchSuccess();

      const bell = new UIfx("/instant.mp3", { volume: 0.5 });

      // Programmatic or immediate click before any prior pointerdown or decode
      bell.play();

      expect(MockAudioContext.instances).toHaveLength(1);
      const ctx = MockAudioContext.instances[0];
      // Crucial for Safari: ctx.resume() happened synchronously during play()
      expect(ctx.resume).toHaveBeenCalledTimes(1);

      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
      expect(ctx.createdSources).toHaveLength(1);
      expect(ctx.createdSources[0].start).toHaveBeenCalledWith(0);
      expect(ctx.createdGains[0].gain.value).toBe(0.5);
    });

    it("resumes iOS Safari 'interrupted' AudioContext state on play()", async () => {
      const fakeWin = createFakeBrowserEnv();
      mockFetchSuccess();

      const bell = new UIfx("/ios.mp3");
      fakeWin.dispatchGesture("touchstart");
      await flushMicrotasks();

      const ctx = MockAudioContext.instances[0];
      ctx.state = "interrupted" as AudioContextState;
      ctx.resume.mockClear();

      bell.play();
      expect(ctx.resume).toHaveBeenCalledTimes(1);
      expect(ctx.createdSources).toHaveLength(1);
    });

    it("supports legacy callback-based webkitAudioContext.decodeAudioData", async () => {
      createFakeBrowserEnv({ webkitOnly: true });
      mockFetchSuccess();

      const sfx = new UIfx("/legacy.mp3", { volume: 0.7 });
      sfx.play();

      const ctx = MockAudioContext.instances[0];
      ctx.decodeAudioData.mockImplementationOnce(
        (
          bytes: ArrayBuffer,
          onSuccess?: DecodeSuccessCallback
        ): Promise<AudioBuffer> => {
          const buf = {
            duration: 0.1,
            length: bytes.byteLength,
            numberOfChannels: 1,
            sampleRate: 44100,
          } as unknown as AudioBuffer;
          onSuccess?.(buf);
          return undefined as unknown as Promise<AudioBuffer>;
        }
      );

      const sfx2 = new UIfx("/legacy-cb.mp3", { volume: 0.3 });
      sfx2.play();
      await flushMicrotasks();

      expect(ctx.createdSources.length).toBeGreaterThanOrEqual(2);
      expect(ctx.createdGains.some(g => g.gain.value === 0.3)).toBe(true);
      expect(sfx.volume).toBe(0.7);
    });
  });

  describe("throttleMs & interrupt modes", () => {
    it("throttles rapid clicks within throttleMs and still returns `this` for chaining", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));

      const fakeWin = createFakeBrowserEnv();
      mockFetchSuccess();

      const tick = new UIfx("/tick.mp3", { volume: 0.5, throttleMs: 100 });
      fakeWin.dispatchGesture("pointerdown");
      await flushMicrotasks();

      const r1 = tick.play();
      vi.advanceTimersByTime(40);
      const r2 = tick.play(); // Inside 100ms window -> dropped, but returns `this`!
      expect(r1).toBe(tick);
      expect(r2).toBe(tick);

      // Chaining after throttled play() must not throw
      expect(() => tick.play().setVolume(0.8)).not.toThrow();

      const ctx = MockAudioContext.instances[0];
      expect(ctx.createdSources).toHaveLength(1);

      vi.advanceTimersByTime(61);
      tick.play();
      expect(ctx.createdSources).toHaveLength(2);
      expect(ctx.createdGains[1].gain.value).toBe(0.8);
    });

    it("fades out and stops previous source over 5ms when interrupt: true", async () => {
      const fakeWin = createFakeBrowserEnv();
      mockFetchSuccess();

      const click = new UIfx("/switch.mp3", {
        volume: 0.8,
        interrupt: true,
      });
      fakeWin.dispatchGesture("pointerdown");
      await flushMicrotasks();

      const ctx = MockAudioContext.instances[0];
      ctx.currentTime = 42;

      click.play();
      expect(ctx.createdSources).toHaveLength(1);
      const firstSource = ctx.createdSources[0];
      const firstGain = ctx.createdGains[0];

      ctx.currentTime = 42.02;
      click.play(0.6);

      // Previous source ramped down smoothly over 5ms to avoid waveform click/pop
      expect(firstGain.gain.cancelScheduledValues).toHaveBeenCalledWith(42.02);
      expect(firstGain.gain.setValueAtTime).toHaveBeenCalledWith(0.8, 42.02);
      expect(firstGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
        0,
        42.02 + 0.005
      );
      expect(firstSource.stop).toHaveBeenCalledWith(42.02 + 0.005);

      // Second source started immediately
      expect(ctx.createdSources).toHaveLength(2);
      expect(ctx.createdSources[1].start).toHaveBeenCalledWith(0);
      expect(ctx.createdGains[1].gain.value).toBe(0.6);
    });

    it("prevents stale async starts when interrupt: true is clicked twice while decoding", async () => {
      createFakeBrowserEnv();
      mockFetchSuccess();

      const click = new UIfx("/slow-decode.mp3", { interrupt: true });
      click.play(0.3);
      click.play(0.9);

      await flushMicrotasks();

      const ctx = MockAudioContext.instances[0];
      // Only the latest click should start once decode resolves
      expect(ctx.createdSources).toHaveLength(1);
      expect(ctx.createdGains[0].gain.value).toBe(0.9);
    });
  });

  describe("error handling & SSR safety", () => {
    it("reports HTTP 404 fetch errors to onError without unhandled rejections", async () => {
      createFakeBrowserEnv();
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve({
            ok: false,
            status: 404,
            arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
          } as Response)
        )
      );

      const onError = vi.fn();
      const missing = new UIfx("/404.mp3", { onError });

      // Even before play(), background preload failure must not cause unhandled rejection
      await flushMicrotasks();
      expect(onError).not.toHaveBeenCalled();

      expect(missing.play()).toBe(missing);
      await flushMicrotasks();

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
      expect(onError.mock.calls[0][0].message).toContain("404");
    });

    it("reports network/CORS fetch rejections via onError without unhandled rejections", async () => {
      createFakeBrowserEnv();
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.reject(new TypeError("Failed to fetch (CORS)")))
      );

      const onError = vi.fn();
      const crossOrigin = new UIfx("https://cdn.example.com/click.mp3", {
        onError,
      });

      await flushMicrotasks();
      expect(onError).not.toHaveBeenCalled();

      crossOrigin.play();
      await flushMicrotasks();

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toBeInstanceOf(TypeError);
      expect(onError.mock.calls[0][0].message).toContain("CORS");
    });

    it("reports decodeAudioData errors via console.warn by default or onError when configured", async () => {
      createFakeBrowserEnv();
      mockFetchSuccess();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const corrupt = new UIfx("/corrupt.mp3");
      corrupt.play();

      const ctx = MockAudioContext.instances[0];
      ctx.decodeAudioData.mockImplementationOnce(() =>
        Promise.reject(new Error("EncodingError: unable to decode"))
      );

      const corrupt2 = new UIfx("/corrupt-2.mp3");
      corrupt2.play();
      await flushMicrotasks();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("EncodingError")
      );
    });

    it("reports missing Web Audio support gracefully via onError", () => {
      createFakeBrowserEnv({ noAudioContext: true });
      mockFetchSuccess();

      const onError = vi.fn();
      const sfx = new UIfx("/click.mp3", { onError });
      expect(sfx.play()).toBe(sfx);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toMatch(/Web Audio API/);
    });

    it("is completely safe to instantiate and call during SSR (no window / document)", () => {
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("document", undefined);
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const sfx = new UIfx("/ssr-sound.mp3", { volume: 0.4, throttleMs: 50 });
      expect(sfx.setVolume(0.2).play()).toBe(sfx);
      expect(sfx.volume).toBe(0.2);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("package exports & TypeScript/CommonJS/ESM compatibility", () => {
    it("preserves named, default, and legacy UIFx type exports", () => {
      expect(NamedUIfx).toBe(UIfx);
      const config: UIfxConfig = { volume: 0.5, throttleMs: 25, interrupt: true };
      vi.stubGlobal("window", undefined);
      const instance: UIFx = new UIfx("/type-check.mp3", config);
      expect(instance).toBeInstanceOf(UIfx);
    });

    it("supports CommonJS require('uifx'), require('uifx').default, and { UIfx }", async () => {
      vi.stubGlobal("window", undefined);
      const require = createRequire(import.meta.url);
      const cjsMod = require("../build/index.js");
      const esmMod = await import("../build/index.mjs");

      expect(typeof cjsMod).toBe("function");
      expect(cjsMod.default).toBe(cjsMod);
      expect(cjsMod.UIfx).toBe(cjsMod);
      expect(cjsMod.__esModule).toBe(true);

      const a = new cjsMod("/a.mp3", { volume: 0 });
      const b = new cjsMod.default("/b.mp3", { volume: 0.5 });
      const c = new esmMod.default("/c.mp3", { volume: 1 });

      expect(a.volume).toBe(0);
      expect(b.volume).toBe(0.5);
      expect(c.volume).toBe(1);
    });
  });
});
