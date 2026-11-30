const ROUTES = {};

function route(language, key, label, define) {
  const steps = [];
  const add = (tool, input, output, label, options = {}) => {
    const id = `step-${steps.length + 1}`;
    steps.push({ id, tool, input, output, label, ...options });
    return id;
  };
  const compile = (input, kind, tag = '') => {
    if (kind === 'Ziran') {
      const bundle = add('ziran bundle', input, 'ZX', `ziran bundle → ZX${tag}`);
      return add('zx2native', bundle, 'binary', `zx2native → binary${tag}`);
    }
    const tool = kind === 'C' ? 'cc' : 'go build';
    return add(tool, input, 'binary', `${tool} → binary${tag}`);
  };
  const baseline = () => add('run', compile('source', language, ' · original'), 'behavior', 'Run original binary');
  const compareBehavior = (binary, original, tag = '') =>
    add('run', binary, 'behavior', `Compare behavior${tag}`, { compare: original });
  const verify = (input, kind, original, tag = '') => compareBehavior(compile(input, kind, tag), original, tag);
  const ir = (input, target, tag = '', compare) =>
    add('zi2zir', input, 'ZIR', `zi2zir → .zir${tag}`, { target, compare });
  const exportTo = (input, kind, tag = '', compare) => {
    const tool = kind === 'Go' ? 'zi2go' : 'zi2c';
    return add(tool, input, kind, `${tool} → ${kind}${tag}`, { compare });
  };
  const importFrom = (input, kind, tag = '', compare) => {
    const tool = kind === 'Go' ? 'go2zi' : 'c2zi';
    return add(tool, input, 'Ziran', `${tool} → .zi${tag}`, { compare });
  };
  const compareIr = (first, second) => {
    const left = ir(first, null, ' · pass 1');
    const right = ir(second, null, ' · pass 2', left);
    const optimized = add('zi2zx', left, 'LIR', 'zi2zx → optimized LIR · pass 1');
    add('zi2zx', right, 'LIR', 'zi2zx → optimized LIR · pass 2', { compare: optimized });
  };
  define({ add, baseline, compile, compareBehavior, verify, ir, exportTo, importFrom, compareIr });
  const id = `convert-${key}`;
  ROUTES[id] = { id, language, label, steps, shared: 0, own: [['source', `Original ${language}`],
    ...steps.map(({ id, label }) => [id, label])] };
}

for (const [language, external] of [['C', 'Go'], ['Go', 'C']]) {
  const key = language.toLowerCase();
  for (const target of [language, external]) {
    route(language, `${key}-${target.toLowerCase()}`, `${language} → Ziran → ${target} → binary`,
      ({ baseline, compile, compareBehavior, ir, exportTo, importFrom }) => {
        const imported = importFrom('source', language);
        const source = language === target ? ir(imported, key) : imported;
        const exported = exportTo(source, target);
        compareBehavior(compile(exported, target), baseline());
      });
  }
  route(language, `${key}-ziran-loop`, `${language} → Ziran → ${language} → Ziran`,
    ({ baseline, verify, importFrom, exportTo, compareIr }) => {
      const first = importFrom('source', language, ' · pass 1');
      const exported = exportTo(first, language, ' · pass 1');
      const original = baseline();
      verify(exported, language, original, ' · pass 1');
      const second = importFrom(exported, language, ' · pass 2', first);
      const repeated = exportTo(second, language, ' · pass 2', exported);
      verify(repeated, language, original, ' · pass 2');
      compareIr(first, second);
    });
  route('Ziran', `ziran-${key}-loop`, `Ziran → ${language} → Ziran`,
    ({ baseline, verify, importFrom, exportTo, compareIr }) => {
      const exported = exportTo('source', language, ' · pass 1');
      const first = importFrom(exported, language, ' · pass 1');
      const original = baseline();
      verify(exported, language, original, ' · export 1');
      verify(first, 'Ziran', original, ' · pass 1');
      const repeated = exportTo(first, language, ' · pass 2', exported);
      const second = importFrom(repeated, language, ' · pass 2', first);
      verify(repeated, language, original, ' · export 2');
      verify(second, 'Ziran', original, ' · pass 2');
      compareIr(first, second);
    });
}

route('C', 'c-go-loop', 'C → Go → C → Go',
  ({ add, baseline, verify, importFrom, compareIr }) => {
    const go = add('c2go', 'source', 'Go', 'c2go → Go · pass 1');
    const c = add('go2c', go, 'C', 'go2c → C');
    const original = baseline();
    verify(go, 'Go', original, ' · pass 1');
    verify(c, 'C', original);
    const repeated = add('c2go', c, 'Go', 'c2go → Go · pass 2', { compare: go });
    verify(repeated, 'Go', original, ' · pass 2');
    const first = importFrom(go, 'Go', ' · pass 1');
    const second = importFrom(repeated, 'Go', ' · pass 2', first);
    compareIr(first, second);
  });

function foreignLanguage(file) {
  return file.endsWith('.c') ? 'C' : file.endsWith('.go') ? 'Go' : '';
}

function conversionRoutes(file) {
  const language = foreignLanguage(file) || (file.endsWith('.zi') ? 'Ziran' : '');
  return Object.values(ROUTES).filter(route => route.language === language);
}

module.exports = { ROUTES, conversionRoutes, foreignLanguage };
