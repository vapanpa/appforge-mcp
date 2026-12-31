<h1 align="center">appforge-mcp</h1>

<p align="center">
  <strong>One MCP server for the whole App Store.</strong><br>
  Finish a build, say "ship it", and answer only the questions that need you.
</p>

<p align="center">
  <a href="https://github.com/vapanpa/appforge-mcp/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/vapanpa/appforge-mcp/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node 22.12 or later" src="https://img.shields.io/badge/node-%E2%89%A5%2022.12-339933.svg">
  <img alt="Model Context Protocol" src="https://img.shields.io/badge/MCP-stdio%20server-6b4fbb.svg">
  <img alt="61 tools" src="https://img.shields.io/badge/tools-61-informational.svg">
</p>

---

appforge gives an AI client (Claude Code, Claude Desktop, or any MCP client) everything it needs to take an iOS app from "the build is done" to "it is with App Review" or "my friends have it on TestFlight". It reads your project and App Store Connect, fills in what it can, tells you what only you can answer, and asks before anything goes live.

```text
You:     Ship this to the App Store.

Claude:  Done: created version 1.2, attached build 42, answered export compliance,
         wrote the review notes and what's new in 3 languages.
         Needs you: confirm the two AI services I found (Anthropic, OpenAI).
         Ready after that. Here is exactly what submitting will do: ...
```

> [!IMPORTANT]
> **Status: 0.1, early.** Reading from App Store Connect is verified against a real account. Every action that changes something is tested against a fake that checks each request against Apple's published API description, but has not yet been run against live Apple. See [What has been verified](#what-has-been-verified) before relying on it for a release.

## Contents

