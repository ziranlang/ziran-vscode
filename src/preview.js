const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomBytes} = require('node:crypto');
const vscode = require('vscode');
const {compilerFor,runCompiler} = require('./cli');
const {collectDiagnostics,escapeHtml} = require('./diagnostics');
class Preview {
  constructor(context,channel,diagnostics) {
    this.context=context;this.channel=channel;this.diagnostics=diagnostics;
    this.disposed=false;this.pending=null;this.running=null;this.root=null;this.view=null;this.source=null;this.error=null;this.revision=0;
  }
  async resolveWebviewView(view) {
    this.view=view;
    view.onDidDispose(()=>{this.view=null;});
    await this.render();
  }
  async render() {
    if(!this.view) return;
    const view=this.view,webview=view.webview,nonce=randomBytes(16).toString('hex');
    view.description=this.source ? path.basename(this.source) : '';
    webview.options={enableScripts:true,localResourceRoots:this.root ? [vscode.Uri.file(this.root)] : []};
    if(this.error || !this.root) {
      webview.html=`<!doctype html><html><body style="color:var(--vscode-foreground);font-family:var(--vscode-font-family);white-space:pre-wrap"><p>${escapeHtml(this.error || 'Open app.tsx and run Ziran: Preview App.')}</p></body></html>`;
      return;
    }
    const base=webview.asWebviewUri(vscode.Uri.file(this.root+path.sep)).toString();
    const csp=webview.cspSource;
    const policy=`default-src 'none'; img-src ${csp} data: blob:; script-src ${csp} 'nonce-${nonce}'; style-src ${csp} 'unsafe-inline'; connect-src ${csp} https: http:; font-src ${csp} data:`;
    let html=await fs.readFile(path.join(this.root,'index.html'),'utf8');
    html=html.replace(/<html\b[^>]*>/i,tag=>`${tag}<base href="${escapeHtml(base)}"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy)}">`)
      .replace(/<script\b/g,`<script nonce="${nonce}"`)
      .replace(/src="\.\/main\.js"/g,`src="${escapeHtml(base+'main.js?revision='+this.revision)}"`);
    if(this.view===view && !this.disposed) webview.html=html;
  }
  async open(source) {
    if(this.disposed) return;
    this.pending=source;
    if(!this.running) this.running=this.buildPending().finally(()=>{this.running=null;});
    await this.running;
    if(!this.disposed) await vscode.commands.executeCommand('ziran.preview.focus');
  }
  async buildPending() {
    while(this.pending && !this.disposed) {
      const source=this.pending;this.pending=null;this.source=source;
      const hash=createHash('sha256').update(source).digest('hex').slice(0,16);
      const output=path.join(this.context.globalStorageUri.fsPath,'build',hash);
      const command=compilerFor(source);
      const directory=path.isAbsolute(command) ? path.dirname(command) : path.dirname(source);
      this.watchRoot=path.basename(directory)==='build' ? path.dirname(directory) : directory;
      try {
        this.channel.appendLine(`$ ${command} build ${source} --target web -o ${output}`);
        const result=await runCompiler(command,['build',source,'--target','web','-o',output],path.dirname(source));
        if(this.disposed) break;
        this.channel.append(result.stdout);this.channel.append(result.stderr);
        collectDiagnostics(result.stderr,path.dirname(source),this.diagnostics);
        if(result.code!==0) throw Error(result.stderr.trim() || 'Ziran build failed. See the Ziran output channel.');
        await fs.access(path.join(output,'index.html'));
        if(this.pending) continue;
        this.root=output;this.error=null;this.revision++;
      } catch(error) {this.error=error.message;}
      await this.render();
    }
  }
  changed(uri) {
    if(!this.source || !/\.(tsx?|css|txt|png|webp|zx)$/.test(uri.fsPath)) return;
    if(uri.fsPath!==this.source && !uri.fsPath.startsWith(this.watchRoot+path.sep)) return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>void this.open(this.source),150);
  }
  dispose() {
    this.disposed=true;this.pending=null;clearTimeout(this.timer);
  }
}
module.exports={Preview};
