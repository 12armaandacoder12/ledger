# Installing Ledger

Ledger is free. It runs on **Windows** and **Mac**. You don't need
anything else installed first.

**Download:** go to the **[Releases page](../../releases/latest)** and
download the file for your computer:

| Your computer | Download this |
|---|---|
| Windows 10 / 11 | `Ledger-Setup-<version>.exe` |
| Mac (Apple Silicon or Intel) | `Ledger-<version>-mac.dmg` |

> **Why do I get a warning?** Ledger isn't "code-signed". Signing costs
> money every year, and Ledger is a free project. So the first time you
> open it, Windows or macOS says it doesn't recognize the developer.
> That's expected. You only have to get past it once.

---

## Windows

1. Double-click **`Ledger-Setup-<version>.exe`**.
2. Windows may show a blue box saying **"Windows protected your PC"**.
   - Click **More info**.
   - Then click **Run anyway**.
3. Ledger installs by itself and opens. From now on, open it from the
   **Start menu**, or from the **Ledger** shortcut on your desktop.

If your browser says the download "isn't commonly downloaded", choose
**Keep** (in Edge: **⋯ → Keep → Keep anyway**).

**Uninstall:** Settings → Apps → Installed apps → Ledger → Uninstall.

---

## Mac

1. Double-click **`Ledger-<version>-mac.dmg`**.
2. In the window that opens, drag the **Ledger** icon onto the
   **Applications** folder.
3. Open your **Applications** folder and double-click **Ledger**.
4. The first time, macOS blocks it. What to do depends on the message
   you see:

   **"Ledger can't be opened because Apple cannot check it" / "Ledger
   Not Opened"**
   - Click **Done** (or **OK**).
   - Open  **→ System Settings → Privacy & Security**.
   - Scroll down to the message about Ledger and click **Open Anyway**.
   - Enter your Mac password if it asks, then click **Open Anyway** again.

   *(On older macOS, macOS 14 and earlier, you can instead
   **right-click** Ledger in Applications → **Open** → **Open**.)*

   **"Ledger is damaged and can't be opened"**
   - The app isn't actually damaged. macOS shows this for unsigned apps
     downloaded from the internet.
   - Open **Terminal** (press ⌘-Space, type *Terminal*, press Return).
   - Paste this and press Return:
     ```
     xattr -cr /Applications/Ledger.app
     ```
   - Open Ledger again.

After the first time, Ledger opens normally.

**Uninstall:** drag Ledger from Applications to the Trash.

---

## Updating

Ledger doesn't update itself. When there's a new version, download it
from the Releases page and install it the same way. Installing over the
old version is fine: your rounds, settings and autocomplete keys stay.

## Opening a round someone sent you

Double-click the `.ledger` file, or open Ledger and click **Open** in the
flow pane. A round file holds the whole round: the flow and every doc.

## Using Ledger with CardMirror

You can keep CardMirror installed too. Ledger doesn't take over `.cmir`
files. It opens them, and Word `.docx` files, whenever you open them
from inside Ledger.

## Something went wrong?

Ledger saves a recovery copy of your round as you work. If it ever
crashes, reopen it and your round comes back. If something keeps going
wrong, open an issue on the GitHub page and describe what you were
doing.
