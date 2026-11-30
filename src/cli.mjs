import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
export const VERSION = JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version;

export const DEFAULT_AGENTS = ["universal", "claude-code"];

const GITHUB_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const INSTALL_FORWARD_FLAGS = new Set([
  "--dry-run",
  "--frozen-lockfile",
  "--no-frozen-lockfile",
  "--force",
]);

export const HELP_TEXT = `Usage: skillsw <command> [options]

Lean wrapper for \`npx skills@latest\`: deterministic default agents,
agent-scoped updates, and stale skill cleanup.

Commands:
  install [options]              Restore skills pinned in skills-lock.json
    --clean                      Run \`clean\` before installing
    -a, --agent <agents...>      Target agents (default: $SKILLSW_AGENTS or "universal claude-code")
    --dry-run                    Preview without installing (forwarded)
    --frozen-lockfile            Fail if lockfile would change (forwarded)
    --no-frozen-lockfile         Allow lockfile updates in CI (forwarded)
    --force                      Reinstall even if already installed (forwarded)

  update [skills...] [options]   Reinstall locked skills to latest upstream HEAD
    --clean                      Run \`clean\` before updating
    -a, --agent <agents...>      Target agents (default: $SKILLSW_AGENTS or "universal claude-code")
    -g, --global                 Pass through to \`npx skills@latest update\`

  clean                          Remove dead upstream lock entries and local orphan skills

  -- <args...>                   Pass arguments verbatim to \`npx skills@latest\`
  <other commands>               Pass through to \`npx skills@latest\`

Options:
  -h, --help                     Show this help (use \`skillsw -- --help\` for upstream help)
  -v, --version                  Show skillsw version
`;

export function resolveAgents(cliAgents, env = process.env) {
  if (cliAgents && cliAgents.length > 0) return cliAgents;
  const fromEnv = (env.SKILLSW_AGENTS || "").trim();
  if (fromEnv) {
    const parsed = fromEnv.split(/[\s,]+/).filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return [...DEFAULT_AGENTS];
}

export function findProjectRoot(cwd, env = process.env) {
  if (env.SKILLSW_ROOT) {
    const explicit = path.resolve(env.SKILLSW_ROOT);
    return fs.existsSync(path.join(explicit, "skills-lock.json")) ? explicit : null;
  }
  let dir = path.resolve(cwd);
  while (true) {
    if (fs.existsSync(path.join(dir, "skills-lock.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function normalizeSkillName(name) {
  return name.toLowerCase().replace(/[\s_]+/g, "-");
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

function readLockfile(root) {
  const lockPath = path.join(root, "skills-lock.json");
  const raw = fs.readFileSync(lockPath, "utf8");
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object") {
    throw new Error("expected JSON object");
  }
  return data;
}

function groupBySource(skills, only = []) {
  const groups = new Map();
  const filter = only.length > 0 ? new Set(only) : null;
  for (const [name, entry] of Object.entries(skills)) {
    if (filter && !filter.has(name)) continue;
    const src = entry?.source;
    if (!src) continue;
    let list = groups.get(src);
    if (!list) {
      list = [];
      groups.set(src, list);
    }
    list.push(name);
  }
  return groups;
}

function defaultSpawnInherit(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.error) return { status: 1, error: res.error };
  return { status: res.status ?? 1 };
}

function defaultExecCapture(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        shell: process.platform === "win32",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const status = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({
          status,
          stdout: stdout || "",
          stderr: stderr || (error && !stderr ? error.message : ""),
        });
      },
    );
  });
}

function createIo(overrides = {}) {
  return {
    cwd: overrides.cwd ?? process.cwd(),
    env: overrides.env ?? process.env,
    stdout: overrides.stdout ?? ((msg) => process.stdout.write(`${msg}\n`)),
    stderr: overrides.stderr ?? ((msg) => process.stderr.write(`${msg}\n`)),
    spawnInherit: overrides.spawnInherit ?? defaultSpawnInherit,
    execCapture: overrides.execCapture ?? defaultExecCapture,
  };
}

function collectAgentValues(args, startIndex) {
  const values = [];
  let i = startIndex;
  while (i < args.length && !args[i].startsWith("-")) {
    values.push(args[i]);
    i += 1;
  }
  return { values, nextIndex: i };
}

