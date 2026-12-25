// One window of another program that sits on yerminal's window.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

Gio._promisify(Shell.Screenshot, 'composite_to_stream');

// Milliseconds.
const REPORT_EVERY = 40;
// A program answers the last size of a drag a moment after the drag ended.
const DRAG_SETTLE = 80;
// By then a program took the size it was asked for, or keeps its own.
const SIZE_SETTLE = 200;

// A dialog that is not modal counts as normal on Wayland.
const DIALOGS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG];

export class CallError extends Error {
    constructor(kind, message) {
        super(message);
        this.kind = kind;
    }
}

export const numbers = r => [r.x, r.y, r.width, r.height];
export const isWayland = win => win.get_client_type() === Meta.WindowClientType.WAYLAND;
export const isZoomed = win => win.maximized_horizontally || win.maximized_vertically;
export const isNormal = win => win.get_window_type() === Meta.WindowType.NORMAL && !win.get_transient_for();
export const allWindows = () => global.get_window_actors().map(a => a.meta_window);

export function findWindow(id) {
    const win = allWindows().find(w => w.get_id() === id);
    if (!win)
        throw new CallError('Gone', 'no such window');
    return win;
}

// GNOME 48 wants to be told the directions, later versions take none.
function setMaximized(win, on) {
    const args = win.is_maximized ? [] : [Meta.MaximizeFlags.BOTH];
    if (on)
        win.maximize(...args);
    else
        win.unmaximize(...args);
}

// The scale a Wayland program draws at: that of the sharpest monitor its window is on.
function monitorScale(win) {
    const frame = win.get_frame_rect(), {display} = global;
    const on = [...Array(display.get_n_monitors()).keys()].filter(i => display.get_monitor_geometry(i).overlap(frame));
    return Math.max(...(on.length ? on : [win.get_monitor()]).map(i => display.get_monitor_scale(i)));
}

// Switching tabs must not fly windows to the dock and back.
function withoutAnimation(win) {
    Main.wm.skipNextEffect?.(win.get_compositor_private());
}

export class Hosted {
    constructor(win, main, caller, tell) {
        const actor = win.get_compositor_private();
        Object.assign(this, {win, main, caller, tell, actor, id: win.get_id()});
        this.saved = {
            frame: numbers(win.get_frame_rect()),
            maximized: win.maximized_horizontally && win.maximized_vertically,
            fullscreen: win.is_fullscreen(),
            above: win.is_above(),
            opacity: actor.opacity,
            clip: actor.has_clip ? actor.get_clip() : null,
        };
        this.rect = null;
        this.clip = null;
        this.border = false;
        this.shown = !win.minimized;
        // Minimized together with the main window, not by the user.
        this.parked = false;
        this.moving = false;
        this._stacking = false;
        this._stuck = '';
        this._minimizing = false;
        this._painting = false;
        this._timer = 0;
        this._arrival = 0;
        this._connect();
    }

    _connect() {
        const {win, main} = this;
        main.connectObject(
            'position-changed', () => this.follow(),
            'size-changed', () => this.follow(),
            'raised', () => this.stack(true),
            'workspace-changed', () => this._sameWorkspace(),
            'notify::above', () => this._sameLayer(true),
            'notify::minimized', () => this._withMain(), this);
        win.connectObject(
            'position-changed', () => this._resized(),
            'size-changed', () => this._resized(),
            'raised', () => this.stack(true),
            'notify::fullscreen', () => this.report(),
            'notify::minimized', () => this._minimizing || this.report(), this);
        // Animations of the shell end at full opacity.
        this.actor.connectObject('notify::opacity', () => this._keepOpacity(), this);
        global.display.connectObject(
            'restacked', () => this.stack(),
            'notify::focus-window', () => this.stack(),
            'grab-op-begin', (_d, w) => w === win && this._drag(true),
            'grab-op-end', (_d, w) => w === win && this._drag(false), this);
    }

    _disconnect() {
        for (const object of [this.main, this.win, this.actor, global.display])
            object.disconnectObject(this);
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._stopArrival();
    }

