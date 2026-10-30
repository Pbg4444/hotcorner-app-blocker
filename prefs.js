import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { CHCE_ACTIONS } from './actions.js';

const normalizeApp = value => (value ?? '').trim().toLowerCase().replace(/\.desktop$/, '');
const normalizeAction = value => (value ?? '').trim();
const compareEntries = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });

const matchesSearch = (search, haystack) =>
  search.get_text().toLowerCase().split(/\s+/).filter(Boolean).every(term => haystack.includes(term));

const listInstalledApps = () =>
  Gio.AppInfo.get_all()
    .filter(app => app.should_show() && app.get_id())
    .sort((a, b) => a.get_display_name().localeCompare(b.get_display_name()))
    .map(app => ({ id: app.get_id(), label: app.get_display_name() }));

const createStore = (settings, key, norm) => {
  const read = () => settings.get_strv(key);
  const write = values => settings.set_strv(key, values);
  const has = (value, ignoredIndex = -1) =>
    read().some((entry, index) => index !== ignoredIndex && norm(entry) === norm(value));

  return {
    read,
    has,
    add(value) {
      const entry = value.trim();
      if (entry && !has(entry)) {
        write([...read(), entry]);
      }
    },
    remove(entry) {
      write(read().filter(other => other !== entry));
    },
    replace(entry, edited) {
      const current = read();
      const index = current.indexOf(entry);
      if (index < 0 || edited === entry) {
        return true;
      }
      if (edited && has(edited, index)) {
        return false;
      }
      if (edited) {
        current[index] = edited;
      } else {
        current.splice(index, 1);
      }
      write(current);
      return true;
    },
  };
};

const createRemoveButton = onClick => {
  const button = new Gtk.Button({
    icon_name: 'user-trash-symbolic',
    valign: Gtk.Align.CENTER,
    tooltip_text: _('Remove'),
    css_classes: ['flat'],
  });
  button.connect('clicked', onClick);
  return button;
};

const createEntryRow = (store, entry) => {
  const row = new Adw.EntryRow({ title: '', text: entry, show_apply_button: true });
  row.connect('changed', () => row.remove_css_class('error'));
  row.connect('apply', () => {
    if (!store.replace(entry, row.get_text().trim())) {
      row.add_css_class('error');
    }
  });
  row.add_suffix(createRemoveButton(() => store.remove(entry)));
  return row;
};

const createListGroup = (store, { title, description }) => {
  const group = new Adw.PreferencesGroup({ title, description });
  let rows = [];

  const rebuild = () => {
    rows.forEach(row => group.remove(row));
    rows = store.read().sort(compareEntries).map(entry => createEntryRow(store, entry));
    rows.forEach(row => group.add(row));
  };

  rebuild();
  return { group, rebuild };
};

const createPickerRow = (item, isAdded, onPick) => {
  const row = new Adw.ActionRow({
    title: item.label,
    subtitle: item.id,
    activatable: true,
    use_markup: false,
  });
  const check = new Gtk.Image({ icon_name: 'object-select-symbolic', visible: isAdded(item.id) });
  row.add_suffix(check);
  row.connect('activated', () => {
    onPick(item.id);
    check.visible = true;
  });
  return row;
};

const createPickerList = (items, search, isAdded, onPick) => {
  const list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ['boxed-list'],
  });
  list.set_placeholder(new Gtk.Label({
    label: _('No matches'),
    margin_top: 24,
    margin_bottom: 24,
    css_classes: ['dim-label'],
  }));

  const haystacks = new Map();
  for (const item of items) {
    const row = createPickerRow(item, isAdded, onPick);
    haystacks.set(row, `${item.label} ${item.id}`.toLowerCase());
    list.append(row);
  }

  list.set_filter_func(row => matchesSearch(search, haystacks.get(row) ?? ''));
  search.connect('search-changed', () => list.invalidate_filter());
  return list;
};

const createPickerContent = (search, list) => {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    margin_top: 12,
    margin_bottom: 12,
    margin_start: 12,
    margin_end: 12,
  });
  box.append(search);
  box.append(new Gtk.ScrolledWindow({
    vexpand: true,
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    child: list,
  }));

  const toolbar = new Adw.ToolbarView();
  toolbar.add_top_bar(new Adw.HeaderBar());
  toolbar.set_content(box);
  return toolbar;
};

const openPicker = (window, { title, items, isAdded, onPick }) => {
  const search = new Gtk.SearchEntry({ placeholder_text: _('Search…') });
  const list = createPickerList(items, search, isAdded, onPick);

  const dialog = new Adw.Dialog({ title, content_width: 600, content_height: 680 });
  dialog.set_child(createPickerContent(search, list));
  dialog.focus_widget = search;
  dialog.present(window);
};

const createBrowseRow = (window, store, cfg) => {
  const row = new Adw.ActionRow({
    title: cfg.pickerTitle,
    subtitle: cfg.pickerSubtitle,
    activatable: true,
  });
  row.add_suffix(new Gtk.Image({ icon_name: 'go-next-symbolic' }));
  row.connect('activated', () => openPicker(window, {
    title: cfg.pickerTitle,
    items: cfg.items,
    isAdded: store.has,
    onPick: store.add,
  }));
  return row;
};

const createManualRow = (store, cfg) => {
  const row = new Adw.EntryRow({ title: cfg.manualTitle, show_apply_button: true });
  row.connect('apply', () => {
    store.add(row.get_text());
    row.set_text('');
  });
  return row;
};

const createAddGroup = (window, store, cfg) => {
  const group = new Adw.PreferencesGroup({ title: cfg.addTitle });
  group.add(createBrowseRow(window, store, cfg));
  group.add(createManualRow(store, cfg));
  return group;
};

const addSection = (window, page, settings, cfg) => {
  const store = createStore(settings, cfg.key, cfg.norm);
  const { group, rebuild } = createListGroup(store, cfg);
  settings.connect(`changed::${cfg.key}`, rebuild);
  page.add(group);
  page.add(createAddGroup(window, store, cfg));
};

const appsSection = () => ({
  key: 'blocked-apps',
  norm: normalizeApp,
  items: listInstalledApps(),
  title: _('Blocked apps'),
  description: _('Hot corners are blocked while one of these apps is focused.”.'),
  addTitle: _('Add an app'),
  pickerTitle: _('Choose from installed apps'),
  pickerSubtitle: _('Search by name or desktop ID'),
  manualTitle: _('Desktop ID, name, WM class or title (wildcards: * ?)'),
});

const actionsSection = () => ({
  key: 'allowed-actions',
  norm: normalizeAction,
  items: CHCE_ACTIONS.map(([id, label]) => ({ id, label })),
  title: _('Allowed actions'),
  description: _('These hot corner actions keep working while a blocked app is focused. Leave empty to block all actions.'),
  addTitle: _('Allow an action'),
  pickerTitle: _('Choose from CHC-E actions'),
  pickerSubtitle: _('Search by any part of the name or ID'),
  manualTitle: _('Action ID or pattern (wildcards: * ?)'),
});

export default class HotCornerAppBlockerPrefs extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    window._settings = settings;
    window.set_default_size(620, 700);

    const page = new Adw.PreferencesPage({
      title: _('Hot Corner App Blocker'),
      icon_name: 'preferences-system-symbolic',
    });
    window.add(page);

    addSection(window, page, settings, appsSection());
    addSection(window, page, settings, actionsSection());
  }
}
