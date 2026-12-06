import { UI_EXTENSION_REGISTRY } from '../typeRegistry.js';
export const uiExtensionPluginAdapter = {
  activate(manifest) { UI_EXTENSION_REGISTRY.set(manifest.id, { slot: manifest.slot, mount: manifest.mount }); },
  deactivate(manifest) { UI_EXTENSION_REGISTRY.delete(manifest.id); }
};
