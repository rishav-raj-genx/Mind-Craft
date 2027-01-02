import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import FindMate from '../pages/FindMate';
import * as authContext from '../context/AuthContext';
import * as peerHooks from '../hooks/usePeerMatches';
import { matchService } from '../services/matchService';

let lastVoiceOptions = null;
const mockVoiceState = {
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  isListening: false,
  isProcessing: false,
  isModelDownloading: false,
  downloadProgress: 0,
  isModelCached: false,
  engine: 'tinyasr',
  transcript: '',
  error: '',
  notice: '',
  clearMessages: vi.fn(),
};

vi.mock('react-force-graph-2d', () => ({
  default: () => <div data-testid="force-graph-2d" />,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../hooks/usePeerMatches', () => ({
  usePeerMatches: vi.fn(),
  useFollowing: vi.fn(),
  useMetadataOptions: vi.fn(),
  useSearchUsers: vi.fn(),
  useFollowUser: vi.fn(),
}));

vi.mock('../services/chatService', () => ({
  chatService: {
    getOrCreateThread: vi.fn(),
  },
}));

vi.mock('../hooks/useVoiceInput', () => ({
  useVoiceInput: (options) => {
    lastVoiceOptions = options;
    return mockVoiceState;
  },
}));

vi.mock('../services/matchService', () => ({
  matchService: {
    getMatches: vi.fn(),
    sendRequest: vi.fn(),
    searchByIntent: vi.fn(),
  },
}));

const mockCurrentUser = {
  uid: 'current-user-uid',
  name: 'Current User',
  email: 'current@example.com',
};

const mockMatches = [
  {
    uid: 'mate-1',
    name: 'Siddharth Rao',
    college: 'IIT Madras',
    department: 'Computer Science',
    year: '3rd Year',
    averageRating: 4.8,
    teaches: ['Data Structures', 'Algorithms', 'Python'],
    sharedSkills: ['Data Structures'],
    photoUrl: '',
    activityScore: 92,
  },
  {
    uid: 'mate-2',
    name: 'Ananya Sharma',
    college: 'BITS Pilani',
    department: 'Electrical Engineering',
    year: '4th Year',
    averageRating: 4.9,
    teaches: ['Calculus', 'Linear Algebra'],
    sharedSkills: ['Calculus'],
    photoUrl: '',
    activityScore: 88,
  },
];

