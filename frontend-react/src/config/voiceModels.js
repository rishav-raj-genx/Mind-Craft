export const MODEL_BASE_URL = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/';
export const VAD_MODEL_URL = `${MODEL_BASE_URL}silero_vad.onnx.gz`;
export const VAD_APPROX_BYTES = Math.round(1.85 * 1024 * 1024);
export const MODEL_CACHE_NAME = 'tinyasr-models-v1';

export const MODEL_PACKS = {
  en: {
    id: 'en',
    file: 'en.tzf.gz',
    url: `${MODEL_BASE_URL}en.tzf.gz`,
    approxBytes: Math.round(33.73 * 1024 * 1024),
  },
  'hi-mr-ur': {
    id: 'hi-mr-ur',
    file: 'hi-mr-ur.tzf.gz',
    url: `${MODEL_BASE_URL}hi-mr-ur.tzf.gz`,
    approxBytes: Math.round(30.37 * 1024 * 1024),
  },
  bn: {
    id: 'bn',
    file: 'bn.tzf.gz',
    url: `${MODEL_BASE_URL}bn.tzf.gz`,
    approxBytes: Math.round(34.17 * 1024 * 1024),
  },
  'ta-te-kn-ml': {
    id: 'ta-te-kn-ml',
    file: 'ta-te-kn-ml.tzf.gz',
    url: `${MODEL_BASE_URL}ta-te-kn-ml.tzf.gz`,
    approxBytes: Math.round(36.95 * 1024 * 1024),
  },
  'gu-bn-pa-si-or-as': {
    id: 'gu-bn-pa-si-or-as',
    file: 'gu-bn-pa-si-or-as.tzf.gz',
    url: `${MODEL_BASE_URL}gu-bn-pa-si-or-as.tzf.gz`,
    approxBytes: Math.round(36.52 * 1024 * 1024),
  },
};

export const VOICE_LANGUAGE_OPTIONS = [
  { code: 'en-IN', label: 'English (India)', shortLabel: 'English', packId: 'en', tinyAsrLang: 'en-GB' },
  { code: 'hi-IN', label: 'Hindi', shortLabel: 'Hindi', packId: 'hi-mr-ur', tinyAsrLang: 'hi' },
  { code: 'ta-IN', label: 'Tamil', shortLabel: 'Tamil', packId: 'ta-te-kn-ml', tinyAsrLang: 'ta' },
  { code: 'te-IN', label: 'Telugu', shortLabel: 'Telugu', packId: 'ta-te-kn-ml', tinyAsrLang: 'te' },
  { code: 'bn-IN', label: 'Bengali', shortLabel: 'Bengali', packId: 'bn', tinyAsrLang: 'bn' },
  { code: 'kn-IN', label: 'Kannada', shortLabel: 'Kannada', packId: 'ta-te-kn-ml', tinyAsrLang: 'kn' },
  { code: 'mr-IN', label: 'Marathi', shortLabel: 'Marathi', packId: 'hi-mr-ur', tinyAsrLang: 'mr' },
  { code: 'gu-IN', label: 'Gujarati', shortLabel: 'Gujarati', packId: 'gu-bn-pa-si-or-as', tinyAsrLang: 'gu' },
  { code: 'ml-IN', label: 'Malayalam', shortLabel: 'Malayalam', packId: 'ta-te-kn-ml', tinyAsrLang: 'ml' },
  { code: 'pa-IN', label: 'Punjabi', shortLabel: 'Punjabi', packId: 'gu-bn-pa-si-or-as', tinyAsrLang: 'pa' },
  { code: 'or-IN', label: 'Odia', shortLabel: 'Odia', packId: 'gu-bn-pa-si-or-as', tinyAsrLang: 'or' },
  { code: 'as-IN', label: 'Assamese', shortLabel: 'Assamese', packId: 'gu-bn-pa-si-or-as', tinyAsrLang: 'as' },
  { code: 'ur-IN', label: 'Urdu', shortLabel: 'Urdu', packId: 'hi-mr-ur', tinyAsrLang: 'ur' },
];

export const FIND_MATE_LANGUAGE_OPTIONS = VOICE_LANGUAGE_OPTIONS.filter((opt) => (
  ['en-IN', 'hi-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'bn-IN', 'gu-IN', 'pa-IN'].includes(opt.code)
));

export function getVoiceModelConfig(bcp47Code = 'en-IN') {
  const entry = VOICE_LANGUAGE_OPTIONS.find((opt) => opt.code === bcp47Code) || VOICE_LANGUAGE_OPTIONS[0];
  const pack = MODEL_PACKS[entry.packId];
  return {
    ...entry,
    url: pack.url,
    file: pack.file,
    approxBytes: pack.approxBytes,
    vadUrl: VAD_MODEL_URL,
    vadApproxBytes: VAD_APPROX_BYTES,
    cacheName: MODEL_CACHE_NAME,
  };
}

export async function isVoiceModelCached(bcp47Code) {
  if (typeof caches === 'undefined') return false;
  const config = getVoiceModelConfig(bcp47Code);
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const [modelHit, vadHit] = await Promise.all([
      cache.match(config.url),
      cache.match(VAD_MODEL_URL),
    ]);
    return Boolean(modelHit && vadHit);
  } catch {
    return false;
  }
}
