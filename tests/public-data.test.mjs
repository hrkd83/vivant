// Adapted from hrkd83/pi-po (MIT). See docs/public-data.md for the copyright and license.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blockedPath, checkText } from "../scripts/public-data-rules.mjs";

const source = fileURLToPath(new URL("../", import.meta.url));

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "vivant-public-data-"));
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const work = join(directory, "work");
  mkdirSync(work);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
  );
  delete env.VIVANT_PRIVATE_TERMS_FILE;
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: join(directory, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
  });

  function run(program, args, input, cwd = work) {
    const result = spawnSync(program, args, { cwd, env, input, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    return { status: result.status, output: result.stdout + result.stderr };
  }
  const git = (...args) => run("git", args);
  const scan = (...args) => run(process.execPath, ["scripts/check-public-data.mjs", ...args]);
  const write = (name, content) => writeFileSync(join(work, name), content);

  passed(git("init", "--quiet", "--initial-branch=main"));
  passed(git("config", "user.name", "Guard Test"));
  passed(git("config", "user.email", "guard@example.com"));
  passed(git("config", "core.autocrlf", "false"));
  for (const name of [
    ".githooks/pre-commit",
    ".githooks/pre-merge-commit",
    ".githooks/commit-msg",
    ".githooks/pre-push",
    "scripts/check-public-data.mjs",
    "scripts/public-data-checkpoint.mjs",
    "scripts/public-data-rules.mjs",
    "scripts/public-data-examples.json",
  ]) {
    const destination = join(work, name);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(source, name), destination);
    if (name.startsWith(".githooks/")) chmodSync(destination, 0o755);
  }
  passed(scan("install"));
  write(".gitignore", "/.local/\n");
  passed(git("add", "--", ".gitignore"));
  passed(git("commit", "--quiet", "-m", "Add local exclusions"));
  return { directory, work, git, scan, write, env, run };
}

function passed(result) {
  assert.equal(result.status, 0, "Expected the local Git operation to pass");
}

function blocked(result, sensitiveValue) {
  assert.notEqual(result.status, 0, "Expected the public data check to reject this input");
  assert.ok(result.output.includes("Public data check blocked"), "Expected a policy finding");
  if (sensitiveValue) {
    assert.ok(!result.output.includes(sensitiveValue), "The check printed the sensitive value");
  }
}

function syntheticToken() {
  return ["gh", "p_", randomBytes(18).toString("hex")].join("");
}

test("pre-commit checks the staged contents, including public example files", (t) => {
  const { git, write } = fixture(t);
  const name = ".env.example";
  const token = syntheticToken();
  write(name, "SCIM_TOKEN=\n");
  passed(git("add", "--", name));
  write(name, `SCIM_TOKEN=${token}\n`);
  passed(git("commit", "--quiet", "-m", "Add a blank example"));

  passed(git("add", "--", name));
  write(name, "SCIM_TOKEN=\n");
  blocked(git("commit", "--quiet", "-m", "Update the example"), token);
});

test("pre-commit rejects forced private paths and secrets in UTF-16 text", (t) => {
  const { work, git, write } = fixture(t);
  mkdirSync(join(work, ".local"));
  write(".local/notes.md", "");
  passed(git("add", "-f", "--", ".local/notes.md"));
  blocked(git("commit", "--quiet", "-m", "Add an empty private file"));
  passed(git("rm", "--cached", "--", ".local/notes.md"));

  const name = "配備 メモ.txt";
  const token = syntheticToken();
  write(name, Buffer.from(`\uFEFF${token}\r\n`, "utf16le"));
  passed(git("add", "--", name));
  blocked(git("commit", "--quiet", "-m", "Add UTF-16 notes"), token);
});

test("commit-msg checks the body without printing the matching value", (t) => {
  const { git } = fixture(t);
  const token = syntheticToken();
  blocked(git("commit", "--allow-empty", "-m", "Public subject", "-m", token), token);
});

test("pre-merge-commit rejects an unsafe automatically merged tree", (t) => {
  const { git, write } = fixture(t);
  const token = syntheticToken();
  passed(git("switch", "-c", "topic"));
  write("incoming.txt", token);
  passed(git("add", "--", "incoming.txt"));
  passed(git("-c", "core.hooksPath=empty-hooks", "commit", "--quiet", "-m", "Incoming file"));
  passed(git("switch", "main"));
  const initial = git("rev-parse", "HEAD").output;
  blocked(git("merge", "--quiet", "--no-ff", "-m", "Merge incoming work", "topic"), token);
  assert.equal(git("rev-parse", "HEAD").output, initial);
});

