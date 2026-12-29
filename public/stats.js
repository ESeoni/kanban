import { initializeDemoBoard } from "./board-api.js";

const STATUS_CATEGORIES = [
  { value: "todo", label: "To-Do", color: "#65a30d" },
  { value: "in_progress", label: "In Progress", color: "#16a34a" },
  { value: "in_review", label: "In Review", color: "#15803d" },
  { value: "done", label: "Done", color: "#166534" },
];

const PRIORITY_CATEGORIES = [
  { value: "low", label: "Low", color: "#60a5fa" },
  { value: "medium", label: "Medium", color: "#f59e0b" },
  { value: "high", label: "High", color: "#ef4444" },
  { value: "", label: "No priority", color: "#6b7280" },
];

const statsStatus = document.getElementById("stats-status");
const retryButton = document.getElementById("stats-retry");
const summarySection = document.getElementById("stats-summary");
const chartsSection = document.getElementById("stats-charts");
const breakdownCard = document.getElementById("breakdown-card");
const levelSelects = [
  document.getElementById("breakdown-level-1"),
  document.getElementById("breakdown-level-2"),
  document.getElementById("breakdown-level-3"),
];

let boardItems = [];
let boardAssignees = [];

function validColor(color) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : "#6b7280";
}

function percent(count, total) {
  if (!total) return "0%";
  const value = (count / total) * 100;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

function assigneeCategories() {
  const categories = boardAssignees.map(assignee => ({
    value: assignee.id,
    label: assignee.display_name,
    color: validColor(assignee.color),
  }));

  const knownIds = new Set(boardAssignees.map(assignee => assignee.id));
  const hasUnknown = boardItems.some(
    item => item.assignee_id && !knownIds.has(item.assignee_id)
  );

  if (hasUnknown) {
    categories.push({
      value: "__unknown__",
      label: "Unknown assignee",
      color: "#6b7280",
    });
  }

  categories.push({
    value: "",
    label: "Unassigned",
    color: "#9ca3af",
  });

  return categories;
}

function categoriesFor(dimension) {
  if (dimension === "status") return STATUS_CATEGORIES;
  if (dimension === "priority") return PRIORITY_CATEGORIES;
  return assigneeCategories();
}

function categoryValue(item, dimension) {
  if (dimension === "status") return item.status ?? "";
  if (dimension === "priority") return item.priority ?? "";

  if (!item.assignee_id) return "";
  return boardAssignees.some(assignee => assignee.id === item.assignee_id)
    ? item.assignee_id
    : "__unknown__";
}

function countByDimension(items, dimension) {
  const categories = categoriesFor(dimension).map(category => ({
    ...category,
    items: [],
  }));
  const byValue = new Map(categories.map(category => [category.value, category]));

  for (const item of items) {
    const category = byValue.get(categoryValue(item, dimension));
    if (category) category.items.push(item);
  }

  // Keep every status and assignee visible, even at zero. Hide the
  // "No priority" row unless a card actually has no priority.
  return dimension === "priority"
    ? categories.filter(category => category.value !== "" || category.items.length)
    : categories;
}

function createBarRow({ label, color, count, total, parentTotal = total }) {
  const row = document.createElement("div");
  row.className = "chart-row";

  const labelElement = document.createElement("span");
  labelElement.className = "chart-label";

  const dot = document.createElement("span");
  dot.className = "chart-dot";
  dot.style.setProperty("--chart-color", color);
  dot.setAttribute("aria-hidden", "true");

  const labelText = document.createElement("span");
  labelText.textContent = label;
  labelElement.append(dot, labelText);

  const track = document.createElement("div");
  track.className = "chart-track";
  track.setAttribute("role", "img");
  track.setAttribute(
    "aria-label",
    `${label}: ${count} of ${total} tasks, ${percent(count, total)}`
  );

  const fill = document.createElement("div");
  fill.className = "chart-fill";
  fill.style.setProperty("--chart-color", color);
  fill.style.width = parentTotal
    ? `${Math.max(0, Math.min(100, (count / parentTotal) * 100))}%`
    : "0%";
  track.append(fill);

  const value = document.createElement("span");
  value.className = "chart-value";
  value.textContent = `${count} (${percent(count, total)})`;

  row.append(labelElement, track, value);
  return row;
}

function renderSimpleChart(elementId, dimension) {
  const container = document.getElementById(elementId);
  const total = boardItems.length;
  const rows = countByDimension(boardItems, dimension).map(category =>
    createBarRow({
      label: category.label,
      color: category.color,
      count: category.items.length,
      total,
    })
  );

  container.replaceChildren(...rows);
}

function selectedDimensions() {
  return levelSelects.map(select => select.value).filter(Boolean);
}

function syncBreakdownControls(changedSelect) {
  // A dimension can appear only once. If the user picks a duplicate,
  // clear the later duplicate rather than rendering a meaningless level.
  const seen = new Set();

  for (const select of levelSelects) {
    if (select.value && seen.has(select.value)) {
      select.value = "";
    }
    if (select.value) seen.add(select.value);
  }

  // Level 3 only makes sense when Level 2 is in use.
  if (!levelSelects[1].value) {
    levelSelects[2].value = "";
  }
  levelSelects[2].disabled = !levelSelects[1].value;

  for (const select of levelSelects) {
    const usedElsewhere = new Set(
      levelSelects
        .filter(other => other !== select)
        .map(other => other.value)
        .filter(Boolean)
    );

    for (const option of select.options) {
      option.disabled = Boolean(option.value && usedElsewhere.has(option.value));
    }
  }

  return changedSelect;
}

function renderBreakdownLevel(items, dimensions, depth, total) {
  const [dimension, ...remainingDimensions] = dimensions;
  const list = document.createElement("div");
  list.className = "breakdown-level";
  list.style.setProperty("--breakdown-depth", depth);

  for (const category of countByDimension(items, dimension)) {
    const group = document.createElement("section");
    group.className = "breakdown-group";

    group.append(
      createBarRow({
        label: category.label,
        color: category.color,
        count: category.items.length,
        total,
        parentTotal: items.length,
      })
    );

    if (remainingDimensions.length && category.items.length) {
      group.append(
        renderBreakdownLevel(
          category.items,
          remainingDimensions,
          depth + 1,
          total
        )
      );
    }

    list.append(group);
  }

  return list;
}

function renderBreakdown() {
  const container = document.getElementById("breakdown-results");
  const dimensions = selectedDimensions();

  if (!boardItems.length) {
    const empty = document.createElement("p");
    empty.className = "stats-empty";
    empty.textContent = "No tasks yet.";
    container.replaceChildren(empty);
    return;
  }

  container.replaceChildren(
    renderBreakdownLevel(boardItems, dimensions, 0, boardItems.length)
  );
}

function isOverdue(item) {
  if (!item.due_date || item.status === "done") return false;

  const [year, month, day] = item.due_date.split("-").map(Number);
  const due = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return due < today;
}

function renderStats() {
  const total = boardItems.length;
  const done = boardItems.filter(item => item.status === "done").length;

  document.getElementById("summary-total").textContent = total;
  document.getElementById("summary-open").textContent = total - done;
  document.getElementById("summary-done").textContent = done;
  document.getElementById("summary-overdue").textContent =
    boardItems.filter(isOverdue).length;

  renderSimpleChart("status-chart", "status");
  renderSimpleChart("priority-chart", "priority");
  renderSimpleChart("assignee-chart", "assignee");
  renderBreakdown();

  summarySection.hidden = false;
  chartsSection.hidden = false;
  breakdownCard.hidden = false;
  statsStatus.textContent = total
    ? `Showing ${total} task${total === 1 ? "" : "s"} from your board.`
    : "Your board has no tasks yet.";
}

async function loadStats() {
  retryButton.hidden = true;
  statsStatus.textContent = "Loading your stats…";

  try {
    const board = await initializeDemoBoard();
    boardItems = board.items ?? [];
    boardAssignees = board.assignees ?? [];
    renderStats();
  } catch (error) {
    console.error("Could not load board stats:", error);
    statsStatus.textContent = "We couldn’t load your board stats.";
    retryButton.hidden = false;
  }
}

for (const select of levelSelects) {
  select.addEventListener("change", () => {
    syncBreakdownControls(select);
    renderBreakdown();
  });
}

retryButton.addEventListener("click", loadStats);
syncBreakdownControls();
loadStats();
