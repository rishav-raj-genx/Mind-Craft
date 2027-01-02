import { useEffect } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { NotificationProvider, useNotifications } from '../context/NotificationContext';
import Notifications from '../pages/Notifications';
import * as authContext from '../context/AuthContext';
import { queryClient } from '../config/queryClient';
import { queryKeys } from '../hooks/queryKeys';
import { chatService } from '../services/chatService';
import { sessionService } from '../services/sessionService';
import { gamificationService } from '../services/gamificationService';
import { doubtService } from '../services/doubtService';
import { matchService } from '../services/matchService';

const mockSocketHandlers = {};
const mockSocketInstance = {
  connected: true,
  auth: {},
  on: vi.fn((event, handler) => {
    mockSocketHandlers[event] = handler;
  }),
  off: vi.fn((event) => {
    delete mockSocketHandlers[event];
  }),
  emit: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockSocketInstance),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../services/chatService', () => ({
  chatService: {
    getThreads: vi.fn(),
    markRead: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
  },
}));

vi.mock('../services/sessionService', () => ({
  sessionService: {
    getSessions: vi.fn(),
    acceptSession: vi.fn(),
    rejectSession: vi.fn(),
    getGoogleAuthUrl: vi.fn(),
  },
}));

vi.mock('../services/gamificationService', () => ({
  gamificationService: {
    getStreak: vi.fn(),
  },
}));

vi.mock('../services/doubtService', () => ({
  doubtService: {
    getAllDoubts: vi.fn(),
  },
}));

vi.mock('../services/matchService', () => ({
  matchService: {
    getMatchRequests: vi.fn(),
    acceptRequest: vi.fn(),
    declineRequest: vi.fn(),
  },
}));

const LocationDisplay = () => {
  const location = useLocation();
  return <div data-testid="location-display">{`${location.pathname}${location.search}`}</div>;
};

