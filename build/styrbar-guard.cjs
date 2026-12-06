// STYRBAR-vagt (review K1): bygningen fejler, hvis et artefakt mangler STYRBAR i navnet
// eller er en installer. Kontrolvarianten må aldrig kunne forveksles med produktet.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- electron-builder-krog i CommonJS
const path = require("node:path");
exports.default = async (result) => {
  const files = result.artifactPaths.filter((p) => !/\.(blockmap|ya?ml)$/i.test(p));
  const bad = files.filter((p) => !/STYRBAR/.test(path.basename(p)) || /setup/i.test(path.basename(p)));
  if (bad.length > 0) throw new Error(`STYRBAR: forbudte artefakter: ${bad.map((p) => path.basename(p)).join(", ")}`);
  return [];
};
