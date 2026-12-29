import { initializeDemoBoard } from "./board-api.js";

const teamStatus = document.getElementById("team-status");
const retryButton = document.getElementById("team-retry");
const addMemberCard = document.getElementById("add-member-card");
const memberListCard = document.getElementById("member-list-card");
const memberList = document.getElementById("member-list");
const memberListEmpty = document.getElementById("member-list-empty");

const addForm = document.getElementById("add-team-member-form");
const addNameInput = document.getElementById("new-team-member-name");
const addColorInput = document.getElementById("new-team-member-color");
const addColorText = document.getElementById("new-team-member-color-text");
const addButton = document.getElementById("add-team-member-button");
const addError = document.getElementById("add-team-member-error");

const deleteDialog = document.getElementById("delete-member-dialog");
const deleteMessage = document.getElementById("delete-member-message");
const deleteError = document.getElementById("delete-member-error");
const cancelDeleteButton = document.getElementById("cancel-delete-member");
const confirmDeleteButton = document.getElementById("confirm-delete-member");
const clearAllMembersButton = document.getElementById("clear-all-members");
const clearAllMembersDialog =
  document.getElementById("clear-all-members-dialog");
const clearAllMembersMessage =
  document.getElementById("clear-all-members-message");
const clearAllMembersError =
  document.getElementById("clear-all-members-error");
const cancelClearAllMembersButton =
  document.getElementById("cancel-clear-all-members");
const confirmClearAllMembersButton =
  document.getElementById("confirm-clear-all-members");

let members = [];
let boardItems = [];
let memberPendingDelete = null;

function validColor(color) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color.toLowerCase() : "#6b7280";
}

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

function assignedTaskCount(memberId) {
  return boardItems.filter(item => item.assignee_id === memberId).length;
}

function syncColorInputs(colorInput, colorText) {
  colorInput.addEventListener("input", () => {
    colorText.value = colorInput.value;
  });

  colorText.addEventListener("input", () => {
    if (/^#[0-9a-f]{6}$/i.test(colorText.value)) {
      colorInput.value = colorText.value;
    }
  });

  colorText.addEventListener("change", () => {
    colorText.value = validColor(colorText.value);
    colorInput.value = colorText.value;
  });
}

function createPreview(member) {
  const preview = document.createElement("span");
  preview.className = "member-preview";
  preview.style.setProperty("--member-color", validColor(member.color));

  const dot = document.createElement("span");
  dot.className = "member-preview-dot";
  dot.setAttribute("aria-hidden", "true");

  const name = document.createElement("span");
  name.textContent = member.display_name;

  preview.append(dot, name);
  return preview;
}

function createMemberEditor(member) {
  const form = document.createElement("form");
  form.className = "member-editor";
  form.dataset.memberId = member.id;

  const preview = createPreview(member);
  const previewName = preview.querySelector("span:last-child");

  const nameLabel = document.createElement("label");
  nameLabel.textContent = "Name";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.maxLength = 80;
  nameInput.required = true;
  nameInput.autocomplete = "off";
  nameInput.value = member.display_name;
  nameLabel.append(nameInput);

  const colorLabel = document.createElement("label");
  colorLabel.textContent = "Color";
  const colorControls = document.createElement("span");
  colorControls.className = "color-controls";

  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.value = validColor(member.color);

  const colorText = document.createElement("input");
  colorText.type = "text";
  colorText.maxLength = 7;
  colorText.pattern = "#[0-9a-fA-F]{6}";
  colorText.value = validColor(member.color);
  colorText.setAttribute(
    "aria-label",
    `${member.display_name} color hex value`
  );

  colorControls.append(colorInput, colorText);
  colorLabel.append(colorControls);
  syncColorInputs(colorInput, colorText);

  const count = assignedTaskCount(member.id);
  const taskCount = document.createElement("p");
  taskCount.className = "member-task-count";
  taskCount.textContent = `${count} assigned task${count === 1 ? "" : "s"}`;

  const actions = document.createElement("div");
  actions.className = "member-actions";

  const saveButton = document.createElement("button");
  saveButton.type = "submit";
  saveButton.textContent = "Save";
  saveButton.disabled = true;

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "danger-button";
  deleteButton.textContent = "Delete";

  actions.append(saveButton, deleteButton);

  const error = document.createElement("p");
  error.className = "form-error";
  error.setAttribute("role", "alert");

  function refreshPreviewAndSaveState() {
    const changed =
      nameInput.value.trim() !== member.display_name ||
      validColor(colorInput.value) !== validColor(member.color);

    preview.style.setProperty("--member-color", validColor(colorInput.value));
    previewName.textContent = nameInput.value.trim() || member.display_name;
    saveButton.disabled = !changed;
  }

  nameInput.addEventListener("input", refreshPreviewAndSaveState);
  colorInput.addEventListener("input", refreshPreviewAndSaveState);
  colorText.addEventListener("input", refreshPreviewAndSaveState);

  form.addEventListener("submit", async event => {
    event.preventDefault();

    const displayName = nameInput.value.trim();
    const color = validColor(colorText.value);

    if (!displayName) {
      error.textContent = "Enter a team member name.";
      nameInput.focus();
      return;
    }

    saveButton.disabled = true;
    deleteButton.disabled = true;
    error.textContent = "";

    try {
      const { assignee } = await requestJson("/api/assignees", "PATCH", {
        id: member.id,
        display_name: displayName,
        color,
      });

      members = members.map(existing =>
        existing.id === assignee.id ? assignee : existing
      );
      teamStatus.textContent = `Saved ${assignee.display_name}.`;
      renderMembers();
    } catch (saveError) {
      console.error("Could not update team member:", saveError);
      error.textContent =
        saveError.message || "Could not save that team member.";
      saveButton.disabled = false;
      deleteButton.disabled = false;
    }
  });

  deleteButton.addEventListener("click", () => {
    memberPendingDelete = member;
    deleteError.textContent = "";
    deleteMessage.textContent =
      count === 0
        ? `“${member.display_name}” will be permanently deleted.`
        : `“${member.display_name}” will be permanently deleted. ` +
          `${count} assigned task${count === 1 ? "" : "s"} will become unassigned.`;
    deleteDialog.showModal();
    cancelDeleteButton.focus();
  });

  form.append(preview, nameLabel, colorLabel, taskCount, actions, error);
  return form;
}

