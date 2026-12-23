// Adapted from hrkd83/pi-po (MIT). See docs/public-data.md for the copyright and license.
import { createHash } from "node:crypto";
import reviewed from "./public-data-examples.json" with { type: "json" };

// Exact source lines from VIVANT's public examples, test doubles, network
// constants and retail meter catalogue. A changed line, rule or path is new.
function omitReviewedExamples(path, lines, findings) {
  if (!path || !Object.hasOwn(reviewed, path)) return findings;
  const groups = Object.groupBy(findings, ({ rule }) => rule);
  const accepted = new Set();
  for (const [rule, matches] of Object.entries(groups)) {
    const sample = matches.map(({ line }) => lines[line - 1]).join("\n");
    const digest = createHash("sha256").update(sample).digest("hex");
    if (reviewed[path][rule]?.includes(digest)) accepted.add(rule);
  }
  return findings.filter(({ rule }) => !accepted.has(rule));
}

// Check committed names before opening their contents, including force-added files.
export function blockedPath(path) {
  const name = path.replaceAll("\\", "/").toLowerCase();
  const parts = name.split("/");
  const file = parts.at(-1);
  if (parts.some((part) => [".local", ".private", ".data", ".azure", ".aws", ".ssh", ".gnupg",
      ".secrets", ".kube", ".terraform", ".tools", ".venv", "node_modules", "coverage",
      "playwright-report", "test-results"].includes(part)) || name.startsWith("docs/evaluations/")) {
    return "private-directory";
  }
  if ((/^\.env(?:$|\.)|\.env$/.test(file) || file === ".envrc") &&
      path !== ".env.example") {
    return "environment-file";
  }
  if (/\.(?:p8|p12|pfx|pem|key|cer|crt|csr|certsigningrequest|mobileprovision|provisionprofile|jks|keystore|ipa|apk|aab)$/.test(file) ||
      parts.some((part) => part.endsWith(".xcarchive")) || /^id_(?:rsa|ed25519|ecdsa|dsa)$/.test(file)) {
    return "signing-material";
  }
  if (/^(?:credentials(?:\.json)?|\.netrc|_netrc|\.npmrc|\.pypirc|\.git-credentials|ai\.json|model[-_]?profile\.json|(?:hayato|specialist)[-_]?bindings?\.json)$/.test(file) ||
      /(?:^|\.)(?:parameters\.json|local\.(?:json|ya?ml)|tfstate.*|tfvars(?:\.json)?|log|kdbx|sqlite.*|db(?:-.*)?|dump|backup|bak)$/.test(file) ||
      (/\.bicepparam(?:\.local)?$/.test(file) && path !== "infra/main.bicepparam") ||
      (name.startsWith("params/") && file.endsWith(".json") && !/^params\/(?:params\.schema|(?:dev|stg|prod)\.example)\.json$/.test(path)) ||
      name === "infra/main.json" || (name.startsWith("infra/") && file.endsWith(".snapshot.json")) ||
      (/^infra\/(?:azure|modules)\//.test(name) && file.endsWith(".json"))) {
    return "environment-artifact";
  }
}

const markers = [
  ["private-key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["provider-token", /\b(?:sk-(?:(?:proj|svcacct)-)?[A-Za-z0-9_-]{32,}|xox[baprs]-[A-Za-z0-9-]{20,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["authorization-header", /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/-]{16,}={0,2}(?![\w-])/i],
  ["azure-sas", /(?:[?&]|&amp;)sig=[A-Za-z0-9+/%_-]{12,}/i],
  ["local-home", /(?<![\w:/.])(?:[a-z]:[\\/]+(?:users|documents and settings)[\\/]+|\/(?:Users|home)\/)[\p{L}\d._-]+/iu],
  ["storage-credential", /\b(?:AccountKey|SharedAccessKey)\s*=\s*[A-Za-z0-9+/]{24,}={0,2}/i],
  ["internal-host", /\b(?:[a-z\d-]+\.)+(?:corp|internal|lan)(?![\w.-])/i],
  ["credential-url", /\bhttps?:\/\/[A-Za-z0-9._~%+-]+@[a-z\d.-]+/i],
];

// Microsoft publishes the GUIDs for the built-in AcrPull and Foundry Agent Consumer roles.
const roles = new Map([
  ["infra/azure/runtime.bicep", ["7f951dda", "4ed3", "4680", "a7ca", "43fe172d538d"].join("-")],
  ["infra/azure/app.bicep", ["eed3b665", "ab3a", "47b6", "8f48", "c9382fb1dad6"].join("-")],
]);
roles.set("infra/modules/container-apps/runtime.bicep", roles.get("infra/azure/runtime.bicep"));
roles.set("infra/modules/container-apps/app.bicep", roles.get("infra/azure/app.bicep"));
const guid = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
const syntheticGuid = /^0{8}-0{4}-(?:0{4}|4000)-(?:0{4}|8000)-0{10}\d{2}$/;
const email = /[\w.%+-]+@([a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,})\b/gi;
const credentialUrl = /\b(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?|rediss?|amqps?|mysql):\/\/([^/\s@:]+):([^@/\s]+)@([a-z\d.-]+)/gi;
const azureHost = /\b[a-z\d-]+(?:\.[a-z\d-]+)*\.(?:azurecontainerapps\.io|azurecr\.io|azurewebsites\.net|onmicrosoft\.com|azure-api\.net|azurefd\.net|database\.windows\.net|postgres\.database\.azure\.com|vault\.azure\.net|(?:services\.ai|openai|cognitiveservices|search)\.azure\.com|(?:blob|file|queue|table)\.core\.windows\.net)\b/gi;

function exampleDomain(domain) {
  return /^(?:localhost|(?:[\w-]+\.)*(?:example\.(?:com|net|org|jp)|test|invalid|example))$/i.test(domain);
}

const ipAddress = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g;
const assignment = /(?<![\w.-])["']?((?:[a-z0-9]+[._-])*(?:password|passwd|secret|token|api[_-]?key|account[_-]?key|access[_-]?key|secret[_-]?value)|(?:login)?clientSecret|accessToken|refreshToken|secretAccessKey)["']?[ \t]*[:=][ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|(\$\{\{[^}]*\}\}|\$\{[^}]*\}|[^\s,;}\])#]+))/gi;

function literalSecret(line, path) {
  if (path === "scripts/public-data-examples.json" && line.trim() === '"literal-secret": [') return false;
  for (const m of line.matchAll(assignment)) {
    const value = m[2] ?? m[3] ?? m[4];
    if (!value || /^(?:null|none|undefined|true|false)$/i.test(value)) continue;
    if (path === "infra/main.bicepparam" && m[4] === "localSettings.phase") continue;
    if (m[4] !== undefined && /\.(?:[cm]?[jt]sx?|rs|py|bicep|css|html|sql)$/.test(path) &&
        !/^\s*(?:export\s+)?[A-Z][A-Z_0-9]*=/.test(line)) continue;
    if (/^(?:<[^>]+>|\$[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*(?::[-?])?\}|\$\{\{[^}]*\}\})$/.test(value)) continue;
    return true;
  }
  return false;
}

export function checkText(text, path = "") {
  const findings = [];
  const lines = text.split(/\r\n?|\n/);
  for (const [i, line] of lines.entries()) {
    const rules = new Set();
    for (const [rule, pattern] of markers) if (pattern.test(line)) rules.add(rule);
    for (const [value] of line.matchAll(guid)) {
      if (!syntheticGuid.test(value) && roles.get(path) !== value.toLowerCase()) rules.add("cloud-identifier");
    }
    for (const [value, domain] of line.matchAll(email)) {
      if (exampleDomain(domain) || domain.toLowerCase() === "users.noreply.github.com" ||
          value.toLowerCase() === "noreply@github.com") continue;
      rules.add("email-address");
    }
    for (const [, , password] of line.matchAll(credentialUrl)) {
      if (!/^<[^>]+>$|^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(password)) rules.add("credential-url");
    }
    if (line.match(azureHost)) rules.add("azure-resource-host");
    for (const [address] of line.matchAll(ipAddress)) {
      const [a, b, c, d] = address.split(".").map(Number);
      if (Math.max(a, b, c, d) > 255 || a === 0 || a === 127 || a >= 224) continue;
      if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) ||
          (a === 203 && b === 0 && c === 113)) continue;
      rules.add("ip-address");
    }
    if (literalSecret(line, path)) rules.add("literal-secret");
    for (const rule of rules) {
      findings.push({ rule, line: i + 1 });
    }
  }
  return omitReviewedExamples(path, lines, findings);
}
