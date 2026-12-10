# Turning on logins for brmods.lol

GitHub Pages can't check passwords on its own, so logins go through a small, free **Cloudflare Worker** (`worker.js`). The Worker keeps the passwords and saves page edits into `pages.json`.

Setup takes about 10 minutes and only has to be done once.

## 1. Make a GitHub token
1. Go to GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Repository access:** Only select repositories → `BRModding/brmods`.
3. **Permissions → Repository → Contents:** Read and write.
4. Set the expiration as long as you like, then generate the token and copy it (it starts with `github_pat_`).

## 2. Create the Worker
1. Sign up at **dash.cloudflare.com**. The free plan is enough.
2. Go to **Storage & Databases → KV → Create**, and name the namespace `brmods-accounts`.
3. Go to **Workers & Pages → Create → Create Worker**, name it `brmods-api`, and click **Deploy**.
4. Click **Edit code**, delete everything, paste in all of `worker/worker.js`, and click **Deploy**.

## 3. Add three settings
The repo, the website address and the sign-up setting are already in the code. Only these go in the Worker's **Settings**, because they must stay secret and the repo is public:

| Where | Name | Value |
|---|---|---|
| Bindings → KV namespace | `ACCOUNTS` | `brmods-accounts` |
| Variables and Secrets → **Secret** | `GITHUB_TOKEN` | the token from step 1 |
| Variables and Secrets → **Secret** | `ADMIN_KEY` | your admin password (make it strong) |

Click **Deploy**.

## 4. Point the site at it
`site.json` already has `"api": "https://brmods-api.brteam020.workers.dev"`. If your Worker's address is ever different, change it there.

## 5. Set your own password
1. Go to **brmods.lol/login.html** → **Admin** tab, and log in with your `ADMIN_KEY`.
2. Pick **@br**, type a password under **Set a new password for this page**, and click **Set password**.
3. Log out, then log in normally as `br` with that password.

Use the same steps to give a password to any page that existed before logins were switched on.

## What people can do
- **Sign up:** claim a free name with a password. This creates their page.
- **Log in:** edit their own page and click **Save**. It's live about a minute later.
- **Change their password** or **delete their page**.
- Only the admin can give roles, Plus, or custom CSS, or edit other people's pages.

Every save is a commit to `pages.json`, so you can see who changed what, and undo anything, in the repo history.
