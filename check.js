/* Roadworthy: fixed checks on a public GitHub repo. Runs in the browser, no server, no AI. */
(function (g) {
  const GH = 'https://api.github.com', RAW = 'https://raw.githubusercontent.com';

  async function gh(path) {
    const r = await fetch(GH + path, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) {
      const e = new Error('GitHub answered ' + r.status);
      e.status = r.status;
      e.limited = r.headers.get('x-ratelimit-remaining') === '0';
      throw e;
    }
    return r.json();
  }
  async function text(url) {
    try { const r = await fetch(url); return r.ok ? await r.text() : null; } catch (e) { return null; }
  }
  async function json(url) {
    try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch (e) { return null; }
  }

  function parseRepo(s) {
    s = (s || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
    const m = s.match(/github\.com[/:]([\w.-]+)\/([\w.-]+)/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
    return m ? { owner: m[1], repo: m[2] } : null;
  }

  const base = p => p.split('/').pop();
  const kb = n => (n >= 1024 * 1024 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const SKIP = /(^|\/)(node_modules|vendor|dist|build|\.next|out|coverage|target|venv|\.venv|site-packages|third_party)\//;
  const SAMPLE = /(test|spec|fixture|example|sample|mock|demo|docs?|stub|dummy|fake)/i;

  const AGENT_FILES = [/^CLAUDE\.md$/i, /^AGENTS\.md$/i, /^GEMINI\.md$/i, /^\.cursorrules$/i, /^\.windsurfrules$/i, /^\.clinerules$/i,
    /^\.github\/copilot-instructions\.md$/i, /^\.cursor\/rules\/.+/i, /^\.claude\/CLAUDE\.md$/i];
  const MONITORS = /^(@sentry\/|sentry|bugsnag|@bugsnag\/|rollbar|dd-trace|newrelic|logrocket|@logrocket\/|honeybadger|@honeybadger-io\/|@highlight-run\/|highlight\.run|@opentelemetry\/|@datadog\/|posthog-js|posthog-node|@axiomhq\/|pino|winston)/;
  const APPISH = /^(next|react|react-dom|vue|nuxt|svelte|@sveltejs\/kit|express|fastify|hono|koa|@nestjs\/core|remix|@remix-run\/.+|astro|electron|expo|react-native)$/;
  const PY_MONITORS = /^(sentry[-_]sdk|rollbar|bugsnag|ddtrace|newrelic|opentelemetry[-_].+|structlog|loguru)/i;

  // Model names providers have already switched off, as far as this checker knows.
  const RETIRED = [/^text-davinci/, /^code-davinci/, /^text-curie/, /^gpt-3\.5-turbo-(0301|0613|16k-0613)$/, /^gpt-4-32k/, /^gpt-4-vision-preview$/, /^gpt-4-0314$/,
    /^claude-1/, /^claude-2/, /^claude-instant/, /^claude-3-sonnet-20240229$/, /^claude-3-opus-20240229$/, /^claude-3-5-sonnet-2024(0620|1022)$/,
    /^gemini-1\.0/, /^gemini-pro(-vision)?$/, /^gemini-1\.5/];
  const MODEL_RE = /\b(text-davinci-\d{3}|code-davinci-\d{3}|gpt-[345][\w.]*(?:-[\w.]+)*|claude-(?:instant-)?[\w.]+(?:-[\w.]+)*|gemini-(?:pro|[\d.]+)(?:-[\w.]+)*)\b/g;
  const KEY_RES = [/sk-ant-[A-Za-z0-9_-]{24,}/, /sk-proj-[A-Za-z0-9_-]{32,}/, /\bsk-[A-Za-z0-9]{40,}\b/, /\bAKIA[0-9A-Z]{16}\b/, /\bghp_[A-Za-z0-9]{36}\b/,
    /\bAIza[0-9A-Za-z_-]{35}\b/, /\bxox[bp]-[0-9A-Za-z-]{24,}\b/, /\bsk_live_[0-9A-Za-z]{20,}\b/, /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/];

  function snapshotAgeMonths(id, now) {
    let m = id.match(/(20\d{2})-?(\d{2})-?(\d{2})\b/);
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (isNaN(d) || d > now) return null;
    return Math.floor((now - d) / (30.44 * 864e5));
  }
  const majorOf = v => { const m = String(v || '').match(/(\d+)(?:\.(\d+))?/); return m ? (+m[1] === 0 ? null : +m[1]) : null; };

  async function pool(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
    }));
    return out;
  }

  async function inspect(owner, repo, step) {
    step = step || function () {};
    const now = new Date();
    const F = [];
    const add = (sev, path, title, why, fix, extra) => F.push(Object.assign({ sev, path, title, why, fix }, extra || {}));

    step('Opening the repo');
    const meta = await gh('/repos/' + owner + '/' + repo);
    const br = meta.default_branch;
    step('Reading the file list');
    const treeRes = await gh('/repos/' + owner + '/' + repo + '/git/trees/' + encodeURIComponent(br) + '?recursive=1');
    const all = treeRes.tree || [];
    const blobs = all.filter(x => x.type === 'blob');
    const paths = new Set(blobs.map(x => x.path));
    const own = blobs.filter(x => !SKIP.test(x.path));
    const has = re => blobs.some(x => re.test(x.path));
    const raw = p => text(RAW + '/' + owner + '/' + repo + '/' + encodeURIComponent(br).replace(/%2F/g, '/') + '/' + p.split('/').map(encodeURIComponent).join('/'));

    // --- secrets sitting in the open
    const envFiles = blobs.filter(b => /^\.env(\.(local|prod|production|dev|development|staging|live))?(\.local)?$/.test(base(b.path)) && !SKIP.test(b.path) && !SAMPLE.test(b.path)).slice(0, 3);
    const envBodies = await pool(envFiles, 3, b => raw(b.path));
    envFiles.forEach((b, i) => {
      const t = envBodies[i] || '';
      const live = t.split('\n').some(l => { const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|DATABASE_URL|DSN)[A-Z0-9_]*)\s*=\s*["']?([^"'\s#]+)/i); return m && m[3].length >= 12 && !/^(your|xxx|changeme|change_me|example|placeholder|todo|sk-\.\.\.|<|\$\{|test|dummy|secret|password)/i.test(m[3]) && !/(localhost|127\.0\.0\.1|example\.com)/.test(m[3]); });
      if (KEY_RES.some(re => re.test(t))) add('danger', b.path, 'A secrets file with a real-looking key is public',
        'This file holds a string in the exact format of a live API or private key, and anyone on the internet can open it. Bots read new GitHub files for keys all day.',
        'Change every key inside it today, take the file out of the repo and its history, and add it to .gitignore.');
      else if (live) add('major', b.path, 'An environment file with filled-in keys is public',
        'It has values set for names like KEY, SECRET or PASSWORD. Some projects commit harmless defaults here on purpose. If any of these are real, anyone can use them.',
        'Go through each value. Change any that are real, then keep only placeholders in the repo.');
      else add('advisory', b.path, 'An environment file is checked in',
        'Nothing in it looks like a live secret today, but this is the file real keys get pasted into later, and then they are public.',
        'Rename it to .env.example and add .env to .gitignore.');
    });
    for (const b of blobs) {
      const n = base(b.path);
      if ((/\.(pem|p12|pfx|keystore|jks)$/i.test(n) || /^id_(rsa|dsa|ed25519|ecdsa)$/.test(n) || /service[-_]?account.*\.json$/i.test(n)) && !SAMPLE.test(b.path) && !SKIP.test(b.path)) {
        add('danger', b.path, 'A private key file is public',
          'This kind of file lets whoever holds it sign in as you or your server.',
          'Make a new key, switch the old one off, and remove this file from the repo and its history.');
      }
    }

    // --- things that should be there and are not
    const rootPkg = paths.has('package.json');
    const pkgPaths = own.filter(x => base(x.path) === 'package.json').map(x => x.path).sort((a, b) => a.length - b.length);
    const pyReq = own.filter(x => /(^|\/)requirements[\w.-]*\.txt$/.test(x.path)).map(x => x.path).sort((a, b) => a.length - b.length);
    const hasPyProject = own.some(x => base(x.path) === 'pyproject.toml');
    const jsLock = has(/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json)$/);
    const pyLock = has(/(^|\/)(uv\.lock|poetry\.lock|Pipfile\.lock|pdm\.lock|requirements[\w.-]*\.lock)$/);
    if (pkgPaths.length && !jsLock) {
      add('major', 'package-lock.json', 'No lockfile',
        'Without one, every install can pull slightly different versions of your packages. The app can break on a day when nobody touched the code.',
        'Run the install once, commit the lockfile it creates, and make the server install from it.', { missing: true });
    }
    const hasTests = own.some(x => /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright)\//i.test(x.path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(x.path) || /(^|\/)(test_[^/]+|[^/]+_test)\.(py|go|rb)$/.test(x.path) || /Tests?\.(java|cs|kt|swift)$/.test(x.path));
    if (!hasTests && own.length > 8) {
      add('major', 'tests/', 'No tests',
        'Nothing checks that the app still works after a change. Every edit, by a person or an AI agent, is tested by your users.',
        'Start with a handful of tests on the paths that make money: sign up, pay, the main action.', { missing: true });
    }
    const hasCI = has(/^\.github\/workflows\/.+\.ya?ml$/) || has(/^(\.gitlab-ci\.yml|\.circleci\/config\.yml|azure-pipelines\.yml|Jenkinsfile|bitbucket-pipelines\.yml|\.travis\.yml)$/);
    if (!hasCI && own.length > 8) {
      add('advisory', '.github/workflows/', 'Nothing runs on each change',
        hasTests ? 'There are tests, but nothing runs them automatically, so they only help when someone remembers.' : 'No automatic build or check runs when code is pushed, so a broken change goes straight through.',
        'Add one workflow that installs, builds and runs the tests on every push.', { missing: true });
    }
    const hasBot = has(/^\.github\/dependabot\.ya?ml$/) || has(/(^|\/)(renovate\.json5?|\.renovaterc(\.json)?)$/);
    if (!hasBot && (pkgPaths.length || pyReq.length || hasPyProject)) {
      add('advisory', '.github/dependabot.yml', 'Nobody is told about package updates',
        'Security fixes for the packages you use come out every week. With nothing watching, they pile up until one of them matters.',
        'Switch on Dependabot or Renovate so updates arrive as small pull requests.', { missing: true });
    }
    if (!paths.has('.gitignore') && own.length > 8) {
      add('advisory', '.gitignore', 'No .gitignore',
        'This is the file that stops secrets, logs and build output being uploaded by accident.',
        'Add the standard one for your language.', { missing: true });
    }
    if (!has(/^readme(\.\w+)?$/i)) {
      add('advisory', 'README.md', 'No README',
        'The next person, or the next AI agent, has no note on how to run this.',
        'Write ten lines: what it is, how to run it, how to deploy it.', { missing: true });
    }
    const nm = blobs.find(x => /(^|\/)node_modules\//.test(x.path));
    if (nm) {
      add('advisory', nm.path.split('node_modules/')[0] + 'node_modules/', 'Installed packages are checked in',
        'node_modules is thousands of files that get rebuilt on install. Keeping them in the repo makes every change slow and hides real edits.',
        'Remove the folder from the repo and add it to .gitignore.');
    }
    for (const b of own.filter(x => x.size > 10 * 1048576).slice(0, 3)) {
      add('advisory', b.path, 'Very large file (' + kb(b.size) + ')',
        'Every clone and every deploy downloads this file again.', 'Move it to file storage and keep a link in the repo.');
    }

    // --- instruction files for AI agents
    const agentFiles = own.filter(x => AGENT_FILES.some(re => re.test(x.path)) && !/^\.cursor\/rules\//i.test(x.path));
    for (const a of agentFiles) {
      const tokens = Math.round(a.size / 4 / 100) * 100;
      if (a.size > 40 * 1024) {
        add('major', a.path, 'Agent instructions are ' + kb(a.size),
          'That is roughly ' + tokens.toLocaleString('en-GB') + ' tokens an AI agent reads before it does anything, every session. You pay for it each time, and long instruction files get followed less well, not better.',
          'Cut it to what is true today and what an agent would get wrong without it. Move how-tos into files it opens only when needed.');
      } else if (a.size > 12 * 1024) {
        add('advisory', a.path, 'Agent instructions are ' + kb(a.size),
          'About ' + tokens.toLocaleString('en-GB') + ' tokens read at the start of every agent session. Files this long usually carry old rules nobody removed.',
          'Trim it to the rules that still matter.');
      }
    }
    const kinds = new Set(agentFiles.map(a => base(a.path).toLowerCase().replace(/\.md$/, '')));
    if (own.some(x => /^\.cursor\/rules\//i.test(x.path))) kinds.add('.cursorrules');
    if (kinds.size >= 3) {
      add('advisory', agentFiles[0].path, plural(kinds.size, 'different instruction file') + ' for AI tools',
        'Each AI tool reads its own file, and they drift apart. Two agents on the same repo end up following different rules.',
        'Keep one real file and make the others one line that points to it.');
    }

    // --- age and ownership
    const months = Math.floor((now - new Date(meta.pushed_at)) / (30.44 * 864e5));
    if (meta.archived) {
      add('major', null, 'The repo is archived', 'It is read-only, so nothing in it can be fixed where it lives.', 'Un-archive it or move the work to a live repo.');
    } else if (months >= 12) {
      add('major', null, 'No changes for ' + months + ' months', 'Code that nobody has touched for a year is running on packages that have had a year of security fixes it did not get.', 'Update the packages and redeploy, then set a monthly check.');
    } else if (months >= 6) {
      add('advisory', null, 'No changes for ' + months + ' months', 'The packages underneath have moved on since the last change here.', 'Run the updates before the gap gets bigger.');
    }
    step('Counting who works on it');
    let contributors = null;
    try { contributors = await gh('/repos/' + owner + '/' + repo + '/contributors?per_page=5'); } catch (e) {}
    if (Array.isArray(contributors)) {
      const people = contributors.filter(c => c.type !== 'Bot' && !/\[bot\]$/.test(c.login));
      if (people.length === 1 && own.length > 8) {
        add('advisory', null, 'One person has made every commit', 'If ' + people[0].login + ' is away or stops, nobody else has ever changed this code.', 'Get a second person or a managed agent setup able to ship a fix.');
      }
    }

    // --- JavaScript packages
    const stack = [];
    let appish = false, monitored = false, checkedDeps = 0;
    if (pkgPaths.length) {
      step('Checking packages against npm');
      const realPkgs = pkgPaths.filter(p => p !== 'package.json' && !SAMPLE.test(p));
      const usePkgs = (rootPkg ? ['package.json'] : []).concat(realPkgs.length || rootPkg ? realPkgs : pkgPaths).slice(0, 3);
      const behind = [], dead = [], seen = new Set();
      for (const pp of usePkgs) {
        let pkg; try { pkg = JSON.parse(await raw(pp)); } catch (e) { continue; }
        if (!pkg) continue;
        const deps = Object.assign({}, pkg.dependencies || {});
        const dev = pkg.devDependencies || {};
        const names = Object.keys(deps).concat(Object.keys(dev));
        if (names.some(n => APPISH.test(n))) appish = true;
        if (names.some(n => MONITORS.test(n))) monitored = true;
        ['next', 'react', 'vue', 'svelte', 'express', 'fastify', 'hono', 'astro', 'electron', 'expo', 'typescript', 'openai', '@anthropic-ai/sdk', 'ai', 'langchain', '@langchain/core'].forEach(n => { if ((deps[n] || dev[n]) && !stack.includes(n)) stack.push(n); });
        const list = Object.entries(deps).concat(Object.entries(dev).slice(0, 10)).filter(([n, v]) => !seen.has(n) && /^[\^~>=<\s\d]/.test(String(v)) && !/^(workspace|file|link|git|http|npm):/.test(String(v))).slice(0, 28 - seen.size);
        list.forEach(([n]) => seen.add(n));
        const infos = await pool(list, 8, ([n]) => json('https://registry.npmjs.org/' + n.replace('/', '%2F') + '/latest'));
        list.forEach(([n, v], i) => {
          const info = infos[i]; if (!info || !info.version) return;
          checkedDeps++;
          const have = majorOf(v), latest = majorOf(info.version);
          if (info.deprecated && /^@types\//.test(n)) return;
          if (info.deprecated) dead.push({ n, pp, note: String(info.deprecated).slice(0, 90) });
          else if (have && latest && latest - have >= 2) behind.push({ n, have, latest, pp });
        });
      }
      if (dead.length) {
        add('major', dead[0].pp, plural(dead.length, 'package') + ' abandoned by ' + (dead.length === 1 ? 'its author' : 'their authors'),
          dead.slice(0, 4).map(d => d.n).join(', ') + (dead.length > 4 ? ' and ' + (dead.length - 4) + ' more' : '') + '. The people who wrote ' + (dead.length === 1 ? 'it have' : 'them have') + ' marked ' + (dead.length === 1 ? 'it' : 'them') + ' as no longer maintained, so security holes found from now on stay open.',
          'Swap each one for the replacement its author names.');
      }
      if (behind.length) {
        behind.sort((a, b) => (b.latest - b.have) - (a.latest - a.have));
        const core = behind.some(b => APPISH.test(b.n));
        add(core || behind.length >= 4 ? 'major' : 'advisory', behind[0].pp, plural(behind.length, 'package') + ' two or more big versions behind',
          behind.slice(0, 5).map(b => b.n + ' ' + b.have + ' → ' + b.latest).join(', ') + (behind.length > 5 ? ' and ' + (behind.length - 5) + ' more' : '') + '. Old big versions stop getting security fixes, and the further behind you fall the harder each jump becomes.',
          'Upgrade one big version at a time, with the tests running after each.');
      }
    }

    // --- Python packages
    if (pyReq.length && !pyLock) {
      step('Checking Python packages');
      const body = await raw(pyReq[0]);
      if (body) {
        const lines = body.split('\n').map(l => l.split('#')[0].trim()).filter(l => l && !/^(-|--|git\+|https?:)/.test(l));
        const loose = lines.filter(l => !/==|@\s*\S/.test(l));
        if (lines.some(l => PY_MONITORS.test(l))) monitored = true;
        if (lines.some(l => /^(django|flask|fastapi|streamlit|gradio|aiohttp|starlette)\b/i.test(l))) appish = true;
        ['django', 'flask', 'fastapi', 'streamlit', 'openai', 'anthropic', 'langchain'].forEach(n => { if (lines.some(l => new RegExp('^' + n + '\\b', 'i').test(l)) && !stack.includes(n)) stack.push(n); });
        if (lines.length && loose.length / lines.length >= 0.5 && loose.length >= 3) {
          add('major', pyReq[0], loose.length + ' of ' + lines.length + ' Python packages have no fixed version',
            'Each install takes whatever is newest that day. A package release you never heard about can take the app down.',
            'Pin every version, or move to uv or Poetry and commit the lockfile.');
        }
      }
    }
    if (appish && !monitored) {
      add('advisory', pkgPaths[0] || pyReq[0] || null, 'No error tracking found',
        'When this breaks for a user, nothing tells you. You find out when someone complains, or when they leave.',
        'Add an error tracker such as Sentry so failures reach you first.');
    }

    // --- AI model names and keys written into the code
    step('Looking for AI model names and keys in the code');
    const CODE = /\.(m?[jt]sx?|py|rb|go|ya?ml|toml|json)$/;
    const hot = own.filter(x => CODE.test(x.path) && x.size > 0 && x.size < 90 * 1024 && !/(package(-lock)?|tsconfig|composer|pnpm-lock)\.json$|\.min\.|\.lock$/.test(x.path))
      .map(x => ({ x, s: (/(openai|anthropic|claude|gpt|gemini|llm)/i.test(x.path) ? 4 : 0) + (/(^|\/)(ai|agents?|models?|prompts?|chat|completion|inference)([/._-]|$)/i.test(x.path) ? 3 : 0) + (/(config|constants|settings|providers?)/i.test(x.path) ? 2 : 0) + (/(^|\/)(api|lib|server|src\/app\/api)\//i.test(x.path) ? 1 : 0) - (SAMPLE.test(x.path) ? 2 : 0) }))
      .filter(o => o.s > 0).sort((a, b) => b.s - a.s || a.x.size - b.x.size).slice(0, 12).map(o => o.x);
    const bodies = await pool(hot, 6, b => raw(b.path));
    const models = {}, keyFiles = [];
    hot.forEach((b, i) => {
      const t = bodies[i]; if (!t) return;
      if (!SAMPLE.test(b.path) && KEY_RES.some(re => re.test(t))) keyFiles.push(b.path);
      (t.match(MODEL_RE) || []).forEach(id => {
        id = id.replace(/[.-]+$/, '');
        if (id.length < 6 || /^(claude-code|claude-md|claude-desktop|claude-ai|gemini-cli|gemini-api|gpt-tokenizer|gpt-3-encoder|gpt-engineer)/.test(id)) return;
        (models[id] = models[id] || new Set()).add(b.path);
      });
    });
    for (const p of keyFiles.slice(0, 3)) {
      add('danger', p, 'Looks like a live key written into the code',
        'A string shaped like a real API or private key is sitting in this file, in public. If it is live, anyone can run up your bill or read your data with it.',
        'Treat it as leaked: make a new key now, switch this one off, and load keys from the environment.');
    }
    const gone = [], old = [];
    Object.keys(models).forEach(id => {
      const age = snapshotAgeMonths(id, now);
      if (RETIRED.some(re => re.test(id))) gone.push({ id, p: [...models[id]][0] });
      else if (age !== null && age >= 18) old.push({ id, age, p: [...models[id]][0] });
    });
    if (gone.length) {
      add('major', gone[0].p, plural(gone.length, 'AI model name') + ' the provider has retired',
        gone.slice(0, 4).map(o => o.id).join(', ') + '. As far as this checker knows, ' + (gone.length === 1 ? 'this one has' : 'these have') + ' been switched off or given an end date. When a model goes, every call to it fails.',
        'Check the provider\'s deprecations page, move to a current model, and keep the name in one config value.');
    }
    if (old.length) {
      add('advisory', old[0].p, plural(old.length, 'AI model') + ' pinned to an old snapshot',
        old.slice(0, 4).map(o => o.id + ' (' + o.age + ' months old)').join(', ') + '. Providers retire dated snapshots on a schedule, usually with a few months of warning sent to an inbox nobody reads.',
        'Put the model name in one config value and check the retirement dates every quarter.');
    }

    // --- verdict and tree
    const count = s => F.filter(f => f.sev === s).length;
    const d = count('danger'), m = count('major'), a = count('advisory');
    const pass = d === 0 && m < 3;
    const order = { danger: 0, major: 1, advisory: 2 };
    F.sort((x, y) => order[x.sev] - order[y.sev]);

    const top = {};
    for (const x of all) {
      const head = x.path.split('/')[0];
      const isDir = x.path.includes('/') || x.type === 'tree';
      top[head] = top[head] || { name: head, dir: isDir, files: 0 };
      if (x.type === 'blob' && x.path.includes('/')) top[head].files++;
      if (isDir) top[head].dir = true;
    }
    const topRows = Object.values(top).sort((p, q) => (q.dir - p.dir) || p.name.localeCompare(q.name));

    return {
      owner, repo, full: meta.full_name, url: meta.html_url, branch: br, desc: meta.description || '',
      files: blobs.length, truncated: !!treeRes.truncated, months, pushed: meta.pushed_at, stack,
      checked: { deps: checkedDeps, codeFiles: hot.length },
      findings: F, counts: { danger: d, major: m, advisory: a }, pass, topRows
    };
  }

  g.Roadworthy = { inspect, parseRepo, kb, plural };
  if (typeof module !== 'undefined') module.exports = g.Roadworthy;
})(typeof window !== 'undefined' ? window : globalThis);
