// Installed before the web build starts. The session belongs to one document,
// so a late update cannot be applied to a newly selected app.
function livePreview(editor, session) {
  let latest = 0;
  let applying = Promise.resolve();
  let errorTimer;
  function showEditError(message) {
    // Incomplete expressions are normal while typing. Keep the last working
    // frame visible and show the diagnostic if the edit stays invalid.
    errorTimer = setTimeout(() => show(message), 350);
  }
  function show(message) {
    let notice = document.getElementById("ziran-preview-error");
    if (!notice) {
      notice = document.createElement("pre");
      notice.id = "ziran-preview-error";
      notice.setAttribute("role", "alert");
      notice.style.cssText =
        "position:fixed;inset:0 0 auto;z-index:2147483647;max-height:45vh;overflow:auto;margin:0;white-space:pre-wrap;padding:12px;color:var(--vscode-errorForeground);background:var(--vscode-editor-background)";
      document.body.prepend(notice);
    }
    notice.textContent = message;
  }
  function describe(error) {
    if (!(error instanceof Error) || !error.stack) {
      return String(error);
    }
    // WebKit stacks contain only frames. Keep the runtime failure visible.
    return error.stack.includes(error.message)
      ? error.stack
      : `${error}\n${error.stack}`;
  }
  function report(error) {
    const message = describe(error);
    show(message);
    editor.postMessage({ type: "runtime-error", session, message });
  }
  addEventListener(
    "error",
    (event) => {
      if (event instanceof ErrorEvent) {
        report(event.error || event.message);
      } else if (event.target instanceof HTMLScriptElement && !event.target.onerror) {
        report("Cannot load preview script: " + event.target.src);
      }
    },
    true
  );
  addEventListener("unhandledrejection", (event) => report(event.reason));
  addEventListener(
    "ziran-preview-ready",
    () => {
      editor.postMessage({ type: "preview-ready", session });
    },
    { once: true }
  );
  addEventListener("message", ({ data }) => {
    if (
      data?.type !== "preview-update" ||
      data.session !== session ||
      data.id <= latest
    ) {
      return;
    }
    latest = data.id;
    clearTimeout(errorTimer);
    applying = applying.then(async () => {
      if (latest !== data.id) {
        return;
      }
      if (data.error) {
        showEditError(data.error);
        return;
      }
      const reply = { type: "preview-result", session, id: data.id };
      try {
        await globalThis.ziranHotReload(data.update);
        if (latest === data.id) {
          document.getElementById("ziran-preview-error")?.remove();
          editor.postMessage(reply);
        }
      } catch (error) {
        if (latest !== data.id) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        if (error?.code !== "ZIRAN_HOST_CHANGED") {
          showEditError(message);
        }
        editor.postMessage({ ...reply, error: message, code: error?.code });
      }
    });
  });
}

module.exports = { livePreview };
