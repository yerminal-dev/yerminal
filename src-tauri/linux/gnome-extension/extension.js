// Lets yerminal put another program's window on its own window. GNOME Wayland gives a program no
// other way to do that. Everything that can be decided outside the shell is decided in yerminal;
// this file moves, clips, stacks and gives back the windows it is asked for.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CallError, Hosted, allWindows, findWindow, isNormal, isWayland, isZoomed, numbers} from './hosted.js';

// Raised whenever yerminal needs something an older copy of this file cannot do.
const VERSION = 1;
const BUS_NAME = 'io.github.yerminal_dev.Host';
const OBJECT_PATH = '/io/github/yerminal_dev/Host';
const INTERFACE = 'io.github.yerminal_dev.Host1';
const PROGRAM = 'yerminal';

// Rectangles are x, y, width, height in desktop units. Windows are the ids `List` reports.
const XML = `<node><interface name="${INTERFACE}">
<property name="Version" type="u" access="read"/>
<method name="List"><arg type="s" direction="out" name="json"/></method>
<method name="Active"><arg type="t" direction="out" name="window"/></method>
<method name="Attach">
  <arg type="t" direction="in" name="window"/><arg type="t" direction="in" name="main"/>
  <arg type="(iiii)" direction="out" name="frame"/></method>
<method name="Place">
  <arg type="t" direction="in" name="window"/><arg type="(iiii)" direction="in" name="rect"/>
  <arg type="(iiii)" direction="in" name="clip"/></method>
<method name="Clip">
  <arg type="t" direction="in" name="window"/><arg type="(iiii)" direction="in" name="clip"/>
  <arg type="(iiii)" direction="out" name="frame"/></method>
<method name="Unbind">
  <arg type="t" direction="in" name="window"/><arg type="(iiii)" direction="out" name="frame"/></method>
<method name="Show">
  <arg type="t" direction="in" name="window"/><arg type="b" direction="in" name="shown"/></method>
<method name="Capture">
  <arg type="t" direction="in" name="window"/><arg type="ay" direction="out" name="png"/>
  <arg type="(ii)" direction="out" name="size"/><arg type="d" direction="out" name="scale"/>
  <arg type="b" direction="out" name="wayland"/></method>
<method name="Close"><arg type="t" direction="in" name="window"/></method>
<method name="Release"><arg type="t" direction="in" name="window"/></method>
<signal name="Changed"><arg type="t" name="window"/></signal>
<signal name="Gone"><arg type="t" name="window"/></signal>
</interface></node>`;

const METHODS = ['List', 'Active', 'Attach', 'Place', 'Clip', 'Unbind', 'Show', 'Capture', 'Close', 'Release'];

// It stays on while the screen is locked (`unlock-dialog` in metadata.json), or every lock would take
// the windows out of yerminal. Until the user is back it only gives windows back: it tells nothing
// about them, takes no picture and changes none.
export default class YerminalHost extends Extension {
    enable() {
        this._hosted = new Map();
        this._callers = new Map();
        this._locked = Main.sessionMode.isLocked;
        Main.sessionMode.connectObject('updated', () => this._lockChanged(), this);
        for (const name of METHODS)
            this[`${name}Async`] = (args, invocation) => this._answer(name, args, invocation);
        this._object = Gio.DBusExportedObject.wrapJSObject(XML, this);
        this._object.export(Gio.DBus.session, OBJECT_PATH);
        this._name = Gio.DBus.session.own_name(BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        for (const hosted of [...this._hosted.values()])
            this._release(hosted);
        for (const caller of this._callers.values())
            Gio.DBus.session.unwatch_name(caller.watch);
        this._callers.clear();
        Gio.DBus.session.unown_name(this._name);
        this._object.unexport();
        this._object = null;
        this._name = 0;
    }

    get Version() {
        return VERSION;
    }

    async _answer(name, args, invocation) {
        try {
            const sender = invocation.get_sender();
            const caller = this._callers.get(sender) ?? this._meet(sender);
            await caller.checked;
            if (this._callers.get(sender) !== caller)
                throw new CallError('Failed', 'the connection is closed');
            if (Main.sessionMode.isLocked && name !== 'Release')
                throw new CallError('Failed', 'the screen is locked');
            const result = await this[`_${name}`](caller, ...args);
            invocation.return_value(result ?? null);
        } catch (e) {
            const kind = e instanceof CallError ? e.kind : 'Failed';
            invocation.return_dbus_error(`${INTERFACE}.Error.${kind}`, `${e.message}`);
        }
    }

    // A connection that calls for the first time. When it closes, for whatever reason, its windows
    // are given back.
    _meet(sender) {
        const caller = {sender, pid: 0};
        this._callers.set(sender, caller);
        caller.watch = Gio.DBus.session.watch_name(sender, Gio.BusNameWatcherFlags.NONE, null, () => this._part(caller));
        caller.checked = this._check(caller).catch(e => {
            this._part(caller);
            throw e;
        });
        return caller;
    }

    _part(caller) {
        if (this._callers.get(caller.sender) !== caller)
            return;
        this._callers.delete(caller.sender);
        Gio.DBus.session.unwatch_name(caller.watch);
        for (const hosted of [...this._hosted.values()].filter(h => h.caller === caller))
            this._release(hosted);
    }

    // Only a process whose program file is called yerminal is served. The bus tells the process id
    // and the kernel the file, so a program cannot simply claim to be yerminal. It is no wall
    // between programs of the same user, though: any of them can run a file of that name, or change
    // a running yerminal. The path is not looked at, because yerminal runs from a package, from the
    // mount point of an AppImage or from a build folder.
    async _check(caller) {
        const [pid] = await new Promise((resolve, reject) => {
            Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'GetConnectionUnixProcessID', new GLib.Variant('(s)', [caller.sender]), null,
                Gio.DBusCallFlags.NONE, 500, null, (bus, result) => {
                    try {
                        resolve(bus.call_finish(result).deepUnpack());
                    } catch (e) {
                        reject(e);
                    }
                });
        });
        let file = '';
        try {
            // The kernel marks a file that was replaced by an update while it runs.
            file = GLib.file_read_link(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '');
        } catch {
            // Another user's process, or one that ended.
        }
        if (GLib.path_get_basename(file) !== PROGRAM)
            throw new CallError('Denied', 'only yerminal may use this');
        caller.pid = pid;
    }

