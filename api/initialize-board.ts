// api/initialize-board.ts
//
// POST /api/initialize-board
//
// Fast startup path: one browser request and, for a returning visitor,
// one Supabase request.
//
// Security model:
// - Tokens stay in HttpOnly cookies; the browser never sees the Supabase
//   URL/project ref, publishable key, access token, or refresh token.
// - We decode the access token WITHOUT verifying it only to decide
//   whether it looks expired and to label the response.
// - The actual authorization check is the RPC call itself: PostgREST
//   verifies the JWT, and public.get_or_initialize_board() runs as
//   SECURITY INVOKER so RLS applies as that anonymous user.
// - If PostgREST rejects the token, we refresh once and retry. A forged
//   or revoked token therefore gets no data; it only earns a refresh
//   attempt with the separate HttpOnly refresh cookie.

import {
  assertSameOrigin,
  CaptchaVerificationError,
  createAnonymousSession,
  getTurnstileSiteKey,
  hasOnlyKeys,
  isCaptchaRequired,
  decodeUnverifiedAccessTokenClaims,
  jsonResponse,
  readJsonObject,
  readSessionCookies,
  refreshSessionToken,
  sessionCookies,
  supabaseFetch,
  type SupabaseSession,
} from "./_lib/supabase-session.js";

interface BoardPayload {
  profile: unknown;
  assignees: unknown[];
  items: unknown[];
}

interface InitializedBoard {
  board: BoardPayload;
  user: { id: string; isAnonymous: boolean };
  setCookies: string[];
}

const EXPIRY_SKEW_SECONDS = 30;

async function fetchBoard(
  accessToken: string,
): Promise<BoardPayload | null> {
  const response = await supabaseFetch(
    "/rest/v1/rpc/get_or_initialize_board",
    {
      method: "POST",
      body: "{}",
    },
    accessToken,
  );

  // Invalid/expired/revoked access token. The caller may refresh once.
  if (response.status === 401 || response.status === 403) {
    return null;
  }

  if (!response.ok) {
    const details = await response.text().catch(() => "");
    throw new Error(
      `get_or_initialize_board RPC failed (${response.status}): ${details}`,
    );
  }

  const board = (await response.json()) as Partial<BoardPayload>;

  if (!Array.isArray(board.assignees) || !Array.isArray(board.items)) {
    throw new Error("Supabase returned an invalid board payload.");
  }

  return {
    profile: board.profile ?? null,
    assignees: board.assignees,
    items: board.items,
  };
}

async function boardForSession(
  request: Request,
  session: SupabaseSession,
): Promise<InitializedBoard> {
  const board = await fetchBoard(session.accessToken);

  if (!board) {
    throw new Error("Supabase rejected a newly issued session.");
  }

  return {
    board,
    user: {
      id: session.user.id,
      isAnonymous: session.user.is_anonymous === true,
    },
    setCookies: sessionCookies(request, session),
  };
}

async function tryExistingSession(
  request: Request,
): Promise<InitializedBoard | null> {
  const { accessToken, refreshToken } = readSessionCookies(request);

  if (accessToken) {
    const claims = decodeUnverifiedAccessTokenClaims(accessToken);
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (claims && claims.expiresAt > nowSeconds + EXPIRY_SKEW_SECONDS) {
      const board = await fetchBoard(accessToken);

      if (board) {
        return {
          board,
          user: {
            id: claims.userId,
            isAnonymous: claims.isAnonymous,
          },
          setCookies: [],
        };
      }
      // Token looked unexpired but Supabase rejected it: revoked,
      // forged, or otherwise invalid. Fall through to refresh.
    }
  }

  if (refreshToken) {
    const refreshed = await refreshSessionToken(refreshToken);

    if (refreshed) {
      return boardForSession(request, refreshed);
    }
  }

  return null;
}

export async function POST(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readJsonObject(request, { allowEmpty: true });
    if (
      !body ||
      !hasOnlyKeys(body, ["captcha_token"]) ||
      ("captcha_token" in body &&
        (typeof body.captcha_token !== "string" ||
          body.captcha_token.length === 0 ||
          body.captcha_token.length > 4096))
    ) {
      return jsonResponse({ error: "Invalid initialize request." }, 400);
    }

    const captchaToken =
      typeof body.captcha_token === "string"
        ? body.captcha_token
        : undefined;

    let initialized = await tryExistingSession(request);

    if (!initialized) {
      if (isCaptchaRequired() && !captchaToken) {
        const siteKey = getTurnstileSiteKey();

        if (!siteKey) {
          console.error(
            "TURNSTILE_SITE_KEY is required on Vercel but is not configured.",
          );
          return jsonResponse(
            { error: "Board verification is not configured." },
            503,
          );
        }

        return jsonResponse(
          {
            captcha_required: true,
            turnstile_site_key: siteKey,
            error: "Verification is required before creating a board.",
          },
          428,
        );
      }

      try {
        initialized = await boardForSession(
          request,
          await createAnonymousSession(captchaToken),
        );
      } catch (error) {
        if (error instanceof CaptchaVerificationError) {
          return jsonResponse(
            {
              captcha_required: true,
              turnstile_site_key: getTurnstileSiteKey(),
              error: "Verification failed. Please try again.",
            },
            428,
          );
        }
        throw error;
      }
    }

    const durationMs = Math.max(0, performance.now() - startedAt);

    return jsonResponse(
      {
        user: {
          ...initialized.user,
          profile: initialized.board.profile,
        },
        assignees: initialized.board.assignees,
        items: initialized.board.items,
      },
      200,
      initialized.setCookies,
      {
        "Server-Timing": `initialize;dur=${durationMs.toFixed(1)}`,
      },
    );
  } catch (error) {
    console.error("Initialize-board proxy failed.", error);
    return jsonResponse({ error: "Could not load the board." }, 502);
  }
}