- [Why](#why)
- [Quick start](#quick-start)
- [How shipping works](#how-shipping-works)
- [What it covers](#what-it-covers)
- [The app profile](#the-app-profile)
- [Safety](#safety)
- [What cannot be automated](#what-cannot-be-automated)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [What has been verified](#what-has-been-verified)
- [Tools](#tools)
- [Development](#development)
- [Contributing](#contributing)
- [Security](#security)
- [License and credits](#license-and-credits)

## Why

Getting an app through App Store Connect is a long list of small, easy-to-forget steps: export compliance, age rating, review notes that mention every AI service, a demo account, screenshots in the right sizes, a build attached to the right version, in-app purchases attached to the submission. Miss one and you lose days.

General-purpose App Store Connect servers expose Apple's API one endpoint at a time, so the AI has to be talked through every chain of calls. appforge does the chains itself:

- **One call when the build is done.** `ship` checks everything, prepares what it can and hands back one previewed step to confirm.
- **Facts are asked once.** They are kept in `appforge.json` next to your code and reused for every release.
- **Rejections are quick to answer.** It reads what is stuck, gathers the facts for the reply, refreshes the review notes and sends the version back.
- **Testing is one sentence.** Friends and family by email, or a public TestFlight link.
- **Nothing live happens by surprise.** Every live action shows a preview first and needs a one-time confirmation.
- **The whole API is still there.** Search, describe and call any of Apple's roughly 1,300 operations, checked against the same safety rules.

## Quick start

**Requirements:** Node.js 22.12 or later, and an App Store Connect API key (`.p8`). Rendering Liquid Glass icons also needs a Mac with Icon Composer or Xcode 26; everything else runs on any system.

### 1. Install

```sh
git clone https://github.com/vapanpa/appforge-mcp.git
cd appforge-mcp
npm ci
npm run build
```

### 2. Add it to your AI client

**Claude Code** (available in every project):

```sh
claude mcp add appforge --scope user -- node "$(pwd)/dist/index.js"
```

**Claude Desktop** (Settings > Developer > Edit Config), and most other MCP clients:

```json
{
  "mcpServers": {
    "appforge": {
      "command": "node",
      "args": ["/absolute/path/to/appforge-mcp/dist/index.js"]
    }
  }
}
```

### 3. Add your key

1. In App Store Connect, open **Users and Access > Integrations > App Store Connect API** and create a key. Download the `.p8` file. Apple lets you download it once.
2. Tell your AI client: *"Add my App Store Connect key at ~/Downloads/AuthKey_XXXXXXXXXX.p8, key ID XXXXXXXXXX, and move it somewhere safe."* It calls `accounts_add` with `moveKey: true`, which moves the file to `~/.config/appforge/keys/`.
   - A **team key** also needs the issuer ID shown above the key list.
   - An **individual key** has no issuer ID. Leave it out.
   - Add your **vendor number** if you want sales and finance reports (Payments and Financial Reports, top left).
3. Ask it to run `auth_status`. It reports which parts of the API the key can reach.

> [!WARNING]
> Never paste the contents of a key into a conversation. The server only ever takes the path to the file.

### 4. Use it

Open your app's project and say what you want:

| You say | What happens |
|---|---|
| "Ship this to the App Store." | Checks, prepares and previews a submission |
| "Get this build to my friends: ada@example.com and bo@example.com." | Private TestFlight group, invitations by email |
| "Open a public TestFlight link, 200 testers at most." | External group, beta review, public link |
| "Apple rejected the app. Here is their message: ..." | Facts for the reply, refreshed notes, resubmission |
| "Is anything stuck in review?" | State of every app, version and build |
| "How many downloads yesterday?" | Sales report with totals |

## How shipping works

```mermaid
flowchart LR
    A([ship]) --> B[Read the project and<br>App Store Connect]
    B --> C[Fill in every draft<br>the profile allows]
    C --> D{Anything left?}
    D -- "a fact or decision" --> E[needs you]
    D -- "Apple would reject it" --> F[blocked]
    D -- "nothing" --> G[Preview of the<br>one live step]
    E --> A
    F --> A
    G --> H{You agree?}
    H -- yes --> I([Submitted])
```

`ship` returns three lists every time:

- **done**: what it filled in on this run
- **needs you**: facts only you know, or a decision between your value and Apple's
- **blocked**: what Apple would reject, such as a missing screenshot size

When the lists are empty, it returns a preview of the single step that goes live and a one-time confirm value. Calling `ship` again is always safe: it picks up where the last run stopped.

## What it covers

| Area | What you get |
|---|---|
| **Ship** | One call for the App Store, friends and family on TestFlight, or a public TestFlight link |
| **Release** | Readiness check, preparation, submission, release now, phased release, cancel |
| **App Review** | What is stuck and why, facts for a Resolution Center reply, review notes, resubmission, a 4,000-character plain-text check, attaching a screen recording or other file for the reviewer, sending custom product pages, product page tests and left-out items for review |
| **Purchases and Game Center** | In-app purchases, subscriptions and their groups, leaderboards and achievements: checked before a release and submitted with the version |
| **TestFlight** | Groups, testers, public links, "What to Test" notes, beta review |
| **Listing** | Text in every language, screenshots for a version, a custom product page or a product page test, builds, export compliance |
| **Reports** | Sales and finance reports with totals, customer reviews and replies |
| **Full API** | Search, describe and call any App Store Connect operation, and send a file to any that takes one |
| **Icons** | Create Apple `.icon` files (Liquid Glass), preview them, install them into an Expo or Xcode project |

## The app profile

The first time you use appforge in a project, it drafts `appforge.json` in the project root from what it can find: the app config, `Info.plist`, the privacy manifest, the packages you use, and what App Store Connect already holds. An abridged example:

```json
{
  "version": 1,
  "bundleId": "com.example.wordgame",
  "name": "Word Game",
  "primaryLocale": "en-GB",
  "about": {
    "summary": "A daily word game. Players guess a hidden word in six tries.",
    "features": [{ "name": "Daily puzzle", "how": "Opens on launch. Type a word and press Enter." }]
  },
  "signIn": { "required": false },
  "aiServices": [
    {
      "name": "Anthropic (Claude)",
      "purpose": "Writes a hint for the daily word",
      "dataSent": "The letters guessed so far. No account or device details.",
      "dataTypes": ["Gameplay Content"]
    }
  ],
  "encryption": { "usesNonExemptEncryption": false, "reason": "Only standard HTTPS" },
  "release": "manual"
}
```

The profile holds facts, never secrets. Commit it.

Facts found by scanning are marked as detected until you confirm them. appforge shows each group once (AI services, other services, sign-in, encryption, age rating) and asks for a yes. **Unconfirmed facts are never written to Apple**, and a confirmation lapses the moment the facts behind it change.

## Safety

Every tool has one of four effect levels:

| Level | Examples | What happens |
|---|---|---|
| **Read** | status, lists, reports | Runs at once |
| **Local** | profile files, saved accounts, icon files | Runs at once. Removing an account or confirming facts asks first |
| **Draft** | review notes, version text, export compliance | Changes App Store Connect where nobody can see it yet. Runs at once and is reported |
| **Live** | submit, release, invite testers, reply to a review, upload | Returns a preview and a one-time confirm value. Nothing happens until the call is repeated with it |

A confirm value works once, for ten minutes, for exactly those arguments, and only while the preview still holds. If a newer build or a different state would change what happens, you are shown the new preview instead.

Other guarantees:

- **Your values are not overwritten.** A value in App Store Connect that differs from your profile is shown next to yours, and you choose which to keep.
- **A change is sent once.** If the connection drops before Apple answers, appforge says it does not know whether the change went through, instead of sending it again.
- **Keys stay out of conversations and repositories.** The server takes only a path, refuses a key inside a git repository, and strips keys, tokens and issuer IDs from everything it returns.
- **Uploads go only where Apple said.** HTTPS addresses returned by Apple's API, with private and local addresses refused and the connection pinned to the address that was checked.
- **No telemetry.** Nothing is sent anywhere except Apple's API and the upload addresses Apple returns.

Set `APPFORGE_READ_ONLY=1` to block every draft and live action:

```sh
claude mcp add appforge --scope user -e APPFORGE_READ_ONLY=1 -- node /absolute/path/to/appforge-mcp/dist/index.js
```

## What cannot be automated

Apple's API has no way to do these, so appforge prepares the text and you paste it:

- **Replies in the Resolution Center.** `review_reply_prepare` gives your AI client the facts and Apple's limits (4,000 characters, plain text). You paste the reply.
- **Screen recordings.** When Apple asks to see the app being used, you record it. `review_reply_prepare` says what to watch for (no typed passwords, no private contacts on screen), and `review_attachment_add` attaches the file to the App Review information of the version.
- **App Privacy answers.** `privacy_sheet` lays them out in the order of Apple's form. `ship` asks you to update them only when what your app collects has changed.
- **The app icon.** It always comes from the build. `icon_install` puts the `.icon` file in your project.
- **Promo codes for the app itself.** Apple's API has operations for offer codes on subscriptions and in-app purchases (reachable with `asc_call`), and none for the codes that give the app away. Those are made in App Store Connect.

## Configuration

### Environment variables

| Variable | Purpose |
|---|---|
| `APPFORGE_READ_ONLY` | Blocks every draft and live action. Any value turns it on except `0`, `false`, `no` or `off` |
| `APPFORGE_CONFIG_DIR` | Moves the private folder. Default `~/.config/appforge` |
| `ASC_ACCOUNT` | Pins the server to one saved account |
| `ASC_KEY_ID`, `ASC_PRIVATE_KEY_PATH` | Use a key without saving an account |
| `ASC_ISSUER_ID` | Team keys only |
| `ASC_VENDOR_NUMBER` | Sales and finance reports |

Several accounts can be saved. `accounts_use` switches between them.

### Where things are kept

| What | Where |
|---|---|
| Facts about the app, no secrets | `appforge.json` in the app's project. Commit it |
| Accounts, review contact, tester emails, demo passwords | `~/.config/appforge/config.json`, readable only by you |
| Keys | `~/.config/appforge/keys/` |
| What was last sent to Apple | `~/.config/appforge/state.json` |

### Demo account password

If reviewers need to sign in, the password is the one thing you type by hand, so it never passes through a conversation. Open `~/.config/appforge/config.json` and add:

```json
"demoPasswords": {
  "com.example.yourapp": "the-demo-password"
}
```

The username goes in `appforge.json` under `signIn.demoUsername`. Tool output never shows the password.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Every call fails with "Apple did not accept this key (401)" | The key ID or issuer ID does not belong to the key, the key was revoked, or the computer's clock is wrong |
| Only some calls fail with 401 | An individual key cannot reach every part of the API (provisioning, for example). `auth_status` shows which parts work |
| "There is no build yet" right after an upload | Apple is still processing it. `build_status` with `waitMinutes` waits for it |
| "What this would do has changed since the preview" | Something changed between the preview and your confirmation, such as a newer build. Read the new preview and confirm again |
| A report says there is none for that date | Apple publishes daily reports the next day, in Pacific Time. Reports also need a vendor number |
| A tool says it is blocked by read-only mode | `APPFORGE_READ_ONLY` is set in the client's configuration for this server |

## What has been verified

| | Against a real account | Against the spec-checking fake |
|---|---|---|
| Sign-in for team and individual keys | Yes (individual key) | Yes |
| Reading apps, versions, builds, review state, TestFlight, listings, customer reviews | Yes | Yes |
| Drafting a profile from a project | Yes | Yes |
| The full-API search, describe and call tools | Yes (reads) | Yes |
| Preparing and submitting a version, resubmitting after a rejection | Not yet | Yes |
| TestFlight groups, invitations, public links | Not yet | Yes |
| Screenshot and build uploads | Not yet | Yes |
| Reading Game Center items and what a submission holds | Yes | Yes |
| Uploads with `asc_upload` | Yes (a Game Center achievement image) | Yes |
| Screenshots for custom product pages and tests | Not yet | Yes |
| Attaching a file for the reviewer with `review_attachment_add` | Not yet | Yes |
| Putting Game Center items into a submission with `review_submit_items` | Yes, up to sending: Apple takes them without a version only once the app has an approved one | Yes |
| Submitting subscription groups, custom product pages and tests | Not yet | Yes |
| Sales and finance reports | Not yet | Yes |

The fake rejects any request that does not match Apple's OpenAPI description, so requests are well formed. What it cannot know is Apple's unwritten state rules, such as which fields a rejected version still accepts. Expect rough edges on first use of a write path, and please [report them](https://github.com/vapanpa/appforge-mcp/issues).

Known limits are tracked in [CHANGELOG.md](CHANGELOG.md).

## Tools

| Group | Tools |
|---|---|
| Ship | `ship` |
| Release | `release_check`, `release_prepare`, `release_submit`, `release_status`, `release_now`, `release_phased`, `release_cancel` |
| App Review | `review_status`, `review_reply_prepare`, `review_notes_set`, `review_attachment_add`, `review_resubmit`, `review_submit_items`, `text_check`, `privacy_sheet` |
| TestFlight | `testflight_status`, `testflight_private`, `testflight_public`, `testflight_add_testers`, `testflight_remove_testers`, `testflight_notes_set` |
| Listing | `apps_list`, `app_overview`, `listing_get`, `listing_set`, `compliance_set` |
| Screenshots and builds | `screenshots_upload`, `screenshots_list`, `build_upload`, `build_status` |
| Reports and reviews | `sales_report`, `finance_report`, `customer_reviews_list`, `customer_review_reply` |
| Profile | `profile_init`, `profile_check`, `profile_confirm`, `contact_set` |
| Accounts | `accounts_list`, `accounts_add`, `accounts_use`, `accounts_remove`, `auth_status` |
| Full API | `asc_search`, `asc_describe`, `asc_call`, `asc_upload` |
| Icons | `icon_create`, `icon_add_layer`, `icon_remove_layer`, `icon_read`, `icon_set_fill`, `icon_set_glass_effects`, `icon_set_appearances`, `icon_set_layer_position`, `icon_toggle_fx`, `icon_export_preview`, `icon_render_liquid_glass`, `icon_export_marketing`, `icon_install` |

## Development

```sh
npm ci
npm run typecheck
npm test            # the tests, then the secrets check
npm run build
```

Tests never touch Apple. They run against a fake that checks every request against Apple's published API description, so a call with a wrong field, filter or body fails the test.

```text
src/
  core/      keys, tokens, HTTP, safety policy, the tool wrapper, protected uploads
  api/       the catalog of Apple's operations and the checked call path
  jobs/      the tools: ship, release, review, TestFlight, listing, reports, accounts
  profile/   appforge.json: schema, project scan, review notes, privacy sheet
  icons/     Apple .icon files
catalog/     generated list of Apple's operations
spec/        Apple's OpenAPI description
test/        one file per area, plus the spec-checking fake in test/helpers
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the parts fit together and how to add a tool.

To refresh Apple's API description after Apple updates it:

```sh
npm run spec:download && npm run catalog
```

Run `npm run check:secrets` before any push. It scans every tracked file for keys, tokens and issuer-style IDs and fails if it finds one.

## Contributing

Bug reports, fixes and reports from real submissions are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

appforge handles signing keys for your developer account. If you find a way to leak a key, skip a confirmation or redirect an upload, please report it privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License and credits

[MIT](LICENSE).

Built from ideas and code in three MIT-licensed projects:

- [devinwang/app-store-connect-mcp](https://github.com/devinwang/app-store-connect-mcp): the account store, HTTP client and operation catalog
- [zelentsov-dev/asc-mcp](https://github.com/zelentsov-dev/asc-mcp): the safety and multi-account ideas
- [ethbak/icon-composer-mcp](https://github.com/ethbak/icon-composer-mcp): the icon tools

Their notices are kept in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES).

appforge is not affiliated with or endorsed by Apple. App Store, App Store Connect and TestFlight are trademarks of Apple Inc.
