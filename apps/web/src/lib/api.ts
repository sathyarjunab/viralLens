import type {
  ApiErrorBody,
  ChatStreamEvent,
  ConversationDetailDto,
  ConversationDto,
  DocumentDetailDto,
  DocumentDto,
  UploadResultDto,
  UserDto,
} from '@docchat/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, string[] | undefined>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init.body && !(init.body instanceof FormData)
          ? { 'content-type': 'application/json' }
          : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Network error. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as (T & Partial<ApiErrorBody>) | null;
  if (!res.ok) {
    const err = body?.error;
    if (
      res.status === 401 &&
      typeof window !== 'undefined' &&
      window.location.pathname.startsWith('/app')
    ) {
      window.location.assign(
        new URL(
          `/login?next=${encodeURIComponent(window.location.pathname)}`,
          window.location.origin,
        ).href,
      );
    }
    throw new ApiError(
      res.status,
      err?.code ?? 'error',
      err?.message ?? 'Something went wrong. Please try again.',
      err?.details as Record<string, string[] | undefined> | undefined,
    );
  }
  return body as T;
}

const json = (method: string, data?: unknown): RequestInit => ({
  method,
  body: data === undefined ? undefined : JSON.stringify(data),
});

export const api = {
  // auth
  me: () => request<{ user: UserDto }>('/auth/me'),
  signup: (email: string, password: string) =>
    request<{ user: UserDto }>('/auth/signup', json('POST', { email, password })),
  login: (email: string, password: string) =>
    request<{ user: UserDto }>('/auth/login', json('POST', { email, password })),
  logout: () => request<void>('/auth/logout', json('POST')),

  // documents
  documents: () => request<{ documents: DocumentDto[] }>('/documents').then((r) => r.documents),
  document: (id: string) =>
    request<{ document: DocumentDetailDto }>(`/documents/${id}`).then((r) => r.document),
  /** Uses XHR (not fetch) so large uploads can report progress. */
  upload: (file: File, documentId?: string, onProgress?: (fraction: number) => void) =>
    new Promise<UploadResultDto>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api${documentId ? `/documents/${documentId}/versions` : '/documents'}`);
      xhr.withCredentials = true;
      xhr.responseType = 'json';
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        const body = xhr.response as (UploadResultDto & Partial<ApiErrorBody>) | null;
        if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body);
        else
          reject(
            new ApiError(
              xhr.status,
              body?.error?.code ?? 'error',
              body?.error?.message ??
                (xhr.status === 413
                  ? 'This file is too large.'
                  : 'Upload failed. Please try again.'),
            ),
          );
      };
      xhr.onerror = () => reject(new ApiError(0, 'network_error', 'Upload failed: network error.'));
      const form = new FormData();
      form.append('file', file);
      xhr.send(form);
    }),
  renameDocument: (id: string, title: string) =>
    request<{ document: DocumentDetailDto }>(`/documents/${id}`, json('PATCH', { title })).then(
      (r) => r.document,
    ),
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, json('DELETE')),
  deleteVersion: (id: string, versionId: string) =>
    request<{ document?: DocumentDetailDto } | undefined>(
      `/documents/${id}/versions/${versionId}`,
      json('DELETE'),
    ),
  retryVersion: (id: string, versionId: string) =>
    request<{ document: DocumentDetailDto }>(
      `/documents/${id}/versions/${versionId}/retry`,
      json('POST'),
    ),
  fileUrl: (id: string, versionId?: string | null, page?: number | null) =>
    `/api/documents/${id}/file${versionId ? `?version=${versionId}` : ''}${page ? `#page=${page}` : ''}`,

  // conversations
  conversations: () =>
    request<{ conversations: ConversationDto[] }>('/conversations').then((r) => r.conversations),
  conversation: (id: string) =>
    request<{ conversation: ConversationDetailDto }>(`/conversations/${id}`).then(
      (r) => r.conversation,
    ),
  createConversation: (documentIds?: string[]) =>
    request<{ conversation: ConversationDto }>(
      '/conversations',
      json('POST', { documentIds }),
    ).then((r) => r.conversation),
  updateConversation: (id: string, patch: { title?: string; documentIds?: string[] | null }) =>
    request<{ conversation: ConversationDto }>(`/conversations/${id}`, json('PATCH', patch)).then(
      (r) => r.conversation,
    ),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, json('DELETE')),

  // account
  limits: () =>
    request<{ questionsPerDay: number; questionsUsed: number; pagesLimit: number }>(
      '/account/limits',
    ),
  deleteAccount: (password: string) => request<void>('/account', json('DELETE', { password })),
};

/**
 * Asks a question and streams Server-Sent Events. (EventSource can't POST, so we read the
 * response body ourselves.) Errors before the stream starts are thrown as ApiError.
 */
export async function askQuestion(
  conversationId: string,
  question: string,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ question }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(
      res.status,
      body?.error.code ?? 'error',
      body?.error.message ?? 'Could not send your question.',
    );
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n');
      if (data) onEvent(JSON.parse(data) as ChatStreamEvent);
    }
  }
}
