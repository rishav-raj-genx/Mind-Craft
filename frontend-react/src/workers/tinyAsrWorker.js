// Dedicated Web Worker running single-threaded TinyASR WebAssembly SIMD128.
// Lazy-loads only the selected model pack + Silero VAD, caching both in Cache Storage.

const MODEL_CACHE_NAME = 'tinyasr-models-v1';
const BEAM = 0;

let wasmExports = null;
let wasmMemory = null;
let vadBytes = null;
let activeSession = 0;
let activeModel = 0;
let activeGen = 0;
const loadedModels = new Map();

const getMem = () => new Uint8Array(wasmMemory.buffer);

function readCStr(ptr) {
  if (!ptr) return '';
  const mem = getMem();
  let end = ptr;
  while (mem[end]) end += 1;
  return new TextDecoder().decode(mem.slice(ptr, end));
}

function allocBytes(bytes) {
  const ptr = wasmExports.tinyasr_alloc(bytes.length);
  getMem().set(bytes, ptr);
  return [ptr, bytes.length];
}

function freeBytes([ptr, len]) {
  wasmExports.tinyasr_dealloc(ptr, len);
}

function allocCStr(str) {
  return allocBytes(new TextEncoder().encode(`${str}\0`));
}

function withPcm(samples, fn) {
  const ptr = wasmExports.tinyasr_alloc(samples.length * 4);
  new Float32Array(wasmMemory.buffer, ptr, samples.length).set(samples);
  try {
    return fn(ptr);
  } finally {
    wasmExports.tinyasr_dealloc(ptr, samples.length * 4);
  }
}

function joinWords(words) {
  if (!Array.isArray(words) || words.length === 0) return '';
  let out = '';
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (!w?.text) continue;
    if (out && !w.join) out += ' ';
    out += w.text;
  }
  return out.trim();
}

async function gunzip(buffer) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not supported in this browser.');
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function openModelCache() {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(MODEL_CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchWithProgressAndCache(url, approxBytes, onProgress) {
  const cache = await openModelCache();
  if (cache) {
    try {
      const cached = await cache.match(url);
      if (cached) {
        const buf = await cached.arrayBuffer();
        onProgress(buf.byteLength, buf.byteLength, true);
        return buf;
      }
    } catch {
      // Fall through to network fetch if cache read fails
    }
  }

  const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`Failed to fetch model (${response.status}): ${url}`);
  }

  const headerLength = Number(response.headers.get('content-length')) || 0;
  const total = headerLength > 0 ? headerLength : approxBytes;

  let bytes;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, Math.max(total, loaded), false);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    bytes = merged.buffer;
  } else {
    bytes = await response.arrayBuffer();
    onProgress(bytes.byteLength, Math.max(total, bytes.byteLength), false);
  }

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice(0), {
          headers: { 'Content-Type': 'application/gzip' },
        }),
      );
    } catch {
      // Private browsing / quota limit: continue with in-memory buffer
    }
  }

  return bytes;
}

async function loadWasmModule(basePath = '/wasm') {
  if (wasmExports) return wasmExports;
  const env = { now: () => performance.now() / 1000 };

  let wasmBuffer = null;
  try {
    const relaxedRes = await fetch(`${basePath}/tinyasr-relaxed.wasm`);
    if (relaxedRes.ok) {
      const candidate = await relaxedRes.arrayBuffer();
      if (WebAssembly.validate(candidate)) {
        wasmBuffer = candidate;
      }
    }
  } catch {
    // Fall back to standard SIMD128 build
  }

  if (!wasmBuffer) {
    const plainRes = await fetch(`${basePath}/tinyasr.wasm`);
    if (!plainRes.ok) {
      throw new Error(`Failed to fetch TinyASR WASM (${plainRes.status})`);
    }
    wasmBuffer = await plainRes.arrayBuffer();
  }

  const mod = new WebAssembly.Module(wasmBuffer);
  const instance = new WebAssembly.Instance(mod, { env });
  wasmExports = instance.exports;
  wasmMemory = wasmExports.memory;
  return wasmExports;
}

function loadPackIntoWasm(packId, asrBuffer) {
  if (loadedModels.has(packId)) {
    return loadedModels.get(packId);
  }
  const asr = allocBytes(new Uint8Array(asrBuffer));
  const vad = allocBytes(vadBytes);
  const errPtr = wasmExports.tinyasr_alloc(256);
  getMem()[errPtr] = 0;

  let modelPtr;
  try {
    modelPtr = wasmExports.tinyasr_load(asr[0], asr[1], vad[0], vad[1], errPtr, 256);
    const errMsg = readCStr(errPtr);
    if (!modelPtr) {
      throw new Error(errMsg || `Failed to load model pack "${packId}"`);
    }
  } finally {
    freeBytes(asr);
    freeBytes(vad);
    wasmExports.tinyasr_dealloc(errPtr, 256);
  }

  loadedModels.set(packId, modelPtr);
  return modelPtr;
}

