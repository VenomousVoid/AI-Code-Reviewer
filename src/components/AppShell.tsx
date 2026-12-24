import type { UserDto } from '@shared/schemas.ts';
import {
  BookOpen,
  ExternalLink,
  FolderGit2,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import * as React from 'react';
import { Link, NavLink } from 'react-router';
import { Dialog as RadixDialog } from 'radix-ui';
import { Button, buttonVariants } from '@/components/ui/button';
import { buildGitHubInstallUrl } from '@/lib/publicLinks';
import { cn } from '@/lib/utils';

interface AppShellProps {
  title: string;
  user: Pick<UserDto, 'login' | 'avatarUrl'>;
  githubAppSlug: string | null;
  onSignOut: () => void | Promise<void>;
  signingOut?: boolean;
  basePath?: string;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/repositories', label: 'Repositories', icon: FolderGit2 },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

function SidebarBody({
  user,
  installHref,
  onSignOut,
  signingOut,
  onNavigate,
  basePath = '',
}: {
  user: Pick<UserDto, 'login' | 'avatarUrl'>;
  installHref: string | null;
  onSignOut: () => void | Promise<void>;
  signingOut?: boolean;
  onNavigate?: () => void;
  basePath?: string;
}) {
  return (
    <div className="flex h-full flex-col justify-between bg-surface">
      <div>
        <div className="flex h-14 items-center border-b border-border px-5">
          <span className="text-[15px] font-semibold tracking-tight text-text">
            AI Code Reviewer
          </span>
        </div>

        <nav aria-label="Primary" className="flex flex-col gap-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const target = `${basePath}${item.to}`;
            return (
              <NavLink
                key={item.to}
                to={target}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2 text-[14px] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2',
                    isActive
                      ? 'bg-surface-hover text-text'
                      : 'text-text-muted hover:bg-surface-hover hover:text-text',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        isActive ? 'text-primary' : 'text-text-muted',
                      )}
                      strokeWidth={1.75}
                    />
                    <span className="whitespace-nowrap">{item.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
          <Link
            to="/docs"
            onClick={onNavigate}
            className="flex items-center gap-3 rounded-lg px-3 py-2 text-[14px] font-medium text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 lg:hidden"
          >
            <BookOpen className="h-4 w-4 shrink-0 text-text-muted" strokeWidth={1.75} />
            <span className="whitespace-nowrap">Docs</span>
          </Link>
        </nav>
      </div>

      <div className="space-y-2 border-t border-border p-3">

        {installHref ? (
          <a
            href={installHref}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              buttonVariants({
                variant: 'ghost',
                size: 'sm',
                className: 'w-full justify-start',
              }),
            )}
          >
            <span>Install on GitHub</span>
            <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
          </a>
        ) : null}

        <div className="flex items-center justify-between gap-2 px-2 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.login}
                referrerPolicy="no-referrer"
                className="h-6 w-6 shrink-0 rounded-full border border-border object-cover"
              />
            ) : (
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-background text-[12px] font-medium text-text-muted">
                {user.login.slice(0, 1).toUpperCase()}
              </div>
            )}
            <span className="truncate font-mono text-[13px] text-text">
              {user.login}
            </span>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => void onSignOut()}
            disabled={signingOut}
            aria-label="Sign out"
            className="px-2"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.75} />
            <span>Sign out</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  title,
  user,
  githubAppSlug,
  onSignOut,
  signingOut,
  basePath = '',
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);

  const installHref = buildGitHubInstallUrl(githubAppSlug);

  return (
    <div className="flex min-h-screen bg-background text-text">
      {/* Desktop Sidebar */}
      <aside className="hidden w-60 shrink-0 border-r border-border lg:block">
        <div className="sticky top-0 h-screen">
          <SidebarBody
            user={user}
            installHref={installHref}
            onSignOut={onSignOut}
            signingOut={signingOut}
            basePath={basePath}
          />
        </div>
      </aside>

      {/* Mobile Drawer */}
      <RadixDialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-40 bg-background/80 lg:hidden" />
          <RadixDialog.Content
            aria-label="Navigation menu"
            className="fixed inset-y-0 left-0 z-50 w-64 border-r border-border bg-surface shadow-xl focus:outline-none lg:hidden"
          >
            <RadixDialog.Title className="sr-only">Navigation</RadixDialog.Title>
            <RadixDialog.Close
              aria-label="Close navigation menu"
              className="absolute top-3.5 right-3 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-2 focus-visible:outline-ring"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </RadixDialog.Close>
            <SidebarBody
              user={user}
              installHref={installHref}
              onSignOut={onSignOut}
              signingOut={signingOut}
              onNavigate={() => setMobileOpen(false)}
              basePath={basePath}
            />
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" strokeWidth={1.75} />
            </Button>
            <h1 className="truncate text-[18px] font-semibold tracking-tight text-text">
              {title}
            </h1>
          </div>

          <Link
            to="/docs"
            className={cn(
              buttonVariants({
                variant: 'ghost',
                size: 'sm',
                className: 'shrink-0',
              }),
            )}
          >
            <BookOpen className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>Docs</span>
          </Link>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
