// Adapted from hrkd83/pi-po (MIT). See docs/public-data.md for the copyright and license.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const repository = "https://github.com/hrkd83/vivant";
const remote = repository + ".git";
const mainRef = "refs/heads/main";
const prefix = "public-data-checkpoint-";
const tagRef = "refs/tags/";
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sources = ["scripts/check-public-data.mjs", "scripts/public-data-rules.mjs",
  "scripts/public-data-examples.json", "scripts/public-data-checkpoint.mjs"];

function run(args, options = {}) {
  return spawnSync("git", ["--no-replace-objects", ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options });
}

function git(args, options) {
  const result = run(args, options);
  if (result.status !== 0) throw new Error("Checkpoint Git operation failed");
  return utf8.decode(result.stdout);
}

function rulesDigest(readSource) {
  const combined = createHash("sha256");
  for (const path of sources) {
    // Git may check out these text files using CRLF on Windows.
    const text = readSource(path).replaceAll("\r\n", "\n");
    combined.update(createHash("sha256").update(text).digest());
  }
  return combined.digest("hex");
}

function workingRules() {
  return rulesDigest((path) => utf8.decode(readFileSync(new URL("../" + path, import.meta.url))));
}

function readOfficialRefs(includeTags) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GIT_ALLOW_PROTOCOL: "https" };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "GIT_SSL_NO_VERIFY") delete env[key];
  }
  const options = { env, timeout: 10_000 };
  if (git(["ls-remote", "--get-url", remote], options).trimEnd() !== remote) {
    throw new Error("Official checkpoint URL was rewritten");
  }
  const patterns = includeTags ? [mainRef, tagRef + prefix + "*"] : [mainRef];
  const output = git(["-c", "http." + remote + ".sslVerify=true",
    "-c", "http." + remote + ".followRedirects=false", "-c", "http." + remote + ".extraHeader=",
    "-c", "credential.helper=", "-c", "credential.interactive=never",
    "ls-remote", "--refs", remote, ...patterns], options);
  const refs = new Map();
  for (const line of output.trimEnd().split(/\r?\n/)) {
    const [oid, ref, ...extra] = line.split("\t");
    if (extra.length || !oidPattern.test(oid) || !ref || refs.has(ref) ||
        (ref !== mainRef && !(includeTags && ref.startsWith(tagRef + prefix)))) {
      throw new Error("Invalid official refs");
    }
    refs.set(ref, oid);
  }
  if (!refs.has(mainRef)) throw new Error("Official main unavailable");
  return refs;
}

function annotation(rules) {
  return JSON.stringify({ format: "vivant-public-data-v1", repository, ref: mainRef, rulesSha256: rules }) + "\n";
}

function validTag(raw, name, rules) {
  const commit = name.slice(prefix.length, -(rules.length + 1));
  if (!oidPattern.test(commit) || name !== prefix + commit + "-" + rules) return false;
  const header = "object " + commit + "\ntype commit\ntag " + name + "\ntagger ";
  const boundary = raw.indexOf("\n\n");
  const tagger = raw.slice(header.length, boundary);
  return boundary > header.length && raw.startsWith(header) &&
    /^[^\x00-\x1f<>\x7f]+ <[^<>\s]+> \d+ [+-]\d{4}$/.test(tagger) && raw.slice(boundary + 2) === annotation(rules);
}

function tagConflict() {
  const error = new Error("Fetch the official checkpoint tags and verify the local tag before retrying");
  error.code = "CHECKPOINT_TAG_CONFLICT";
  return error;
}

function localTag(ref) {
  // --verify requires the full ref, and never DWIM-resolves an abbreviated name.
  const result = run(["show-ref", "--verify", "--quiet", ref]);
  if (result.status === 1) return null;
  if (result.status !== 0) throw new Error("Could not inspect local checkpoint ref");
  const oid = git(["rev-parse", "--verify", ref]).trimEnd();
  if (!oidPattern.test(oid) || git(["cat-file", "-t", oid]).trimEnd() !== "tag") throw tagConflict();
  return { oid, raw: git(["cat-file", "tag", oid]) };
}