    // Reports at most every REPORT_EVERY, and always once more after the last change.
    report(delay = REPORT_EVERY) {
        this._timer ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._timer = 0;
            if (this._dropped)
                this.moving = this._dropped = false;
            this.tell('Changed', this.id);
            return GLib.SOURCE_REMOVE;
        });
    }

    _drag(begins) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._stopArrival();
        this.moving = true;
        this._dropped = !begins;
        this.report(begins ? REPORT_EVERY : DRAG_SETTLE);
    }

    _target() {
        const main = this.main.get_frame_rect();
        const [x, y, width, height] = this.rect;
        return [main.x + x, main.y + y, width, height];
    }

    _resized() {
        this._cut();
        if (this.moving || (this.rect && !this._arrived()))
            this.report();
    }

    place(rect, clip) {
        const {width, height} = this.win.get_frame_rect();
        // It stays loose where the user left it at the end of a drag.
        this.border &&= rect[2] === width && rect[3] === height;
        Object.assign(this, {rect, clip});
        if (isZoomed(this.win) && !this.moving) {
            withoutAnimation(this.win);
            setMaximized(this.win, false);
        }
        this._sameLayer();
        this._sameWorkspace();
        // The place and the size change in one step when only the box did.
        this.follow(false);
        this._cut();
        this.stack();
    }

    cut(clip) {
        this.clip = clip;
        this.border = true;
        this._cut();
    }

    unbind() {
        this.rect = this.clip = null;
        this._cut();
    }

    // A Wayland program is moved together with its new size, once it took that. One that keeps a size
    // of its own would never move: `ahead` moves it at once, whatever its size.
    follow(ahead = true) {
        // The user's own drag of the window wins.
        if (!this.rect || this.moving)
            return;
        const target = this._target();
        if (ahead)
            this.win.move_frame(true, target[0], target[1]);
        this.win.move_resize_frame(true, ...target);
        this._stopArrival();
        if (!this._arrived())
            this._arrival = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SIZE_SETTLE, () => this._arrive());
    }

    _arrived() {
        const [x, y] = this._target(), frame = this.win.get_frame_rect();
        return frame.x === x && frame.y === y && frame.width === this.rect[2] && frame.height === this.rect[3];
    }

    _arrive() {
        this._arrival = 0;
        if (this.rect && !this.moving) {
            const [x, y] = this._target();
            this.win.move_frame(true, x, y);
        }
        return GLib.SOURCE_REMOVE;
    }

    _stopArrival() {
        if (this._arrival)
            GLib.source_remove(this._arrival);
        this._arrival = 0;
    }

    // Lets only `clip` show and take clicks. `border` keeps the shadow and the resize border on the
    // sides where nothing of the frame is cut away: a window the user moves around needs them, on a
    // window that fills its box they would lie over yerminal.
    _cut() {
        if (!this.clip) {
            this.actor.remove_clip();
            this.actor.opacity = this.saved.opacity;
            return;
        }
        const frame = this.win.get_frame_rect(), buffer = this.win.get_buffer_rect();
        const [dx, dy] = [frame.x - buffer.x, frame.y - buffer.y];
        const [x, y, width, height] = this.clip;
        let [left, top, right, bottom] = [x + dx, y + dy, x + dx + width, y + dy + height];
        if (this.border) {
            left = x <= 0 ? 0 : left;
            top = y <= 0 ? 0 : top;
            right = x + width >= frame.width ? buffer.width : right;
            bottom = y + height >= frame.height ? buffer.height : bottom;
        }
        this.actor.set_clip(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
        this._keepOpacity();
    }

    // The shell does not draw what lies below an opaque window, clipped or not: the part that was
    // cut away would stay black.
    _keepOpacity() {
        if (this.clip && !this._painting && this.actor.opacity === 255)
            this.actor.opacity = 254;
    }

    show(shown) {
        this.shown = shown;
        if (shown && this.main.minimized) {
            this.parked = true;
            return;
        }
        this.parked = false;
        this._setMinimized(!shown);
    }

    _setMinimized(on) {
        const {win, main} = this;
        if (win.minimized === on)
            return;
        withoutAnimation(win);
        this._minimizing = true;
        if (on) {
            if (win.has_focus() && !main.minimized)
                main.focus(global.display.get_current_time_roundtrip());
            win.minimize();
        } else {
            win.unminimize();
        }
        this._minimizing = false;
        if (!on) {
            this.follow();
            this.stack();
        }
    }

    _withMain() {
        if (this.main.minimized) {
            if (!this.win.minimized) {
                this.parked = true;
                this._setMinimized(true);
            }
        } else if (this.parked) {
            this._setMinimized(false);
            this.parked = false;
        }
    }

    _sameWorkspace() {
        const workspace = this.main.get_workspace();
        if (this.rect && workspace && !this.main.is_on_all_workspaces() && this.win.get_workspace() !== workspace)
            this.win.change_workspace(workspace);
    }

    _sameLayer(restack = false) {
        if (this.win.is_above() === this.main.is_above())
            return;
        if (this.main.is_above())
            this.win.make_above();
        else
            this.win.unmake_above();
        if (restack)
            this.stack(true);
    }

    // Keeps the window directly above the main window. Raising brings a window to the top of
    // everything, so without `certain` that waits until one of the two is in use.
    stack(certain = false) {
        const {win, main} = this, focus = global.display.focus_window;
        if (this._stacking || !this.rect || win.minimized || main.minimized)
            return;
        const order = this._order();
        const [at, own] = [order.indexOf(main), order.indexOf(win)];
        const dialogs = order.filter(w => DIALOGS.includes(w.get_window_type()) && main.is_ancestor_of_transient(w));
        if (!certain && focus && ![win, main, ...dialogs].includes(focus))
            return;
        // A dialog only moves together with its main window. While one is open the two may cover the
        // hosted window, never the other way round, unless the user turned to the hosted window.
        const mainOnTop = dialogs.length > 0 && focus !== win;
        const right = mainOnTop ? own < at : own === at + 1 || own > at && dialogs.length > 0;
        // The same order again means that raising does not help.
        const key = windows => `${mainOnTop} ${windows.map(w => w.get_id())}`;
        if (right || key(order) === this._stuck)
            return;
        this._stacking = true;
        if (own > at)
            main.raise();
        if (!mainOnTop)
            win.raise();
        this._stacking = false;
        this._stuck = key(this._order());
    }

    _order() {
        return global.display.sort_windows_by_stacking(allWindows().filter(w => !w.minimized));
    }

    async capture() {
        const {actor, win, main} = this;
        const frame = win.get_frame_rect(), buffer = win.get_buffer_rect();
        // The whole window as it is, not as it is shown.
        const opacity = actor.opacity;
        let content;
        this._painting = true;
        try {
            actor.remove_clip();
            actor.opacity = 255;
            // Finishes a move the stage has not laid out yet: the picture would be taken at the new
            // place and drawn at the old one.
            actor.get_allocation_box();
            content = actor.paint_to_content(null);
        } finally {
            actor.opacity = opacity;
            this._painting = false;
            this._cut();
        }
        if (!content)
            throw new CallError('Failed', 'the window has no picture');
        const texture = content.get_texture();
        const [width, height] = [texture.get_width(), texture.get_height()];
        const [sx, sy] = [width / buffer.width, height / buffer.height];
        const x = Math.max(0, Math.round((frame.x - buffer.x) * sx));
        const y = Math.max(0, Math.round((frame.y - buffer.y) * sy));
        const w = Math.min(width - x, Math.round(frame.width * sx));
        const h = Math.min(height - y, Math.round(frame.height * sy));
        const stream = Gio.MemoryOutputStream.new_resizable();
        await Shell.Screenshot.composite_to_stream(texture, x, y, w, h, 1, null, 0, 0, 1, stream);
        stream.close(null);
        const png = GLib.Variant.new_from_bytes(new GLib.VariantType('ay'), stream.steal_as_bytes(), true);
        return GLib.Variant.new_tuple([
            png,
            new GLib.Variant('(ii)', [frame.width, frame.height]),
            new GLib.Variant('d', monitorScale(main)),
            new GLib.Variant('b', isWayland(main)),
        ]);
    }

    // Forgets a window that is going away.
    drop() {
        this._disconnect();
    }

    // Puts the window back the way it was found, and shows it.
    release() {
        const {win, actor, saved} = this;
        this._disconnect();
        actor.remove_clip();
        if (saved.clip)
            actor.set_clip(...saved.clip);
        actor.opacity = saved.opacity;
        if (win.is_above() !== saved.above)
            saved.above ? win.make_above() : win.unmake_above();
        if (win.is_fullscreen() && !saved.fullscreen)
            win.unmake_fullscreen();
        if (isZoomed(win) && !saved.maximized)
            setMaximized(win, false);
        if (!saved.fullscreen)
            win.move_resize_frame(true, ...saved.frame);
        if (win.minimized) {
            withoutAnimation(win);
            win.unminimize();
        }
        if (saved.maximized && !isZoomed(win))
            setMaximized(win, true);
        if (saved.fullscreen && !win.is_fullscreen())
            win.make_fullscreen();
    }
}
