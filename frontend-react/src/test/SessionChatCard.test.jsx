import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SessionChatCard from '../components/SessionChatCard';
import Chat from '../pages/Chat';
import { NotificationProvider } from '../context/NotificationContext';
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
  off: vi.fn(),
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
    book: vi.fn(),
    acceptSession: vi.fn(),
    rejectSession: vi.fn(),
    reschedule: vi.fn(),
    cancel: vi.fn(),
    complete: vi.fn(),
    exportToCalendar: vi.fn(),
    rate: vi.fn(),
  },
}));

vi.mock('../components/RatingModal', () => ({
  default: ({ isOpen, sessionId }) =>
    isOpen ? <div data-testid="rating-modal">{`rating:${sessionId}`}</div> : null,
}));

const TEACHER = { uid: 'clerk-teacher', id: 'uuid-teacher', name: 'Tutor One' };
const LEARNER = { uid: 'clerk-learner', id: 'uuid-learner', name: 'Learner One' };

const baseMetadata = {
  sessionId: 'sess-100',
  matchId: 'thread-1',
  teacherId: TEACHER.id,
  learnerId: LEARNER.id,
  teacherUid: TEACHER.uid,
  learnerUid: LEARNER.uid,
  teacherName: TEACHER.name,
  learnerName: LEARNER.name,
  skill: 'System Design',
  scheduledAt: Date.now() + 24 * 60 * 60 * 1000,
  duration: 60,
  mode: 'Online',
  meetLink: '',
  status: 'PENDING',
  learnerRated: false,
  teacherRated: false,
};

describe('SessionChatCard component', () => {
  it('shows Accept and Decline for teacher on PENDING session and triggers handlers', () => {
    const onAccept = vi.fn();
    const onReject = vi.fn();

    render(
      <SessionChatCard
        message={{ messageId: 'm1', messageType: 'SESSION_CARD', metadata: baseMetadata }}
        currentUser={TEACHER}
        onAccept={onAccept}
        onReject={onReject}
      />,
    );

    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('System Design')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Accept/i }));
    fireEvent.click(screen.getByRole('button', { name: /Decline/i }));

    expect(onAccept).toHaveBeenCalledWith('sess-100');
    expect(onReject).toHaveBeenCalledWith('sess-100');
  });

  it('hides Accept/Decline for learner on PENDING session and shows awaiting status', () => {
    render(
      <SessionChatCard
        message={{ messageId: 'm1', messageType: 'SESSION_CARD', metadata: baseMetadata }}
        currentUser={LEARNER}
      />,
    );

    expect(screen.queryByRole('button', { name: /Accept/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Decline/i })).not.toBeInTheDocument();
    expect(screen.getByText('Awaiting tutor response')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reschedule/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
  });

  it('renders safe Join Meet link and UPCOMING controls only for accepted Online sessions', () => {
    render(
      <SessionChatCard
        message={{
          messageId: 'm1',
          messageType: 'SESSION_CARD',
          metadata: {
            ...baseMetadata,
            status: 'UPCOMING',
            meetLink: 'https://meet.jit.si/MindCraft-1234567890abcdef1234567890abcdef',
          },
        }}
        currentUser={LEARNER}
      />,
    );

    const join = screen.getByRole('link', { name: /Join Meet/i });
    expect(join).toHaveAttribute('href', 'https://meet.jit.si/MindCraft-1234567890abcdef1234567890abcdef');
    expect(screen.getByRole('button', { name: /Add to Calendar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reschedule/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Complete/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
  });

  it('omits Join Meet for unsafe URLs and In-Person sessions', () => {
    const { rerender } = render(
      <SessionChatCard
        message={{
          messageId: 'm1',
          messageType: 'SESSION_CARD',
          metadata: { ...baseMetadata, status: 'UPCOMING', meetLink: 'javascript:alert(1)' },
        }}
        currentUser={LEARNER}
      />,
    );
    expect(screen.queryByRole('link', { name: /Join Meet/i })).not.toBeInTheDocument();

    rerender(
      <SessionChatCard
        message={{
          messageId: 'm1',
          messageType: 'SESSION_CARD',
          metadata: {
            ...baseMetadata,
            status: 'UPCOMING',
            mode: 'In-Person',
            meetLink: 'https://meet.jit.si/MindCraft-1234567890abcdef1234567890abcdef',
          },
        }}
        currentUser={LEARNER}
      />,
    );
    expect(screen.queryByRole('link', { name: /Join Meet/i })).not.toBeInTheDocument();
  });

  it('shows Rate Session on COMPLETED until the current user rates it', () => {
    const onRate = vi.fn();
    const { rerender } = render(
      <SessionChatCard
        message={{
          messageId: 'm1',
          messageType: 'SESSION_CARD',
          metadata: { ...baseMetadata, status: 'COMPLETED', learnerRated: false, teacherRated: false },
        }}
        currentUser={LEARNER}
        onRate={onRate}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Rate Session/i }));
    expect(onRate).toHaveBeenCalledWith('sess-100');

    rerender(
      <SessionChatCard
        message={{
          messageId: 'm1',
          messageType: 'SESSION_CARD',
          metadata: { ...baseMetadata, status: 'COMPLETED', learnerRated: true, teacherRated: false },
        }}
        currentUser={LEARNER}
        onRate={onRate}
      />,
    );
    expect(screen.queryByRole('button', { name: /Rate Session/i })).not.toBeInTheDocument();
    expect(screen.getByText('Rated')).toBeInTheDocument();
  });
});

