// public/board-api.js
//
// The browser talks only to this app's TypeScript API. It never receives
// the Supabase URL/project ref, publishable key, access token, or refresh
// token. Session cookies are HttpOnly and same-origin.
//
// Returning visitors load without CAPTCHA. Only creating a brand-new
// anonymous session requires a Cloudflare Turnstile token; Supabase
// verifies that token server-side using the secret configured in its
// Bot and Abuse Protection settings.

let turnstileScriptPromise = null;

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");

  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    // Keep body null for non-JSON error responses.
  }

  if (!response.ok) {
    const error = new Error(
      body?.error || `Request failed (${response.status}).`,
    );
    error.status = response.status;
    error.body = body;
    throw error;
  }

  return body;
}

function loadTurnstileScript() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileScriptPromise) return turnstileScriptPromise;

  turnstileScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        reject(new Error("Turnstile did not initialize."));
      }
    };
    script.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error("Could not load the verification check."));
    };
    document.head.append(script);
  });

  return turnstileScriptPromise;
}

async function requestTurnstileToken(siteKey) {
  if (!siteKey) {
    throw new Error("Board verification is not configured.");
  }

  const turnstile = await loadTurnstileScript();

  return new Promise((resolve, reject) => {
    const overlay = document.createElement("div");
    overlay.className = "captcha-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "captcha-title");

    const card = document.createElement("div");
    card.className = "captcha-card";

    const title = document.createElement("h2");
    title.id = "captcha-title";
    title.textContent = "One quick check";

    const message = document.createElement("p");
    message.textContent =
      "Verify you’re human before we create your anonymous board. " +
      "Returning visitors won’t see this again unless their session expires.";

    const widgetContainer = document.createElement("div");
    widgetContainer.className = "captcha-widget";

    const errorMessage = document.createElement("p");
    errorMessage.className = "captcha-error";
    errorMessage.setAttribute("role", "alert");

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "captcha-cancel";
    cancelButton.textContent = "Cancel";

    card.append(title, message, widgetContainer, errorMessage, cancelButton);
    overlay.append(card);
    document.body.append(overlay);
    cancelButton.focus();

    let settled = false;
    let widgetId = null;

    function cleanup() {
      if (widgetId !== null) {
        try {
          turnstile.remove(widgetId);
        } catch {
          // The widget may already be gone if the script was blocked.
        }
      }
      overlay.remove();
    }

    function finish(callback, value) {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    }

    cancelButton.addEventListener("click", () => {
      finish(reject, new Error("Verification was cancelled."));
    });

    try {
      widgetId = turnstile.render(widgetContainer, {
        sitekey: siteKey,
        theme: "auto",
        size: "flexible",
        callback: token => finish(resolve, token),
        "expired-callback": () => {
          errorMessage.textContent =
            "That verification expired. Please complete the new check.";
          if (widgetId !== null) turnstile.reset(widgetId);
        },
        "error-callback": () => {
          errorMessage.textContent =
            "The verification check ran into a problem. Please try again.";
          if (widgetId !== null) turnstile.reset(widgetId);
        },
      });
    } catch (error) {
      finish(reject, error);
    }
  });
}

async function initialize() {
  let captchaToken;

  // The first request reuses/refreshes an existing session when one
  // exists. The API returns 428 only when it would otherwise need to
  // create a new anonymous Supabase user.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await apiFetch("/api/initialize-board", {
        method: "POST",
        body: captchaToken
          ? JSON.stringify({ captcha_token: captchaToken })
          : undefined,
      });
    } catch (error) {
      if (error.status !== 428 || !error.body?.captcha_required) {
        throw error;
      }

      captchaToken = await requestTurnstileToken(
        error.body.turnstile_site_key,
      );
    }
  }

  throw new Error("Verification failed. Please reload and try again.");
}

export function initializeDemoBoard() {
  // Serialize first-visit initialization across tabs so two tabs do not
  // race to create two different anonymous users or show two checks.
  if (navigator.locks?.request) {
    return navigator.locks.request("kanban-initialize", initialize);
  }

  return initialize();
}