function ancestor(commit, tip) {
  const result = run(["merge-base", "--is-ancestor", commit, tip]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error("Could not establish checkpoint ancestry");
}

// A checkpoint can exclude only its own ancestry from the caller's rev-list.
// Keep an independently supplied tip (including another parent of a merge) in the walk.
export function verifiedCheckpoint(tip) {
  try {
    if (tip !== undefined && !oidPattern.test(tip)) return null;
    const rules = workingRules();
    const refs = git(["for-each-ref", "--format=%(refname) %(objectname) %(objecttype)", tagRef + prefix + "*-" + rules]).trimEnd();
    if (!refs) return null;
    const official = readOfficialRefs(true);
    const main = official.get(mainRef);
    let selected = null;
    for (const line of refs.split(/\r?\n/)) {
      const [ref, oid, type] = line.split(" ");
      if (type !== "tag" || !oidPattern.test(oid) || official.get(ref) !== oid) continue;
      const name = ref.slice(tagRef.length);
      const raw = git(["cat-file", "tag", oid]);
      if (!validTag(raw, name, rules)) continue;
      const commit = name.slice(prefix.length, -(rules.length + 1));
      if (git(["cat-file", "-t", commit]).trimEnd() !== "commit") continue;
      if (ancestor(commit, main) && (!tip || ancestor(commit, tip)) && (!selected || ancestor(selected, commit))) {
        selected = commit;
      }
    }
    return selected;
  } catch {
    // Offline, incomplete history or malformed data cannot confer trust.
    return null;
  }
}

function checkMain(includeTags) {
  if (git(["symbolic-ref", "--quiet", "HEAD"]).trimEnd() !== mainRef ||
      git(["rev-parse", "--is-shallow-repository"]).trimEnd() !== "false") {
    throw new Error("Checkpoint issuance requires a complete checkout on main");
  }
  const refs = readOfficialRefs(includeTags);
  const commit = refs.get(mainRef);
  if (git(["rev-parse", "--verify", "HEAD^{commit}"]).trimEnd() !== commit) throw new Error("Local main differs from official main");
  const rules = workingRules();
  if (rules !== rulesDigest((path) => git(["show", commit + ":" + path]))) throw new Error("Local rules differ from official main");
  const name = prefix + commit + "-" + rules;
  return { commit, rules, name, published: refs.get(tagRef + name) };
}

export function prepareCheckpoint() {
  const { commit, rules, name } = checkMain(false);
  return { commit, rules, name };
}

export function issueCheckpoint(prepared, inspectTag) {
  const { commit, rules, name } = prepared;
  if (!oidPattern.test(commit) || !/^[0-9a-f]{64}$/.test(rules) || name !== prefix + commit + "-" + rules) {
    throw new Error("Invalid checkpoint request");
  }
  const ref = tagRef + name;
  // Recheck the official tip and rules after the history scan. The same lookup
  // also tells us whether another maintainer has already published this name.
  const current = checkMain(true);
  if (current.name !== name) throw new Error("Checkpoint inputs changed during inspection");
  const existing = localTag(ref);
  if (current.published && current.published !== existing?.oid) throw tagConflict();
  const raw = existing?.raw ?? ("object " + commit + "\ntype commit\ntag " + name + "\ntagger " +
    git(["var", "GIT_COMMITTER_IDENT"]).trimEnd() + "\n\n" + annotation(rules));
  if (!validTag(raw, name, rules) || inspectTag(raw) !== true) throw new Error("Checkpoint tag did not pass inspection");
  if (existing) return name;
  const oid = git(["mktag"], { input: raw }).trimEnd();
  if (!oidPattern.test(oid)) throw new Error("Invalid checkpoint tag object");
  if (run(["update-ref", ref, oid, ""]).status !== 0) {
    // Another issuer may have published the same result locally while we scanned.
    const concurrent = localTag(ref);
    if (!concurrent || !validTag(concurrent.raw, name, rules) || inspectTag(concurrent.raw) !== true) {
      throw new Error("Could not create checkpoint tag");
    }
  }
  return name;
}
