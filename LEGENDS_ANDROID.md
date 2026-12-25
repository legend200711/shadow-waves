# LEGENDS for Android

`LEGENDS.apk` is an Android app that opens the LEGENDS website full screen, run by the phone's own
Chrome (a Trusted Web Activity). It is the same LEGENDS: same accounts, lives, coins and gifts.

- **The website stays as it is.** Its pages are not changed, and nothing on it mentions, offers or pops up
  the app. Only somebody who is given the link gets it.
- **Updates come with the website.** A new APK is only needed when `android/` changes.
- **iPhones can't install an APK.** There: Safari → Share → Add to Home Screen.

## One-time setup

1. GitHub → this repository → Settings → Secrets and variables → Actions → New repository secret.
2. Name `LEGENDS_ANDROID_KEY`; value: the whole text of `LEGENDS_ANDROID_KEY.txt`.
3. Actions → Android app → Run workflow (branch `main`).

**Keep a private copy of that file.** It proves that an update comes from you. Without it, phones that have
the app can't be updated: everybody would have to uninstall it first. It must never be put in this
repository, which is public. GitHub never shows a saved secret again.

## The link to share

`https://github.com/legend200711/shadow-waves/releases/latest/download/LEGENDS.apk`

Android asks once to allow installing from the browser. Play Protect may warn about an app it doesn't know.

## How it fits together

| File | What it does |
|---|---|
| `android/` | The app: a manifest, an icon and colours. There is no app code |
| `.github/workflows/android.yml` | Builds it; on `main`, signs and publishes it |
| `android/check-aab.sh` | Checks the bundle for Google Play, its certificate included |
| `.github/workflows/google-play.yml`, `android/play-upload.mjs` | Save a bundle on Google Play's Production track as a draft, when a person asks |
| `android/try.sh` | On other branches: opens the app in an emulator and checks the screen |
| `.well-known/assetlinks.json` | On the website: says which app, with which key, belongs to it. Without it the app shows an address bar |
| `_config.yml` | Makes GitHub Pages publish that file (it skips names that start with a dot), and keeps `android/` and this guide off the website |

Links to `/` open in the app where it is installed; `paypal-return.html` always stays in the browser that
started the payment.

## Google Play

Every run of the "Android app" workflow also builds `LEGENDS-1.N.aab`, the signed bundle Google Play asks for.
It is under Artifacts on the run's page (`LEGENDS-google-play-1.N`, a zip, kept 90 days). **It sends
nothing to Google Play.**

- **Numbers.** `versionCode` is the run's number, so it rises with every new run; the APK and the bundle of one run
  share it. Google Play takes each number once: for another upload start a new run ("Re-run" keeps the number).
- **Checks.** `android/check-aab.sh` stops the run unless bundletool accepts the bundle, the package, version and
  website are right, and its certificate is the one in `assetlinks.json` (repository and live site) and in the
  published APK.
- **The key, at the first upload.** In Play App Signing choose to use your own existing key (the Play Console
  gives a tool that encrypts it), not a new one made by Google. With a new one the Play app would show an address
  bar until its fingerprint is added to `assetlinks.json`, and phones with the APK couldn't update to it.

### Uploading to Production

Actions → Google Play → Run workflow, on `main`:

- `check` shows what Google Play has and what the store page lacks. It changes nothing.
- `draft` checks the newest bundle built on `main` and saves it on the **Production** track as a **draft**. Users
  don't get a draft. `android/play-upload.mjs` can't write anything but a draft and always tells Google not to
  send changes for review; if Google refuses that, it stops. Sending for review and rolling out is a person's
  decision, in the Play Console.

Once, before that:

1. In the [Play Console](https://play.google.com/console): create the app LEGENDS and upload the first bundle by
   hand (Google needs it to learn the package name), with your own existing key in Play App Signing.
2. In [Google Cloud](https://console.cloud.google.com), in a **new project** (not the Firebase one): turn on the "Google Play Android Developer
   API", make a service account with no roles there, and create a JSON key for it.
3. Play Console → Users and permissions: invite the service account's address, for LEGENDS only, with
   "View app information" and "Release to production". Nothing else.
4. GitHub → Settings → Secrets and variables → Actions: save the whole JSON file as
   `PLAY_SERVICE_ACCOUNT_JSON`. Never put it in the repository or in a chat.

### Coins

Google's [Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738) names virtual
currencies among the things that must be sold through Google Play's billing, and the
[exception for tips](https://support.google.com/googleplay/android-developer/answer/10281818) needs the whole amount
to go to the creator. So inside the Android app LEGENDS doesn't sell coins and doesn't say where to buy them
(`legends/js/core/android-app.js`; the APK and the Play app alike). Coins bought on the website work in the app. The
website and PayPal are as they were. Selling coins in the app would need Google Play's billing.

### Policy pages

`privacy.html`, `terms.html`, `child-safety.html` and `delete-account.html`, linked from sign-in, sign-up and
Settings. In the Play Console: `https://waveshadownexussocial.online/privacy.html` (privacy policy), `/delete-account.html`
(account deletion) and `/child-safety.html` (child safety standards).

### Deleting an account

Somebody asks in Settings → Delete account. The request is in the Control Center → Moderation → Delete account. **The
pages promise deletion within 30 days, and it is done by hand** (Firebase console, Cloudflare R2):

1. Check that the request came from the account itself (the Control Center warns if not), and pay out open earnings.
2. Delete the person's files in R2 and Firebase Storage, and their posts (`videos` with `creatorId`), replays, clips,
   comments and messages.
3. Delete what is kept under their ID: `users` (with everything below it), `usernames`, `notifications`, `follows`, `flames`,
   `dailyFlames`, `dailyFlameCommunities`, `battleStats`, `waveBlocks`, `liveRooms`, `liveTeams`, profile music, their
   notification devices, and their entries in the Realtime Database.
4. Keep `giftTransactions`, `coinPurchases`, `creatorEarnings`, `creatorPayouts`, the revenue ledger and safety records.
5. Delete the sign-in: Firebase console → Authentication. Last, because it can't be undone.
6. Mark the request as resolved.

### Other things Google asks for

- **There already:** reporting content, users and lives; blocking; moderators; an "18 or older" box at sign-up.
- **In the Play Console:** Data safety, content rating, target audience, a test account for the reviewers, store
  texts and pictures. A personal account made after 13 November 2023 first needs a closed test: 12 testers for 14 days.
