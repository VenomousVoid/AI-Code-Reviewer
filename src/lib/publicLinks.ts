export const APP_SLUG = 'ai-code-reviewer-aryanmehta';
export const APP_INSTALL_URL = `https://github.com/apps/${APP_SLUG}/installations/new`;
export const REPO_URL = 'https://github.com/VenomousVoid/AI-Code-Reviewer';

export function buildGitHubInstallUrl(githubAppSlug: string | null | undefined): string {
  const slug = githubAppSlug?.trim() || APP_SLUG;
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}
