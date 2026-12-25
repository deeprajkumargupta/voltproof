const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000/v1';

export async function apiRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
    ...options,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${text}`);
  }

  return res.json() as Promise<T>;
}

export const voltproofApi = {
  getEvents: () => apiRequest<unknown[]>('/events'),
  postReading: (body: unknown) =>
    apiRequest<unknown>('/readings', { method: 'POST', body: JSON.stringify(body) }),
  postDevice: (body: unknown) =>
    apiRequest<unknown>('/devices', { method: 'POST', body: JSON.stringify(body) }),
  postCommand: (body: unknown) =>
    apiRequest<unknown>('/commands', { method: 'POST', body: JSON.stringify(body) }),
  quarantineDevice: (deviceId: string) =>
    apiRequest<unknown>(`/security/quarantine/${encodeURIComponent(deviceId)}`, {
      method: 'POST',
    }),
  releaseDevice: (deviceId: string) =>
    apiRequest<unknown>(`/security/quarantine/${encodeURIComponent(deviceId)}/release`, {
      method: 'POST',
    }),
};
