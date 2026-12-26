import { allowGnomeSetup, gnomeSetupText, removeGnomeSetup, useGnomeSetup, useGnomeSetupRefresh } from "../app-panel/gnomeSetup";

/** Settings > Apps: the state of yerminal's GNOME extension, with Allow and Remove. */
export function GnomeSetupControl() {
  const setup = useGnomeSetup();
  useGnomeSetupRefresh();
  const words = gnomeSetupText(setup);
  if (!words) return null;
  return <>
    <span className="settings-status" role="status">{words.label}</span>
    {words.allow && <button type="button" className="settings-button" disabled={setup.busy} onClick={() => void allowGnomeSetup()}>{words.allow}</button>}
    {setup.status?.installed && <button type="button" className="settings-button" disabled={setup.busy} onClick={() => void removeGnomeSetup()}>Remove</button>}
  </>;
}
