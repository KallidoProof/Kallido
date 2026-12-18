export const KALLIDO_AUTH_TOKEN_KEY = 'kallido_auth_token';

export const KALLIDO_COMPARE_SHORTLIST_KEY = 'kallido_compare_shortlist';

export function handleLogout(): void {
  localStorage.removeItem(KALLIDO_AUTH_TOKEN_KEY);
}
