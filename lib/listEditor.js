// Preferences for a string list setting: a group with the current entries and
// a group for adding more, by picking from known items or by typing.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const compareEntries = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });

export const listInstalledApps = () =>
  Gio.AppInfo.get_all()
    .filter(app => app.should_show() && app.get_id())
    .map(app => ({ id: app.get_id(), label: app.get_display_name() }))
    .sort((a, b) => a.label.localeCompare(b.label));

// The entries of a string list setting. Two entries are duplicates when they
// are equal after normalize().
class EntryStore {
  constructor(settings, key, normalize) {
    this._settings = settings;
    this._key = key;
    this._normalize = normalize;
  }

  get entries() {
    return this._settings.get_strv(this._key);
  }

  set entries(entries) {
    this._settings.set_strv(this._key, entries);
  }

  has(value) {
    return this.entries.some(entry => this._normalize(entry) === this._normalize(value));
  }

  add(value) {
    const entry = value.trim();
    if (entry && !this.has(entry)) {
      this.entries = [...this.entries, entry];
    }
  }

  remove(value) {
    this.entries = this.entries.filter(entry => entry !== value);
  }

  // Returns false if the new value duplicates another entry.
  replace(oldValue, value) {
    const entry = value.trim();
    if (!entry) {
      this.remove(oldValue);
      return true;
    }

    const others = this.entries.filter(other => other !== oldValue);
    if (others.some(other => this._normalize(other) === this._normalize(entry))) {
      return false;
    }
    this.entries = this.entries.map(other => (other === oldValue ? entry : other));
    return true;
  }
}

const createEntryRow = (store, entry) => {
  const row = new Adw.EntryRow({ text: entry, show_apply_button: true });
  row.connect('changed', () => row.remove_css_class('error'));
  row.connect('apply', () => {
    if (!store.replace(entry, row.text)) {
      row.add_css_class('error');
    }
  });

  const removeButton = new Gtk.Button({
    icon_name: 'user-trash-symbolic',
    valign: Gtk.Align.CENTER,
    tooltip_text: _('Remove'),
    css_classes: ['flat'],
  });
  removeButton.connect('clicked', () => store.remove(entry));
  row.add_suffix(removeButton);
  return row;
};

const createEntriesGroup = (settings, store, { key, title, description }) => {
  const group = new Adw.PreferencesGroup({ title, description });
  let rows = [];

  const rebuild = () => {
    rows.forEach(row => group.remove(row));
    rows = store.entries.sort(compareEntries).map(entry => createEntryRow(store, entry));
    rows.forEach(row => group.add(row));
  };

  settings.connect(`changed::${key}`, rebuild);
  rebuild();
  return group;
};

const createPickerRow = (store, { id, label }) => {
  const row = new Adw.ActionRow({
    title: label,
    subtitle: id,
    activatable: true,
    use_markup: false,
  });
  const check = new Gtk.Image({ icon_name: 'object-select-symbolic', visible: store.has(id) });
  row.add_suffix(check);
  row.connect('activated', () => {
    store.add(id);
    check.visible = true;
  });
  return row;
};

const createPickerList = (store, items, search) => {
  const list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    valign: Gtk.Align.START,
    css_classes: ['boxed-list'],
  });
  list.set_placeholder(new Gtk.Label({
    label: _('No matches'),
    margin_top: 24,
    margin_bottom: 24,
    css_classes: ['dim-label'],
  }));
  items.forEach(item => list.append(createPickerRow(store, item)));

  list.set_filter_func(row => {
    const text = `${row.title} ${row.subtitle}`.toLowerCase();
    return search.text.toLowerCase().split(/\s+/).every(term => text.includes(term));
  });
  search.connect('search-changed', () => list.invalidate_filter());
  return list;
};

const openPicker = (window, store, { title, items }) => {
  const search = new Gtk.SearchEntry({ placeholder_text: _('Search…') });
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
    child: createPickerList(store, items, search),
  }));

  const toolbar = new Adw.ToolbarView({ content: box });
  toolbar.add_top_bar(new Adw.HeaderBar());

  const dialog = new Adw.Dialog({
    title,
    content_width: 600,
    content_height: 680,
    child: toolbar,
    focus_widget: search,
  });
  dialog.present(window);
};

const createAddGroup = (window, store, { addTitle, picker, manualTitle }) => {
  const group = new Adw.PreferencesGroup({ title: addTitle });

  const pickRow = new Adw.ActionRow({
    title: picker.title,
    subtitle: picker.subtitle,
    activatable: true,
  });
  pickRow.add_suffix(new Gtk.Image({ icon_name: 'go-next-symbolic' }));
  pickRow.connect('activated', () => openPicker(window, store, picker));
  group.add(pickRow);

  const manualRow = new Adw.EntryRow({ title: manualTitle, show_apply_button: true });
  manualRow.connect('apply', () => {
    store.add(manualRow.text);
    manualRow.text = '';
  });
  group.add(manualRow);

  return group;
};

export const addListEditor = (window, page, settings, options) => {
  const store = new EntryStore(settings, options.key, options.normalize);
  page.add(createEntriesGroup(settings, store, options));
  page.add(createAddGroup(window, store, options));
};
