import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Chat from '../pages/Chat';
import { NotificationProvider, useNotifications } from '../context/NotificationContext';
import * as authContext from '../context/AuthContext';
import * as appContext from '../context/AppContext';
import { chatService } from '../services/chatService';
import { sessionService } from '../services/sessionService';

const mockSocketHandlers = {};
const mockSocketInstance = {
  connected: true,
  auth: {},
  on: vi.fn((event, handler) => {
    mockSocketHandlers[event] = handler;
  }),
  emit: vi.fn(),
  timeout: vi.fn(() => mockSocketInstance),
  connect: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('socket.io-client', () => ({
  io: vi.fn((_url, opts) => {
    mockSocketInstance.auth = opts?.auth;
    return mockSocketInstance;
  }),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../context/AppContext', () => ({
  useAppContext: vi.fn(),
}));

vi.mock('../services/chatService', () => ({
  chatService: {
    getHistory: vi.fn(),
    getThreadDetail: vi.fn(),
    getThreads: vi.fn(),
    sendMessage: vi.fn(),
    markRead: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
  },
}));

vi.mock('../services/sessionService', () => ({
  sessionService: {
    getSessions: vi.fn(),
  },
}));

vi.mock('../components/RatingModal', () => ({
  default: () => null,
}));

const CURRENT_USER = {
  uid: 'user_2clerk_sender',
  id: 'user_2clerk_sender',
  name: 'Sender User',
};

const PARTNER = {
  uid: 'user_2clerk_partner',
  id: 'uuid-partner',
  name: 'Study Partner',
};

describe('ChatMessageReconciliation & Real-Time Socket Context', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    Object.keys(mockSocketHandlers).forEach((k) => delete mockSocketHandlers[k]);
    mockSocketInstance.connected = true;
    Element.prototype.scrollTo = vi.fn();

    authContext.useAuth.mockReturnValue({
      currentUser: CURRENT_USER,
      getToken: vi.fn().mockResolvedValue('initial_token'),
      isRegistered: true,
      needsOnboarding: false,
    });

    appContext.useAppContext.mockReturnValue({
      globalData: { topMates: [], followedUsers: [] },
    });

    chatService.getThreads.mockResolvedValue({ data: [] });
    chatService.getHistory.mockResolvedValue({ data: [] });
    chatService.getThreadDetail.mockResolvedValue({ data: { partner: PARTNER } });
    chatService.markRead.mockResolvedValue({ success: true });
    chatService.editMessage.mockResolvedValue({ success: true });
    chatService.deleteMessage.mockResolvedValue({ success: true });
    sessionService.getSessions.mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderChatWithNotifications() {
    return render(
      <MemoryRouter initialEntries={['/chat/thread-1']}>
        <NotificationProvider>
          <Routes>
            <Route path="/chat/:matchId" element={<Chat />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>,
    );
  }

  it('updates optimistic message in place by localId without duplicating and renders with isMine: true', async () => {
    renderChatWithNotifications();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    const input = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(input, { target: { value: 'Hello real-time world!' } });
    fireEvent.submit(input.closest('form'));

    // Optimistic message rendered once on right side (isMine: true -> bg-focus-purple)
    const optimisticText = await screen.findByText('Hello real-time world!');
    expect(optimisticText).toBeInTheDocument();
    expect(optimisticText.closest('div[class*="bg-focus-purple"]')).not.toBeNull();

    // Capture clientMessageId emitted over Socket.io
    const sentEmit = mockSocketInstance.emit.mock.calls.find(([event]) => event === 'chat:message');
    expect(sentEmit).toBeDefined();
    const sentPayload = sentEmit[1];
    expect(sentPayload.clientMessageId).toBeTruthy();

    // Server broadcasts chat:message back with Prisma UUID senderId and Clerk senderUid
    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: '99999999-9999-4999-8999-999999999999',
        clientMessageId: sentPayload.clientMessageId,
        threadId: 'thread-1',
        senderId: 'prisma-uuid-sender',
        senderUid: CURRENT_USER.uid,
        senderName: CURRENT_USER.name,
        text: 'Hello real-time world!',
        createdAt: new Date().toISOString(),
      });
    });

    // Still only ONE message element, NOT duplicated on the left side
    const allMatches = screen.getAllByText('Hello real-time world!');
    expect(allMatches).toHaveLength(1);
    const bubble = allMatches[0].closest('div[class*="rounded-2xl"]');
    expect(bubble.className).toContain('bg-focus-purple');
    expect(bubble.parentElement.className).toContain('justify-end');
  });

  it('renders sender own server-emitted message with isMine: true when senderId is Prisma UUID and senderUid is Clerk ID', async () => {
    renderChatWithNotifications();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: '88888888-8888-4888-8888-888888888888',
        clientMessageId: 'other-tab-local-id',
        threadId: 'thread-1',
        senderId: 'prisma-uuid-sender',
        senderUid: CURRENT_USER.uid,
        senderName: CURRENT_USER.name,
        text: 'From another tab',
        createdAt: new Date().toISOString(),
      });
    });

    const msgEl = await screen.findByText('From another tab');
    const bubble = msgEl.closest('div[class*="rounded-2xl"]');
    expect(bubble.className).toContain('bg-focus-purple');
    expect(bubble.parentElement.className).toContain('justify-end');
  });

  it('wires real-time message_edited and message_deleted events from socket to Chat UI', async () => {
    renderChatWithNotifications();

    await waitFor(() => {
      expect(mockSocketHandlers.message_edited).toBeDefined();
      expect(mockSocketHandlers.message_deleted).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: 'msg-live-1',
        clientMessageId: 'local-live-1',
        threadId: 'thread-1',
        senderId: 'prisma-uuid-partner',
        senderUid: PARTNER.uid,
        senderName: PARTNER.name,
        text: 'Original partner text',
        createdAt: new Date().toISOString(),
      });
    });

    expect(await screen.findByText('Original partner text')).toBeInTheDocument();

    act(() => {
      mockSocketHandlers.message_edited({
        matchId: 'thread-1',
        messageId: 'msg-live-1',
        text: 'Edited partner text',
      });
    });

    expect(await screen.findByText('Edited partner text')).toBeInTheDocument();
    expect(screen.getByText('Edited')).toBeInTheDocument();

    act(() => {
      mockSocketHandlers.message_deleted({
        matchId: 'thread-1',
        messageId: 'msg-live-1',
      });
    });

    expect(screen.queryByText('Edited partner text')).not.toBeInTheDocument();
  });

  it('recovers from Clerk token expiration on connect_error by refreshing token with skipCache and reconnecting', async () => {
    vi.useFakeTimers();
    const getTokenMock = vi.fn().mockResolvedValue('refreshed_clerk_token');

    authContext.useAuth.mockReturnValue({
      currentUser: CURRENT_USER,
      getToken: getTokenMock,
      isRegistered: true,
      needsOnboarding: false,
    });

    const Probe = () => {
      useNotifications();
      return null;
    };

    render(
      <MemoryRouter initialEntries={['/find']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    expect(mockSocketHandlers.connect_error).toBeDefined();

    await act(async () => {
      mockSocketHandlers.connect_error({
        message: 'AUTH_INVALID: Invalid authentication token',
        data: { code: 'AUTH_INVALID' },
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });

    expect(getTokenMock).toHaveBeenCalledWith({ skipCache: true });
    expect(mockSocketInstance.auth.token).toBe('refreshed_clerk_token');
    expect(mockSocketInstance.connect).toHaveBeenCalledTimes(1);
  });

  it('debounces markRead calls during rapid incoming message bursts', async () => {
    vi.useFakeTimers();

    renderChatWithNotifications();

    await act(async () => {
      await Promise.resolve();
    });

    chatService.markRead.mockClear();

    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        mockSocketHandlers['chat:message']({
          messageId: `burst-${i}`,
          clientMessageId: `burst-local-${i}`,
          threadId: 'thread-1',
          senderId: 'prisma-uuid-partner',
          senderUid: PARTNER.uid,
          senderName: PARTNER.name,
          text: `Burst message ${i}`,
          createdAt: new Date().toISOString(),
        });
      }
    });

    // Before 300ms debounce expires, markRead should not have fired yet
    expect(chatService.markRead).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(chatService.markRead).toHaveBeenCalledTimes(1);
    expect(chatService.markRead).toHaveBeenCalledWith('thread-1');
  });

  it('transitions optimistic message from sending to error on rejected chat:message ack without updating threads', async () => {
    let latestThreads = [];
    const ThreadsProbe = () => {
      const { threads } = useNotifications();
      latestThreads = threads;
      return null;
    };

    chatService.getThreads.mockResolvedValue({
      data: [{
        matchId: 'thread-1',
        lastMessage: 'Previous message',
        lastMessageTime: 1000,
        lastMessageSender: PARTNER.uid,
        unread: false,
      }],
    });

    render(
      <MemoryRouter initialEntries={['/chat/thread-1']}>
        <NotificationProvider>
          <ThreadsProbe />
          <Routes>
            <Route path="/chat/:matchId" element={<Chat />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
      expect(latestThreads).toHaveLength(1);
    });

    const input = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(input, { target: { value: 'Rate limited message' } });
    fireEvent.submit(input.closest('form'));

    expect(await screen.findByLabelText('Sending message')).toBeInTheDocument();
    expect(mockSocketInstance.timeout).toHaveBeenCalledWith(5000);

    const sentCall = mockSocketInstance.emit.mock.calls.find(([event]) => event === 'chat:message');
    expect(sentCall).toBeDefined();
    const ackFn = sentCall[2];
    expect(typeof ackFn).toBe('function');

    act(() => {
      ackFn(null, { ok: false, error: 'Rate limit exceeded. Please slow down.' });
    });

    expect(await screen.findByLabelText('Failed to send')).toBeInTheDocument();
    expect(screen.queryByLabelText('Sending message')).not.toBeInTheDocument();
    expect(latestThreads[0].lastMessage).toBe('Previous message');
  });

  it('falls back to REST with clientMessageId on chat:message ack timeout and reconciles without duplicating', async () => {
    let resolveRest;
    chatService.sendMessage.mockReturnValue(new Promise((resolve) => { resolveRest = resolve; }));

    renderChatWithNotifications();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    const input = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(input, { target: { value: 'Timed out socket message' } });
    fireEvent.submit(input.closest('form'));

    const sentCall = mockSocketInstance.emit.mock.calls.find(([event]) => event === 'chat:message');
    const localId = sentCall[1].clientMessageId;
    const ackFn = sentCall[2];

    act(() => {
      ackFn(new Error('operation has timed out'));
    });

    await waitFor(() => {
      expect(chatService.sendMessage).toHaveBeenCalledWith('thread-1', 'Timed out socket message', localId);
    });

    // Server broadcast arrives with the same clientMessageId before REST response resolves.
    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: 'rest-msg-1',
        clientMessageId: localId,
        threadId: 'thread-1',
        senderId: 'prisma-uuid-sender',
        senderUid: CURRENT_USER.uid,
        senderName: CURRENT_USER.name,
        text: 'Timed out socket message',
        createdAt: new Date().toISOString(),
      });
    });

    await act(async () => {
      resolveRest({ data: { messageId: 'rest-msg-1', clientMessageId: localId } });
    });

    expect(screen.getAllByText('Timed out socket message')).toHaveLength(1);
    expect(screen.queryByLabelText('Sending message')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Failed to send')).not.toBeInTheDocument();
  });

  it('passes clientMessageId during disconnected REST fallback and reconciles without duplicating on broadcast', async () => {
    mockSocketInstance.connected = false;
    chatService.sendMessage.mockResolvedValue({
      data: { messageId: 'offline-rest-1' },
    });

    renderChatWithNotifications();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    const input = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(input, { target: { value: 'Offline REST message' } });
    fireEvent.submit(input.closest('form'));

    await waitFor(() => {
      expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    });

    const [matchIdArg, textArg, clientMessageIdArg] = chatService.sendMessage.mock.calls[0];
    expect(matchIdArg).toBe('thread-1');
    expect(textArg).toBe('Offline REST message');
    expect(clientMessageIdArg).toBeTruthy();

    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: 'offline-rest-1',
        clientMessageId: clientMessageIdArg,
        threadId: 'thread-1',
        senderId: 'prisma-uuid-sender',
        senderUid: CURRENT_USER.uid,
        senderName: CURRENT_USER.name,
        text: 'Offline REST message',
        createdAt: new Date().toISOString(),
      });
    });

    expect(screen.getAllByText('Offline REST message')).toHaveLength(1);
  });

  it('re-joins thread with retry and syncs missed messages and threads after socket reconnect', async () => {
    const initialMsg = {
      messageId: 'msg-1',
      senderId: 'prisma-uuid-partner',
      senderUid: PARTNER.uid,
      text: 'Before disconnect',
      timestamp: 1000,
    };
    const missedMsg = {
      messageId: 'msg-2',
      senderId: 'prisma-uuid-partner',
      senderUid: PARTNER.uid,
      text: 'Sent while offline',
      timestamp: 2000,
    };
    chatService.getHistory
      .mockResolvedValueOnce({ data: [initialMsg] })
      .mockResolvedValue({ data: [initialMsg, missedMsg] });

    renderChatWithNotifications();

    expect(await screen.findByText('Before disconnect')).toBeInTheDocument();
    expect(mockSocketHandlers.connect).toBeDefined();

    // First connect establishes baseline connection.
    act(() => {
      mockSocketHandlers.connect();
    });
    const firstJoin = mockSocketInstance.emit.mock.calls.filter(([event]) => event === 'thread:join').at(-1);
    expect(firstJoin).toBeDefined();
    act(() => {
      firstJoin[2](null, { ok: true, threadId: 'thread-1' });
    });

    chatService.getThreads.mockClear();
    chatService.getHistory.mockClear();
    mockSocketInstance.emit.mockClear();

    // Simulate reconnect; first join ack times out, retry succeeds.
    act(() => {
      mockSocketHandlers.connect();
    });

    expect(chatService.getThreads).toHaveBeenCalledTimes(1);
    const reconnectJoinCalls = () => mockSocketInstance.emit.mock.calls.filter(([event]) => event === 'thread:join');
    expect(reconnectJoinCalls()).toHaveLength(1);

    // Timeout triggers retry before history catch-up runs.
    act(() => {
      reconnectJoinCalls()[0][2](new Error('join timed out'));
    });
    expect(reconnectJoinCalls()).toHaveLength(2);
    expect(chatService.getHistory).not.toHaveBeenCalled();

    // Retry ack succeeds -> history catch-up runs and renders missed message.
    act(() => {
      reconnectJoinCalls()[1][2](null, { ok: true, threadId: 'thread-1' });
    });

    expect(await screen.findByText('Sent while offline')).toBeInTheDocument();
    expect(screen.getAllByText('Before disconnect')).toHaveLength(1);
  });

  it('updates threads, unreadCounts, and toastMessage on global_new_message outside active thread and dedupes duplicates', async () => {
    let notifState;
    const Probe = () => {
      notifState = useNotifications();
      return null;
    };

    chatService.getThreads.mockResolvedValue({
      data: [
        {
          matchId: 'thread-top',
          partner: { uid: 'u-top', name: 'Top Partner' },
          lastMessage: 'Latest',
          lastMessageTime: 2000,
          lastMessageSender: 'u-top',
          unread: false,
        },
        {
          matchId: 'thread-old',
          partner: { uid: PARTNER.uid, name: PARTNER.name },
          lastMessage: 'Older',
          lastMessageTime: 1000,
          lastMessageSender: PARTNER.uid,
          unread: false,
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/chat']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers.global_new_message).toBeDefined();
      expect(notifState.threads).toHaveLength(2);
    });

    act(() => {
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-old',
        messageId: 'gnm-msg-1',
        senderUid: PARTNER.uid,
        senderName: PARTNER.name,
        text: 'New ping from partner',
        timestamp: 5000,
      });
    });

    expect(notifState.threads[0].matchId).toBe('thread-old');
    expect(notifState.threads[0].lastMessage).toBe('New ping from partner');
    expect(notifState.threads[0].lastMessageTime).toBe(5000);
    expect(notifState.threads[0].unread).toBe(true);
    expect(notifState.unreadCounts['thread-old']).toBe(1);
    expect(notifState.toastMessage?.text).toBe('New ping from partner');
    expect(notifState.toastMessage?.senderName).toBe(PARTNER.name);

    // Duplicate delivery across user:<id>/user:<clerkUserId> rooms or chat:message must not double-count.
    act(() => {
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-old',
        messageId: 'gnm-msg-1',
        senderUid: PARTNER.uid,
        senderName: PARTNER.name,
        text: 'New ping from partner',
        timestamp: 5000,
      });
      mockSocketHandlers['chat:message']({
        messageId: 'gnm-msg-1',
        threadId: 'thread-old',
        senderUid: PARTNER.uid,
        senderName: PARTNER.name,
        text: 'New ping from partner',
        createdAt: new Date(5000).toISOString(),
      });
    });

    expect(notifState.unreadCounts['thread-old']).toBe(1);
    expect(notifState.notifications).toHaveLength(1);
  });

  it('inserts an unknown thread automatically when global_new_message or chat:message arrives', async () => {
    let notifState;
    const Probe = () => {
      notifState = useNotifications();
      return null;
    };

    chatService.getThreads.mockResolvedValue({ data: [] });
    chatService.getThreadDetail.mockResolvedValue({
      data: { partner: { uid: PARTNER.uid, name: 'Hydrated Partner', photoUrl: 'https://example.com/p.png' } },
    });

    render(
      <MemoryRouter initialEntries={['/forum']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers.global_new_message).toBeDefined();
    });

    act(() => {
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-brand-new',
        messageId: 'gnm-new-1',
        senderUid: PARTNER.uid,
        senderName: 'New Sender',
        text: 'First message ever',
        timestamp: 9000,
      });
    });

    expect(notifState.threads).toHaveLength(1);
    expect(notifState.threads[0].matchId).toBe('thread-brand-new');
    expect(notifState.threads[0].lastMessage).toBe('First message ever');
    expect(notifState.threads[0].unread).toBe(true);
    expect(notifState.unreadCounts['thread-brand-new']).toBe(1);

    await waitFor(() => {
      expect(notifState.threads[0].partner?.name).toBe('Hydrated Partner');
    });
  });

  it('does not increment unreadCounts or show toast for global_new_message matching active /chat/:matchId with query/slash', async () => {
    let notifState;
    const Probe = () => {
      notifState = useNotifications();
      return null;
    };

    chatService.getThreads.mockResolvedValue({
      data: [{
        matchId: 'thread-1',
        partner: PARTNER,
        lastMessage: 'Old',
        lastMessageTime: 1000,
        lastMessageSender: PARTNER.uid,
        unread: false,
      }],
    });

    render(
      <MemoryRouter initialEntries={['/chat/thread-1/?tab=messages']}>
        <NotificationProvider>
          <Probe />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockSocketHandlers.global_new_message).toBeDefined();
      expect(notifState.threads).toHaveLength(1);
    });

    act(() => {
      mockSocketHandlers.global_new_message({
        type: 'global_new_message',
        matchId: 'thread-1',
        messageId: 'gnm-active-1',
        senderUid: PARTNER.uid,
        senderName: PARTNER.name,
        text: 'While reading thread',
        timestamp: 3000,
      });
    });

    expect(notifState.threads[0].lastMessage).toBe('While reading thread');
    expect(notifState.unreadCounts['thread-1']).toBeUndefined();
    expect(notifState.toastMessage).toBeNull();
  });
});
