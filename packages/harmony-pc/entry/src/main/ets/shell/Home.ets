import { process } from '@kit.ArkTS';

const PROCESS = new process.ProcessManager();

// The app sandbox has no other way to name the user's real home, where the host and runtime live.
export function userHome(): string {
  try {
    const home = PROCESS.getEnvironmentVar('HOME');
    return home ? home : '';
  } catch (error) {
    console.error(`[antumi] read HOME failed: ${JSON.stringify(error)}`);
    return '';
  }
}
