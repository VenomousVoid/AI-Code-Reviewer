import * as React from 'react';
import { Navigate, Outlet, Route, Routes, useNavigate } from 'react-router';
import { useAuth } from '@/app/AuthContext';
import { AppShell } from '@/components/AppShell';
import { Skeleton } from '@/components/ui/skeleton';
import { DashboardPage } from '@/pages/DashboardPage';
import { LoginPage } from '@/pages/LoginPage';
import { RepositoriesPage } from '@/pages/RepositoriesPage';
import { ReviewDetailPage } from '@/pages/ReviewDetailPage';
import { SettingsPage } from '@/pages/SettingsPage';

const LandingPage = React.lazy(() => import('@/landing/LandingPage'));
const DocsPage = React.lazy(() => import('@/pages/docs/DocsPage'));

const DevPreviewPage = import.meta.env.DEV
  ? React.lazy(() => import('@/pages/PreviewPage'))
  : null;

function PublicFallback() {
  return <div className="min-h-screen bg-[#0A0605]" />;
}

function ProtectedLayout({ title }: { title: string }) {
  const { user, health, isLoading, logout } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = React.useState(false);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Skeleton className="h-9 w-44" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <AppShell
      title={title}
      user={user}
      githubAppSlug={health?.githubAppSlug ?? null}
      onSignOut={handleSignOut}
      signingOut={signingOut}
    >
      <Outlet />
    </AppShell>
  );
}

export function AppRouter() {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <React.Suspense fallback={<PublicFallback />}>
            <LandingPage />
          </React.Suspense>
        }
      />
      <Route
        path="/docs"
        element={
          <React.Suspense fallback={<PublicFallback />}>
            <DocsPage />
          </React.Suspense>
        }
      />
      <Route
        path="/docs/:page"
        element={
          <React.Suspense fallback={<PublicFallback />}>
            <DocsPage />
          </React.Suspense>
        }
      />
      <Route path="/login" element={<LoginPage />} />

      <Route element={<ProtectedLayout title="Dashboard" />}>
        <Route path="/dashboard" element={<DashboardPage />} />
      </Route>
      <Route element={<ProtectedLayout title="Review Detail" />}>
        <Route path="/reviews/:id" element={<ReviewDetailPage />} />
      </Route>
      <Route element={<ProtectedLayout title="Repositories" />}>
        <Route path="/repositories" element={<RepositoriesPage />} />
      </Route>
      <Route element={<ProtectedLayout title="Settings" />}>
        <Route path="/settings" element={<SettingsPage />} />
      </Route>

      {import.meta.env.DEV && DevPreviewPage ? (
        <Route
          path="/__preview/*"
          element={
            <React.Suspense
              fallback={
                <div className="flex min-h-screen items-center justify-center bg-background p-6">
                  <Skeleton className="h-9 w-44" />
                </div>
              }
            >
              <DevPreviewPage />
            </React.Suspense>
          }
        />
      ) : null}

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
