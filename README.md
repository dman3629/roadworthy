# Roadworthy

Paste a public GitHub repo and get a plain list of what is likely to break, shown on the files where the problem sits.

Live at https://drezar.site/roadworthy/

It checks for:

- secrets files and private keys sitting in public
- API keys written into the code
- no lockfile, no tests, nothing running on each change
- packages their authors have abandoned, or that are two big versions behind
- AI model names the provider has retired, or pinned to an old snapshot
- instruction files for AI agents (CLAUDE.md, AGENTS.md and friends) that have grown too large
- repos nobody has touched for months, or that one person holds alone

These are fixed checks, not an AI reading your code. Everything runs in the browser against the GitHub API and the npm registry. There is no server and nothing is stored.

A clean result means none of these checks failed. It does not mean nothing can go wrong.

## Run it yourself

Open `index.html` from any static server. To run the checks from a terminal:

```
node -e "require('./check.js').inspect('owner','repo').then(r=>console.log(r.findings))"
```

Built by [Derezar Master](https://drezar.site). MIT licence.
