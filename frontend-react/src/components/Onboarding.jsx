import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeftRight, Calendar, ChevronRight } from 'lucide-react';
import { INTRO_SLIDES } from '../constants/introSlides';

const EASE_OUT = [0.22, 1, 0.36, 1];

const slideVariants = {
  enter: (direction) => ({
    x: direction > 0 ? 12 : -12,
    opacity: 0,
  }),
  center: {
    x: 0,
    opacity: 1,
    transition: { duration: 0.22, ease: EASE_OUT },
  },
  exit: (direction) => ({
    x: direction < 0 ? 12 : -12,
    opacity: 0,
    transition: { duration: 0.16, ease: EASE_OUT },
  }),
};

const MOMENTUM_STRIP = [
  { day: 'M', colorClass: 'bg-[#1E1E2F] border-[#2D2D44]' },
  { day: 'T', colorClass: 'bg-[#2E1065] border-[#3B0764]' },
  { day: 'W', colorClass: 'bg-[#6D28D9] border-[#7C3AED]' },
  { day: 'T', colorClass: 'bg-[#2E1065] border-[#3B0764]' },
  { day: 'F', colorClass: 'bg-[#A855F7] border-[#BC84EE]' },
  { day: 'S', colorClass: 'bg-[#6D28D9] border-[#7C3AED]' },
  { day: 'S', colorClass: 'bg-[#DCFD8B] border-[#bef264]' },
];

function SlidePreview({ previewKey }) {
  switch (previewKey) {
    case 'skill-exchange':
      return (
        <div
          data-testid="intro-preview-skill-exchange"
          className="rounded-xl border border-white/[0.08] bg-[#14141C] p-4 mb-6"
        >
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex-1 rounded-lg border border-white/[0.08] bg-[#0D0D12] px-3 py-2.5">
              <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Teach
              </span>
              <span className="mt-0.5 block text-sm font-medium text-white">
                Web Dev
              </span>
            </div>

            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D0D12] text-[#A78BFA]">
              <ArrowLeftRight size={13} />
            </div>

            <div className="flex-1 rounded-lg border border-[#8B5CF6]/35 bg-[#8B5CF6]/10 px-3 py-2.5">
              <span className="block font-mono text-[10px] uppercase tracking-wider text-[#A78BFA]/80">
                Learn
              </span>
              <span className="mt-0.5 block text-sm font-medium text-white">
                DSA
              </span>
            </div>
          </div>
        </div>
      );

    case 'peer-match':
      return (
        <div
          data-testid="intro-preview-peer-match"
          className="rounded-xl border border-white/[0.08] bg-[#14141C] p-4 mb-6"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0D0D12] font-mono text-xs font-medium text-zinc-300">
                AR
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">Ananya R.</p>
                <p className="truncate text-[11px] text-zinc-500">Teaches OS · Learns React</p>
              </div>
            </div>
            <span className="shrink-0 font-mono text-xs font-medium text-[#A78BFA]">
              94% Match
            </span>
          </div>

          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div className="h-full w-[94%] rounded-full bg-[#8B5CF6]" />
          </div>
        </div>
      );

    case 'chat-session':
      return (
        <div
          data-testid="intro-preview-chat-session"
          className="rounded-xl border border-white/[0.08] bg-[#14141C] p-4 mb-6 space-y-2.5"
        >
          <div className="max-w-[85%] rounded-lg border border-white/[0.08] bg-[#0D0D12] px-3 py-2 text-xs text-zinc-300">
            Can we walk through graph traversal before tomorrow&apos;s quiz?
          </div>
          <div className="flex justify-end">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#8B5CF6]/35 bg-[#8B5CF6]/12 px-3 py-1.5 text-xs font-medium text-[#A78BFA]">
              <Calendar size={12} />
              <span>1-on-1 Session · 6:30 PM IST</span>
            </div>
          </div>
        </div>
      );

    case 'daily-momentum':
      return (
        <div
          data-testid="intro-preview-daily-momentum"
          className="rounded-xl border border-white/[0.08] bg-[#14141C] p-4 mb-6"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-200">Weekly Consistency</span>
            <span className="font-mono text-[11px] text-zinc-500">Mon – Sun</span>
          </div>
          <div className="grid grid-cols-7 gap-2">
            {MOMENTUM_STRIP.map((cell, idx) => (
              <div key={idx} className="flex flex-col items-center gap-1.5">
                <div className={`h-6 w-full rounded-[4px] border ${cell.colorClass}`} />
                <span className="font-mono text-[10px] text-zinc-500">{cell.day}</span>
              </div>
            ))}
          </div>
        </div>
      );

    default:
      return null;
  }
}

