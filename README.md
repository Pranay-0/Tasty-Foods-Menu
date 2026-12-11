# Home Catering Menu

A free-to-run menu website with a password-protected admin editor and collection ordering, built on **Cloudflare Workers + KV**. The owner can edit everything from her phone or laptop, manage orders, and receive Telegram alerts without taking online payments.

* **Public menu:** `https://<worker-name>.<your-subdomain>.workers.dev`
* **Admin editor:** the same address + `/admin/`

---

## 1. File structure

Create a folder called `catering-menu` and save everything exactly like this:

```
catering-menu/
├── package.json
├── wrangler.jsonc              ← Cloudflare config (you edit the KV id here)
├── .gitignore
├── .dev.vars.example           ← template for local testing passwords
├── README.md                   ← this file
├── src/
│   └── worker.js               ← the backend (API, login, validation)
└── public/                     ← everything the browser downloads
    ├── index.html              ← the public menu page
    ├── style.css               ← all colours and styling (public + admin)
    ├── app.js                  ← small helpers shared by both pages
    ├── admin.webmanifest       ← installable admin app metadata
    ├── admin-icon.svg          ← home-screen icon
    ├── service-worker.js       ← caches the admin shell for offline opening
    └── admin/
        └── index.html          ← the admin editor (login + editor)
```

> Note: `index.html` exists **twice** (`public/index.html` and `public/admin/index.html`). They are different files, so be careful not to mix them up.

---

## 2. What it costs

Nothing, for a small business. Cloudflare's free plan includes 100,000 Worker requests per day, unlimited static file serving, and KV storage with 100,000 reads and 1,000 writes per day plus 1 GB of storage. A catering menu will never come close.

---

## 3. One-time setup

### Step 1: Install the tools

1. Install **Node.js** (version 20 or newer) from <https://nodejs.org> (choose the LTS version).
2. Open a terminal (Command Prompt / PowerShell on Windows, Terminal on Mac) and go into the project folder:
   ```
   cd path/to/catering-menu
   ```
3. Install Wrangler (Cloudflare's command-line tool) for this project:
   ```
   npm install
   ```

### Step 2: Create a free Cloudflare account and log in

1. Sign up at <https://dash.cloudflare.com/sign-up> (no credit card needed) and verify your email.
2. In the terminal run:
   ```
   npx wrangler login
   ```
   A browser tab opens. Click **Allow**. You can close it once the terminal says you are logged in.

### Step 3: Create the KV storage (where the menu and photos live)

Run:
```
npx wrangler kv namespace create MENU
```

It prints something like:
```
{ "binding": "MENU", "id": "5dc99fbe075c48b480a9095db9495f99" }
```

Open `wrangler.jsonc` and replace `PASTE_YOUR_KV_NAMESPACE_ID_HERE` with that **id**. (If wrangler asks to add it to your config automatically, you can say yes, but check the file still looks right.)

### Step 4: Choose your site name (optional)

In `wrangler.jsonc`, change `"name": "home-catering-menu"` to something you like, for example `"mums-catering"`. This becomes part of your web address:
`https://mums-catering.<your-subdomain>.workers.dev`

Use lowercase letters, numbers and dashes only.

### Step 5: Deploy

```
npx wrangler deploy
```

The first time, Wrangler may ask you to pick a **workers.dev subdomain** (this is your account-wide name, e.g. `pranay`). Choose one and continue. When it finishes it prints your live URL. Write it down.

At this point the public page works, but **the admin login will say "Server not configured"** until you do Step 6.

### Step 6: Set the admin password and session secret

There are two secrets. They are stored encrypted by Cloudflare and are **never** put in any file you upload.

**a) Admin password.** This is what mum types to log in. Pick something long and easy for her to remember (for example three random words and a number).
```
npx wrangler secret put ADMIN_PASSWORD
```
Type or paste the password when prompted, then press Enter. (You will not see the characters as you type. That is normal.)

**b) Session secret.** This is a long random string the server uses to sign login cookies. Nobody has to remember it. Generate one with:
```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```
Copy the output, then run:
```
npx wrangler secret put SESSION_SECRET
```
and paste it in.

Secrets take effect immediately. No redeploy needed.

### Step 7: Set up owner order alerts (optional, recommended)

Create a Telegram bot with Telegram's official **@BotFather**, open a chat with that bot, and get the chat ID for the owner. Set both values as Worker secrets (never add them to source code):

```
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

The notification contains only the order reference and total; customer details stay in the password-protected Orders tab. Orders are still saved if Telegram is unavailable or not configured. Without these secrets, new-order alerts will not be sent.

### Step 8: Log in and build the menu

1. Go to `https://<your-worker-url>/admin/`
2. Enter the admin password from Step 6a.
3. Fill in the business details, add sections and items, then press **Save changes**. The public menu updates instantly. Each menu item has a stable ID; existing items receive IDs automatically when the editor loads them.

You're live. Send mum the `/admin/` link and the password (through a different channel to the link, ideally).

---

## 4. Using the editor

