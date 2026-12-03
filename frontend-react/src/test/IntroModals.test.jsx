import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import Onboarding from '../components/Onboarding';
import { INTRO_SLIDES } from '../constants/introSlides';
import { INTRO_SEEN_KEY } from '../App';

describe('MindCraft 4-Step Editorial Intro Modals', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('renders all 4 slides in order with unique micro-previews and advances cleanly 1 -> 4', async () => {
    const handleComplete = vi.fn();

    render(<Onboarding isOpen={true} onComplete={handleComplete} />);

    // Slide 1
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('01 / 04');
    expect(screen.getByText('Welcome to MindCraft')).toBeInTheDocument();
    expect(screen.getByTestId('intro-preview-skill-exchange')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument();

    // Advance to Slide 2
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText('Find Your Study Mates')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('02 / 04');
    expect(screen.getByTestId('intro-preview-peer-match')).toBeInTheDocument();
    expect(screen.getByText('94% Match')).toBeInTheDocument();

    // Advance to Slide 3
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText('Doubts, Live Chat & Sessions')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('03 / 04');
    expect(screen.getByTestId('intro-preview-chat-session')).toBeInTheDocument();

    // Back to Slide 2
    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(await screen.findByText('Find Your Study Mates')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('02 / 04');

    // Forward to Slide 3 then Slide 4
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText('Doubts, Live Chat & Sessions')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText('Build Daily Momentum')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('04 / 04');
    expect(screen.getByTestId('intro-preview-daily-momentum')).toBeInTheDocument();

    // Final CTA is "Get Started"
    const getStartedBtn = screen.getByRole('button', { name: /get started/i });
    fireEvent.click(getStartedBtn);
    expect(handleComplete).toHaveBeenCalledTimes(1);
  });

  it('allows clicking Skip to exit immediately and persists completion in localStorage', () => {
    const handleComplete = vi.fn(() => {
      localStorage.setItem(INTRO_SEEN_KEY, 'true');
    });

    const { rerender, container } = render(
      <Onboarding isOpen={localStorage.getItem(INTRO_SEEN_KEY) !== 'true'} onComplete={handleComplete} />
    );

    fireEvent.click(screen.getByRole('button', { name: /skip/i }));
    expect(handleComplete).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(INTRO_SEEN_KEY)).toBe('true');

    rerender(
      <Onboarding isOpen={localStorage.getItem(INTRO_SEEN_KEY) !== 'true'} onComplete={handleComplete} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('allows jumping between slides using segmented progress bars', async () => {
    render(<Onboarding isOpen={true} onComplete={vi.fn()} />);

    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('01 / 04');
    fireEvent.click(screen.getByRole('button', { name: /go to slide 3/i }));

    expect(await screen.findByText('Doubts, Live Chat & Sessions')).toBeInTheDocument();
    expect(screen.getByTestId('intro-step-counter')).toHaveTextContent('03 / 04');
  });

  it('contains zero voice-search/Sarvam text, zero sparkle glyphs, and zero pill highlights across all slides', async () => {
    expect(INTRO_SLIDES).toHaveLength(4);
    for (const slide of INTRO_SLIDES) {
      expect(slide.highlights).toBeUndefined();
      const serialized = JSON.stringify(slide);
      expect(serialized).not.toMatch(/voice/i);
      expect(serialized).not.toMatch(/sarvam/i);
      expect(serialized).not.toContain('✨');
      expect(serialized).not.toContain('✦');
      expect(serialized).not.toMatch(/elevate your learning|master complex concepts/i);
    }

    render(<Onboarding isOpen={true} onComplete={vi.fn()} />);

    for (let idx = 0; idx < INTRO_SLIDES.length; idx++) {
      const slide = INTRO_SLIDES[idx];
      expect(await screen.findByText(slide.title)).toBeInTheDocument();

      const dialogText = screen.getByRole('dialog').textContent || '';
      expect(dialogText).not.toMatch(/voice/i);
      expect(dialogText).not.toMatch(/sarvam/i);
      expect(dialogText).not.toContain('✨');
      expect(dialogText).not.toContain('✦');

      if (idx < INTRO_SLIDES.length - 1) {
        fireEvent.click(screen.getByRole('button', { name: /continue/i }));
      }
    }
  });
});