function renderMembers() {
  memberList.replaceChildren(...members.map(createMemberEditor));
  memberListEmpty.hidden = members.length !== 0;
  if (clearAllMembersButton) {
    clearAllMembersButton.disabled = members.length === 0;
  }
}

function renderTeam() {
  renderMembers();
  addMemberCard.hidden = false;
  memberListCard.hidden = false;
  teamStatus.textContent =
    `${members.length} team member${members.length === 1 ? "" : "s"} on your board.`;
}

async function loadTeam() {
  retryButton.hidden = true;
  teamStatus.textContent = "Loading your team…";

  try {
    const board = await initializeDemoBoard();
    members = board.assignees ?? [];
    boardItems = board.items ?? [];
    renderTeam();
  } catch (error) {
    console.error("Could not load team members:", error);
    teamStatus.textContent = "We couldn’t load your team members.";
    retryButton.hidden = false;
  }
}

syncColorInputs(addColorInput, addColorText);

addForm.addEventListener("submit", async event => {
  event.preventDefault();

  const displayName = addNameInput.value.trim();
  if (!displayName) {
    addError.textContent = "Enter a team member name.";
    addNameInput.focus();
    return;
  }

  addButton.disabled = true;
  addError.textContent = "";

  try {
    const { assignee } = await requestJson("/api/assignees", "POST", {
      display_name: displayName,
      color: validColor(addColorText.value),
    });

    members.push(assignee);
    addNameInput.value = "";
    teamStatus.textContent = `Added ${assignee.display_name}.`;
    renderMembers();
    addNameInput.focus();
  } catch (error) {
    console.error("Could not create team member:", error);
    addError.textContent = error.message || "Could not add that team member.";
  } finally {
    addButton.disabled = false;
  }
});

cancelDeleteButton.addEventListener("click", () => {
  memberPendingDelete = null;
  deleteDialog.close();
});

confirmDeleteButton.addEventListener("click", async () => {
  if (!memberPendingDelete) {
    deleteDialog.close();
    return;
  }

  const member = memberPendingDelete;
  confirmDeleteButton.disabled = true;
  cancelDeleteButton.disabled = true;
  deleteError.textContent = "";

  try {
    await requestJson("/api/assignees", "DELETE", { id: member.id });

    members = members.filter(existing => existing.id !== member.id);
    boardItems = boardItems.map(item =>
      item.assignee_id === member.id ? { ...item, assignee_id: null } : item
    );
    memberPendingDelete = null;
    deleteDialog.close();
    teamStatus.textContent = `Deleted ${member.display_name}.`;
    renderMembers();
  } catch (error) {
    console.error("Could not delete team member:", error);
    deleteError.textContent =
      error.message || "Could not delete that team member.";
  } finally {
    confirmDeleteButton.disabled = false;
    cancelDeleteButton.disabled = false;
  }
});

clearAllMembersButton?.addEventListener("click", () => {
  if (members.length === 0) return;

  const assignedCount = boardItems.filter(
    item => item.assignee_id !== null
  ).length;

  clearAllMembersMessage.textContent =
    `All ${members.length} team member${members.length === 1 ? "" : "s"} ` +
    "will be permanently deleted. " +
    (assignedCount === 0
      ? "No cards are currently assigned."
      : `${assignedCount} assigned card${assignedCount === 1 ? "" : "s"} ` +
        "will become unassigned; the cards themselves will remain.");
  clearAllMembersError.textContent = "";
  clearAllMembersDialog.showModal();
  cancelClearAllMembersButton.focus();
});

cancelClearAllMembersButton?.addEventListener("click", () => {
  clearAllMembersDialog.close();
});

confirmClearAllMembersButton?.addEventListener("click", async () => {
  confirmClearAllMembersButton.disabled = true;
  cancelClearAllMembersButton.disabled = true;
  clearAllMembersError.textContent = "";

  try {
    await requestJson("/api/assignees", "DELETE", { all: true });

    members = [];
    boardItems = boardItems.map(item => ({ ...item, assignee_id: null }));
    clearAllMembersDialog.close();
    teamStatus.textContent =
      "Cleared all team members. Remaining cards are unassigned.";
    renderMembers();
  } catch (error) {
    console.error("Could not clear team members:", error);
    clearAllMembersError.textContent =
      error.message || "Could not clear the team members.";
  } finally {
    confirmClearAllMembersButton.disabled = false;
    cancelClearAllMembersButton.disabled = false;
  }
});

clearAllMembersDialog?.addEventListener("click", event => {
  if (event.target === clearAllMembersDialog) {
    clearAllMembersDialog.close();
  }
});

deleteDialog.addEventListener("click", event => {
  if (event.target === deleteDialog) {
    memberPendingDelete = null;
    deleteDialog.close();
  }
});

retryButton.addEventListener("click", loadTeam);
loadTeam();
