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
| `android/try.sh` | On other branches: opens the app in an emulator and checks the screen |
| `.well-known/assetlinks.json` | On the website: says which app, with which key, belongs to it. Without it the app shows an address bar |
| `_config.yml` | Makes GitHub Pages publish that file (it skips names that start with a dot), and keeps `android/` and this guide off the website |

Links to `/` open in the app where it is installed; `paypal-return.html` always stays in the browser that
started the payment.

Google Play is not set up. It has its own rules, among them Google's billing for digital goods such as
coins, which now go through PayPal.
