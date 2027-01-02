import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  VOICE_LANGUAGE_OPTIONS,
  MODEL_CACHE_NAME,
  VAD_MODEL_URL,
  getVoiceModelConfig,
  isVoiceModelCached,
} from '../config/voiceModels';
import { useVoiceInput } from '../hooks/useVoiceInput';

describe('voiceModels config', () => {
  it('maps all 13 MindCraft BCP-47 languages to verified TinyASR Hugging Face packs', () => {
    expect(VOICE_LANGUAGE_OPTIONS).toHaveLength(13);

    expect(getVoiceModelConfig('en-IN')).toMatchObject({
      packId: 'en',
      tinyAsrLang: 'en-GB',
      url: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/en.tzf.gz',
      vadUrl: VAD_MODEL_URL,
      cacheName: MODEL_CACHE_NAME,
    });
    expect(getVoiceModelConfig('hi-IN')).toMatchObject({ packId: 'hi-mr-ur', tinyAsrLang: 'hi' });
    expect(getVoiceModelConfig('mr-IN')).toMatchObject({ packId: 'hi-mr-ur', tinyAsrLang: 'mr' });
    expect(getVoiceModelConfig('ur-IN')).toMatchObject({ packId: 'hi-mr-ur', tinyAsrLang: 'ur' });
    expect(getVoiceModelConfig('bn-IN')).toMatchObject({
      packId: 'bn',
      tinyAsrLang: 'bn',
      url: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/bn.tzf.gz',
    });
    for (const code of ['ta-IN', 'te-IN', 'kn-IN', 'ml-IN']) {
      expect(getVoiceModelConfig(code).packId).toBe('ta-te-kn-ml');
    }
    for (const code of ['gu-IN', 'pa-IN', 'or-IN', 'as-IN']) {
      expect(getVoiceModelConfig(code).packId).toBe('gu-bn-pa-si-or-as');
    }
  });

  it('checks Cache Storage for both pack and Silero VAD URLs', async () => {
    const match = vi.fn(async (url) => (url === VAD_MODEL_URL ? new Response('vad') : undefined));
    const open = vi.fn(async () => ({ match }));
    vi.stubGlobal('caches', { open });

    expect(await isVoiceModelCached('hi-IN')).toBe(false);

    match.mockResolvedValue(new Response('ok'));
    expect(await isVoiceModelCached('hi-IN')).toBe(true);
    expect(open).toHaveBeenCalledWith(MODEL_CACHE_NAME);

    vi.unstubAllGlobals();
  });
});

