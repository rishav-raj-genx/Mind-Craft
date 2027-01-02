import { useState, useEffect, useRef, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { compressImageFile } from '../utils/imageCompress';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import {
  useAddAnswer,
  useCreateDoubt,
  useDoubt,
  useDoubts,
  useResolveDoubt,
  useToggleDoubtUpvote,
  useAcceptAnswer,
} from '../hooks/useDoubtForum';
import { voiceService } from '../services/voiceService';
import { useDebounce } from '../hooks/useDebounce';
import { Plus, MessageCircle, X, ChevronUp, Send, Tag, Loader2, AlertCircle, Clock, Eye, CheckCircle2, Sparkles, Image as ImageIcon, ChevronLeft, ChevronRight, Mic, Square, Search } from 'lucide-react';
import { getAvatarUrl } from '../utils/avatar';
import DOMPurify from 'dompurify';

const escapeHtml = (str) =>
  str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const sanitizeAndFormatMarkdown = (content) => {
  if (!content) return '';
  const escaped = escapeHtml(String(content));
  const formatted = escaped
    .replace(/```([\s\S]*?)```/g, '<pre class="bg-gray-100 dark:bg-gray-800 p-2.5 rounded-lg overflow-x-auto my-2 text-xs font-mono"><code>$1</code></pre>')
    .replace(/`([^`]+)`/g, '<code class="bg-gray-100 dark:bg-gray-800 px-1 py-0.5 rounded text-xs font-mono">$1</code>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>');

  return DOMPurify.sanitize(formatted, {
    ALLOWED_TAGS: ['em', 'strong', 'code', 'pre', 'br'],
    ALLOWED_ATTR: ['class'],
  });
};

const RECORDER_MIME_OPTIONS = [
  { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
  { mimeType: 'audio/webm', extension: 'webm' },
  { mimeType: 'audio/mp4', extension: 'm4a' },
  { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
  { mimeType: '', extension: 'webm' },
];

const MAX_RECORDING_DURATION_MS = 60_000;

// Matches SUPPORTED_LANGUAGES in backend/src/services/sarvamAI.js
const VOICE_LANGUAGE_OPTIONS = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'pa-IN', label: 'Punjabi' },
  { code: 'or-IN', label: 'Odia' },
  { code: 'as-IN', label: 'Assamese' },
  { code: 'ur-IN', label: 'Urdu' },
];

const getSupportedRecorderFormat = () => {
  if (typeof MediaRecorder === 'undefined') return null;
  return RECORDER_MIME_OPTIONS.find(({ mimeType }) => !mimeType || MediaRecorder.isTypeSupported(mimeType));
};

const TAGS = ['#DSA', '#Math', '#Physics', '#Economics', '#Web Dev', '#Python', '#ML', '#Other'];
const FILTERS = ['All Doubts', 'My Doubts', '#DSA', '#Math', '#Physics', '#Economics', '#Web Dev', '#Python', '#ML', '#Other'];
const MAX_DOUBT_IMAGES = 4;

const compressDoubtImage = async (file) => compressImageFile(file);

// Format timestamp
const timeAgo = (ts) => {
  if (!ts) return '';
  const now = Date.now();
  const diff = now - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

const tagColor = (tag) => {
  const map = {
    '#DSA': 'text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-900/30 border-purple-200 dark:border-purple-700',
    '#Math': 'text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-700',
    '#Physics': 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-700',
    '#Economics': 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 border-amber-200 dark:border-amber-700',
    '#Web Dev': 'text-cyan-600 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-900/30 border-cyan-200 dark:border-cyan-700',
    '#Python': 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 border-indigo-200 dark:border-indigo-700',
    '#ML': 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-900/30 border-rose-200 dark:border-rose-700',
  };
  return map[tag] || 'text-gray-600 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/30 border-gray-200 dark:border-gray-700';
};

const AIAssistHint = ({ hint, status, error }) => {
  if (!hint && !status && !error) return null;

  const normalizedStatus = String(status || '').toLowerCase();
  const message = hint || (
    normalizedStatus === 'failed'
      ? (error || 'AI Assist could not generate a Sarvam study hint for this doubt yet.')
      : normalizedStatus === 'pending'
        ? 'AI Assist is generating a Sarvam study hint...'
        : 'AI Assist is waiting for the Sarvam study hint.'
  );

  return (
    <div className="mt-3 rounded-xl border border-cyan-200 dark:border-cyan-800 bg-cyan-50 dark:bg-cyan-950/30 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-cyan-700 dark:text-cyan-300 mb-1">
        {normalizedStatus === 'pending' ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
        AI Assist
      </div>
      <p className="text-sm leading-relaxed whitespace-pre-line text-gray-700 dark:text-gray-300">{message}</p>
    </div>
  );
};

const ImageSlideshowModal = ({ images = [], startIndex = 0, onClose }) => {
  const [index, setIndex] = useState(startIndex);
  const current = images[index];
  const hasCurrent = Boolean(current);

  useEffect(() => {
    // The viewer can be reused for a different selected image.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIndex(startIndex);
  }, [startIndex]);

  useEffect(() => {
    if (!hasCurrent) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [hasCurrent]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        setIndex((curr) => (curr - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        setIndex((curr) => (curr + 1) % images.length);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [images.length, onClose]);

  const goPrev = () => setIndex(curr => (curr - 1 + images.length) % images.length);
  const goNext = () => setIndex(curr => (curr + 1) % images.length);

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <button onClick={onClose} aria-label="Close image preview" className="absolute top-5 right-5 w-11 h-11 rounded-full bg-white/95 text-gray-900 flex items-center justify-center shadow-lg hover:scale-105 transition-transform">
        <X size={22} />
      </button>
      <img
        src={current.dataUri}
        alt={`Doubt attachment ${index + 1} of ${images.length}`}
        className="max-w-full max-h-[76vh] object-contain rounded-2xl shadow-2xl"
      />
      {images.length > 1 && (
        <div className="absolute bottom-8 left-0 right-0 flex items-center justify-center gap-4 pointer-events-none">
          <button onClick={goPrev} aria-label="Previous image" className="pointer-events-auto w-12 h-12 rounded-full bg-[#DCFD8B] text-[#151f00] flex items-center justify-center shadow-lg hover:scale-105 transition-transform">
            <ChevronLeft size={24} />
          </button>
          <span className="px-4 py-2 rounded-full bg-white/10 border border-white/20 text-white text-sm font-bold">
            {index + 1} / {images.length}
          </span>
          <button onClick={goNext} aria-label="Next image" className="pointer-events-auto w-12 h-12 rounded-full bg-[#DCFD8B] text-[#151f00] flex items-center justify-center shadow-lg hover:scale-105 transition-transform">
            <ChevronRight size={24} />
          </button>
        </div>
      )}
    </div>
  );
};

const DoubtImageGrid = ({ images = [], onImageOpen }) => {
  if (!images.length) return null;
  const visible = images.slice(0, 4);
  const gridClass =
    visible.length === 1
      ? 'grid-cols-1'
      : visible.length === 3
        ? 'grid-cols-3'
        : 'grid-cols-2';
  const heightClass =
    visible.length === 1
      ? 'h-52'
      : visible.length === 3
        ? 'h-32'
        : 'h-36';

  return (
    <div className={`mt-3 grid ${gridClass} gap-2`}>
      {visible.map((img, idx) => (
        <button
          key={img.id || idx}
          type="button"
          onClick={() => onImageOpen(images, idx)}
          aria-label={`View attachment ${idx + 1} of ${images.length}`}
          className={`relative w-full ${heightClass} rounded-2xl overflow-hidden bg-gray-100 dark:bg-gray-800 border border-gray-200/70 dark:border-gray-700/70 group/img`}
        >
          <img
            src={img.dataUri}
            alt={`Doubt attachment ${idx + 1}`}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover group-hover/img:scale-[1.02] transition-transform duration-200"
          />
          {visible.length > 1 && (
            <span className="absolute right-2 bottom-2 rounded-full bg-black/65 text-white text-[10px] font-bold px-2 py-0.5">
              {idx + 1}/{images.length}
            </span>
          )}
        </button>
      ))}
    </div>
  );
};

const submissionError = (err, fallback) => {
  const data = err?.response?.data;
  const details = Array.isArray(data?.details)
    ? data.details.map((d) => d.message).filter(Boolean).join(' ')
    : '';
  return details || data?.message || data?.error || err?.message || fallback;
};

// ── Add Doubt Modal ───────────────────────────────────────────────────
const AddDoubtModal = ({ onClose, onSubmit, loading }) => {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tag, setTag] = useState(TAGS[0]);
  const [images, setImages] = useState([]);
  const [compressingImages, setCompressingImages] = useState(false);
  const [compressionProgress, setCompressionProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const imagesRef = useRef([]);

  const [recording, setRecording] = useState(false);
  const [processingVoice, setProcessingVoice] = useState(false);
  const [voiceLang, setVoiceLang] = useState('en-IN');
  const [voiceNotice, setVoiceNotice] = useState('');
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const streamRef = useRef(null);
  const recordingTimerRef = useRef(null);
  const recorderFormatRef = useRef({ mimeType: 'audio/webm', extension: 'webm' });
  const isUnmountingRef = useRef(false);

  const clearRecordingTimer = () => {
    if (recordingTimerRef.current !== null) {
      clearTimeout(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  };

  const stopMediaTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const titleRef = useRef(null);
  const imageInputRef = useRef(null);

  useEffect(() => {
    isUnmountingRef.current = false;
    setTimeout(() => titleRef.current?.focus(), 100);
    // Lock body scroll
    document.body.style.overflow = 'hidden';
    return () => {
      isUnmountingRef.current = true;
      clearRecordingTimer();
      document.body.style.overflow = '';
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore recorder stop errors during unmount
        }
      }
      audioChunksRef.current = [];
      stopMediaTracks();
      imagesRef.current.forEach((img) => {
        if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
      });
    };
  }, []);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  const handleImageSelect = async (e) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = '';
    if (!selected.length) return;

    setError('');
    if (images.length + selected.length > MAX_DOUBT_IMAGES) {
      setError(`You can attach up to ${MAX_DOUBT_IMAGES} images.`);
      return;
    }

    setCompressingImages(true);
    setCompressionProgress({ done: 0, total: selected.length });
    try {
      const compressed = [];
      for (let i = 0; i < selected.length; i += 1) {
        const file = await compressDoubtImage(selected[i]);
        compressed.push(file);
        setCompressionProgress({ done: i + 1, total: selected.length });
      }
      const next = compressed.map((file) => ({
        id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      }));
      setImages(prev => [...prev, ...next].slice(0, MAX_DOUBT_IMAGES));
    } catch (err) {
      console.error('Image compression failed:', err);
      setError(err?.message || 'Could not compress this image. Please try another screenshot.');
    } finally {
      setCompressingImages(false);
      setCompressionProgress({ done: 0, total: 0 });
    }
  };

  const startRecording = async () => {
    try {
      setError('');
      setVoiceNotice('');
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setError('Voice typing is not supported in this browser. Please use Chrome, Edge, or Safari 14.1+.');
        return;
      }
      const recorderFormat = getSupportedRecorderFormat();
      if (!recorderFormat) {
        setError('This browser cannot record a supported audio format. Please try Chrome or Edge.');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isUnmountingRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const options = recorderFormat.mimeType ? { mimeType: recorderFormat.mimeType } : undefined;
      const mediaRecorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = mediaRecorder;
      streamRef.current = stream;
      recorderFormatRef.current = {
        mimeType: mediaRecorder.mimeType || recorderFormat.mimeType || 'audio/webm',
        extension: recorderFormat.extension,
      };
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      mediaRecorder.onstop = async () => {
        clearRecordingTimer();
        const { mimeType, extension } = recorderFormatRef.current;
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        stopMediaTracks();
        if (isUnmountingRef.current) return;
        const audioBlob = new Blob(chunks, { type: mimeType });
        await handleVoiceToText(audioBlob, `doubt-voice.${extension}`);
      };

      mediaRecorder.start();
      setRecording(true);
      clearRecordingTimer();
      recordingTimerRef.current = setTimeout(() => {
        recordingTimerRef.current = null;
        setVoiceNotice('Maximum recording length (60s) reached — transcribing your audio.');
        setRecording(false);
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          try {
            mediaRecorderRef.current.stop();
          } catch {
            stopMediaTracks();
          }
        } else {
          stopMediaTracks();
        }
      }, MAX_RECORDING_DURATION_MS);
    } catch (err) {
      console.error('Microphone access denied or error:', err);
      clearRecordingTimer();
      stopMediaTracks();
      if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
        setError('Microphone access is required for voice typing. Please allow access in your browser settings.');
      } else {
        setError('Microphone access failed: ' + err.message);
      }
    }
  };

  const stopRecording = () => {
    clearRecordingTimer();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        stopMediaTracks();
      }
    }
    setRecording(false);
  };

  const handleVoiceToText = async (audioBlob, fileName) => {
    if (!audioBlob || audioBlob.size === 0) {
      setVoiceNotice('No audio was captured — please try speaking again.');
      return;
    }
    try {
      setProcessingVoice(true);
      const response = await voiceService.search(audioBlob, voiceLang, fileName);
      const resultData = response?.data || response || {};
      const transcript = typeof resultData.transcript === 'string'
        ? resultData.transcript.trim()
        : '';
      if (!transcript) {
        setVoiceNotice("Couldn't hear anything clearly — please try speaking again.");
        return;
      }
      setVoiceNotice('');
      setContent(prev => {
        const newContent = prev ? prev + ' ' + transcript : transcript;
        return newContent.slice(0, 1000);
      });
    } catch (err) {
      console.error('Voice to text failed:', err);
      setVoiceNotice('');
      setError(err.response?.data?.error || 'Voice to text failed. Please try typing.');
    } finally {
      setProcessingVoice(false);
    }
  };

  const removeImage = (id) => {
    setImages(prev => {
      const target = prev.find(img => img.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(img => img.id !== id);
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (trimmedTitle.length < 3) { setError('Title must be at least 3 characters.'); return; }
    if (trimmedContent.length < 3) { setError('Description must be at least 3 characters.'); return; }
    try {
      await onSubmit({ title: trimmedTitle, content: trimmedContent, tag, images: images.map(img => img.file) });
    } catch (err) {
      setError(submissionError(err, 'Failed to post doubt. Please try again.'));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Modal Sheet */}
      <div
        className="relative w-full sm:max-w-lg bg-white dark:bg-[#1A1A2E] rounded-t-3xl sm:rounded-3xl shadow-2xl z-10 overflow-hidden flex flex-col max-h-[90vh]"
        style={{ animation: 'slideUp 0.3s ease-out' }}
      >
        {/* Handle bar (mobile) */}
        <div className="sm:hidden flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-800">
          <div>
            <h2 className="font-bold text-xl text-gray-900 dark:text-white">Ask a Doubt</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">Get help from your peers</p>
          </div>

          <button
            id="close-doubt-modal"
            onClick={onClose}
            aria-label="Close ask doubt modal"
            className="w-9 h-9 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-5 overflow-y-auto">
          {/* Tag Selector */}
          <div>
            <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-1.5">
              <Tag size={14} /> Topic
            </label>
            <div className="flex flex-wrap gap-2 mb-3">
              {TAGS.map(t => (
                <button
                  key={t}
                  type="button"
                  id={`tag-${t.replace('#', '')}`}
                  onClick={() => setTag(t)}
                  className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-all ${
                    tag === t
                      ? 'bg-[#7C3AED] text-white border-[#7C3AED] shadow-[0_0_12px_rgba(124,58,237,0.4)]'
                      : 'bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:border-[#7C3AED] dark:hover:border-purple-500'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <input
              type="text"
              placeholder="Or type a custom topic (e.g. #React)"
              value={TAGS.includes(tag) ? '' : tag}
              onChange={e => {
                let val = e.target.value;
                if (val && !val.startsWith('#')) val = '#' + val;
                setTag(val || TAGS[0]);
              }}
              className="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-[#7C3AED] dark:focus:border-purple-500 focus:ring-1 focus:ring-[#7C3AED] transition-all text-sm"
            />
          </div>

          {/* Title */}
          <div>
            <label htmlFor="doubt-title" className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
              Title <span className="text-red-500">*</span>
            </label>
            <input
              ref={titleRef}
              id="doubt-title"
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="e.g. Confused about Red-Black trees..."
              maxLength={120}
              className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-[#7C3AED] dark:focus:border-purple-500 focus:ring-2 focus:ring-[#7C3AED]/20 transition-all text-sm"
            />
            <div className="text-right text-xs text-gray-400 mt-1">{title.length}/120</div>
          </div>

          {/* Content */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
              <label htmlFor="doubt-content" className="block text-sm font-semibold text-gray-700 dark:text-gray-300">
                Describe your doubt <span className="text-red-500">*</span>
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  id="doubt-voice-language"
                  aria-label="Voice dictation language"
                  value={voiceLang}
                  onChange={e => setVoiceLang(e.target.value)}
                  disabled={recording || processingVoice || loading}
                  className="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600 border border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 focus:outline-none focus:border-[#7C3AED] disabled:opacity-50"
                >
                  {VOICE_LANGUAGE_OPTIONS.map(lang => (
                    <option key={lang.code} value={lang.code}>{lang.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={recording ? stopRecording : startRecording}
                  disabled={processingVoice || loading}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold transition-colors border ${
                    recording
                      ? 'bg-red-50 text-red-600 border-red-200 animate-pulse'
                      : 'bg-gray-100 text-gray-600 border-gray-200 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 dark:hover:bg-gray-700'
                  } disabled:opacity-50`}
                >
                  {processingVoice ? (
                    <><Loader2 size={12} className="animate-spin" /> Transcribing...</>
                  ) : recording ? (
                    <><Square size={12} fill="currentColor" /> Listening... Stop</>
                  ) : (
                    <><Mic size={12} /> Speak</>
                  )}
                </button>
              </div>
            </div>
            {voiceNotice && (
              <div
                role="status"
                className="mb-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl px-3 py-2"
              >
                <AlertCircle size={13} className="shrink-0" />
                <span>{voiceNotice}</span>
              </div>
            )}
            <textarea
              id="doubt-content"
              value={content}
              onChange={e => setContent(e.target.value)}
              placeholder="Explain what you're struggling with, what you've tried so far, and what you expect..."
              rows={4}
              maxLength={1000}
              className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-[#7C3AED] dark:focus:border-purple-500 focus:ring-2 focus:ring-[#7C3AED]/20 transition-all text-sm resize-none"
            />
            <div className="text-right text-xs text-gray-400 mt-1">{content.length}/1000</div>
          </div>

          {/* Images */}
          <div>
            <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
              Screenshots / images <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={handleImageSelect}
            />
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              disabled={loading || compressingImages || images.length >= MAX_DOUBT_IMAGES}
              className="w-full py-3 rounded-2xl border border-dashed border-[#7C3AED]/50 bg-purple-50 dark:bg-purple-900/20 text-[#7C3AED] dark:text-purple-300 font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {compressingImages ? <Loader2 size={17} className="animate-spin" /> : <ImageIcon size={17} />}
              {compressingImages
                ? `Compressing ${compressionProgress.done}/${compressionProgress.total || 1}...`
                : `Add images (${images.length}/${MAX_DOUBT_IMAGES})`}
            </button>
            <p className="text-xs text-gray-400 mt-2">Images are compressed before upload and compressed again on the server.</p>

            {images.length > 0 && (
              <div className="flex gap-2 overflow-x-auto hide-scrollbar mt-3 pb-1">
                {images.map(img => (
                  <div key={img.id} className="relative shrink-0 w-20 h-20 rounded-2xl overflow-hidden bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
                    <img src={img.previewUrl} alt="Selected doubt attachment" className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => removeImage(img.id)}
                      aria-label="Remove image"
                      className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Error */}
          {error && (
            <div className="flex items-center gap-2 text-red-500 text-sm bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl px-4 py-3">
              <AlertCircle size={16} className="shrink-0" />
              {error}
            </div>
          )}

          {/* Submit */}
          <button
            id="submit-doubt"
            type="submit"
            disabled={loading}
            className="w-full py-3.5 rounded-2xl bg-[#DCFD8B] text-[#151f00] font-bold text-base flex items-center justify-center gap-2 shadow-[0_4px_0_#b3d266] active:translate-y-[2px] active:shadow-[0_2px_0_#b3d266] transition-all disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {loading ? (
              <><Loader2 size={18} className="animate-spin" /> Posting...</>
            ) : (
              <><Send size={18} /> Post Doubt</>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

// ── Answer Doubt Modal (supports read-only mode for own doubts) ───────
const AnswerDoubtModal = ({ post, onClose, onSubmit, onAcceptAnswer, loading, isOwner, onImageOpen }) => {
  const [content, setContent] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const answer = content.trim();
    if (!answer) { setError('Please enter an answer.'); return; }
    if (Array.from(answer).length < 5) {
      setError('Answer must be at least 5 characters');
      return;
    }
    try {
      await onSubmit(post.id, answer);
      setContent((draft) => draft === content ? '' : draft);
    } catch (err) {
      setError(submissionError(err, 'Failed to post answer. Please try again.'));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg bg-white dark:bg-[#1A1A2E] rounded-t-3xl sm:rounded-3xl shadow-2xl z-10 overflow-hidden flex flex-col h-[85vh] sm:h-auto sm:max-h-[85vh]" style={{ animation: 'slideUp 0.3s ease-out' }}>
        <div className="sm:hidden flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
        </div>
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-800 shrink-0">
          <div>
            <h2 className="font-bold text-xl text-gray-900 dark:text-white">
              {isOwner ? 'Answers to Your Doubt' : 'Answers'}
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
              {isOwner ? 'See what peers have to say' : `Help ${post?.authorName ? post.authorName.split(' ')[0] : 'Peer'} out`}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close answers modal" className="w-9 h-9 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-gray-600 dark:text-gray-400">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 bg-gray-50 dark:bg-gray-900">
          {/* Original Post */}
          <div className="bg-white dark:bg-[#1A1A2E] rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-gray-800 mb-6">
            <div className="flex items-center gap-3 mb-2">
              <Link to={`/profile/${post.authorUid}`} className="flex items-center gap-3 hover:opacity-80 transition-opacity" onClick={e => e.stopPropagation()}>
                <img src={post.authorAvatar || getAvatarUrl(post.authorName)} alt={post.authorName} className="w-8 h-8 rounded-full object-cover" />
                <span className="font-semibold text-sm text-gray-900 dark:text-white hover:underline">{post.authorName}</span>
              </Link>
              {isOwner && (
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#7C3AED] bg-purple-100 dark:bg-purple-900/30 px-2 py-0.5 rounded-full">You</span>
              )}
              <span className="text-xs text-gray-400 ml-auto">{timeAgo(post.createdAt)}</span>
            </div>
             <h3 className="font-bold text-gray-900 dark:text-white mb-1">{post.title}</h3>
             <p className="text-sm text-gray-600 dark:text-gray-400">{post.content}</p>
             <DoubtImageGrid images={post.images || []} onImageOpen={onImageOpen} />
             <AIAssistHint hint={post.aiHint} status={post.aiAssistStatus} error={post.aiAssistError} />
          </div>

          <h4 className="font-bold text-sm text-gray-700 dark:text-gray-300 mb-4">{post.answers?.length || 0} Answers</h4>
          
          <div className="flex flex-col gap-4">
            {(post.answers || []).length === 0 && (
              <div className="text-center py-8 text-gray-400 dark:text-gray-500 text-sm">
                {isOwner ? 'No answers yet. Hang tight!' : 'Be the first to answer this doubt!'}
              </div>
            )}
            {(post.answers || []).map((ans, i) => (
              <div
                key={ans.id || ans.answerId || i}
                className={`bg-white dark:bg-[#1C1C2E] rounded-2xl p-4 border transition-colors ${
                  ans.isAccepted
                    ? 'border-green-400 dark:border-green-600 bg-green-50/20 dark:bg-green-950/20'
                    : 'border-gray-100 dark:border-gray-800'
                }`}
              >
                <div className="flex items-center gap-3 mb-2">
                  <Link to={`/profile/${ans.authorUid}`} className="flex items-center gap-3 hover:opacity-80 transition-opacity">
                    <img src={ans.authorAvatar || getAvatarUrl(ans.authorName)} alt={ans.authorName} className="w-7 h-7 rounded-full object-cover" />
                    <span className="font-semibold text-sm text-gray-900 dark:text-white hover:underline">{ans.authorName}</span>
                  </Link>
                  {ans.isAccepted && (
                    <span className="flex items-center gap-1 text-[11px] font-bold text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-900/40 px-2 py-0.5 rounded-full">
                      <CheckCircle2 size={12} /> Accepted Solution
                    </span>
                  )}
                  <span className="text-xs text-gray-400 ml-auto">{timeAgo(ans.createdAt)}</span>
                </div>
                {/* Sanitized markdown / HTML answer rendering (HIGH-32) */}
                <div
                  className="text-sm text-gray-700 dark:text-gray-300 ml-10 leading-relaxed whitespace-pre-wrap break-words"
                  dangerouslySetInnerHTML={{ __html: sanitizeAndFormatMarkdown(ans.content) }}
                />
                {isOwner && !ans.isAccepted && onAcceptAnswer && (
                  <div className="mt-3 ml-10 flex justify-end">
                    <button
                      type="button"
                      onClick={() => onAcceptAnswer(post.id, ans.id || ans.answerId)}
                      className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 hover:bg-green-100 dark:hover:bg-green-900/40 transition-colors"
                    >
                      <CheckCircle2 size={13} /> Accept Answer
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Only show the answer input form for non-owner */}
        {!isOwner && (
          <div className="p-4 bg-white dark:bg-[#1A1A2E] border-t border-gray-100 dark:border-gray-800 shrink-0">
            <form onSubmit={handleSubmit} className="flex flex-col gap-2">
              <textarea
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder="Write your answer..."
                rows={2}
                className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:border-[#7C3AED] focus:ring-1 focus:ring-[#7C3AED] resize-none text-sm"
              />
              {error && <div role="alert" className="text-red-500 text-xs px-1">{error}</div>}
              <button
                type="submit"
                disabled={loading}
                className="self-end px-5 py-2 rounded-xl bg-[#DCFD8B] text-[#151f00] font-bold text-sm flex items-center gap-2 hover:opacity-90 disabled:opacity-60"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                Post Answer
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};

// ── Resolve Confirmation Modal ────────────────────────────────────────
const ResolveConfirmModal = ({ post, onClose, onConfirm, loading }) => {
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-sm bg-white dark:bg-[#1A1A2E] rounded-3xl shadow-2xl z-10 overflow-hidden" style={{ animation: 'slideUp 0.3s ease-out' }}>
        <div className="p-6 flex flex-col items-center text-center gap-4">
          <div className="w-14 h-14 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center">
            <CheckCircle2 size={28} className="text-green-600 dark:text-green-400" />
          </div>
          <div>
            <h2 className="font-bold text-lg text-gray-900 dark:text-white mb-1">Mark as Resolved?</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
              This will permanently remove <span className="font-semibold text-gray-700 dark:text-gray-300">"{post.title}"</span> from the forum. This action cannot be undone.
            </p>
          </div>
          <div className="flex gap-3 w-full mt-2">
            <button
              onClick={onClose}
              className="flex-1 py-3 rounded-2xl bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 font-semibold text-sm hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={() => onConfirm(post.id)}
              disabled={loading}
              className="flex-1 py-3 rounded-2xl bg-green-600 text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-green-700 transition-colors disabled:opacity-60"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
              Resolve
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const decodeTagParam = (rawTag) => {
  if (!rawTag) return 'All Doubts';
  try {
    return decodeURIComponent(rawTag);
  } catch {
    return rawTag;
  }
};

// ── Main DoubtForum Component ─────────────────────────────────────────
const DoubtForum = () => {
  const { currentUser } = useAuth();
  const { markForumVisited } = useNotifications();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTag = searchParams.get('tag');
  const [activeFilter, setActiveFilter] = useState(() => decodeTagParam(urlTag));
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('newest');
  const debouncedSearch = useDebounce(searchInput, 300);

  const [showModal, setShowModal] = useState(false);
  const [answeringDoubt, setAnsweringDoubt] = useState(null);
  const [resolvingDoubt, setResolvingDoubt] = useState(null);
  const [successMsg, setSuccessMsg] = useState('');
  const [imageViewer, setImageViewer] = useState(null);

  useEffect(() => {
    const decoded = decodeTagParam(searchParams.get('tag'));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveFilter((prev) => (prev === decoded ? prev : decoded));
  }, [searchParams]);

  const handleFilterChange = (newTag) => {
    setActiveFilter(newTag);
    if (newTag === 'All Doubts') {
      const next = new URLSearchParams(searchParams);
      next.delete('tag');
      setSearchParams(next);
    } else {
      const next = new URLSearchParams(searchParams);
      next.set('tag', newTag);
      setSearchParams(next);
    }
  };

  const hasAdvancedQuery =
    activeFilter === 'My Doubts' ||
    Boolean(debouncedSearch.trim()) ||
    statusFilter !== 'ALL' ||
    sortBy !== 'newest';

  const doubtsQueryArg = useMemo(() => {
    if (!hasAdvancedQuery) {
      return activeFilter;
    }
    return {
      tag: activeFilter === 'My Doubts' ? 'All Doubts' : activeFilter,
      onlyMine: activeFilter === 'My Doubts',
      q: debouncedSearch.trim() || undefined,
      status: statusFilter !== 'ALL' ? statusFilter : undefined,
      sortBy,
    };
  }, [activeFilter, debouncedSearch, hasAdvancedQuery, sortBy, statusFilter]);

  const { data: doubtsResponse, isLoading: loading, isError: queryError, refetch } = useDoubts(doubtsQueryArg);
  const posts = useMemo(() => doubtsResponse?.data || [], [doubtsResponse]);
  const displayedFilters = useMemo(
    () => (activeFilter && !FILTERS.includes(activeFilter) ? [...FILTERS, activeFilter] : FILTERS),
    [activeFilter],
  );
  const createDoubt = useCreateDoubt();
  const addAnswer = useAddAnswer();
  const resolveDoubt = useResolveDoubt();
  const toggleUpvote = useToggleDoubtUpvote();
  const acceptAnswer = useAcceptAnswer();
  const submitting = createDoubt.isPending;
  const answering = addAnswer.isPending;
  const resolving = resolveDoubt.isPending;
  const accepting = acceptAnswer.isPending;
  const fetchError = queryError ? 'Could not load doubts. Please check your connection.' : '';

  useEffect(() => {
    markForumVisited?.();
  }, [markForumVisited]);

  const requestedDoubtId = searchParams.get('doubtId');

  const requestedDoubt = useMemo(
    () => (requestedDoubtId ? posts.find(doubt => doubt.id === requestedDoubtId) : null),
    [posts, requestedDoubtId],
  );

  // Show the open doubt as the list has it now. An answer can move it out of the list, for example
  // under "Unsolved"; then it is fetched by id, and the last known version shows until that arrives.
  const listedDoubt = answeringDoubt && posts.find((doubt) => doubt.id === answeringDoubt.id);
  if (listedDoubt && listedDoubt !== answeringDoubt) setAnsweringDoubt(listedDoubt);
  const { data: fetchedDoubt } = useDoubt(answeringDoubt?.id, {
    enabled: Boolean(answeringDoubt) && !listedDoubt,
  });
  const openDoubt = listedDoubt || (answeringDoubt && fetchedDoubt) || answeringDoubt || requestedDoubt;

  const handleAddDoubt = async ({ title, content, tag, images = [] }) => {
    try {
      await createDoubt.mutateAsync({ title, content, tag, images });
      setShowModal(false);
      setSuccessMsg('Your doubt was posted! 🎉');
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      console.error('Failed to post doubt:', err);
      throw err;
    }
  };

  const handleAnswerDoubt = (postId, content) =>
    addAnswer.mutateAsync({ doubtId: postId, content });

  const handleAcceptAnswer = async (doubtId, answerId) => {
    try {
      await acceptAnswer.mutateAsync({ doubtId, answerId });
      setSuccessMsg('Answer accepted as verified solution! 🏆');
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      console.error('Failed to accept answer:', err);
      alert(err.response?.data?.error || 'Failed to accept answer.');
    }
  };

  const handleResolveDoubt = async (postId) => {
    try {
      await resolveDoubt.mutateAsync(postId);
      setResolvingDoubt(null);
      setSuccessMsg('Doubt resolved and removed! ✅');
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      console.error('Failed to resolve doubt:', err);
      alert(err.response?.data?.error || 'Failed to resolve doubt.');
    }
  };

  const handleUpvote = async (postId) => {
    try {
      await toggleUpvote.mutateAsync(postId);
    } catch (err) {
      console.error('Upvote failed:', err);
    }
  };

  // Server-side filtering handles tag, search, status, sort, and onlyMine
  const filteredPosts = posts;
  const isMyDoubtsTab = activeFilter === 'My Doubts';

  return (
    <div className="flex flex-col gap-5 min-h-[calc(100vh-140px)]">
      {/* Header */}
      <header>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Doubt Forum</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Ask questions · Get answers from peers</p>
      </header>

      {/* Search, Status & Sort Controls */}
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search doubts by title or keyword..."
            aria-label="Search doubts"
            className="w-full pl-10 pr-9 py-2.5 rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-sm text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:border-[#7C3AED] focus:ring-1 focus:ring-[#7C3AED] transition-all"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Doubt status filter">
            {[
              { value: 'ALL', label: 'All' },
              { value: 'OPEN', label: 'Unsolved' },
              { value: 'SOLVED', label: 'Solved' },
            ].map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                  statusFilter === opt.value
                    ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900 border-gray-900 dark:border-white'
                    : 'bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:border-gray-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="doubt-sort" className="text-xs text-gray-500 dark:text-gray-400 font-medium">Sort:</label>
            <select
              id="doubt-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="px-3 py-1.5 rounded-full text-xs font-semibold bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 focus:outline-none focus:border-[#7C3AED]"
            >
              <option value="newest">Newest</option>
              <option value="upvotes">Most Upvoted</option>
              <option value="answers">Most Answers</option>
            </select>
          </div>
        </div>
      </div>

      {/* Success toast */}
      {successMsg && (
        <div className="flex items-center gap-3 bg-[#DCFD8B]/20 dark:bg-[#DCFD8B]/10 border border-[#DCFD8B]/50 text-[#3a4d00] dark:text-[#DCFD8B] rounded-2xl px-4 py-3 text-sm font-medium" style={{ animation: 'fadeIn 0.3s ease' }}>
          ✅ {successMsg}
        </div>
      )}

      {/* Deep link state banner */}
      {requestedDoubtId && loading && (
        <div className="flex items-center gap-3 bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-900 dark:text-purple-200 rounded-2xl px-4 py-3 text-sm font-medium animate-pulse">
          <Loader2 size={16} className="animate-spin text-focus-purple" />
          Loading linked doubt...
        </div>
      )}
      {requestedDoubtId && !loading && !requestedDoubt && (
        <div className="flex items-center justify-between bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 rounded-2xl px-4 py-3 text-sm font-medium">
          <span>Requested doubt could not be found or may have been deleted.</span>
          <button
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('doubtId');
              setSearchParams(next);
            }}
            className="underline font-semibold ml-4 hover:opacity-80 text-xs"
            aria-label="Dismiss not-found banner"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-2 overflow-x-auto pb-1 hide-scrollbar snap-x">
        {displayedFilters.map(filter => (
          <button
            key={filter}
            id={`filter-${filter.replace(/[^a-z0-9]/gi, '-')}`}
            onClick={() => handleFilterChange(filter)}
            className={`px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap snap-start transition-all border ${
              activeFilter === filter
                ? filter === 'My Doubts'
                  ? 'bg-[#DCFD8B] text-[#151f00] border-[#DCFD8B] shadow-[0_0_12px_rgba(220,253,139,0.3)]'
                  : 'bg-[#7C3AED] text-white border-[#7C3AED] shadow-[0_0_12px_rgba(124,58,237,0.3)]'
                : 'bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:border-[#7C3AED] dark:hover:border-purple-500'
            }`}
          >
            {filter}
          </button>
        ))}
      </div>

      {/* Feed */}
      <div className="flex-1 flex flex-col gap-4 pb-28">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <div className="w-10 h-10 border-4 border-[#DCFD8B] border-t-transparent rounded-full animate-spin" />
            <span className="text-gray-500 dark:text-gray-400 text-sm">Loading doubts...</span>
          </div>
        ) : fetchError ? (
          <div className="flex flex-col items-center justify-center py-16 gap-4 text-center">
            <AlertCircle className="text-red-400" size={40} />
            <p className="text-gray-600 dark:text-gray-400 text-sm">{fetchError}</p>
            <button
              onClick={() => refetch()}
              className="px-5 py-2 rounded-full bg-[#DCFD8B] text-[#151f00] font-semibold text-sm hover:opacity-90 transition"
            >
              Retry
            </button>
          </div>
        ) : filteredPosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
            <MessageCircle className="text-gray-300 dark:text-gray-600" size={48} />
            <div>
              <p className="font-semibold text-gray-600 dark:text-gray-400">
                {isMyDoubtsTab ? 'You have no doubts yet' : 'No doubts yet'}
              </p>
              <p className="text-sm text-gray-400 dark:text-gray-500 mt-1">
                {isMyDoubtsTab ? 'Post one and get help from peers!' : 'Be the first to ask!'}
              </p>
            </div>
          </div>
        ) : (
          filteredPosts.map(post => {
            const isOwn = post.authorUid === currentUser?.uid;

            return (
              <article
                key={post.id}
                className={`rounded-2xl p-5 border shadow-sm hover:shadow-md transition-all group ${
                  isOwn
                    ? 'bg-[#DCFD8B]/5 dark:bg-[#DCFD8B]/[0.03] border-[#DCFD8B]/30 dark:border-[#DCFD8B]/20'
                    : 'bg-white dark:bg-gray-900/80 border-gray-100 dark:border-gray-800'
                }`}
              >
                {/* Author row */}
                <div className="flex justify-between items-start mb-3">
                  <Link to={`/profile/${post.authorUid}`} className="flex items-center gap-3 hover:opacity-80 transition-opacity" onClick={e => e.stopPropagation()}>
                    <img
                      src={post.authorAvatar || getAvatarUrl(post.authorName)}
                      alt={post.authorName}
                      className="w-9 h-9 rounded-full object-cover ring-2 ring-gray-100 dark:ring-gray-700"
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-sm text-gray-900 dark:text-white hover:underline">{post.authorName}</p>
                        {isOwn && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#7C3AED] bg-purple-100 dark:bg-purple-900/30 px-1.5 py-0.5 rounded-full">You</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 text-xs text-gray-400">
                        <Clock size={11} />
                        {timeAgo(post.createdAt)}
                      </div>
                    </div>
                  </Link>
                  <div className="flex items-center gap-1.5">
                    {post.status === 'SOLVED' && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-700">
                        <CheckCircle2 size={12} /> Solved
                      </span>
                    )}
                    <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${tagColor(post.tag)}`}>
                      {post.tag}
                    </span>
                  </div>
                </div>

                {/* Content */}
                <div className="mb-4">
                  <h2 className="font-bold text-base text-gray-900 dark:text-white mb-1">{post.title}</h2>
                  <p className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2 leading-relaxed">{post.content}</p>
                  <DoubtImageGrid
                    images={post.images || []}
                    onImageOpen={(imgs, startIndex) => setImageViewer({ images: imgs, startIndex })}
                  />
                  <AIAssistHint hint={post.aiHint} status={post.aiAssistStatus} error={post.aiAssistError} />
                </div>

                {/* Actions */}
                <div className="flex items-center justify-between pt-3 border-t border-gray-100 dark:border-gray-800">
                  {(() => {
                    const isUpvoted = typeof post.hasUpvoted === 'boolean'
                      ? post.hasUpvoted
                      : (post.upvotedBy || []).includes(currentUser?.uid);
                    return (
                      <button
                        id={`upvote-${post.id}`}
                        type="button"
                        disabled={toggleUpvote.isPending && toggleUpvote.variables === post.id}
                        onClick={() => handleUpvote(post.id)}
                        aria-label={`Upvote doubt (${post.upvotes || 0})`}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold border transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
                          isUpvoted
                            ? 'bg-[#DCFD8B]/20 dark:bg-[#DCFD8B]/10 text-[#3a4d00] dark:text-[#DCFD8B] border-[#DCFD8B]/50'
                            : 'bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:border-[#DCFD8B]/50'
                        }`}
                      >
                        <ChevronUp size={15} />
                        {post.upvotes || 0}
                      </button>
                    );
                  })()}

                  <div className="flex items-center gap-2">
                    {isOwn ? (
                      <>
                        {/* View Answers button for own doubts */}
                        <button
                          id={`view-answers-${post.id}`}
                          onClick={() => setAnsweringDoubt(post)}
                          className="bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-700 font-semibold px-4 py-1.5 rounded-full text-sm flex items-center gap-2 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
                        >
                          <Eye size={14} />
                          {post.answerCount > 0 ? `${post.answerCount} Answers` : 'View Answers'}
                        </button>
                        {/* Mark Resolved button */}
                        <button
                          id={`resolve-${post.id}`}
                          onClick={() => setResolvingDoubt(post)}
                          className="bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400 border border-green-200 dark:border-green-700 font-semibold px-3 py-1.5 rounded-full text-sm flex items-center gap-1.5 hover:bg-green-100 dark:hover:bg-green-900/40 transition-colors"
                        >
                          <CheckCircle2 size={14} />
                          Resolved
                        </button>
                      </>
                    ) : (
                      /* Answer button for others' doubts */
                      <button
                        id={`answer-${post.id}`}
                        onClick={() => setAnsweringDoubt(post)}
                        className="bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-700 font-semibold px-4 py-1.5 rounded-full text-sm flex items-center gap-2 hover:bg-purple-100 dark:hover:bg-purple-900/50 transition-colors"
                      >
                        <MessageCircle size={14} />
                        {post.answerCount > 0 ? `${post.answerCount} Answers` : 'Answer'}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* Floating Action Button */}
      <button
        id="add-doubt-fab"
        onClick={() => setShowModal(true)}
        className="fixed bottom-[110px] right-6 w-14 h-14 bg-[#DCFD8B] text-[#151f00] rounded-full flex items-center justify-center z-40 shadow-[0_4px_20px_rgba(220,253,139,0.5)] hover:scale-110 active:scale-95 transition-transform"
        aria-label="Ask a doubt"
      >
        <Plus size={28} strokeWidth={2.5} />
      </button>

      {/* Modals */}
      {showModal && (
        <AddDoubtModal
          onClose={() => setShowModal(false)}
          onSubmit={handleAddDoubt}
          loading={submitting}
        />
      )}
      {openDoubt && (
        <AnswerDoubtModal
          post={openDoubt}
          onClose={() => {
            setAnsweringDoubt(null);
            if (requestedDoubtId) {
              const next = new URLSearchParams(searchParams);
              next.delete('doubtId');
              setSearchParams(next);
            }
          }}
          onSubmit={handleAnswerDoubt}
          onAcceptAnswer={handleAcceptAnswer}
          loading={answering || accepting}
          isOwner={openDoubt.authorUid === currentUser?.uid}
          onImageOpen={(images, startIndex = 0) => setImageViewer({ images, startIndex })}
        />
      )}
      {resolvingDoubt && (
        <ResolveConfirmModal
          post={resolvingDoubt}
          onClose={() => setResolvingDoubt(null)}
          onConfirm={handleResolveDoubt}
          loading={resolving}
        />
      )}
      {imageViewer && (
        <ImageSlideshowModal
          images={imageViewer.images}
          startIndex={imageViewer.startIndex}
          onClose={() => setImageViewer(null)}
        />
      )}
    </div>
  );
};

export default DoubtForum;
