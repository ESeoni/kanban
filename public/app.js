import { initializeDemoBoard } from "./board-api.js";

async function startBoard() {
  if ("scrollRestoration" in history) {
    history.scrollRestoration = "manual";
  }
  if (boardElement) boardElement.scrollLeft = 0;

  const loadingStartedAt = performance.now();
  boardElement?.setAttribute("aria-busy", "true");

  try {
    const board = await initializeDemoBoard();

    console.log("Anonymous user:", board.user.id);
    console.log("Assignees:", board.assignees);
    console.log("Cards:", board.items);

    teamMembers = board.assignees ?? [];

    document
      .querySelectorAll(".card-row")
      .forEach(row => row.remove());

    cardsById.clear();

    for (const item of board.items ?? []) {
      renderCard(item);
    }

    boardLoaded = true;
    updateClearAllCardsButton();

    document
      .querySelectorAll(".new-card-button")
      .forEach(button => {
        button.disabled = false;
      });

    // Keep the loading screen visible just long enough to avoid a flash.
    const elapsed = performance.now() - loadingStartedAt;
    const remaining = Math.max(0, 350 - elapsed);

    await new Promise(resolve => setTimeout(resolve, remaining));

    console.log(
      "Board rendered; hiding loader",
      boardLoading,
      document.getElementById("board-loading")
    );

    const loadingOverlay = document.getElementById("board-loading");
    loadingOverlay?.classList.add("is-hidden");

    window.setTimeout(() => {
      loadingOverlay?.remove();
    }, 300);

    window.setTimeout(() => {
      boardLoading?.remove();
    }, 300);


  } catch (error) {
    console.error("Could not start the board:", error);

    boardLoadingMessage.textContent =
      "We couldn’t load your board.";
    boardRetryButton.hidden = false;
  } finally {
    boardElement?.setAttribute("aria-busy", "false");
  }
}

// Smooth pointer-based drag-and-drop.
//
// Mouse and pen drag after a short movement. Touch drag starts after
// a long press, so a normal swipe can still scroll the board/column.
// The solid clone follows the pointer. The original row becomes a
// same-size placeholder that moves through the columns, displacing the
// other cards with a short FLIP animation to show the drop position.

let dragCandidate = null;
let activeDrag = null;

function positionBetween(previousCard, nextCard) {
  if (previousCard && nextCard) {
    return (previousCard.position + nextCard.position) / 2;
  }

  if (previousCard) return previousCard.position + 1;
  if (nextCard) return nextCard.position - 1;
  return 1000;
}

function animateDisplacedCards(beforeRects) {
  for (const [row, before] of beforeRects) {
    if (!row.isConnected || row === activeDrag?.row) continue;

    const after = row.getBoundingClientRect();
    const deltaX = before.left - after.left;
    const deltaY = before.top - after.top;
    if (!deltaX && !deltaY) continue;

    row.style.transition = "none";
    row.style.transform = `translate(${deltaX}px, ${deltaY}px)`;

    requestAnimationFrame(() => {
      row.style.transition = "transform 180ms ease";
      row.style.transform = "";

      window.setTimeout(() => {
        row.style.transition = "";
      }, 200);
    });
  }
}

function movePlaceholder(tbody, beforeRow) {
  const row = activeDrag.row;
  const spacer = tbody.querySelector(".spacer-row");
  const reference = beforeRow ?? spacer;

  if (row.parentElement === tbody && row.nextElementSibling === reference) {
    return;
  }

  const beforeRects = new Map(
    [...document.querySelectorAll(".card-row:not(.drag-placeholder)")].map(
      cardRow => [cardRow, cardRow.getBoundingClientRect()]
    )
  );

  tbody.insertBefore(row, reference);
  animateDisplacedCards(beforeRects);
}

