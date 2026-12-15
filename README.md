<h1 align="center">POSCraft Lite</h1>

<p align="center">
  <b>We can’t lower your rent, but your POS can cost nothing.</b><br>
  One installer: register · kitchen display · table order · owner app.
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/injaechoi76/poscraft-lite?label=latest"></a>
  <a href="https://github.com/injaechoi76/poscraft-lite/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/injaechoi76/poscraft-lite/total?label=downloads"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/injaechoi76/poscraft-lite"></a>
  <img alt="Windows 10/11 · Android 7+" src="https://img.shields.io/badge/Windows%2010%2F11%20%C2%B7%20Android%207%2B-blue">
</p>

<p align="center">
  <b>English</b> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe"><b>Download for Windows</b></a>
  &nbsp;·&nbsp;
  <a href="#3-install-the-tablet-and-phone-apps">Tablet & phone apps</a>
  &nbsp;·&nbsp;
  <a href="https://www.injaechoi.me/">Developer</a>
</p>

<p align="center">
  Download it and give it a try. If you like it, please give it a <a href="https://github.com/injaechoi76/poscraft-lite">★ star on GitHub</a>.
</p>

<p align="center">
  <img src="docs/images/demo.gif" alt="Order on the table tablet → shows up on the kitchen display → register table view" width="860">
</p>

---

## What is POSCraft Lite?

**A free, complete POS set for small restaurants, cafés and snack bars.** Install it on one Windows PC and that PC becomes the shop's hub. Tablets, phones and other PCs on the same Wi-Fi router **find the register by themselves** and connect.

- **No monthly fee** — open source under the MIT license. The software costs nothing.
- **Keeps selling when the internet is down** — all data lives on the shop PC (SQLite). There is no cloud server.
- **Connects without setup** — tablets install the app by scanning a QR code on the register and find it again after you change routers.
- **Indonesia and South Korea built in** — Indonesian PBJT, service charge and Rp 100 rounding; Korean VAT (taxable / tax-free). Screens in 5 languages (English · Bahasa Indonesia · 한국어 · 中文 · 日本語).

> Card terminals, bank/VAN fees and printers are separate costs. "Free" means the software.

| Register | Kitchen display (KDS) | Table order |
|---|---|---|
| <img src="docs/images/pos.png" width="300" alt="Register order screen"> | <img src="docs/images/kds.png" width="300" alt="Kitchen display"> | <img src="docs/images/table-order.png" width="300" alt="Table-order screen"> |

<sub>Screenshots show the sample shop (a Korean tteokbokki restaurant) you can pick during setup.</sub>

---

## Good fit

- **Single shops** with 1–3 registers and up to a few dozen tables — restaurants that take payment after the meal, and cafés or snack bars that take payment first
- Shops that want a kitchen display, a pickup call screen and table-order tablets **without a monthly subscription**
- Shops that want to keep their data **on their own PC**

## Not a good fit yet

