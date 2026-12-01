const assert = require('assert');
const Module = require('module');
const original = Module._load;
Module._load = function (name, ...args) {
  if (name === 'obsidian') return { parseYaml: (s) => { const parse = (v) => { try { return JSON.parse(v); } catch (_) { return v; } }; const fm = {}; let key; for (const line of s.split('\n')) { const field = /^([\w_]+):(?: (.*))?$/.exec(line); if (field) { key = field[1]; fm[key] = field[2] ? parse(field[2]) : []; } else if (/^  - /.test(line)) fm[key].push(parse(line.slice(4))); } return fm; }, Modal: class {}, Notice: class {} };
  return original.call(this, name, ...args);
};
const { scan, applyPlan } = require('../src/diplomacy-migration');
const { AZUR_PRIVACY } = require('../src/privacy-model');
const md = (fm) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\nbody`;
function fixture() {
  const data = new Map();
  const add = (path, fm) => data.set(path, { path, basename: path.replace(/\.md$/, ''), extension: 'md', text: md(fm) });
  const char = (allies, extra = {}) => ({ type: 'Encyclopedia', category: 'Character', allies, ...extra });
  add('A.md', char(['[[B]]', 'Roy'])); add('B.md', char(['[[A]]']));
  add('Private.md', char(['[[A]]'], { visible_to: ['Someone'] }));
  const vault = {
    getMarkdownFiles: () => [...data.values()], getAbstractFileByPath: (p) => data.get(p), read: async (f) => f.text,
    process: async (f, fn) => { f.text = fn(f.text); },
    create: async (p, text) => { if (data.has(p)) throw Error('exists'); const f = { path: p, basename: p.replace(/\.md$/, ''), extension: 'md', text }; data.set(p, f); return f; },
    delete: async (f) => data.delete(f.path),
  };
  return { data, plugin: { settings: {}, app: { vault, workspace: { getActiveFile: () => null }, metadataCache: { getFirstLinkpathDest: (n) => data.get(n + '.md') || null, getFileCache: () => ({ frontmatter: { category: 'Character' } }) } } } };
}
(async () => {
  let f = fixture(), plan = await scan(f.plugin);
  assert.equal(plan.pairs.length, 1); assert.equal(plan.skipped, 1);
  assert.deepEqual(plan.unresolved.map(x => x.name), ['Roy']);
  f.data.get('A.md').text += ' changed';
  await assert.rejects(applyPlan(f.plugin, plan), /changed/);
  f = fixture(); plan = await scan(f.plugin);
  f.data.set('A & B alliance.md', { path: 'A & B alliance.md', extension: 'md' });
  await assert.rejects(applyPlan(f.plugin, plan), /already exists/);
  f = fixture(); plan = await scan(f.plugin); plan.pairs.push({ ...plan.pairs[0] });
  await assert.rejects(applyPlan(f.plugin, plan), /already exists/);
  f = fixture(); plan = await scan(f.plugin);
  assert.equal(await applyPlan(f.plugin, plan), 1);
  assert.match(f.data.get('A.md').text, /Roy/);
  assert.match(f.data.get('A.md').text, /body\n/);
  assert.match(f.data.get('A.md').text, /\[!azur-auto\]/);
  assert.match(f.data.get('A.md').text, /Roy in an unresolved alliance link pending verification/);
  assert.match(f.data.get('A & B alliance.md').text, /\[!azur-auto\]/);
  assert.equal((await scan(f.plugin)).pairs.length, 0);
  AZUR_PRIVACY.viewer = 'Nikita';
  f = fixture();
  f.data.get('B.md').text = md({ type: 'Encyclopedia', category: 'Character', author: 'Nikita', visible_to: [], allies: ['[[A]]'] });
  plan = await scan(f.plugin);
  assert.equal(plan.pairs.length, 1); assert.equal(plan.pairs[0].private, true);
  await applyPlan(f.plugin, plan);
  assert.match(f.data.get('A & B alliance.md').text, /author: "Nikita"\nvisible_to: \[\]/);
  f = fixture();
  f.data.get('B.md').text = md({ type: 'Encyclopedia', category: 'Character', author: 'Other', visible_to: [], allies: ['[[A]]', 'SecretName'] });
  plan = await scan(f.plugin); assert.equal(plan.pairs.length, 0);
  assert(!plan.unresolved.some(x => x.name === 'SecretName'));
  f = fixture(); plan = await scan(f.plugin);
  f.plugin.app.metadataCache.getFirstLinkpathDest = () => null;
  await assert.rejects(applyPlan(f.plugin, plan), /resolution changed/);
  assert(!f.data.has('A & B alliance.md'));
  AZUR_PRIVACY.viewer = '';
  f = fixture();
  f.data.get('A.md').text = '---\ntype: "Encyclopedia"\ncategory: "Character"\nallies:\n  - "[[B]]"\n  - "Roy"\nother:\n  - "kept"\n---\nbody\nsecond line';
  plan = await scan(f.plugin); await applyPlan(f.plugin, plan);
  assert.match(f.data.get('A.md').text, /other:\n  - "kept"\n---\nbody\nsecond line\n/);
  assert.match(f.data.get('A.md').text, /  - "Roy"/);
  f = fixture(); f.data.get('B.md').text = md({ type: 'Encyclopedia', category: 'Character', allies: [] });
  const untouched = f.data.get('B.md').text;
  plan = await scan(f.plugin); await applyPlan(f.plugin, plan);
  assert.equal(f.data.get('B.md').text, untouched);
  console.log('migration scan, privacy, unresolved, stale and collision checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
