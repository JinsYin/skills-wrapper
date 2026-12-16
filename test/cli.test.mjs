import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_AGENTS,
  VERSION,
  filterSuspectSkills,
  findProjectRoot,
  normalizeSkillName,
  parseCleanArgs,
  parseInstallArgs,
  parseUpdateArgs,
  pruneLocalOrphans,
  resolveAgents,
  runCli,
} from "../src/cli.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "skillsw-test-"));
}

function writeLock(dir, skills) {
  fs.writeFileSync(
    path.join(dir, "skills-lock.json"),
    `${JSON.stringify({ version: 2, skills }, null, 2)}\n`,
  );
}

function captureIo(overrides = {}) {
  const out = [];
  const err = [];
  const spawnCalls = [];
  const execCalls = [];
  return {
    out,
    err,
    spawnCalls,
    execCalls,
    io: {
      cwd: overrides.cwd ?? process.cwd(),
      env: overrides.env ?? {},
      stdout: (msg) => out.push(msg),
      stderr: (msg) => err.push(msg),
      spawnInherit: (cmd, args, cwd) => {
        spawnCalls.push({ cmd, args, cwd });
        if (overrides.onSpawn) return overrides.onSpawn(cmd, args, cwd);
        return { status: 0 };
      },
      execCapture: async (cmd, args, cwd) => {
        execCalls.push({ cmd, args, cwd });
        if (overrides.onExec) return overrides.onExec(cmd, args, cwd);
        return { status: 0, stdout: "[]", stderr: "" };
      },
    },
  };
}

test("resolveAgents prefers CLI, then SKILLSW_AGENTS, then default", () => {
  assert.deepEqual(resolveAgents([], {}), DEFAULT_AGENTS);
  assert.deepEqual(resolveAgents([], { SKILLSW_AGENTS: "universal cursor" }), [
    "universal",
    "cursor",
  ]);
  assert.deepEqual(resolveAgents([], { SKILLSW_AGENTS: "universal,codex, claude-code" }), [
    "universal",
    "codex",
    "claude-code",
  ]);
  assert.deepEqual(
    resolveAgents(["cursor"], { SKILLSW_AGENTS: "universal claude-code" }),
    ["cursor"],
  );
});

