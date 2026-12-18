import * as fs from 'fs';
import * as path from 'path';
import { hvigor, HvigorNode } from '@ohos/hvigor';
import { appTasks, OhosAppContext, OhosHapContext, OhosPluginId } from '@ohos/hvigor-ohos-plugin';

// A build gets push tokens only as an app registered in AppGallery Connect, which is the builder's
// own: its bundle name and OAuth client ID come from agc.local.json beside this file, which git
// ignores. Without the file the app builds as app.antumi.harmony, tied to no one's app there: a
// debug profile not linked to an AppGallery Connect app signs it, so anyone can sign it for their
// own phone, though the push service hands it no token.
interface Registration {
  bundleName?: string;
  clientId?: string;
}

function registration(dir: string): Registration {
  const file = path.join(dir, 'agc.local.json');
  if (!fs.existsSync(file)) return {};
  const fields: Registration = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return fields;
}

hvigor.nodesEvaluated(() => {
  const root: HvigorNode = hvigor.getRootNode();
  const own = registration(root.getNodeDir().filePath);
  const bundleName = own.bundleName;
  const clientId = own.clientId;
  if (typeof bundleName === 'string' && bundleName.length > 0) {
    const app: OhosAppContext = root.getContext(OhosPluginId.OHOS_APP_PLUGIN);
    const json = app.getAppJsonOpt();
    json.app.bundleName = bundleName;
    app.setAppJsonOpt(json);
  }
  if (typeof clientId === 'string' && clientId.length > 0) {
    root.subNodes((node: HvigorNode) => {
      const hap: OhosHapContext | undefined = node.getContext(OhosPluginId.OHOS_HAP_PLUGIN);
      if (hap === undefined) return;
      const json = hap.getModuleJsonOpt();
      const others = (json.module.metadata ?? []).filter((each) => each.name !== 'client_id');
      json.module.metadata = [...others, { name: 'client_id', value: clientId }];
      hap.setModuleJsonOpt(json);
    });
  }
});

export default {
  system: appTasks,
  plugins: []
};