- **Shops that need card payments linked to the POS automatically** — terminal and gateway integration **has not been tested with real terminals or providers yet.** Every setting it needs (bank/EDC, VAN, payment gateway, connection type, merchant details) is already in the admin screen, locked as "coming soon" until testing is done. Until then you pay on the terminal and type the approval number into the register (see "What works today" below).
- **Chains that manage many branches from one screen** — POSCraft Lite is for single shops. For multiple branches, use the [**POSCraft main project**](https://www.poscraft.biz/).
- **iPhone / iPad** — the apps are Android only for now. iPhone / iPad apps are planned.

---

## What's inside

| Part | Runs on | What it does |
|---|---|---|
| **Register** (main · extra) | Windows PC | Table service (pay later) and counter service (pay first, with call numbers), takeout, pay for selected items first, discounts and refunds (permissions · owner approval), cash drawer and day close, receipts and kitchen tickets (ESC/POS), customer display on a second monitor |
| **Kitchen display (KDS), 4 kinds** | Android tablet or PC monitor | ① Kitchen (cook · done · sold out) ② Serving ③ Pickup board (call numbers, read aloud by the device voice) ④ Overview |
| **Table order** | Android tablet | Guests order at the table, call staff and mark takeout items. 3 landscape and 2 portrait layouts, kiosk lock |
| **Owner app** | Android phone | Today's sales, remote approval of discounts and refunds, sold-out switch, refund and kitchen-delay alerts, fingerprint lock. Outside the shop it connects through the owner's **own free Cloudflare account** (optional, off by default) |
| **Admin web** | Browser inside the shop | Today, sales · day close · tax reports (Excel), shop settings, products · options, stations · printers, table layout, ads (photos · video), members (points · stamps, can be turned off), staff · attendance, automatic backup (kept 15 or 30 days) |

**Setup**: everything on one PC (1-PC, recommended) or split into a register PC and an admin PC (2-PC). You choose during installation.

---

## What works today

> No fake approval numbers. If it says "works", it works.

| Item | Status |
|---|---|
| Orders · tables · takeout · pay selected items · refunds · day close | **Works** — screen, payment window, receipt, day close and reports are checked to match to the last rupiah / won by automated tests and a store-day simulator |
| Card · QRIS · e-wallet (today) | **Manual entry** — pay on the terminal, EDC or QRIS app, then type the approval number. The software never invents approval numbers |
| Refund on a card receipt | **Works (manual)** — cancel the card payment on the terminal, charge the remaining amount again, and enter the new approval number. A separate card receipt is printed (since v0.1.1) |
| Refund on a receipt paid partly with points | **Works** — in Indonesia the cash part is rounded to Rp 100 and the difference goes back as points (since v0.1.1) |
| Automatic payment integration (VAN · PG · dynamic QRIS · bank ECR) | **Coming** — QRIS integration is next. Settings are already in the admin screen, locked as "coming soon" until tested with real terminals and providers |
| Guests paying directly from the table-order tablet | **Coming** — guests pay at the register for now |
| Tablet app auto-update | **Works** — the register serves new versions over shop Wi-Fi (no internet, no app store) |
| 2-PC setup | **Testing** — verified in a simulator only, not yet on two real PCs |
| Owner app outside the shop | **Works** — the shop PC must be on |
| iPhone · iPad apps | **Planned** — Android only for now |
| Multiple branches | Outside Lite — use the [**POSCraft main project**](https://www.poscraft.biz/) |

---

## Install

### You need

- **Shop PC**: Windows 10 / 11 (64-bit)
- **One Wi-Fi router** — all devices must be on the same router
- (Optional) **Android 7.0+** tablets and phones — built to work on old tablets too (WebView 83)
- (Optional) **Receipt / kitchen printers** — printers installed in Windows or network (IP) printers, ESC/POS

### 1. Install on the shop PC

1. [**Download the installer**](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe) (about 150 MB — the three Android apps are inside)
2. Run it. The installer screens are **in Korean for now** — keep the first choice on each page:
   - role: **1-PC 통합** (everything on this PC)
   - country: **Indonesia** or **대한민국** (South Korea)
   - start data: **샘플 매장으로 시작** (start with the sample shop)
3. The register starts when setup finishes, in your country's language. **Change the default PIN** as shown — you can't start selling until you do

The sample shop (menu, tables, ads) is there to show how things are set up. In the admin web, **[Run first-time setup again]** (bottom left) removes the samples or clears test sales before you open.

### 2. If Windows says "Windows protected your PC"

The installer is not code-signed yet (free open-source signing is in progress). Click **More info → Run anyway**.

- To check the file: compare `Get-FileHash .\POSCraft-Lite-Setup.exe` in PowerShell with `SHA256SUMS.txt` on the release page.
- Setup asks for administrator rights to add firewall rules that only open inside the shop network (TCP 4110 · 4120, UDP 41234). Uninstalling removes them.
- If Windows 11 "Smart App Control" is on, it may block the installer — see the [FAQ](#faq).

### 3. Install the tablet and phone apps

**You don't need to download APKs separately** — they are already on the register PC.

- **Easiest**: scan the **install QR** on the register screen with the tablet's browser (`http://<register IP>:4110/install`). No internet or Play Store needed.
- **Many tablets at once**: Admin web > Shop settings > Server · owner app · tablets > **Tablet setup**. It installs the app, sets it to start automatically and (optionally) locks the tablet in kiosk mode. The tablet needs "Wireless debugging (ADB)" turned on.
- The app finds the register on its own and gets later updates from it.

APKs without the register:

| App | Download |
|---|---|
| Kitchen · serving · pickup · overview (KDS) | [POSCraft-Lite-KDS.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-KDS.apk) |
| Table order | [POSCraft-Lite-TableOrder.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-TableOrder.apk) |
| Owner app | [POSCraft-Lite-Owner.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Owner.apk) |

APK signing certificate SHA-256: `49:7E:4C:F3:11:52:F7:FD:FF:F3:48:71:27:7A:17:DD:46:DB:BE:D8:F8:80:FA:5A:78:C8:45:97:19:56:1C:FA` (CN=POSCraft Lite, O=IJ Choi)

---

## FAQ

<details>
<summary><b>Is it really free? Will you charge later?</b></summary>

It's MIT-licensed: anyone can use, change and share it for free. There is no company server that your shop data passes through, so there is nothing to charge for. If you turn on outside access, it uses the owner's **own** free Cloudflare account (within the free limits).
</details>

<details>
<summary><b>What if the internet goes down?</b></summary>

As long as the shop router is on, orders, kitchen display, table order and payments (manual entry) all keep working. The internet is only needed to use the owner app outside the shop.
</details>

<details>
<summary><b>2-PC setup: can the admin PC be outside the shop?</b></summary>

Only through a VPN such as Tailscale. Port forwarding on the shop router is not supported — the register refuses connections from public IP addresses, because the device features and the sync key would otherwise be open to the internet.

1. Install Tailscale (or another VPN that gives `100.x.x.x` addresses) on both the main register PC and the admin PC, and sign both in to the same VPN.
2. On the main register PC, run the Start menu shortcut POSCraft Lite → **Izinkan PC admin di luar toko (VPN)** on an Indonesia store PC or **매장 밖 관리자 PC 허용(VPN)** on a Korea store PC (allow the admin PC outside the shop — the name follows the store country) once; Windows asks for permission. It opens TCP 4110 to the VPN range only.
3. On the admin PC, open the admin web → Settings → 2-PC link and type the main register PC's VPN address (`100.x.x.x`) in [Main register address]. If it is already linked, use [Change the main register address] instead — nothing is re-linked and unsent changes are kept.
4. When linking for the first time, enter the owner's employee number and PIN.
</details>

<details>
<summary><b>How do card and QRIS payments work?</b></summary>

For now, pay with your existing card terminal, EDC or QRIS app and type the approval number into the register's payment window. Every setting for automatic integration is already in the admin screen, but it stays locked as "coming soon" until it has been tested with real terminals and providers. QRIS comes first. We only open an integration after it has been tested.
</details>

<details>
<summary><b>How do refunds work when the customer paid by card?</b></summary>

If a refunded item was paid by card, the whole card payment is canceled on the terminal and the amount without the refunded item is charged again. The register walks staff through it (cancel → charge again → enter the new approval number) and prints a separate card receipt. With several cards (split bill), the last card goes first; any part the cards don't cover is paid back in cash.
</details>

<details>
<summary><b>Where is my data, and how is it backed up?</b></summary>

In SQLite files under `%APPDATA%\POSCraft-Lite` on the shop PC (the admin + DB PC of a 2-PC setup uses `poscraft-lite-admin.sqlite`). Photos and ad videos you upload are in the `media` folder next to it.

**Backup** — a backup is made automatically every time you close the day, together with any new photos and ads; [Run backup now] in the admin web's [Auto backup settings] window makes one at any time. Backups older than 15 or 30 days are removed. **Keep the backup folder on a device outside the shop PC** (a USB drive, a synced folder such as OneDrive) — the default `backup` folder sits on the same disk, so a disk failure takes the backups with it.

**Restore in the admin web** — on the main register PC, sign in as the store owner, open [Auto backup settings] (bottom left) → [Restore from a backup…], pick a backup, check what will be removed (sales and refunds after that time, and a warning if receipt numbers of the same business day will be used again), then enter the owner's employee number and PIN. The day must be closed and a 2-PC link must be removed first. The current data is backed up first, missing photos and ads are copied back, and the register program restarts to switch over (the old database is kept in a `before-restore-<time>` folder).

**Restoring by hand** (only when the program will not start):

**Move `poscraft-lite.sqlite` together with `poscraft-lite.sqlite-wal` and `poscraft-lite.sqlite-shm` — always all three.** If only the main file is replaced and the old `-wal` / `-shm` stay, SQLite replays the old changes over the backup and the restore is silently undone (the database still looks healthy).

1. Close the register program completely (no `POSCraft-Lite.exe` left in Task Manager).
2. Open `%APPDATA%\POSCraft-Lite` in File Explorer and move those three files to another folder (keep them — do not delete).
3. Copy the backup `poscraft-lite-backup-<time>.sqlite` there and rename it `poscraft-lite.sqlite`. Check that no `-wal` / `-shm` file is left.
4. On a new PC, also copy the `backup\media` folder's files into `media` (in a 2-PC shop the admin PC's `%APPDATA%\POSCraft-Lite\media` has the same photos).
5. Start the register again. Sales after the backup are gone; 2-PC: restoring the main register makes the admin PC fetch everything from it again (menu changes made on the admin PC after the backup can go back too).
</details>

<details>
<summary><b>How do I update?</b></summary>

Run the new installer. Shop data and role settings stay; only the program changes. Tablet apps update themselves after the register is updated.
</details>

<details>
<summary><b>Windows 11 blocks it (Smart App Control)</b></summary>

This Windows feature blocks new unsigned programs. Code signing is in progress. Until then the setting is under Windows Security > App & browser control. Changing it affects your PC's security — if you're not sure, ask in [Discussions](https://github.com/injaechoi76/poscraft-lite/discussions).
</details>

<details>
<summary><b>Other countries besides Indonesia and Korea?</b></summary>

Two countries for now. A developer can add a `CountryProfile` module for another country's currency, tax and language. Contributions are welcome.
</details>

---

## For developers

### Tech stack

pnpm monorepo · TypeScript · Electron · React · Vite · Tailwind CSS v4 · Fastify + WebSocket · SQLite (better-sqlite3 · Drizzle ORM, WAL) · Capacitor 8 (Android) · Inno Setup 6

```text
apps/       pos (Electron register) · admin · kds · table-order · owner-app
packages/   core (domain · tax · rounding · i18n) · db (schema · backup · 2-PC sync) · hub-server (Fastify hub) · print (ESC/POS) · legacy-webview-css
tools/      build-android.mjs · package-desktop.mjs · simulate-store-day.mjs (store-day simulator + money reconciliation) …
docs/       design notes (payments, 2-PC sync, …) — mostly in Korean
```

### Build and check

Node 22+, corepack (pnpm 10).

```powershell
corepack pnpm install
corepack pnpm run build        # packages → apps
corepack pnpm run check        # typecheck + all tests
corepack pnpm run preview:all  # every screen on a throwaway DB
node tools/simulate-store-day.mjs --country=ID --customers=300 --speed=25
```

Installer and APKs:

```powershell
corepack pnpm run build
node tools/build-android.mjs     # 3 APKs (JDK 21 · Android SDK); falls back to the debug key without a release key
node tools/package-desktop.mjs   # release/POSCraft-Lite-Setup-v<version>.exe (Inno Setup 6)
```

The release signing config lives outside the repo in `%USERPROFILE%\.poscraft-lite-keys\android-signing.properties`. Never commit keys.

### How it's built

- **Money must match to the last unit** — order screen = payment window = receipt = day close = reports, reconciled again and again by the store-day simulator (Indonesia · Korea, 1-PC · 2-PC).
- **Nothing fake** — in live mode the software never invents approval or card numbers, and tablets don't pretend to succeed when the register is off.
- **Old tablets still face customers** — a build step lowers Tailwind v4 CSS to Chrome 83 WebView.

### Contributing

- Bugs and install problems: [Issues](https://github.com/injaechoi76/poscraft-lite/issues) / questions: [Discussions](https://github.com/injaechoi76/poscraft-lite/discussions)
- Translations: screen text lives in 5-language dictionaries (en · id · ko · zh · ja). Fixing awkward translations is the most welcome contribution.
- Security issues: please use a [private report](https://github.com/injaechoi76/poscraft-lite/security/advisories/new) instead of a public issue.

---

## Author

**IJ Choi** ([@injaechoi76](https://github.com/injaechoi76)) — builds POS software for small businesses; maker of POSCraft.

- Developer site: [https://www.injaechoi.me/](https://www.injaechoi.me/)
- For multiple branches and franchises: [POSCraft main project](https://www.poscraft.biz/)

If this project helps you, a star or telling another shop owner about it is more than enough.

## License

- Code: [MIT License](LICENSE)
- The sample shop's menu photos are **not MIT.** Each photo has its own author and license (Pexels License · CC0 · CC BY · CC BY-SA, …), listed in [assets/k-tteok-photos/PHOTO-CREDITS.md](assets/k-tteok-photos/PHOTO-CREDITS.md).
- Not affiliated with other products of the same or a similar name.
