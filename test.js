const _f = fetch; if (process.env.GH_TOKEN) globalThis.fetch = (u, o = {}) => _f(u, String(u).startsWith('https://api.github.com') ? { ...o, headers: { ...(o.headers || {}), Authorization: 'Bearer ' + process.env.GH_TOKEN } } : o);
const R = require('./check.js');
(async () => {
  for (const arg of process.argv.slice(2)) {
    const p = R.parseRepo(arg);
    try {
      const t0 = Date.now();
      const r = await R.inspect(p.owner, p.repo);
      console.log('\n==', r.full, '|', r.pass ? 'ROADWORTHY' : 'NOT ROADWORTHY', JSON.stringify(r.counts), '| files', r.files, '| stack', r.stack.join(','), '| deps checked', r.checked.deps, 'code files', r.checked.codeFiles, '|', Date.now() - t0, 'ms');
      for (const f of r.findings) console.log('  [' + f.sev + ']', (f.path || '(repo)') + (f.missing ? ' (missing)' : ''), '::', f.title, '\n      ', f.why.slice(0, 170));
    } catch (e) { console.log('\n==', arg, 'ERROR', e.message, e.status, e.limited); }
  }
})();
