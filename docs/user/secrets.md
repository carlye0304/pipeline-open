# Secrets

Keep credentials in 1Password or Bitwarden Secrets Manager instead of storing raw values in Pipeline, and let agents request one-off secrets in a private card instead of chat history.

> Note: **Settings → Secrets** is in preview and may not appear in every build. In-thread secret request cards from agents work everywhere.

## Connect 1Password

Install and sign in to the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **Pipeline server machine**. On headless or remote servers, use a [1Password service account](./secrets-1password-service-account.md) or [1Password Connect](./secrets-1password-connect.md) so `op` doesn't wait for desktop approval.

1. Open **Settings → Secrets → Add provider** (configured per environment).
2. Enter a name and the 1Password account shorthand, sign-in address (without `https://`), or ID from `op account list`.

## Connect Bitwarden Secrets Manager

Install the Bitwarden Secrets Manager CLI (`bws`) and configure your machine account on the **Pipeline server machine** so Pipeline can resolve keys without writing raw secrets into settings or chat transcripts:

1. Open **Settings → Secrets → Add provider** (configured per environment) and choose **Bitwarden Secrets Manager (BWS)**.
2. Enter a name and, optionally, a Bitwarden project ID (UUID) or custom CLI executable path (`bws` by default).

The standard CLI lets you use existing secrets. To create secrets in Bitwarden's US cloud from Pipeline, install `uv` alongside `bws` on the server and set the CLI executable path to the absolute path of [Pipeline's Bitwarden adapter](../../packages/secret-provider-bws/bin/pipeline-bws). Make the script executable and supply `BWS_ACCESS_TOKEN` to it through the server environment.

Seeing a project in Pipeline confirms read access. To create secrets, open the [machine account](https://bitwarden.com/help/machine-accounts/) in **Secrets Manager → Machine accounts** and check the **Projects** tab. The destination project must allow **Can read, write**. This lets every client using that account edit the project's secrets.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value or select a configured secret provider and paste a reference (for example, `op://vault/item/field` for 1Password or a Bitwarden secret key).

- Click the check button to verify a reference immediately.
- Pipeline reads secrets on demand (e.g. when starting a provider). If 1Password is locked, unlock it on the server and click **Refresh** in **Settings → Providers**.
- Removing a secret provider clears fields referencing it in Pipeline without touching the external vault.

## When an agent asks for a secret

When an agent calls `request_secret`, Pipeline displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat.

- If Bitwarden has exactly one key with the requested name, Pipeline selects it for you. Review the selection and click **Use secret**. You can also choose a different key.
- If the key is missing, choose a project, enter the value and click **Save and use**. This creates a record in the shared Bitwarden project. Pipeline won't overwrite an existing key.
- To use a one-off value, enter it in the private card and click **Save securely**. You can also **Decline** the request.
- Values never appear in conversation history. For Pipeline tools, the secret is passed directly without exposing it to the agent; for shell commands, the card tells you that the value is written to a private temporary file readable by the agent's commands for ~24 hours.

## When you paste API keys

On web and desktop, paste one key per line, on its own or as `NAME=value`. Recognized keys appear as chips. Other lines stay in the draft, so check them before sending. Detection covers common key formats, including OpenRouter, Anthropic, OpenAI and GitHub. It can miss unfamiliar formats and keys embedded in prose. Public variables such as `VITE_*` are skipped. Older servers paste everything as text.

- Select a chip to check the value, rename it or remove it. If two keys have the same name, rename one or choose **Replace existing** on the duplicate.
- Choose **Secure key** or **Secure all** to save each key in a private file on the server. The agent can read the files for about 24 hours. Review your message before sending. It includes the names and file references. To switch machines, remove those references from the draft and secure the keys again on the new machine.
- **Paste as is** puts the full key in your draft after confirmation. **Ctrl+Shift+V** (**Cmd+Shift+V** on macOS) skips detection entirely.
- If the agent is asking for a secret, pasting a single key fills an empty hidden field on that request. You still choose whether to save it.
- If a question requires a minimum number of selections, pasted keys stay in your thread draft. Review them after you answer the question.
