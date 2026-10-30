import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const LOG_PREFIX = '[HotCornerAppBlocker]';
const CHCE_UUID_FRAGMENT = 'custom-hot-corners-extended';
const RESCAN_DELAYS_MS = [0, 1500, 4000];
const OVERVIEW_ACTION = 'toggle-overview';
const PASS = { block: false, handled: false };

const patternCache = new Map();

const attempt = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

const normalize = value => (value ?? '').trim().toLowerCase().replace(/\.desktop$/, '');

const normalizePattern = value => {
  const lowered = (value ?? '').trim().toLowerCase();
  const stripped = lowered.replace(/\.desktop$/, '');
  return /^[*?]*$/.test(stripped) ? lowered : stripped;
};

const compilePattern = pattern => {
  let regex = patternCache.get(pattern);
  if (!regex) {
    const source = pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    regex = new RegExp(`^${source}$`, 'is');
    patternCache.set(pattern, regex);
  }
  return regex;
};

const compilePatterns = (values, normalizer = value => value.trim()) =>
  values.map(normalizer).filter(Boolean).map(compilePattern);

const findOwner = (instance, method) => {
  for (let proto = Object.getPrototypeOf(instance); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    if (Object.hasOwn(proto, method) && typeof proto[method] === 'function') {
      return { proto, method };
    }
  }
  return null;
};

const liveCorners = () => (Main.layoutManager.hotCorners ?? []).filter(Boolean);

const cornerActors = corner =>
  [...(corner._actors ?? []), corner._cornerActor, corner._corner]
    .filter(actor => actor instanceof Clutter.Actor);

export default class HotCornerAppBlocker extends Extension {
  enable() {
    this._settings = this.getSettings();
    this._tracker = Shell.WindowTracker.get_default();
    this._patches = new Map();
    this._timeoutIds = new Set();
    this._disabledActors = new Set();
    this._connections = [];
    this._lastWindow = global.display.focus_window;

    const sync = () => this._syncCorners();

    this._connect(global.display, 'notify::focus-window', () => {
      this._lastWindow = global.display.focus_window ?? this._lastWindow;
      sync();
    });
    this._connect(this._settings, 'changed::blocked-apps', sync);
    this._connect(this._settings, 'changed::allowed-actions', sync);
    this._connect(global.workspace_manager, 'active-workspace-changed', sync);
    this._connect(Main.layoutManager, 'monitors-changed', () => this._scheduleRescan());
    this._connect(Main.extensionManager, 'extension-state-changed', (_manager, extension) => {
      if (extension?.uuid?.includes(CHCE_UUID_FRAGMENT)) {
        this._scheduleRescan();
      }
    });

    this._scheduleRescan();
  }

  disable() {
    this._restoreCorners();
    this._connections.forEach(([object, id]) => object.disconnect(id));
    this._timeoutIds.forEach(id => GLib.Source.remove(id));
    this._unpatchAll();

    this._settings = null;
    this._tracker = null;
    this._patches = null;
    this._timeoutIds = null;
    this._disabledActors = null;
    this._connections = null;
    this._lastWindow = null;
  }

  _connect(object, signal, callback) {
    this._connections.push([object, object.connect(signal, callback)]);
  }