test("local data paths remain blocked after forced staging and examples are checked", () => {
  for (const name of [
    ".local/dev/params.local.json", ".azure/dev/.env", ".data/ai.json", ".private/state",
    "params/dev.json", "infra/main.json", "infra/modules/common/output.json", "sample.bicepparam",
    "local.db", "private.key", ".env.live", "other/private.sqlite3", "docs/evaluations/run.md",
  ]) assert.ok(blockedPath(name));
  assert.equal(blockedPath("infra/main.bicepparam"), undefined);
  const sample = "params/dev.example.json";
  assert.equal(blockedPath(sample), undefined);
  const text = readFileSync(join(source, sample), "utf8");
  assert.deepEqual(checkText(text, sample), []);
  assert.ok(checkText(text + "\n" + randomUUID(), sample).some(({ rule }) => rule === "cloud-identifier"));
  assert.ok(checkText(text + "\n" + ["10", "2", "3", "4"].join("."), sample)
    .some(({ rule }) => rule === "ip-address"));
});

test("Foundry IQ built-in role IDs match only the reviewed deployment and verification lines", () => {
  for (const path of ["infra/modules/services/knowledge.bicep", "scripts/check-azure-infra.mjs"]) {
    const text = readFileSync(join(source, path), "utf8");
    assert.deepEqual(checkText(text, path), []);
    const added = text + "\n" + randomUUID();
    assert.ok(checkText(added, path).some(({ rule }) => rule === "cloud-identifier"));
    assert.ok(checkText(text, "unreviewed.bicep").some(({ rule }) => rule === "cloud-identifier"));
  }
});

test("PR metadata uses the same rules and invalid ranges and dictionaries stop the check", (t) => {
  const { directory, env, scan } = fixture(t);
  const token = syntheticToken();
  env.GITHUB_EVENT_PATH = join(directory, "event.json");
  writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify({
    pull_request: { head: { ref: "feature" }, base: { ref: "main" }, title: "Notes", body: token },
  }));
  blocked(scan("event"), token);
  assert.equal(scan("range", "", "").status, 2);
  env.VIVANT_PRIVATE_TERMS_FILE = join(directory, "missing.txt");
  assert.equal(scan("staged").status, 2);
});

