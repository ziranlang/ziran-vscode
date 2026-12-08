import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import Module,{createRequire} from 'node:module';
import {test,after} from 'node:test';
const require=createRequire(import.meta.url),disposable={dispose(){}};
const commands=new Map(),providers=new Map(),diagnostics=new Map(),executed=[];
const vscode={
 commands:{registerCommand(name,callback){commands.set(name,callback);return disposable;},async executeCommand(name){executed.push(name);}},
 window:{createOutputChannel:()=>({append(){},appendLine(){},dispose(){}}),
  registerCustomEditorProvider:(name,provider)=>{providers.set(name,provider);return disposable;},
  registerWebviewViewProvider:(name,provider)=>{providers.set(name,provider);return disposable;},
  showErrorMessage:async()=>{},showInformationMessage:async()=>{},showQuickPick:async()=>undefined,
  createTerminal:()=>({show(){},sendText(){}})},
 languages:{createDiagnosticCollection:()=>({set(uri,list){diagnostics.set(uri.fsPath,list);},clear(){diagnostics.clear();},dispose(){}})},
 workspace:{workspaceFolders:[],textDocuments:[],getConfiguration:()=>({get:()=>''}),findFiles:async()=>[],onDidSaveTextDocument:()=>disposable,onDidChangeConfiguration:()=>disposable},
 Uri:{file:fsPath=>({fsPath})},Range:class {constructor(...args){this.values=args;}},
 Diagnostic:class {constructor(range,message,severity){Object.assign(this,{range,message,severity});}},DiagnosticSeverity:{Error:0}
};
const original=Module._resolveFilename;
Module._resolveFilename=function(name,...rest){return name==='vscode' ? 'vscode-mock' : original.call(this,name,...rest);};
require.cache['vscode-mock']={id:'vscode-mock',filename:'vscode-mock',loaded:true,exports:vscode};
const {activate}=require('../src/extension.js');
const {compilerFor,sourceFor,quote}=require('../src/cli.js');
const {collectDiagnostics}=require('../src/diagnostics.js');
const scratch=mkdtempSync(path.join(tmpdir(),'ziran-extension-'));
const state=new Map();
const context={subscriptions:[],globalStorageUri:{fsPath:scratch},workspaceState:{get:(key,value)=>state.get(key) ?? value,async update(key,value){state.set(key,value);}}};
activate(context);
after(()=>{for(const subscription of context.subscriptions)subscription.dispose();rmSync(scratch,{recursive:true,force:true});});
test('activation exposes Ziran commands, its sidebar, and ZX inspection',()=>{
 assert.deepEqual([...commands.keys()].sort(),['ziran.build','ziran.preview','ziran.refreshPreview','ziran.run']);
 assert.ok(providers.has('ziran.preview'));assert.ok(providers.has('ziran.moduleViewer'));
});
test('direct app.tsx source and nearest C compiler need no manifest',async()=>{
 const project=path.join(scratch,'project'),app=path.join(project,'apps','habits','app.tsx');
 mkdirSync(path.dirname(app),{recursive:true});writeFileSync(app,'export default function App(){return <p>Hello</p>;}');
 const command=path.join(project,'ziran');writeFileSync(command,'#!/bin/sh\n');chmodSync(command,0o755);
 assert.equal(compilerFor(app),command);assert.equal(await sourceFor({fsPath:app}),app);
 assert.equal(quote("app's.tsx"),"'app'\\''s.tsx'");
});
test('C compiler line and column diagnostics point at the source',()=>{
 collectDiagnostics('/tmp/app.tsx:8:12: TS2322: wrong type\n','/tmp',vscode.languages.createDiagnosticCollection());
 const [diagnostic]=diagnostics.get('/tmp/app.tsx');assert.deepEqual(diagnostic.range.values,[7,11,7,12]);
 assert.match(diagnostic.message,/TS2322/);assert.equal(diagnostic.source,'Ziran');
});
test('sidebar loads its built app directly and escapes compiler failures',async()=>{
 const provider=providers.get('ziran.preview'),view={webview:{onDidReceiveMessage(){return disposable;},cspSource:'https://preview.invalid',asWebviewUri:uri=>({toString:()=> 'https://preview.invalid'+uri.fsPath})},onDidDispose(){return disposable;}};
 await provider.resolveWebviewView(view);assert.match(view.webview.html,/Open app.tsx/);
 assert.deepEqual(executed.slice(0,2),['workbench.view.extension.ziran-preview.resetViewContainerLocation','ziran.preview.resetViewLocation']);
 const output=path.join(scratch,'web');mkdirSync(output);
 writeFileSync(path.join(output,'index.html'),'<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>');
 provider.root=output;provider.source='/tmp/app.tsx';await provider.render();
 assert.match(view.webview.html,/<base href="https:\/\/preview\.invalid/);
  assert.match(view.webview.html,/<style nonce="[a-f0-9]+">html,body\{margin:0;padding:0\}<\/style>/);
 assert.match(view.webview.html,/main\.js\?revision=/);
 assert.match(view.webview.html,/unhandledrejection/);
 assert.match(view.webview.html,/acquireVsCodeApi/);
 assert.deepEqual(view.webview.options.localResourceRoots,[{fsPath:output}]);
 provider.error='<script>invalid</script>';await provider.render();assert.ok(!view.webview.html.includes('<script>invalid'));
 assert.match(view.webview.html,/&lt;script&gt;invalid/);assert.ok(!view.webview.html.includes('<iframe'));
});
