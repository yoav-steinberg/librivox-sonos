# LibriVox Books for Sonos: setup

You need a free Cloudflare account, a free Sonos developer account, and the current Sonos app (S2).
Button names can change a little over time.

Used the **Deploy to Cloudflare** button? Skip to step 3.

## 1. Put the service online (Cloudflare)

1. Sign in at https://dash.cloudflare.com and open **Workers & Pages**.
2. Choose **Create application**, then **Start with Hello World!**. Name it `librivox` and choose **Deploy**.
3. Open **Edit code** (the `</>` icon). Delete what is there, paste in all of [`worker.js`](../worker.js), and deploy.
4. Open the Worker's address, `https://librivox.<your-name>.workers.dev`. It shows a password made for you. Copy it.
5. In the Worker's **Settings**, under variables and secrets, add a **Secret** named `TOKEN` with that value. Deploy.

## 2. Add the memory (saves your place in each book)

1. Open **D1 SQL database**, choose **Create Database**, and name it `librivox`.
2. Go back to the Worker and open **Bindings**. Choose **Add binding**, then **D1 database**.
3. Set the variable name to `DB` (capital letters), pick the `librivox` database, and save.

**Check:** open `https://librivox.<your-name>.workers.dev/<your TOKEN>`. You should see three green ticks and the
addresses for the next step. Don't share this page: its address is your password.

## 3. Register it with Sonos

1. Sign in at https://developer.sonos.com and open **Dashboard**.
2. Choose **+ New Content Integration**. Under **Content Integration (Sandbox)** choose **Create Integration**.
3. Fill in:

| Field | Value |
|---|---|
| Service name | `LibriVox Books` |
| Service availability | Global |
| Integration ID | you make this up: your address backwards, `dev.workers.<your-name>.librivox` |
| Configuration label | `1.0` |
| SMAPI endpoint | copy from your check page |
| SMAPI endpoint version | `1.1` |
| Radio endpoint | leave empty |
| Reporting endpoint | copy from your check page |
| Reporting endpoint version | `2.3`, or the highest 2.x offered |
| Browse/search results page size | `100` |
| Integration capabilities | tick only **Enable Extended Metadata** |
| Search capabilities | SMAPI Catalog, title `Audiobooks`, type GLOBAL, with two categories (ID - Mapped ID): `audiobooks` - `search:books` and `authors` - `search:authors` |
| Presentation map | only if the form asks for one: copy from your check page |
| Authentication method | Anonymous |
| Polling interval | `3600` |
| Home page | `https://librivox.org` |
| Service logo | `assets/service-logo-400.svg` |
| Full logo | `assets/full-logo-app-20h.svg` (app) and `assets/full-logo-support-800x200.svg` (support) |
| Badge | `assets/badge-40.svg` |
| Localization file | `assets/localization.json` |

4. Under **Service Deployment Settings**, add your **Sonos ID** (in the Sonos app, look in your system's settings or
   "About my system"). Save.
5. Under **Service Configuration**, choose **Refresh**, then **Send**. It can take 10 minutes to arrive.
   Repeat this after every change here.

Do not submit it for production review. It is for your own home.

## 4. Add it in the Sonos app

Open **Account**, then **Content Services**, then **Add Content Service**, and pick **LibriVox Books**.

## If something goes wrong

| What you see | What to do |
|---|---|
| `integration-id is missing from request` | Fill in Integration ID, save, then Refresh and Send |
| A red cross on the check page | The line says what to fix |
| The service is missing from the Sonos app | Wait 10 minutes, check the Sonos ID, then Refresh and Send again |
| The service shows at https://play.sonos.com but not in the phone app | Use the **reset app** option in the phone app's settings, then sign in again if asked |
| Lists open but books don't play | Open the Worker's **Logs**, press play, and copy what appears |
| It doesn't remember your place | Check the reporting endpoint in the Sonos portal, then the Worker's **Logs** |
| It disappears after some days | Sonos may have removed it. One user reported this in August 2026 |