describe('NotificationSubtypes & Inbox Hydration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    Object.keys(mockSocketHandlers).forEach((k) => delete mockSocketHandlers[k]);

    authContext.useAuth.mockReturnValue({
      currentUser: { uid: 'clerk-user-1', name: 'Alice' },
      getToken: vi.fn().mockResolvedValue('test-token'),
      isRegistered: true,
      needsOnboarding: false,
    });

    chatService.getThreads.mockResolvedValue({ data: [] });
    sessionService.getSessions.mockResolvedValue({ data: [] });
    gamificationService.getStreak.mockResolvedValue({ data: { currentStreak: 0 } });
    doubtService.getAllDoubts.mockResolvedValue({ data: [] });
    matchService.getMatchRequests.mockResolvedValue({ data: [] });
    matchService.acceptRequest.mockResolvedValue({ success: true, data: { matchId: 'thread-1' } });
    matchService.declineRequest.mockResolvedValue({ success: true });
  });

  function renderNotificationsPage() {
    return render(
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationProvider>
          <Routes>
            <Route
              path="/notifications"
              element={
                <>
                  <Notifications />
                  <LocationDisplay />
                </>
              }
            />
            <Route path="/forum" element={<LocationDisplay />} />
            <Route path="/streak" element={<LocationDisplay />} />
            <Route path="/chat/:matchId" element={<LocationDisplay />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>,
    );
  }

  it('renders new_answer and answer_accepted subtypes with proper titles and navigation links', async () => {
    renderNotificationsPage();

    await waitFor(() => {
      expect(mockSocketHandlers.global_forum_doubt).toBeDefined();
    });

    act(() => {
      mockSocketHandlers.global_forum_doubt({
        type: 'global_forum_doubt',
        subType: 'new_answer',
        timestamp: 1000,
        data: {
          doubtId: 'doubt-1',
          authorUid: 'clerk-user-2',
          authorName: 'Bob',
          doubtTitle: 'Graph BFS Traversal',
          route: '/forum?doubtId=doubt-1',
        },
      });

      mockSocketHandlers.global_forum_doubt({
        type: 'global_forum_doubt',
        subType: 'answer_accepted',
        timestamp: 2000,
        data: {
          doubtId: 'doubt-2',
          answerId: 'ans-2',
          authorUid: 'clerk-user-3',
          doubtTitle: 'Async Await Promises',
          tokenReward: 10,
          route: '/forum?doubtId=doubt-2',
        },
      });
    });

    expect(await screen.findByText('New Answer to Your Doubt')).toBeInTheDocument();
    expect(screen.getByText('Bob answered: "Graph BFS Traversal"')).toBeInTheDocument();
    const acceptedTitles = screen.getAllByText('Solution Accepted! 🌟');
    expect(acceptedTitles.length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText('Your answer was marked as the accepted solution (+10 Tokens)!').length,
    ).toBeGreaterThanOrEqual(1);

    fireEvent.click(acceptedTitles[0]);

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).toBe('/forum?doubtId=doubt-2');
    });
  });

  it('writes an AI hint into every loaded page of doubts', async () => {
    const doubt = (id) => ({ id, aiHint: '', aiAssistStatus: 'pending' });
    const key = queryKeys.doubts('All Doubts');
    queryClient.setQueryData(key, {
      pages: [{ data: [doubt('doubt-1')] }, { data: [doubt('doubt-21'), doubt('doubt-22')] }],
      pageParams: [0, 20],
    });
    renderNotificationsPage();
    await waitFor(() => expect(mockSocketHandlers['doubt:hint_ready']).toBeDefined());

    act(() => {
      mockSocketHandlers['doubt:hint_ready']({ doubtId: 'doubt-22', aiHint: 'Try a heap.', aiAssistStatus: 'generated' });
    });

    const { pages } = queryClient.getQueryData(key);
    expect(pages[1].data[1]).toMatchObject({ aiHint: 'Try a heap.', aiAssistStatus: 'generated' });
    expect(pages[1].data[0]).toEqual(doubt('doubt-21'));
    expect(pages[0].data).toEqual([doubt('doubt-1')]);
  });

  it('files a streak_update under Gamification, not Messages, and opens /streak', async () => {
    renderNotificationsPage();

    await waitFor(() => {
      expect(mockSocketHandlers.global_notification).toBeDefined();
    });

    act(() => {
      mockSocketHandlers.global_notification({
        type: 'global_notification',
        subType: 'streak_update',
        timestamp: 1000,
        notification: {
          title: 'Streak Increased! 🔥',
          body: "You're now on a 4 day streak! Keep going!",
        },
        data: { type: 'streak_update', id: 'streak-4-2026-11-26', route: '/streak', matchId: '' },
      });
    });

    // The toast shows the same text, so look for the label of the card.
    const card = { selector: 'span' };
    expect(await screen.findByText('Streak Increased! 🔥', card)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
    expect(screen.queryByText('Streak Increased! 🔥', card)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Gamification' }));
    fireEvent.click(screen.getByText('Streak Increased! 🔥', card));

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).toBe('/streak');
    });
  });

  it('hydrates offline pending match requests with Accept and Decline actions', async () => {
    matchService.getMatchRequests.mockResolvedValue({
      data: [
        {
          requestId: 'match-req-1',
          fromUid: 'clerk-user-2',
          requesterName: 'Bob',
          sharedSkill: 'TypeScript',
          status: 'PENDING',
          createdAt: Date.now(),
        },
      ],
    });

    renderNotificationsPage();

    expect(await screen.findByText('Match Request')).toBeInTheDocument();
    expect(
      screen.getByText('Bob requested to study with you for TypeScript!'),
    ).toBeInTheDocument();

    const acceptBtn = screen.getByRole('button', { name: /accept/i });
    const declineBtn = screen.getByRole('button', { name: /decline/i });
    expect(acceptBtn).toBeInTheDocument();
    expect(declineBtn).toBeInTheDocument();

    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(matchService.acceptRequest).toHaveBeenCalledWith('match-req-1');
      expect(screen.getByTestId('location-display').textContent).toBe('/chat/thread-1');
    });
  });

  it('enforces a FIFO cap of 100 items for mindcraft_read_notifs when marking all read', async () => {
    const existing = Array.from({ length: 98 }, (_, i) => `old-notif-${i}`);
    localStorage.setItem('mindcraft_read_notifs', JSON.stringify(existing));

    matchService.getMatchRequests.mockResolvedValue({
      data: Array.from({ length: 5 }, (_, i) => ({
        requestId: `req-${i}`,
        requesterName: `User ${i}`,
        sharedSkill: 'Math',
        status: 'PENDING',
        createdAt: Date.now() - i * 1000,
      })),
    });

    renderNotificationsPage();

    expect(await screen.findByText('User 0 requested to study with you for Math!')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));

    const persisted = JSON.parse(localStorage.getItem('mindcraft_read_notifs'));
    expect(persisted).toHaveLength(100);
    expect(persisted[0]).toBe('old-notif-3');
    expect(persisted[persisted.length - 1]).toBe('match-req-req-4');
  });

  it('subscribes to socket error events, handles them cleanly, and cleans up on unmount', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { unmount } = renderNotificationsPage();

    await waitFor(() => {
      expect(mockSocketHandlers.error).toBeDefined();
    });

    act(() => {
      mockSocketHandlers.error({ message: 'Unauthorized thread access' });
    });

    expect(warnSpy).toHaveBeenCalledWith('Socket error event:', 'Unauthorized thread access');

    unmount();
    expect(mockSocketInstance.off).toHaveBeenCalledWith('error', expect.any(Function));
    warnSpy.mockRestore();
  });

  it('deduplicates a single message across chat:message, global_new_message, and REST hydration into one notification', async () => {
    const notifRef = { current: null };
    const Probe = () => {
      const value = useNotifications();
      useEffect(() => {
        notifRef.current = value;
      }, [value]);
      return null;
    };

    const ts = 1700000000000;
    chatService.getThreads.mockResolvedValue({
      data: [
        {
          matchId: 'thread-dedupe',
          partner: { uid: 'clerk-user-2', name: 'Bob' },
          lastMessage: 'Hello dedupe',
          lastMessageTime: ts,
          lastMessageSender: 'clerk-user-2',
          unread: false,
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
      expect(mockSocketHandlers.global_new_message).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        threadId: 'thread-dedupe',
        messageId: 'm-123',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'Hello dedupe',
        createdAt: new Date(ts).toISOString(),
      });
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-dedupe',
        id: 'm-123',
        messageId: 'm-123',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'Hello dedupe',
        timestamp: ts,
      });
    });

    expect(notifRef.current.notifications).toHaveLength(1);
    expect(notifRef.current.notifications[0].id).toBe('msg-thread-dedupe-m-123');

    // Simulate reconnect REST hydration returning the same unread message without lastMessageId
    chatService.getThreads.mockResolvedValue({
      data: [
        {
          matchId: 'thread-dedupe',
          partner: { uid: 'clerk-user-2', name: 'Bob' },
          lastMessage: 'Hello dedupe',
          lastMessageTime: ts,
          lastMessageSender: 'clerk-user-2',
          unread: true,
        },
      ],
    });

    await act(async () => {
      await notifRef.current.fetchInitialData();
    });

    expect(notifRef.current.notifications).toHaveLength(1);
    expect(notifRef.current.notifications[0].id).toBe('msg-thread-dedupe-m-123');
  });

  it('skips global_new_message notifications when viewing that thread or when sent by current user', async () => {
    const notifRef = { current: null };
    const Probe = () => {
      const value = useNotifications();
      useEffect(() => {
        notifRef.current = value;
      }, [value]);
      return null;
    };

    render(
      <MemoryRouter initialEntries={['/chat/thread-active']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers.global_new_message).toBeDefined();
    });

    act(() => {
      // Viewing the thread
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-active',
        id: 'm-active-1',
        messageId: 'm-active-1',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'Should be skipped while viewing',
        timestamp: 5000,
      });
      // Self-sent message in another thread
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-other',
        id: 'm-self-1',
        messageId: 'm-self-1',
        senderUid: 'clerk-user-1',
        senderName: 'Alice',
        text: 'My own message',
        timestamp: 6000,
      });
    });

    expect(notifRef.current.notifications).toHaveLength(0);
  });

  it('unifies notification ID prefix across REST lastMessageId and socket global_new_message without matchId', async () => {
    const notifRef = { current: null };
    const Probe = () => {
      const value = useNotifications();
      useEffect(() => {
        notifRef.current = value;
      }, [value]);
      return null;
    };

    const ts = 1700000005000;
    chatService.getThreads.mockResolvedValue({
      data: [
        {
          matchId: 'thread-rest',
          partner: { uid: 'clerk-user-2', name: 'Bob' },
          lastMessage: 'From REST',
          lastMessageId: 'm-rest-1',
          lastMessageTime: ts,
          lastMessageSender: 'clerk-user-2',
          unread: true,
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers.global_new_message).toBeDefined();
      expect(notifRef.current?.notifications).toHaveLength(1);
    });

    expect(notifRef.current.notifications[0].id).toBe('msg-thread-rest-m-rest-1');

    act(() => {
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-rest',
        id: 'm-rest-1',
        messageId: 'm-rest-1',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'From REST',
        timestamp: ts,
      });
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        id: 'm-nomatch-1',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'No match id event',
        timestamp: ts + 1000,
      });
    });

    expect(notifRef.current.notifications).toHaveLength(2);
    expect(notifRef.current.notifications.map((n) => n.id)).toContain('msg-thread-rest-m-rest-1');
    expect(notifRef.current.notifications.map((n) => n.id)).toContain('msg-m-nomatch-1');
  });

  it('preserves read state and socket notification copy when REST hydration returns same message without lastMessageId', async () => {
    const notifRef = { current: null };
    const Probe = () => {
      const value = useNotifications();
      useEffect(() => {
        notifRef.current = value;
      }, [value]);
      return null;
    };

    const ts = 1700000010000;
    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        threadId: 'thread-preserve',
        messageId: 'm-preserve-1',
        senderUid: 'clerk-user-2',
        senderName: 'Bob',
        text: 'Original socket text',
        createdAt: new Date(ts).toISOString(),
      });
    });

    expect(notifRef.current.notifications).toHaveLength(1);
    const originalTitle = notifRef.current.notifications[0].title;
    const originalMessage = notifRef.current.notifications[0].message;

    act(() => {
      notifRef.current.markNotificationRead('msg-thread-preserve-m-preserve-1');
    });
    expect(notifRef.current.notifications[0].read).toBe(true);

    // REST hydration returns ISO string timestamp, unread: true, and no lastMessageId
    chatService.getThreads.mockResolvedValue({
      data: [
        {
          matchId: 'thread-preserve',
          partner: { uid: 'clerk-user-2', name: 'Bob' },
          lastMessage: 'Original socket text',
          lastMessageTime: new Date(ts).toISOString(),
          lastMessageSender: 'clerk-user-2',
          unread: true,
        },
      ],
    });

    await act(async () => {
      await notifRef.current.fetchInitialData();
    });

    expect(notifRef.current.notifications).toHaveLength(1);
    expect(notifRef.current.notifications[0]).toMatchObject({
      id: 'msg-thread-preserve-m-preserve-1',
      messageId: 'm-preserve-1',
      title: originalTitle,
      message: originalMessage,
      read: true,
      timestamp: ts,
    });
  });

  it('deduplicates paired badge:unlocked and global_notification badge_unlocked events', async () => {
    const notifRef = { current: null };
    const Probe = () => {
      const value = useNotifications();
      useEffect(() => {
        notifRef.current = value;
      }, [value]);
      return null;
    };

    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers['badge:unlocked']).toBeDefined();
      expect(mockSocketHandlers.global_notification).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['badge:unlocked']({
        badgeId: 'session_pro',
        name: 'Session Pro',
        emoji: '📚',
        level: 1,
        tokenReward: 20,
      });
      mockSocketHandlers.global_notification({
        type: 'global_notification',
        subType: 'badge_unlocked',
        notification: {
          title: 'Badge Unlocked: Session Pro 📚',
          body: 'You reached Level 1 on Session Pro!',
        },
        data: {
          badgeId: 'session_pro',
          name: 'Session Pro',
          level: 1,
          tokenReward: 20,
          route: '/badges',
        },
        timestamp: 1700000020000,
      });
    });

    expect(notifRef.current.notifications).toHaveLength(1);
    expect(notifRef.current.notifications[0]).toMatchObject({
      id: 'badge-session_pro-lv1',
      category: 'gamification',
      message: 'Level 1 unlocked (+20 Tokens)!',
      route: '/badges',
    });
  });
});
