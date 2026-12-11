// Runs inside the ZX custom editor webview. The extension owns the full buffer
// and VS Code's undo history. Only the visible page is sent here.
const editor = acquireVsCodeApi();
const byId = (id) => document.getElementById(id);
const grid = byId("grid");
const pageSize = Number(byId("hex").dataset.pageSize);
const address = byId("offset");
const statusLine = byId("status");
const state = editor.getState() || { view: "overview", offset: 0 };
const hex = (value, digits = 2) =>
  value.toString(16).toUpperCase().padStart(digits, "0");
const ascii = (value) =>
  value >= 32 && value <= 126 ? String.fromCharCode(value) : ".";
let size = 0;
let start = 0;
let bytes = [];
let saved = [];
let cells = [];
let characters = [];
let digit = "";
let focusPage = false;

function showView(view) {
  if (state.view !== view) {
    window.scrollTo(0, 0);
  }
  state.view = view;
  editor.setState(state);
  for (const button of document.querySelectorAll("nav button")) {
    button.setAttribute("aria-pressed", button.dataset.view === view);
  }
  for (const section of document.querySelectorAll("section")) {
    section.hidden = section.id !== view;
  }
}

function paint(index) {
  const cell = cells[index];
  if (!cell) {
    return;
  }
  const offset = start + index;
  const selected = offset === state.offset;
  const changed = bytes[index] !== saved[index];
  const value = hex(bytes[index]);
  cell.tabIndex = selected ? 0 : -1;
  cell.classList.toggle("selected", selected);
  cell.classList.toggle("changed", changed);
  cell.textContent = selected && digit ? digit + "_" : value;
  cell.title = `0x${hex(offset, 8)} · ${value}`;
  cell.setAttribute("aria-label", cell.title);
  const character = characters[index];
  character.textContent = ascii(bytes[index]);
  character.classList.toggle("selected", selected);
  character.classList.toggle("changed", changed);
  if (selected) {
    const before =
      changed && saved[index] !== undefined ? ` · saved 0x${hex(saved[index])}` : "";
    byId("selection").textContent =
      `Offset 0x${hex(offset, 8)} (${offset}) · 0x${value} (${bytes[index]})${before}`;
  }
}

function select(offset, focus = true) {
  if (offset < 0 || offset >= size) {
    return;
  }
  const previous = state.offset;
  state.offset = offset;
  digit = "";
  editor.setState(state);
  if (offset < start || offset >= start + bytes.length) {
    focusPage = focus;
    editor.postMessage({ type: "page", offset });
    return;
  }
  paint(previous - start);
  paint(offset - start);
  if (focus) {
    cells[offset - start].focus();
  }
}

function renderPage(page) {
  const focus = focusPage || grid.contains(document.activeElement);
  focusPage = false;
  start = page.start;
  bytes = page.bytes;
  saved = page.saved;
  if (state.offset < start || state.offset >= start + bytes.length) {
    state.offset = start;
    digit = "";
  }
  const headings = Array.from({ length: 16 }, (_, i) => `<span>${hex(i)}</span>`);
  let html = `<div class="row headings"><span>Offset</span>${headings.join("")}<span>ASCII</span></div>`;
  for (let i = 0; i < bytes.length; i += 16) {
    let buttons = "",
      text = "";
    for (let j = i; j < i + 16; j++) {
      buttons +=
        j < bytes.length ? `<button data-index="${j}"></button>` : "<span></span>";
      if (j < bytes.length) {
        text += `<span data-ascii="${j}"></span>`;
      }
    }
    html += `<div class="row"><span>${hex(start + i, 8)}</span>${buttons}<span class="ascii" aria-hidden="true">${text}</span></div>`;
  }
  grid.innerHTML = html;
  cells = grid.querySelectorAll("[data-index]");
  characters = grid.querySelectorAll("[data-ascii]");
  bytes.forEach((_, index) => paint(index));
  byId("position").textContent =
    `Page ${start / pageSize + 1} of ${Math.ceil(size / pageSize)}`;
  byId("previous").disabled = start === 0;
  byId("next").disabled = start + bytes.length >= size;
  if (focus && state.view === "hex") {
    cells[state.offset - start].focus();
  }
}

addEventListener("message", ({ data }) => {
  switch (data.type) {
    case "inspecting":
      size = data.size;
      byId("size").textContent = `${size} byte${size === 1 ? "" : "s"}`;
      byId("hash").textContent = "…";
      byId("inspection").hidden = true;
      statusLine.className = "";
      statusLine.textContent = "Inspecting ZX image…";
      if (!size) {
        grid.replaceChildren();
        byId("selection").textContent = "Empty file";
        byId("position").textContent = "";
        byId("previous").disabled = byId("next").disabled = true;
      }
      break;
    case "inspection":
      byId("hash").textContent = data.sha256;
      statusLine.className = data.error ? "error" : "";
      statusLine.textContent = data.error || "";
      byId("inspection").innerHTML = data.html || "";
      byId("inspection").hidden = false;
      showView(state.view);
      break;
    case "page":
      renderPage(data);
      break;
    case "byte":
      if (data.offset >= start && data.offset < start + bytes.length) {
        bytes[data.offset - start] = data.value;
        paint(data.offset - start);
      }
      break;
  }
});

document.addEventListener("click", ({ target }) => {
  if (target.dataset.view) {
    showView(target.dataset.view);
  } else if (target.dataset.offset) {
    showView("hex");
    select(Number(target.dataset.offset));
  } else if (target.dataset.index || target.dataset.ascii) {
    select(start + Number(target.dataset.index ?? target.dataset.ascii));
  }
});

byId("previous").onclick = () => select(start - pageSize);
byId("next").onclick = () => select(start + pageSize);
address.oninput = () => address.setCustomValidity("");
byId("jump").onsubmit = (event) => {
  event.preventDefault();
  const value = address.value.trim();
  const offset = Number.parseInt(value, 16);
  if (!/^(0x)?[a-f\d]+$/i.test(value) || offset >= size) {
    address.setCustomValidity(
      size ? `Enter an offset from 0 to 0x${hex(size - 1)}.` : "Empty file"
    );
    address.reportValidity();
    return;
  }
  select(offset);
};

grid.addEventListener("keydown", (event) => {
  if (event.altKey || event.metaKey || event.ctrlKey) {
    return;
  }
  const offset = state.offset;
  const index = offset - start;
  if (!cells[index]) {
    return;
  }
  const destinations = {
    ArrowLeft: offset - 1,
    ArrowRight: offset + 1,
    ArrowUp: offset - 16,
    ArrowDown: offset + 16,
    Home: 0,
    End: size - 1,
    PageUp: Math.max(0, offset - pageSize),
    PageDown: Math.min(size - 1, offset + pageSize),
    Escape: offset
  };
  if (Object.hasOwn(destinations, event.key)) {
    event.preventDefault();
    select(destinations[event.key]);
  } else if (/^[a-f\d]$/i.test(event.key)) {
    event.preventDefault();
    digit += event.key.toUpperCase();
    if (digit.length === 2) {
      const value = Number.parseInt(digit, 16);
      editor.postMessage({ type: "edit", offset, value });
      bytes[index] = value;
      select(Math.min(offset + 1, size - 1));
    }
    paint(index);
  }
});

grid.addEventListener("focusout", () => {
  if (digit) {
    digit = "";
    paint(state.offset - start);
  }
});

showView(state.view);
editor.postMessage({ type: "ready", offset: state.offset });
