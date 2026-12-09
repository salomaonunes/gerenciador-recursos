'use strict';
const { execFile } = require('node:child_process');

/** Executa um comando sem shell e devolve { stdout, stderr, code }. Nunca rejeita. */
function run(cmd, args = [], { timeout = 30_000, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        stdout: String(stdout || ''),
        stderr: String(stderr || (err && !err.code ? err.message : '') || ''),
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
      });
    });
    if (input != null) child.stdin.end(input);
  });
}

module.exports = { run };
