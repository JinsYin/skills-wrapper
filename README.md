# Skills Wrapper (`skillsw`)

A lean CLI wrapper for [`npx skills`](https://skills.sh/) that enforces bounded default `--agent` targets, provides agent-scoped updates, and cleans up stale skills.

## Why `skillsw`?

- **Bounded default agents**: Upstream `skills install` defaults to auto-detected agents on the machine, which can link into unintended directories (for example, OpenClaw's root `skills/`). `skillsw` defaults to `universal claude-code` and lets you override via `--agent` or `SKILLSW_AGENTS`.
- **Clear `install` vs `update` separation**:
  - `skillsw install` restores skills strictly as pinned in `skills-lock.json` (delegating to `npx skills@latest install --agent ...`).
  - `skillsw update` upgrades all or selected locked skills to the latest upstream `HEAD` via `add --agent`, working around upstream `skills update` lacking `--agent`.
- **Stale skill cleanup (`clean`)**: Removes lockfile entries deleted or renamed upstream, orphaned directories under `.agents/skills/`, and stale or broken symlinks under other `.<agent>/skills/` directories—while never deleting user-authored skill directories or lock entries whose source failed to load.

## Installation

> [!NOTE]
> `skillsw` is not yet published to `npmjs.com`. Until it is published, install or run it directly from GitHub (`github:jinsyin/skillsw`).

### Global CLI

```sh
# Install or update globally from GitHub (before publishing to npmjs.com)
npm install -g github:jinsyin/skillsw

# From npmjs.com (once published)
npm install -g skillsw
```

Re-run `npm install -g github:jinsyin/skillsw` to update the globally installed CLI to the latest commit on GitHub.

### On demand via `npx`

```sh
# Install or update skills directly from GitHub (before publishing to npmjs.com)
npx -y github:jinsyin/skillsw install
npx -y github:jinsyin/skillsw update
npx -y github:jinsyin/skillsw update --clean

# Pin a specific branch, tag, or commit
npx -y github:jinsyin/skillsw#master install

# From npmjs.com (once published)
npx -y skillsw@latest install
npx -y skillsw@latest update
```

`npx -y github:jinsyin/skillsw` resolves the latest commit on the default branch on each run, so it automatically picks up updates to `skillsw` without manual upgrades.

### Project-local `./skillsw` wrapper

Commit a tiny POSIX wrapper to your repository root (Gradle/Maven wrapper style) so teammates and AI agents can run `./skillsw install` and `./skillsw update` without global setup:

```sh
curl -fsSL https://raw.githubusercontent.com/JinsYin/skillsw/master/skillsw -o skillsw && chmod +x skillsw
```

`./skillsw` automatically uses a globally installed `skillsw` if available and falls back to `npx -y github:jinsyin/skillsw` otherwise (override via `SKILLSW_SPEC`, e.g. `SKILLSW_SPEC=skillsw@latest` once published to `npmjs.com`).

## Usage

If you have not installed `skillsw` globally, replace `skillsw` with `npx -y github:jinsyin/skillsw` (or `./skillsw`) in any command below.

### `install` — Restore pinned skills from `skills-lock.json`

```sh
skillsw install                                  # Restore using default agents
skillsw install --clean                          # Clean stale entries/orphans first, then restore
skillsw install -a universal claude-code cursor  # Override target agents
skillsw install --dry-run                        # Preview restore without writing
skillsw install --frozen-lockfile                # Fail if lockfile would change
skillsw install --force                          # Reinstall skills already present on disk
```

### `update` — Upgrade locked skills to latest upstream `HEAD`

```sh
skillsw update                                   # Upgrade all skills in skills-lock.json
skillsw update --clean                           # Clean stale entries/orphans first, then upgrade
skillsw update my-skill other-skill              # Upgrade specific locked skills
skillsw update -a universal cursor               # Override target agents
skillsw update -g                                # Pass through global update to `npx skills@latest`
```

`-p`/`--project` and `-y`/`--yes` are accepted as no-ops on project-level `update` for compatibility with `npx skills update -p -y`.

### `clean` — Prune dead lock entries and local orphans

```sh
skillsw clean
```

1. Pre-checks GitHub `owner/repo` sources in parallel using shallow blobless `git clone` + `git ls-tree` (no file downloads).
2. Confirms only suspect entries via `npx skills@latest add --json` inside a temporary directory—sources that fail due to network or auth errors are preserved.
3. Removes confirmed missing entries from `skills-lock.json`, deletes unlisted directories in `.agents/skills/`, and unlinks unlisted or broken symlinks in other `.<agent>/skills/` directories.

### Passthrough to `npx skills@latest`

Every other command (`add`, `remove`, `ls`, `find`, `init`, `sync`, etc.) is passed straight through to `npx skills@latest`:

```sh
skillsw add vercel-labs/agent-skills
skillsw ls
skillsw -- --help     # Force verbatim passthrough (e.g. upstream --help / --version)
```

### Help & Version

```sh
skillsw --help        # Show skillsw usage
skillsw --version     # Show skillsw version
```

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `SKILLSW_AGENTS` | Space- or comma-separated default agents when `--agent` is omitted | `universal claude-code` |
| `SKILLSW_ROOT` | Explicit project root containing `skills-lock.json` (set automatically by `./skillsw`; otherwise discovered by walking up from `cwd`) | — |
| `SKILLSW_SPEC` | Package specifier passed to `npx` by the `./skillsw` shim when `skillsw` is not installed globally (e.g. `github:jinsyin/skillsw#<ref>` or `skillsw@latest`) | `github:jinsyin/skillsw` |
| `SKILLSW_VERSION` | npm version shortcut (`skillsw@<version>`) used by the `./skillsw` shim when `SKILLSW_SPEC` is unset (once published to `npmjs.com`) | — |

## Requirements

- Node.js `>= 18.18` (with `npx`)
- `git` (optional; enables fast parallel tree pre-check in `clean`)

## Development

```sh
npm test
```

## License

[MIT](LICENSE)
