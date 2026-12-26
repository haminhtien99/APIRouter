const { spawnSync } = require("child_process");

function tryCopy(command, args, text) {
  // xclip can fork a clipboard owner that keeps inherited output pipes open.
  const result = spawnSync(command, args, {
    input: text,
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 750,
    killSignal: "SIGKILL",
    windowsHide: true
  });
  return !result.error && result.status === 0;
}

/**
 * Copy text to clipboard based on OS
 * @param {string} text - Text to copy
 * @returns {boolean} Success status
 */
function copyToClipboard(text) {
  if (typeof text !== "string") return false;
  if (process.platform === "darwin") return tryCopy("pbcopy", [], text);
  if (process.platform === "win32") return tryCopy("clip.exe", [], text);
  return tryCopy("xclip", ["-selection", "clipboard"], text) ||
    tryCopy("xsel", ["--clipboard", "--input"], text);
}

module.exports = { copyToClipboard };