export function parseInstallArgs(args) {
  const agents = [];
  const forwardFlags = [];
  let clean = false;
  let dryRun = false;

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
    if (arg === "--clean") {
      clean = true;
      i += 1;
      continue;
    }
    if (arg === "-a" || arg === "--agent") {
      const { values, nextIndex } = collectAgentValues(args, i + 1);
      if (values.length === 0) {
        return { error: `${arg} requires at least one value` };
      }
      agents.push(...values);
      i = nextIndex;
      continue;
    }
    if (INSTALL_FORWARD_FLAGS.has(arg)) {
      if (arg === "--dry-run") dryRun = true;
      forwardFlags.push(arg);
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      return { error: `unknown option: ${arg}` };
    }
    return { error: `unexpected argument: ${arg}` };
  }

  if (clean && dryRun) {
    return { error: "--clean cannot be combined with --dry-run" };
  }

  return { agents, forwardFlags, clean };
}

export function parseUpdateArgs(args) {
  const agents = [];
  const only = [];
  let clean = false;

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
    if (arg === "--clean") {
      clean = true;
      i += 1;
      continue;
    }
    if (arg === "-a" || arg === "--agent") {
      const { values, nextIndex } = collectAgentValues(args, i + 1);
      if (values.length === 0) {
        return { error: `${arg} requires at least one value` };
      }
      agents.push(...values);
      i = nextIndex;
      continue;
    }
    if (arg === "-p" || arg === "--project" || arg === "-y" || arg === "--yes") {
      // Project-level update is always project-scoped and non-interactive.
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      return { error: `unknown option: ${arg}` };
    }
    only.push(arg);
    i += 1;
  }

  return { agents, only, clean };
}

export function parseCleanArgs(args) {
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
    if (arg.startsWith("-")) {
      return { error: `unknown option: ${arg}` };
    }
    return { error: `unexpected argument: ${arg}` };
  }
  return {};
}

async function listGithubTreePaths(source, tmpDir, index, io) {
  const treeDir = path.join(tmpDir, `tree.${index}`);
  const cloneRes = await io.execCapture(
    "git",
    [
      "clone",
      "-q",
      "--depth",
      "1",
      "--filter=blob:none",
      "--no-checkout",
      `https://github.com/${source}.git`,
      treeDir,
    ],
    tmpDir,
  );
  if (cloneRes.status !== 0) return null;

  const lsRes = await io.execCapture(
    "git",
    ["-C", treeDir, "ls-tree", "-r", "--name-only", "HEAD"],
    tmpDir,
  );
  if (lsRes.status !== 0) return null;

  return new Set(lsRes.stdout.split(/\r?\n/).filter(Boolean));
}

export function filterSuspectSkills(names, skills, treePaths) {
  if (!treePaths) return names;
  const skillDirs = new Set();
  for (const p of treePaths) {
    if (p === "SKILL.md" || p.endsWith("/SKILL.md")) {
      skillDirs.add(normalizeSkillName(path.basename(path.dirname(p))));
    }
  }
  return names.filter((name) => {
    const entry = skills[name] || {};
    if (skillDirs.has(normalizeSkillName(name))) return false;
    if (entry.skillPath && treePaths.has(entry.skillPath)) return false;
    return true;
  });
}

export function pruneLocalOrphans(root, keepSet, io) {
  const agentsSkillsDir = path.join(root, ".agents", "skills");
  if (lstatOrNull(agentsSkillsDir)?.isDirectory()) {
    for (const name of fs.readdirSync(agentsSkillsDir)) {
      if (name.startsWith(".") || keepSet.has(name)) continue;
      fs.rmSync(path.join(agentsSkillsDir, name), { recursive: true, force: true });
      io.stdout(`removed .agents/skills/${name}`);
    }
  }

  for (const dirName of fs.readdirSync(root)) {
    if (!dirName.startsWith(".") || dirName === ".agents" || dirName === ".git") continue;
    const skillsDir = path.join(root, dirName, "skills");
    if (!lstatOrNull(skillsDir)?.isDirectory()) continue;
    for (const name of fs.readdirSync(skillsDir)) {
      const targetPath = path.join(skillsDir, name);
      const stat = lstatOrNull(targetPath);
      if (stat?.isSymbolicLink() && (!keepSet.has(name) || !fs.existsSync(targetPath))) {
        fs.unlinkSync(targetPath);
        io.stdout(`removed ${dirName}/skills/${name}`);
      }
    }
  }
}

