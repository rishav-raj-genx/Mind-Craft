import { useCallback, useEffect, useRef, useState } from 'react';
import { getVoiceModelConfig, isVoiceModelCached } from '../config/voiceModels';

function formatWords(words) {
  if (!Array.isArray(words) || words.length === 0) return '';
  let out = '';
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (!word?.text) continue;
    if (out && !word.join) out += ' ';
    out += word.text;
  }
  return out.trim();
}

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function supportsTinyAsr() {
  return (
    typeof window !== 'undefined'
    && typeof Worker !== 'undefined'
    && typeof WebAssembly !== 'undefined'
    && typeof DecompressionStream !== 'undefined'
    && typeof AudioContext !== 'undefined'
    && Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

/**
 * Shared client-side voice input hook powered by TinyASR (browser WASM SIMD128)
 * inside a dedicated Web Worker with Web Speech API fallback.
 *
 * Guarantees immediate MediaStream track cleanup on stop, auto-stop timeout, and unmount.
 */
export function useVoiceInput({
  languageCode = 'en-IN',
  maxDurationMs = 60_000,
  onTranscript,
  onPartial,
} = {}) {
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isModelDownloading, setIsModelDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [isModelCached, setIsModelCached] = useState(false);
  const [engine, setEngine] = useState(null); // 'tinyasr' | 'webspeech' | null
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const workerRef = useRef(null);
  const recognitionRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const workletNodeRef = useRef(null);
  const timerRef = useRef(null);
  const isUnmountingRef = useRef(false);
  const isActiveRef = useRef(false);
  const isReadyRef = useRef(false);
  const genRef = useRef(0);
  const committedWordsRef = useRef([]);
  const pendingChunksRef = useRef([]);
  const stopReasonRef = useRef('manual'); // 'manual' | 'timeout' | 'cancel' | 'unmount'
  const preparePromiseRef = useRef(null);
  const preparedPackRef = useRef(null);

  const onTranscriptRef = useRef(onTranscript);
  const onPartialRef = useRef(onPartial);
  const languageCodeRef = useRef(languageCode);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
    onPartialRef.current = onPartial;
    languageCodeRef.current = languageCode;
  }, [onTranscript, onPartial, languageCode]);

  useEffect(() => {
    let active = true;
    isVoiceModelCached(languageCode).then((cached) => {
      if (active) setIsModelCached(cached);
    });
    return () => {
      active = false;
    };
  }, [languageCode]);

  const clearAutoStopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopMediaCapture = useCallback(() => {
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      workletNodeRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      ctx.close?.().catch(() => {});
    }
  }, []);

  const emitFinalTranscript = useCallback((rawText) => {
    if (isUnmountingRef.current || stopReasonRef.current === 'cancel' || stopReasonRef.current === 'unmount') {
      return;
    }
    const clean = String(rawText || '').trim();
    if (!clean) {
      if (stopReasonRef.current !== 'timeout') {
        setNotice("Couldn't hear anything clearly — please try speaking again.");
      }
      return;
    }
    setNotice('');
    setTranscript(clean);
    onTranscriptRef.current?.(clean);
  }, []);

  const startWebSpeechFallback = useCallback((fallbackReason) => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setIsModelDownloading(false);
      setIsProcessing(false);
      setIsListening(false);
      setError(
        fallbackReason
        || 'Voice input is not supported in this browser. Please use Chrome, Edge, or Safari 16.4+.',
      );
      return false;
    }

    stopMediaCapture();
    clearAutoStopTimer();
    setIsModelDownloading(false);
    setEngine('webspeech');
    setNotice(fallbackReason ? 'On-device model unavailable — using browser speech recognition.' : '');

    const recognition = new Ctor();
    recognition.lang = languageCodeRef.current || 'en-IN';
    recognition.interimResults = true;
    recognition.continuous = true;
    recognitionRef.current = recognition;

    let finalText = '';
    let latestInterim = '';

    recognition.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const piece = res?.[0]?.transcript || '';
        if (res.isFinal) {
          finalText = `${finalText} ${piece}`.trim();
        } else {
          interim = `${interim} ${piece}`.trim();
        }
      }
      latestInterim = interim;
      const combined = `${finalText} ${interim}`.trim();
      if (combined) {
        setTranscript(combined);
        onPartialRef.current?.(combined);
      }
    };

    recognition.onerror = (ev) => {
      clearAutoStopTimer();
      isActiveRef.current = false;
      recognitionRef.current = null;
      if (isUnmountingRef.current) return;
      setIsListening(false);
      setIsProcessing(false);
      if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
        setError('Microphone access is required for voice input. Please allow access in your browser settings.');
      } else if (ev?.error === 'no-speech') {
        setNotice("Couldn't hear anything clearly — please try speaking again.");
      } else if (ev?.error !== 'aborted') {
        setNotice('');
        setError(`Voice recognition failed (${ev?.error || 'unknown'}). Please try typing.`);
      }
    };

    recognition.onend = () => {
      clearAutoStopTimer();
      isActiveRef.current = false;
      recognitionRef.current = null;
      if (isUnmountingRef.current) return;
      setIsListening(false);
      setIsProcessing(false);
      emitFinalTranscript(`${finalText} ${latestInterim}`.trim());
    };

    stopReasonRef.current = 'manual';
    isActiveRef.current = true;
    setIsListening(true);
    setIsProcessing(false);

    try {
      recognition.start();
    } catch (err) {
      isActiveRef.current = false;
      recognitionRef.current = null;
      setIsListening(false);
      setError(`Voice recognition could not start: ${err?.message || 'unknown error'}`);
      return false;
    }

    if (maxDurationMs > 0) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        stopReasonRef.current = 'timeout';
        setNotice('Maximum recording length (60s) reached — finalizing transcript.');
        try {
          recognition.stop();
        } catch {
          // Ignore stop errors
        }
      }, maxDurationMs);
    }

    return true;
  }, [clearAutoStopTimer, emitFinalTranscript, maxDurationMs, stopMediaCapture]);

  const ensureWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;

    const worker = new Worker(
      new URL('../workers/tinyAsrWorker.js', import.meta.url),
      { type: 'module' },
    );

    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'download-progress') {
        if (!isUnmountingRef.current) {
          setIsModelDownloading(!msg.cached && msg.progress < 1);
          setDownloadProgress(Math.round((msg.progress || 0) * 100));
        }
      } else if (msg.type === 'ready') {
        preparedPackRef.current = msg.packId;
        setIsModelDownloading(false);
        setDownloadProgress(100);
        setIsModelCached(true);
        if (preparePromiseRef.current) {
          preparePromiseRef.current.resolve();
          preparePromiseRef.current = null;
        }
      } else if (msg.type === 'started') {
        isReadyRef.current = true;
        const queued = pendingChunksRef.current;
        pendingChunksRef.current = [];
        for (const chunk of queued) {
          worker.postMessage({ type: 'audio', gen: msg.gen, samples: chunk }, [chunk.buffer]);
        }
      } else if (msg.type === 'events' && msg.gen === genRef.current) {
        const inner = msg.ev || {};
        if (inner.type === 'commit') {
          committedWordsRef.current = [...committedWordsRef.current, ...(inner.words || [])];
          const text = formatWords(committedWordsRef.current);
          if (text && !isUnmountingRef.current) {
            setTranscript(text);
            onPartialRef.current?.(text);
          }
        } else if (inner.type === 'replace') {
          committedWordsRef.current = inner.words || [];
          const text = formatWords(committedWordsRef.current);
          if (!isUnmountingRef.current) {
            setTranscript(text);
            onPartialRef.current?.(text);
          }
        } else if (inner.type === 'partial') {
          const preview = formatWords([
            ...committedWordsRef.current,
            ...(inner.open || []),
            ...(inner.tail || []),
          ]);
          if (preview && !isUnmountingRef.current) {
            setTranscript(preview);
            onPartialRef.current?.(preview);
          }
        }
      } else if (msg.type === 'stopped' && msg.gen === genRef.current) {
        isReadyRef.current = false;
        isActiveRef.current = false;
        if (!isUnmountingRef.current) {
          setIsProcessing(false);
          setIsListening(false);
          emitFinalTranscript(formatWords(committedWordsRef.current));
        }
      } else if (msg.type === 'error') {
        if (preparePromiseRef.current) {
          preparePromiseRef.current.reject(new Error(msg.message || 'TinyASR error'));
          preparePromiseRef.current = null;
          return;
        }
        isReadyRef.current = false;
        isActiveRef.current = false;
        stopMediaCapture();
        clearAutoStopTimer();
        if (!isUnmountingRef.current) {
          setIsModelDownloading(false);
          setIsProcessing(false);
          setIsListening(false);
          setNotice('');
          if (msg.fallbackRecommended && getSpeechRecognitionCtor()) {
            startWebSpeechFallback(msg.message);
          } else {
            setError(msg.message || 'Voice transcription failed. Please try typing.');
          }
        }
      }
    };

    worker.onerror = (ev) => {
      const message = ev?.message || 'TinyASR worker failed to load.';
      if (preparePromiseRef.current) {
        preparePromiseRef.current.reject(new Error(message));
        preparePromiseRef.current = null;
      } else if (!isUnmountingRef.current) {
        stopMediaCapture();
        clearAutoStopTimer();
        isActiveRef.current = false;
        setIsModelDownloading(false);
        setIsProcessing(false);
        setIsListening(false);
        setError(message);
      }
    };

    workerRef.current = worker;
    return worker;
  }, [clearAutoStopTimer, emitFinalTranscript, startWebSpeechFallback, stopMediaCapture]);

  const stop = useCallback(() => {
    clearAutoStopTimer();
    stopReasonRef.current = 'manual';

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        recognitionRef.current = null;
      }
      isActiveRef.current = false;
      setIsListening(false);
      return;
    }

    stopMediaCapture();
    if (!isActiveRef.current) return;
    isActiveRef.current = false;
    setIsListening(false);

    if (workerRef.current && isReadyRef.current) {
      setIsProcessing(true);
      workerRef.current.postMessage({ type: 'stop', gen: genRef.current });
    } else {
      pendingChunksRef.current = [];
      setIsProcessing(false);
      setIsModelDownloading(false);
    }
  }, [clearAutoStopTimer, stopMediaCapture]);

  const cancel = useCallback(() => {
    clearAutoStopTimer();
    stopReasonRef.current = 'cancel';
    pendingChunksRef.current = [];
    committedWordsRef.current = [];
    isActiveRef.current = false;
    isReadyRef.current = false;
    stopMediaCapture();

    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // Ignore abort errors
      }
      recognitionRef.current = null;
    }

    if (workerRef.current) {
      try {
        workerRef.current.postMessage({ type: 'cancel' });
      } catch {
        // Ignore postMessage errors
      }
    }

    setIsListening(false);
    setIsProcessing(false);
    setIsModelDownloading(false);
  }, [clearAutoStopTimer, stopMediaCapture]);

  const start = useCallback(async () => {
    setError('');
    setNotice('');
    setTranscript('');
    committedWordsRef.current = [];
    pendingChunksRef.current = [];
    stopReasonRef.current = 'manual';

    if (!supportsTinyAsr()) {
      startWebSpeechFallback();
      return;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      stopMediaCapture();
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        setError('Microphone access is required for voice input. Please allow access in your browser settings.');
      } else {
        setError(`Microphone access failed: ${err?.message || 'unknown error'}`);
      }
      return;
    }

    if (isUnmountingRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    streamRef.current = stream;
    const modelCfg = getVoiceModelConfig(languageCodeRef.current);

    try {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      await ctx.audioWorklet.addModule('/wasm/pcm-worklet.js');

      if (isUnmountingRef.current) {
        stopMediaCapture();
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'tinyasr-pcm-processor');
      workletNodeRef.current = node;
      const gen = genRef.current + 1;
      genRef.current = gen;

      node.port.onmessage = (ev) => {
        const samples = ev.data;
        if (!samples?.length || genRef.current !== gen) return;
        if (workerRef.current && isReadyRef.current) {
          workerRef.current.postMessage({ type: 'audio', gen, samples }, [samples.buffer]);
        } else {
          pendingChunksRef.current.push(samples);
        }
      };

      source.connect(node);
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      setEngine('tinyasr');
      isActiveRef.current = true;
      setIsListening(true);

      const worker = ensureWorker();
      if (preparedPackRef.current !== modelCfg.packId) {
        setIsModelDownloading(!isModelCached);
        setDownloadProgress(0);
        await new Promise((resolve, reject) => {
          preparePromiseRef.current = { resolve, reject };
          worker.postMessage({
            type: 'prepare',
            packId: modelCfg.packId,
            url: modelCfg.url,
            approxBytes: modelCfg.approxBytes,
            vadUrl: modelCfg.vadUrl,
            vadApproxBytes: modelCfg.vadApproxBytes,
            wasmBasePath: '/wasm',
          });
        });
      }

      if (isUnmountingRef.current || stopReasonRef.current === 'cancel' || !isActiveRef.current) {
        if (stopReasonRef.current === 'manual' && !isActiveRef.current) {
          pendingChunksRef.current = [];
        }
        return;
      }

      worker.postMessage({
        type: 'start',
        packId: modelCfg.packId,
        tinyAsrLang: modelCfg.tinyAsrLang,
        gen,
      });

      if (maxDurationMs > 0) {
        clearAutoStopTimer();
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          stopReasonRef.current = 'timeout';
          setNotice('Maximum recording length (60s) reached — finalizing transcript.');
          stopMediaCapture();
          isActiveRef.current = false;
          setIsListening(false);
          if (workerRef.current && isReadyRef.current) {
            setIsProcessing(true);
            workerRef.current.postMessage({ type: 'stop', gen });
          } else {
            setIsProcessing(false);
          }
        }, maxDurationMs);
      }
    } catch (err) {
      stopMediaCapture();
      clearAutoStopTimer();
      isActiveRef.current = false;
      isReadyRef.current = false;
      setIsModelDownloading(false);
      setIsListening(false);
      setIsProcessing(false);
      if (isUnmountingRef.current) return;
      if (getSpeechRecognitionCtor()) {
        startWebSpeechFallback(err?.message);
      } else {
        setError(err?.message || 'Could not initialize on-device voice recognition.');
      }
    }
  }, [clearAutoStopTimer, ensureWorker, isModelCached, maxDurationMs, startWebSpeechFallback, stopMediaCapture]);

  useEffect(() => {
    isUnmountingRef.current = false;
    return () => {
      isUnmountingRef.current = true;
      stopReasonRef.current = 'unmount';
      clearAutoStopTimer();
      stopMediaCapture();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore abort errors
        }
        recognitionRef.current = null;
      }
      if (workerRef.current) {
        try {
          workerRef.current.postMessage({ type: 'dispose' });
          workerRef.current.terminate();
        } catch {
          // Ignore worker teardown errors
        }
        workerRef.current = null;
      }
    };
  }, [clearAutoStopTimer, stopMediaCapture]);

  return {
    start,
    stop,
    cancel,
    isListening,
    isProcessing,
    isModelDownloading,
    downloadProgress,
    isModelCached,
    engine,
    transcript,
    error,
    notice,
    clearMessages: () => {
      setError('');
      setNotice('');
    },
  };
}
