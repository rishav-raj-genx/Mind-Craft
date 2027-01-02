import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import DoubtForum from '../pages/DoubtForum';
import * as doubtHooks from '../hooks/useDoubtForum';
import * as authContext from '../context/AuthContext';
import * as notifContext from '../context/NotificationContext';
import { voiceService } from '../services/voiceService';

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../context/NotificationContext', () => ({
  useNotifications: vi.fn(),
}));

vi.mock('../hooks/useDoubtForum', () => ({
  useDoubts: vi.fn(),
  useDoubt: vi.fn(() => ({ data: undefined })),
  useCreateDoubt: vi.fn(),
  useAddAnswer: vi.fn(),
  useResolveDoubt: vi.fn(),
  useToggleDoubtUpvote: vi.fn(),
  useAcceptAnswer: vi.fn(),
}));

vi.mock('../services/voiceService', () => ({
  voiceService: {
    search: vi.fn(),
  },
}));

const mockUser = {
  uid: 'user-caller-123',
  id: 'user-caller-123',
  name: 'Test Student',
  email: 'student@example.com',
};

const mockDoubts = [
  {
    id: 'doubt-1',
    title: 'How does Dijkstra algorithm handle negative edge weights?',
    content: 'Need help understanding why priority queue Dijkstra fails with negative edges.',
    tag: '#DSA',
    createdAt: Date.now() - 3600000,
    author: {
      id: 'author-1',
      name: 'Alice Turing',
      clerkUserId: 'clerk-alice',
      photoUrl: '',
    },
    upvotes: 5,
    hasUpvoted: false,
    answers: [],
    status: 'OPEN',
    images: [],
  },
  {
    id: 'doubt-2',
    title: 'Intuition behind Matrix Eigenvectors',
    content: 'Can someone explain the geometric interpretation of characteristic polynomials?',
    tag: '#Math',
    createdAt: Date.now() - 7200000,
    author: {
      id: 'author-2',
      name: 'Bob Gauss',
      clerkUserId: 'clerk-bob',
      photoUrl: '',
    },
    upvotes: 3,
    hasUpvoted: true,
    answers: [],
    status: 'OPEN',
    images: [],
  },
];

