# Codex CLI Subscription Router

A local, quota-aware launcher for using multiple ChatGPT subscriptions with the official Codex CLI.

The router keeps each account in an isolated `CODEX_HOME`, reads usage through the official Codex `app-server` protocol, and selects an account before each Codex launch. You can use automatic routing, pin a default account manually, or override the account for one run.

> [!WARNING]
> This is an unofficial project. It is not affiliated with or supported by OpenAI. Review the source and make sure your use complies with the terms that apply to every connected subscription.

## Features

- Displays remaining short-window and weekly quota percentages.
- Refreshing terminal dashboard.
- Automatic quota-aware account selection.
- Manual mode and one-run account overrides.
- Isolated credentials and session history for every account.
- Sticky `resume` and `fork` routing when a session UUID is provided.
- Configurable quota reserve for automatic routing.
- JSON status output for scripts and integrations.

## Requirements

- Node.js 22 or newer
- The official `codex` CLI installed and available in `PATH`
- One or more ChatGPT accounts with Codex access

Check the installed versions:

```sh
node --version
codex --version
```

## Install

Clone the repository and link both `codex-router` and `csr` globally:

```sh
git clone https://github.com/byigitt/codex-cli-sub-router.git
cd codex-cli-sub-router
npm install --ignore-scripts
npm link
```

Confirm the installation:

```sh
csr --version
```

## Add accounts

The router registers your existing `~/.codex` account as `Primary`.

If the primary account is not signed in:

```sh
csr account login Primary
```

Add another subscription:

```sh
csr account add "Second Pro"
```

Codex will show a device code and verification URL. Complete the sign-in with the ChatGPT account you want attached to that label.

Add more subscriptions by repeating the command with a unique label:

```sh
csr account add "Work"
csr account add "Personal"
```

List configured accounts:

```sh
csr account list
```

## View usage

Show a one-time quota snapshot:

```sh
csr status
```

Refresh the dashboard every 30 seconds:

```sh
csr dashboard 30
```

Get machine-readable output:

```sh
csr status --json
```

The dashboard shows the remaining percentage, reset time, plan, and account selected for the next run. Email addresses are masked in terminal output.

## Run Codex

Start Codex with automatic account selection:

```sh
csr mode auto
csr run
```

Pass normal Codex arguments after `--`:

```sh
csr run -- --model gpt-5.3-codex
csr run -- exec "Explain this repository"
```

Automatic selection happens before each `csr run`. The router does not replace an account in the middle of a running interactive Codex process. This avoids replaying or partially duplicating tool operations.

## Manual selection

Pin all new runs to one account:

```sh
csr mode manual "Second Pro"
csr run
```

Return to automatic routing:

```sh
csr mode auto
```

Override the account for one run without changing the configured mode:

```sh
csr run --account "Second Pro"
```

## Resume and fork sessions

Session histories are account-local. When a UUID is provided, the router finds its owning account automatically:

```sh
csr run -- resume <session-uuid>
csr run -- fork <session-uuid>
```

Global and `exec` options before `resume` are supported:

```sh
csr run -- --model gpt-5 resume <session-uuid>
csr run -- exec --json resume <session-uuid>
```

Codex applies `--last`, picker, current-directory, and source filters inside one account home. Specify the account for those operations:

```sh
csr run --account Primary -- resume --last
csr run --account Primary -- resume --last --all
csr run --account "Second Pro" -- resume
```

The router refuses an unscoped picker or `--last` call rather than risk opening a session from the wrong account.

## Automatic routing

Automatic mode excludes accounts that are disabled, disconnected, depleted, or below the configured reserve. Among the remaining accounts, it favors quota that needs to be consumed sooner relative to its reset time.

Keep 10% of each account's weekly quota in reserve:

```sh
csr reserve 10
```

Disable the reserve:

```sh
csr reserve 0
```

## Account management

```sh
# Retry device login
csr account login "Second Pro"

# Rename an account
csr account rename "Second Pro" "Personal Pro"

# Exclude or restore an account
csr account disable "Personal Pro"
csr account enable "Personal Pro"

# Delete a managed account and its isolated local state
csr account remove "Personal Pro" --yes
```

The primary account cannot be removed. Account deletion is restricted to the router's own managed state directory.

## Data and security

Router state is stored under:

```text
~/.codex-sub-router/
```

Managed accounts use:

```text
~/.codex-sub-router/accounts/<account-id>/codex-home/
```

Security properties:

- OAuth tokens are never printed by the router or returned in status output.
- Every additional account uses file-backed CLI and MCP OAuth credentials inside its isolated home.
- Router directories use mode `0700`; config files use mode `0600`.
- Primary project trust settings are not copied into secondary accounts.
- Secondary project trust settings survive dashboard refreshes.
- Account removal verifies the canonical path before deleting files.

Processes running as the same operating-system user can still access that user's local files. Account homes prevent accidental credential and session mixing; they are not a sandbox against the local user.

## Command reference

```text
csr status [--json] [--watch [seconds]]
csr dashboard [seconds]
csr account list
csr account add "Label"
csr account login <account>
csr account enable|disable <account>
csr account rename <account> "New label"
csr account remove <account> --yes
csr mode auto
csr mode manual <account>
csr reserve <0-99>
csr run [--account <account>] [--dry-run] [--quiet] [--] [codex args]
```

Account arguments accept either the account label or generated account ID.

## Development

Install the package metadata and run all checks:

```sh
npm install --ignore-scripts
npm run check
```

The test suite covers routing precedence, rate-limit protocol handling, session ownership, credential isolation, project trust preservation, private file permissions, and safe account deletion.
