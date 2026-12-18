import { abilityAccessCtrl, common } from '@kit.AbilityKit';

const FULL_DISK = 'ohos.permission.ACCESS_USER_FULL_DISK';

function accessTokenId(context: common.UIAbilityContext): number {
  return context.applicationInfo.accessTokenId;
}

// Reads harmonybrew and project directories, which live outside the app sandbox. The grant is
// manual (system settings), so a missing one only shows as false until the user turns it on.
export function fullDiskGranted(context: common.UIAbilityContext): boolean {
  try {
    const status = abilityAccessCtrl.createAtManager().checkAccessTokenSync(accessTokenId(context), FULL_DISK);
    return status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
  } catch (error) {
    console.error(`[antumi] full disk check failed: ${JSON.stringify(error)}`);
    return false;
  }
}

// Sends the user to the settings page, then reports what the grant is once they come back.
export async function openFullDiskSettings(context: common.UIAbilityContext): Promise<boolean> {
  try {
    await abilityAccessCtrl.createAtManager().openPermissionOnSetting(context, FULL_DISK);
  } catch (error) {
    console.error(`[antumi] open full disk settings failed: ${JSON.stringify(error)}`);
  }
  return fullDiskGranted(context);
}
