// Adapted from hrkd83/pi-po (MIT). See docs/public-data.md for the copyright and license.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { blockedPath, checkText } from "./public-data-rules.mjs";
import { issueCheckpoint, prepareCheckpoint, verifiedCheckpoint } from "./public-data-checkpoint.mjs";

// Only public media from VIVANT's original commit, at the exact published paths.
const reviewedAssets = {
  "art/hayato/Hayato-call.mp4": "fb115e155237c7256445a0d23790074c0d673b9104db128c2c643b262b5f6977",
  "art/hayato/Hayato-entrance.mp4": "d2c61ad39b05a1ee12344971f6658a3e26861927885b49d96684bd636b36cf5b",
  "docs/assets/management-cockpit.png": "fc3ae54d9308e0db284b40c3b0adcd0b68fad4136a31a6db0b73f18d2f69f76e",
  "docs/assets/management-office.png": "f06eae09f218617e151f64f5ca3aafed5917f490e9a51b72e9448aaacf45f6c3",
  "docs/assets/management-org.png": "50d1e7bf87a8db19b39a321ada986e0d593dadef70fcf091753438485c2371e7",
  "docs/assets/members/mizuno.png": "c021e13ad1e99c8a0020e28089f32326b61befbcae247f096ea7d93945104b1b",
  "docs/assets/members/sanada.png": "38d10565376c116a1b1cde5d0241be11c204663fb203faf6c0491b22e3f35386",
  "docs/assets/vivant-workforce.png": "37bfd88b93ebea0c396c42dfc9d1125ea7e516e3a86d58a701a003d6c02c8ce7",
  "public/preview.wav": "8b1b35566b493f759aa974027b49f5a7b023d46e597838c012ec0fd68d00236a",
  "src/hayato.png": "2ee2d0d134d2b0230ee913bc1b3d40cf6138f9a1025527372f53595101f42979"
};

const maxFileBytes = 4 * 1024 * 1024;
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const pendingBlobs = new Map();
const checkedCommits = new Set();
let privateTerms = [];
let failures = 0;
let fileCount = 0;

function runGit(args, input) {
  return spawnSync("git", ["--no-replace-objects", ...args], { input, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
}

function git(args, input) {
  const result = runGit(args, input);
  if (result.status !== 0) throw new Error("Git read failed");
  return result.stdout;
}

function report(rule, location, line) {
  // A filename, ref, Git identity or offending line may itself contain the secret.
  if (failures < 30) console.error("Public data check:", rule, "in", location, line ? "line " + line : "");
  failures++;
}

function inspectText(text, path, location) {
  for (const { rule, line } of checkText(text, path)) report(rule, location, line);
  if (privateTerms.length) {
    const lines = text.toLowerCase().split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (privateTerms.some((term) => line.includes(term))) report("private-term", location, index + 1);
    }
  }
}

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  return utf8.decode(bytes);
}

function collect(blob, mode, path) {
  const location = "file #" + (++fileCount);
  const pathRule = blockedPath(path);
  if (pathRule) {
    report(pathRule, location);
    return;
  }
  inspectText(path, "", location + " (name)");
  if (mode !== "100644" && mode !== "100755") {
    report("unreviewed-file-type", location);
    return;
  }
  if (!pendingBlobs.has(blob)) pendingBlobs.set(blob, new Map());
  const paths = pendingBlobs.get(blob);
  if (!paths.has(path)) paths.set(path, location);
}

function collectEntries(commit) {
  const output = commit
    ? git(["ls-tree", "-r", "-z", "--full-tree", commit])
    : git(["ls-files", "--stage", "-z"]);
  for (const entry of utf8.decode(output).split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [mode, second, third] = entry.slice(0, tab).split(" ");
    const blob = commit ? third : second;
    if (tab < 0 || !oidPattern.test(blob) || (!commit && third !== "0")) throw new Error("Invalid Git entry");
    collect(blob, mode, entry.slice(tab + 1));
  }
}

function inspectBlob(bytes, paths) {
  let content;
  try {
    content = decode(bytes);
  } catch {
    // Non-text content must match a reviewed asset at the exact path.
  }
  if (content === undefined || content.includes("\0")) {
    const hash = createHash("sha256").update(bytes).digest("hex");
    for (const [path, location] of paths) {
      if (reviewedAssets[path] !== hash) report("unreviewed-binary", location);
    }
  } else {
    for (const [path, location] of paths) inspectText(content, path, location);
  }
}