describe('useVoiceInput hook', () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalWorker = globalThis.Worker;
  const originalAudioContext = globalThis.AudioContext;
  const originalAudioWorkletNode = globalThis.AudioWorkletNode;
  const originalDecompressionStream = globalThis.DecompressionStream;
  const originalSpeechRecognition = window.SpeechRecognition;

  let trackStop;
  let audioCtxClose;
  let lastWorker;
  let getUserMedia;

  const installTinyAsrStubs = () => {
    trackStop = vi.fn();
    audioCtxClose = vi.fn().mockResolvedValue();
    lastWorker = null;
    getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: trackStop }],
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    globalThis.DecompressionStream = class {};
    globalThis.AudioContext = class {
      state = 'running';
      audioWorklet = { addModule: vi.fn().mockResolvedValue() };
      createMediaStreamSource = () => ({ connect: vi.fn() });
      resume = vi.fn().mockResolvedValue();
      close = audioCtxClose;
    };
    globalThis.AudioWorkletNode = class {
      port = { onmessage: null };
      disconnect = vi.fn();
    };
    globalThis.Worker = class {
      messages = [];
      terminated = false;
      onmessage = null;
      onerror = null;
      constructor() {
        lastWorker = this;
      }
      postMessage(msg) {
        this.messages.push(msg);
      }
      terminate() {
        this.terminated = true;
      }
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
    vi.stubGlobal('caches', undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    globalThis.Worker = originalWorker;
    globalThis.AudioContext = originalAudioContext;
    globalThis.AudioWorkletNode = originalAudioWorkletNode;
    globalThis.DecompressionStream = originalDecompressionStream;
    window.SpeechRecognition = originalSpeechRecognition;
  });

  it('streams download progress, transcribes via TinyASR Worker, and stops tracks cleanly', async () => {
    installTinyAsrStubs();
    const onTranscript = vi.fn();

    const { result, unmount } = renderHook(() => useVoiceInput({
      languageCode: 'hi-IN',
      onTranscript,
    }));

    expect(getUserMedia).not.toHaveBeenCalled();

    let startPromise;
    await act(async () => {
      startPromise = result.current.start();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(result.current.isListening).toBe(true);
    expect(result.current.engine).toBe('tinyasr');
    expect(lastWorker.messages[0]).toMatchObject({
      type: 'prepare',
      packId: 'hi-mr-ur',
    });

    act(() => {
      lastWorker.onmessage({
        data: { type: 'download-progress', packId: 'hi-mr-ur', progress: 0.42, cached: false },
      });
    });
    expect(result.current.isModelDownloading).toBe(true);
    expect(result.current.downloadProgress).toBe(42);

    await act(async () => {
      lastWorker.onmessage({ data: { type: 'ready', packId: 'hi-mr-ur', cached: false } });
      await startPromise;
    });
    expect(result.current.isModelDownloading).toBe(false);
    expect(result.current.isModelCached).toBe(true);
    expect(lastWorker.messages.some((m) => m.type === 'start' && m.tinyAsrLang === 'hi')).toBe(true);

    act(() => {
      lastWorker.onmessage({ data: { type: 'started', gen: 1 } });
      lastWorker.onmessage({
        data: { type: 'events', gen: 1, ev: { type: 'commit', words: [{ text: 'Algorithms' }, { text: 'help' }] } },
      });
    });
    expect(result.current.transcript).toBe('Algorithms help');

    act(() => {
      result.current.stop();
    });
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(audioCtxClose).toHaveBeenCalledTimes(1);
    expect(result.current.isProcessing).toBe(true);

    act(() => {
      lastWorker.onmessage({ data: { type: 'stopped', gen: 1 } });
    });
    expect(result.current.isProcessing).toBe(false);
    expect(onTranscript).toHaveBeenCalledWith('Algorithms help');

    unmount();
    expect(lastWorker.terminated).toBe(true);
  });

  it('falls back to Web Speech API when DecompressionStream is unavailable', async () => {
    installTinyAsrStubs();
    globalThis.DecompressionStream = undefined;

    let lastRec = null;
    window.SpeechRecognition = class {
      constructor() {
        lastRec = this;
      }
      start() {}
      stop() {
        this.onend?.();
      }
      abort() {}
    };

    const onTranscript = vi.fn();
    const { result } = renderHook(() => useVoiceInput({
      languageCode: 'en-IN',
      onTranscript,
    }));

    await act(async () => {
      await result.current.start();
    });
    expect(result.current.engine).toBe('webspeech');
    expect(result.current.isListening).toBe(true);

    act(() => {
      lastRec.onresult({
        resultIndex: 0,
        results: [
          Object.assign([{ transcript: 'Binary trees' }], { isFinal: true }),
        ],
      });
      result.current.stop();
    });
    expect(onTranscript).toHaveBeenCalledWith('Binary trees');
  });

  it('auto-stops after 60 seconds and stops tracks on unmount during pending getUserMedia', async () => {
    vi.useFakeTimers();
    installTinyAsrStubs();

    const { result, unmount } = renderHook(() => useVoiceInput({ languageCode: 'en-IN' }));

    let startPromise;
    await act(async () => {
      startPromise = result.current.start();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      lastWorker.onmessage({ data: { type: 'ready', packId: 'en', cached: true } });
      await startPromise;
    });
    act(() => {
      lastWorker.onmessage({ data: { type: 'started', gen: 1 } });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(lastWorker.messages.some((m) => m.type === 'stop')).toBe(true);
    unmount();

    // Pending getUserMedia when unmounted -> tracks stop immediately without starting AudioContext
    const lateStop = vi.fn();
    let resolveStream;
    getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { resolveStream = resolve; }));

    const hook2 = renderHook(() => useVoiceInput({ languageCode: 'en-IN' }));
    act(() => {
      hook2.result.current.start();
    });
    hook2.unmount();
    await act(async () => {
      resolveStream({ getTracks: () => [{ stop: lateStop }] });
      await Promise.resolve();
    });
    expect(lateStop).toHaveBeenCalledTimes(1);
  });
});
