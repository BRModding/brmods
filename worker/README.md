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

## 3. Set its settings
In the Worker, open **Settings**:

**Bindings → Add → KV namespace:** set the variable name to `ACCOUNTS` and pick `brmods-accounts`.

**Variables and Secrets → Add:**

| Name | Type | Value |
|---|---|---|
| `GITHUB_TOKEN` | Secret | the token from step 1 |
| `SESSION_SECRET` | Secret | any long random text, e.g. mash the keyboard for 40+ characters |
| `ADMIN_KEY` | Secret | your admin password (make it strong) |
| `REPO` | Text | `BRModding/brmods` |
| `ALLOWED_ORIGINS` | Text | `https://brmods.lol` |
| `SIGNUPS` | Text | `open` (or `closed` to stop new sign-ups) |

Click **Deploy**. Then copy the Worker's address, which looks like `https://brmods-api.YOURNAME.workers.dev`.

## 4. Point the site at it
In this repo, edit `site.json` and fill in `"api"`:

```json
"api": "https://brmods-api.YOURNAME.workers.dev"
```

Commit the change. About a minute later, **Log in** appears in the site's menu.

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
