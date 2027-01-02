import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import DoubtForum from '../pages/DoubtForum';
import { prefetchDoubtForumData, queryClient } from '../config/queryClient';
import { doubtService } from '../services/doubtService';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ currentUser: { uid: 'user-1', name: 'Test User' } }),
}));

vi.mock('../context/NotificationContext', () => ({
  useNotifications: () => ({ markForumVisited: vi.fn() }),
}));

vi.mock('../services/doubtService', () => ({
  doubtService: {
    getAllDoubts: vi.fn(),
    getDoubt: vi.fn(),
    getTrending: vi.fn(),
    toggleUpvote: vi.fn(),
  },
}));

const LIMIT = 20;

const makeDoubt = (n) => ({
  id: `doubt-${n}`,
  title: `Question ${n}`,
  content: 'Why?',
  tag: '#DSA',
  authorUid: 'author-1',
  authorName: 'Alice Turing',
  createdAt: Date.now() - n * 60000,
  upvotes: n,
  hasUpvoted: false,
  answers: [],
  answerCount: 0,
  status: 'OPEN',
  images: [],
});

// What GET /doubt and GET /doubt/:id answer for these doubts
const serve = (doubts) => {
  doubtService.getAllDoubts.mockImplementation(async (params) => {
    const offset = params?.offset ?? 0;
    const data = doubts.slice(offset, offset + LIMIT);
    return { success: true, count: data.length, limit: LIMIT, offset, hasMore: data.length === LIMIT, data };
  });
  doubtService.getDoubt.mockImplementation(async (id) => {
    const data = doubts.find((doubt) => doubt.id === id);
    if (!data) throw Object.assign(new Error('Not found'), { response: { status: 404 } });
    return { success: true, data };
  });
};

const forum = (entry = '/forum') => (
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[entry]}>
      <DoubtForum />
    </MemoryRouter>
  </QueryClientProvider>
);

const titles = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
const loadMore = () => screen.queryByRole('button', { name: 'Load More' });
const notFound = () => screen.queryByText('Requested doubt could not be found or may have been deleted.');
const answersModal = (title) => screen.findByRole('heading', { level: 3, name: title });

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  doubtService.getTrending.mockResolvedValue({ success: true, data: [] });
  serve(Array.from({ length: 25 }, (_, i) => makeDoubt(i + 1)));
});

describe('DoubtForum pages', () => {
  it('appends the next page and keeps the doubts already shown', async () => {
    render(forum());
    const first = await screen.findByText('Question 1');
    expect(titles()).toHaveLength(20);

    expect(loadMore()).toBeInTheDocument();
    fireEvent.click(loadMore());

    await screen.findByText('Question 25');
    expect(titles()).toHaveLength(25);
    expect(screen.getByText('Question 1')).toBe(first);
    expect(loadMore()).not.toBeInTheDocument();
  });

  it('asks for the next page with the filters in use', async () => {
    render(forum('/forum?tag=%23DSA'));
    await screen.findByText('Question 1');
    fireEvent.change(screen.getByLabelText('Sort:'), { target: { value: 'upvotes' } });
    await waitFor(() => expect(doubtService.getAllDoubts).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '#DSA', sortBy: 'upvotes' }),
    ));

    await waitFor(() => expect(loadMore()).toBeInTheDocument());
    fireEvent.click(loadMore());
    await screen.findByText('Question 25');
    expect(doubtService.getAllDoubts).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '#DSA', sortBy: 'upvotes', offset: 20 }),
    );
  });

  it('shows a doubt once when a new one has moved it onto the next page', async () => {
    const doubts = Array.from({ length: 25 }, (_, i) => makeDoubt(i + 1));
    serve(doubts);
    render(forum());
    await screen.findByText('Question 1');

    serve([makeDoubt(0), ...doubts]);
    expect(loadMore()).toBeInTheDocument();
    fireEvent.click(loadMore());

    await screen.findByText('Question 25');
    expect(screen.getAllByText('Question 20')).toHaveLength(1);
  });

  it('keeps the list when the next page fails and offers it again', async () => {
    render(forum());
    await screen.findByText('Question 1');
    doubtService.getAllDoubts.mockRejectedValueOnce(new Error('Network Error'));
    expect(loadMore()).toBeInTheDocument();
    fireEvent.click(loadMore());

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more doubts.');
    expect(titles()).toHaveLength(20);

    fireEvent.click(loadMore());
    await screen.findByText('Question 25');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('upvotes a doubt on a later page before the server answers', async () => {
    doubtService.toggleUpvote.mockReturnValue(new Promise(() => {}));
    render(forum());
    await screen.findByText('Question 1');
    expect(loadMore()).toBeInTheDocument();
    fireEvent.click(loadMore());
    await screen.findByText('Question 25');

    fireEvent.click(screen.getByRole('button', { name: 'Upvote doubt (25)' }));
    expect(await screen.findByRole('button', { name: 'Upvote doubt (26)' })).toBeInTheDocument();
  });

  it('uses the page that was loaded ahead from the navigation', async () => {
    await act(async () => prefetchDoubtForumData());
    render(forum());

    expect(screen.getByText('Question 1')).toBeInTheDocument();
    expect(loadMore()).toBeInTheDocument();
    expect(doubtService.getAllDoubts).toHaveBeenCalledTimes(1);
  });
});

describe('DoubtForum ?doubtId= links', () => {
  it('opens a doubt that is not on the first page', async () => {
    render(forum('/forum?doubtId=doubt-25'));

    expect(await answersModal('Question 25')).toBeInTheDocument();
    expect(doubtService.getDoubt).toHaveBeenCalledWith('doubt-25');
    expect(notFound()).not.toBeInTheDocument();
  });

  it('does not say that the doubt is missing while it is being fetched', async () => {
    doubtService.getDoubt.mockReturnValue(new Promise(() => {}));
    render(forum('/forum?doubtId=doubt-25'));

    await screen.findByText('Question 1');
    expect(screen.getByText('Loading linked doubt...')).toBeInTheDocument();
    expect(notFound()).not.toBeInTheDocument();
  });

  it('opens a doubt on the first page without another request', async () => {
    render(forum('/forum?doubtId=doubt-3'));

    expect(await answersModal('Question 3')).toBeInTheDocument();
    expect(doubtService.getDoubt).not.toHaveBeenCalled();
  });

  // The API answers 404 for an unknown id and 400 for one that is not a UUID.
  it.each([404, 400])('shows the not-found banner when the API answers %i', async (status) => {
    doubtService.getDoubt.mockRejectedValue(Object.assign(new Error('No'), { response: { status } }));
    render(forum('/forum?doubtId=gone'));

    await waitFor(() => expect(notFound()).toBeInTheDocument());
    expect(doubtService.getDoubt).toHaveBeenCalledWith('gone');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss not-found banner' }));
    await waitFor(() => expect(notFound()).not.toBeInTheDocument());
  });

  it('does not call a doubt deleted when it could not be loaded, and tries again', async () => {
    doubtService.getDoubt.mockRejectedValueOnce(new Error('Network Error'));
    render(forum('/forum?doubtId=doubt-25'));

    const message = await screen.findByText('Could not load the linked doubt. Please check your connection.');
    expect(notFound()).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await answersModal('Question 25')).toBeInTheDocument();
    expect(message).not.toBeInTheDocument();
  });

  it('closes the linked doubt', async () => {
    render(forum('/forum?doubtId=doubt-25'));
    const heading = await answersModal('Question 25');

    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(heading).not.toBeInTheDocument());
    expect(notFound()).not.toBeInTheDocument();
  });
});