test("findProjectRoot walks upward and respects SKILLSW_ROOT", () => {
  const root = makeTempDir();
  try {
    writeLock(root, {});
    const nested = path.join(root, "a", "b");
    fs.mkdirSync(nested, { recursive: true });

    assert.equal(findProjectRoot(nested, {}), root);
    assert.equal(findProjectRoot(os.tmpdir(), { SKILLSW_ROOT: root }), root);

    const noLock = makeTempDir();
    try {
      assert.equal(findProjectRoot(root, { SKILLSW_ROOT: noLock }), null);
    } finally {
      fs.rmSync(noLock, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("argument parsers validate options cleanly", () => {
  assert.deepEqual(parseInstallArgs(["--clean", "-a", "universal", "cursor", "--force"]), {
    agents: ["universal", "cursor"],
    forwardFlags: ["--force"],
    clean: true,
  });
  assert.match(parseInstallArgs(["--agent"]).error, /requires at least one value/);
  assert.match(parseInstallArgs(["--clean", "--dry-run"]).error, /cannot be combined/);
  assert.match(parseInstallArgs(["extra"]).error, /unexpected argument/);

  assert.deepEqual(parseUpdateArgs(["foo", "bar", "-p", "-y", "--agent", "cursor"]), {
    agents: ["cursor"],
    only: ["foo", "bar"],
    clean: false,
  });
  assert.deepEqual(parseUpdateArgs(["--clean", "foo", "-a", "universal"]), {
    agents: ["universal"],
    only: ["foo"],
    clean: true,
  });
  assert.match(parseUpdateArgs(["--unknown"]).error, /unknown option/);

  assert.deepEqual(parseCleanArgs([]), {});
  assert.match(parseCleanArgs(["--agent", "cursor"]).error, /unknown option/);
});

test("help, version, and -- passthrough escape hatch", async () => {
  const h = captureIo();
  assert.equal(await runCli(["--help"], h.io), 0);
  assert.match(h.out.join("\n"), /Usage: skillsw <command>/);

  const empty = captureIo();
  assert.equal(await runCli([], empty.io), 0);
  assert.match(empty.out.join("\n"), /Usage: skillsw <command>/);

  const v = captureIo();
  assert.equal(await runCli(["--version"], v.io), 0);
  assert.equal(v.out.join(""), VERSION);

  const esc = captureIo({ cwd: "/tmp" });
  assert.equal(await runCli(["--", "--help"], esc.io), 0);
  assert.deepEqual(esc.spawnCalls, [{ cmd: "npx", args: ["skills@latest", "--help"], cwd: "/tmp" }]);

  const pass = captureIo({ cwd: "/tmp" });
  assert.equal(await runCli(["add", "acme/skills", "-y"], pass.io), 0);
  assert.deepEqual(pass.spawnCalls, [
    { cmd: "npx", args: ["skills@latest", "add", "acme/skills", "-y"], cwd: "/tmp" },
  ]);
});

test("install delegates to npx skills install with bounded agents and forwarded flags", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, { foo: { source: "acme/skills" } });
    const nested = path.join(root, "sub");
    fs.mkdirSync(nested);

    const cap = captureIo({ cwd: nested, env: { SKILLSW_AGENTS: "universal cursor" } });
    const code = await runCli(["install", "--frozen-lockfile", "--force"], cap.io);

    assert.equal(code, 0);
    assert.deepEqual(cap.spawnCalls, [
      {
        cmd: "npx",
        args: [
          "skills@latest",
          "install",
          "--agent",
          "universal",
          "cursor",
          "--frozen-lockfile",
          "--force",
        ],
        cwd: root,
      },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update passes through -g/--global and runs agent-scoped add for project updates", async () => {
  const globalCap = captureIo({ cwd: "/tmp" });
  assert.equal(await runCli(["update", "-g"], globalCap.io), 0);
  assert.deepEqual(globalCap.spawnCalls, [
    { cmd: "npx", args: ["skills@latest", "update", "-g"], cwd: "/tmp" },
  ]);

  const root = makeTempDir();
  try {
    writeLock(root, {
      alpha: { source: "acme/one" },
      beta: { source: "acme/one" },
      gamma: { source: "acme/two" },
    });

    const missCap = captureIo({ cwd: root });
    assert.equal(await runCli(["update", "nope"], missCap.io), 1);
    assert.match(missCap.err.join("\n"), /not in skills-lock\.json: nope/);

    const okCap = captureIo({
      cwd: root,
      onExec: async (_cmd, args) => {
        const skills = args.slice(args.indexOf("--skill") + 1, args.indexOf("-y"));
        return {
          status: 0,
          stdout: JSON.stringify(skills.map((name) => ({ name, status: "installed" }))),
          stderr: "",
        };
      },
    });

    const code = await runCli(["update", "alpha", "gamma", "-p", "-y", "-a", "universal"], okCap.io);
    assert.equal(code, 0);
    assert.equal(okCap.execCalls.length, 2);
    assert.deepEqual(okCap.execCalls[0].args, [
      "skills@latest",
      "add",
      "acme/one",
      "--agent",
      "universal",
      "--skill",
      "alpha",
      "-y",
      "--json",
    ]);
    assert.deepEqual(okCap.execCalls[1].args, [
      "skills@latest",
      "add",
      "acme/two",
      "--agent",
      "universal",
      "--skill",
      "gamma",
      "-y",
      "--json",
    ]);
    assert.deepEqual(okCap.out, ["installed alpha (acme/one)", "installed gamma (acme/two)"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update reports error when locked skill disappeared upstream", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, { gone: { source: "acme/one" } });
    const cap = captureIo({
      cwd: root,
      onExec: async () => ({
        status: 0,
        stdout: JSON.stringify([
          { name: "gone", status: "skipped", reason: "No matching skills found" },
        ]),
        stderr: "",
      }),
    });

    const code = await runCli(["update"], cap.io);
    assert.equal(code, 1);
    assert.match(cap.err.join("\n"), /gone no longer in source.*skillsw clean/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("filterSuspectSkills matches normalized SKILL.md dirs and explicit skillPath", () => {
  assert.equal(normalizeSkillName("My_Cool Skill"), "my-cool-skill");
  const skills = {
    "my-skill": { source: "acme/repo", skillPath: "skills/my-skill/SKILL.md" },
    custom: { source: "acme/repo", skillPath: "nested/alt/SKILL.md" },
    removed: { source: "acme/repo", skillPath: "skills/removed/SKILL.md" },
  };
  const tree = new Set(["skills/My_Skill/SKILL.md", "nested/alt/SKILL.md", "README.md"]);
  assert.deepEqual(filterSuspectSkills(["my-skill", "custom", "removed"], skills, tree), [
    "removed",
  ]);
});

test("clean pre-checks GitHub tree, prunes confirmed stale lock entries and local orphans, preserves user dirs", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, {
      alive: { source: "acme/repo", skillPath: "skills/alive/SKILL.md" },
      dead: { source: "acme/repo", skillPath: "skills/dead/SKILL.md" },
    });

    // Local skill directories and symlinks
    fs.mkdirSync(path.join(root, ".agents", "skills", "alive"), { recursive: true });
    fs.mkdirSync(path.join(root, ".agents", "skills", "orphan"), { recursive: true });
    fs.mkdirSync(path.join(root, ".claude", "skills", "handwritten"), { recursive: true });
    fs.symlinkSync(
      "../../.agents/skills/alive",
      path.join(root, ".claude", "skills", "alive"),
    );
    fs.symlinkSync(
      "../../.agents/skills/orphan",
      path.join(root, ".claude", "skills", "orphan"),
    );
    fs.symlinkSync(
      "../../.agents/skills/missing-target",
      path.join(root, ".claude", "skills", "broken-link"),
    );

    const cap = captureIo({
      cwd: root,
      onExec: async (cmd, args) => {
        if (cmd === "git" && args[0] === "clone") return { status: 0, stdout: "", stderr: "" };
        if (cmd === "git" && args.includes("ls-tree")) {
          return { status: 0, stdout: "skills/alive/SKILL.md\n", stderr: "" };
        }
        if (cmd === "npx") {
          // Only `dead` should be probed because `alive` passed tree pre-check!
          assert.deepEqual(args.slice(args.indexOf("--skill") + 1, args.indexOf("-y")), ["dead"]);
          return {
            status: 0,
            stdout: JSON.stringify([
              { name: "dead", status: "skipped", reason: "No matching skill found" },
            ]),
            stderr: "",
          };
        }
        throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
      },
    });

    const code = await runCli(["clean"], cap.io);
    assert.equal(code, 0);

    const updatedLock = JSON.parse(fs.readFileSync(path.join(root, "skills-lock.json"), "utf8"));
    assert.deepEqual(Object.keys(updatedLock.skills), ["alive"]);

    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "alive")), true);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "orphan")), false);
    assert.equal(fs.existsSync(path.join(root, ".claude", "skills", "alive")), true);
    assert.equal(fs.existsSync(path.join(root, ".claude", "skills", "handwritten")), true);
    assert.equal(fs.existsSync(path.join(root, ".claude", "skills", "orphan")), false);
    assert.throws(() => fs.lstatSync(path.join(root, ".claude", "skills", "broken-link")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("clean keeps lock entries when source probe fails (network/auth error) and exits 1", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, { priv: { source: "acme/private-repo" } });
    const cap = captureIo({
      cwd: root,
      onExec: async (cmd) => {
        if (cmd === "git") return { status: 128, stdout: "", stderr: "auth failed" };
        return { status: 1, stdout: "", stderr: "Repository not found" };
      },
    });

    const code = await runCli(["clean"], cap.io);
    assert.equal(code, 1);
    assert.match(cap.err.join("\n"), /acme\/private-repo: probe failed/);

    const lock = JSON.parse(fs.readFileSync(path.join(root, "skills-lock.json"), "utf8"));
    assert.deepEqual(Object.keys(lock.skills), ["priv"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("install --clean runs clean first then installs with default agents", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, { alive: { source: "acme/repo", skillPath: "skills/alive/SKILL.md" } });
    fs.mkdirSync(path.join(root, ".agents", "skills", "stale-dir"), { recursive: true });

    const cap = captureIo({
      cwd: root,
      onExec: async (cmd, args) => {
        if (cmd === "git" && args[0] === "clone") return { status: 0, stdout: "", stderr: "" };
        if (cmd === "git" && args.includes("ls-tree")) {
          return { status: 0, stdout: "skills/alive/SKILL.md\n", stderr: "" };
        }
        return { status: 0, stdout: "[]", stderr: "" };
      },
    });

    const code = await runCli(["install", "--clean"], cap.io);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "stale-dir")), false);
    assert.deepEqual(cap.spawnCalls, [
      {
        cmd: "npx",
        args: ["skills@latest", "install", "--agent", "universal", "claude-code"],
        cwd: root,
      },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update --clean cleans stale entries and local orphans first then updates remaining skills", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, {
      alive: { source: "acme/repo", skillPath: "skills/alive/SKILL.md" },
      dead: { source: "acme/repo", skillPath: "skills/dead/SKILL.md" },
    });
    fs.mkdirSync(path.join(root, ".agents", "skills", "alive"), { recursive: true });
    fs.mkdirSync(path.join(root, ".agents", "skills", "dead"), { recursive: true });
    fs.mkdirSync(path.join(root, ".agents", "skills", "orphan"), { recursive: true });

    const cap = captureIo({
      cwd: root,
      onExec: async (cmd, args, cwd) => {
        if (cmd === "git" && args[0] === "clone") return { status: 0, stdout: "", stderr: "" };
        if (cmd === "git" && args.includes("ls-tree")) {
          return { status: 0, stdout: "skills/alive/SKILL.md\n", stderr: "" };
        }
        if (cmd === "npx" && cwd !== root) {
          // Clean probe for suspect `dead`
          assert.deepEqual(args.slice(args.indexOf("--skill") + 1, args.indexOf("-y")), ["dead"]);
          return {
            status: 0,
            stdout: JSON.stringify([
              { name: "dead", status: "skipped", reason: "No matching skill found" },
            ]),
            stderr: "",
          };
        }
        if (cmd === "npx" && cwd === root) {
          // Update only runs for surviving `alive`
          assert.deepEqual(args, [
            "skills@latest",
            "add",
            "acme/repo",
            "--agent",
            "universal",
            "claude-code",
            "--skill",
            "alive",
            "-y",
            "--json",
          ]);
          return {
            status: 0,
            stdout: JSON.stringify([{ name: "alive", status: "installed" }]),
            stderr: "",
          };
        }
        throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
      },
    });

    const code = await runCli(["update", "--clean"], cap.io);
    assert.equal(code, 0);

    const updatedLock = JSON.parse(fs.readFileSync(path.join(root, "skills-lock.json"), "utf8"));
    assert.deepEqual(Object.keys(updatedLock.skills), ["alive"]);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "alive")), true);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "dead")), false);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "orphan")), false);
    assert.ok(cap.out.includes("installed alive (acme/repo)"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update --clean validates requested skills before cleaning and handles cleaned targets", async () => {
  const root = makeTempDir();
  try {
    writeLock(root, {
      alive: { source: "acme/repo", skillPath: "skills/alive/SKILL.md" },
      dead: { source: "acme/repo", skillPath: "skills/dead/SKILL.md" },
    });
    fs.mkdirSync(path.join(root, ".agents", "skills", "orphan"), { recursive: true });

    // Unknown skill fails before cleaning or mutating disk
    const missCap = captureIo({ cwd: root });
    assert.equal(await runCli(["update", "nope", "--clean"], missCap.io), 1);
    assert.match(missCap.err.join("\n"), /not in skills-lock\.json: nope/);
    assert.equal(missCap.execCalls.length, 0);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "orphan")), true);

    // Requested skill that gets cleaned should exit 0 without calling add for it
    const cleanOnlyCap = captureIo({
      cwd: root,
      onExec: async (cmd, args, cwd) => {
        if (cmd === "git" && args[0] === "clone") return { status: 0, stdout: "", stderr: "" };
        if (cmd === "git" && args.includes("ls-tree")) {
          return { status: 0, stdout: "skills/alive/SKILL.md\n", stderr: "" };
        }
        if (cmd === "npx" && cwd !== root) {
          return {
            status: 0,
            stdout: JSON.stringify([
              { name: "dead", status: "skipped", reason: "No matching skill found" },
            ]),
            stderr: "",
          };
        }
        throw new Error(`unexpected update call: ${cmd} ${args.join(" ")}`);
      },
    });

    assert.equal(await runCli(["update", "dead", "--clean"], cleanOnlyCap.io), 0);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", "orphan")), false);
    assert.ok(!cleanOnlyCap.out.includes("No project skills found in skills-lock.json"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update --clean rejects -g/--global and propagates clean failure exit code", async () => {
  const globalCap = captureIo({ cwd: "/tmp" });
  assert.equal(await runCli(["update", "-g", "--clean"], globalCap.io), 2);
  assert.match(globalCap.err.join("\n"), /--clean cannot be combined with -g\/--global/);
  assert.equal(globalCap.spawnCalls.length, 0);

  const root = makeTempDir();
  try {
    writeLock(root, {
      alive: { source: "acme/public", skillPath: "skills/alive/SKILL.md" },
      priv: { source: "acme/private" },
    });

    const cap = captureIo({
      cwd: root,
      onExec: async (cmd, args, cwd) => {
        if (cmd === "git" && args.some((a) => a.includes("acme/public"))) {
          return { status: 0, stdout: "", stderr: "" };
        }
        if (cmd === "git" && args.includes("ls-tree")) {
          return { status: 0, stdout: "skills/alive/SKILL.md\n", stderr: "" };
        }
        if (cmd === "git") {
          return { status: 128, stdout: "", stderr: "auth failed" };
        }
        if (cmd === "npx" && cwd !== root) {
          return { status: 1, stdout: "", stderr: "Repository not found" };
        }
        if (cmd === "npx" && cwd === root) {
          return {
            status: 0,
            stdout: JSON.stringify([{ name: "alive", status: "installed" }]),
            stderr: "",
          };
        }
        throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
      },
    });

    // Updating `alive` succeeds, but `clean` failed probing `acme/private`, so exit code is 1
    assert.equal(await runCli(["update", "alive", "--clean"], cap.io), 1);
    assert.ok(cap.out.includes("installed alive (acme/public)"));
    assert.match(cap.err.join("\n"), /acme\/private: probe failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("pruneLocalOrphans preserves dotfiles in .agents/skills", () => {
  const root = makeTempDir();
  try {
    fs.mkdirSync(path.join(root, ".agents", "skills", ".keep"), { recursive: true });
    const cap = captureIo({ cwd: root });
    pruneLocalOrphans(root, new Set(), cap.io);
    assert.equal(fs.existsSync(path.join(root, ".agents", "skills", ".keep")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("bin/skillsw.mjs and ./skillsw wrapper execute cleanly", () => {
  const binOut = execFileSync(process.execPath, [path.join(REPO_ROOT, "bin/skillsw.mjs"), "-v"], {
    encoding: "utf8",
  }).trim();
  assert.equal(binOut, VERSION);

  // Test ./skillsw wrapper resolves SKILLSW_ROOT and invokes `skillsw` from PATH
  const tmp = makeTempDir();
  try {
    const fakeBinDir = path.join(tmp, "bin");
    fs.mkdirSync(fakeBinDir);
    fs.symlinkSync(path.join(REPO_ROOT, "bin/skillsw.mjs"), path.join(fakeBinDir, "skillsw"));
    fs.copyFileSync(path.join(REPO_ROOT, "skillsw"), path.join(tmp, "skillsw"));
    fs.chmodSync(path.join(tmp, "skillsw"), 0o755);

    const wrapperOut = execFileSync(path.join(tmp, "skillsw"), ["-v"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${fakeBinDir}:${process.env.PATH}` },
    }).trim();
    assert.equal(wrapperOut, VERSION);

    // Test ./skillsw falls back to `npx -y github:jinsyin/skillsw` when `skillsw` is not on PATH,
    // and respects SKILLSW_SPEC and SKILLSW_VERSION overrides.
    const fakeNpxDir = path.join(tmp, "npx-bin");
    fs.mkdirSync(fakeNpxDir);
    const fakeNpx = path.join(fakeNpxDir, "npx");
    fs.writeFileSync(fakeNpx, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
    fs.chmodSync(fakeNpx, 0o755);

    const fallbackPath = `${fakeNpxDir}:/usr/bin:/bin`;
    const runFallback = (extraEnv = {}) =>
      execFileSync(path.join(tmp, "skillsw"), ["install", "--clean"], {
        encoding: "utf8",
        env: { PATH: fallbackPath, ...extraEnv },
      })
        .trim()
        .split("\n");

    assert.deepEqual(runFallback(), ["-y", "github:jinsyin/skillsw", "install", "--clean"]);
    assert.deepEqual(runFallback({ SKILLSW_SPEC: "github:jinsyin/skillsw#v0.1.0" }), [
      "-y",
      "github:jinsyin/skillsw#v0.1.0",
      "install",
      "--clean",
    ]);
    assert.deepEqual(runFallback({ SKILLSW_VERSION: "0.1.0" }), [
      "-y",
      "skillsw@0.1.0",
      "install",
      "--clean",
    ]);
    assert.deepEqual(
      runFallback({ SKILLSW_SPEC: "skillsw@latest", SKILLSW_VERSION: "0.1.0" }),
      ["-y", "skillsw@latest", "install", "--clean"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
