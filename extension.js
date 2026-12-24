import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import { Extension, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import { HotCorner } from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { createMatcher, createNameMatcher, normalizeName } from './lib/patterns.js';

const CHCE_UUID = 'custom-hot-corners-extended@G-dH.github.com';

// CHC-E recreates its corners up to 4 seconds after it is enabled and sends no
// signal when it does.
const CHCE_SCAN_DELAYS_MS = [0, 1500, 5000];

// What the stock corner does, as a CHC-E action ID.
const OVERVIEW_ACTION = 'toggle-overview';

// The list has null for monitors without a corner.
const liveCorners = () => Main.layoutManager.hotCorners.filter(Boolean);

const isChceCorner = corner => typeof corner._runAction === 'function';

// Stock corners bind _toggleOverview() when they are created, so they only
// notice that it changed once they are recreated.
const recreateStockCorners = () => {
  if (liveCorners().some(corner => corner.constructor === HotCorner)) {
    Main.layoutManager._updateHotCorners();
  }
};

const windowNames = window => {
  const app = Shell.WindowTracker.get_default().get_window_app(window);
  return [
    app?.get_id(),
    app?.get_name(),
    window.get_wm_class(),
    window.get_wm_class_instance(),
    window.get_gtk_application_id(),
    window.get_title(),
  ].map(normalizeName).filter(Boolean);
};

export default class HotCornerAppBlocker extends Extension {
  enable() {
    this._settings = this.getSettings();
    this._injections = new InjectionManager();
    this._chcePrototype = null;
    this._mutedActors = new WeakSet();
    this._scanIds = new Set();
    this._lastWindow = global.display.focus_window;

    this._settings.connectObject('changed', () => {
      this._loadSettings();
      this._syncActors();
    }, this);
    this._loadSettings();

    global.display.connectObject('notify::focus-window', () => {
      this._lastWindow = global.display.focus_window ?? this._lastWindow;
      this._syncActors();
    }, this);
    global.workspace_manager.connectObject('active-workspace-changed',
      () => this._syncActors(), this);
    Main.layoutManager.connectObject('monitors-changed', () => this._scheduleChceScans(), this);
    Main.extensionManager.connectObject('extension-state-changed', (_manager, extension) => {
      if (extension.uuid === CHCE_UUID) {
        this._scheduleChceScans();
      }
    }, this);

    this._patchStockCorner();
    this._scheduleChceScans();
  }

  disable() {
    global.display.disconnectObject(this);
    global.workspace_manager.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
    Main.extensionManager.disconnectObject(this);
    this._settings.disconnectObject(this);
    this._cancelChceScans();

    liveCorners().forEach(corner => this._setActorsReactive(corner, true));
    this._injections.clear();
    recreateStockCorners();

    this._settings = null;
    this._injections = null;
    this._chcePrototype = null;
    this._mutedActors = null;
    this._scanIds = null;
    this._lastWindow = null;
    this._isBlockedApp = null;
    this._isAllowedAction = null;
  }

  _loadSettings() {
    this._isBlockedApp = createNameMatcher(this._settings.get_strv('blocked-apps'));
    this._isAllowedAction = createMatcher(this._settings.get_strv('allowed-actions'));
  }

  // #region Blocking decision

  _blocksAction(action) {
    return this._isBlockedAppActive() && !this._isAllowedAction([action]);
  }

  _isBlockedAppActive() {
    const window = this._activeWindow();
    return window !== null && this._isBlockedApp(windowNames(window));
  }

  // Focus is briefly lost to things like shell menus. Until another window gets
  // it, the last one counts for as long as it is still on screen.
  _activeWindow() {
    if (global.display.focus_window) {
      return global.display.focus_window;
    }

    const last = this._lastWindow;
    if (!last?.get_compositor_private() || last.minimized) {
      return null;
    }
    const workspace = global.workspace_manager.get_active_workspace();
    return last.located_on_workspace(workspace) ? last : null;
  }

  // #endregion

  // #region Patches

  _patchStockCorner() {
    const blocker = this;
    this._injections.overrideMethod(HotCorner.prototype, '_toggleOverview', original =>
      function () {
        if (!blocker._blocksAction(OVERVIEW_ACTION)) {
          original.call(this);
        }
      });
    recreateStockCorners();
  }

  // CHC-E's corner class can only be reached through an existing corner.
  _patchChceCorner() {
    const corner = liveCorners().find(isChceCorner);
    if (!corner || this._chcePrototype) {
      return;
    }

    const blocker = this;
    this._chcePrototype = Object.getPrototypeOf(corner);
    this._injections.overrideMethod(this._chcePrototype, '_runAction', original =>
      function (trigger) {
        const action = this._corner.get('action', trigger);
        if (action === 'disabled' || !blocker._blocksAction(action)) {
          return original.call(this, trigger);
        }
        // True makes CHC-E swallow the click or scroll, like when an action
        // runs. It lets them through where the action is off in fullscreen.
        return !this._monitor.inFullscreen || this._corner.get('fullscreen', trigger);
      });
  }

  _scheduleChceScans() {
    this._cancelChceScans();
    for (const delay of CHCE_SCAN_DELAYS_MS) {
      const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        this._scanIds.delete(id);
        this._patchChceCorner();
        this._syncActors();
        return GLib.SOURCE_REMOVE;
      });
      this._scanIds.add(id);
    }
  }

  _cancelChceScans() {
    this._scanIds.forEach(id => GLib.Source.remove(id));
    this._scanIds.clear();
  }

  // #endregion

  // #region Corner actors

  // CHC-E covers corners and edges with actors that catch clicks and scrolls.
  // Where nothing may run they are switched off, so the app gets those events.
  _syncActors() {
    const blocked = this._isBlockedAppActive();
    for (const corner of liveCorners().filter(isChceCorner)) {
      this._setActorsReactive(corner, !blocked || this._hasAllowedAction(corner));
    }
  }

  _hasAllowedAction(corner) {
    return corner._listTriggers.some(trigger =>
      this._isAllowedAction([corner._corner.get('action', trigger)]));
  }

  _setActorsReactive(corner, reactive) {
    for (const actor of corner._actors ?? []) {
      if (reactive && this._mutedActors.delete(actor)) {
        actor.reactive = true;
      } else if (!reactive && actor.reactive) {
        actor.reactive = false;
        this._mutedActors.add(actor);
      }
    }
  }

  // #endregion
}