function updateDropPlaceholder(clientX, clientY) {
  const tables = [...document.querySelectorAll("table[data-status]")];
  const table = tables.find(candidate => {
    const rect = candidate.getBoundingClientRect();
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  });

  if (!table) return;

  const tbody = table.querySelector(".drop-zone");
  if (!tbody) return;

  activeDrag.targetTbody = tbody;

  const rows = [
    ...tbody.querySelectorAll(".card-row:not(.drag-placeholder)"),
  ];
  const beforeRow = rows.find(row => {
    const rect = row.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2;
  });

  movePlaceholder(tbody, beforeRow ?? null);
}

function positionDragGhost(clientX, clientY) {
  const { ghost, offsetX, offsetY } = activeDrag;
  ghost.style.transform =
    `translate3d(${clientX - offsetX}px, ${clientY - offsetY}px, 0) ` +
    "rotate(1deg) scale(1.02)";
}

function autoScrollDragColumn() {
  if (!activeDrag) return;

  // On narrow screens the board itself scrolls sideways. Scroll it
  // when the dragged card approaches either edge so another column
  // can come into view without releasing the card.
  const board = document.querySelector(".board");
  if (board && board.scrollWidth > board.clientWidth) {
    const boardRect = board.getBoundingClientRect();
    const boardEdge = 48;
    let boardDelta = 0;

    if (activeDrag.clientX < boardRect.left + boardEdge) {
      boardDelta = -Math.ceil(
        (boardRect.left + boardEdge - activeDrag.clientX) / 4
      );
    } else if (activeDrag.clientX > boardRect.right - boardEdge) {
      boardDelta = Math.ceil(
        (activeDrag.clientX - (boardRect.right - boardEdge)) / 4
      );
    }

    if (boardDelta) {
      board.scrollLeft += boardDelta;
      updateDropPlaceholder(activeDrag.clientX, activeDrag.clientY);
    }
  }

  const tbody = activeDrag.targetTbody;
  if (tbody) {
    const rect = tbody.getBoundingClientRect();
    const edge = 56;
    let delta = 0;

    if (activeDrag.clientY < rect.top + edge) {
      delta = -Math.ceil((rect.top + edge - activeDrag.clientY) / 4);
    } else if (activeDrag.clientY > rect.bottom - edge) {
      delta = Math.ceil((activeDrag.clientY - (rect.bottom - edge)) / 4);
    }

    if (delta) {
      tbody.scrollTop += delta;
      updateDropPlaceholder(activeDrag.clientX, activeDrag.clientY);
    }
  }

  activeDrag.scrollFrame = requestAnimationFrame(autoScrollDragColumn);
}

function startCardDrag(candidate, event) {
  const row = candidate.row;
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);

  ghost.removeAttribute("id");
  ghost.classList.remove("drag-placeholder");
  ghost.classList.add("drag-ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;

  activeDrag = {
    row,
    ghost,
    pointerId: candidate.pointerId,
    offsetX: candidate.startX - rect.left,
    offsetY: candidate.startY - rect.top,
    clientX: event.clientX,
    clientY: event.clientY,
    originalParent: row.parentElement,
    originalNextSibling: row.nextElementSibling,
    targetTbody: row.parentElement,
    scrollFrame: null,
  };

  row.classList.add("drag-placeholder");
  document.body.classList.add("dragging-card");
  document.body.append(ghost);
  positionDragGhost(event.clientX, event.clientY);
  updateDropPlaceholder(event.clientX, event.clientY);
  activeDrag.scrollFrame = requestAnimationFrame(autoScrollDragColumn);
}

function clearDragCandidate() {
  if (dragCandidate?.longPressTimer) {
    window.clearTimeout(dragCandidate.longPressTimer);
  }

  dragCandidate?.row.classList.remove("drag-armed");
  dragCandidate = null;
}

function cleanupDrag() {
  if (!activeDrag) return;

  cancelAnimationFrame(activeDrag.scrollFrame);
  activeDrag.ghost.remove();
  activeDrag.row.classList.remove("drag-placeholder");
  document.body.classList.remove("dragging-card");
  activeDrag = null;
  clearDragCandidate();
  suppressCardClickUntil = Date.now() + 250;
}