export async function cleanProject(root, io) {
  let lock;
  try {
    lock = readLockfile(root);
  } catch (err) {
    io.stderr(`skillsw: invalid skills-lock.json: ${err.message}`);
    return { failed: true, fatal: true };
  }

  const skills = lock.skills || {};
  const groups = groupBySource(skills);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillsw-"));
  let failed = false;

  try {
    // Fast parallel tree pre-check for GitHub owner/repo sources; only suspect entries go to add --json.
    const groupEntries = [...groups.entries()];
    const prechecked = await Promise.all(
      groupEntries.map(async ([source, names], index) => {
        if (!GITHUB_SLUG_RE.test(source)) return [source, names];
        const treePaths = await listGithubTreePaths(source, tmpDir, index + 1, io);
        return [source, filterSuspectSkills(names, skills, treePaths)];
      }),
    );

    const suspects = prechecked.filter(([, names]) => names.length > 0);
    const stale = [];

    if (suspects.length > 0) {
      const probeDir = path.join(tmpDir, "probe");
      fs.mkdirSync(probeDir);

      for (const [source, names] of suspects) {
        const res = await io.execCapture(
          "npx",
          ["skills@latest", "add", source, "--agent", "universal", "--skill", ...names, "-y", "--json"],
          probeDir,
        );
        let rows = null;
        try {
          rows = JSON.parse(res.stdout.trim());
        } catch {
          rows = null;
        }
        if (!Array.isArray(rows)) {
          failed = true;
          io.stderr(`skillsw: ${source}: probe failed${res.stderr ? `\n${res.stderr.trim()}` : ""}`);
          continue;
        }
        for (const row of rows) {
          if (row.status === "skipped" && /no matching skill/i.test(row.reason || "")) {
            stale.push(row.name);
          } else if (row.status === "failed") {
            failed = true;
            io.stderr(`skillsw: ${source}: ${row.name || ""} failed: ${row.error || row.reason || ""}`);
          }
        }
      }
    }

    // Never delete lock entries for sources that failed (network/auth error).
    let removedLockEntries = 0;
    for (const name of stale) {
      if (Object.prototype.hasOwnProperty.call(skills, name)) {
        delete skills[name];
        removedLockEntries += 1;
        io.stdout(`removed lock entry ${name} (no longer in source)`);
      }
    }
    if (removedLockEntries > 0) {
      lock.skills = skills;
      fs.writeFileSync(path.join(root, "skills-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
    }

    pruneLocalOrphans(root, new Set(Object.keys(skills)), io);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return { failed, fatal: false };
}

async function runClean(args, io) {
  const parsed = parseCleanArgs(args);
  if (parsed.help) {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }
  if (parsed.error) {
    io.stderr(`skillsw: ${parsed.error}`);
    return 2;
  }

  const root = findProjectRoot(io.cwd, io.env);
  if (!root) {
    io.stderr("skillsw: skills-lock.json not found");
    return 1;
  }

  const { failed } = await cleanProject(root, io);
  return failed ? 1 : 0;
}

async function runInstall(args, io) {
  const parsed = parseInstallArgs(args);
  if (parsed.help) {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }
  if (parsed.error) {
    io.stderr(`skillsw: ${parsed.error}`);
    return 2;
  }

  const root = findProjectRoot(io.cwd, io.env);
  if (!root) {
    io.stderr("skillsw: skills-lock.json not found");
    return 1;
  }

  let cleanFailed = false;
  if (parsed.clean) {
    const res = await cleanProject(root, io);
    if (res.fatal) return 1;
    cleanFailed = res.failed;
  }

  const agents = resolveAgents(parsed.agents, io.env);
  const res = io.spawnInherit(
    "npx",
    ["skills@latest", "install", "--agent", ...agents, ...parsed.forwardFlags],
    root,
  );
  if (res.status !== 0) return res.status;
  return cleanFailed ? 1 : 0;
}

async function runUpdate(args, io) {
  const parsed = parseUpdateArgs(args);
  if (parsed.help) {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }
  if (parsed.error) {
    io.stderr(`skillsw: ${parsed.error}`);
    return 2;
  }

  const root = findProjectRoot(io.cwd, io.env);
  if (!root) {
    io.stderr("skillsw: skills-lock.json not found");
    return 1;
  }

  let lock;
  try {
    lock = readLockfile(root);
  } catch (err) {
    io.stderr(`skillsw: invalid skills-lock.json: ${err.message}`);
    return 1;
  }

  const initialSkills = lock.skills || {};
  const missing = parsed.only.filter(
    (name) => !Object.prototype.hasOwnProperty.call(initialSkills, name),
  );
  if (missing.length > 0) {
    io.stderr(`skillsw: not in skills-lock.json: ${missing.join(" ")}`);
    return 1;
  }

  let cleanFailed = false;
  if (parsed.clean) {
    const res = await cleanProject(root, io);
    if (res.fatal) return 1;
    cleanFailed = res.failed;
    try {
      lock = readLockfile(root);
    } catch (err) {
      io.stderr(`skillsw: invalid skills-lock.json: ${err.message}`);
      return 1;
    }
  }

  const skills = lock.skills || {};
  const groups = groupBySource(skills, parsed.only);
  if (groups.size === 0) {
    if (parsed.only.length === 0) {
      io.stdout("No project skills found in skills-lock.json");
    }
    return cleanFailed ? 1 : 0;
  }

  const agents = resolveAgents(parsed.agents, io.env);
  let failed = false;

  // Upstream `skills update` lacks --agent and installs into all detected agent dirs;
  // reinstall per lock source via `add --agent` so target agents stay bounded.
  for (const [source, names] of groups.entries()) {
    const res = await io.execCapture(
      "npx",
      ["skills@latest", "add", source, "--agent", ...agents, "--skill", ...names, "-y", "--json"],
      root,
    );
    let rows = null;
    try {
      rows = JSON.parse(res.stdout.trim());
    } catch {
      rows = null;
    }
    if (!Array.isArray(rows)) {
      failed = true;
      io.stderr(`skillsw: ${source}: add failed${res.stderr ? `\n${res.stderr.trim()}` : ""}`);
      continue;
    }
    for (const row of rows) {
      if (row.status === "skipped" && /no matching skill/i.test(row.reason || "")) {
        failed = true;
        io.stderr(
          `skillsw: ${source}: ${row.name} no longer in source (run \`skillsw clean\` to remove)`,
        );
      } else if (row.status === "failed") {
        failed = true;
        io.stderr(`skillsw: ${source}: ${row.name || ""} failed: ${row.error || row.reason || ""}`);
      } else {
        io.stdout(`${row.status} ${row.name} (${source})`);
      }
    }
  }

  return failed || cleanFailed ? 1 : 0;
}

export async function runCli(argv, ioOverrides = {}) {
  const io = createIo(ioOverrides);
  const [cmd, ...rest] = argv;

  if (!cmd || cmd === "-h" || cmd === "--help") {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  if (cmd === "-v" || cmd === "--version") {
    io.stdout(VERSION);
    return 0;
  }

  if (cmd === "--") {
    const res = io.spawnInherit("npx", ["skills@latest", ...rest], io.cwd);
    return res.status;
  }

  if (cmd === "install") {
    return runInstall(rest, io);
  }

  if (cmd === "update") {
    if (rest.includes("-g") || rest.includes("--global")) {
      if (rest.includes("--clean")) {
        io.stderr("skillsw: --clean cannot be combined with -g/--global");
        return 2;
      }
      const res = io.spawnInherit("npx", ["skills@latest", ...argv], io.cwd);
      return res.status;
    }
    return runUpdate(rest, io);
  }

  if (cmd === "clean") {
    return runClean(rest, io);
  }

  const res = io.spawnInherit("npx", ["skills@latest", ...argv], io.cwd);
  return res.status;
}
