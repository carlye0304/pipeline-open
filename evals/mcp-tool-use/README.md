# MCP tool use

Replays small fake threads on Claude and Codex models and checks how they use Pipeline's MCP tools: delegation, PR linking, previews, scheduling, and more. Each case reproduces a real mistake an agent made in Pipeline.

The model sees what it sees in Pipeline. A trimmed capture of a real harness turn supplies the harness prompt and native tools. Pipeline's instructions, tool descriptions, and schemas come from this checkout. A cheap model plays the shell, so nothing runs on your machine. The [pull request diff cases](#pull-request-diff-cases) are the exception: they run the agent's commands in a macOS sandbox.

## Run

```sh
cd evals
pnpm mcp-tool-use --case review-round-uses-thread-send --samples 1 --out runs/check
pnpm mcp-tool-use --model claude-opus-5-5 --out runs/opus
```

- `ANTHROPIC_API_KEY` in the repo root `.env` pays for Claude models and the Haiku shell simulator.
- `T3CODE_EVAL_ANTHROPIC_URL` (optional) sends those calls to another Messages API endpoint, such as a key-rotating proxy, instead of `https://api.anthropic.com/v1`. `ANTHROPIC_API_KEY` is then the proxy's key.
- Codex models (`gpt-*` in `MODELS` in `run.ts`) go through a CLIProxyAPI server, set up as the Codex model provider: `model_provider` in `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) when it names a `[model_providers.<name>]` table, otherwise `[model_providers.vibeproxy]`. Set `T3CODE_EVAL_MODEL_PROVIDER=<name>` to use another table, such as `vibeproxy` when your everyday `model_provider` is a different custom provider. That table needs `base_url` (the proxy's OpenAI-compatible URL, such as `http://localhost:8317/v1`) and a key in `experimental_bearer_token` or the variable named by `env_key`. Keep the proxy under about 12 samples in flight across all runs.
- `--shell-model` picks the model that plays the shell: `claude-haiku-5-5` by default, or `gpt-6.1-terra` / `gpt-6-luna` through the same proxy, so Codex runs need no Anthropic key. Prefer Terra: Luna often contradicts the case's world (it calls named checkouts missing or files empty). Compare runs only when they used the same shell model.
- Flags: `--case <ids>`, `--cases <file.ndjson>`, `--samples <n>` (default 2, and a 3rd when the first 2 disagree), `--concurrency <n>` (samples in flight, default 8), `--max-steps <n>`, `--effort <level>`, `--dry-run` (prints request bodies, no model calls), and `--context` (prints the size of Pipeline's text and schemas, no key needed).
- `--baseline <results.jsonl> --stop-on-regression` stops as soon as a case that passed every baseline sample fails. Use it to test one copy change against a baseline run.
- A rate limit or overload (429, 529 or another 5xx) is retried with backoff for up to about 4 minutes. A sample that still fails gets an `error` in `results.jsonl`, is left out of every pass rate, and is listed in the summary; the tokens it spent still count toward the cost.

## Add a case

Cases are JSON lines in `cases/`, one file per area. The case schema in `run.ts` (`McpToolUseCase`) documents every field.

- `kind`: `bad` reproduces a mistake, `guard` protects correct behavior, `control` is ordinary work.
- `experience`: the real mistake, in a sentence. `source`: where it happened.
- `setup`: the fake thread, its `world` (repo, branch, files, PRs, pages), `priorTurns`, and `mocks` for tool results. With `world.backgroundTasks`, `t3_background_wait` answers from Pipeline's own handler and ThreadManagementService, so its result and errors are the checkout's; a prior wait with `"result": "default"` gets that result too.
- `setup.role`: `outside-client` is a harness that runs outside Pipeline and connects over MCP. It gets none of Pipeline's instructions and only the tools Pipeline offers such clients.
- `setup.world.cwd` and `setup.world.files`: set both when the case turns on which project the thread is in. The template's working directory is a worktree named `t3code`, which models read as Pipeline's own source, and the shell simulator sees the task and makes up files that fit it.
- `setup.priorTurns[].toolCalls[].resultFile`: load a repository-relative file as the tool result instead of copying its contents into the case. An empty `prompt` resumes a top-level thread after its last prior tool result without adding a user message. Side-chat and subagent setups require a nonempty prompt.
- `expect`: the checks, such as `calls`, `callsMustNot`, `maxCalls`, `order`, `shellMust`, `textMust`, `finalTextMust` (the last text, once the turn ended), and `linked`. A call's `args` match partially: `~text` is a case-insensitive substring, `re:` a case-sensitive regex, `"<=N"` / `">=N"` bound a number, `null` matches a missing key, and keys may be dotted paths. For `calls` and `callsMustNot`, `argsAnyOf` accepts any one of its partial argument objects, in addition to `args`. Only `calls` supports `success: true`, which requires a recorded successful result. `distinctCalls` supports only `tool` and `args`. `everyCall` lists `args` that every call of a tool must match, not only one. `sameArgs` names an argument every call of a tool must send with the same value, such as a retry's `clientRequestId`. Device cases also use `device` to check managed device rules (configured under **Settings → Devices**), and secrets cases use `secret`.

Check that the case builds with `--dry-run --case <id>`. Then run it on the text before your fix, where it must fail, and on the text after, where it must pass.

## Pull request diff cases

`cases/pull-request-diffs.ndjson` checks that an agent finds what matters in a PR's diff through `pull_request_read`, without paying for the whole patch. Compare designs with `--diff-design`: `current` is this checkout's, `inline` returns the whole patch, `files` only the changed files, and `file` always saves the patch to a file.

```sh
pnpm mcp-tool-use --model gpt-6.3-astra --cases mcp-tool-use/cases/pull-request-diffs.ndjson --diff-design inline --out runs/diff-inline
```

- `world.pullRequestMachine` runs the agent's commands for real in a macOS `sandbox-exec` sandbox (denying network, host env, home dir, and writes outside the sample's temp folder) on throwaway git repositories built from `pull-request-diffs.ts`.
- Output is cut as each harness cuts it (Codex keeps the first and last 5,000 tokens of a cell; Claude Code saves an MCP result over 25,000 tokens as one line of JSON).
- `gh` answers only reads of these PRs. A sample that ran anything else is an error, not a pass or a fail; its row lists the commands under `unanswered`.

## Where Pipeline's text lives

- `packages/provider-core/src/server/runtimeInstructions.ts`
- `packages/provider-core/src/server/orchestrationInstructions.ts`
- `apps/server/src/provider/CodexDeveloperInstructions.ts`
- `apps/server/src/mcp/toolkits/*/tools.ts` (tool descriptions)
- `packages/contracts/src/*Mcp.ts` (parameter descriptions and result text)

## Templates

`templates/` holds one trimmed capture per harness. Refresh them when a harness changes its prompt or native tools:

1. Capture one Pipeline turn through CLIProxyAPI, with Pipeline's MCP server connected.
2. From `evals/`, run `pnpm mcp-tool-use:trim-capture <claude|codex> <capture.json> mcp-tool-use/templates/<claude|codex>.json.gz`. It keeps only what `run.ts` reads, and removes user instructions, the user's own skills and agents, account ids, and home paths.
3. Read the output for user data before you commit it: `zcat <file> | less`.
4. Run the full eval on the old and new templates, and compare.