function cancelCardDrag() {
  if (!activeDrag) {
    clearDragCandidate();
    return;
  }

  const { row, originalParent, originalNextSibling } = activeDrag;
  const beforeRects = new Map(
    [...document.querySelectorAll(".card-row:not(.drag-placeholder)")].map(
      cardRow => [cardRow, cardRow.getBoundingClientRect()]
    )
  );

  if (originalNextSibling?.parentElement === originalParent) {
    originalParent.insertBefore(row, originalNextSibling);
  } else {
    originalParent.insertBefore(
      row,
      originalParent.querySelector(".spacer-row")
    );
  }

  animateDisplacedCards(beforeRects);
  cleanupDrag();
}

async function finishCardDrag() {
  if (!activeDrag) {
    clearDragCandidate();
    return;
  }

  const {
    row,
    ghost,
    originalParent,
    originalNextSibling,
  } = activeDrag;
  const tbody = row.parentElement;
  const card = cardsById.get(row.dataset.cardId);

  // Let the solid clone settle into the placeholder before removing it.
  const targetRect = row.getBoundingClientRect();
  ghost.style.transition = "transform 160ms ease";
  ghost.style.transform =
    `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`;

  await new Promise(resolve => window.setTimeout(resolve, 160));
  cleanupDrag();

  if (!card || !tbody) return;

  const rows = [...tbody.querySelectorAll(".card-row")];
  const index = rows.indexOf(row);
  const previousCard = cardsById.get(rows[index - 1]?.dataset.cardId);
  const nextCard = cardsById.get(rows[index + 1]?.dataset.cardId);
  const previousStatus = card.status;
  const previousPosition = card.position;
  const nextStatus = tbody.closest("table[data-status]").dataset.status;
  const nextPosition = positionBetween(previousCard, nextCard);

  const unchanged =
    tbody === originalParent &&
    row.nextElementSibling === originalNextSibling;

  if (unchanged) return;

  card.status = nextStatus;
  card.position = nextPosition;

  try {
    const { card: savedCard } = await requestJson("/api/cards", "PATCH", {
      id: card.id,
      status: card.status,
      position: card.position,
    });

    cardsById.set(savedCard.id, savedCard);
    console.log("Saved move:", savedCard);
  } catch (error) {
    console.error("Could not save move:", error);

    card.status = previousStatus;
    card.position = previousPosition;

    if (originalNextSibling?.parentElement === originalParent) {
      originalParent.insertBefore(row, originalNextSibling);
    } else {
      originalParent.insertBefore(
        row,
        originalParent.querySelector(".spacer-row")
      );
    }

    window.alert("That move could not be saved, so the card was put back.");
  }
}

document.addEventListener("pointerdown", event => {
  if (event.button !== 0 || activeDrag) return;

  const row = event.target.closest(".card-row");
  if (!row || !row.dataset.cardId) return;

  clearDragCandidate();

  dragCandidate = {
    row,
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    longPressTimer: null,
  };

  if (event.pointerType === "touch") {
    const candidate = dragCandidate;

    candidate.longPressTimer = window.setTimeout(() => {
      if (dragCandidate !== candidate || activeDrag) return;

      candidate.longPressTimer = null;
      row.classList.remove("drag-armed");
      navigator.vibrate?.(15);
      startCardDrag(candidate, {
        clientX: candidate.lastX,
        clientY: candidate.lastY,
      });
    }, 350);

    row.classList.add("drag-armed");
  }
});

document.addEventListener("pointermove", event => {
  if (activeDrag && event.pointerId === activeDrag.pointerId) {
    event.preventDefault();
    activeDrag.clientX = event.clientX;
    activeDrag.clientY = event.clientY;
    positionDragGhost(event.clientX, event.clientY);
    updateDropPlaceholder(event.clientX, event.clientY);
    return;
  }

  if (!dragCandidate || event.pointerId !== dragCandidate.pointerId) return;

  dragCandidate.lastX = event.clientX;
  dragCandidate.lastY = event.clientY;

  const distance = Math.hypot(
    event.clientX - dragCandidate.startX,
    event.clientY - dragCandidate.startY
  );

  if (dragCandidate.pointerType === "touch") {
    // Moving before the long press means the user is scrolling.
    if (distance > 10) clearDragCandidate();
    return;
  }

  if (distance >= 6) {
    event.preventDefault();
    startCardDrag(dragCandidate, event);
  }
});

