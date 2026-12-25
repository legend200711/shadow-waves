# LEGENDS on Google Play: store text and Data safety (draft)

A draft for the owner to check. Nothing here is on Google Play yet.

## 1. Store listing

**App name** (30 characters at most)

```
LEGENDS: Live & Video
```

**Short description** (80 at most)

```
Share videos, go live with friends, battle other hosts and meet your Legends.
```

**Full description** (4,000 at most)

```
LEGENDS is a place to share your world on video, go live and find your people.

SHARE
• Post videos, photo sets with up to 10 pictures, and Shadow Notes, which are styled text posts
• Add captions with #tags and @mentions
• React with Flames and join the conversation in the comments

GO LIVE
• Start a live from your phone and invite up to five others onto the stage
• Choose the layout that suits your show
• Chat with your viewers while you're live
• Ask trusted Legends to help moderate

BATTLE
• Challenge another host or the guests in your live
• Viewers decide it: every tap counts

KEEP THE BEST MOMENTS
• Save a replay of your live
• Clip the funny and unexpected parts and share them as Moments

LIGHT THE DAILY FLAME
• Support your favourite creators once a day, build a streak and climb 60 levels

SUPPORT CREATORS
• Send gifts in lives and on posts with Shadow Coins
• Creators can follow their gifts and earnings in Insights

STAY IN TOUCH
• Send messages to other Legends
• Turn on notifications for the things you care about

YOU'RE IN CONTROL
• Make your Legend File private and choose who can message you
• Block and report people, posts, comments, messages and lives
• Ask for your account to be deleted at any time in Settings

You must be 18 or older to use LEGENDS. Sexual content, harassment, hate and anything that harms children are not allowed. Read our Terms & community guidelines and Child safety standards in the app.

Stay legendary.
```

**Category:** Social. **Target age:** 18 and over only. **Contains ads:** No. **In-app purchases:** No (the app sells nothing).
**Privacy policy:** `https://waveshadownexussocial.online/privacy.html`

## 2. Data safety

### Overview

| Question | Answer |
|---|---|
| Does the app collect or share any of the required user data types? | Yes |
| Is all of the user data encrypted in transit? | Yes |
| How do people create an account? | Username and password (email address); OAuth (Google) |
| Can people ask for their account to be deleted? | Yes: `https://waveshadownexussocial.online/delete-account.html` |
| Can people ask for some data to be deleted without deleting the account? | Yes: they delete posts, replays and clips in the app |

### Data types

**Shared: No, for all of them.** Google doesn't count companies that only process data for LEGENDS (Firebase, Cloudflare,
LiveKit), or what somebody chooses to show other people. **Processed ephemerally: No**, for all of them.

| Google's data type | Collected | Required or optional | Purposes | In LEGENDS |
|---|---|---|---|---|
| Personal info: Name | Yes | Required | App functionality, Account management | Display name |
| Personal info: Email address | Yes | Required | App functionality, Account management | Sign-in |
| Personal info: User IDs | Yes | Required | App functionality, Account management, Fraud prevention/security | Account ID, Legend name |
| Personal info: Other info | Yes | Optional | App functionality | Bio, and the place typed in the profile |
| Financial info: Purchase history | Yes | Optional | App functionality, Fraud prevention/security | Coin balance, gifts sent and received |
| Financial info: Other financial info | Yes | Optional | App functionality, Fraud prevention/security | Creator earnings |
| Messages: Other in-app messages | Yes | Optional | App functionality, Fraud prevention/security | Direct messages, live chat |
| Photos and videos: Photos | Yes | Optional | App functionality | Posts, messages, profile pictures |
| Photos and videos: Videos | Yes | Optional | App functionality | Posts, messages, lives, replays, clips |
| Audio files: Voice or sound recordings | Yes | Optional | App functionality | Sound of lives, replays and videos |
| App activity: App interactions | Yes | Required | App functionality, Analytics | Online status, days visited, follows, Flames, battles |
| App activity: Other user-generated content | Yes | Optional | App functionality, Fraud prevention/security | Text posts, comments, reports |
| Device or other IDs | Yes | Optional | App functionality | The device's notification address |

**Not collected:** approximate and precise location from the device, address, phone number, race, beliefs, sexual orientation,
card or bank details, credit score, health, emails, SMS, contacts, calendar, documents, music files, search history, installed
apps, web browsing history, crash logs, diagnostics.

### Check before sending

1. **The place in the profile** is free text ("City, planet…"). It is declared as "Other info", because the app never asks the
   phone where it is. The careful alternative is to declare "Approximate location" too (optional, App functionality).
2. **Firebase, Cloudflare and LiveKit** see IP addresses and browser types, like any server. These answers cover what LEGENDS'
   own code does. Compare them with those companies' own Data safety pages.
3. **The form, the Privacy Policy and the app must agree.** Change all of them together.
