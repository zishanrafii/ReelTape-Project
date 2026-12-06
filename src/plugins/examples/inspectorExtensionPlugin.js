export const inspectorExtensionPlugin = {
  id: 'plugin-library-inspector-extension', type: 'uiExtension', name: 'Plugin Library Inspector', version: '1.0.0',
  author: 'ReelTape examples', category: 'Plugin UI', builtin: true,
  description: 'Adds a small live count summary to the Plugin Manager extension slot.',
  slot: 'plugin-manager-footer',
  mount(container, api) {
    const card = document.createElement('div');
    card.className = 'plugin-card-desc';
    card.textContent = `Extension active · ${api.pluginId}`;
    container.appendChild(card);
    return () => card.remove();
  }
};