document.addEventListener("pointerup", event => {
  if (activeDrag && event.pointerId === activeDrag.pointerId) {
    event.preventDefault();
    finishCardDrag();
    return;
  }

  if (dragCandidate?.pointerId === event.pointerId) {
    clearDragCandidate();
  }
});

document.addEventListener("pointercancel", event => {
  if (activeDrag && event.pointerId === activeDrag.pointerId) {
    cancelCardDrag();
  } else if (dragCandidate?.pointerId === event.pointerId) {
    clearDragCandidate();
  }
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && (activeDrag || dragCandidate)) {
    cancelCardDrag();
  }
});

// Once a touch long press has armed dragging, stop the page/board
// from also treating the same finger movement as a scroll.
document.addEventListener(
  "touchmove",
  event => {
    if (activeDrag) event.preventDefault();
  },
  { passive: false }
);

// A long press should arm the card, not open a browser callout/menu.
document.addEventListener("contextmenu", event => {
  if (
    event.target.closest(".card-row") &&
    (activeDrag || dragCandidate?.pointerType === "touch")
  ) {
    event.preventDefault();
  }
});

// Prevent the browser's native translucent drag image from competing
// with the solid pointer-drag clone.
document.addEventListener("dragstart", event => {
  if (event.target.closest(".card-row")) {
    event.preventDefault();
  }
});

const newCardDialog = document.getElementById("new-card-dialog");
const cardDialogTitle = document.getElementById("card-dialog-title");
const cardFormError = document.getElementById("card-form-error");
const deleteCardButton = document.getElementById("delete-card-button");
const deleteCardDialog = document.getElementById("delete-card-dialog");
const deleteCardName = document.getElementById("delete-card-name");
const deleteCardError = document.getElementById("delete-card-error");
const cancelDeleteCardButton =
  document.getElementById("cancel-delete-card");
const confirmDeleteCardButton =
  document.getElementById("confirm-delete-card");
const clearAllCardsButton = document.getElementById("clear-all-cards");
const clearAllCardsDialog =
  document.getElementById("clear-all-cards-dialog");
const clearAllCardsMessage =
  document.getElementById("clear-all-cards-message");
const clearAllCardsError =
  document.getElementById("clear-all-cards-error");
const cancelClearAllCardsButton =
  document.getElementById("cancel-clear-all-cards");
const confirmClearAllCardsButton =
  document.getElementById("confirm-clear-all-cards");
const cardSubmitButton = document.getElementById("card-submit-button");
const newCardForm = document.getElementById("new-card-form");
const assigneeSelect = document.getElementById("assignee-select");
const addMemberSection = document.getElementById("add-member-section");
const toggleAddMemberButton = document.getElementById("toggle-add-member");
const newMemberName = document.getElementById("new-member-name");
const newMemberColor = document.getElementById("new-member-color");
const addMemberError = document.getElementById("add-member-error");

// Replace this with board.assignees once the board data is loaded.
let boardLoaded = false;
let teamMembers = [];
const cardsById = new Map();
let editingCardId = null;
let suppressCardClickUntil = 0;
const boardElement = document.querySelector(".board");
const boardLoading = document.getElementById("board-loading");
const boardLoadingMessage =
  document.getElementById("board-loading-message");
const boardRetryButton = document.getElementById("board-retry");

function updateClearAllCardsButton() {
  if (clearAllCardsButton) {
    clearAllCardsButton.disabled = !boardLoaded || cardsById.size === 0;
  }
}

function addBackdropClose(dialog) {
  let pointerDownOnBackdrop = false;
  let pointerUpOnBackdrop = false;

  dialog.addEventListener("pointerdown", event => {
    pointerDownOnBackdrop = event.target === dialog;
    pointerUpOnBackdrop = false;
  });

  dialog.addEventListener("pointerup", event => {
    pointerUpOnBackdrop = event.target === dialog;
  });

  dialog.addEventListener("click", event => {
    if (
      event.target === dialog &&
      pointerDownOnBackdrop &&
      pointerUpOnBackdrop
    ) {
      dialog.close();
    }

    pointerDownOnBackdrop = false;
    pointerUpOnBackdrop = false;
  });
}

