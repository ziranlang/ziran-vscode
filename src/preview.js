const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomBytes} = require('node:crypto');
const vscode = require('vscode');
const {compilerFor,runCompiler} = require('./cli');
const {collectDiagnostics,escapeHtml} = require('./diagnostics');
const {FileDialogs} = require('./files/host');
const {filePicker} = require('./files/webview');
const {assetsDirectoryFor} = require('./project');
const { entryDetails } = require("./entry-details");
const REBUILD_PATTERN=/\.(tsx?|lua|c|h|css|txt|png|webp|svg|jpg|jpeg|gif|wav|ogg|mp3|toml|json|zx)$/;
class Preview {
  constructor(context,channel,diagnostics) {
    this.context=context;this.channel=channel;this.diagnostics=diagnostics;this.watchers=new Map();
    this.files=new FileDialogs();
    this.disposed=false;this.pending=null;this.running=null;this.root=null;this.assets=null;this.view=null;this.source=context.workspaceState.get('preview.source',null);this.error=null;this.loading=false;this.relocating=false;this.restored=false;this.revision=0;
  }
  async resolveWebviewView(view) {
    this.view=view;
    this.context.subscriptions.push(view.onDidDispose(()=>{if(this.view===view) {this.files.dispose();this.view=null;}}));
    this.context.subscriptions.push(view.webview.onDidReceiveMessage(message=>{
      if(this.view!==view) return;
      this.files.receive(message);
      if(message?.type==='runtime-error' && typeof message.message==='string')
        this.channel.appendLine(`Preview runtime error: ${message.message}`);
    }));
    // A restored view can open without Play. Migrate its saved location too.
    if(!this.restored && !this.relocating) await this.restoreLocation();
    if(this.source && !this.root && !this.error && !this.running && !this.relocating)
      await this.open(this.source,{focus:false});
    else await this.render();
  }
  async render() {
    if(!this.view || this.relocating) return;
    const view=this.view,webview=view.webview,nonce=randomBytes(16).toString('hex');
    view.description=this.source ? path.basename(this.source) : '';
    webview.options={enableScripts:true,localResourceRoots:this.root ? [vscode.Uri.file(this.root),...(this.assets ? [vscode.Uri.file(this.assets)] : [])] : []};
    if(this.loading || this.error || !this.root) {
      this.files.dispose();
      webview.html=`<!doctype html><html><body style="color:var(--vscode-foreground);font-family:var(--vscode-font-family);white-space:pre-wrap"><p>${escapeHtml(this.loading ? `Building ${path.basename(this.source)}…` : this.error || 'Run Ziran: Preview App to build and preview a Ziran app entry. Open a source file or a ziran.toml project, or pick an entry when asked.')}</p></body></html>`;
      return;
    }
    const base=webview.asWebviewUri(vscode.Uri.file(this.root+path.sep)).toString();
    const csp=webview.cspSource;
    const policy=`default-src 'none'; img-src ${csp} data: blob:; script-src ${csp} 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src ${csp} 'unsafe-inline'; connect-src ${csp} https: http:; font-src ${csp} data:`;
    const root=this.root,revision=this.revision;
    const assets=this.assets ? webview.asWebviewUri(vscode.Uri.file(this.assets+path.sep)).toString() : null;
    let html=await fs.readFile(path.join(root,'index.html'),'utf8');
    // VS Code's webview stylesheet adds body padding. App viewport measurements
    // must describe the space the app can actually use, as in its browser host.
    html=html.replace(/<html\b[^>]*>/i,tag=>`${tag}<base href="${escapeHtml(base)}"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy)}"><style nonce="${nonce}">html,body{margin:0;padding:0}</style>${assets ? `<meta name="ziran-assets-base" content="${escapeHtml(assets)}">` : ''}`)
      .replace(/<script\b/g,`<script nonce="${nonce}"`)
      .replace(/src="\.\/([A-Za-z0-9][A-Za-z0-9._-]*\.js)"/g,(match,name)=>`src="${escapeHtml(base+name+'?revision='+revision)}"`);
    const report=`<script nonce="${nonce}">
      const editor=acquireVsCodeApi();
      (${filePicker.toString()})(editor,'${nonce}');
      function report(error){
        const message=error instanceof Error ? error.stack || error.message : String(error);
        editor.postMessage({type:'runtime-error',message});
        let notice=document.getElementById('ziran-preview-error');
        if(!notice){notice=document.createElement('pre');notice.id='ziran-preview-error';notice.setAttribute('role','alert');notice.style.cssText='white-space:pre-wrap;padding:12px;color:var(--vscode-errorForeground);background:var(--vscode-editor-background)';document.body.prepend(notice);}
        notice.textContent=message;
      }
      addEventListener('error',event=>{
        if(event instanceof ErrorEvent) report(event.error || event.message);
        else if(event.target instanceof HTMLScriptElement)
          report('Cannot load preview script: '+event.target.src);
      },true);
      addEventListener('unhandledrejection',event=>report(event.reason));
    </script>`;
    html=html.replace(/<body\b[^>]*>/i,tag=>tag+report+(this.entryInfo?.html || ""));
    if(this.view===view && this.root===root && this.revision===revision && !this.loading && !this.error && !this.disposed && !this.relocating) {
      this.files.reset(webview,nonce);webview.html=html;
    }
  }
  async open(source,{focus=true}={}) {
    if(this.disposed) return;
    if(focus) {
      // Wait for the current build before VS Code disposes and restores the view.
      await this.running;
      if(this.disposed) return;
      await this.restoreLocation();
    }
    if(this.disposed) return;
    this.pending=source;
    if(!this.running) this.running=this.buildPending().finally(()=>{this.running=null;});
    // Show the build state immediately, including on the first Play. Otherwise
    // a cold build leaves the sidebar closed until compilation has finished.
    if(focus && !this.disposed) await vscode.commands.executeCommand('ziran.preview.focus');
    await this.running;
    // Layout restoration can dispose the loading view; reveal the completed result.
    if(focus && !this.disposed) await vscode.commands.executeCommand('ziran.preview.focus');
  }
  async restoreLocation() {
    this.restored=true;this.relocating=true;
    try {
      // A fresh container identity also avoids an old cached Activity Bar default.
      await vscode.commands.executeCommand('workbench.view.extension.ziran-preview.resetViewContainerLocation');
      await vscode.commands.executeCommand('ziran.preview.resetViewLocation');
    } finally {this.relocating=false;}
  }
  async buildPending() {
    while(this.pending && !this.disposed) {
      const source=this.pending;this.pending=null;
      const sourceRoot=vscode.workspace.getWorkspaceFolder(vscode.Uri.file(source))?.uri.fsPath || path.dirname(source);
      if(source!==this.source || !this.watchers.size) this.watch([sourceRoot]);
      this.source=source;
      this.assets=await assetsDirectoryFor(source, vscode.workspace.workspaceFolders?.map(folder=>folder.uri.fsPath));
      const hash=createHash('sha256').update(source).digest('hex').slice(0,16);
      const output=path.join(this.context.globalStorageUri.fsPath,'build',hash);
      this.loading=true;this.error=null;
      try {
        await this.context.workspaceState.update('preview.source',source);
        if(this.disposed) break;
        await this.render();
        const command=compilerFor(source);
        const stem=path.join(output,'index');
        this.channel.appendLine(`$ ${command} build ${source} --target web -o ${stem}`);
        const result=await runCompiler(command,['build',source,'--target','web','-o',stem],path.dirname(source));
        if(this.disposed) break;
        this.channel.append(result.stdout);this.channel.append(result.stderr);
        collectDiagnostics(result.stderr,path.dirname(source),this.diagnostics);
        if(result.code!==0) throw Error(result.stderr.trim() || 'Ziran build failed. See the Ziran output channel.');
        const info=await runCompiler(command,['inspect',path.join(output,'index-web.zx')],path.dirname(source));
        if(this.disposed) break;
        if(info.code!==0) throw Error(info.stderr.trim() || 'Cannot inspect the built ZX module.');
        const inspection = JSON.parse(info.stdout);
        const {modules} = inspection;
        this.entryInfo = entryDetails(inspection, source);
        this.channel.appendLine(this.entryInfo.text);
        this.watch([sourceRoot,...modules.filter(module=>/\.(tsx?|lua|c|h|zx)$/.test(module.id))
          .map(module=>path.dirname(path.resolve(path.dirname(source),module.id)))]);
        // Module initializers can own the event loop and canvas without an
        // exported main or default UI, as in Lua/LÖVE applications.
        await fs.access(path.join(output,'index.html'));
        if(this.pending) continue;
        this.root=output;this.error=null;this.revision++;
      } catch(error) {this.error=error.message;this.channel.appendLine(`Preview build error: ${error.message}`);}
      finally {this.loading=false;}
      await this.render();
    }
  }
  watch(roots) {
    const directories=[...new Set(roots.map(root=>path.resolve(root)))].sort((a,b)=>a.length-b.length);
    const selected=directories.filter((root,index)=>!directories.slice(0,index).some(parent=>root.startsWith(parent+path.sep)));
    for(const [root,watcher] of this.watchers) {
      if(!selected.includes(root)) {watcher.dispose();this.watchers.delete(root);}
    }
    for(const root of selected) {
      if(this.watchers.has(root)) continue;
      const watcher=vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root,'**/*'));
      watcher.onDidChange(uri=>this.changed(uri));
      watcher.onDidCreate(uri=>this.changed(uri));
      watcher.onDidDelete(uri=>this.changed(uri));
      this.watchers.set(root,watcher);
    }
  }
  changed(uri) {
    if(this.disposed || !this.source || !REBUILD_PATTERN.test(uri.fsPath)) return;
    if(uri.fsPath!==this.source) {
      const root=[...this.watchers.keys()].find(root=>uri.fsPath.startsWith(root+path.sep));
      if(!root || path.relative(root,uri.fsPath).split(path.sep).some(part=>['build','node_modules','.git'].includes(part))) return;
    }
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>void this.open(this.source,{focus:false}).catch(error=>this.channel.appendLine(error.message)),150);
  }
  dispose() {
    this.files.dispose();
    this.disposed=true;this.pending=null;clearTimeout(this.timer);
    for(const watcher of this.watchers.values()) watcher.dispose();
    this.watchers.clear();
  }
}
module.exports={Preview,REBUILD_PATTERN};
