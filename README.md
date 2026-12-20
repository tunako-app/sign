<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="Tunako Sign" src=".github/assets/logo.svg" height="48">
  </picture>
</p>

**Electronic signature of documents.** Tunako Sign is one of the sixteen apps of [Tunako](https://tunako-app.github.io/landing/), a suite of business apps with one account, one look, and links between the apps instead of copies, made by the team behind [Invoicerr](https://invoicerr.app).

## What works now

- Drafts from a Drive file (a PDF, or an Office file converted by Docs), the Drive version frozen with a lock, signers in steps (sequential, parallel, stepped), reviewers and copy recipients, fields placed on the pages, message, deadline, reminders.
- Signing by a colleague (passkey step-up through ID) and by an outside person (unique link, one-time code by mail or SMS, drawn, typed or imported mark, five languages).
- Reminders, expiry, cancellation, replacing a signer, refusal with a reason (a task for the sender), ceilings per amount.
- The result: one PAdES signature (pyHanko, in `sealer/`) with the organization certificate (self-signed when none), optional RFC 3161 time stamp, the signed PDF and a proof (PDF and JSON) in Drive, locked, mailed to everybody.
- Events through the outbox, the card, the To do list, search, an administration screen, an export as a ZIP.

Not yet: templates and mass sending, prefilled fields, annexes, internal pre-validation, delegation, the verification page, brand and domain, per document type level, API keys and webhooks (V2 in the contract); advanced and qualified levels need a trust provider.

## Run it

You need Node 22.22+ or 24.15+, Python 3.13, and the platform stack running (`npm run stack:services && npm run seed` in [tunako-app/platform](https://github.com/tunako-app/platform): PostgreSQL :5132, NATS :5122, OpenFGA :5180).

```bash
python3 -m venv sealer/.venv && sealer/.venv/bin/pip install -r sealer/requirements.txt
npm install && npm run dev:env     # .env.dev: random secrets, gitignored
npm run dev:sealer                 # the signing sidecar on 127.0.0.1:5150 (or: docker compose -f compose.dev.yaml up -d --build)
npm run build && npm start         # :5115
npm test                           # needs the stack and the sealer
npm run shots                      # browser walk with fakes: screenshots of every main screen
```

The sealer is a child process in development and its own small image in production (`sealer/Dockerfile`): it is stateless and Python, while Sign stays one Node image.

## Environment

| Variable | Default | What it is |
| --- | --- | --- |
| `TUNAKO_ORG`, `NATS_URL`, `OPENFGA_URL`, `OIDC_ISSUER`, `APP_URL_<APP>`, `DATABASE_URL` | as in the platform | the shared services and the other apps |
| `SIGN_SECRET_KEY` | required | 32 random bytes in base64: encrypts signing links, the seal and the SMS key |
| `SIGN_SERVICE_TOKEN` | none | token of Sign's ID service account (`drive:act-as`, `mail:sender`, Tasks): without it Sign cannot write to Drive for external signers or send mail |
| `SEALER_URL`, `SEALER_TOKEN` | `http://127.0.0.1:5150`, none | the sealer and its shared secret |
| `SIGN_SEAL_P12_FILE`, `SIGN_SEAL_PASSPHRASE` | none | the organization seal until Vault exists; otherwise Sign makes a self-signed one |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `SMTP_FROM` | none | plain SMTP, used when Mail is off |
| `SIGN_JOBS` | on | `off` stops the minute timer (tests) |

## Image

Pushing a tag `v*` (for example `git tag v2026.12.1 && git push origin v2026.12.1`) runs `.github/workflows/release.yml`,
which publishes `ghcr.io/tunako-app/sign:<version>` and `:latest` for `linux/amd64` and `linux/arm64`, with a provenance
attestation. The image listens on port 5115.
The signing sidecar (`sealer/`) is published the same way as `ghcr.io/tunako-app/sign-sealer`.


## How it fits in the suite

- One account for every app, through [Tunako ID](https://github.com/tunako-app/id).
- One look, from the [Tunako brand](https://github.com/tunako-app/brand): the same type, colours and components in every app.
- Links instead of copies: what Sign shares with another app is a link to the original, not a duplicate.

## The mark

<img src=".github/assets/mark.svg" width="64" height="64" alt="">

The signature line under the document. Every Tunako app cuts the same rounded plane along the same two faults, and the piece that says what the app does takes its family colour, here the Run family. The logos come from the [brand repository](https://github.com/tunako-app/brand).

## The sixteen apps

| | App | What it is |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/tunako-app/chat/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Chat](https://github.com/tunako-app/chat) | Team chat and video calls. |
| <img src="https://raw.githubusercontent.com/tunako-app/mail/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Mail](https://github.com/tunako-app/mail) | Mail, calendars, contacts and booking pages. |
| <img src="https://raw.githubusercontent.com/tunako-app/crm/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako CRM](https://github.com/tunako-app/crm) | Client accounts, contacts and the sales pipeline. |
| <img src="https://raw.githubusercontent.com/tunako-app/ai/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako AI](https://github.com/tunako-app/ai) | One AI chat for the whole company. |
| <img src="https://raw.githubusercontent.com/tunako-app/docs/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Docs](https://github.com/tunako-app/docs) | Documents, spreadsheets and presentations. |
| <img src="https://raw.githubusercontent.com/tunako-app/notes/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Notes](https://github.com/tunako-app/notes) | Collaborative pages, wiki and notes. |
| <img src="https://raw.githubusercontent.com/tunako-app/drive/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Drive](https://github.com/tunako-app/drive) | File storage, sharing and archiving. |
| <img src="https://raw.githubusercontent.com/tunako-app/tasks/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Tasks](https://github.com/tunako-app/tasks) | Tasks and projects. |
| <img src="https://raw.githubusercontent.com/tunako-app/forms/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Forms](https://github.com/tunako-app/forms) | Internal and public forms and surveys. |
| <img src="https://raw.githubusercontent.com/tunako-app/home/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Home](https://github.com/tunako-app/home) | The start page that links every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/expenses/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Expenses](https://github.com/tunako-app/expenses) | Expense reports. |
| <img src="https://raw.githubusercontent.com/tunako-app/people/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako People](https://github.com/tunako-app/people) | Simple HR. |
| <img src="https://raw.githubusercontent.com/tunako-app/vault/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Vault](https://github.com/tunako-app/vault) | A password manager for teams. |
| <img src="https://raw.githubusercontent.com/tunako-app/id/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako ID](https://github.com/tunako-app/id) | One account for every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/devices/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Devices](https://github.com/tunako-app/devices) | Company computers, set up and signed in with Tunako ID. |
| <img src="https://raw.githubusercontent.com/tunako-app/sign/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Sign](https://github.com/tunako-app/sign) | Electronic signature of documents. |

## Licence

AGPL-3.0, see `LICENSE`. The Tunako name and logos are not licensed for reuse.
