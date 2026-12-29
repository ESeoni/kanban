// api/_lib/supabase-session.ts
//
// Server-only Supabase proxy helpers.
//
// The browser never receives the Supabase URL/project ref or publishable
// key. It also never receives the Supabase access/refresh tokens: those
// live in HttpOnly cookies and are only used by these API functions.
// Every database/RPC call still carries the visitor's access token, so
// Postgres RLS evaluates as that anonymous user.

const ACCESS_COOKIE = "kanban_access_token";
const REFRESH_COOKIE = "kanban_refresh_token";
const REFRESH_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

export interface SupabaseUser {
  id: string;
  is_anonymous?: boolean;
  [key: string]: unknown;
}

export interface SupabaseSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: SupabaseUser;
}

export interface ResolvedSession {
  session: SupabaseSession;
  setCookies: string[];
}

interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]+$/;

function isPlausibleToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 16 &&
    value.length <= 8192 &&
    TOKEN_PATTERN.test(value)
  );
}

function isPlausibleRefreshToken(value: unknown): value is string {
  // Supabase legacy refresh tokens are only 12 alphanumeric
  // characters; newer formats are longer. Refresh tokens travel in
  // a JSON body and an encodeURIComponent'd cookie, never in a
  // header, so only reject whitespace/control characters and absurd
  // lengths rather than assuming one opaque-token alphabet.
  return (
    typeof value === "string" &&
    value.length >= 8 &&
    value.length <= 8192 &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
  );
}

function getConfig(): SupabaseConfig {
  const rawUrl = process.env.SUPABASE_URL;
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;

  if (!rawUrl || !publishableKey) {
    throw new Error(
      "Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY/SUPABASE_ANON_KEY.",
    );
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("SUPABASE_URL is not a valid URL.");
  }

  const isLocalhost =
    url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    (url.protocol !== "https:" && !(isLocalhost && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "SUPABASE_URL must be an HTTPS origin with no path, query, or credentials.",
    );
  }

  // This proxy must never run with a secret/service-role key: that
  // would bypass the visitor RLS context the design depends on.
  if (publishableKey.startsWith("sb_secret_")) {
    throw new Error(
      "SUPABASE_PUBLISHABLE_KEY contains a secret key; use the publishable/anon key.",
    );
  }

  const keyParts = publishableKey.split(".");
  if (keyParts.length === 3) {
    try {
      const payload = keyParts[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = payload.padEnd(
        payload.length + ((4 - (payload.length % 4)) % 4),
        "=",
      );
      const claims = JSON.parse(atob(padded)) as Record<string, unknown>;
      if (claims.role === "service_role") {
        throw new Error(
          "SUPABASE_PUBLISHABLE_KEY contains a service-role key; use the publishable/anon key.",
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("service-role")) {
        throw error;
      }
      // New publishable keys are not JWTs; only the explicit
      // service_role claim above is a hard failure.
    }
  }

  return {
    url: url.origin,
    publishableKey,
  };
}

export async function supabaseFetch(
  path: string,
  init: RequestInit = {},
  accessToken?: string,
): Promise<Response> {
  if (
    !(
      path.startsWith("/rest/v1/") ||
      path.startsWith("/auth/v1/")
    ) ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    throw new Error("Refusing to call an unexpected Supabase path.");
  }

  if (accessToken !== undefined && !isPlausibleToken(accessToken)) {
    throw new Error("Refusing to send a malformed access token.");
  }

  const config = getConfig();
  const headers = new Headers(init.headers);

  // Callers may set Prefer/Content-Type, never credentials or routing
  // headers. Those are owned by this helper.
  headers.delete("authorization");
  headers.delete("apikey");
  headers.delete("cookie");
  headers.delete("host");
  headers.set("apikey", config.publishableKey);
  headers.set("Accept", "application/json");

  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(`${config.url}${path}`, {
    ...init,
    headers,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(10_000),
  });
}

function parseSession(value: unknown): SupabaseSession {
  if (!value || typeof value !== "object") {
    throw new Error("Supabase returned an invalid session.");
  }

  const session = value as Record<string, unknown>;
  const accessToken = session.access_token;
  const refreshToken = session.refresh_token;
  const user = session.user as Record<string, unknown> | undefined;

  if (
    !isPlausibleToken(accessToken) ||
    !isPlausibleRefreshToken(refreshToken) ||
    !user ||
    typeof user.id !== "string" ||
    !UUID_PATTERN.test(user.id)
  ) {
    const invalidFields = [
      !isPlausibleToken(accessToken) ? "access_token" : null,
      !isPlausibleRefreshToken(refreshToken) ? "refresh_token" : null,
      !user || typeof user.id !== "string" || !UUID_PATTERN.test(user.id)
        ? "user.id"
        : null,
    ].filter(Boolean);

    throw new Error(
      `Supabase returned an incomplete session (invalid: ${invalidFields.join(", ")}).`,
    );
  }

  return {
    accessToken,
    refreshToken,
    expiresIn:
      typeof session.expires_in === "number" &&
      Number.isFinite(session.expires_in)
        ? Math.min(86_400, Math.max(60, Math.floor(session.expires_in)))
        : 3600,
    user: user as SupabaseUser,
  };
}

async function readUpstreamError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  return text || response.statusText;
}

export class CaptchaVerificationError extends Error {
  constructor(message = "CAPTCHA verification failed.") {
    super(message);
    this.name = "CaptchaVerificationError";
  }
}

export function getTurnstileSiteKey(): string | null {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim();
  return siteKey || null;
}

export function isCaptchaRequired(): boolean {
  // Configuring a site key turns the gate on. On Vercel, require it
  // even if the env var was forgotten, so a public deployment fails
  // closed instead of silently creating anonymous users for bots.
  // Local development without a site key remains usable.
  return Boolean(getTurnstileSiteKey()) || process.env.VERCEL === "1";
}

export async function createAnonymousSession(
  captchaToken?: string,
): Promise<SupabaseSession> {
  const body = captchaToken
    ? {
        gotrue_meta_security: {
          captcha_token: captchaToken,
        },
      }
    : {};

  const response = await supabaseFetch("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const details = await readUpstreamError(response);

    if (
      response.status === 400 &&
      /captcha/i.test(details)
    ) {
      throw new CaptchaVerificationError();
    }

    throw new Error(
      `Anonymous sign-in failed (${response.status}): ${details}`,
    );
  }

  return parseSession(await response.json());
}

async function refreshSession(
  refreshToken: string,
): Promise<SupabaseSession | null> {
  const response = await supabaseFetch(
    "/auth/v1/token?grant_type=refresh_token",
    {
      method: "POST",
      body: JSON.stringify({ refresh_token: refreshToken }),
    },
  );

  if (!response.ok) {
    if (response.status >= 500) {
      throw new Error(
        `Supabase refresh failed (${response.status}): ${await readUpstreamError(response)}`,
      );
    }
    return null;
  }

  return parseSession(await response.json());
}

async function getUser(accessToken: string): Promise<SupabaseUser | null> {
  const response = await supabaseFetch(
    "/auth/v1/user",
    { method: "GET" },
    accessToken,
  );

  if (!response.ok) {
    if (response.status >= 500) {
      throw new Error(
        `Supabase user lookup failed (${response.status}): ${await readUpstreamError(response)}`,
      );
    }
    return null;
  }

  const user = (await response.json().catch(() => null)) as
    | SupabaseUser
    | null;
  return user &&
    typeof user.id === "string" &&
    UUID_PATTERN.test(user.id)
    ? user
    : null;
}

function parseCookies(request: Request): Map<string, string> {
  const cookies = new Map<string, string>();
  const header = request.headers.get("cookie");

  if (!header || header.length > 16_384) {
    return cookies;
  }

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;

    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    // First occurrence wins. Browsers order more-specific cookies
    // first; taking the last duplicate would let a less-specific
    // cookie tossed from another subdomain override the session.
    if (cookies.has(name)) continue;

    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }

  return cookies;
}

