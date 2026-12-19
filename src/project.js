const fs = require("node:fs");
const path = require("node:path");

const MANIFEST = "ziran.toml";

function scalar(value) {
  const text = String(value).trim();
  const double = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(text);
  if (double) {
    return double[1].replace(/\\(["\\])/g, "$1");
  }
  const single = /^'([^']*)'(?:\s+#.*)?$/.exec(text);
  if (single) {
    return single[1];
  }
  return text.split("#")[0].trim();
}

function parseManifest(text) {
  const manifest = { entry: null, entries: [] };
  let section = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const heading = /^\[\s*?"?([^"\]]+?)"?\s*?\]$/.exec(line);
    if (heading) {
      section = heading[1];
      continue;
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!pair || !section) {
      continue;
    }
    const value = scalar(pair[2]);
    if (section === "app" && pair[1] === "source" && value) {
      manifest.entry = value;
    } else if (section === "package" && !manifest.entry) {
      if (pair[1] === "entry" && value) {
        manifest.entry = value;
      }
    } else if (section === "entries" && value) {
      manifest.entries.push({ name: pair[1], file: value });
    }
  }
  return manifest;
}

function manifestFor(directory) {
  try {
    return parseManifest(fs.readFileSync(path.join(directory, MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

function manifestEntries(root, manifest) {
  const resolved = [];
  const seen = new Set();
  const push = (label, file) => {
    if (file && !seen.has(file)) {
      seen.add(file);
      resolved.push({ label, file });
    }
  };
  for (const { name, file } of manifest.entries) {
    push(name, path.resolve(root, file));
  }
  if (manifest.entry) {
    push(path.basename(manifest.entry), path.resolve(root, manifest.entry));
  }
  return resolved;
}

function isWithin(roots, directory) {
  return roots.some((root) => root === directory);
}

function manifestRootFor(source, folders) {
  const roots = (folders || []).map((folder) => path.resolve(folder));
  let directory = path.dirname(path.resolve(source));
  for (;;) {
    if (fs.existsSync(path.join(directory, MANIFEST))) {
      return directory;
    }
    if (isWithin(roots, directory)) {
      return null;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

function assetsDirectoryFor(source, folders) {
  const roots = (folders || []).map((folder) => path.resolve(folder));
  let directory = path.dirname(path.resolve(source));
  for (;;) {
    const assets = path.join(directory, "assets");
    if (fs.statSync(assets, { throwIfNoEntry: false })?.isDirectory()) {
      return assets;
    }
    if (fs.existsSync(path.join(directory, MANIFEST))) {
      return null;
    }
    if (isWithin(roots, directory)) {
      return null;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

module.exports = {
  MANIFEST,
  parseManifest,
  manifestFor,
  manifestEntries,
  manifestRootFor,
  assetsDirectoryFor
};
