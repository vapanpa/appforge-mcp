## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## How it was checked

<!-- Which tests cover it. If you ran it against a real App Store Connect account, say what you ran and what Apple answered. -->

## Checklist

- [ ] A test failed before the change and passes after it
- [ ] `npm run typecheck` and `npm test` pass
- [ ] Every new call to Apple goes through `callOperation` or `listAll`
- [ ] A new or changed tool has the right effect level (read, local, draft or live), and a live tool has a preview
- [ ] The tool table in `README.md` and `CHANGELOG.md` are updated, if a tool was added, renamed or removed
- [ ] No key, key ID, issuer ID, token, email address or real bundle ID appears in the code, tests or this pull request