| Feature | How it works |
|---|---|
| **Business details** | Name, tagline, optional "About" paragraph and currency symbol (R, $, £...). |
| **Ordering & contact** | Fill in WhatsApp, phone, email or an ordering note to show optional contact links in the "Get in touch" band. Customers can also order priced menu items directly through the cart. |
| **Sections** | Add as many as you want (Platters, Desserts, Party packs...). Reorder with the ▲ ▼ arrows. |
| **Feature this section** | Shows that section as a full-width coloured band. Great for specials or seasonal menus. |
| **Hide whole section** | Keeps it saved in the editor but removes it from the public menu. |
| **Section photo** | One photo per section, displayed across the top with the title on it. Photos are automatically shrunk in the browser before upload. |
| **Items** | Name, optional price, optional price note (e.g. "serves 10", "per dozen"), optional description. Leave the price blank for "ask for a quote". |
| **Sold out** | Shows the item crossed out with a "Sold out" tag. |
| **Hide from menu** | Removes the item from the public menu (the server never sends hidden items to the public). |
| **Customer orders** | Customers add priced items to a cart, select a collection time at least 24 hours ahead, and submit their name, phone and optional note. The site does not take payment. |
| **Orders** | Orders open by default in a compact list. Tap an order to see its details, copy the full order to the clipboard, or update its status. The list refreshes every 45 seconds while open. |

Empty rows are quietly dropped when you save. The page warns you if you try to leave with unsaved changes.

Customers can order priced, visible, in-stock items for collection only. Collection must be at least 24 hours ahead; the site accepts cash on collection and does not take payments. Orders are kept in KV for 90 days, then a daily Cloudflare Cron Trigger deletes them automatically.

To install the owner page on a phone, open `/admin/` in the phone's browser and choose **Add to Home Screen** or **Install app** from the browser menu. The offline shell can open without a network connection; order data and menu editing still require a connection.

---

## 5. Security notes

* **Rate limiting:** after **5 wrong passwords within 15 minutes** from the same visitor (by IP address), login is blocked for 15 minutes.
* **Login session** lasts 30 days, is stored in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, and is signed with `SESSION_SECRET`.
* All admin API routes (`/api/admin/*`) check the session on the server. The password is never sent anywhere except the login request.
* The server re-validates everything that is saved (lengths, prices, photo type) so a tampered request can't store bad data.
* Order requests contain item IDs and quantities only. The Worker looks up current prices and rejects hidden, sold-out, or unavailable items before saving a name/price snapshot.
* Public order submissions have a per-IP rate limit, a honeypot, a request-size limit, and server-side field validation.
* Customer names and phone numbers are personal information. Only the fields needed to prepare and confirm the order are stored, and orders are automatically deleted after 90 days. The business owner remains responsible for handling this information appropriately under POPIA.
* Anyone who knows the `/admin/` address will see the login screen, but can't do anything without the password.
* **Photos you remove** from a section are deleted from storage the next time you save.

### Changing the password later
Run `npx wrangler secret put ADMIN_PASSWORD` again with the new one.

### Signing everyone out / password leaked
Run `npx wrangler secret put SESSION_SECRET` with a **new** random string. All existing sessions stop working immediately.

---

## 6. Testing locally (optional)

1. Copy `.dev.vars.example` to a new file called `.dev.vars` (same folder) and put a test password and any long random text in it. This file is git-ignored and only used locally.
2. Run:
   ```
   npx wrangler dev
   ```
3. Open the address it prints (usually <http://localhost:8787>) and <http://localhost:8787/admin/>.

Local testing uses its **own temporary storage**, completely separate from the live site, so you can experiment freely. Local data lives in the `.wrangler/` folder. Delete that folder to reset it.

**Run `npx wrangler deploy` again after any code or style change** to push it live. Menu content changes made in the admin editor do not need a deploy.

---

## 7. Optional: your own domain

If the business has a domain (e.g. `mumscatering.co.za`) on Cloudflare: Cloudflare dashboard → **Workers & Pages** → your worker → **Settings → Domains & Routes → Add → Custom domain**.

---

## 8. Changing colours

All colours are at the top of `public/style.css`:

| Variable | Colour | Used for |
|---|---|---|
| `--accent` | `#E86717` | buttons, icons, dotted leaders, hover states |
| `--primary` | `#FFDE29` | header band, "Place an order" band, admin top bar |
| `--secondary` | `#82ED2B` | featured sections, awning scallops |
| `--char` | `#1F1F1F` | text, footer |
| `--ink` | `#B84A0B` | prices (a darker accent so they are readable on white) |

---

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| Admin says **"Server not configured"** | The secrets aren't set. Do Step 6. |
| **"Too many attempts"** | Wait 15 minutes. |
| **"Could not load the menu"** | Check `wrangler.jsonc` has your real KV id, then redeploy. |
| `wrangler` says **not logged in** | Run `npx wrangler login` again. |
| Changes to files not showing | Run `npx wrangler deploy`, then hard-refresh the browser (Ctrl+Shift+R). |
| Photo rejected | Use a JPEG/PNG/WebP at least 100px wide, under 15 MB. |
| Forgot the password | Set a new one with `npx wrangler secret put ADMIN_PASSWORD`. |
| Want to see logs | `npx wrangler tail` |

---

## 10. How it works (for the curious)

* `public/` is served directly by Cloudflare as static files (free and fast).
* Only requests starting with `/api/` run `src/worker.js` (`run_worker_first` in `wrangler.jsonc`).
* The whole menu is one JSON document stored under the key `menu` in KV. Photos are stored under `img:<id>`. Orders have separate date-prefixed keys in the same KV namespace; failed-login and order rate-limit counters expire on their own.
* KV is eventually consistent, so after saving, a visitor in another part of the world may see the old menu for up to about a minute.
