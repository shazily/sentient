function adminHeaders(): Record<string, string> {
  const token = localStorage.getItem("sentient_admin_token");
  return token ? { "x-admin-token": token } : {};
}

function operatorHeaders(): Record<string, string> {
  const t = localStorage.getItem("sentient_operator_token")?.trim();
  return t ? { "x-operator-token": t } : {};
}

function userBearer(): Record<string, string> {
  const t = localStorage.getItem("sentient_access_token")?.trim();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

/** Anonymous research browser scope (sent when not signed in; API scopes chat sessions per value). */
function researchAnonHeader(): Record<string, string> {
  if (localStorage.getItem("sentient_access_token")?.trim()) return {};
  try {
    const id = localStorage.getItem("sentient_research_anon_id")?.trim();
    return id ? { "X-Sentient-Anon-Scope": id } : {};
  } catch {
    return {};
  }
}

export function hasAdminToken(): boolean {
  return Boolean(localStorage.getItem("sentient_admin_token")?.trim());
}

export function hasOperatorSession(): boolean {
  return Boolean(localStorage.getItem("sentient_operator_token")?.trim());
}

export function hasUserAccessToken(): boolean {
  return Boolean(localStorage.getItem("sentient_access_token")?.trim());
}

/** Owner can use legacy ADMIN_TOKEN in browser or an operator JWT from POST /api/auth/operator-login. */
export function hasSetupCredential(): boolean {
  return hasAdminToken() || hasOperatorSession();
}

/** When the API is not enforcing ADMIN_TOKEN, mutations work without a saved browser token. */
export function canPerformAdminMutation(adminAuthRequired: boolean | undefined): boolean {
  if (adminAuthRequired !== true) return true;
  return hasSetupCredential();
}

type HealthAuthFlags = { admin_auth_required?: boolean; user_auth_enabled?: boolean };

/** Poll / keywords / user-owned connector edits: JWT when USER_AUTH is on, else admin token rules. */
export function canPerformConnectorMutation(health: HealthAuthFlags | undefined): boolean {
  if (health?.user_auth_enabled) {
    const u = localStorage.getItem("sentient_access_token")?.trim();
    if (u) return true;
  }
  return canPerformAdminMutation(health?.admin_auth_required);
}

function messageFromApiBody(status: number, body: unknown): string {
  if (body && typeof body === "object" && "detail" in body) {
    const d = (body as { detail: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) {
      return d
        .map((item) => {
          if (item && typeof item === "object" && "msg" in item) {
            return String((item as { msg: unknown }).msg);
          }
          return JSON.stringify(item);
        })
        .join("; ");
    }
  }
  if (body && typeof body === "object" && Object.keys(body as object).length > 0) {
    return `${status} ${JSON.stringify(body).slice(0, 240)}`;
  }
  return `${status} ${resStatusPhrase(status)}`;
}

function resStatusPhrase(status: number): string {
  if (status === 401) return "Unauthorized";
  if (status === 403) return "Forbidden";
  if (status === 404) return "Not found";
  if (status === 409) return "Conflict";
  if (status === 502) return "Bad gateway";
  return "Request failed";
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = { ...(init?.headers || {}), ...buildAuthHeaders() };
  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  if (!text) {
    if (!res.ok) {
      throw new Error(`${res.status} ${res.statusText || "empty response"}`);
    }
    return {} as T;
  }
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new Error(
      `Expected JSON from API (${res.status}). Got: ${text.slice(0, 160).replace(/\s+/g, " ")}`,
    );
  }
  if (!res.ok) {
    throw new Error(messageFromApiBody(res.status, data));
  }
  return data;
}

export async function apiGet<T>(path: string): Promise<T> {
  return apiRequest<T>(path);
}

/** GET that bypasses browser/proxy caches for volatile diagnostics/live-preview paths. */
export async function apiGetNoCache<T>(path: string): Promise<T> {
  return apiRequest<T>(path, {
    method: "GET",
    cache: "no-store",
    headers: {
      "Cache-Control": "no-cache, no-store, max-age=0",
      Pragma: "no-cache",
    },
  });
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** POST returning HTTP status (e.g. 202 queued) without throwing on 2xx. */
export async function apiPostWithStatus<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const headers = { "Content-Type": "application/json", ...buildAuthHeaders() };
  const res = await fetch(path, {
    method: "POST",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {} as T;
  if (text) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = {} as T;
    }
  }
  return { status: res.status, data };
}

export function buildAuthHeaders(): Record<string, string> {
  return {
    ...userBearer(),
    ...adminHeaders(),
    ...operatorHeaders(),
    ...researchAnonHeader(),
  };
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function apiDelete<T>(path: string, body?: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: "DELETE",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}
