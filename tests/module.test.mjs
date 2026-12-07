import assert from 'node:assert/strict';
import Module,{createRequire} from 'node:module';
import {test} from 'node:test';
const require=createRequire(import.meta.url),original=Module._resolveFilename;
Module._resolveFilename=function(name,...rest){return name==='vscode' ? 'vscode-mock' : original.call(this,name,...rest);};
require.cache['vscode-mock']={id:'vscode-mock',filename:'vscode-mock',loaded:true,exports:{}};
const {moduleHtml}=require('../src/module.js');
test('module view displays current compiler inspection data and typed exports',()=>{
 const html=moduleHtml({size:124,functions:3,entry:-1,view:0,sha256:'0123',services:['http'],modules:[{id:'app.tsx',exports:[{name:'default',type:'() => import("ziran").Element'}]}]});
 assert.match(html,/app.tsx/);assert.match(html,/default/);assert.match(html,/3 functions/);assert.match(html,/http/);
 assert.ok(html.includes('() =&gt; import(&quot;ziran&quot;).Element'));
});
test('module names, exports and type strings cannot inject HTML',()=>{
 const html=moduleHtml({size:1,functions:0,entry:-1,view:-1,sha256:'hash',services:[],modules:[{id:'<script>bad</script>',exports:[{name:'<img>',type:'<b>number</b>'}]}]});
 assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img>'));assert.match(html,/&lt;b&gt;number/);
});