describe('FindMate Component', () => {
  let mockFollowMutateAsync;

  beforeEach(() => {
    vi.clearAllMocks();

    mockFollowMutateAsync = vi.fn().mockResolvedValue({});

    authContext.useAuth.mockReturnValue({
      currentUser: mockCurrentUser,
      user: mockCurrentUser,
    });

    peerHooks.usePeerMatches.mockReturnValue({
      data: { data: mockMatches },
      isLoading: false,
      isError: false,
    });

    peerHooks.useFollowing.mockReturnValue({
      data: { data: [] },
      isLoading: false,
    });

    peerHooks.useMetadataOptions.mockReturnValue({
      data: {
        colleges: ['IIT Madras', 'BITS Pilani'],
        departments: ['Computer Science', 'Electrical Engineering'],
        skills: ['Data Structures', 'Calculus'],
      },
      isLoading: false,
    });

    peerHooks.useSearchUsers.mockImplementation((query) => {
      if (query && query.toLowerCase().includes('calculus')) {
        return {
          data: { data: [mockMatches[1]] },
          isLoading: false,
        };
      }
      return {
        data: { data: [] },
        isLoading: false,
      };
    });

    peerHooks.useFollowUser.mockReturnValue({
      mutateAsync: mockFollowMutateAsync,
      isPending: false,
    });
  });

  const renderComponent = () =>
    render(
      <MemoryRouter>
        <FindMate />
      </MemoryRouter>,
    );

  it('renders peer match cards with user details, rating, and skills', () => {
    renderComponent();

    // Verify main header
    expect(screen.getByRole('heading', { level: 1, name: /find a mate/i })).toBeInTheDocument();
    expect(screen.getByText(/discover peers who can help you grow/i)).toBeInTheDocument();

    // Verify peer names render
    expect(screen.getByText('Siddharth Rao')).toBeInTheDocument();
    expect(screen.getByText('Ananya Sharma')).toBeInTheDocument();

    // Verify colleges / departments render
    expect(screen.getByText(/IIT Madras/i)).toBeInTheDocument();
    expect(screen.getByText(/BITS Pilani/i)).toBeInTheDocument();

    // Verify ratings render
    expect(screen.getByText('4.8')).toBeInTheDocument();
    expect(screen.getByText('4.9')).toBeInTheDocument();

    // Verify skill tags render
    expect(screen.getByText('Data Structures')).toBeInTheDocument();
    expect(screen.getByText('Calculus')).toBeInTheDocument();

    // Verify follow buttons render
    const followButtons = screen.getAllByRole('button', { name: /^follow$/i });
    expect(followButtons.length).toBeGreaterThanOrEqual(2);
  });

  it('handles search input text and filters peer matches', async () => {
    renderComponent();

    const searchInput = screen.getByPlaceholderText(/search by voice, topic, name, college, or department\.\.\./i);
    expect(searchInput).toBeInTheDocument();

    // Type "Calculus" and submit form
    fireEvent.change(searchInput, { target: { value: 'Calculus' } });
    expect(searchInput.value).toBe('Calculus');

    fireEvent.submit(searchInput.closest('form'));

    // Should query useSearchUsers with "Calculus"
    await waitFor(() => {
      expect(peerHooks.useSearchUsers).toHaveBeenCalledWith('Calculus');
    });

    // Should display matching searched peer
    await waitFor(() => {
      expect(screen.getByText('Ananya Sharma')).toBeInTheDocument();
    });
  });

  it('shows inline status feedback instead of window.alert when following a peer', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    renderComponent();

    fireEvent.click(screen.getAllByRole('button', { name: /^follow$/i })[0]);

    await waitFor(() => {
      expect(mockFollowMutateAsync).toHaveBeenCalledWith('mate-1');
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Successfully followed user!');
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('clears stale voice search results when applying filters and keeps transcript editable', async () => {
    matchService.searchByIntent.mockResolvedValue({
      data: {
        transcript: 'graphs',
        detectedSkill: 'Graphs',
        matches: [{ uid: 'voice-mate', name: 'Vikram Voice', college: 'IIT Madras', teaches: ['Graphs'] }],
      },
    });

    renderComponent();
    expect(lastVoiceOptions).toBeTruthy();
    await waitFor(() => {
      lastVoiceOptions.onTranscript('graphs');
    });

    expect(matchService.searchByIntent).toHaveBeenCalledWith('graphs');
    expect(await screen.findByText('Vikram Voice')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/search by voice/i)).toHaveValue('graphs');

    fireEvent.click(screen.getByRole('button', { name: /show filters/i }));
    fireEvent.click(screen.getByRole('button', { name: /apply filters/i }));

    await waitFor(() => expect(screen.queryByText('Vikram Voice')).not.toBeInTheDocument());
    expect(screen.getByText('Siddharth Rao')).toBeInTheDocument();
  });

  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return { promise, resolve, reject };
  };

  const emitVoiceSearch = async (transcript = 'graphs', expectedCalls = 1) => {
    await act(async () => {
      // Do not await the intent request: the test controls its completion.
      void lastVoiceOptions.onTranscript(transcript);
    });
    expect(matchService.searchByIntent).toHaveBeenCalledTimes(expectedCalls);
    expect(matchService.searchByIntent).toHaveBeenLastCalledWith(transcript);
  };

  const voiceReply = (transcript = 'graphs', name = 'Late Voice Result') => ({
    data: {
      transcript,
      detectedSkill: 'Graphs',
      matches: [{ uid: `voice-${name}`, name, college: 'IIT Madras', teaches: ['Graphs'] }],
    },
  });

  const expectNoLateVoice = () => {
    expect(screen.queryByText('Late Voice Result')).not.toBeInTheDocument();
    expect(screen.queryByText('Detected: Graphs')).not.toBeInTheDocument();
  };

  it('keeps a newer typed search when an older voice response finishes', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    renderComponent();
    await emitVoiceSearch();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Calculus' } });
    await act(async () => pending.resolve(voiceReply()));
    expect(input).toHaveValue('Calculus');
    expectNoLateVoice();
    await waitFor(() => expect(peerHooks.useSearchUsers).toHaveBeenCalledWith('Calculus'));
    expect(await screen.findByText('Ananya Sharma')).toBeInTheDocument();
  });

  it('ignores a late voice response when its transcript is explicitly submitted as text', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    renderComponent();
    await emitVoiceSearch('Calculus');
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('Calculus');
    fireEvent.submit(input.closest('form'));
    await act(async () => pending.resolve(voiceReply()));
    expect(input).toHaveValue('Calculus');
    expectNoLateVoice();
    await waitFor(() => expect(peerHooks.useSearchUsers).toHaveBeenCalledWith('Calculus'));
  });

  it.each(['Apply Filters', 'Clear All'])('ignores a late voice result after %s', async (action) => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    renderComponent();
    await emitVoiceSearch();
    fireEvent.click(screen.getByRole('button', { name: /show filters/i }));
    fireEvent.change(screen.getByLabelText('College'), { target: { value: 'BITS Pilani' } });
    fireEvent.click(screen.getByRole('button', { name: action }));
    await act(async () => pending.resolve(voiceReply()));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expectNoLateVoice();
    expect(screen.getByText('Ananya Sharma')).toBeInTheDocument();
  });

  it('stops showing the voice loading state immediately when text search takes over', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    renderComponent();
    await emitVoiceSearch();
    expect(screen.getByText('Finding the perfect matches...')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Calculus' } });
    expect(screen.queryByText('Finding the perfect matches...')).not.toBeInTheDocument();
    await act(async () => pending.resolve(voiceReply()));
  });

  it('does not show a stale voice error after a newer search', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderComponent();
      await emitVoiceSearch();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Calculus' } });
      const error = new Error('old request failed');
      await act(async () => pending.reject(error));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalledWith('Voice intent search failed:', error);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('does not consume a completed voice response after unmount', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    const getData = vi.fn(() => voiceReply().data);
    const { unmount } = renderComponent();
    await emitVoiceSearch();
    unmount();
    await act(async () => pending.resolve(Object.defineProperty({}, 'data', { get: getData })));
    expect(getData).not.toHaveBeenCalled();
  });

  it('discards a rejected voice search after unmount without logging it', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { unmount } = renderComponent();
      await emitVoiceSearch();
      unmount();
      const error = new Error('request failed after unmount');
      await act(async () => pending.reject(error));
      expect(errorSpy).not.toHaveBeenCalledWith('Voice intent search failed:', error);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('still reports an error from the current voice search', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderComponent();
      await emitVoiceSearch();
      await act(async () => pending.reject(new Error('current search failed')));
      expect(screen.getByRole('alert')).toHaveTextContent('Voice search failed. Please edit the query or try text search.');
      expect(screen.queryByText('Finding the perfect matches...')).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('ignores a late voice response after an active filter chip is removed', async () => {
    const pending = deferred();
    matchService.searchByIntent.mockReturnValueOnce(pending.promise);
    renderComponent();
    fireEvent.click(screen.getByRole('button', { name: /show filters/i }));
    fireEvent.change(screen.getByLabelText('College'), { target: { value: 'BITS Pilani' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Filters' }));
    await emitVoiceSearch();
    const chip = screen.getAllByText('BITS Pilani').find((element) => element.querySelector('svg.lucide-x'));
    expect(chip).toBeDefined();
    fireEvent.click(chip.querySelector('svg.lucide-x'));
    await act(async () => pending.resolve(voiceReply()));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expectNoLateVoice();
    expect(screen.getByText('Siddharth Rao')).toBeInTheDocument();
  });

  it('does not let an older voice request hide a newer request loading state', async () => {
    const first = deferred();
    const second = deferred();
    matchService.searchByIntent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderComponent();
    await emitVoiceSearch('graphs');
    await emitVoiceSearch('new request', 2);
    await act(async () => first.resolve(voiceReply()));
    expect(screen.getByText('Finding the perfect matches...')).toBeInTheDocument();
    expectNoLateVoice();
    await act(async () => second.resolve(voiceReply('new request', 'Current Voice Result')));
    expect(await screen.findByText('Current Voice Result')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('new request');
  });

  it('loads additional match pages when hasMore is true', async () => {
    peerHooks.usePeerMatches.mockReturnValue({
      data: { data: mockMatches, offset: 0, limit: 2, hasMore: true },
      isLoading: false,
      isError: false,
    });
    matchService.getMatches.mockResolvedValue({
      data: [mockMatches[0], { uid: 'mate-3', name: 'Kabir Mehta', college: 'NIT Surathkal', teaches: ['OS'] }],
      offset: 2,
      limit: 2,
      hasMore: false,
    });

    renderComponent();
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    await waitFor(() => expect(matchService.getMatches).toHaveBeenCalledWith(
      'current-user-uid',
      expect.objectContaining({ offset: 2 }),
    ));
    expect(await screen.findByText('Kabir Mehta')).toBeInTheDocument();
    expect(screen.getAllByText('Siddharth Rao')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });

  it('closes the Why matched modal on Escape and locks body scroll while open', async () => {
    renderComponent();

    fireEvent.click(screen.getAllByRole('button', { name: /why matched\?/i })[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close compatibility graph' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.style.overflow).toBe('');
  });

  it('closes the Why matched modal on backdrop click but not on dialog content click', async () => {
    renderComponent();

    fireEvent.click(screen.getAllByRole('button', { name: /why matched\?/i })[0]);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(dialog.parentElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.style.overflow).toBe('');
  });

  it('exposes aria-pressed on filter toggles and labels the college select', () => {
    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: /show filters/i }));

    expect(screen.getByLabelText('College')).toBeInTheDocument();
    expect(screen.getByLabelText('Department')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Any', pressed: true })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '4', pressed: false })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '5', pressed: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Relevance', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Highest Rating', pressed: false })).toBeInTheDocument();
  });

  it('renders a skeleton card grid while matches are loading', () => {
    peerHooks.usePeerMatches.mockReturnValue({
      data: { matches: [], total: 0, hasMore: false },
      isLoading: true,
      isError: false,
    });

    renderComponent();

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent(/finding the perfect matches/i);
    expect(status.querySelectorAll('.animate-pulse')).toHaveLength(4);
  });
});
