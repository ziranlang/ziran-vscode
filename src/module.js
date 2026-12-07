const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const vscode = require('vscode');
const {compilerFor,runCompiler} = require('./cli');
const {escapeHtml} = require('./diagnostics');
function moduleHtml(info) {
  const modules=info.modules.map(module=>`<h2>${escapeHtml(module.id)}</h2><table><tr><th>Export</th><th>Type</th></tr>${module.exports.map(value=>`<tr><td>${escapeHtml(value.name)}</td><td><code>${escapeHtml(value.type)}</code></td></tr>`).join('')}</table>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:var(--vscode-font-family);color:var(--vscode-editor-foreground);padding:12px}table{border-collapse:collapse}th,td{border:1px solid var(--vscode-panel-border);padding:4px 8px;text-align:left}code{white-space:pre-wrap}p{overflow-wrap:anywhere}</style></head><body><h1>ZX Module</h1><p>${info.size} bytes · ${info.functions} functions</p><p>Entry: ${info.entry}; UI: ${info.view}</p><p>SHA-256: ${escapeHtml(info.sha256)}</p><p>Services: ${info.services.map(escapeHtml).join(', ') || 'none'}</p>${modules}</body></html>`;
}
function registerModuleViewer(context) {
  context.subscriptions.push(vscode.window.registerCustomEditorProvider('ziran.moduleViewer',{
    openCustomDocument(uri) {return {uri,dispose(){}};},
    async resolveCustomEditor(document,panel) {
      panel.webview.options={enableScripts:false};
      try {
        const file=document.uri.fsPath;
        const result=await runCompiler(compilerFor(file),['inspect',file],path.dirname(file));
        if(result.code!==0) throw Error(result.stderr.trim());
        const bytes=await fs.readFile(file);
        panel.webview.html=moduleHtml({...JSON.parse(result.stdout),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
      } catch(error) {panel.webview.html=`<!doctype html><p>${escapeHtml(error.message)}</p>`;}
    }
  },{supportsMultipleEditorsPerDocument:false}));
}
module.exports={moduleHtml,registerModuleViewer};
