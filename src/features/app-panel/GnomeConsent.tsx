import { allowGnomeSetup, declineGnomeSetup, gnomeSetupText, useGnomeSetup, useGnomeSetupRefresh } from "./gnomeSetup";

/**
 * What the Apps panel shows about yerminal's GNOME extension: the question at first, then a calm
 * line with a way to allow it. Renders nothing where no extension is involved or it is active.
 */
export function GnomeConsent() {
  const setup = useGnomeSetup();
  useGnomeSetupRefresh();
  const words = gnomeSetupText(setup);
  if (!words || (setup.status?.state === "active" && !setup.updated)) return null;
  const asks = setup.status?.state === "notInstalled" && !setup.declined;
  return (
    <div className="app-panel-consent" role="group" aria-label="GNOME extension">
      {asks ? <>
        <p className="app-panel-name-title">Allow the Apps panel on this desktop?</p>
        <p>On Wayland, only the desktop itself can move another app's window. To keep your apps in this panel, yerminal needs a small extension inside GNOME.</p>
        <p>If you allow it, yerminal installs the extension for your user account. You then need to sign out and back in once. You can remove it at any time in Settings &gt; Apps.</p>
      </> : <p role="status">{words.text}</p>}
      {setup.problem && <p className="app-panel-consent-problem" role="alert">{setup.problem}</p>}
      {words.allow && (
        <div className="app-panel-name-actions">
          <button className="app-panel-name-button" type="button" disabled={setup.busy} onClick={() => void allowGnomeSetup()}>{words.allow}</button>
          {asks && <button className="app-panel-name-button" type="button" disabled={setup.busy} onClick={declineGnomeSetup}>Not now</button>}
        </div>
      )}
    </div>
  );
}
