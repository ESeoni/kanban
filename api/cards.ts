// api/cards.ts — DRAFT, untested in your project
// POST /api/cards creates a card; PATCH /api/cards updates an existing
// card for edits and drag-and-drop moves; DELETE /api/cards deletes
// one card with { id }, or every card for this visitor with { all: true }.
// user_id is never accepted from
// the browser (defaults to auth.uid(); RLS + the composite assignee FK
// do the isolation). New-card position appends after the column's
// current max so new cards land at the bottom.

import {
  assertSameOrigin,
  clearSessionCookies,
  hasOnlyKeys,
  isValidDateOnly,
  jsonResponse,
  readJsonObject,
  supabaseFetch,
  withFastSession,
} from "./_lib/supabase-session.js";

const STATUSES = new Set(["todo", "in_progress", "in_review", "done"]);
const PRIORITIES = new Set(["low", "medium", "high"]);
const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_POSITION = 1_000_000_000;

export async function POST(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readJsonObject(request);
    if (
      !body ||
      !hasOnlyKeys(body, [
        "title",
        "description",
        "status",
        "priority",
        "due_date",
        "assignee_id",
      ])
    ) {
      return jsonResponse({ error: "Invalid card request." }, 400);
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const status = typeof body.status === "string" ? body.status : "";

    if (!title || title.length > 255 || !STATUSES.has(status)) {
      return jsonResponse(
        { error: "title (1-255 chars) and a valid status are required." },
        400,
      );
    }

    let description: string | null = null;
    if ("description" in body && body.description !== null) {
      if (
        typeof body.description !== "string" ||
        body.description.trim().length > MAX_DESCRIPTION_LENGTH
      ) {
        return jsonResponse(
          {
            error: `description must be at most ${MAX_DESCRIPTION_LENGTH} characters or null.`,
          },
          400,
        );
      }
      description = body.description.trim() || null;
    }

    let priority: string | null = "medium";
    if ("priority" in body) {
      if (
        body.priority !== null &&
        (typeof body.priority !== "string" || !PRIORITIES.has(body.priority))
      ) {
        return jsonResponse(
          { error: "priority must be low, medium, high, or null." },
          400,
        );
      }
      priority = body.priority;
    }

    let dueDate: string | null = null;
    if ("due_date" in body && body.due_date !== null) {
      if (
        typeof body.due_date !== "string" ||
        !isValidDateOnly(body.due_date)
      ) {
        return jsonResponse(
          { error: "due_date must be a real YYYY-MM-DD date or null." },
          400,
        );
      }
      dueDate = body.due_date;
    }

    let assigneeId: string | null = null;
    if ("assignee_id" in body && body.assignee_id !== null) {
      if (
        typeof body.assignee_id !== "string" ||
        !UUID.test(body.assignee_id)
      ) {
        return jsonResponse(
          { error: "assignee_id must be a UUID or null." },
          400,
        );
      }
      assigneeId = body.assignee_id;
    }

    const result = await withFastSession(request, async token => {
      // Append position: current max in this column + 1 (RLS scopes
      // to owner). Returning an auth failure here lets withFastSession
      // refresh and retry the whole create once.
      let position = 0;
      const maxRes = await supabaseFetch(
        `/rest/v1/user_items?select=position&status=eq.${encodeURIComponent(status)}&order=position.desc&limit=1`,
        { method: "GET" },
        token,
      );

      if (!maxRes.ok) {
        // Auth failures let withFastSession refresh/retry. Other
        // failures must not silently create a card at position 0.
        return maxRes;
      }

      if (maxRes.ok) {
        const rows = (await maxRes.json()) as Array<{ position?: number }>;
        if (typeof rows[0]?.position === "number") {
          position = rows[0].position + 1;
        }
      }

      return supabaseFetch(
        "/rest/v1/user_items?select=id,title,description,status,priority,due_date,assignee_id,position,created_at,updated_at",
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            title,
            description,
            status,
            priority,
            due_date: dueDate,
            assignee_id: assigneeId,
            position,
          }),
        },
        token,
      );
    });

    if (!result) {
      return jsonResponse(
        { error: "Anonymous session is missing or expired." },
        401,
        clearSessionCookies(request),
      );
    }

    const upstream = result.response;
    const timing = {
      "Server-Timing": `create-card;dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Card insert failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        { error: "Could not create the card." },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    return jsonResponse(
      { card: rows[0] ?? null },
      201,
      result.setCookies,
      timing,
    );
  } catch (error) {
    console.error("Cards proxy failed.", error);
    return jsonResponse({ error: "Could not create the card." }, 502);
  }
}

// PATCH handler. DRAFT — untested in your project.
//
// PATCH /api/cards  { id, title?, description?, status?, priority?,
//                     due_date?, assignee_id?, position? }
// One endpoint covers both jobs that are still local-only:
//   - football click-to-edit  -> send the dialog fields
//   - drag-and-drop move      -> send { id, status, position }
// Only allowlisted fields are forwarded; user_id is never accepted.
// RLS scopes the update to the cookie-session visitor, so a card id
// belonging to someone else simply matches no row and returns 404 —
// same answer as a nonexistent id, which leaks nothing.
// Absent field = leave unchanged. Explicit null clears
// description / due_date / assignee_id / priority.

export async function PATCH(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readJsonObject(request);
    const id = typeof body?.id === "string" ? body.id : "";
    if (
      !body ||
      !hasOnlyKeys(body, [
        "id",
        "title",
        "description",
        "status",
        "priority",
        "due_date",
        "assignee_id",
        "position",
      ]) ||
      !UUID.test(id)
    ) {
      return jsonResponse(
        { error: "A valid card id is required." },
        400,
      );
    }

    const patch: Record<string, unknown> = {};

    if ("title" in body) {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title || title.length > 255) {
        return jsonResponse(
          { error: "title must be 1-255 chars." },
          400,
        );
      }
      patch.title = title;
    }
    if ("description" in body) {
      if (
        body.description !== null &&
        (typeof body.description !== "string" ||
          body.description.trim().length > MAX_DESCRIPTION_LENGTH)
      ) {
        return jsonResponse(
          {
            error: `description must be at most ${MAX_DESCRIPTION_LENGTH} characters or null.`,
          },
          400,
        );
      }
      patch.description =
        typeof body.description === "string"
          ? body.description.trim() || null
          : null;
    }
    if ("status" in body) {
      if (typeof body.status !== "string" || !STATUSES.has(body.status)) {
        return jsonResponse(
          { error: "status must be a valid column." },
          400,
        );
      }
      patch.status = body.status;
    }
    if ("priority" in body) {
      if (
        body.priority !== null &&
        (typeof body.priority !== "string" || !PRIORITIES.has(body.priority))
      ) {
        return jsonResponse(
          { error: "priority must be low, medium, high, or null." },
          400,
        );
      }
      patch.priority = body.priority;
    }
    if ("due_date" in body) {
      if (
        body.due_date !== null &&
        (typeof body.due_date !== "string" ||
          !isValidDateOnly(body.due_date))
      ) {
        return jsonResponse(
          { error: "due_date must be a real YYYY-MM-DD date or null." },
          400,
        );
      }
      patch.due_date = body.due_date;
    }
    if ("assignee_id" in body) {
      if (
        body.assignee_id !== null &&
        (typeof body.assignee_id !== "string" || !UUID.test(body.assignee_id))
      ) {
        return jsonResponse(
          { error: "assignee_id must be a UUID or null." },
          400,
        );
      }
      // The composite FK still rejects another owner's assignee.
      patch.assignee_id = body.assignee_id;
    }
    if ("position" in body) {
      if (
        typeof body.position !== "number" ||
        !Number.isFinite(body.position) ||
        Math.abs(body.position) > MAX_POSITION
      ) {
        return jsonResponse(
          { error: "position must be a finite number in range." },
          400,
        );
      }
      patch.position = body.position;
    }

    if (Object.keys(patch).length === 0) {
      return jsonResponse(
        { error: "Nothing to update." },
        400,
      );
    }

    const result = await withFastSession(request, token =>
      supabaseFetch(
        `/rest/v1/user_items?id=eq.${encodeURIComponent(id)}` +
          "&select=id,title,description,status,priority,due_date,assignee_id,position,created_at,updated_at",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(patch),
        },
        token,
      ),
    );

    if (!result) {
      return jsonResponse(
        { error: "Anonymous session is missing or expired." },
        401,
        clearSessionCookies(request),
      );
    }

    const upstream = result.response;
    const timing = {
      "Server-Timing": `update-card;dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Card update failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        { error: "Could not update the card." },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    if (rows.length === 0) {
      // Not yours or doesn't exist — deliberately indistinguishable.
      return jsonResponse(
        { error: "Card not found." },
        404,
        result.setCookies,
        timing,
      );
    }
    return jsonResponse({ card: rows[0] }, 200, result.setCookies, timing);
  } catch (error) {
    console.error("Cards PATCH proxy failed.", error);
    return jsonResponse({ error: "Could not update the card." }, 502);
  }
}