function inspectPendingBlobs() {
  const ids = [...pendingBlobs.keys()];
  if (!ids.length) return;
  const sizes = git(["cat-file", "--batch-check=%(objectsize)"], ids.join("\n") + "\n")
    .toString("ascii").trimEnd().split("\n");
  if (sizes.length !== ids.length) throw new Error("Incomplete Git object list");
  const readable = ids.filter((id, i) => {
    if (!/^\d+$/.test(sizes[i])) throw new Error("Missing Git object");
    if (Number(sizes[i]) <= maxFileBytes) return true;
    // One of the published videos is larger than the ordinary file limit.
    // It still needs to pass the exact path + content digest check.
    if (Number(sizes[i]) <= 6 * 1024 * 1024 &&
        [...pendingBlobs.get(id).keys()].every(path => Object.hasOwn(reviewedAssets, path))) return true;
    for (const location of pendingBlobs.get(id).values()) report("oversize-file", location);
    return false;
  });

  for (let start = 0; start < readable.length; start += 10) {
    const chunk = readable.slice(start, start + 10);
    const output = git(["cat-file", "--batch"], chunk.join("\n") + "\n");
    let cursor = 0;
    for (const id of chunk) {
      const end = output.indexOf(10, cursor);
      const [oid, type, size] = output.toString("ascii", cursor, end).split(" ");
      if (end < cursor || oid !== id || type !== "blob" || !/^\d+$/.test(size)) throw new Error("Invalid Git object");
      const next = end + 1 + Number(size);
      if (output[next] !== 10) throw new Error("Incomplete Git object");
      inspectBlob(output.subarray(end + 1, next), pendingBlobs.get(id));
      cursor = next + 1;
    }
  }
}

function checkCommit(commit) {
  if (checkedCommits.has(commit)) return;
  checkedCommits.add(commit);
  const location = "commit metadata #" + checkedCommits.size;
  const metadata = utf8.decode(git(["show", "-s", "--no-notes", "--no-show-signature",
    "--format=%an <%ae>%n%cn <%ce>%n%B", commit]));
  for (const identity of metadata.split("\n", 2)) inspectEmailForm(identity, location);
  inspectText(metadata, "", location);
  collectEntries(commit);
}

function target(revision) {
  let oid = git(["rev-parse", "--verify", "--end-of-options", revision + "^{object}"]).toString("ascii").trim();
  while (oidPattern.test(oid)) {
    const kind = git(["cat-file", "-t", oid]).toString("ascii").trim();
    if (kind === "commit") return oid;
    if (kind !== "tag") break;
    const tag = utf8.decode(git(["cat-file", "-p", oid]));
    inspectTag(tag);
    oid = tag.split("\n", 1)[0].replace(/^object /, "");
  }
  throw new Error("Expected a commit or tag pointing to a commit");
}

function scanHistory(tips, exclude) {
  if (git(["rev-parse", "--is-shallow-repository"]).toString().trim() !== "false") throw new Error("Incomplete history");
  const grafts = git(["rev-parse", "--git-path", "info/grafts"]).toString().trim();
  if (process.env.GIT_GRAFT_FILE || (existsSync(grafts) && readFileSync(grafts, "utf8").trim())) {
    throw new Error("History contains grafts");
  }
  const revisions = [...tips];
  if (exclude) revisions.push("^" + exclude);
  const list = git(["rev-list", "--stdin"], revisions.join("\n") + "\n").toString("ascii").trimEnd();
  for (const commit of list.split("\n")) {
    if (commit) checkCommit(commit);
  }
}

// The event base bounds a CI change. Only an official checkpoint can bound a local audit.
function checkRange(base, head) {
  if (/^0+$/.test(head)) return;
  const tip = target(head);
  let previous;
  if (!/^0+$/.test(base)) {
    // The remote's old tip may not be available locally after a force-push.
    const old = runGit(["rev-parse", "--verify", "--end-of-options", base + "^{commit}"]);
    if (old.status === 0) previous = old.stdout.toString("ascii").trim();
  }
  scanHistory([tip], previous);
  checkCommit(tip);
}

function repositoryTips() {
  const tips = new Set([target("HEAD")]);
  const listing = git(["for-each-ref", "--format=%(refname) %(objectname) %(objecttype)",
    "refs/heads/", "refs/remotes/", "refs/tags/"]);
  for (const row of utf8.decode(listing).trimEnd().split("\n")) {
    if (!row) continue;
    const [ref, oid, type] = row.split(" ");
    if (!oidPattern.test(oid)) throw new Error("Invalid ref");
    inspectText(ref, "", "ref name");
    tips.add(type === "commit" ? oid : target(oid));
  }
  return tips;
}

function inspectTag(raw) {
  const tagger = raw.split("\n\n", 1)[0].split("\n").find((line) => line.startsWith("tagger "));
  if (tagger) inspectEmailForm(tagger, "tag identity");
  inspectText(raw, "", "tag");
  return failures === 0;
}

function audit(tips, useCheckpoint, tip) {
  const baseline = useCheckpoint && !process.env.VIVANT_PRIVATE_TERMS_FILE ? verifiedCheckpoint(tip) : null;
  scanHistory(tips, baseline);
  console.log(baseline ? "History since verified checkpoint " + baseline : "Checking full reachable history.");
}