    // Whatever was refused meanwhile is asked for again after this; 0 stands for any window.
    _lockChanged() {
        const locked = Main.sessionMode.isLocked;
        if (this._locked && !locked) {
            for (const caller of this._callers.values())
                this._tell(caller, 'Changed', 0);
        }
        this._locked = locked;
    }

    _tell(caller, signal, id) {
        Gio.DBus.session.emit_signal(caller.sender, OBJECT_PATH, INTERFACE, signal, new GLib.Variant('(t)', [id]));
    }

    _own(caller, id) {
        const hosted = this._hosted.get(id);
        if (hosted?.caller === caller)
            return hosted;
        findWindow(id);
        throw new CallError('Denied', 'the window is not attached');
    }

    _release(hosted) {
        this._hosted.delete(hosted.id);
        try {
            hosted.release();
        } catch (e) {
            // One window must not keep the others from being given back.
            console.error(e, 'yerminal: a window was not given back completely');
        }
    }

    _List() {
        const windows = global.display.sort_windows_by_stacking(allWindows().filter(w => !w.is_override_redirect()));
        const list = windows.map(win => {
            const hosted = this._hosted.get(win.get_id());
            const frame = win.get_frame_rect();
            return {
                id: win.get_id(),
                pid: win.get_pid(),
                wayland: isWayland(win),
                instance: win.get_wm_class_instance() ?? '',
                class: win.get_wm_class() ?? '',
                title: win.get_title() ?? '',
                sandbox: win.get_sandboxed_app_id(),
                frame: numbers(frame),
                normal: isNormal(win),
                visible: frame.width > 0 && frame.height > 0,
                minimized: win.minimized && !hosted?.parked,
                maximized: isZoomed(win),
                fullscreen: win.is_fullscreen(),
                moving: hosted?.moving ?? false,
            };
        });
        return new GLib.Variant('(s)', [JSON.stringify(list)]);
    }

    _Active() {
        return new GLib.Variant('(t)', [global.display.focus_window?.get_id() ?? 0]);
    }

    _Attach(caller, id, mainId) {
        const win = findWindow(id), main = findWindow(mainId);
        if (main.get_pid() !== caller.pid)
            throw new CallError('Denied', 'the main window belongs to another program');
        let hosted = this._hosted.get(id);
        if (hosted && hosted.caller !== caller)
            throw new CallError('Denied', 'the window is attached already');
        if (hosted && hosted.main !== main) {
            this._release(hosted);
            hosted = null;
        }
        if (!hosted) {
            if (win === main || !isNormal(win) || win.is_override_redirect())
                throw new CallError('Failed', 'this kind of window cannot be attached');
            hosted = new Hosted(win, main, caller, (signal, window) => this._tell(caller, signal, window));
            this._hosted.set(id, hosted);
            win.connectObject('unmanaging', () => {
                this._hosted.delete(id);
                hosted.drop();
                this._tell(caller, 'Gone', id);
            }, hosted);
            main.connectObject('unmanaging', () => this._release(hosted), hosted);
        }
        return new GLib.Variant('((iiii))', [hosted.saved.frame]);
    }

    _Place(caller, id, rect, clip) {
        this._own(caller, id).place(rect, clip);
    }

    _frame(hosted) {
        const frame = hosted.win.get_frame_rect(), main = hosted.main.get_frame_rect();
        return new GLib.Variant('((iiii))', [[frame.x - main.x, frame.y - main.y, frame.width, frame.height]]);
    }

    _Clip(caller, id, clip) {
        const hosted = this._own(caller, id);
        hosted.cut(clip);
        return this._frame(hosted);
    }

    _Unbind(caller, id) {
        const hosted = this._own(caller, id);
        hosted.unbind();
        return this._frame(hosted);
    }

    _Show(caller, id, shown) {
        this._own(caller, id).show(shown);
    }

    _Capture(caller, id) {
        return this._own(caller, id).capture();
    }

    _Close(caller, id) {
        this._own(caller, id).win.delete(global.display.get_current_time_roundtrip());
    }

    _Release(caller, id) {
        const hosted = this._hosted.get(id);
        if (hosted?.caller === caller)
            this._release(hosted);
    }
}