const Onboarding = ({ isOpen = true, onComplete, onClose }) => {
  const [[currentIndex, direction], setSlideState] = useState([0, 1]);

  const handleFinish = useCallback(() => {
    if (onComplete) onComplete();
    else if (onClose) onClose();
  }, [onComplete, onClose]);

  const nextSlide = useCallback(() => {
    if (currentIndex < INTRO_SLIDES.length - 1) {
      setSlideState([currentIndex + 1, 1]);
    } else {
      handleFinish();
    }
  }, [currentIndex, handleFinish]);

  const prevSlide = useCallback(() => {
    if (currentIndex > 0) {
      setSlideState([currentIndex - 1, -1]);
    }
  }, [currentIndex]);

  const goToSlide = useCallback((idx) => {
    setSlideState(([prev]) => [idx, idx >= prev ? 1 : -1]);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!isOpen) return;
      if (e.key === 'ArrowRight') nextSlide();
      if (e.key === 'ArrowLeft') prevSlide();
      if (e.key === 'Escape') handleFinish();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, nextSlide, prevSlide, handleFinish]);

  if (!isOpen) return null;

  const currentSlide = INTRO_SLIDES[currentIndex];
  const isFinalSlide = currentIndex === INTRO_SLIDES.length - 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="MindCraft Platform Tour"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 sm:p-6 select-none"
    >
      <div className="relative w-full max-w-[460px] rounded-2xl border border-white/[0.08] bg-[#0D0D12] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col text-left">
        {/* Top Bar */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <span
            data-testid="intro-step-counter"
            className="font-mono text-xs tracking-wider text-zinc-400"
          >
            {currentSlide.step}
          </span>

          <button
            type="button"
            onClick={handleFinish}
            className="text-xs font-medium text-zinc-400 hover:text-white transition-colors cursor-pointer py-1 px-2 -mr-2 rounded-md"
          >
            Skip
          </button>
        </div>

        {/* Slide Content Area */}
        <div className="px-6 py-7 min-h-[276px] flex flex-col justify-center">
          <AnimatePresence mode="wait" custom={direction}>
            <motion.div
              key={currentIndex}
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              className="w-full text-left"
            >
              <SlidePreview previewKey={currentSlide.previewKey} />

              <h2 className="text-2xl font-semibold tracking-tight text-white mb-2.5">
                {currentSlide.title}
              </h2>

              <p className="text-sm leading-relaxed text-zinc-400">
                {currentSlide.description}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Footer Navigation Bar */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-white/[0.08] bg-[#0D0D12]">
          {/* Segmented Progress Bar */}
          <div className="flex items-center gap-1.5" data-testid="intro-progress-bars">
            {INTRO_SLIDES.map((slide, idx) => (
              <button
                key={slide.id}
                type="button"
                onClick={() => goToSlide(idx)}
                aria-label={`Go to slide ${idx + 1}`}
                className={`h-1 rounded-full transition-all duration-200 cursor-pointer ${
                  idx === currentIndex
                    ? 'w-6 bg-[#A78BFA]'
                    : idx < currentIndex
                    ? 'w-3.5 bg-white/40 hover:bg-white/60'
                    : 'w-3.5 bg-white/15 hover:bg-white/30'
                }`}
              />
            ))}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2">
            {currentIndex > 0 && (
              <button
                type="button"
                onClick={prevSlide}
                className="px-3 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer"
              >
                Back
              </button>
            )}

            <button
              type="button"
              onClick={nextSlide}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#7C3AED] hover:bg-[#6D28D9] text-white text-xs font-medium transition-colors cursor-pointer"
            >
              <span>{isFinalSlide ? 'Get Started' : 'Continue'}</span>
              {!isFinalSlide && <ChevronRight size={14} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Onboarding;
