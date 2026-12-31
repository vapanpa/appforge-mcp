# Security policy

appforge handles the signing keys of an Apple developer account and can submit, release and invite on its owner's behalf. Security reports are taken seriously.

## Supported versions

Fixes are made on the latest release and on `main`. There are no long-term support branches.

## Reporting a problem

**Please do not open a public issue.**

Use GitHub's private reporting: open the [Security tab](https://github.com/vapanpa/appforge-mcp/security/advisories/new) of this repository and choose "Report a vulnerability". Include:

- what an attacker could do
- the steps or input that show it
- the commit or version you tested

Never include a real key, key ID, issuer ID or token in a report. A made-up key shows the problem just as well.

This project is maintained by volunteers. You will get an answer as soon as a maintainer has read the report, and credit in the release notes unless you prefer otherwise.

## What counts

- A key, token, issuer ID or demo password reaching tool output, logs, a file inside a repository, or any network destination
- A live action (submit, release, invite, public reply, upload) running without its preview and confirmation, or a confirmation being reused, forged or applied to different arguments
- Read-only mode letting a change through
- An upload or request going to an address that Apple's API did not return, or to a private or local address
- Text from App Store Connect (a customer review, a rejection message) causing the server itself to take an action

## What does not

- An AI client that ignores the server's previews and instructions. Report that to the client's maintainers. If the server could reasonably prevent it, we still want to hear about it.
- Problems that need an attacker who can already read your home folder
- Apple's own API behaviour

## How keys are handled

- The server takes the path of a `.p8` file, never its contents
- Keys are kept in `~/.config/appforge/keys/` with owner-only permissions, and a key inside a git repository is refused
- Tokens live for 15 minutes and are kept in memory only
- Everything returned to the client passes through redaction
- `npm run check:secrets` scans every tracked file and runs as part of `npm test`
