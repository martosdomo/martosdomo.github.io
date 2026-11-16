# Pre-orders with Google Apps Script

`Code.gs` receives the pre-order form. For every order it:

1. adds a row to the **Rendelések** sheet (order number `BE-001`, `BE-002`, …),
2. emails the buyer everything they entered, plus the amount, the bank account number (domestic format, from the IBAN in SETTINGS), a Revolut link and the 7-day payment deadline,
3. emails a notification to `biankahaidu.music@gmail.com`.

When you set an order's **Állapot** to *Fizetve*, the buyer automatically gets a second email confirming the payment, with a note that the invoice and the record follow in December.

Until the deadline the first 50 copies are discounted. After it, orders are still accepted, at full price. Prices are recalculated on the server, so a tampered form can't change the amount.

There's no copy limit: 200 records were pressed, so orders are never closed automatically, and the page doesn't show how many copies are left. The script can still report the number of reserved copies (`doGet`). The page asks for it, but the counter is commented out in `index.html`, so nothing is displayed.

Everything runs under the **biankahaidu.music@gmail.com** Google account. Sign in to that account in your browser before starting.

## One-time setup (about 15 minutes)

### 1. Create the sheet and paste the script
1. Go to [sheets.new](https://sheets.new) and name the spreadsheet, for example *Brave Enough – előrendelések*.
2. Open **Extensions → Apps Script**. A code editor opens in a new tab.
3. Delete what's in `Code.gs` there, paste in the full contents of this folder's `Code.gs`, then press **Save** (💾).

### 2. Run `setup` once
1. In the toolbar's function dropdown, pick **`setup`** and press **Run**.
2. Google asks for permission. Choose the account, then:
   - You'll see "Google hasn't verified this app". That's expected for your own script. Click **Advanced → Go to … (unsafe)**.
   - Then click **Allow**. The script needs to manage the spreadsheet, send email from Gmail and install a trigger.
3. Back in the spreadsheet you should see a **Rendelések** tab with a header row.

`setup` also installs the trigger that sends the payment confirmation (you can see it under ⏰ **Triggers** in the left sidebar as `onStatusEdit`). It runs as the account that ran `setup`, so run it from biankahaidu.music@gmail.com.

### 3. Send yourself a test email
Pick **`testEmail`** in the dropdown and press **Run**. Two sample emails (the order confirmation and the payment confirmation) arrive at biankahaidu.music@gmail.com. The log at the bottom says which address it was sent from (see "Sender address" below).

### 4. Publish it as a web app
1. Click **Deploy → New deployment**, then the ⚙️ next to "Select type" → **Web app**.
2. Set:
   - **Execute as:** *Me*
   - **Who has access:** *Anyone*. This is required, because the people ordering aren't signed in to your Google account.
3. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.

### 5. Connect the page
In `index.html`, in the `CONFIG` block:

```js
formProvider: "appsscript",
appsScriptUrl: "https://script.google.com/macros/s/……/exec",
```

Commit, push, and once GitHub Pages has updated, place a test order on the live site. Afterwards, set the test row's **Állapot** to *Törölve* so it's clearly marked as not a real order.

## Day to day

- **Állapot column:** each new order starts as *Foglalva* (reserved).
  - When the money arrives, set it to *Fizetve* (paid). The row turns green, and within a few seconds the buyer gets the payment confirmation email. Only switch a row to *Fizetve* once you've seen the money: the email can't be called back.
  - If someone doesn't pay within 7 days, set it to *Törölve* (cancelled). The row turns grey. Filter the sheet to *Foglalva* and *Fizetve* to see how many records are actually spoken for.
- **Don't delete rows.** Set them to *Törölve* instead, so the order history stays complete.
- **Visszaigazoló email column:** shows when the confirmation went out. If it says `HIBA` (error), the order is saved but the buyer didn't get the email; contact them by hand.
- **Számla column:** stays empty until December. When the records are ready, issue each paid order's invoice in the NAV Online Számla app, email it to the buyer and enter the invoice number here.
- **Forrás column:** where the buyer came from. It's read from the link's `utm_` tags (e.g. `ig / paid / preorder / Ad A`), or from the previous site (e.g. `google.com`), or it says `közvetlen` (typed in or bookmarked) or `meta (címke nélkül)` (an untagged Facebook/Instagram link). Count it with a filter or a pivot table. It appears in the notification email, not in the buyer's.
  - Tag the Meta ad in Ads Manager → the ad → Tracking → URL parameters: `utm_source={{site_source_name}}&utm_medium=paid&utm_campaign=preorder&utm_content={{ad.name}}`.
  - Tag your own links by hand, e.g. `biankahaidu.com/?utm_source=ig_bio`, `?utm_source=ig_story`, `?utm_source=fb_post`.
- **Fizetés visszaigazolva column:** shows when the payment confirmation went out. Each buyer gets it only once, even if the status is switched back and forth. If it says `HIBA`, set the status to something else and back to *Fizetve* to try again.

## Changing the script later

Edit `Code.gs` in this repo, paste it into the Apps Script editor again, then go to **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**.

If the update adds a column or a trigger (like the payment confirmation did), also run **`setup`** once more. It's safe on an existing sheet: it only rewrites the header row and the formatting, and adds the trigger if it's missing. Orders that are already *Fizetve* when you run it get „nem küldtük (korábban fizetett)” in the **Fizetés visszaigazolva** column, so they never receive the payment confirmation afterwards. Approve the new permission if Google asks.

This keeps the same URL. If you choose *New deployment* instead, you get a **new URL**, and the page would keep calling the old version.

If you change prices, the per-order maximum or the deadline, change them in **both** `SETTINGS` (in `Code.gs`) and `CONFIG` (in `index.html`).

## Sender address

The script sends from `info@biankahaidu.com` if Gmail is set up to send as that address. Otherwise it sends from biankahaidu.music@gmail.com, with **biankahaidu** as the sender name and `info@biankahaidu.com` as the reply-to address. In both cases, replies from buyers reach info@.

To make `info@biankahaidu.com` the actual sender:

1. Turn on 2-Step Verification for the Google account, then create an **app password** at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
2. In Gmail, go to **Settings → Accounts and Import → Send mail as → Add another email address**:
   - Name: `biankahaidu`, address: `info@biankahaidu.com`.
   - SMTP server: `smtp.gmail.com`, port `587`, username `biankahaidu.music@gmail.com`, password: the app password.
   - Gmail emails a confirmation code to info@, which has to reach you (for example through Cloudflare Email Routing).
3. In Cloudflare DNS, make sure the domain's SPF record includes Google: add `include:_spf.google.com` to the existing `v=spf1 …` TXT record. Don't create a second SPF record.
4. Run `testEmail` again. The log should now say the email was sent from info@biankahaidu.com.

A free Gmail account can't sign mail for your own domain (DKIM), so these emails are more likely to land in spam than ones sent straight from the Gmail address. Send `testEmail` to a non-Gmail address too, for example on [mail-tester.com](https://www.mail-tester.com), and check where it lands. If it ends up in spam, undo the "Send mail as" step; the script then falls back to the Gmail address automatically.

**Notification address:** the new-order notifications go straight to `biankahaidu.music@gmail.com` (`notifyTo` in `Code.gs`). Sending them to info@, which forwards back into the same Gmail, made each one appear twice: the sent copy and the forwarded copy.

## Limits

A free Gmail account can send to about 100 recipients a day. Each order uses 3: the buyer's order email, the notification, and later the payment confirmation. That means about **30 orders a day**. Over four weeks that's plenty, but a busy launch day could hit the limit.

When the limit is reached, orders are still saved; only the emails fail, and the **Visszaigazoló email** or **Fizetés visszaigazolva** column shows `HIBA`. The limit resets within 24 hours. After that, email the order-confirmation buyers by hand, and retry the payment confirmations by toggling the status.

To leave more room for buyers' emails, stop the notification emails: in `Code.gs`, comment out the `send_(SETTINGS.notifyTo, …)` call in `doPost`. Then use the spreadsheet's own alert instead (**Tools → Notification settings → Edit notifications**), which doesn't count against the limit.
