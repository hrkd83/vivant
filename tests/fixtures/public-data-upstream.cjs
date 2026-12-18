// Adapted from hrkd83/pi-po (MIT). See docs/public-data.md for the copyright and license.
// Only the isolated checkpoint tests load this file into the scanner's Node process.
// Keep the canonical URL validation in the real program and serve its refs from a local bare repo.
const childProcess = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

const spawn = childProcess.spawnSync;
childProcess.spawnSync = function (program, args, options) {
  if (program !== "git") return spawn(program, args, options);
  if (args.includes("ls-remote") && !args.includes("--get-url")) {
    const url = "https://github.com/hrkd83/vivant.git";
    if (!args.includes(url)) throw new Error("Unexpected lookup destination in test");
    args = args.map((argument) => argument === url ? process.env.VIVANT_TEST_UPSTREAM : argument);
    // The production lookup restricts Git to HTTPS. This redirected lookup is file-only.
    options = { ...options, env: { ...options.env, GIT_ALLOW_PROTOCOL: "file" } };
  }
  const result = spawn(program, args, options);
  if (args.includes("rev-list") && result.status === 0) {
    appendFileSync(process.env.VIVANT_TEST_HISTORY_LOG, result.stdout);
  }
  return result;
};
syncBuiltinESMExports();