function emitEvents(rawJson, gen) {
  if (!rawJson) return;
  let events;
  try {
    events = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (!Array.isArray(events)) return;
  for (const ev of events) {
    if (ev.type === 'commit') {
      self.postMessage({ type: 'events', gen, ev });
    } else if (ev.type === 'replace') {
      self.postMessage({ type: 'events', gen, ev });
    } else if (ev.type === 'partial') {
      self.postMessage({ type: 'events', gen, ev });
    }
  }
}

function finishActiveSession() {
  if (!activeSession) return;
  const session = activeSession;
  activeSession = 0;
  try {
    const raw = readCStr(wasmExports.tinyasr_session_finish(session));
    emitEvents(raw, activeGen);
  } finally {
    wasmExports.tinyasr_session_free(session);
  }
}

function startSession(modelPtr, tinyAsrLang, gen) {
  finishActiveSession();
  activeGen = gen;
  activeModel = modelPtr;

  const langArg = allocCStr(tinyAsrLang || '');
  const errPtr = wasmExports.tinyasr_alloc(512);
  getMem()[errPtr] = 0;
  let sessionPtr;
  try {
    sessionPtr = wasmExports.tinyasr_session_new(
      activeModel,
      langArg[0],
      wasmExports.tinyasr_clock(),
      BEAM,
      0,
      errPtr,
      512,
    );
    const errMsg = readCStr(errPtr);
    if (!sessionPtr) {
      throw new Error(errMsg || `Could not start session for "${tinyAsrLang}"`);
    }
    activeSession = sessionPtr;
  } finally {
    freeBytes(langArg);
    wasmExports.tinyasr_dealloc(errPtr, 512);
  }
}

function disposeAll() {
  finishActiveSession();
  for (const modelPtr of loadedModels.values()) {
    try {
      wasmExports?.tinyasr_free(modelPtr);
    } catch {
      // Ignore cleanup errors during teardown
    }
  }
  loadedModels.clear();
  activeModel = 0;
  vadBytes = null;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'prepare') {
      const { packId, url, approxBytes, vadUrl, vadApproxBytes, wasmBasePath } = msg;
      await loadWasmModule(wasmBasePath || '/wasm');

      const totalEstimate = (approxBytes || 0) + (vadBytes ? 0 : (vadApproxBytes || 0));
      let vadLoaded = 0;
      let modelLoaded = 0;
      let fromCache = true;

      const reportProgress = () => {
        const loaded = vadLoaded + modelLoaded;
        const total = Math.max(totalEstimate, loaded, 1);
        const progress = Math.min(0.99, loaded / total);
        self.postMessage({
          type: 'download-progress',
          packId,
          progress,
          loaded,
          total,
          cached: fromCache,
        });
      };

      if (!vadBytes) {
        const compressedVad = await fetchWithProgressAndCache(
          vadUrl,
          vadApproxBytes || 2_000_000,
          (loaded, _t, cached) => {
            vadLoaded = loaded;
            if (!cached) fromCache = false;
            reportProgress();
          },
        );
        vadBytes = new Uint8Array(await gunzip(compressedVad));
      }

      if (!loadedModels.has(packId)) {
        const compressedModel = await fetchWithProgressAndCache(
          url,
          approxBytes || 35_000_000,
          (loaded, _t, cached) => {
            modelLoaded = loaded;
            if (!cached) fromCache = false;
            reportProgress();
          },
        );
        const rawModel = await gunzip(compressedModel);
        loadPackIntoWasm(packId, rawModel);
      }

      self.postMessage({ type: 'download-progress', packId, progress: 1, loaded: totalEstimate, total: totalEstimate, cached: fromCache });
      self.postMessage({ type: 'ready', packId, cached: fromCache });
    } else if (msg.type === 'start') {
      const modelPtr = loadedModels.get(msg.packId);
      if (!modelPtr) {
        throw new Error(`Model pack "${msg.packId}" is not loaded.`);
      }
      startSession(modelPtr, msg.tinyAsrLang, msg.gen);
      self.postMessage({ type: 'started', gen: msg.gen });
    } else if (msg.type === 'audio') {
      if (activeSession && msg.gen === activeGen && msg.samples?.length) {
        const raw = readCStr(withPcm(msg.samples, (ptr) => wasmExports.tinyasr_session_push(activeSession, ptr, msg.samples.length)));
        emitEvents(raw, activeGen);
      }
    } else if (msg.type === 'stop') {
      finishActiveSession();
      self.postMessage({ type: 'stopped', gen: msg.gen });
    } else if (msg.type === 'cancel') {
      if (activeSession) {
        const s = activeSession;
        activeSession = 0;
        wasmExports?.tinyasr_session_free(s);
      }
    } else if (msg.type === 'dispose') {
      disposeAll();
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      request: msg.type,
      packId: msg.packId,
      gen: msg.gen ?? activeGen,
      message: err?.message || 'TinyASR worker error',
      fallbackRecommended: true,
    });
  }
};

export { joinWords };