test("checks cloud IDs, deployment hosts and private keys while accepting public examples", (t) => {
  const { git, scan, write } = fixture(t);
  const filename = "deployment.md";
  write(filename, ["<tenant-id>", "https://gateway.example.com", "-----BEGIN PUBLIC KEY-----"].join("\n"));
  passed(git("add", "--", filename));
  passed(scan("staged"));

  const samples = [
    ["cloud-identifier", randomUUID()],
    ["azure-resource-host", ["gateway", "area", "azurecontainerapps", "io"].join(".")],
    ["private-key", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
  ];
  write(filename, samples.map(([, value]) => value).join("\n"));
  passed(git("add", "--", filename));
  const result = scan("staged");
  for (const [rule, value] of samples) {
    blocked(result, value);
    assert.ok(result.output.includes(rule), "Expected rule " + rule);
  }
});

test("optional private terms are checked without disclosing the dictionary entry", (t) => {
  const { directory, env, git, scan, write } = fixture(t);
  const term = "project-" + randomBytes(8).toString("hex");
  write("notes.md", term.toUpperCase());
  passed(git("add", "--", "notes.md"));
  passed(scan("staged"));
  env.VIVANT_PRIVATE_TERMS_FILE = join(directory, "terms.txt");
  writeFileSync(env.VIVANT_PRIVATE_TERMS_FILE, term + "\n");
  const result = scan("staged");
  blocked(result, term.toUpperCase());
  assert.ok(!result.output.includes(term));
  assert.ok(result.output.includes("private-term"));
});

test("pre-push checks an intermediate commit even when the new tip is clean", (t) => {
  const { directory, git, scan, write } = fixture(t);
  const remote = join(directory, "remote.git");
  passed(git("init", "--quiet", "--bare", remote));
  passed(git("remote", "add", "local", remote));
  passed(git("push", "--quiet", "local", "main"));
  const firstCommit = git("rev-parse", "HEAD").output.trim();

  const token = syntheticToken();
  write("notes.md", token);
  passed(git("add", "--", "notes.md"));
  // Seed an older, unchecked commit in the temporary repository.
  passed(git("-c", "core.hooksPath=empty-hooks", "commit", "--quiet", "-m", "Add notes"));
  blocked(scan("tree", "HEAD"), token);
  passed(git("rm", "--", "notes.md"));
  passed(git("commit", "--quiet", "-m", "Remove notes"));
  passed(scan("tree", "HEAD"));

  blocked(git("push", "--quiet", "local", "main"), token);
  const remoteHead = git("--git-dir", remote, "rev-parse", "refs/heads/main");
  passed(remoteHead);
  assert.equal(remoteHead.output.trim(), firstCommit);
});

function checkpointFixture(t) {
  const f = fixture(t);
  const remote = join(f.directory, "official.git");
  f.env.VIVANT_TEST_UPSTREAM = remote;
  f.env.VIVANT_TEST_HISTORY_LOG = join(f.directory, "history.log");
  passed(f.git("init", "--quiet", "--bare", "--initial-branch=main", remote));
  passed(f.git("add", "--", "scripts"));
  passed(f.git("commit", "--quiet", "-m", "Track the public audit rules"));

  const oid = (ref) => {
    const result = f.git("rev-parse", "--verify", ref);
    passed(result);
    return result.output.trim();
  };
  const publish = (ref) => {
    // Fixture setup also models an old commit accepted before the hook was installed.
    passed(f.git("-c", "core.hooksPath=empty-hooks", "push", "--quiet", remote, ref));
  };
  const scan = (args, input, cwd) => {
    writeFileSync(f.env.VIVANT_TEST_HISTORY_LOG, "");
    const preload = join(source, "tests", "fixtures", "public-data-upstream.cjs");
    return f.run(process.execPath, ["--require", preload, "scripts/check-public-data.mjs", ...args], input, cwd);
  };
  const scanned = () => new Set(readFileSync(f.env.VIVANT_TEST_HISTORY_LOG, "utf8").trim().split(/\s+/));
  const push = (old) => scan(["push"], `refs/heads/main ${oid("HEAD")} refs/heads/main ${old}\n`);
  const issue = () => {
    const result = scan(["issue-checkpoint"]);
    passed(result);
    const tags = f.git("tag", "--list", "public-data-checkpoint-*");
    passed(tags);
    const name = tags.output.trim();
    assert.match(name, new RegExp(`^public-data-checkpoint-${oid("HEAD")}-[0-9a-f]{64}$`));
    assert.ok(result.output.includes(name), "Expected a publishable tag name");
    return name;
  };
  return { ...f, remote, oid, publish, scan, scanned, push, issue };
}

test("a published checkpoint bounds new history; an offline, private or changed audit rechecks it", (t) => {
  const f = checkpointFixture(t);
  const term = "archived-" + randomBytes(8).toString("hex");
  f.write("sample.md", term);
  passed(f.git("add", "sample.md"));
  passed(f.git("commit", "--quiet", "-m", "Add a public sample"));
  const archived = f.oid("HEAD");
  passed(f.git("rm", "--", "sample.md"));
  passed(f.git("commit", "--quiet", "-m", "Retire the sample"));
  const checkpoint = f.oid("HEAD");
  f.publish("main");
  const name = f.issue();
  assert.ok(f.scanned().has(archived), "Issuing the first checkpoint must inspect all ancestors");
  const ref = "refs/tags/" + name;
  const originalTag = f.oid(ref);
  assert.notEqual(originalTag, checkpoint);
  assert.equal(f.oid(ref + "^{commit}"), checkpoint);
  f.publish(ref);
  assert.equal(f.issue(), name);
  assert.equal(f.oid(ref), originalTag);
  passed(f.git("tag", "-d", name));
  assert.notEqual(f.scan(["issue-checkpoint"]).status, 0);
  assert.equal(f.git("tag", "--list").output.trim(), "");
  const tag = f.git("cat-file", "tag", originalTag);
  passed(tag);
  const retagged = f.run("git", ["mktag"], tag.output.replace(/^tagger Guard Test /m, "tagger Other Test "));
  passed(retagged);
  const differentTag = retagged.output.trim();
  assert.notEqual(differentTag, originalTag);
  passed(f.git("update-ref", ref, differentTag));
  assert.notEqual(f.scan(["issue-checkpoint"]).status, 0);
  assert.equal(f.oid(ref), differentTag, "An existing conflicting tag must remain untouched");
  passed(f.git("update-ref", ref, originalTag, differentTag));

  passed(f.git("commit", "--allow-empty", "--quiet", "-m", "Change after the audit"));
  const next = f.oid("HEAD");
  passed(f.push(checkpoint));
  assert.ok(f.scanned().has(next));
  assert.ok(!f.scanned().has(archived), "A verified checkpoint should exclude old history");

  passed(f.scan(["all-history"]));
  assert.ok(f.scanned().has(archived), "The manual full audit must ignore every checkpoint");
  f.env.VIVANT_TEST_UPSTREAM = join(f.directory, "missing.git");
  passed(f.push(checkpoint));
  assert.ok(f.scanned().has(archived), "An unavailable authority requires a full local scan");
  f.env.VIVANT_TEST_UPSTREAM = f.remote;
  const rewrite = "url." + pathToFileURL(f.remote).href + ".insteadOf";
  passed(f.git("config", rewrite, "https://github.com/hrkd83/vivant.git"));
  passed(f.push(checkpoint));
  assert.ok(f.scanned().has(archived), "A rewrite of the canonical URL must not confer trust");
  passed(f.git("config", "--unset", rewrite));

  f.env.VIVANT_PRIVATE_TERMS_FILE = join(f.directory, "terms.txt");
  writeFileSync(f.env.VIVANT_PRIVATE_TERMS_FILE, term);
  blocked(f.push(checkpoint), term);
  delete f.env.VIVANT_PRIVATE_TERMS_FILE;
  appendFileSync(join(f.work, "scripts", "public-data-rules.mjs"), "\n// Updated rules.\n");
  passed(f.push(checkpoint));
  assert.ok(f.scanned().has(archived), "A new rules digest must invalidate the old checkpoint");
  passed(f.git("restore", "--", "scripts/public-data-rules.mjs"));

  passed(f.git("update-ref", ref, differentTag, originalTag));
  passed(f.push(checkpoint));
  assert.ok(f.scanned().has(archived), "The local annotated tag must match the published tag object");
});

test("a historical finding on a merged side branch blocks push and checkpoint issuance", (t) => {
  const f = checkpointFixture(t);
  const fork = f.oid("HEAD");
  passed(f.git("commit", "--allow-empty", "--quiet", "-m", "Main audit target"));
  const checkpoint = f.oid("HEAD");
  f.publish("main");
  const name = f.issue();
  f.publish("refs/tags/" + name);
  passed(f.git("switch", "-c", "side", fork));
  const token = syntheticToken();
  f.write("notes.md", token);
  passed(f.git("add", "notes.md"));
  passed(f.git("-c", "core.hooksPath=empty-hooks", "commit", "--quiet", "-m", "Add notes"));
  passed(f.git("rm", "--", "notes.md"));
  passed(f.git("commit", "--quiet", "-m", "Remove notes"));
  passed(f.git("switch", "main"));
  passed(f.git("merge", "--quiet", "--no-ff", "-m", "Merge side branch", "side"));
  blocked(f.push(checkpoint), token);
  f.publish("main");
  blocked(f.scan(["issue-checkpoint"]), token);
  assert.equal(f.git("tag", "--list").output.trim(), name);
});

test("issuance requires the published main, its rules and a complete checkout", (t) => {
  const f = checkpointFixture(t);
  f.publish("main");
  passed(f.git("switch", "-c", "topic"));
  assert.notEqual(f.scan(["issue-checkpoint"]).status, 0);
  passed(f.git("switch", "main"));
  appendFileSync(join(f.work, "scripts", "public-data-rules.mjs"), "\n// Uncommitted rules.\n");
  assert.notEqual(f.scan(["issue-checkpoint"]).status, 0);
  passed(f.git("restore", "--", "scripts/public-data-rules.mjs"));
  passed(f.git("commit", "--quiet", "--allow-empty", "-m", "Unpublished change"));
  assert.notEqual(f.scan(["issue-checkpoint"]).status, 0);
  assert.equal(f.git("tag", "--list").output.trim(), "");

  const shallow = join(f.directory, "shallow");
  passed(f.git("clone", "--quiet", "--depth", "1", pathToFileURL(f.remote).href, shallow));
  assert.notEqual(f.scan(["all-history"], undefined, shallow).status, 0);
  assert.notEqual(f.scan(["issue-checkpoint"], undefined, shallow).status, 0);
  assert.equal(f.git("-C", shallow, "tag", "--list").output.trim(), "");
});
