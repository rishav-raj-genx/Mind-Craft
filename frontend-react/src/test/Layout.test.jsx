import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Layout from '../components/Layout';

const mockUseAuth = vi.fn();
const mockUseNotifications = vi.fn();

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../context/NotificationContext', () => ({
  useNotifications: () => mockUseNotifications(),
}));

vi.mock('../components/MindcraftLogo', () => ({
  default: () => <div data-testid="mindcraft-logo" />,
}));

vi.mock('../components/ThemeToggle', () => ({
  default: () => <div data-testid="theme-toggle" />,
}));

vi.mock('../config/queryClient', () => ({
  prefetchRouteData: vi.fn(),
}));

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location-display">{location.pathname}</div>;
}

function renderLayout(initialEntry = '/') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="*" element={<LocationDisplay />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function getDesktopNav() {
  const header = screen.getByRole('banner');
  const nav = header.querySelector('nav');
  if (!nav) throw new Error('Desktop nav not found inside header');
  return nav;
}

describe('Layout', () => {
  const clearUnreadNotifications = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({
      currentUser: { uid: 'user-123', name: 'Test User' },
    });
    mockUseNotifications.mockReturnValue({
      hasUnreadNotifications: false,
      clearUnreadNotifications,
      unreadChatCount: 0,
      unreadForumCount: 0,
    });
  });

  it('shows unread dots on desktop Chat and Forum links when counts > 0 and hides them at 0', () => {
    const createTree = () => (
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<LocationDisplay />} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    mockUseNotifications.mockReturnValue({
      hasUnreadNotifications: false,
      clearUnreadNotifications,
      unreadChatCount: 2,
      unreadForumCount: 0,
    });

    const { rerender } = render(createTree());
    let desktopNav = getDesktopNav();
    let chatLink = within(desktopNav).getByRole('link', { name: /Chat/i });
    let forumLink = within(desktopNav).getByRole('link', { name: /Forum/i });

    expect(chatLink.querySelector('.bg-success-lime')).not.toBeNull();
    expect(forumLink.querySelector('.bg-success-lime')).toBeNull();
    expect(chatLink).toHaveAccessibleName('Chat (unread)');
    expect(forumLink).toHaveAccessibleName('Forum');

    mockUseNotifications.mockReturnValue({
      hasUnreadNotifications: false,
      clearUnreadNotifications,
      unreadChatCount: 0,
      unreadForumCount: 1,
    });

    rerender(createTree());
    desktopNav = getDesktopNav();
    chatLink = within(desktopNav).getByRole('link', { name: /Chat/i });
    forumLink = within(desktopNav).getByRole('link', { name: /Forum/i });

    expect(chatLink.querySelector('.bg-success-lime')).toBeNull();
    expect(forumLink.querySelector('.bg-success-lime')).not.toBeNull();
    expect(chatLink).toHaveAccessibleName('Chat');
    expect(forumLink).toHaveAccessibleName('Forum (unread)');

    mockUseNotifications.mockReturnValue({
      hasUnreadNotifications: false,
      clearUnreadNotifications,
      unreadChatCount: 0,
      unreadForumCount: 0,
    });

    rerender(createTree());
    desktopNav = getDesktopNav();
    chatLink = within(desktopNav).getByRole('link', { name: /Chat/i });
    forumLink = within(desktopNav).getByRole('link', { name: /Forum/i });

    expect(chatLink.querySelector('.bg-success-lime')).toBeNull();
    expect(forumLink.querySelector('.bg-success-lime')).toBeNull();
    expect(chatLink).toHaveAccessibleName('Chat');
    expect(forumLink).toHaveAccessibleName('Forum');
  });

  it('points Profile links to /profile/<uid> when uid is present and never to /profile/undefined when missing', () => {
    const { rerender } = renderLayout('/');
    const profileLinksWithUid = screen.getAllByRole('link', { name: /^Profile$/i });
    expect(profileLinksWithUid.length).toBeGreaterThan(0);
    profileLinksWithUid.forEach((link) => {
      expect(link).toHaveAttribute('href', '/profile/user-123');
    });

    mockUseAuth.mockReturnValue({
      currentUser: { name: 'Loading User' },
    });

    rerender(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<LocationDisplay />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const profileLinksWithoutUid = screen.getAllByRole('link', { name: /^Profile$/i });
    expect(profileLinksWithoutUid.length).toBeGreaterThan(0);
    profileLinksWithoutUid.forEach((link) => {
      expect(link.getAttribute('href')).not.toBe('/profile/undefined');
      expect(link.getAttribute('href')).toBe('/profile');
    });
  });

  it('falls back to currentUser.id when uid is missing', () => {
    mockUseAuth.mockReturnValue({
      currentUser: { id: 'clerk-456', name: 'Clerk User' },
    });

    renderLayout('/');
    const profileLinks = screen.getAllByRole('link', { name: /^Profile$/i });
    expect(profileLinks.length).toBeGreaterThan(0);
    profileLinks.forEach((link) => {
      expect(link).toHaveAttribute('href', '/profile/clerk-456');
    });
  });

  it('navigates to /notifications without clearing unread notifications when the bell button is clicked', async () => {
    const user = userEvent.setup();
    mockUseNotifications.mockReturnValue({
      hasUnreadNotifications: true,
      clearUnreadNotifications,
      unreadChatCount: 0,
      unreadForumCount: 0,
    });

    renderLayout('/');
    const bellButton = screen.getByRole('button', { name: 'Notifications' });
    await user.click(bellButton);

    expect(screen.getByTestId('location-display')).toHaveTextContent('/notifications');
    expect(clearUnreadNotifications).not.toHaveBeenCalled();
  });
});
