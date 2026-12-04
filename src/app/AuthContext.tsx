import type { HealthResponse, UserDto } from '@shared/schemas.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { ApiClientError, api } from '@/lib/api';

interface AuthContextValue {
  user: UserDto | null;
  health: HealthResponse | null;
  isLoading: boolean;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => api.getHealth(),
    staleTime: 60_000,
    retry: false,
  });

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async (): Promise<UserDto | null> => {
      try {
        return await api.getMe();
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          return null;
        }
        throw err;
      }
    },
    retry: false,
    staleTime: 30_000,
  });

  const logout = React.useCallback(async () => {
    await api.logout();
    queryClient.setQueryData(['me'], null);
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'health' });
  }, [queryClient]);

  const refreshUser = React.useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  }, [queryClient]);

  const value = React.useMemo<AuthContextValue>(
    () => ({
      user: meQuery.data ?? null,
      health: healthQuery.data ?? null,
      isLoading: meQuery.isLoading || healthQuery.isLoading,
      logout,
      refreshUser,
    }),
    [meQuery.data, meQuery.isLoading, healthQuery.data, healthQuery.isLoading, logout, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