describe('Chat real-time SESSION_CARD integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    Object.keys(mockSocketHandlers).forEach((k) => delete mockSocketHandlers[k]);
    mockSocketInstance.connected = true;
    Element.prototype.scrollTo = vi.fn();

    authContext.useAuth.mockReturnValue({
      currentUser: TEACHER,
      getToken: vi.fn().mockResolvedValue('tok'),
      isRegistered: true,
      needsOnboarding: false,
    });
    appContext.useAppContext.mockReturnValue({
      globalData: { topMates: [], followedUsers: [] },
    });
    chatService.getThreads.mockResolvedValue({ data: [] });
    chatService.getHistory.mockResolvedValue({ data: [] });
    chatService.getThreadDetail.mockResolvedValue({ data: { partner: LEARNER } });
    chatService.markRead.mockResolvedValue({ success: true });
    sessionService.getSessions.mockResolvedValue({ data: [] });
    sessionService.acceptSession.mockResolvedValue({ success: true });
  });

  function renderChat() {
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

  it('appends new SESSION_CARD on chat:message, updates it in place on session:updated, and avoids duplicate banners', async () => {
    sessionService.getSessions.mockResolvedValue({
      data: [{
        sessionId: 'sess-100',
        matchId: 'thread-1',
        teacherUid: TEACHER.uid,
        learnerUid: LEARNER.uid,
        skill: 'System Design',
        status: 'PENDING',
        mode: 'Online',
        scheduledAt: baseMetadata.scheduledAt,
      }],
    });

    renderChat();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
      expect(mockSocketHandlers['session:updated']).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: 'text-before',
        threadId: 'thread-1',
        senderId: LEARNER.id,
        senderUid: LEARNER.uid,
        senderName: LEARNER.name,
        text: 'Can we meet tomorrow?',
        messageType: 'TEXT',
        createdAt: new Date().toISOString(),
      });
      mockSocketHandlers['chat:message']({
        messageId: 'card-msg-100',
        clientMessageId: 'session-card-sess-100',
        threadId: 'thread-1',
        senderId: LEARNER.id,
        senderUid: LEARNER.uid,
        senderName: LEARNER.name,
        text: 'Session request: System Design',
        messageType: 'SESSION_CARD',
        sessionId: 'sess-100',
        metadata: baseMetadata,
        createdAt: new Date().toISOString(),
      });
    });

    expect(await screen.findByText('Can we meet tomorrow?')).toBeInTheDocument();
    expect(screen.getAllByTestId('session-chat-card')).toHaveLength(1);
    expect(screen.queryByText('Pending Approval')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Accept/i }));
    await waitFor(() => {
      expect(sessionService.acceptSession).toHaveBeenCalledWith('sess-100');
    });

    // Simulate server session:updated broadcast -> UPCOMING
    act(() => {
      mockSocketHandlers['session:updated']({
        threadId: 'thread-1',
        matchId: 'thread-1',
        messageId: 'card-msg-100',
        sessionId: 'sess-100',
        eventType: 'accept',
        status: 'UPCOMING',
        text: 'Session accepted: System Design',
        metadata: {
          ...baseMetadata,
          status: 'UPCOMING',
          meetLink: 'https://meet.jit.si/MindCraft-abcdefabcdefabcdefabcdefabcdefab',
        },
        updatedAt: new Date().toISOString(),
      });
    });

    expect(screen.getAllByTestId('session-chat-card')).toHaveLength(1);
    expect(screen.getByTestId('session-chat-card')).toHaveAttribute('data-session-status', 'UPCOMING');
    expect(screen.getByRole('link', { name: /Join Meet/i })).toHaveAttribute(
      'href',
      'https://meet.jit.si/MindCraft-abcdefabcdefabcdefabcdefabcdefab',
    );

    // Simulate server session:updated broadcast -> COMPLETED
    act(() => {
      mockSocketHandlers['session:updated']({
        threadId: 'thread-1',
        matchId: 'thread-1',
        messageId: 'card-msg-100',
        sessionId: 'sess-100',
        eventType: 'complete',
        status: 'COMPLETED',
        text: 'Session completed: System Design',
        metadata: {
          ...baseMetadata,
          status: 'COMPLETED',
          meetLink: '',
        },
        updatedAt: new Date().toISOString(),
      });
    });

    expect(screen.getAllByTestId('session-chat-card')).toHaveLength(1);
    expect(screen.getByTestId('session-chat-card')).toHaveAttribute('data-session-status', 'COMPLETED');
    expect(screen.queryByRole('link', { name: /Join Meet/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Rate Session/i }));
    expect(screen.getByTestId('rating-modal')).toHaveTextContent('rating:sess-100');
  });

  it('updates SESSION_CARD immediately on HTTP accept/complete even without a socket session:updated echo', async () => {
    sessionService.acceptSession.mockResolvedValue({
      success: true,
      meetLink: 'https://meet.jit.si/MindCraft-11111111111111111111111111111111',
    });
    sessionService.complete.mockResolvedValue({ success: true });

    renderChat();

    await waitFor(() => {
      expect(mockSocketHandlers['chat:message']).toBeDefined();
    });

    act(() => {
      mockSocketHandlers['chat:message']({
        messageId: 'card-msg-fallback',
        clientMessageId: 'session-card-sess-fallback',
        threadId: 'thread-1',
        senderId: LEARNER.id,
        senderUid: LEARNER.uid,
        senderName: LEARNER.name,
        text: 'Session request: System Design',
        messageType: 'SESSION_CARD',
        sessionId: 'sess-fallback',
        metadata: { ...baseMetadata, sessionId: 'sess-fallback' },
        createdAt: new Date().toISOString(),
      });
    });

    fireEvent.click(await screen.findByRole('button', { name: /Accept/i }));

    await waitFor(() => {
      expect(screen.getByTestId('session-chat-card')).toHaveAttribute('data-session-status', 'UPCOMING');
    });
    expect(screen.getByRole('link', { name: /Join Meet/i })).toHaveAttribute(
      'href',
      'https://meet.jit.si/MindCraft-11111111111111111111111111111111',
    );

    fireEvent.click(screen.getByRole('button', { name: /Complete/i }));

    await waitFor(() => {
      expect(screen.getByTestId('session-chat-card')).toHaveAttribute('data-session-status', 'COMPLETED');
    });
    expect(screen.queryByRole('link', { name: /Join Meet/i })).not.toBeInTheDocument();
  });
});