boardRetryButton.addEventListener("click", () => {
  window.location.reload();
});

function dueDateInfo(dueDate) {
  if (!dueDate) {
    return {
      className: "due-none",
      label: "No due date"
    };
  }

  const [year, month, day] = dueDate.split("-").map(Number);

  // Constructing the date this way keeps it in local time.
  // new Date("2026-12-31") would be interpreted as UTC.
  const due = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const daysUntilDue = Math.round(
    (due - today) / (24 * 60 * 60 * 1000)
  );

  const formattedDate = due.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric"
  });

  if (daysUntilDue < 0) {
    return {
      className: "due-overdue",
      label: `Overdue ${formattedDate}`
    };
  }

  if (daysUntilDue === 0) {
    return {
      className: "due-soon",
      label: "Due today"
    };
  }

  if (daysUntilDue === 1) {
    return {
      className: "due-soon",
      label: "Due tomorrow"
    };
  }

  if (daysUntilDue <= 3) {
    return {
      className: "due-soon",
      label: `Due in ${daysUntilDue} days`
    };
  }

  return {
    className: "due-safe",
    label: `Due ${formattedDate}`
  };
}

function createAssigneeBadge(card) {
  const badge = document.createElement("span");
  badge.className = "card-badge assignee-badge";

  const assignee = teamMembers.find(
    member => member.id === card.assignee_id
  );

  if (!assignee) {
    badge.classList.add("unassigned");
    badge.textContent = card.assignee_id
      ? "Unknown assignee"
      : "Unassigned";
    return badge;
  }

  const color = /^#[0-9a-f]{6}$/i.test(assignee.color ?? "")
    ? assignee.color
    : "#6b7280";

  badge.style.setProperty("--assignee-color", color);

  const dot = document.createElement("span");
  dot.className = "assignee-dot";
  dot.setAttribute("aria-hidden", "true");

  const name = document.createElement("span");
  name.textContent = assignee.display_name;

  badge.append(dot, name);
  return badge;
}

function createCardRow(card) {
  const row = document.createElement("tr");
  row.className = "card-row";
  row.id = `card-${card.id}`;
  row.draggable = false;
  row.tabIndex = 0;
  row.dataset.cardId = card.id;
  row.setAttribute("aria-label", `Open card: ${card.title}`);

  const cell = document.createElement("td");
  const content = document.createElement("div");
  content.className = "card-content";

  const title = document.createElement("span");
  title.className = "card-title";
  title.textContent = card.title;

  const priority = document.createElement("span");
  priority.className =
    `card-badge priority-${card.priority ?? "medium"}`;
  priority.textContent =
    (card.priority ?? "medium")[0].toUpperCase() +
    (card.priority ?? "medium").slice(1);

  const meta = document.createElement("div");
  meta.className = "card-meta";

  const dueInfo = dueDateInfo(card.due_date);
  const dueBadge = document.createElement("span");
  dueBadge.className = `card-badge ${dueInfo.className}`;
  dueBadge.textContent = dueInfo.label;

  meta.append(dueBadge, createAssigneeBadge(card));
  content.append(title, priority, meta);
  cell.append(content);
  row.append(cell);

  return row;
}

function renderCard(card) {
  cardsById.set(card.id, card);

  const newRow = createCardRow(card);
  const existingRow = document.getElementById(`card-${card.id}`);

  if (existingRow) {
    const currentStatus =
      existingRow.closest("table[data-status]")?.dataset.status;

    if (currentStatus === card.status) {
      existingRow.replaceWith(newRow);
      updateClearAllCardsButton();
      return;
    }

    existingRow.remove();
  }

  const tbody = document.querySelector(
    `table[data-status="${card.status}"] .drop-zone`
  );

  if (!tbody) {
    console.error(`No drop zone found for status "${card.status}"`, card);
    return;
  }

  tbody.insertBefore(newRow, tbody.querySelector(".spacer-row"));
  updateClearAllCardsButton();
}

