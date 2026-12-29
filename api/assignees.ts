// api/assignees.ts
// POST   /api/assignees  { display_name, color? }
// PATCH  /api/assignees  { id, display_name?, color? }
// DELETE /api/assignees  { id } or { all: true }
//
// Manages simulated assignees for the cookie-session visitor. owner_id
// is never accepted from the browser: inserts default it to auth.uid(),
// and RLS scopes updates/deletes to the visitor's own rows. Before
// deleting, assigned cards are explicitly unassigned; the composite
// foreign key is a second safeguard. Cards are never deleted here.

import {
  assertSameOrigin,
  clearSessionCookies,
  hasOnlyKeys,
  jsonResponse,
  readJsonObject,
  withFastSession,
  supabaseFetch,
} from "./_lib/supabase-session.js";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;


function validDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const displayName = value.trim();
  return displayName && displayName.length <= 80 ? displayName : null;
}

async function readBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  return readJsonObject(request);
}

function sessionExpired(request: Request): Response {
  return jsonResponse(
    { error: "Anonymous session is missing or expired." },
    401,
    clearSessionCookies(request),
  );
}

export async function POST(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readBody(request);
    if (!body || !hasOnlyKeys(body, ["display_name", "color"])) {
      return jsonResponse({ error: "Invalid team-member request." }, 400);
    }

    const displayName = validDisplayName(body.display_name);
    let color = "#14532d";
    if ("color" in body) {
      if (typeof body.color !== "string" || !HEX_COLOR.test(body.color)) {
        return jsonResponse(
          { error: "color must be a #rrggbb hex color." },
          400,
        );
      }
      color = body.color;
    }

    if (!displayName) {
      return jsonResponse(
        { error: "display_name must be 1-80 characters." },
        400,
      );
    }

    const result = await withFastSession(request, token =>
      supabaseFetch(
        "/rest/v1/simulated_assignees?select=id,display_name,color,created_at",
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ display_name: displayName, color }),
        },
        token,
      ),
    );

    if (!result) return sessionExpired(request);

    const upstream = result.response;
    const timing = {
      "Server-Timing": `create-assignee;dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Assignee insert failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        { error: "Could not create the team member." },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    return jsonResponse(
      { assignee: rows[0] ?? null },
      201,
      result.setCookies,
      timing,
    );
  } catch (error) {
    console.error("Assignees proxy failed.", error);
    return jsonResponse({ error: "Could not create the team member." }, 502);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readBody(request);
    const id = typeof body?.id === "string" ? body.id : "";

    if (
      !body ||
      !hasOnlyKeys(body, ["id", "display_name", "color"]) ||
      !UUID.test(id)
    ) {
      return jsonResponse({ error: "A valid assignee id is required." }, 400);
    }

    const updates: Record<string, string> = {};

    if (Object.hasOwn(body ?? {}, "display_name")) {
      const displayName = validDisplayName(body?.display_name);
      if (!displayName) {
        return jsonResponse(
          { error: "display_name must be 1-80 characters." },
          400,
        );
      }
      updates.display_name = displayName;
    }

    if (Object.hasOwn(body ?? {}, "color")) {
      if (typeof body?.color !== "string" || !HEX_COLOR.test(body.color)) {
        return jsonResponse(
          { error: "color must be a #rrggbb hex color." },
          400,
        );
      }
      updates.color = body.color;
    }

    if (!Object.keys(updates).length) {
      return jsonResponse(
        { error: "Provide display_name and/or color to update." },
        400,
      );
    }

    const result = await withFastSession(request, token =>
      supabaseFetch(
        `/rest/v1/simulated_assignees?id=eq.${encodeURIComponent(id)}&select=id,display_name,color,created_at`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(updates),
        },
        token,
      ),
    );

    if (!result) return sessionExpired(request);

    const upstream = result.response;
    const timing = {
      "Server-Timing": `update-assignee;dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Assignee update failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        { error: "Could not update the team member." },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    if (!rows.length) {
      return jsonResponse(
        { error: "Team member not found." },
        404,
        result.setCookies,
        timing,
      );
    }

    return jsonResponse(
      { assignee: rows[0] },
      200,
      result.setCookies,
      timing,
    );
  } catch (error) {
    console.error("Assignees proxy failed.", error);
    return jsonResponse({ error: "Could not update the team member." }, 502);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readBody(request);
    const id = typeof body?.id === "string" ? body.id : "";
    const clearAll = body?.all === true;

    if (
      !body ||
      !hasOnlyKeys(body, ["id", "all"]) ||
      (clearAll && "id" in body) ||
      ("all" in body && body.all !== true) ||
      (!clearAll && !UUID.test(id))
    ) {
      return jsonResponse({ error: "A valid assignee id is required." }, 400);
    }

    const result = await withFastSession(request, async token => {
      const unassignResponse = await supabaseFetch(
        clearAll
          ? "/rest/v1/user_items?assignee_id=not.is.null"
          : `/rest/v1/user_items?assignee_id=eq.${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ assignee_id: null }),
        },
        token,
      );

      if (!unassignResponse.ok) return unassignResponse;

      return supabaseFetch(
        clearAll
          ? "/rest/v1/simulated_assignees?id=not.is.null&select=id"
          : `/rest/v1/simulated_assignees?id=eq.${encodeURIComponent(id)}&select=id`,
        {
          method: "DELETE",
          headers: { Prefer: "return=representation" },
        },
        token,
      );
    });

    if (!result) return sessionExpired(request);

    const upstream = result.response;
    const timing = {
      "Server-Timing": `${clearAll ? "clear-assignees" : "delete-assignee"};dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Assignee delete failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        {
          error: clearAll
            ? "Could not clear the team members."
            : "Could not delete the team member.",
        },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    if (!clearAll && !rows.length) {
      return jsonResponse(
        { error: "Team member not found." },
        404,
        result.setCookies,
        timing,
      );
    }

    return jsonResponse(
      clearAll
        ? { deleted: true, all: true, count: rows.length }
        : { deleted: true, id },
      200,
      result.setCookies,
      timing,
    );
  } catch (error) {
    console.error("Assignees proxy failed.", error);
    return jsonResponse({ error: "Could not delete the team member." }, 502);
  }
}
