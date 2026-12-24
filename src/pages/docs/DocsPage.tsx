import {
  ArrowLeft,
  Code2,
  KeyRound,
  ListChecks,
  LogIn,
  Menu,
  Rocket,
  Server,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { Dialog as RadixDialog } from 'radix-ui';
import * as React from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { useAuth } from '@/app/AuthContext';
import '@/landing/landing.css';
import { REPO_URL, buildGitHubInstallUrl } from '@/lib/publicLinks';
import { DOC_PAGES, findDocPage } from '@/pages/docs/docsContent';

const DOC_ICONS: Record<string, React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>> = {
  'getting-started': Rocket,
  'how-reviews-work': Workflow,
  'key-and-privacy': KeyRound,
  'features-and-limits': ListChecks,
  troubleshooting: Wrench,
  'self-hosting': Server,
};

function DocsNavList({
  activeSlug,
  onNavigate,
}: {
  activeSlug: string;
  onNavigate?: () => void;
}) {
  return (
    <ul className="docs-nav-list">
      {DOC_PAGES.map((doc) => {
        const active = doc.slug === activeSlug;
        const Icon = DOC_ICONS[doc.slug] ?? Rocket;
        return (
          <li key={doc.slug}>
            <Link
              to={`/docs/${doc.slug}`}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={`docs-nav-link ${active ? 'docs-nav-link-active' : ''}`}
            >
              <Icon size={16} strokeWidth={1.75} className="shrink-0" />
              <span>{doc.title}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default function DocsPage() {
  const { page } = useParams<{ page?: string }>();
  const { user, health } = useAuth();
  const [drawerOpen, setDrawerOpen] = React.useState(false);

  const installUrl = buildGitHubInstallUrl(health?.githubAppSlug);

  // Unknown slug redirects cleanly to default docs page
  const isKnown = !page || DOC_PAGES.some((d) => d.slug === page);
  const current = findDocPage(page);
  const currentIdx = DOC_PAGES.findIndex((d) => d.slug === current.slug);
  const prevDoc = currentIdx > 0 ? DOC_PAGES[currentIdx - 1] : null;
  const nextDoc = currentIdx < DOC_PAGES.length - 1 ? DOC_PAGES[currentIdx + 1] : null;

  React.useEffect(() => {
    window.scrollTo(0, 0);
  }, [current.slug]);

  if (!isKnown) {
    return <Navigate to="/docs/getting-started" replace />;
  }

  return (
    <div className="docs-root">
      <header className="docs-header">
        <div className="docs-header-inner">
          <div className="docs-header-left">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open documentation menu"
              className="docs-menu-btn"
            >
              <Menu size={18} strokeWidth={1.75} />
            </button>
            <Link to="/" className="docs-brand">
              AI Code Reviewer
            </Link>
          </div>

          <nav aria-label="Documentation header" className="docs-header-nav">
            <Link to="/" className="docs-header-link docs-header-link-desktop">
              Home
            </Link>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="docs-header-link docs-header-link-desktop"
            >
              <Code2 size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>GitHub repo</span>
            </a>
            <Link
              to={user ? '/dashboard' : '/login'}
              className="docs-header-cta"
            >
              {user ? (
                <>
                  <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>Back to dashboard</span>
                </>
              ) : (
                <>
                  <LogIn size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>Sign in</span>
                </>
              )}
            </Link>
          </nav>
        </div>
      </header>

      {/* Mobile docs drawer (<1024px) */}
      <RadixDialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/75 lg:hidden" />
          <RadixDialog.Content
            aria-label="Documentation navigation"
            className="fixed inset-y-0 left-0 z-50 w-72 border-r border-[#4A2A1C] bg-[#0A0605] p-5 focus:outline-none lg:hidden"
          >
            <div className="mb-6 flex items-center justify-between">
              <RadixDialog.Title className="text-[15px] font-semibold text-[#FAFAFA]">
                Docs
              </RadixDialog.Title>
              <RadixDialog.Close
                aria-label="Close documentation menu"
                className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-[#C3B6AF] hover:text-[#FDBA74]"
              >
                <X size={18} strokeWidth={1.75} />
              </RadixDialog.Close>
            </div>
            <DocsNavList
              activeSlug={current.slug}
              onNavigate={() => setDrawerOpen(false)}
            />
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      <div className="docs-shell">
        <aside className="docs-sidebar" aria-label="Documentation pages">
          <DocsNavList activeSlug={current.slug} />
        </aside>

        <main className="docs-article">
          {current.render(installUrl)}

          <nav className="docs-pagination" aria-label="Documentation pagination">
            <div>
              {prevDoc ? (
                <Link to={`/docs/${prevDoc.slug}`} className="docs-pager-link">
                  <span className="docs-pager-label">Previous</span>
                  <span className="docs-pager-title">{prevDoc.title}</span>
                </Link>
              ) : null}
            </div>
            <div>
              {nextDoc ? (
                <Link
                  to={`/docs/${nextDoc.slug}`}
                  className="docs-pager-link text-right"
                >
                  <span className="docs-pager-label">Next</span>
                  <span className="docs-pager-title">{nextDoc.title}</span>
                </Link>
              ) : null}
            </div>
          </nav>
        </main>
      </div>
    </div>
  );
}
