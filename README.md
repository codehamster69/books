# Ledra

Free-forever, offline, private-by-default accounting software for Indian
businesses. It is a fork of [Frappe Books](https://github.com/frappe/books)
(AGPL-3.0). See [NOTICE](./NOTICE) for attribution.

- No accounts, no subscriptions, no paywalled features.
- Works fully offline. Your data stays in a local SQLite file (`.books.db`).
- No telemetry and no error reporting unless a build is explicitly configured
  with opt-in URLs (see `main/contactMothership.ts`). Official builds have none.

Docs and wiki: https://github.com/codehamster69/books/wiki

## Building from source

Requires **Node.js 24.23.0** and Yarn Classic 1.22.22. The Node version is
recorded in `.nvmrc`; Corepack activates the pinned Yarn version in CI.

```bash
nvm use              # reads .nvmrc (or install Node 24.23.0 any other way)
yarn                 # install dependencies
yarn dev             # run in development mode
yarn build --nosign  # build and package for your platform without code signing
```

To only compile the sources without packaging (used by the UI test):

```bash
node build/scripts/build.mjs --nosign --nopackage
```

## Tests

```bash
yarn test                      # unit tests (bash scripts/test.sh)
yarn lint                      # eslint
node uitest/index.mjs          # UI smoke test, needs a prior --nopackage build
                               # (use `xvfb-run -a` on a headless Linux box)
```

Unit tests run inside Electron's Node so that native modules such as
`better-sqlite3` match; `scripts/runner.sh` takes care of that.

## License

AGPL-3.0-only. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
