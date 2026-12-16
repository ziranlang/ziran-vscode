const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const vscode = require("vscode");
const error = (error) => ({ state: "error", error });

function text(value, max, nul = false) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    Buffer.byteLength(value) <= max &&
    (nul || !value.includes("\0"))
  );
}

function valid(q) {
  if (
    !q ||
    !["open", "save"].includes(q.op) ||
    !text(q.title, 256) ||
    !q.title ||
    !text(q.confirm, 256) ||
    !q.confirm ||
    !text(q.cancel, 256) ||
    !q.cancel ||
    !Array.isArray(q.types) ||
    q.types.length < 1 ||
    q.types.length > 8 ||
    !q.types.every(
      (type) =>
        typeof type === "string" &&
        type.length <= 127 &&
        /^[a-z0-9!#$&^_.+*\-]+\/[a-z0-9!#$&^_.+*\-]+$/i.test(type)
    )
  ) {
    return false;
  }
  return q.op === "open"
    ? Number.isInteger(q.maxBytes) && q.maxBytes >= 1 && q.maxBytes <= 1048576
    : text(q.name, 255) &&
        !!q.name &&
        ![".", ".."].includes(q.name) &&
        !/[\x00-\x1f\x7f/\\]/.test(q.name) &&
        text(q.text, 1048576, true);
}

class FileDialogs {
  reset(webview, session) {
    this.cancel();
    this.webview = webview;
    this.session = session;
  }
  cancel() {
    if (this.job) {
      this.job.cancelled = true;
      this.job.abort.abort();
    }
  }
  dispose() {
    this.cancel();
    this.webview = null;
    this.session = null;
  }
  reply(id, result, session = this.session) {
    if (this.webview && session === this.session) {
      void this.webview.postMessage({
        type: "file-picker-result",
        session,
        id,
        result
      });
    }
  }
  receive(message) {
    if (
      message?.type !== "file-picker" ||
      message.session !== this.session ||
      !this.webview ||
      !Number.isInteger(message.id) ||
      message.id < 1 ||
      message.id > 2147483647
    ) {
      return;
    }
    if (message.op === "cancel") {
      if (this.job?.id === message.id && this.job.session === message.session) {
        this.cancel();
      }
      return;
    }
    if (message.op !== "pick") {
      return;
    }
    if (!valid(message.query)) {
      this.reply(message.id, error("request"));
      return;
    }
    if (this.job) {
      this.reply(message.id, error("busy"));
      return;
    }
    const job = {
      id: message.id,
      session: message.session,
      cancelled: false,
      abort: new AbortController()
    };
    this.job = job;
    void this.pick(message.query, job)
      .then((result) => this.reply(job.id, result, job.session))
      .finally(() => {
        if (this.job === job) {
          this.job = null;
        }
        message.query.text = "";
      });
  }
  async pick(q, job) {
    let file;
    try {
      const save = q.op === "save";
      const uri = save
        ? await vscode.window.showSaveDialog({
            title: q.title,
            saveLabel: q.confirm,
            defaultUri: vscode.Uri.file(path.join(os.homedir(), q.name))
          })
        : (
            await vscode.window.showOpenDialog({
              title: q.title,
              openLabel: q.confirm,
              canSelectFiles: true,
              canSelectFolders: false,
              canSelectMany: false
            })
          )?.[0];
      if (!uri || job.cancelled) {
        return { state: "cancelled" };
      }
      if (uri.scheme !== "file") {
        return error("unavailable");
      }
      const name = path.basename(uri.fsPath);
      if (!text(name, 1024)) {
        return error("utf8");
      }
      file = await fs.open(uri.fsPath, save ? "w" : "r", 0o600);
      if (job.cancelled) {
        return { state: "cancelled" };
      }
      let contents = "";
      if (save) {
        const data = Buffer.from(q.text);
        try {
          await file.writeFile(data, { signal: job.abort.signal });
        } finally {
          data.fill(0);
        }
      } else {
        if (!(await file.stat()).isFile()) {
          return error("io");
        }
        const data = Buffer.alloc(q.maxBytes + 1);
        let size = 0;
        try {
          while (size < data.length) {
            if (job.cancelled) {
              return { state: "cancelled" };
            }
            const { bytesRead } = await file.read(data, size, data.length - size, null);
            if (!bytesRead) {
              break;
            }
            size += bytesRead;
          }
          if (size > q.maxBytes) {
            return error("size");
          }
          try {
            contents = new TextDecoder("utf-8", {
              fatal: true,
              ignoreBOM: true
            }).decode(data.subarray(0, size));
          } catch {
            return error("utf8");
          }
        } finally {
          data.fill(0);
        }
      }
      await file.close();
      file = null;
      return job.cancelled
        ? { state: "cancelled" }
        : { state: "done", name, text: contents };
    } catch (e) {
      return job.cancelled || e.name === "AbortError"
        ? { state: "cancelled" }
        : error(["EACCES", "EPERM"].includes(e.code) ? "permission" : "io");
    } finally {
      if (file) {
        await file.close().catch(() => {});
      }
    }
  }
}
module.exports = { FileDialogs };