function renderAssigneeOptions(selectedId = "") {
  assigneeSelect.replaceChildren();

  const unassigned = document.createElement("option");
  unassigned.value = "";
  unassigned.textContent =
    teamMembers.length === 0 ? "No team members yet" : "Unassigned";
  assigneeSelect.append(unassigned);

  for (const member of teamMembers) {
    const option = document.createElement("option");
    option.value = member.id;
    option.textContent = member.display_name;
    assigneeSelect.append(option);
  }

  assigneeSelect.value = selectedId;
}

function setAddMemberVisible(visible) {
  addMemberSection.hidden = !visible;
  toggleAddMemberButton.textContent =
    visible ? "Hide team member form" : "Add team member";

  if (visible) {
    newMemberName.focus();
  }
}

function openCardDialog(card = null, status = "todo") {
  if (!boardLoaded) return;
  editingCardId = card?.id ?? null;

  newCardForm.reset();

  cardDialogTitle.textContent = card ? "Edit card" : "New card";
  cardSubmitButton.textContent = card ? "Save changes" : "Create card";
  cardFormError.textContent = "";
  deleteCardButton.hidden = !card

  newCardForm.elements.title.value = card?.title ?? "";
  newCardForm.elements.description.value = card?.description ?? "";
  newCardForm.elements.status.value = card?.status ?? status;
  newCardForm.elements.priority.value = card?.priority ?? "medium";
  newCardForm.elements.due_date.value = card?.due_date ?? "";

  renderAssigneeOptions(card?.assignee_id ?? "");
  addMemberError.textContent = "";
  setAddMemberVisible(teamMembers.length === 0);

  newCardDialog.showModal();
  newCardForm.elements.title.focus();
}

document.addEventListener("click", event => {
  const newRow = event.target.closest(".new-row");
  if (!newRow) return;

  const table = newRow.closest("table[data-status]");
  openCardDialog(null, table?.dataset.status ?? "todo");
});

toggleAddMemberButton.addEventListener("click", () => {
  setAddMemberVisible(addMemberSection.hidden);
});

async function requestJson(path, method, payload) {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `${method} ${path} failed: ${response.status}`);
  }

  return data;
}

document
  .getElementById("add-member-button")
  .addEventListener("click", async event => {
    const displayName = newMemberName.value.trim();

    if (!displayName) {
      addMemberError.textContent = "Enter a team member name.";
      newMemberName.focus();
      return;
    }

    const button = event.currentTarget;
    button.disabled = true;
    addMemberError.textContent = "";

    try {
      const { assignee } = await requestJson("/api/assignees", "POST", {
        display_name: displayName,
        color: newMemberColor.value,
      });

      teamMembers.push(assignee);
      renderAssigneeOptions(assignee.id);

      newMemberName.value = "";
      setAddMemberVisible(false);
    } catch (error) {
      console.error("Could not create team member:", error);
      addMemberError.textContent =
        "Could not save that team member. Please try again.";
    } finally {
      button.disabled = false;
    }
  });


newCardForm.addEventListener("submit", async event => {
  event.preventDefault();

  const formData = new FormData(newCardForm);
  const existingCard = editingCardId
    ? cardsById.get(editingCardId)
    : null;

  const payload = {
    title: formData.get("title").trim(),
    description: formData.get("description").trim() || null,
    status: formData.get("status"),
    priority: formData.get("priority"),
    due_date: formData.get("due_date") || null,
    assignee_id: formData.get("assignee_id") || null,
  };

  // If the dialog moves the card to another column, append it there.
  if (existingCard && payload.status !== existingCard.status) {
    const targetPositions = [...cardsById.values()]
      .filter(card =>
        card.id !== existingCard.id && card.status === payload.status
      )
      .map(card => card.position)
      .filter(position => Number.isFinite(position));

    payload.position = targetPositions.length
      ? Math.max(...targetPositions) + 1
      : 1000;
  }

  cardSubmitButton.disabled = true;
  cardFormError.textContent = "";

  try {
    const { card } = existingCard
      ? await requestJson("/api/cards", "PATCH", {
          id: existingCard.id,
          ...payload,
        })
      : await requestJson("/api/cards", "POST", payload);

    renderCard(card);
    console.log(existingCard ? "Updated card:" : "Created card:", card);

    editingCardId = null;
    newCardDialog.close();
  } catch (error) {
    console.error("Could not save card:", error);
    cardFormError.textContent =
      "Could not save that card. Please try again.";
  } finally {
    cardSubmitButton.disabled = false;
  }
});

