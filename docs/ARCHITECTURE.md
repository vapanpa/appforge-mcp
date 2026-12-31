# Architecture

This is the map for people changing appforge. For what it does and how to use it, see the [README](../README.md).

## The idea

Apple's API has about 1,300 operations. Shipping an app takes a few dozen of them in the right order, with the right values, in a state Apple accepts. appforge is built in three layers so that the order and the values live in code, not in a prompt:

```text
  jobs       ship, release, review, TestFlight, listing, reports      what people ask for
    |
  api        callOperation / listAll, checked against the catalog     every request to Apple
    |
  core       keys, tokens, HTTP, safety policy, uploads, redaction    how it is sent
```

The **profile** sits beside them. It is where the values come from.

## Layout

| Path | What lives there |
|---|---|
| `src/index.ts` | Starts the stdio server |
| `src/server.ts` | The MCP server and the instructions sent to the client |
| `src/tools.ts` | The list of every tool |
| `src/core/` | Accounts and private config, token signing, the HTTP client, the safety policy, the tool wrapper, redaction, protected uploads |
| `src/api/` | The operation catalog, the checked call path, and the `asc_search`, `asc_describe`, `asc_call` and `asc_upload` tools |
| `src/jobs/` | One file per area of work. Each exports an array of tools |
| `src/profile/` | The `appforge.json` schema, the project scan, gaps, review notes, the App Privacy sheet, the text check |
| `src/icons/` | Apple `.icon` files |
| `catalog/` | `catalog.generated.json`, built from the spec by `npm run catalog` |
| `spec/` | Apple's OpenAPI description, fetched by `npm run spec:download` |
| `test/helpers/` | The spec-checking fake and the in-memory App Store Connect |

## A request, end to end

1. The client calls a tool. `defineTool` in `src/core/tool.ts` validates the arguments and applies the safety policy.
2. The handler calls `callOperation(deps, 'operation_name', { pathParams, query, body })`.
3. `src/api/op.ts` looks the operation up in the catalog. An unknown operation or a missing path parameter is refused before anything is sent.
4. `src/core/http.ts` signs a token for the active account and sends the request.
5. The result passes through redaction on its way back to the client.

Nothing outside `src/core/http.ts` and `src/core/upload/` opens a network connection.

## Safety policy

`src/core/policy.ts` defines four effect levels. Every tool declares one.

| Effect | Meaning | Behaviour |
|---|---|---|
| `read` | Only looks | Runs |
| `local` | Changes files on this computer, never App Store Connect | Runs. With `confirmFirst` it previews first |
| `draft` | Changes App Store Connect where it is not live and reaches nobody | Runs, and reports what it did. Blocked in read-only mode |
| `live` | Changes a live app or reaches other people | Preview, then confirm. Blocked in read-only mode |

A live tool must define `preview`. The first call returns the preview and a confirm value. The value is tied to the tool, the exact arguments and a hash of the preview. On the second call the preview is computed again: if it differs, nothing is done and the new preview is returned.

`asc_call` gets its effect from the operation: GET is `read`, DELETE is `live`, and other writes are `live` unless the operation is in the short `DRAFT_OPERATIONS` list.

Rules that hold everywhere:

- A request that changes something is never sent twice. Only reads are retried after a dropped connection or a 502, 503 or 504. A 429 is retried for any method, because Apple did not act on it.
- An unconfirmed profile fact is never written to Apple.
- A value in App Store Connect that differs from the profile is never overwritten without the caller choosing (`adopt` or `overwrite`).
- A failure halfway through reports what was already done.

## The profile

`appforge.json` holds facts about one app. `src/profile/schema.ts` is the source of truth for its shape.

- `scan.ts` reads the project (app config, `Info.plist`, privacy manifest, known SDKs) and drafts the facts.
- Each group of facts (AI services, other services, sign-in, encryption, age rating) is confirmed by storing a fingerprint of its content. Change the facts and the confirmation no longer matches.
- `notes.ts` assembles the App Review notes from confirmed facts in a fixed layout. `text.ts` enforces Apple's limits (4,000 characters, plain text).
- Secrets and personal details (review contact, tester emails, demo passwords) are kept in the private config, never in the profile.

## How the release engine works

`src/jobs/release-core.ts` reads the whole state of an app, then builds a plan:

- **fixes**: draft-level changes it may make now
- **needs**: facts or decisions only the developer has. Some hold the submission back
- **blocked**: things Apple would reject

What goes to App Review beside the version is found by `src/jobs/extras.ts`: purchases that are ready, the versions of their subscription groups, and Game Center items that were never submitted. `src/jobs/submission.ts` builds the review submission for `release_submit` and for `review_submit_items`, which sends the same kinds of item without a version.

With `apply`, it runs the fixes and plans again, for a few rounds, because one fix can make another possible (a new version has to exist before its age rating can be answered). `ship`, `release_check` and `release_prepare` are views of the same engine. The TestFlight engine in `src/jobs/testflight.ts` follows the same shape.

## Files

Apple takes every file the same way: a create call reserves it with its name and size and returns where to send the bytes, the bytes go there, and an update call commits it. `src/api/upload.ts` reads those three operations from the catalog for whatever resource it is given, so `asc_upload` covers every file-taking resource without a list of them. `screenshots_upload` and `build_upload` are the same steps with more around them.

## Adding a tool

1. Write the test in `test/`, against the fake world. Watch it fail.
2. Define the tool in the right file under `src/jobs/`:

   ```ts
   defineTool({
     name: 'thing_do',
     description: 'What it does, in words an AI client can act on.',
     effect: 'live',
     input: z.object({ app: z.string().describe('Bundle ID, app name or numeric app ID') }),
     preview: async (args, deps) => ({ does: ['...'] }),
     handler: async (args, deps) => { /* callOperation(...) */ },
   });
   ```

3. Add it to that file's exported array. `src/tools.ts` picks it up.
4. Add it to the tool table in `README.md` and to `CHANGELOG.md`.

To find the operation you need:

```sh
node --import tsx scripts/ops.ts search "beta groups"
node --import tsx scripts/ops.ts describe beta_groups_create_instance
```

## Testing approach

`test/helpers/spec-fake.ts` validates every request against Apple's OpenAPI description: the path, the query parameters, and the body against its schema. Anything wrong is recorded in `fake.problems`, which tests expect to be empty. `test/helpers/world.ts` adds state on top: apps, versions, builds, submissions, groups and testers, with the state rules we know Apple applies.

What this cannot catch is a rule Apple applies and its description does not state. When one is found against a real account, add it to the fake world first, so the test fails for the right reason, then fix the code.
