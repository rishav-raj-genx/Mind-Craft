import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import SessionsDetail from '../pages/SessionsDetail';
import { sessionService } from '../services/sessionService';
import * as authContext from '../context/AuthContext';

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../services/sessionService', () => ({
  sessionService: {
    getSessions: vi.fn(),
    exportToCalendar: vi.fn(),
    complete: vi.fn(),
    cancel: vi.fn(),
    acceptSession: vi.fn(),
    rejectSession: vi.fn(),
    reschedule: vi.fn(),
    rate: vi.fn(),
  },
}));

describe('Gate #7: SessionsDetail Add to Google Calendar button', () => {
  const mockUser = {
    uid: 'user-learner-1',
    id: 'user-learner-1',
    name: 'Learner One',
    email: 'learner@example.com',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    authContext.useAuth.mockReturnValue({ currentUser: mockUser });
    sessionService.getSessions.mockResolvedValue({
      success: true,
      data: [
        {
          sessionId: 'sess-cal-123',
          teacherUid: 'user-teacher-1',
          learnerUid: 'user-learner-1',
          peerName: 'Dr. Turing',
          skill: 'Graph Algorithms',
          status: 'UPCOMING',
          mode: 'Online',
          scheduledAt: Date.now() + 86400000,
          duration: 60,
        },
      ],
    });
  });

  it('opens the returned Google Calendar template URL without throwing', async () => {
    const calendarUrl =
      'https://calendar.google.com/calendar/render?action=TEMPLATE&text=MindCraft+Session%3A+Graph+Algorithms&dates=20261201T100000Z%2F20261201T110000Z&location=https%3A%2F%2Fmeet.jit.si%2FMindCraft-sess-cal-123';
    sessionService.exportToCalendar.mockResolvedValue({
      success: true,
      data: {
        htmlLink: calendarUrl,
        meetLink: 'https://meet.jit.si/MindCraft-sess-cal-123',
      },
    });

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    const addButton = await screen.findByRole('button', { name: /Add to Calendar/i });
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(sessionService.exportToCalendar).toHaveBeenCalledWith('sess-cal-123');
      expect(openSpy).toHaveBeenCalledWith(calendarUrl, '_blank', 'noopener,noreferrer');
    });

    openSpy.mockRestore();
  });

  it('shows Pending tab and lets teachers accept or decline pending sessions', async () => {
    const teacherUser = {
      uid: 'user-teacher-1',
      id: 'user-teacher-1',
      name: 'Teacher One',
      email: 'teacher@example.com',
    };
    const pendingSession = {
      sessionId: 'sess-pend-1',
      teacherUid: 'user-teacher-1',
      learnerUid: 'user-learner-1',
      peerName: 'Learner One',
      skill: 'Dynamic Programming',
      status: 'PENDING',
      mode: 'Online',
      scheduledAt: Date.now() + 86400000,
      duration: 60,
    };

    authContext.useAuth.mockReturnValue({ currentUser: teacherUser });
    sessionService.getSessions.mockImplementation(async (_uid, status) => ({
      success: true,
      data: status === 'pending'
        ? [pendingSession, { ...pendingSession, sessionId: 'sess-pend-2', skill: 'Trie Structures' }]
        : [pendingSession],
    }));
    sessionService.acceptSession.mockResolvedValue({
      success: true,
      meetLink: 'https://meet.jit.si/MindCraft-sess-pend-1',
    });
    sessionService.rejectSession.mockResolvedValue({ success: true });

    render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    const pendingTab = await screen.findByRole('button', { name: 'pending' });
    fireEvent.click(pendingTab);

    await waitFor(() => {
      expect(sessionService.getSessions).toHaveBeenCalledWith('user-teacher-1', 'pending');
    });
    expect(await screen.findByText(/Dynamic Programming/)).toBeInTheDocument();
    expect(screen.getByText(/Trie Structures/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    await waitFor(() => {
      expect(sessionService.acceptSession).toHaveBeenCalledWith('sess-pend-1');
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => {
      expect(sessionService.rejectSession).toHaveBeenCalledWith('sess-pend-2');
    });
  });

  it('lets learners cancel pending sessions and participants complete or cancel upcoming sessions', async () => {
    const futureTime = Date.now() + 86400000;
    const pendingLearnerSession = {
      sessionId: 'sess-pend-learner',
      teacherUid: 'user-teacher-1',
      learnerUid: 'user-learner-1',
      skill: 'OS Scheduling',
      status: 'PENDING',
      mode: 'Online',
      scheduledAt: futureTime,
      duration: 60,
    };
    const upcomingSession = {
      sessionId: 'sess-up-1',
      teacherUid: 'user-teacher-1',
      learnerUid: 'user-learner-1',
      skill: 'Database Indexing',
      status: 'UPCOMING',
      mode: 'Online',
      scheduledAt: futureTime,
      duration: 60,
    };

    sessionService.getSessions.mockResolvedValue({
      success: true,
      data: [pendingLearnerSession, upcomingSession],
    });
    sessionService.cancel.mockResolvedValue({ success: true });
    sessionService.complete.mockResolvedValue({ success: true });

    render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/OS Scheduling/)).toBeInTheDocument();
    expect(screen.getByText(/Database Indexing/)).toBeInTheDocument();

    // Learner sees Cancel on pending (no Accept/Decline)
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decline' })).not.toBeInTheDocument();

    const cancelButtons = screen.getAllByRole('button', { name: 'Cancel' });
    expect(cancelButtons).toHaveLength(2);
    fireEvent.click(cancelButtons[0]);
    await waitFor(() => {
      expect(sessionService.cancel).toHaveBeenCalledWith('sess-pend-learner');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Mark Complete' }));
    await waitFor(() => {
      expect(sessionService.complete).toHaveBeenCalledWith('sess-up-1');
    });
  });

  it('opens local-timezone RescheduleModal with duration selector without calling window.prompt', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => null);
    const futureDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    futureDate.setSeconds(0, 0);
    const futureMs = futureDate.getTime();

    sessionService.getSessions.mockResolvedValue({
      success: true,
      data: [{
        sessionId: 'sess-resch-1',
        teacherUid: 'user-teacher-1',
        learnerUid: 'user-learner-1',
        skill: 'System Design',
        status: 'UPCOMING',
        mode: 'Online',
        scheduledAt: futureMs,
        duration: 60,
      }],
    });
    sessionService.reschedule.mockResolvedValue({
      success: true,
      data: {
        sessionId: 'sess-resch-1',
        teacherUid: 'user-teacher-1',
        learnerUid: 'user-learner-1',
        skill: 'System Design',
        status: 'UPCOMING',
        mode: 'Online',
        scheduledAt: futureMs,
        duration: 90,
      },
    });

    render(
      <MemoryRouter>
        <SessionsDetail />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }));
    expect(promptSpy).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    const durationSelect = screen.getByLabelText('Duration (mins)');
    fireEvent.change(durationSelect, { target: { value: '90' } });

    // Save without changing date: exact UTC epoch ms is preserved without timezone shift
    fireEvent.click(screen.getByRole('button', { name: 'Save New Time' }));
    await waitFor(() => {
      expect(sessionService.reschedule).toHaveBeenCalledWith('sess-resch-1', futureMs, 90);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    promptSpy.mockRestore();
  });
});