  _scheduleRescan() {
    for (const delay of RESCAN_DELAYS_MS) {
      const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        this._timeoutIds.delete(id);
        this._patchHotCornerClasses();
        this._syncCorners();
        return GLib.SOURCE_REMOVE;
      });
      this._timeoutIds.add(id);
    }
  }

  _patchHotCornerClasses() {
    for (const corner of liveCorners()) {
      const target = findOwner(corner, '_runAction') ?? findOwner(corner, '_toggleOverview');
      if (target && !this._patches.has(target.proto)) {
        this._patch(target);
      }
    }
  }

  _patch({ proto, method }) {
    const original = proto[method];
    const self = this;

    const wrapper = function (...args) {
      const verdict = self._settings ? self._evaluate(this, method, args) : PASS;
      return verdict.block ? verdict.handled : original.apply(this, args);
    };

    proto[method] = wrapper;
    this._patches.set(proto, { method, original, wrapper });
    console.log(`${LOG_PREFIX} Patched ${proto.constructor?.name ?? 'HotCorner'}.${method}`);
  }

  _unpatchAll() {
    for (const [proto, { method, original, wrapper }] of this._patches) {
      if (proto[method] === wrapper) {
        proto[method] = original;
      }
    }
  }

  _syncCorners() {
    if (!this._isBlockedAppFocused()) {
      this._restoreCorners();
      return;
    }

    const allowed = this._allowedPatterns();
    for (const corner of liveCorners()) {
      this._setCornerReactive(corner, this._cornerHasAllowedAction(corner, allowed));
    }
  }

  _setCornerReactive(corner, reactive) {
    for (const actor of cornerActors(corner)) {
      if (reactive) {
        if (this._disabledActors.delete(actor)) {
          actor.reactive = true;
        }
      } else if (actor.reactive) {
        actor.reactive = false;
        this._disabledActors.add(actor);
      }
    }
  }

  _restoreCorners() {
    for (const actor of this._disabledActors) {
      attempt(() => {
        actor.reactive = true;
      });
    }
    this._disabledActors.clear();
  }

  _cornerHasAllowedAction(corner, allowed) {
    if (allowed.length === 0) {
      return false;
    }
    if (!corner._listTriggers) {
      return this._isActionAllowed(OVERVIEW_ACTION, allowed);
    }
    return attempt(
      () => corner._listTriggers.some(trigger =>
        this._isActionAllowed(corner._corner.get('action', trigger), allowed)),
      true
    );
  }

  _evaluate(corner, method, args) {
    if (!this._isBlockedAppFocused()) {
      return PASS;
    }
    if (method === '_toggleOverview') {
      return this._isActionAllowed(OVERVIEW_ACTION) ? PASS : { block: true, handled: false };
    }
    return attempt(() => this._evaluateAction(corner, args[0]), PASS);
  }

  _evaluateAction(corner, trigger) {
    const config = corner._corner;
    const action = config.get('action', trigger);
    if (!action || action === 'disabled' || this._isActionAllowed(action)) {
      return PASS;
    }

    const fullscreenBlocked = corner._monitor?.inFullscreen && !config.get('fullscreen', trigger);
    return { block: true, handled: !fullscreenBlocked };
  }

  _allowedPatterns() {
    return compilePatterns(this._settings.get_strv('allowed-actions'));
  }

  _blockedPatterns() {
    return compilePatterns(this._settings.get_strv('blocked-apps'), normalizePattern);
  }

  _isActionAllowed(action, patterns = this._allowedPatterns()) {
    return typeof action === 'string' && patterns.some(regex => regex.test(action));
  }

  _isBlockedAppFocused() {
    const blocked = this._blockedPatterns();
    const window = blocked.length > 0 ? this._getReferenceWindow() : null;
    if (!window) {
      return false;
    }

    const candidates = this._windowCandidates(window);
    return blocked.some(regex => candidates.some(candidate => regex.test(candidate)));
  }

  _windowCandidates(window) {
    const app = this._tracker.get_window_app(window);
    const values = [
      app?.get_id(),
      app?.get_name(),
      window.get_wm_class(),
      window.get_wm_class_instance(),
      window.get_gtk_application_id(),
      window.get_title(),
    ];
    return [...new Set(values.map(normalize).filter(Boolean))];
  }

  _getReferenceWindow() {
    const focused = global.display.focus_window;
    if (focused) {
      return focused;
    }

    const last = this._lastWindow;
    if (!last?.get_compositor_private() || last.minimized) {
      return null;
    }
    return last.located_on_workspace(global.workspace_manager.get_active_workspace()) ? last : null;
  }
}