function isHttps(request: Request): boolean {
  if (new URL(request.url).protocol === "https:") return true;
  if (process.env.VERCEL !== "1") return false;

  const forwardedProto = request.headers.get("x-forwarded-proto");
  return forwardedProto?.split(",")[0]?.trim() === "https";
}

function cookie(
  request: Request,
  name: string,
  value: string,
  maxAge: number,
): string {
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];

  if (isHttps(request)) {
    attributes.push("Secure");
  }

  return attributes.join("; ");
}

export function sessionCookies(
  request: Request,
  session: SupabaseSession,
): string[] {
  return [
    cookie(request, ACCESS_COOKIE, session.accessToken, session.expiresIn),
    cookie(
      request,
      REFRESH_COOKIE,
      session.refreshToken,
      REFRESH_COOKIE_MAX_AGE,
    ),
  ];
}

export function clearSessionCookies(request: Request): string[] {
  return [
    cookie(request, ACCESS_COOKIE, "", 0),
    cookie(request, REFRESH_COOKIE, "", 0),
  ];
}

export async function resolveSession(
  request: Request,
): Promise<ResolvedSession | null> {
  const cookies = parseCookies(request);
  const accessToken = cookies.get(ACCESS_COOKIE);
  const refreshToken = cookies.get(REFRESH_COOKIE);

  if (accessToken) {
    const user = await getUser(accessToken);

    if (user) {
      return {
        session: {
          accessToken,
          refreshToken: refreshToken ?? "",
          expiresIn: 3600,
          user,
        },
        setCookies: [],
      };
    }
  }

  if (refreshToken) {
    const refreshed = await refreshSession(refreshToken);

    if (refreshed) {
      return {
        session: refreshed,
        setCookies: sessionCookies(request, refreshed),
      };
    }
  }

  return null;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  setCookies: string[] = [],
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    ...extraHeaders,
  });

  for (const setCookie of setCookies) {
    headers.append("Set-Cookie", setCookie);
  }

  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

