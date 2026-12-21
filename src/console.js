"use strict";

// Installed in the preview page before the app starts. The web runtime writes
// a program's standard output and error to the page console; show both in a
// pane under the app and send each line to the Ziran output channel.
function consolePane(editor, session) {
  const streams = {
    log: "stdout",
    info: "stdout",
    debug: "stdout",
    warn: "stderr",
    error: "stderr"
  };
  let pane;
  function append(stream, text) {
    if (!pane) {
      pane = document.createElement("pre");
      pane.id = "ziran-console";
      pane.setAttribute("role", "log");
      pane.setAttribute("aria-label", "Program output");
      pane.style.cssText =
        "position:fixed;inset:auto 0 0;z-index:2147483646;max-height:40vh;overflow:auto;margin:0;padding:8px 12px;white-space:pre-wrap;font:12px/1.45 var(--vscode-editor-font-family,monospace);color:var(--vscode-foreground);background:var(--vscode-editor-background);border-top:1px solid var(--vscode-panel-border,rgba(128,128,128,.35))";
    }
    if (!pane.isConnected) {
      (document.body || document.documentElement).append(pane);
    }
    const line = document.createElement("span");
    line.textContent = text + "\n";
    if (stream === "stderr") {
      line.style.color = "var(--vscode-errorForeground)";
    }
    pane.append(line);
    pane.scrollTop = pane.scrollHeight;
    editor.postMessage({ type: "preview-output", session, stream, text });
  }
  for (const [name, stream] of Object.entries(streams)) {
    const original = console[name].bind(console);
    console[name] = (...values) => {
      original(...values);
      append(stream, values.map((value) => String(value)).join(" "));
    };
  }
}

module.exports = { consolePane };
