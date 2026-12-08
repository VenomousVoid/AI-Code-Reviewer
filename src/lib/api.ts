import type {
  DashboardResponse,
  HealthResponse,
  RepositoriesListResponse,
  RepositoryDto,
  ReviewDetailDto,
  ReviewFilterTab,
  ReviewsListResponse,
  SettingsKeyStatus,
  UpdateRepositoryBody,
  UserDto,
} from '@shared/schemas.ts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errObj =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? (parsed as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new ApiClientError(
      response.status,
      errObj?.code ?? 'REQUEST_FAILED',
      errObj?.message ?? `Request failed with status ${response.status}.`,
    );
  }

  return parsed as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },

  getMe(): Promise<UserDto> {
    return requestJson<UserDto>('/api/me');
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  getDashboard(params: { status?: ReviewFilterTab; page?: number } = {}): Promise<DashboardResponse> {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.page) search.set('page', String(params.page));
    const qs = search.toString();
    return requestJson<DashboardResponse>(`/api/dashboard${qs ? `?${qs}` : ''}`);
  },

  getReviews(params: { status?: ReviewFilterTab; page?: number } = {}): Promise<ReviewsListResponse> {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.page) search.set('page', String(params.page));
    const qs = search.toString();
    return requestJson<ReviewsListResponse>(`/api/reviews${qs ? `?${qs}` : ''}`);
  },

  getReviewDetail(id: string, signal?: AbortSignal): Promise<ReviewDetailDto> {
    return requestJson<ReviewDetailDto>(`/api/reviews/${encodeURIComponent(id)}`, {
      signal,
    });
  },

  retryReview(id: string): Promise<ReviewDetailDto> {
    return requestJson<ReviewDetailDto>(`/api/reviews/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    });
  },

  publishReview(id: string): Promise<ReviewDetailDto> {
    return requestJson<ReviewDetailDto>(`/api/reviews/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    });
  },

  cancelReview(id: string): Promise<ReviewDetailDto> {
    return requestJson<ReviewDetailDto>(`/api/reviews/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
  },

  getRepositories(): Promise<RepositoriesListResponse> {
    return requestJson<RepositoriesListResponse>('/api/repositories');
  },

  syncRepositories(): Promise<RepositoriesListResponse> {
    return requestJson<RepositoriesListResponse>('/api/repositories/sync', {
      method: 'POST',
    });
  },

  updateRepository(id: string, body: UpdateRepositoryBody): Promise<RepositoryDto> {
    return requestJson<RepositoryDto>(`/api/repositories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  getGeminiKeyStatus(): Promise<SettingsKeyStatus> {
    return requestJson<SettingsKeyStatus>('/api/settings/gemini-key');
  },

  saveGeminiKey(apiKey: string): Promise<SettingsKeyStatus> {
    return requestJson<SettingsKeyStatus>('/api/settings/gemini-key', {
      method: 'PUT',
      body: JSON.stringify({ apiKey }),
    });
  },

  deleteGeminiKey(): Promise<SettingsKeyStatus> {
    return requestJson<SettingsKeyStatus>('/api/settings/gemini-key', {
      method: 'DELETE',
    });
  },
};
