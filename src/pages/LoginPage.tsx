import { GitPullRequest } from 'lucide-react';
import { Navigate } from 'react-router';
import { useAuth } from '@/app/AuthContext';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export function LoginView({
  configured,
  isLoading = false,
  loginHref = '/api/auth/github/login',
}: {
  configured: boolean;
  isLoading?: boolean;
  loginHref?: string;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-[18px]">AI Code Reviewer</CardTitle>
          <CardDescription>
            Automated pull request reviews for TypeScript and JavaScript repositories.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-9 w-full" />
          ) : configured ? (
            <a
              href={loginHref}
              className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-[14px] font-medium text-on-primary transition-colors duration-150 hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
            >
              <GitPullRequest className="h-4 w-4" strokeWidth={1.75} />
              <span>Sign in with GitHub</span>
            </a>
          ) : (
            <Button className="w-full" disabled>
              Server is not configured
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function LoginPage() {
  const { user, health, isLoading } = useAuth();

  if (!isLoading && user) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <LoginView
      configured={health?.configured ?? false}
      isLoading={isLoading}
    />
  );
}
