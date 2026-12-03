import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  isAllowedDomainUrl,
  getSafeHttpsUrl,
  getSafeMediaUrl,
  getSafeSocialUrl,
} from '../utils/urlSafety';

describe('Phase 2 Frontend URL Safety & XSS Hardening', () => {
  it('blocks lookalike domains, http:, and javascript: URLs in social & media validators', () => {
    expect(isAllowedDomainUrl('https://github.com/octocat', 'github.com')).toBe(true);
    expect(isAllowedDomainUrl('https://www.linkedin.com/in/ada', 'linkedin.com')).toBe(true);
    expect(isAllowedDomainUrl('https://github.com.evil.com/phish', 'github.com')).toBe(false);
    expect(isAllowedDomainUrl('http://github.com/octocat', 'github.com')).toBe(false);

    expect(getSafeSocialUrl('github', 'https://evil.com/phish')).toBe('#');
    expect(getSafeSocialUrl('unknown', 'javascript:alert(1)')).toBe('#');
    expect(getSafeSocialUrl('github', 'octocat')).toBe('https://github.com/octocat');

    expect(getSafeHttpsUrl('javascript:alert(1)', '#')).toBe('#');
    expect(getSafeHttpsUrl('http://meet.jit.si/room', '#')).toBe('#');
    expect(getSafeHttpsUrl('https://meet.jit.si/MindCraft-1', '#')).toBe('https://meet.jit.si/MindCraft-1');

    expect(getSafeMediaUrl('data:image/svg+xml;base64,PHN2Zz4=', '')).toBe('');
    expect(getSafeMediaUrl('javascript:alert(1)', '')).toBe('');
    expect(getSafeMediaUrl('data:image/webp;base64,AAAA', '')).toBe('data:image/webp;base64,AAAA');
    expect(getSafeMediaUrl('https://cdn.example.com/a.png', '')).toBe('https://cdn.example.com/a.png');
  });

  it('escapes raw HTML/XSS payloads in DoubtForum answer rendering', async () => {
    const { vi } = await import('vitest');
    vi.doMock('../context/AuthContext', () => ({
      useAuth: () => ({ currentUser: { uid: 'user-viewer', name: 'Viewer' } }),
    }));
    vi.doMock('../context/NotificationContext', () => ({
      useNotifications: () => ({ markForumVisited: vi.fn() }),
    }));
    vi.doMock('../hooks/useDoubtForum', () => ({
      useDoubts: () => ({
        data: {
          data: [
            {
              id: 'doubt-xss-1',
              authorUid: 'user-author',
              authorName: 'Author',
              title: 'XSS test doubt',
              content: 'Help please',
              tag: '#DSA',
              status: 'OPEN',
              upvotes: 0,
              hasUpvoted: false,
              answersCount: 1,
              answers: [
                {
                  id: 'ans-1',
                  authorUid: 'user-other',
                  authorName: 'Attacker',
                  content: '**bold** <img src=x onerror=alert(1)> <a href="javascript:alert(1)">click</a>',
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
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/forum?doubtId=doubt-xss-1']}>
          <DoubtForum />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText('bold')).toBeInTheDocument();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });
});