describe('DoubtForum Component', () => {
  let mockCreateDoubtMutateAsync;

  beforeEach(() => {
    vi.clearAllMocks();

    authContext.useAuth.mockReturnValue({
      currentUser: mockUser,
      markForumVisited: vi.fn(),
    });

    notifContext.useNotifications.mockReturnValue({
      addNotification: vi.fn(),
    });

    mockCreateDoubtMutateAsync = vi.fn().mockResolvedValue({ id: 'doubt-new-1' });

    doubtHooks.useDoubts.mockImplementation((filter) => {
      if (filter === '#DSA') {
        return {
          data: { data: [mockDoubts[0]] },
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        };
      }
      return {
        data: { data: mockDoubts },
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      };
    });

    doubtHooks.useCreateDoubt.mockReturnValue({
      mutateAsync: mockCreateDoubtMutateAsync,
      isPending: false,
    });

    doubtHooks.useAddAnswer.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });

    doubtHooks.useResolveDoubt.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });

    doubtHooks.useToggleDoubtUpvote.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });

    doubtHooks.useAcceptAnswer.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });
  });

  const renderComponent = () =>
    render(
      <MemoryRouter>
        <DoubtForum />
      </MemoryRouter>,
    );

  const openAnswerForm = (mutateAsync) => {
    doubtHooks.useAddAnswer.mockReturnValue({ mutateAsync, isPending: false });
    renderComponent();
    fireEvent.click(screen.getAllByRole('button', { name: 'Answer' })[0]);
    return {
      input: screen.getByPlaceholderText('Write your answer...'),
      submit: screen.getByRole('button', { name: 'Post Answer' }),
    };
  };

  it.each(['a', '  abcd  ', 'abc🙂'])('keeps a short answer "%s" without posting', (draft) => {
    const post = vi.fn();
    const { input, submit } = openAnswerForm(post);
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.click(submit);

    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Answer must be at least 5 characters');
    expect(input).toHaveValue(draft);
  });

  it.each([
    [{ response: { data: { error: 'Validation failed', details: [{ message: 'Invalid answer' }] } } }, 'Invalid answer'],
    [{ response: { data: { error: 'Doubt not found' } } }, 'Doubt not found'],
    [new Error('Network Error'), 'Network Error'],
  ])('preserves the draft on failure and clears it after a successful retry (%s)', async (failure, message) => {
    const post = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce({});
    const { input, submit } = openAnswerForm(post);
    const draft = '  hello  ';
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(input).toHaveValue(draft);
    fireEvent.click(submit);
    await waitFor(() => expect(input).toHaveValue(''));
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith({ doubtId: 'doubt-1', content: 'hello' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps edits made while an answer is posting', async () => {
    let finish;
    const post = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const { input, submit } = openAnswerForm(post);
    fireEvent.change(input, { target: { value: 'First answer' } });
    fireEvent.click(submit);
    fireEvent.change(input, { target: { value: 'New draft' } });
    await act(async () => { finish(); });
    expect(input).toHaveValue('New draft');
  });

  it('renders forum header, filter tags, and doubt feed cards', () => {
    renderComponent();

    expect(screen.getByRole('heading', { level: 1, name: /doubt forum/i })).toBeInTheDocument();
    expect(screen.getByText(/ask questions · get answers from peers/i)).toBeInTheDocument();

    // Verify filter tabs render
    expect(screen.getByRole('button', { name: 'All Doubts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'My Doubts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '#DSA' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '#Math' })).toBeInTheDocument();

    // Verify doubt posts render
    expect(
      screen.getByText('How does Dijkstra algorithm handle negative edge weights?'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Intuition behind Matrix Eigenvectors'),
    ).toBeInTheDocument();
  });

  it('switches filter tab and queries filtered doubts', async () => {
    renderComponent();

    const dsaFilterButton = screen.getByRole('button', { name: '#DSA' });
    fireEvent.click(dsaFilterButton);

    await waitFor(() => {
      expect(doubtHooks.useDoubts).toHaveBeenCalledWith('#DSA');
    });
  });

  it('opens ask doubt modal and submits new question successfully', async () => {
    renderComponent();

    // Click FAB to open modal
    const askButton = screen.getByRole('button', { name: /ask a doubt/i });
    fireEvent.click(askButton);

    // Modal should be visible
    expect(screen.getByRole('heading', { level: 2, name: 'Ask a Doubt' })).toBeInTheDocument();

    // Fill title
    const titleInput = screen.getByPlaceholderText(/e\.g\. Confused about Red-Black trees\.\.\./i);
    fireEvent.change(titleInput, { target: { value: 'How does quicksort partition work?' } });

    // Fill content
    const contentTextarea = screen.getByPlaceholderText(/Explain what you're struggling with/i);
    fireEvent.change(contentTextarea, {
      target: { value: 'I want to understand Lomuto vs Hoare partition schemes.' },
    });

    // Select DSA topic
    const dsaTagBtn = document.getElementById('tag-DSA');
    fireEvent.click(dsaTagBtn);

    // Submit form
    const submitBtn = screen.getByRole('button', { name: /post doubt/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockCreateDoubtMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'How does quicksort partition work?',
          content: 'I want to understand Lomuto vs Hoare partition schemes.',
          tag: '#DSA',
        }),
      );
    });

    // Modal should close and success toast appears
    await waitFor(() => {
      expect(screen.getByText(/your doubt was posted!/i)).toBeInTheDocument();
    });
  });

  describe('open answers modal', () => {
    const ownDoubt = { ...mockDoubts[0], authorUid: mockUser.uid, answers: [], answerCount: 0 };
    const answer = { id: 'answer-1', authorUid: 'peer-1', authorName: 'Peer', content: 'Use Bellman-Ford.', createdAt: Date.now() };
    const list = (data) =>
      doubtHooks.useDoubts.mockReturnValue({ data: { data }, isLoading: false, isError: false, refetch: vi.fn() });
    const page = () => (
      <MemoryRouter>
        <DoubtForum />
      </MemoryRouter>
    );

    it('shows a new answer, its acceptance and the AI hint without reopening', () => {
      list([ownDoubt]);
      const { rerender } = render(page());
      fireEvent.click(document.getElementById('view-answers-doubt-1'));
      expect(screen.getByText('0 Answers')).toBeInTheDocument();

      list([{ ...ownDoubt, answers: [answer], answerCount: 1 }]);
      rerender(page());
      expect(screen.getByText('Use Bellman-Ford.')).toBeInTheDocument();
      expect(screen.queryByText('Accepted Solution')).not.toBeInTheDocument();

      list([{ ...ownDoubt, answers: [{ ...answer, isAccepted: true }], aiHint: 'Think about relaxation order.', aiAssistStatus: 'ready' }]);
      rerender(page());
      expect(screen.getByText('Accepted Solution')).toBeInTheDocument();
      expect(screen.getAllByText('Think about relaxation order.').length).toBeGreaterThan(0);
    });

    it('stays open and current when the doubt leaves the list, and keeps the draft', () => {
      list(mockDoubts);
      const { rerender } = render(page());
      fireEvent.click(document.getElementById('answer-doubt-1'));
      const input = screen.getByPlaceholderText('Write your answer...');
      fireEvent.change(input, { target: { value: 'My draft' } });

      list([mockDoubts[1]]);
      rerender(page());
      expect(screen.getByPlaceholderText('Write your answer...')).toHaveValue('My draft');
      expect(doubtHooks.useDoubt).toHaveBeenLastCalledWith('doubt-1', { enabled: true });

      doubtHooks.useDoubt.mockReturnValue({ data: { ...mockDoubts[0], answers: [{ ...answer, isAccepted: true }] } });
      rerender(page());
      expect(screen.getByText('Accepted Solution')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Write your answer...')).toHaveValue('My draft');
      doubtHooks.useDoubt.mockReturnValue({ data: undefined });
    });

    it('keeps the last known answers when the doubt leaves the list and cannot be fetched', () => {
      list([ownDoubt]);
      const { rerender } = render(page());
      fireEvent.click(document.getElementById('view-answers-doubt-1'));
      list([{ ...ownDoubt, answers: [answer], answerCount: 1 }]);
      rerender(page());

      list([mockDoubts[1]]);
      rerender(page());
      expect(screen.getByText('Use Bellman-Ford.')).toBeInTheDocument();
    });
  });

  it('disables only the upvote button for the doubt currently mutating', async () => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    doubtHooks.useToggleDoubtUpvote.mockReturnValue({
      mutateAsync,
      isPending: true,
      variables: 'doubt-1',
    });

    renderComponent();

    const firstUpvote = document.getElementById('upvote-doubt-1');
    const secondUpvote = document.getElementById('upvote-doubt-2');

    expect(firstUpvote).toBeDisabled();
    expect(secondUpvote).toBeEnabled();

    fireEvent.click(firstUpvote);
    expect(mutateAsync).not.toHaveBeenCalled();

    fireEvent.click(secondUpvote);
    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith('doubt-2');
    });
  });

  it('lazy-loads doubt image thumbnails with async decoding', () => {
    doubtHooks.useDoubts.mockReturnValue({
      data: {
        data: [{
          ...mockDoubts[0],
          images: [
            { id: 'img-1', dataUri: 'data:image/webp;base64,AAA' },
            { id: 'img-2', dataUri: 'data:image/webp;base64,BBB' },
          ],
        }],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });

    renderComponent();

    const thumb1 = screen.getByAltText('Doubt attachment 1');
    const thumb2 = screen.getByAltText('Doubt attachment 2');
    expect(thumb1).toHaveAttribute('loading', 'lazy');
    expect(thumb1).toHaveAttribute('decoding', 'async');
    expect(thumb2).toHaveAttribute('loading', 'lazy');
    expect(thumb2).toHaveAttribute('decoding', 'async');
  });

  it('restricts AddDoubtModal image picker to JPEG, PNG, and WebP', () => {
    renderComponent();
    fireEvent.click(screen.getByRole('button', { name: /ask a doubt/i }));

    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    expect(fileInput).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
  });

  it('locks body scroll while ImageSlideshowModal is open and restores previous overflow on close', () => {
    document.body.style.overflow = '';
    doubtHooks.useDoubts.mockReturnValue({
      data: {
        data: [{
          ...mockDoubts[0],
          images: [{ id: 'img-1', dataUri: 'data:image/webp;base64,AAA' }],
        }],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });

    const { unmount } = renderComponent();
    expect(document.body.style.overflow).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'View attachment 1 of 1' }));
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }));
    expect(document.body.style.overflow).toBe('');

    // Reopening over a modal that already locked scroll must keep it locked on close.
    document.body.style.overflow = 'hidden';
    fireEvent.click(screen.getByRole('button', { name: 'View attachment 1 of 1' }));
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }));
    expect(document.body.style.overflow).toBe('hidden');

    document.body.style.overflow = '';
    unmount();
  });

  describe('AddDoubtModal voice dictation', () => {
    const originalMediaRecorder = globalThis.MediaRecorder;
    const originalMediaDevices = navigator.mediaDevices;

    const installVoiceStubs = ({ chunks = [new Blob(['audio'], { type: 'audio/webm' })] } = {}) => {
      const trackStop = vi.fn();
      const getUserMedia = vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: trackStop }],
      });
      let recorderStopCalls = 0;
      let lastRecorder = null;

      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });

      globalThis.MediaRecorder = class {
        static isTypeSupported() { return true; }
        constructor(stream, options) {
          this.stream = stream;
          this.mimeType = options?.mimeType || 'audio/webm';
          this.state = 'inactive';
          lastRecorder = this;
        }
        start() {
          this.state = 'recording';
        }
        stop() {
          recorderStopCalls += 1;
          this.state = 'inactive';
          chunks.forEach((chunk) => this.ondataavailable?.({ data: chunk }));
          this.onstop?.();
        }
      };

      return {
        trackStop,
        getUserMedia,
        getRecorderStopCalls: () => recorderStopCalls,
        getLastRecorder: () => lastRecorder,
      };
    };

    const openAskModal = () => {
      const result = renderComponent();
      fireEvent.click(screen.getByRole('button', { name: /ask a doubt/i }));
      return result;
    };

    afterEach(() => {
      vi.useRealTimers();
      globalThis.MediaRecorder = originalMediaRecorder;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
    });

    it('skips voiceService.search and shows an inline retry hint when audio blob is zero bytes', async () => {
      const { trackStop } = installVoiceStubs({ chunks: [] });
      openAskModal();

      fireEvent.click(screen.getByRole('button', { name: /speak/i }));
      const stopBtn = await screen.findByRole('button', { name: /listening\.\.\. stop/i });
      fireEvent.click(stopBtn);

      await waitFor(() => {
        expect(trackStop).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('status')).toHaveTextContent(/no audio|try speaking again/i);
      });
      expect(voiceService.search).not.toHaveBeenCalled();
    });

    it.each(['', '   \n\t  '])(
      'shows an inline warning when transcript is empty or whitespace (%j)',
      async (transcript) => {
        installVoiceStubs();
        voiceService.search.mockResolvedValue({ data: { transcript } });
        openAskModal();

        fireEvent.click(screen.getByRole('button', { name: /speak/i }));
        const stopBtn = await screen.findByRole('button', { name: /listening\.\.\. stop/i });
        fireEvent.click(stopBtn);

        await waitFor(() => {
          expect(voiceService.search).toHaveBeenCalledTimes(1);
          expect(screen.getByRole('status')).toHaveTextContent(/couldn't hear anything clearly/i);
        });
        expect(screen.getByLabelText(/describe your doubt/i)).toHaveValue('');
      },
    );

    it('defaults language selector to en-IN, exposes all supported languages, and sends selected language', async () => {
      installVoiceStubs();
      voiceService.search.mockResolvedValue({ data: { transcript: '  Red-Black tree rotation  ' } });
      openAskModal();

      const langSelect = screen.getByLabelText(/voice dictation language/i);
      expect(langSelect).toHaveValue('en-IN');

      const options = Array.from(langSelect.querySelectorAll('option')).map((opt) => [
        opt.value,
        opt.textContent,
      ]);
      expect(options).toEqual(expect.arrayContaining([
        ['hi-IN', 'Hindi'],
        ['ta-IN', 'Tamil'],
        ['te-IN', 'Telugu'],
        ['bn-IN', 'Bengali'],
        ['kn-IN', 'Kannada'],
        ['mr-IN', 'Marathi'],
        ['gu-IN', 'Gujarati'],
        ['ml-IN', 'Malayalam'],
        ['pa-IN', 'Punjabi'],
        ['or-IN', 'Odia'],
        ['as-IN', 'Assamese'],
        ['ur-IN', 'Urdu'],
        ['en-IN', 'English (India)'],
      ]));
      expect(options).toHaveLength(13);

      fireEvent.change(langSelect, { target: { value: 'hi-IN' } });
      expect(langSelect).toHaveValue('hi-IN');

      fireEvent.click(screen.getByRole('button', { name: /speak/i }));
      const stopBtn = await screen.findByRole('button', { name: /listening\.\.\. stop/i });
      fireEvent.click(stopBtn);

      await waitFor(() => {
        expect(voiceService.search).toHaveBeenCalledWith(
          expect.any(Blob),
          'hi-IN',
          expect.stringMatching(/^doubt-voice\./),
        );
        expect(screen.getByLabelText(/describe your doubt/i)).toHaveValue('Red-Black tree rotation');
      });
    });

    it('auto-stops recording after 60 seconds, cleans up microphone tracks, and clears timer on stop/unmount', async () => {
      vi.useFakeTimers();
      const { trackStop, getRecorderStopCalls } = installVoiceStubs();
      voiceService.search.mockResolvedValue({ data: { transcript: 'Timed transcript' } });

      const { unmount } = openAskModal();

      // Start recording and let 60s elapse -> should auto-stop and clean up tracks
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /speak/i }));
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: /listening\.\.\. stop/i })).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(getRecorderStopCalls()).toBe(1);
      expect(trackStop).toHaveBeenCalledTimes(1);
      expect(voiceService.search).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: /speak/i })).toBeInTheDocument();
      expect(screen.getByLabelText(/describe your doubt/i)).toHaveValue('Timed transcript');

      // Manual stop clears the pending 60s timer (advancing 60s does not stop again)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /speak/i }));
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /listening\.\.\. stop/i }));
        await Promise.resolve();
      });
      expect(getRecorderStopCalls()).toBe(2);
      expect(trackStop).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(getRecorderStopCalls()).toBe(2);
      expect(trackStop).toHaveBeenCalledTimes(2);

      // Unmount during active recording stops tracks and clears timer without uploading
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /speak/i }));
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: /listening\.\.\. stop/i })).toBeInTheDocument();

      unmount();
      expect(trackStop).toHaveBeenCalledTimes(3);
      expect(getRecorderStopCalls()).toBe(3);
      expect(voiceService.search).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops tracks without starting recorder if unmounted while getUserMedia is pending', async () => {
      const { getUserMedia, getLastRecorder } = installVoiceStubs();
      const trackStop = vi.fn();
      let resolveStream;
      getUserMedia.mockImplementation(
        () => new Promise((resolve) => {
          resolveStream = resolve;
        }),
      );

      const { unmount } = openAskModal();
      fireEvent.click(screen.getByRole('button', { name: /speak/i }));
      expect(getUserMedia).toHaveBeenCalledTimes(1);

      unmount();
      await act(async () => {
        resolveStream({ getTracks: () => [{ stop: trackStop }] });
        await Promise.resolve();
      });

      expect(trackStop).toHaveBeenCalledTimes(1);
      expect(getLastRecorder()).toBeNull();
      expect(voiceService.search).not.toHaveBeenCalled();
    });

    it('guards stopRecording when recorder is already inactive', async () => {
      const { getLastRecorder, getRecorderStopCalls } = installVoiceStubs();
      openAskModal();

      fireEvent.click(screen.getByRole('button', { name: /speak/i }));
      const stopBtn = await screen.findByRole('button', { name: /listening\.\.\. stop/i });

      // Simulate recorder stopping externally before user clicks stop
      getLastRecorder().state = 'inactive';
      fireEvent.click(stopBtn);

      expect(getRecorderStopCalls()).toBe(0);
      expect(screen.getByRole('button', { name: /speak/i })).toBeInTheDocument();
    });

    it('clears the 60s max-duration notice when transcription fails', async () => {
      vi.useFakeTimers();
      installVoiceStubs();
      voiceService.search.mockRejectedValue({
        response: { data: { error: 'STT unavailable' } },
      });

      openAskModal();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /speak/i }));
        await Promise.resolve();
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(screen.getByText('STT unavailable')).toBeInTheDocument();
      expect(screen.queryByText(/maximum recording length/i)).not.toBeInTheDocument();
    });
  });
});
