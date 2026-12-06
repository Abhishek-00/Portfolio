# Ask Abhishek Kumar

Portfolio site styled as a chat app. Static `index.html` plus one Vercel function.

## GitHub activity

`/api/github` reads the public contribution calendars of the accounts in `GITHUB_USERS`,
adds them together per day and returns only the combined counts. Vercel caches the answer
for 24 hours, so the graph refreshes about once a day with no cron job. If the function
can't be reached, the page falls back to the snapshot built into `index.html`.

Environment variables (set in Vercel → Project → Settings → Environment Variables):

| Name | Required | What it is |
|---|---|---|
| `GITHUB_USERS` | yes | Comma-separated GitHub usernames to combine |
| `GITHUB_TOKEN` | no | Fine-grained token from the personal account, **no repository access**. Adds public commit, pull request and review totals |

Private contributions count in the graph only if "Private contributions" is turned on in each GitHub profile.
Never commit tokens. `.env*` is git-ignored.

## Test

`npm test`
