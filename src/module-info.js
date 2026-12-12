const path = require("node:path");

function moduleIdentity(info, index, file) {
  return index === info.root && file ? file : info.modules[index].identity;
}

function moduleOrigin(module) {
  if (module.cSource) {
    return `C source · ${module.cSource}`;
  }
  return module.nativeBindings.length ? "C host bindings" : "ZX instructions";
}

function frontendLabel(source, info) {
  switch (path.extname(source)) {
    case ".lua":
      return info.modules.some((module) =>
        module.nativeBindings.some((name) => name.startsWith("love."))
      )
        ? "Lua / LÖVE"
        : "Lua";
    case ".c":
      return "C";
    case ".tsx":
      return "TSX";
    case ".ts":
      return "TypeScript";
    default:
      return "ZX";
  }
}

module.exports = { moduleIdentity, moduleOrigin, frontendLabel };
