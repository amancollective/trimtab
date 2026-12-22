# Contributing to Trimtab

Thanks for helping. Trimtab is for small businesses and agencies that can't pay a media buyer to watch their ads every day. It moves real money, so changes that make it more careful or easier to understand are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Trimtab uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # the rules, approvals, undo and the cap, with pretend Meta and Google Ads
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, Google sign-in and the daily schedule. |
| `src/rules.js` | The daily check: what Trimtab would change, and why. Plain rules you can read. |
| `src/platforms/` | Meta ads and Google Ads: reading campaigns and results, and changing budgets. |
| `src/core.js` | Accounts, changes that wait for you, undo, the spend cap, the daily note and the dashboard's routes. |
| `src/sim.js` | Pretend ad accounts, for the demo and the tests. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner, with pretend ad platforms. |

## Guidelines

- **Your money, your yes.** Anything that adds spend waits for a person, and nothing goes past the cap.
- **Every change explained.** Each change says why, in a sentence a business owner reads.
- **Every change undone.** If Trimtab changed it, you can put it back.
- **No dependencies.** Trimtab uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