// DELETE handler. DRAFT — untested in your project.
//
// DELETE /api/cards  { id } or { all: true }
// RLS scopes the delete to the cookie-session visitor. A card id
// belonging to someone else matches no row and returns the same 404
// as a nonexistent id.

export async function DELETE(request: Request): Promise<Response> {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const startedAt = performance.now();

  try {
    const body = await readJsonObject(request);
    const id = typeof body?.id === "string" ? body.id : "";
    const clearAll = body?.all === true;

    if (
      !body ||
      !hasOnlyKeys(body, ["id", "all"]) ||
      (clearAll && "id" in body) ||
      ("all" in body && body.all !== true) ||
      (!clearAll && !UUID.test(id))
    ) {
      return jsonResponse(
        { error: "A valid card id is required." },
        400,
      );
    }

    const result = await withFastSession(request, token =>
      supabaseFetch(
        clearAll
          ? "/rest/v1/user_items?user_id=not.is.null&select=id"
          : `/rest/v1/user_items?id=eq.${encodeURIComponent(id)}&select=id`,
        {
          method: "DELETE",
          headers: { Prefer: "return=representation" },
        },
        token,
      ),
    );

    if (!result) {
      return jsonResponse(
        { error: "Anonymous session is missing or expired." },
        401,
        clearSessionCookies(request),
      );
    }

    const upstream = result.response;
    const timing = {
      "Server-Timing": `${clearAll ? "clear-cards" : "delete-card"};dur=${(performance.now() - startedAt).toFixed(1)}`,
    };

    if (!upstream.ok) {
      console.error(
        `Card delete failed (${upstream.status}): ${await upstream.text().catch(() => "")}`,
      );
      return jsonResponse(
        {
          error: clearAll
            ? "Could not clear the board."
            : "Could not delete the card.",
        },
        502,
        result.setCookies,
        timing,
      );
    }

    const rows = (await upstream.json()) as unknown[];
    if (!clearAll && rows.length === 0) {
      return jsonResponse(
        { error: "Card not found." },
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
    console.error("Cards DELETE proxy failed.", error);
    return jsonResponse({ error: "Could not delete the card." }, 502);
  }
}
