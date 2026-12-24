import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Code2,
  Cpu,
  GitPullRequest,
  LayoutDashboard,
  Lock,
  LogIn,
  Menu,
  X,
} from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { useAuth } from '@/app/AuthContext';
import { DashboardPreview } from '@/landing/DashboardPreview';
import { HowItWorksSection } from '@/landing/HowItWorksSection';
import '@/landing/landing.css';
import { REPO_URL, buildGitHubInstallUrl } from '@/lib/publicLinks';

export default function LandingPage() {
  const { user, health } = useAuth();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const installUrl = buildGitHubInstallUrl(health?.githubAppSlug);

  const navItems = (onItemClick?: () => void) => (
    <>
      <Link to="/docs" className="landing-nav-link" onClick={onItemClick}>
        <BookOpen size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>Docs</span>
      </Link>
      <a
        href={REPO_URL}
        target="_blank"
        rel="noreferrer"
        className="landing-nav-link"
        onClick={onItemClick}
      >
        <Code2 size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>GitHub repo</span>
      </a>
      <Link
        to={user ? '/dashboard' : '/login'}
        className="landing-nav-link landing-nav-link-strong"
        onClick={onItemClick}
      >
        {user ? (
          <LayoutDashboard size={16} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <LogIn size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>{user ? 'Open dashboard' : 'Sign in'}</span>
      </Link>
    </>
  );

  return (
    <div className="landing-root">
      {/* Decorative hero ribbons */}
      <div className="hero-bg" aria-hidden="true">
        <div className="ribbon-main" />
        <div className="ribbon-thin" />
        <div className="hero-fade-left" />
        <div className="hero-fade-bottom" />
      </div>

      {/* Film grain overlay */}
      <svg className="landing-grain" aria-hidden="true" width="100%" height="100%">
        <filter id="landing-film-grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.85"
            numOctaves={3}
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#landing-film-grain)" />
      </svg>

      {/* Short dark fade behind floating nav */}
      <div className="landing-nav-scrim" aria-hidden="true" />

      {/* 1. Floating fixed nav */}
      <header className="landing-floating-nav">
        <div className="landing-nav-inner">
          <Link to="/" className="landing-brand" onClick={() => setMenuOpen(false)}>
            AI Code Reviewer
          </Link>

          <nav aria-label="Primary" className="landing-nav-links">
            {navItems()}
          </nav>

          <button
            type="button"
            className="landing-mobile-menu-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="landing-mobile-nav-panel"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? (
              <X size={18} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>

        {menuOpen ? (
          <nav
            id="landing-mobile-nav-panel"
            aria-label="Mobile navigation"
            className="landing-mobile-panel"
          >
            {navItems(() => setMenuOpen(false))}
          </nav>
        ) : null}
      </header>

      <div className="landing-content">
        <main className="landing-col">
          {/* 2. Hero */}
          <section className="landing-hero">
            <h1 className="landing-h1">Reviews that read past the diff</h1>
            <p className="landing-hero-copy">
              A GitHub App that comments on your pull requests using the code around the
              change, with your own Gemini key.
            </p>
            <div className="landing-hero-actions">
              <a
                href={installUrl}
                target="_blank"
                rel="noreferrer"
                className="landing-btn-primary"
              >
                <GitPullRequest size={17} strokeWidth={1.75} aria-hidden="true" />
                <span>Install GitHub App</span>
              </a>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="landing-btn-secondary"
              >
                <Code2 size={17} strokeWidth={1.75} aria-hidden="true" />
                <span>View source</span>
              </a>
            </div>
          </section>

          {/* 3. Dashboard preview */}
          <section className="landing-preview-section" aria-label="Dashboard preview">
            <DashboardPreview />
          </section>

          {/* 4. How it works */}
          <HowItWorksSection />

          {/* 5. Your key */}
          <section className="landing-key-section rise">
            <div>
              <h2 className="landing-h2">Bring your own key</h2>
              <p className="landing-key-intro">
                Reviews run on the Gemini API key of the person who enables the
                repository.
              </p>
            </div>

            <div>
              <ul className="landing-key-list">
                <li className="landing-key-item">
                  <Lock
                    size={17}
                    strokeWidth={1.75}
                    className="landing-key-icon"
                    aria-hidden="true"
                  />
                  <span>Your key is encrypted with AES-256-GCM.</span>
                </li>
                <li className="landing-key-item">
                  <Cpu
                    size={17}
                    strokeWidth={1.75}
                    className="landing-key-icon"
                    aria-hidden="true"
                  />
                  <span>
                    Source code is processed in memory and not saved to disk or the
                    database.
                  </span>
                </li>
                <li className="landing-key-item">
                  <AlertTriangle
                    size={17}
                    strokeWidth={1.75}
                    className="landing-key-icon"
                    aria-hidden="true"
                  />
                  <span>
                    Changed code and related files are sent to Google&apos;s Gemini API.
                    On the unpaid tier, Google may use it and people may read it. Do not
                    use it for confidential code.
                  </span>
                </li>
              </ul>

              <Link to="/docs/key-and-privacy" className="landing-key-link">
                <BookOpen size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>Read the docs</span>
              </Link>
            </div>
          </section>

          {/* 6. Final call to action */}
          <section className="landing-cta-section rise">
            <div className="landing-cta-block">
              <h2 className="landing-cta-title">Try it on your next PR</h2>
              <a
                href={installUrl}
                target="_blank"
                rel="noreferrer"
                className="landing-cta-btn"
              >
                <span>Install GitHub App</span>
                <ArrowUpRight size={17} strokeWidth={1.75} aria-hidden="true" />
              </a>
            </div>
          </section>
        </main>

        {/* 7. Footer */}
        <footer className="landing-col landing-footer">
          <p>AI findings can be wrong. Check them before you merge.</p>
          <div className="landing-footer-links">
            <Link to="/docs" className="landing-footer-link">
              <BookOpen size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>Docs</span>
            </Link>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="landing-footer-link"
            >
              <Code2 size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>GitHub repo</span>
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
}
