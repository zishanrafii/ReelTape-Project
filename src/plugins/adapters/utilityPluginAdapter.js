import { UTILITY_PLUGIN_REGISTRY } from '../typeRegistry.js';
export const utilityPluginAdapter = {
  activate(manifest) { UTILITY_PLUGIN_REGISTRY.set(manifest.id, { run: manifest.run, label: manifest.name, description: manifest.description || '' }); },
  deactivate(manifest) { UTILITY_PLUGIN_REGISTRY.delete(manifest.id); }
};
