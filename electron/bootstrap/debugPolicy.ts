import type { CommandLine } from "electron";
import { FUSE_ENABLE_NODE_CLI_INSPECT, fuseEnabled, readFuseWireFromFile } from "../fuseCore";
import { startLog } from "../startLog";
import { debugEnvNames, debugSwitchNames, hasDebugSwitch } from "../testModeCore";

export interface DebugPolicyInput {
  styrbar: boolean;
  isPackaged: boolean;
  compiledTestBuild: boolean;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  commandLine: CommandLine;
  execPath: string;
}

/**
 * N7: produktet må ikke kunne fjernfejlfindes. Testbygningen og upakket udvikling beholder det.
 * Kontrolvarianten «STYRBAR» må kun fjernstyres, når BÅDE exe-navn OG sikring (fuse) tillader det.
 * Kun navne fra faste lister logges – aldrig værdier, filnavne eller stier.
 */
export function applyDebugPolicy(input: DebugPolicyInput): void {
  const debugSwitches = debugSwitchNames(input.argv);
  for (const sw of ["remote-debugging-port", "remote-debugging-pipe"]) {
    if (input.commandLine.hasSwitch(sw) && !debugSwitches.includes(sw)) debugSwitches.push(sw);
  }
  const debugEnv = debugEnvNames(input.env);
  const debugRequested = debugSwitches.length > 0 || debugEnv.length > 0 || hasDebugSwitch(input.argv);
  if (!debugRequested || !input.isPackaged || input.compiledTestBuild) return;

  const debugAllowed =
    input.styrbar && fuseEnabled(readFuseWireFromFile(input.execPath), FUSE_ENABLE_NODE_CLI_INSPECT);
  const logDebugFields = { switches: debugSwitches.join(",") || "-", env: debugEnv.join(",") || "-" };

  if (debugAllowed) {
    startLog("debug-switch-allowed-styrbar", logDebugFields);
    return;
  }

  for (const sw of ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address", "remote-allow-origins"]) {
    if (input.commandLine.hasSwitch(sw)) input.commandLine.removeSwitch(sw);
  }
  for (const name of debugEnv) delete input.env[name];
  startLog("debug-switch-ignored", logDebugFields);
}
