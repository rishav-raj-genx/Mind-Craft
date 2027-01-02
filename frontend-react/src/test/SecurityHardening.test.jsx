import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  isAllowedDomainUrl,
  getSafeHttpsUrl,
  getSafeWebUrl,
  getSafeMediaUrl,
  getSafeSocialUrl,
} from '../utils/urlSafety';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Phase 5 Frontend Security Hardening & Regression Suite', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never allows javascript:, vbscript:, or data:text/html URLs in URL safety helpers', () => {
    const unsafePayloads = [
      'javascript:alert(1)',
      '  JAVASCRIPT:alert(document.cookie) ',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj4=',
    ];

    for (const payload of unsafePayloads) {
      expect(getSafeHttpsUrl(payload, '#')).toBe('#');
      expect(getSafeWebUrl(payload, '')).toBe('');
      expect(getSafeMediaUrl(payload, '')).toBe('');
      expect(getSafeSocialUrl('github', payload)).not.toMatch(/^javascript:/i);
      expect(getSafeSocialUrl('linkedin', payload)).not.toMatch(/^javascript:/i);
      expect(isAllowedDomainUrl(payload, 'github.com')).toBe(false);
    }

    expect(getSafeSocialUrl('github', 'https://github.com.evil.com/phish')).toBe('#');
    expect(getSafeSocialUrl('github', 'https://github.com/octocat')).toBe('https://github.com/octocat');
  });

  it('never renders javascript: URLs as clickable links in DoubtForum, SessionsDetail, or Profile', async () => {
    vi.doMock('../context/AuthContext', () => ({
      useAuth: () => ({
        currentUser: {
          uid: 'user-viewer-1',
          id: 'user-viewer-1',
          name: 'Viewer',
          photoUrl: 'javascript:alert(1)',
          githubUsername: 'javascript:alert(1)',
          linkedinUsername: 'javascript:alert(document.cookie)',
        },
      }),
    }));
    vi.doMock('../context/AppContext', () => ({
      useAppContext: () => ({ isDark: false }),
    }));
    vi.doMock('../context/NotificationContext', () => ({
      useNotifications: () => ({ markForumVisited: vi.fn() }),
    }));
    vi.doMock('../hooks/useDoubtForum', () => ({
      useDoubt: () => ({ data: undefined }),
      useDoubts: () => ({
        data: {
          data: [
            {
              id: 'doubt-js-url-1',
              authorUid: 'user-other',
              authorName: 'Peer',
              title: 'Safe link test',
              content: 'Check [click](javascript:alert(1))',
              tag: '#Security',
              status: 'OPEN',
              upvotes: 0,
              hasUpvoted: false,
              answersCount: 1,
              answers: [
                {
                  id: 'ans-js-1',
                  authorUid: 'user-attacker',
                  authorName: 'Attacker',
                  content: '<a href="javascript:alert(1)">XSS</a> [md](javascript:alert(2))',
                  createdAt: Date.now(),
                  isAccepted: false,
                },
              ],
              createdAt: Date.now(),
            },
          ],
        },
        isLoading: false,
        isError: false,
      }),
      useCreateDoubt: () => ({ isPending: false, mutateAsync: vi.fn() }),
      useAddAnswer: () => ({ isPending: false, mutateAsync: vi.fn() }),
      useResolveDoubt: () => ({ isPending: false, mutateAsync: vi.fn() }),
      useToggleDoubtUpvote: () => ({ mutateAsync: vi.fn() }),
      useAcceptAnswer: () => ({ isPending: false, mutateAsync: vi.fn() }),
    }));

    const { default: DoubtForum } = await import('../pages/DoubtForum');
    const qc = new QueryClient();
    const { container: forumContainer } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/forum?doubtId=doubt-js-url-1']}>
          <DoubtForum />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(forumContainer.querySelectorAll('a[href^="javascript:" i]')).toHaveLength(0);
    cleanup();

    // SessionsDetail must ignore javascript: meetLink payloads
    vi.doMock('../services/sessionService', () => ({
      sessionService: {
        getSessions: vi.fn().mockResolvedValue({
          success: true,
          data: [
            {
              sessionId: 'sess-unsafe-link',
              teacherUid: 'user-teacher',
              learnerUid: 'user-viewer-1',
              skill: 'Security',
              status: 'UPCOMING',
              mode: 'Online',
              meetLink: 'javascript:alert(1)',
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
    const { container: sessionContainer } = render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Learning — Security/i)).toBeInTheDocument();
    });
    expect(sessionContainer.querySelectorAll('a[href^="javascript:" i]')).toHaveLength(0);
    cleanup();

    // Profile must sanitize avatar src and social modal hrefs against javascript:
    vi.doMock('../hooks/useUserProfile', () => ({
      useFullProfile: () => ({
        data: {
          user: {
            uid: 'user-viewer-1',
            id: 'user-viewer-1',
            name: 'Viewer',
            photoUrl: 'javascript:alert(1)',
            githubUsername: 'javascript:alert(1)',
            linkedinUsername: 'javascript:alert(2)',
            teaches: ['Security'],
            learns: ['React'],
          },
          skillGraph: { teaches: ['Security'], learns: ['React'] },
          stats: { totalSessions: 0, averageRating: 0 },
          streak: { currentStreak: 0, longestStreak: 0 },
        },
        isLoading: false,
      }),
    }));
    vi.doMock('../hooks/useGamification', () => ({
      useBadges: () => ({ data: { data: { badges: [], earnedBadges: [], earnedCount: 0 } } }),
    }));
    vi.doMock('../hooks/usePeerMatches', () => ({
      useFollowing: () => ({ data: { data: [] } }),
    }));
    vi.doMock('../components/ConsistencyGraph', () => ({
      default: () => <div data-testid="consistency-graph" />,
    }));
    vi.doMock('../components/MindTokenInfoModal', () => ({
      default: () => null,
    }));

    const { default: Profile } = await import('../pages/Profile');
    const { container: profileContainer } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Profile />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Viewer')).toBeInTheDocument();
    });

    const linksBtn = screen.queryByRole('button', { name: /Links/i });
    if (linksBtn) {
      fireEvent.click(linksBtn);
    }

    expect(profileContainer.querySelectorAll('a[href^="javascript:" i]')).toHaveLength(0);
    expect(profileContainer.querySelectorAll('img[src^="javascript:" i]')).toHaveLength(0);
  });

  it('cleans up FindMate voice recording MediaStream tracks on stop and unmount', async () => {
    const trackStop = vi.fn();
    const mockStream = { getTracks: () => [{ stop: trackStop }] };
    const getUserMediaMock = vi.fn().mockResolvedValue(mockStream);

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });

    globalThis.DecompressionStream = class {};
    globalThis.AudioContext = class {
      state = 'running';
      audioWorklet = { addModule: vi.fn().mockResolvedValue() };
      createMediaStreamSource = () => ({ connect: vi.fn() });
      resume = vi.fn().mockResolvedValue();
      close = vi.fn().mockResolvedValue();
    };
    globalThis.AudioWorkletNode = class {
      port = { onmessage: null };
      disconnect = vi.fn();
    };
    globalThis.Worker = class {
      onmessage = null;
      onerror = null;
      postMessage(msg) {
        if (msg.type === 'prepare') {
          queueMicrotask(() => this.onmessage?.({ data: { type: 'ready', packId: msg.packId, cached: true } }));
        } else if (msg.type === 'start') {
          queueMicrotask(() => {
            this.onmessage?.({ data: { type: 'started', gen: msg.gen } });
            this.onmessage?.({
              data: { type: 'events', gen: msg.gen, ev: { type: 'commit', words: [{ text: 'Algorithms' }] } },
            });
          });
        } else if (msg.type === 'stop') {
          queueMicrotask(() => this.onmessage?.({ data: { type: 'stopped', gen: msg.gen } }));
        }
      }
      terminate() {}
    };

    let resolveIntent;
    const searchByIntentMock = vi.fn(
      () => new Promise((resolve) => { resolveIntent = resolve; }),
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
    vi.doMock('../services/matchService', () => ({
      matchService: { searchByIntent: searchByIntentMock },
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

    expect(getUserMediaMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Start voice search recording/i }));
    await waitFor(() => {
      expect(getUserMediaMock).toHaveBeenCalledWith({ audio: true });
      expect(screen.getByRole('button', { name: /Stop voice recording/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Stop voice recording/i }));
    expect(trackStop).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(searchByIntentMock).toHaveBeenCalledWith('Algorithms');
    });
    resolveIntent({ data: { transcript: 'Algorithms', detectedSkill: 'Algorithms', matches: [] } });
    await waitFor(() => {
      expect(screen.getByText('Detected: Algorithms')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Start voice search recording/i }));
    await waitFor(() => {
      expect(getUserMediaMock).toHaveBeenCalledTimes(2);
    });

    unmount();
    expect(trackStop).toHaveBeenCalledTimes(2);
    expect(searchByIntentMock).toHaveBeenCalledTimes(1);
  });

  it('enforces all required HTTP security headers and CSP in vercel.json', () => {
    const vercelPath = path.resolve(__dirname, '../../vercel.json');
    const vercelConfig = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
    const rootRule = vercelConfig.headers.find((entry) => entry.source === '/(.*)');
    expect(rootRule).toBeDefined();

    const headers = Object.fromEntries(rootRule.headers.map((h) => [h.key, h.value]));

    expect(headers['Strict-Transport-Security']).toContain('max-age=31536000');
    expect(headers['Strict-Transport-Security']).toContain('includeSubDomains');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Permissions-Policy']).toContain('camera=()');
    expect(headers['Permissions-Policy']).toContain('geolocation=()');
    expect(headers['Permissions-Policy']).toContain('microphone=(self)');

    const csp = headers['Content-Security-Policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain('https://huggingface.co');
    expect(csp).toContain('https://*.hf.co');
    expect(headers['Cross-Origin-Embedder-Policy']).toBeUndefined();
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
  });
});
