# Secrets

Keep credentials in 1Password or Bitwarden Secrets Manager instead of storing raw values in Pipeline, and let agents request one-off secrets in a private card instead of chat history.

## Connect 1Password

Install and sign in to the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **Pipeline server machine**. On headless or remote servers, use a [1Password service account](./secrets-1password-service-account.md) or [1Password Connect](./secrets-1password-connect.md) so `op` doesn't wait for desktop approval.

1. Open **Settings → Secrets → Add provider** (configured per environment).
2. Enter a name and the 1Password account shorthand, sign-in address (without `https://`), or ID from `op account list`.

## Connect Bitwarden Secrets Manager (BWS)

Pipeline includes a blind-proxy integration for [Bitwarden Secrets Manager](https://bitwarden.com/help/secrets-manager-cli/) (`bws`) so key metadata is searchable without exposing secret plaintext to clients or prompts:

1. Install the `bws` CLI on the Pipeline server and set `BWS_ACCESS_TOKEN` in the server process environment for a machine account scoped to the target project.
2. Open **Settings → Secrets → Add provider** and choose **Bitwarden Secrets Manager (BWS)** (optionally setting the project UUID and CLI path).
3. In secret settings, **Add a secret**, or in-thread secret requests, search keys and notes to attach a `bws://KEY_NAME` reference. If a key is missing, create it in Bitwarden and choose **Verify in BWS**.
4. For server-side authenticated HTTP calls from full-access local agents (`bws_list_secret_keys` and `bws_http_request`), configure `PIPELINE_BWS_ALLOWED_ORIGINS` as a comma-separated list of exact trusted HTTPS origins and use `{{SECRET:KEY_NAME}}` placeholders; Pipeline substitutes and masks resolved values server-side.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value, select your 1Password provider for `op://vault/item/field` references, or select Bitwarden Secrets Manager for `bws://KEY_NAME` references.

- Click the check button to verify a reference immediately.
- Pipeline reads secrets on demand (e.g. when starting a provider). If 1Password is locked, unlock it on the server and click **Refresh** in **Settings → Providers**.
- Removing a secret provider clears fields referencing it in Pipeline without touching 1Password or Bitwarden.

## When an agent asks for a secret

When an agent calls `request_secret`, Pipeline displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat.

- Enter a value (or pick a 1Password / Bitwarden reference if configured and permitted) and click **Save securely**, or **Decline**.
- Values never appear in conversation history. For built-in tools, the secret is passed directly without exposing it to the agent; for shell commands, the card tells you that the value is written to a private temporary file readable by the agent's commands for ~24 hours.

## When you paste API keys

On web and desktop, paste one key per line, on its own or as `NAME=value`. Recognized keys appear as chips. Other lines stay in the draft, so check them before sending. Detection covers common key formats, including OpenRouter, Anthropic, OpenAI and GitHub. It can miss unfamiliar formats and keys embedded in prose. Public variables such as `VITE_*` are skipped. Older servers paste everything as text.

- Select a chip to check the value, rename it or remove it. If two keys have the same name, rename one or choose **Replace existing** on the duplicate.
- Choose **Secure key** or **Secure all** to save each key in a private file on the server. The agent can read the files for about 24 hours. Review your message before sending. It includes the names and file references. To switch machines, remove those references from the draft and secure the keys again on the new machine.
- **Paste as is** puts the full key in your draft after confirmation. **Ctrl+Shift+V** (**Cmd+Shift+V** on macOS) skips detection entirely.
- If the agent is asking for a secret, pasting a single key fills an empty hidden field on that request. You still choose whether to save it.
- If a question requires a minimum number of selections, pasted keys stay in your thread draft. Review them after you answer the question.