export function assertSameOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");

  if (!origin) {
    return null;
  }

  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    if (
      originUrl.host === requestUrl.host &&
      originUrl.protocol === requestUrl.protocol
    ) {
      return null;
    }
  } catch {
    // Fall through to the rejection below.
  }

  return jsonResponse({ error: "Cross-origin request rejected." }, 403);
}

export function publicUser(user: SupabaseUser) {
  return {
    id: user.id,
    isAnonymous: user.is_anonymous === true,
  };
}

// Fast-path helpers for endpoints whose Supabase call itself validates the
// access token. PostgREST verifies the JWT signature/expiry and Postgres
// RLS authorizes the rows, so a separate GET /auth/v1/user round trip is
// redundant there. The decoded claims below are UNVERIFIED and must only
// be used for expiry routing and response labeling -- never for an
// authorization decision or as a database filter.

export interface SessionCookies {
  accessToken: string | null;
  refreshToken: string | null;
}

export function readSessionCookies(request: Request): SessionCookies {
  const cookies = parseCookies(request);
  return {
    accessToken: cookies.get(ACCESS_COOKIE) ?? null,
    refreshToken: cookies.get(REFRESH_COOKIE) ?? null,
  };
}

export interface UnverifiedAccessTokenClaims {
  userId: string;
  expiresAt: number;
  isAnonymous: boolean;
}

export function decodeUnverifiedAccessTokenClaims(
  accessToken: string,
): UnverifiedAccessTokenClaims | null {
  if (!isPlausibleToken(accessToken)) return null;

  const parts = accessToken.split(".");
  if (parts.length !== 3) return null;

  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload.padEnd(
      payload.length + ((4 - (payload.length % 4)) % 4),
      "=",
    );
    const claims = JSON.parse(atob(padded)) as Record<string, unknown>;

    if (
      typeof claims.sub !== "string" ||
      !UUID_PATTERN.test(claims.sub) ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp)
    ) {
      return null;
    }

    return {
      userId: claims.sub,
      expiresAt: claims.exp,
      isAnonymous: claims.is_anonymous === true,
    };
  } catch {
    return null;
  }
}

export async function refreshSessionToken(
  refreshToken: string,
): Promise<SupabaseSession | null> {
  return refreshSession(refreshToken);
}

export interface FastSessionResult {
  response: Response;
  setCookies: string[];
}

// Run one Supabase operation without first calling GET /auth/v1/user.
// The operation itself is the authorization check: PostgREST verifies
// the access token and Postgres RLS authorizes the rows. Unverified
// claims are used only to avoid sending a token that already looks
// expired. If Supabase rejects the current token, refresh once and
// retry the operation once with the rotated session.
export async function withFastSession(
  request: Request,
  operation: (accessToken: string) => Promise<Response>,
): Promise<FastSessionResult | null> {
  const { accessToken, refreshToken } = readSessionCookies(request);

  if (accessToken) {
    const claims = decodeUnverifiedAccessTokenClaims(accessToken);
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (claims && claims.expiresAt > nowSeconds + 30) {
      const response = await operation(accessToken);

      if (response.status !== 401) {
        return { response, setCookies: [] };
      }

      // Expired/revoked/forged token. A 403 is left alone: it can be
      // an RLS denial, and retrying a mutation after refresh would
      // not change authorization. Fall through to the
      // separate HttpOnly refresh cookie.
      await response.body?.cancel().catch(() => undefined);
    }
  }

  if (!refreshToken) {
    return null;
  }

  const refreshed = await refreshSession(refreshToken);
  if (!refreshed) {
    return null;
  }

  return {
    response: await operation(refreshed.accessToken),
    setCookies: sessionCookies(request, refreshed),
  };
}

// Direct-call hardening for JSON endpoints. This rejects oversized or
// non-JSON bodies before endpoint validation. It returns null for an
// invalid body; callers turn that into a generic 400. With allowEmpty,
// a truly empty POST body is treated as {} (used by initialize-board
// for returning visitors).
export async function readJsonObject(
  request: Request,
  options: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<Record<string, unknown> | null> {
  const maxBytes = options.maxBytes ?? 65_536;
  const contentLength = request.headers.get("content-length");

  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (
      !Number.isSafeInteger(declaredLength) ||
      declaredLength < 0 ||
      declaredLength > maxBytes
    ) {
      return null;
    }
  }

  if (!request.body) {
    return options.allowEmpty ? {} : null;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }

  if (!text.trim()) {
    return options.allowEmpty ? {} : null;
  }

  const contentType = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();

  if (contentType !== "application/json") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  return parsed as Record<string, unknown>;
}

export function hasOnlyKeys(
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
): boolean {
  const allowed = new Set(allowedKeys);
  return Object.keys(body).every(key => allowed.has(key));
}

export function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1) return false;

  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