deleteCardButton.addEventListener("click", () => {
  const card = cardsById.get(editingCardId);
  if (!card) return;

  deleteCardName.textContent = card.title;
  deleteCardError.textContent = "";
  deleteCardDialog.showModal();
  cancelDeleteCardButton.focus();
});

cancelDeleteCardButton.addEventListener("click", () => {
  deleteCardDialog.close();
});

confirmDeleteCardButton.addEventListener("click", async () => {
  const card = cardsById.get(editingCardId);
  if (!card) {
    deleteCardDialog.close();
    return;
  }

  confirmDeleteCardButton.disabled = true;
  deleteCardError.textContent = "";

  try {
    await requestJson("/api/cards", "DELETE", { id: card.id });

    document.getElementById(`card-${card.id}`)?.remove();
    cardsById.delete(card.id);
    editingCardId = null;
    updateClearAllCardsButton();

    deleteCardDialog.close();
    newCardDialog.close();
  } catch (error) {
    console.error("Could not delete card:", error);
    deleteCardError.textContent =
      "Could not delete that card. Please try again.";
  } finally {
    confirmDeleteCardButton.disabled = false;
  }
});

clearAllCardsButton?.addEventListener("click", () => {
  const count = cardsById.size;
  if (!boardLoaded || count === 0) return;

  clearAllCardsMessage.textContent =
    `All ${count} card${count === 1 ? "" : "s"} on this board will be ` +
    "permanently deleted. Team members will not be deleted.";
  clearAllCardsError.textContent = "";
  clearAllCardsDialog.showModal();
  cancelClearAllCardsButton.focus();
});

cancelClearAllCardsButton?.addEventListener("click", () => {
  clearAllCardsDialog.close();
});

confirmClearAllCardsButton?.addEventListener("click", async () => {
  confirmClearAllCardsButton.disabled = true;
  cancelClearAllCardsButton.disabled = true;
  clearAllCardsError.textContent = "";

  try {
    await requestJson("/api/cards", "DELETE", { all: true });

    document
      .querySelectorAll(".card-row")
      .forEach(row => row.remove());
    cardsById.clear();
    editingCardId = null;
    updateClearAllCardsButton();
    clearAllCardsDialog.close();
  } catch (error) {
    console.error("Could not clear cards:", error);
    clearAllCardsError.textContent =
      error.message || "Could not clear the board. Please try again.";
  } finally {
    confirmClearAllCardsButton.disabled = false;
    cancelClearAllCardsButton.disabled = false;
  }
});

addBackdropClose(clearAllCardsDialog);
addBackdropClose(deleteCardDialog);

newCardDialog.addEventListener("click", event => {
  if (event.target.closest(".dialog-close")) {
    newCardDialog.close();
  }
});

addBackdropClose(newCardDialog);

document.addEventListener("click", event => {
  if (Date.now() < suppressCardClickUntil) return;

  const row = event.target.closest(".card-row");
  if (!row) return;

  const card = cardsById.get(row.dataset.cardId);
  if (card) {
    openCardDialog(card);
  }
});

document.addEventListener("keydown", event => {
  if (event.key !== "Enter" && event.key !== " ") return;

  const row = event.target.closest?.(".card-row");
  if (!row) return;

  event.preventDefault();

  const card = cardsById.get(row.dataset.cardId);
  if (card) {
    openCardDialog(card);
  }
});


startBoard();