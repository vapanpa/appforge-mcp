# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- `asc_upload`: sends a file to anything in App Store Connect that takes one: review screenshots and images for in-app purchases and subscriptions, Game Center images, asset library images and videos, app previews, in-app event media. The steps are read from Apple's API description, so new file-taking resources work without a new tool.

- `screenshots_upload` and `screenshots_list` take `customPage` or `treatment` in place of a version, for a custom product page or a treatment of a product page test.
- Game Center in the release flow: `release_check` lists the leaderboards, achievements, sets, activities and challenges that have never been sent to App Review, `release_submit` and `ship` put them into the submission with the version (`skipGameCenter` leaves them out), and `app_overview` shows each item's state. A version with Game Center switched off while items are waiting is pointed out.
- A subscription's group goes into the submission with it when the group has a version App Review has not seen.
- `review_submit_items`: sends things to App Review that are not an app version (custom product pages, product page tests, Game Center items, purchases), as one submission. It refuses while an unsent submission holds an app version. Apple takes such a submission only once the app has an approved version, so it refuses before that and says what to do; items left in an unsent submission are picked up and sent by the next run.
- `release_status` and `review_status` point out Game Center items that were never sent to App Review when no version is being prepared that would take them along.
- `review_attachment_add`: attaches a file, such as a screen recording Apple asked for, to the App Review information of the version that is open for editing.
- `review_reply_prepare` notices when Apple's message asks for a recording and says how to make and deliver one.

### Changed

- A review screenshot for an in-app purchase or subscription is a draft-level write: it runs without a confirm, like the other review information.

### Fixed

- `screenshots_list` with a named version no longer refuses a version that is live or in review.

### Known limits

- Written from Apple's API description and not yet run against live Apple: screenshots for custom product pages and tests, sending a submission with `review_submit_items` (adding Game Center items to one has run), and Game Center items and subscription groups as part of a version's submission. `asc_upload` has run for a Game Center achievement image. Whether Apple accepts each kind of item in one submission with the others is the most likely thing to need a fix; `skipGameCenter` and `skipPurchases` submit the version without them.
- In-app events are not found by `review_submit_items`.
- `review_attachment_add` has not run against live Apple, and it does not check the file type or size: what Apple refuses comes back as Apple's message.

## 0.1.0 - 2026-12-02

First version. 58 tools.

### Added

- `ship`: one call that checks, prepares and previews a release for the App Store, a private TestFlight group or a public TestFlight link.
- Release tools: readiness check, preparation, submission, status, release now, phased release, cancel.
- App Review tools: status, facts for a Resolution Center reply, review notes, resubmission, text check, App Privacy sheet.
- TestFlight tools: status, private and public testing, adding and removing testers, "What to Test" notes.
- Listing, screenshot upload, build upload and build status tools.
- Sales and finance reports with totals; customer review list and reply.
- The app profile (`appforge.json`): drafted from the project and App Store Connect, confirmed by group, reused for every release.
- Search, describe and call for every App Store Connect operation, checked against Apple's API description.
- Icon tools for Apple `.icon` files, and `icon_install` for Expo and Xcode projects.
- Team and individual API keys, several accounts, read-only mode.
- Safety: four effect levels, previews and one-time confirmations for live actions, confirmations tied to the preview shown, changes never sent twice, protected uploads, redaction.

### Known limits

- No action that changes App Store Connect has been run against live Apple yet. These were written from Apple's API description and are the most likely to need a fix:
  - resubmitting a rejected version
  - in-app purchases and subscriptions as part of a submission (`skipPurchases` submits the version alone)
  - build upload and the table of screenshot sizes
  - sales report row types
- A confirmation is not tied to the account. Switching accounts between a preview and its confirmation runs the action on the new account.
- A dropped connection during one part of an upload is not retried, and a failed build upload does not report the record it left behind.
- A TestFlight group with more than 1,000 testers is only partly read.
- `release_cancel` acts on the first open submission.
- Changing an export compliance answer that a build already has may be refused by Apple.
- A malformed account entry in the private config gives an unhelpful error.
