import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getSafeWebUrl } from '../utils/urlSafety';

describe('Phase 3 Frontend Real-Time, Jitsi & Voice Recording Privacy', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates chat web links safely via getSafeWebUrl', () => {
    expect(getSafeWebUrl('https://mindcraft.app/session/1', '')).toBe('https://mindcraft.app/session/1');
    expect(getSafeWebUrl('http://localhost:5173/docs', '')).toBe('http://localhost:5173/docs');
    expect(getSafeWebUrl('javascript:alert(1)', '')).toBe('');
    expect(getSafeWebUrl('data:text/html,<script>alert(1)</script>', '')).toBe('');
  });

  it('does not synthesize predictable MindCraft-<sessionId> links in SessionsDetail for pending or missing links', async () => {
    vi.doMock('../context/AuthContext', () => ({
      useAuth: () => ({ currentUser: { uid: 'user-learner-1', id: 'user-learner-1', name: 'Learner' } }),
    }));
    vi.doMock('../services/sessionService', () => ({
      sessionService: {
        getSessions: vi.fn().mockResolvedValue({
          success: true,
          data: [
            {
              sessionId: 'sess-pending-secret',
              teacherUid: 'user-teacher-1',
              learnerUid: 'user-learner-1',
              skill: 'Cryptography',
              status: 'PENDING',
              mode: 'Online',
              meetLink: '',
              scheduledAt: Date.now() + 86400000,
              duration: 60,
            },
            {
              sessionId: 'sess-upcoming-secret',
              teacherUid: 'user-teacher-1',
              learnerUid: 'user-learner-1',
              skill: 'Distributed Systems',
              status: 'UPCOMING',
              mode: 'Online',
              meetLink: 'https://meet.jit.si/MindCraft-0123456789abcdef0123456789abcdef',
              scheduledAt: Date.now() + 86400000,
              duration: 60,
            },
          ],
        }),
        exportToCalendar: vi.fn(),
        rate: vi.fn(),
        reschedule: vi.fn(),
      },
    }));

    const { default: SessionsDetail } = await import('../pages/SessionsDetail');
    render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    const joinLinks = await screen.findAllByRole('link', { name: /^Join$/i });
    expect(joinLinks).toHaveLength(1);
    expect(joinLinks[0]).toHaveAttribute(
      'href',
      'https://meet.jit.si/MindCraft-0123456789abcdef0123456789abcdef',
    );
    expect(document.body.innerHTML).not.toContain('MindCraft-sess-pending-secret');
  });

  it('requests mic only on explicit click, stops tracks immediately on stop before upload finishes, and stops tracks on unmount', async () => {
    const trackStop = vi.fn();
    const mockStream = { getTracks: () => [{ stop: trackStop }] };
    const getUserMediaMock = vi.fn().mockResolvedValue(mockStream);

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });

    let lastRecorder = null;
    class MockMediaRecorder {
      static isTypeSupported() {
        return true;
      }
      constructor() {
        this.state = 'inactive';
        this.mimeType = 'audio/webm';
        this.ondataavailable = null;
        this.onstop = null;
        lastRecorder = this;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        if (this.onstop) this.onstop();
      }
    }
    globalThis.MediaRecorder = MockMediaRecorder;

    let resolveVoiceUpload;
    const voiceSearchMock = vi.fn(
      () => new Promise((resolve) => { resolveVoiceUpload = resolve; }),
    );

    vi.doMock('../context/AuthContext', () => ({
      useAuth: () => ({ currentUser: { uid: 'user-1', name: 'Alice' } }),
    }));
    vi.doMock('../hooks/usePeerMatches', () => ({
      useFollowing: () => ({ data: { data: [] } }),
      useMetadataOptions: () => ({ data: { data: { colleges: [], departments: [] } } }),
      usePeerMatches: () => ({ data: { data: [] }, isLoading: false }),
      useSearchUsers: () => ({ data: { data: [] }, isLoading: false }),
      useFollowUser: () => ({ mutateAsync: vi.fn() }),
    }));
    vi.doMock('../services/voiceService', () => ({
      voiceService: { search: voiceSearchMock },
    }));
    vi.doMock('react-force-graph-2d', () => ({
      default: () => null,
    }));

    const { default: FindMate } = await import('../pages/FindMate');
    const qc = new QueryClient();
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <FindMate />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Never auto-requests microphone on mount
    expect(getUserMediaMock).not.toHaveBeenCalled();

    const startBtn = screen.getByRole('button', { name: /Start voice search recording/i });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(getUserMediaMock).toHaveBeenCalledWith({ audio: true });
      expect(screen.getByText(/Listening\.\.\. Tap to stop/i)).toBeInTheDocument();
    });

    const stopBtn = screen.getByRole('button', { name: /Stop voice recording/i });
    fireEvent.click(stopBtn);

    // MediaStream tracks must stop IMMEDIATELY when recording stops, BEFORE upload resolves
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(voiceSearchMock).toHaveBeenCalledTimes(1);

    resolveVoiceUpload({ data: { transcript: 'React', detectedSkill: 'React', matches: [] } });
    await waitFor(() => {
      expect(screen.getByText('Detected: React')).toBeInTheDocument();
    });

    // Start recording again, then unmount before stopping -> tracks must stop on unmount without uploading
    fireEvent.click(screen.getByRole('button', { name: /Start voice search recording/i }));
    await waitFor(() => {
      expect(getUserMediaMock).toHaveBeenCalledTimes(2);
      expect(lastRecorder.state).toBe('recording');
    });

    unmount();
    expect(trackStop).toHaveBeenCalledTimes(2);
    expect(voiceSearchMock).toHaveBeenCalledTimes(1);
  });
});
