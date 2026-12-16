// Installed before app scripts. Only the optional files provider uses this hook.
function filePicker(editor, session) {
  let next = 0;
  const pending = new Map();
  globalThis.ziranPickText = (query, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException("Cancelled", "AbortError"));
        return;
      }
      if (next === 2147483647) {
        resolve({ state: "error", error: "capacity" });
        return;
      }
      const id = ++next;
      const cancel = () =>
        editor.postMessage({ type: "file-picker", session, id, op: "cancel" });
      pending.set(id, { resolve, signal, cancel });
      signal.addEventListener("abort", cancel, { once: true });
      editor.postMessage({ type: "file-picker", session, id, op: "pick", query });
    });
  addEventListener("message", (event) => {
    const message = event.data;
    if (message?.type !== "file-picker-result" || message.session !== session) {
      return;
    }
    const request = pending.get(message.id);
    if (!request) {
      return;
    }
    pending.delete(message.id);
    request.signal.removeEventListener("abort", request.cancel);
    request.resolve(message.result);
  });
  addEventListener(
    "pagehide",
    () => {
      for (const request of pending.values()) {
        request.cancel();
      }
    },
    { once: true }
  );
}

module.exports = { filePicker };
