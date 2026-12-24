import Adw from 'gi://Adw';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { CHCE_ACTIONS } from './lib/chceActions.js';
import { addListEditor, listInstalledApps } from './lib/listEditor.js';
import { normalizeName } from './lib/patterns.js';

export default class HotCornerAppBlockerPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    // Keeps the settings alive for as long as the window is open.
    window._settings = this.getSettings();
    window.set_default_size(620, 700);

    const page = new Adw.PreferencesPage({
      title: _('Hot Corner App Blocker'),
      icon_name: 'preferences-system-symbolic',
    });
    window.add(page);

    addListEditor(window, page, window._settings, {
      key: 'blocked-apps',
      normalize: normalizeName,
      title: _('Blocked apps'),
      description: _('Hot corners are blocked while one of these apps is focused. Use * for any text and ? for one character, e.g. “Minecraft*”.'),
      addTitle: _('Add an app'),
      picker: {
        title: _('Choose from installed apps'),
        subtitle: _('Search by name or desktop ID'),
        items: listInstalledApps(),
      },
      manualTitle: _('Desktop ID, name, WM class or title (wildcards: * ?)'),
    });

    addListEditor(window, page, window._settings, {
      key: 'allowed-actions',
      normalize: action => action.trim(),
      title: _('Allowed actions'),
      description: _('These hot corner actions keep working while a blocked app is focused. Leave empty to block all actions.'),
      addTitle: _('Allow an action'),
      picker: {
        title: _('Choose from CHC-E actions'),
        subtitle: _('Search by any part of the name or ID'),
        items: CHCE_ACTIONS,
      },
      manualTitle: _('Action ID or pattern (wildcards: * ?)'),
    });
  }
}
