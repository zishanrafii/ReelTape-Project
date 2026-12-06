import { AI_REGISTRY } from '../../ai/index.js';
export const analysisPluginAdapter = {
  activate(manifest) {
    AI_REGISTRY[manifest.id] = {
      label: manifest.name,
      category: manifest.category || 'Plugin Analysis',
      description: manifest.description || 'Third-party audio analysis plugin.',
      status: 'ready', input: manifest.input || 'AudioBuffer',
      output: manifest.output || 'Plugin-defined result',
      run: manifest.run, pluginId: manifest.id
    };
  },
  deactivate(manifest) { if (AI_REGISTRY[manifest.id]?.pluginId === manifest.id) delete AI_REGISTRY[manifest.id]; }
};
