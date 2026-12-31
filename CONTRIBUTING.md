# Contributing

Thank you for helping. appforge acts on people's developer accounts, so the bar for a change is that it is tested, small enough to review, and cannot do something live by surprise.

## The most useful contributions

- **Reports from real submissions.** The tests check every request against Apple's API description, but only Apple knows its own state rules. If a write path worked or failed for you against App Store Connect, open an issue with the tool, the state of the app and what Apple answered.
- **Fixes with a failing test.**
- **New checks** for things App Review rejects and the release check does not yet catch.

For anything larger than a fix, open an issue first so the approach can be agreed before you write it.

## Setup

```sh
git clone https://github.com/vapanpa/appforge-mcp.git
cd appforge-mcp
npm ci
npm test
```

You do not need an Apple developer account or a key to work on appforge. The tests never touch Apple.

## Rules for a change

1. **Write the test first and watch it fail.** A test that passes the first time it runs has not shown that it can catch the bug.
2. **Every call to Apple goes through `callOperation` or `listAll`** in `src/api/op.ts`. They check the operation, its parameters and its body against the catalog. Do not call `fetch` or build a URL by hand.
3. **Give every tool the right effect level.** `read`, `local`, `draft` or `live`, as described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). If other people could see or receive the result, it is `live` and needs a `preview`.
4. **Never write an unconfirmed fact to Apple, and never overwrite a value that differs** without the developer choosing.
5. **Say what happened when something fails halfway.** List what was already done, so the next run can continue.
6. **Keep secrets out.** No key, key ID, issuer ID, token, real email address or real bundle ID in code, tests, fixtures or commit messages. Use `com.example.*` and `example.com`. `npm test` runs a scan and fails if it finds one.
7. **No new places to send data.** The server talks to Apple's API hosts and the upload addresses Apple returns, and nothing else. No telemetry, no update checks, no install scripts.
8. **Think twice before adding a dependency.** There are three at runtime. Dependencies are pinned to exact versions.

## Tests

```sh
npm test                               # everything, then the secrets scan
npx vitest run test/release.test.ts    # one file
npx vitest test/release.test.ts        # watch mode
```

Tests run against `test/helpers/spec-fake.ts`, which validates each request against Apple's OpenAPI description, and `test/helpers/world.ts`, a small in-memory App Store Connect. Every test that calls the fake should end by checking that `fake.problems` is empty.

If the behaviour you need is missing from the fake world, add it there, and make it as strict as Apple is. A fake that accepts more than Apple does hides bugs.

## Style

- TypeScript with strict settings. `npm run typecheck` must pass.
- Messages a person will read are plain sentences that say what happened and what to do next.
- Comments explain why, not what.

## Pull requests

- Keep each pull request to one change.
- Fill in the template, including how you checked it.
- Add a line to `CHANGELOG.md` under "Unreleased".
- If you add, rename or remove a tool, update the tool table in `README.md`. A test checks that the table matches the code.

CI runs the type check, the build and the tests on Linux and macOS.

## Releases (maintainers)

1. Move the "Unreleased" entries in `CHANGELOG.md` under a new version and date.
2. Set the same version in `package.json` and run `npm install --package-lock-only`.
3. Run `npm test` and `npm run build`.
4. Commit, tag `vX.Y.Z` and push the tag.
5. Create a GitHub release from the tag with the changelog entries.

Versions follow [Semantic Versioning](https://semver.org/). Renaming or removing a tool, or changing what a tool does without a confirmation, is a breaking change.

## Refreshing Apple's API description

```sh
npm run spec:download && npm run catalog
npm test
```

Commit the spec and the generated catalog together, in a pull request of their own.
