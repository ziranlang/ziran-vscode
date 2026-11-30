// Actual installed/development extension, private Xvfb display and owned process.
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { editor } from './editor.mjs';
import assert from 'node:assert/strict';

const repo = path.resolve(import.meta.dirname, '..');
const runtime = await fs.mkdtemp(path.join(import.meta.dirname, '.runtime-run-'));
const real = Boolean(process.env.ZIRAN_PREVIEW_PROJECT);
const project = process.env.ZIRAN_PREVIEW_PROJECT || path.join(runtime, 'hello');
const typescript = process.env.ZIRAN_RUN_TYPESCRIPT === '1';
const entry = process.env.ZIRAN_PREVIEW_ENTRY || (typescript ? 'src/hello.ts' : 'hello.zi');
const installed = process.env.ZIRAN_INSTALLED_EXTENSION;
const nativeOnly = process.env.ZIRAN_RUN_NATIVE === '1';
let child, browser;
try {
  const command = process.env.ZIRAN_PREVIEW_COMMAND || path.resolve(repo, '../ziran/build/bin/ziran');
  if (nativeOnly || typescript) {
    if (nativeOnly) assert.ok(real, 'Native inspection uses an existing project and example');
    const user = path.join(runtime, 'profile/User');
    await fs.mkdir(user, { recursive: true });
    await fs.writeFile(path.join(user, 'settings.json'), JSON.stringify({
      'ziran.command': command,
      'ziran.previewTargets': typescript ? ['c', 'go', 'wasm', 'native', 'typescript'] : ['native'],
    }));
  }
  if (typescript && !real) {
    await fs.mkdir(path.join(project, 'src'), { recursive: true });
    await fs.writeFile(path.join(project, 'ziran.toml'), '[package]\nname="preview_typescript"\nentry="src/hello.ts"\nmodule_roots=["src"]\n' +
      '[toolchain]\ngit="https://git.waozi.xyz/ziranlang/ziran.git"\nref="master"\n');
    await fs.writeFile(path.join(project, 'ziran.local.toml'),
      `[overrides]\nziran=${JSON.stringify(path.resolve(repo, '../ziran'))}\n`);
    await fs.writeFile(path.join(project, entry), 'export function main(): s32 { return s32(7); }\n');
    await promisify(execFile)(command, ['lock'], { cwd: project });
  } else if (!real) {
    const ziran = path.resolve(repo, '../ziran');
    const hello = path.join(ziran, 'examples/hello.zi');
    const c = path.join(project, 'c');
    const go = path.join(project, 'go');
    await fs.mkdir(project, { recursive: true });
    for (const [tool, output, flags] of [['zi2c', c, ['--emit-main']], ['zi2go', go, ['--pkg', 'main', '--exe']]]) {
      await promisify(execFile)(path.join(ziran, 'build/bin', tool), ['--root', path.dirname(hello), '--entry', 'hello:main',
        ...flags, '-o', output, hello]);
    }
    await fs.writeFile(path.join(go, 'go.mod'), 'module example.com/hello\n\ngo 1.20\n');
    const gate = await fs.readFile(path.join(ziran, 'tests/c_roundtrip_cases.zi'), 'utf8');
    const sequencing = /\.\{name = "sequencing", source = #string C\n([\s\S]+?)\nC\n/.exec(gate)?.[1];
    assert.ok(sequencing);
    await fs.writeFile(path.join(project, 'sequencing.c'), `${sequencing}\n`);
    await fs.mkdir(path.join(project, '.vscode'), { recursive: true });
    await fs.writeFile(path.join(project, 'hello.zi'), 'main :: () { print("Hello, World!\\n"); }\n');
    // A module without main, and the program that imports it.
    await fs.writeFile(path.join(project, 'frame.zi'), 'Frame :: () -> s32 { return 7 }\n');
    await fs.writeFile(path.join(project, 'desktop_frame.zi'), '#import "frame"\nmain :: () -> s32 { return Frame() }\n');
    await fs.writeFile(path.join(project, '.vscode/settings.json'), JSON.stringify({
      'ziran.command': path.resolve(repo, '../ziran/build/bin/ziran'),
      'ziran.previewTargets': ['c', 'go', 'wasm', 'zx'],
    }));
  }
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  child = spawn(editor, ['--no-sandbox', '--disable-gpu',
    '--disable-workspace-trust', '--disable-extensions', '--skip-welcome', '--skip-release-notes',
    '--user-data-dir', path.join(runtime, 'profile'), '--extensions-dir',
    installed ? path.dirname(installed) : path.join(runtime, 'extensions'),
    `--extensionDevelopmentPath=${installed || repo}`,
    `--extensionTestsPath=${path.join(repo, 'tests/extension-host.cjs')}`,
    `--remote-debugging-port=${port}`, process.env.ZIRAN_PREVIEW_WORKSPACE || project], {
    env: { ...process.env, ZIRAN_PREVIEW_PROJECT: project,
      ZIRAN_PREVIEW_ENTRY: entry, ZIRAN_PREVIEW_RUNTIME: runtime,
      ZIRAN_RUN_TEST: '1', HARMONY_DESKTOP_RECOVERY: '0' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  for (let attempt = 0; attempt < 600; attempt++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); break; } catch {}
    if (child.exitCode !== null) throw Error(`Owned VS Code exited ${child.exitCode}: ${errors}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(browser, errors);
  let run;
  for (let attempt = 0; attempt < 600 && !run; attempt++) {
    for (const context of browser.contexts()) for (const page of context.pages()) for (const frame of page.frames()) {
      if (await frame.locator(typescript ? '#tabs' : '#screen').count()) run = frame;
    }
    if (!run) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(run, `Ziran Run webview must open: ${errors}`);
  if (typescript) {
    const tab = name => run.locator('#tabs').getByRole('tab', { name, exact: true });
    const view = name => run.locator('#views [role=tab]').filter({ hasText: new RegExp(`^${name.replaceAll('.', '\\.')} *(?:✕)?$`) });
    const code = run.locator('#code');
    const action = name => run.getByRole('button', { name, exact: true });
    await tab('TypeScript').click({ timeout: 180000 });
    await view('Source').click();
    assert.match(await code.textContent(), /function main/);
    await action('Open in editor').waitFor();
    await view('Generated .zi').click();
    if (process.env.ZIRAN_TYPESCRIPT_DIAGNOSTIC) {
      assert.match(await code.textContent(), new RegExp(process.env.ZIRAN_TYPESCRIPT_DIAGNOSTIC));
      console.log(`Local VS Code TypeScript test: ${entry} shows authored TS and the converter error at Generated .zi.`);
    } else {
      assert.match(await code.textContent(), /main\s*::/);
      await action('Select for Compare').click();
      await view('Source').click();
      await action('Compare with Selected').click();
      const page = browser.contexts()[0].pages()[0];
      await page.locator('.monaco-diff-editor').first().waitFor({ timeout: 20000 });
      await view('ZIR').click();
      assert.match(await code.textContent(), /module hello/);
      await view('TypeScript').click();
      assert.match(await code.textContent(), /function/);
      await action('Diff against authored TypeScript').waitFor();
      await action('Open in editor').click();
      await fs.writeFile(path.join(runtime, 'diagnostics-request'), '');
      const snapshot = path.join(runtime, 'diagnostics-state');
      for (let attempt = 0; !await fs.access(snapshot).then(() => true, () => false); attempt++) {
        assert.ok(attempt < 100, 'Editor did not report the opened file');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.match(JSON.parse(await fs.readFile(snapshot, 'utf8')).file, /typescript[/\\]hello\.ts$/);
      await view('Round-trip .zi').click();
      assert.match(await code.textContent(), /(?:main\s*::|ts2zi\.lower\.type)/);
      for (const [name, stage] of [['C', 'C'], ['Go', 'Go'], ['Wasm', 'WAT'], ['Native', 'ZX']]) {
        await tab(name).click({ timeout: 180000 });
        assert.deepEqual((await run.locator('#views').getByRole('tab').allTextContents()).slice(0, 3),
          ['Source', 'Generated .zi', 'ZIR']);
        await view(stage).click();
        await action('Open in editor').waitFor();
      }
      await view('Binary').click();
      await action('Select for Compare').click();
      await tab('Wasm').click();
      await view('Binary').click();
      await action('Compare with Selected').click();
      await page.getByRole('tab', { name: /final\.elf ↔ hello\.wasm/ }).waitFor({ timeout: 20000 });
      console.log(`Local VS Code TypeScript test: ${entry} opened and diffed stages and inspected C, Go, Wasm, Native and TypeScript.`);
    }
    assert.equal(await fs.readFile(path.join(runtime, 'activated'), 'utf8'), installed || repo);
    await fs.writeFile(path.join(runtime, 'done'), '');
  } else if (nativeOnly) {
    await run.waitForFunction(() => document.querySelector('#screen').textContent === 'Hello, World!\n',
      null, { timeout: 180000 });
    const native = run.locator('#tabs').getByRole('tab', { name: 'Native', exact: true });
    await native.click({ timeout: 180000 });
    assert.deepEqual(await run.locator('#views').getByRole('tab').allTextContents(),
      ['Source', 'ZIR', 'LIR', 'Optimized', 'ZX', 'Assembly', 'Binary']);
    const view = name => run.locator('#views').getByRole('tab', { name, exact: true });
    await view('LIR').click();
    assert.match(await run.locator('#code').textContent(), /^lir \d+ entry/);
    await view('ZX').click();
    await run.waitForFunction(() => document.querySelector('#hex-title').textContent.startsWith('final.zx'));
    await view('Assembly').click();
    await run.locator('#program-only').uncheck();
    assert.match(await run.locator('#code').textContent(), /^ELF header\n[\s\S]*<hello:main>:[\s\S]*syscall/);
    await run.locator('#program-only').check();
    assert.match(await run.locator('#code').textContent(), /^<hello:main>:\n/);
    assert.doesNotMatch(await run.locator('#code').textContent(), /ELF header|<runtime/);
    await run.locator('#program-only').uncheck();
    await view('Binary').click();
    await run.waitForFunction(() => /^── ELF header · 0x0–0x40 · 64 bytes\n00000000  7f 45 4c 46 /
      .test(document.querySelector('#hex-rows').textContent));
    await run.locator('#program-only').check();
    await run.waitForFunction(() => /^── hello:main · 0x/.test(document.querySelector('#hex-rows').textContent));
    assert.equal(await fs.readFile(path.join(runtime, 'activated'), 'utf8'), installed || repo);
    await fs.writeFile(path.join(runtime, 'done'), '');
    console.log(`Local installed VS Code Native test: ${entry}; Source, ZIR, LIR, Optimized, ZX, full and program-only Assembly and Binary views passed.`);
  } else if (real) {
    await run.waitForFunction(() => document.querySelector('[role=tab]'), null, {timeout:180000});
    for (const tab of ['C', 'Go']) {
      await run.locator('#tabs').getByRole('tab', {name: tab, exact: true}).click({timeout:180000});
      await run.locator('#views').getByRole('tab', {name: tab, exact: true}).click({timeout:180000});
      const extension = {C:'c', Go:'go'}[tab];
      await run.locator('#code').filter({hasText: /function|#include|package/}).waitFor({timeout:180000});
      // All files share one tree; the entry module is selected first.
      const own = run.locator('#file-tree button[aria-selected=true]');
      assert.equal(await own.getAttribute('data-file'), `${path.basename(entry, '.zi')}.${extension}`);
      assert.doesNotMatch(await run.locator('#code').textContent(), /cannot find imported module/);
    }
    // The program's bundle and run use one toolchain: a project bundle is
    // never read by a different install that rejects its ZIR.
    await run.waitForFunction(() => !/…/.test(document.querySelector('#status').textContent), null, { timeout: 180000 });
    const status = await run.locator('#status').textContent();
    const problems = await run.locator('#problems').textContent();
    assert.doesNotMatch(problems, /unsupported ZIR version|invalid embedded ZIR/, problems);
    assert.match(status, /^Up to date/, `${status}\n${problems}`);
    assert.equal(await fs.readFile(path.join(runtime, 'activated'), 'utf8'), installed || repo);
    await fs.writeFile(path.join(runtime, 'done'), '');
    console.log(`Local VS Code test: ${entry} ran (${status.trim()}); C and Go resolved with real project dependencies; workspace ${process.env.ZIRAN_PREVIEW_WORKSPACE || project}.`);
  } else {
    const tab = (name) => run.locator('#tabs').getByRole('tab', { name, exact: true });
    const view = (name) => run.locator('#views').getByRole('tab', { name, exact: true });
    const code = () => run.locator('#code').textContent();
    const rows = () => run.locator('#hex-rows').textContent();
    // Rows are drawn once their page of bytes arrives from the extension.
    const firstRow = async (pattern) => run.waitForFunction((source) =>
      new RegExp(source).test(document.querySelector('#hex-rows').textContent.split('\n')[0]),
      pattern.source, { timeout: 60000 });
    const secondRow = async (pattern) => run.waitForFunction((source) =>
      new RegExp(source).test(document.querySelector('#hex-rows').textContent.split('\n')[1] || ''),
      pattern.source, { timeout: 60000 });
    // One chain for every target: C and Go stop after ZIR; Wasm and Native go through ZX.
    const zirChain = ['Source', 'ZIR'];
    const pipeline = [...zirChain, 'LIR', 'Optimized', 'ZX'];
    await run.waitForFunction(() => document.querySelector('#screen').textContent === 'Hello, World!\n');
    await tab('Native').waitFor({ timeout: 180000 });
    await run.waitForFunction(() => !document.querySelector('#status').textContent.includes('…'), null, { timeout: 180000 });
    // The program can finish before the slowest target; wait for every tab.
    await run.waitForFunction(() => ![...document.querySelectorAll('#tabs [role=tab]')].some(item => item.textContent.endsWith('…')),
      null, { timeout: 180000 });
    assert.deepEqual(await run.locator('#tabs').getByRole('tab').allTextContents(),
      ['C', 'Go', 'Wasm', 'Native', 'Ziran → C → Ziran', 'Ziran → Go → Ziran']);
    assert.deepEqual(await run.locator('#targets input').count(), 5);
    assert.equal(await run.locator('#caption').count(), 0);

    await tab('C').click();
    assert.deepEqual(await run.locator('#views').getByRole('tab').allTextContents(), [...zirChain, 'C', 'Assembly', 'Binary']);
    assert.match(await code(), /Hello, World!/);
    await view('ZIR').click();
    assert.match(await code(), /module hello from hello\.zi/);
    await view('C').click();
    assert.match(await code(), /Hello, World!/);
    await view('Assembly').click();
    assert.match(await code(), /\.text|\.section/);
    // With the view tabs at the top, a much shorter view keeps the page still.
    const scrolled = await run.evaluate(() => {
      const page = document.scrollingElement;
      page.scrollTop = document.querySelector('#views').getBoundingClientRect().top + page.scrollTop;
      return page.scrollTop;
    });
    assert.ok(scrolled > 0, 'the page scrolls past the window to the view tabs');
    await view('Source').click();
    assert.match(await code(), /main :: /);
    assert.equal(await run.evaluate(() => document.scrollingElement.scrollTop), scrolled,
      'Source, shorter than Assembly, keeps the scroll position');
    await view('Binary').click();
    // The whole file, each region under its label; the toggle keeps only code and data.
    await firstRow(/^── ELF header · 0x0–0x40 · 64 bytes$/);
    await secondRow(/^00000000  7f 45 4c 46 /);
    assert.equal(await run.locator('#program-only').isChecked(), false);
    assert.match(await run.locator('#hex-title').textContent(), /^hello · [\d,.]+ bytes$/);
    await run.locator('#program-only').check();
    await firstRow(/^── \.[a-z_.]+ · 0x[0-9a-f]+–0x[0-9a-f]+ · \d+ bytes$/);
    assert.doesNotMatch(await rows(), /ELF header|program headers/);
    await run.locator('#program-only').uncheck();

    await tab('Go').click();
    await view('Assembly').click();
    assert.match(await code(), /STEXT/);
    await view('Binary').click();
    await firstRow(/^── ELF header · 0x0–0x40 · 64 bytes$/);
    // A megabyte-sized binary scrolls without drawing every row.
    const total = await run.evaluate(() => document.querySelector('#hex-spacer').style.height);
    assert.ok(parseFloat(total) > 100000, total);
    assert.ok((await rows()).split('\n').length < 200);
    await run.locator('#hex-scroll').evaluate((box) => { box.scrollTop = box.scrollHeight; });
    await run.waitForFunction(() => {
      const lines = document.querySelector('#hex-rows').textContent.split('\n');
      return parseInt(lines[0], 16) > 0x100000 && !lines.some((line) => line.includes('··'));
    }, null, { timeout: 60000 });
    // Going to an offset the filter hides shows the whole file again.
    await run.locator('#program-only').check();
    await run.locator('#hex-goto').fill('40');
    await run.locator('#hex-goto').press('Enter');
    await firstRow(/^00000040  /);
    assert.equal(await run.locator('#program-only').isChecked(), false);

    await tab('Wasm').click();
    assert.deepEqual(await run.locator('#views').getByRole('tab').allTextContents(), [...pipeline, 'WAT', 'Binary']);
    await view('WAT').click();
    assert.match(await code(), /\(module/);
    await view('Binary').click();
    await firstRow(/^── Wasm header · 0x0–0x8 · 8 bytes$/);
    await secondRow(/^00000000  00 61 73 6d /);
    await run.locator('#program-only').check();
    await firstRow(/^── code section · 0x/);
    await tab('Native').click();
    assert.deepEqual(await run.locator('#views').getByRole('tab').allTextContents(), [...pipeline, 'Assembly', 'Binary']);
    await view('Source').click();
    assert.match(await code(), /Hello, World!/);
    await view('Assembly').click();
    // Native tail calls end in a jump instead of a separate return.
    assert.match(await code(), /^<hello:main>:\n[\s\S]*\t(?:ret|jmp)\b/);
    await run.locator('#program-only').uncheck();
    assert.match(await code(), /^ELF header\n[\s\S]*\nProgram headers\n[\s\S]*<hello:main>:[\s\S]*\tsyscall/);
    assert.doesNotMatch(await code(), /^#|objdump of the ELF|map identity/m);
    await view('Binary').click();
    await firstRow(/^── ELF header · 0x0–0x40 · 64 bytes$/);
    await secondRow(/^00000000  7f 45 4c 46 /);
    await run.locator('#program-only').check();
    await firstRow(/^── hello:main · 0x/);

    // The Platform dropdown lists the toolchain's platforms, gaps disabled by
    // name; picking one rebuilds Native's output and reruns the program there.
    const platforms = await run.locator('#platform option').evaluateAll(options =>
      options.map(option => ({ value: option.value, text: option.textContent, disabled: option.disabled })));
    assert.equal(await run.locator('#platform').inputValue(), 'x86_64-linux');
    assert.deepEqual(platforms[0], { value: 'x86_64-linux', text: 'Linux x86-64', disabled: false });
    assert.ok(platforms.some(item => item.value === 'wasm32' && !item.disabled), JSON.stringify(platforms));
    for (const id of ['x86_64-windows', 'aarch64-android', 'armv7-android']) {
      const item = platforms.find(entry => entry.value === id);
      assert.ok(item, id);
      if (item.disabled) assert.match(item.text, / — assembly\.gap\.[\w.-]+/, id);
    }
    assert.match(await run.locator('#status').textContent(), /Linux x86-64 via this machine/);
    await run.locator('#platform').selectOption('wasm32');
    await run.waitForFunction(() => /Wasm via Node/.test(document.querySelector('#status').textContent), null, { timeout: 180000 })
      .catch(async (error) => { throw new Error(`${error.message}: ${await run.locator('#status').textContent()}; ` +
        `${await run.locator('#problems').textContent()}; selected ${await run.locator('#platform').inputValue()}`); });
    assert.equal(await run.locator('#screen').textContent(), 'Hello, World!\n');
    await tab('Native').click();
    await run.waitForFunction(() => [...document.querySelectorAll('#views [role=tab]')].map(item => item.textContent)
      .join() === 'Source,ZIR,LIR,Optimized,ZX,WAT,Binary', null, { timeout: 180000 });
    await view('WAT').click();
    assert.match(await code(), /\(module/);
    await run.locator('#platform').selectOption('x86_64-linux');
    await run.waitForFunction(() => /Linux x86-64 via this machine/.test(document.querySelector('#status').textContent), null, { timeout: 180000 });

    await tab('Wasm').click();
    await fs.writeFile(path.join(runtime, 'edit'), 'main :: () { print("Saved!\\n"); }\n');
    await run.waitForFunction(() => document.querySelector('#screen').textContent === 'Saved!\n');
    assert.equal(await tab('Wasm').getAttribute('aria-selected'), 'true');
    await tab('C').click();
    await view('Source').click();
    await run.waitForFunction(() => document.querySelector('#code').textContent.includes('Saved!'),
      null, { timeout: 180000 });
    await tab('Wasm').click();
    await view('Binary').click();
    assert.equal(await run.locator('#program-only').isChecked(), true);
    await firstRow(/^── code section · 0x/);

    // A module without main: a clear message naming its importing program.
    const noMain = "frame.zi has no main; it's a module. Run a program that imports it, such as desktop_frame.zi.";
    const openRequest = path.join(runtime, 'open');
    await fs.writeFile(openRequest, path.join(project, 'frame.zi'));
    try {
      await run.waitForFunction((text) => document.querySelector('#screen').textContent === text,
        noMain, { timeout: 180000 });
    } catch (error) {
      let pending = false;
      try { await fs.access(openRequest); pending = true; } catch {}
      throw new Error(`${error.message}; extension host exited=${child.exitCode}; open request pending=${pending}; ${errors}`);
    }
    assert.equal(await run.locator('#status').textContent(), 'No main to run');
    await run.waitForFunction(() => document.querySelector('#tabs').textContent.includes('Wasm ✕'), null, { timeout: 180000 });
    await tab('Wasm ✕').click();
    assert.equal(await code(), noMain);
    await tab('C').click();
    await view('Assembly').click();
    assert.match(await code(), /Frame/);

    const waitForRoutes = async (relative, count) => {
      await fs.writeFile(openRequest, path.join(project, relative));
      await run.waitForFunction(({ name, count }) => document.querySelector('#window-title').textContent === name &&
        document.querySelector('#status').textContent === count + ' pipelines passed',
      { name: path.basename(relative), count }, { timeout: 180000 });
    };
    await waitForRoutes('c/hello.c', 4);
    await tab('C → Ziran → C → binary').click();
    await view('zi2zir → .zir').click();
    await run.locator('#code').filter({ hasText: /module hello/ }).waitFor();
    await view('zi2c → C').click();
    await run.getByRole('button', { name: 'Diff against original' }).waitFor();
    await tab('C → Ziran → C → Ziran').click();
    await view('zi2zir → .zir · pass 2').click();
    assert.equal(await run.locator('#stage-details').textContent(), 'ZIR matches pass 1.');
    await run.getByRole('button', { name: 'Diff pass 1 ↔ pass 2' }).click();
    const workbench = run.page().locator('.tabs-container');
    await workbench.getByRole('tab', { name: /hello\.zir · Diff pass 1 ↔ pass 2/ }).waitFor();
    await workbench.getByRole('tab', { name: /Run: hello\.c/ }).click();
    await waitForRoutes('go/hello.go', 3);
    await tab('Go → Ziran → Go → Ziran').click();
    await view('zi2zx → optimized LIR · pass 2').click();
    assert.equal(await run.locator('#stage-details').textContent(), 'LIR matches pass 1.');
    await fs.writeFile(openRequest, path.join(project, 'sequencing.c'));
    await run.waitForFunction(() => document.querySelector('#status').textContent === '4 of 4 pipelines stopped');
    const stage = view('c2zi → .zi ✕');
    await stage.click();
    await run.getByRole('button', { name: /c2zi\.call\.evaluation-order/ }).click();
    await fs.writeFile(path.join(runtime, 'diagnostics-request'), '');
    const statePath = path.join(runtime, 'diagnostics-state');
    let state;
    for (let attempt = 0; attempt < 100 && !state; attempt++) {
      try { state = JSON.parse(await fs.readFile(statePath, 'utf8')); } catch {}
      if (!state) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(state?.file, path.join(project, 'sequencing.c'));
    assert.equal(state?.line, 4);
    assert.ok(state.problems.some(item => item.code === 'c2zi.call.evaluation-order' && item.line === 4));
    console.log('Local extension-host converter test: nine routes, source and IR views, editor diff, Problems and diagnostic navigation.');

    assert.equal(await fs.readFile(path.join(runtime, 'activated'), 'utf8'), installed || repo);
    await fs.writeFile(path.join(runtime, 'done'), '');
    console.log('Local VS Code test: hello-world execution; C, Go, Wasm and Native tabs each with Source and ZIR (plus LIR, Optimized and ZX for Wasm and Native); full and program-only Assembly and Binary; legacy ZX setting migration; the Platform dropdown (Linux x86-64 and Wasm runs, gaps by name); paged hex scrolling; save/rebuild; no-main module message passed.');
  }
} finally {
  await browser?.close().catch(() => {});
  if (child?.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
  }
  await fs.rm(runtime, { recursive: true, force: true });
}
