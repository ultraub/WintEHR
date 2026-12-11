/** The route table sends /profile to the Settings page's Profile tab (issue #161). */
import { router } from '../router';

test('/profile redirects to settings with the profile tab', () => {
  const route = router.routes.find((r) => r.path === '/profile');
  expect(route).toBeDefined();
  expect(route.element.props).toMatchObject({ to: '/settings?tab=profile', replace: true });
});
