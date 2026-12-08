const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFile} = require('node:child_process');
const vscode = require('vscode');
function executable(file) {
  try {return fs.statSync(file).isFile() && (fs.accessSync(file,fs.constants.X_OK),true);}
  catch {return false;}
}
function compilerFor(source) {
  const configured=vscode.workspace.getConfiguration('ziran').get('command','');
  if(configured) return configured;
  const starts=[path.dirname(source),...(vscode.workspace.workspaceFolders || []).map(f=>f.uri.fsPath)];
  for(const start of starts) {
    let directory=start;
    for(;;) {
      const command=path.join(directory,'ziran');
      if(executable(command)) return command;
      const compiler=path.join(directory,'build','ziran-compile');
      if(executable(compiler)) return compiler;
      const parent=path.dirname(directory);
      if(parent===directory) break;
      directory=parent;
    }
  }
  const installed=path.join(os.homedir(),'.local','bin','ziran');
  return executable(installed) ? installed : 'ziran';
}
function isSource(file) {return /\.(tsx?|zx)$/.test(file) && !file.endsWith('.d.ts');}
async function sourceFor(uri) {
  let source;
  if(uri && uri.fsPath && isSource(uri.fsPath)) {
    source=uri.fsPath;
  } else {
    const editor=vscode.window.activeTextEditor;
    if(editor && isSource(editor.document.uri.fsPath)) {
      if(editor.document.isUntitled) throw Error('Save the source before running it.');
      source=editor.document.uri.fsPath;
    } else {
      const entries=await vscode.workspace.findFiles('**/app.tsx','**/{node_modules,build,.git}/**',100);
      if(entries.length===1) source=entries[0].fsPath;
      else if(entries.length>1) source=await vscode.window.showQuickPick(entries.map(f=>f.fsPath),{placeHolder:'Select an app.tsx to run'});
      else throw Error('Open a TypeScript/TSX source or ZX image first.');
    }
  }
  // Include dirty imported documents even when they have no visible editor.
  // Builds read disk; document.save() also runs the editor's save participants.
  if(source) for(const document of vscode.workspace.textDocuments) {
    if(!document.isUntitled && document.uri.scheme==='file' && document.isDirty && !await document.save())
      throw Error('Files were not saved. Build cancelled.');
  }
  return source;
}
function runCompiler(command,args,cwd) {
  return new Promise(resolve=>execFile(command,args,{cwd,maxBuffer:32*1024*1024},(error,stdout,stderr)=>
    resolve({code:error ? (typeof error.code==='number' ? error.code : 1) : 0,
      stdout,stderr:stderr || (error ? error.message : '')})));
}
function quote(value) {return `'${value.replace(/'/g,`'\\''`)}'`;}
module.exports={compilerFor,sourceFor,runCompiler,quote};