function inspectEmailForm(identity, location) {
  // Git can infer an address containing the computer name or "(none)".
  if (!/<[^<>\s@]+@[^<>\s@]+\.[a-z]{2,}>/i.test(identity)) report("local-git-email", location);
}

function inspectIdentity() {
  for (const field of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    const identity = utf8.decode(git(["var", field]));
    inspectEmailForm(identity, "Git identity");
    inspectText(identity, "", "Git identity");
  }
  const branch = runGit(["symbolic-ref", "--quiet", "HEAD"]);
  if (branch.status === 0) inspectText(utf8.decode(branch.stdout), "", "branch");
  else if (branch.status !== 1) throw new Error("Could not read branch");
}

function installHooks() {
  for (const name of ["pre-commit", "pre-merge-commit", "commit-msg", "pre-push"]) {
    const path = ".githooks/" + name;
    if (!lstatSync(path).isFile() || !readFileSync(path, "utf8").startsWith("#!/bin/sh\n")) {
      throw new Error("Invalid hook");
    }
    accessSync(path, constants.X_OK);
  }
  const configured = runGit(["config", "--get", "core.hooksPath"]);
  if (configured.status === 0 && configured.stdout.toString().trim() === ".githooks") return;
  const hooks = git(["rev-parse", "--git-path", "hooks"]).toString().trim();
  if (configured.status !== 1 || (existsSync(hooks) && readdirSync(hooks).some((name) => !name.endsWith(".sample")))) {
    console.error("Existing Git hooks detected. Integrate .githooks with the current hooks before enabling.");
    process.exitCode = 1;
    return;
  }
  git(["config", "--local", "core.hooksPath", ".githooks"]);
  console.log("Enabled .githooks for this checkout.");
}

function main([command, ...args]) {
  if (command === "install" && !args.length) return installHooks();
  const dictionary = process.env.VIVANT_PRIVATE_TERMS_FILE;
  if (dictionary) privateTerms = utf8.decode(readFileSync(dictionary)).toLowerCase()
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

  let checkpoint;
  if (command === "staged" && !args.length) {
    collectEntries();
    inspectIdentity();
  } else if (command === "message" && args.length === 1) {
    inspectText(decode(readFileSync(args[0])), "", "commit message");
    inspectIdentity();
  } else if (command === "tree" && args.length <= 1) {
    checkCommit(target(args[0] || "HEAD"));
  } else if (command === "range" && args.length === 2) {
    if (!args.every(arg => oidPattern.test(arg)) || /^0+$/.test(args[1])) throw new Error("Invalid range");
    checkRange(...args);
  } else if (command === "event" && !args.length) {
    const event = JSON.parse(utf8.decode(readFileSync(process.env.GITHUB_EVENT_PATH)));
    if (event.pull_request) {
      const { head, base, title, body } = event.pull_request;
      for (const value of [head.ref, base.ref, title, body ?? ""]) inspectText(value, "", "PR metadata");
    } else if (event.merge_group) {
      inspectText(event.merge_group.head_ref, "", "merge group");
    } else if (typeof event.ref === "string") {
      inspectText(event.ref, "", "push ref");
    } else throw new Error("Unexpected event");
  } else if (command === "all-history" && !args.length) {
    audit(repositoryTips(), false);
  } else if (command === "issue-checkpoint" && !args.length) {
    checkpoint = prepareCheckpoint();
    audit([checkpoint.commit], true, checkpoint.commit);
    checkCommit(checkpoint.commit);
  } else if (command === "push" && !args.length) {
    const tips = repositoryTips();
    for (const update of utf8.decode(readFileSync(0)).trim().split("\n")) {
      if (!update) continue;
      const [localRef, head, remoteRef, base, ...rest] = update.trim().split(/\s+/);
      if (rest.length || !oidPattern.test(head) || !oidPattern.test(base)) throw new Error("Malformed pre-push input");
      inspectText(localRef + "\n" + remoteRef, "", "push ref");
      if (!/^0+$/.test(head)) {
        const tip = target(head);
        tips.add(tip);
        checkCommit(tip);
      }
    }
    audit(tips, true);
  } else {
    throw new Error("Invalid arguments");
  }
  inspectPendingBlobs();
  if (!failures && checkpoint) {
    const name = issueCheckpoint(checkpoint, inspectTag);
    console.log(name);
  }
  if (failures) {
    console.error("Public data check blocked (" + failures + " findings). Values and paths are hidden.");
    process.exitCode = 1;
  } else {
    console.log("Public data check passed.");
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  if (error.code === "CHECKPOINT_TAG_CONFLICT") {
    console.error("Fetch the official checkpoint tags and verify the local tag before retrying (see docs/public-data.md).");
  } else {
    console.error("Public data check could not complete. Check the command, Git objects/history and optional dictionary.");
  }
  process.exitCode = 2;
}
