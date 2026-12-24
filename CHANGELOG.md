# Changelog

All notable changes to this project are in this file. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.9]

### Changed

- The package metadata has the website of the author. The driver has no change.

## [0.1.8]

### Added

- macOS: background mode. With the capability `appium:background`, the driver never brings an app to the front and does not move the pointer, so a person can use the Mac while a suite runs. Raw input goes to the process of the Session app. A screenshot shows only the windows of the Session app. The session-create response has `xa11y:background`, and `GET /xa11y/status` has `background`: what the mode gives on this Host and for this app. The README section "Background mode" has the input that the mode refuses and the limit for the order of the windows. The session needs `appium:app` or `appium:appName`.

### Changed

- macOS: the chords that lock the screen (`ctrl+cmd+q`), log the user out (`cmd+shift+q`) and open Force Quit (`cmd+option+esc`) fail with `invalid argument` in each session, from `xa11y: chord` and from W3C key actions. Before, the driver sent them.

## [0.1.7]

### Fixed

- On Linux, the driver takes a session for Wayland by the rule of xa11y: a `WAYLAND_DISPLAY` wins, unless `XDG_SESSION_TYPE` is `x11` and `DISPLAY` is set. Before, the driver wanted `XDG_SESSION_TYPE=wayland`. A Sway that starts from a console has `XDG_SESSION_TYPE=tty`. There, `GET /xa11y/status` gave `session: x11`, and an element had the position in its window as its bounds.
- On Sway, an element of a window that Sway hides has no bounds. Before, a hidden window (a tab behind another, or a window on another workspace) took the place of the one window of its app in view when the two had the same size, so a click on its element went to the window in view.
- On Linux, `GET /xa11y/status` runs its checks at the same time. Before, they ran one after the other, so a session whose services do not answer took up to 15 s.
- The `waylandDisplay` and `pipewire` checks connect to the socket in `XDG_RUNTIME_DIR`. Before, the `waylandDisplay` check looked only for the file, which can stay after the compositor stops.
- The `accessibilityBus` check uses `AT_SPI_BUS_ADDRESS` when it is set, as the driver does when it reads bounds.

## [0.1.6]

### Added

- On Linux, `GET /xa11y/status` also gives `session`, `checks` and `next`. `session` is `x11` or `wayland`. Each check is one thing that the Desktop session must give Appium: the D-Bus session bus and the AT-SPI bus; on X11 the display; on Wayland the Wayland display and write access to `/dev/uinput`; on Sway its socket and PipeWire; on GNOME the stored screenshot permission and a closed Activities overview. A check that is not ok has a `next` step, and the top-level `next` is the step of the first check that is not ok.
- On a Sway session, an element of a Wayland window has its bounds in Desktop coordinates. The driver reads the place of the window from Sway (`SWAYSOCK`) and the place of the element in the window from AT-SPI. This is proven for GTK 3 and GTK 4 apps, for tiled and floating windows, for an output scale of 1 and 2, and for apps that run through XWayland. Pointer actions land on these bounds.

### Changed

- **Breaking:** The driver uses xa11y 0.16.3. Before, it used 0.15.4. The Page source shows the names and roles that xa11y 0.16.3 gives:
  - On macOS, a button with no title has its text in `name`, and `label` is empty. Before, the text was in `label`. For example, the Search button of Dictionary has `name="Search"` and `label=""`.
  - On macOS, a static text has its text in `name`. Before, `name` was empty. For example, a source in the list of Dictionary has `name="Wikipedia"`.
  - A landmark region has the tag `landmark`. Before, a navigation landmark had the tag `navigation`.
  - On Windows, the text area of Notepad (a Win32 Edit control) has the tag `text_area`. Before, it had the tag `web_area`.
  - `xa11y: typeText` fails with `Invalid action data` while a key-down action holds a modifier key. Release the key first, or use a Chord. Before, the text went out with the modifier held.
  - xa11y 0.16.3 also changes these parts of the Page source, which the tests of the driver do not cover. On macOS, a table lists each cell one time. On Linux, a switch of a GTK 4 app has the tag `switch` on AT-SPI 2.56 and later, a window of a GTK 4.14 app has the tag `window`, and an element that is not showing has `visible="false"`. On Windows, an element of a minimized window, and an element that is scrolled out of its container, has `visible="false"`.
- A pointer position goes to xa11y as whole Desktop coordinates. xa11y 0.16 refuses a position that is not a whole number.
- On a Wayland session, an element whose position on the screen is not known has no bounds in the Page source and its `visible` is `false`. A command that needs the bounds fails with `invalid element state` and tells why. Before, the Page source gave the position in the window as the position on the screen, so a pointer click went to a wrong place: on GNOME, a click on a GTK 4 button went to the top left corner of the screen and opened the Activities overview. This is the case for all elements on a Wayland session that is not Sway (GNOME, for example), and on Sway for the elements of a GTK 3 menu or popup. An Accessibility click and send keys through the accessibility API do not need bounds, so they work as before.
- On Windows, a click on a button, link, menu item or split button is a Raw click at the centre of its visible part. Before, the click used the UI Automation Invoke action. A WinForms Invoke that opens a message box returns only when the box closes, and until then the app answers no other UI Automation call. So each click that opened a message box made the next commands fail with `UIA_E_TIMEOUT` for about 40 s.
- On Windows, a click on a check box toggles it, and a click on a list item, tab or radio button selects it. Before, the click used Invoke, which opens a list item: in 7-Zip, a click on a file opened it. A click on an item of a drop-down list still uses Invoke, which chooses the item and closes the list.

### Fixed

- Send keys into an empty password field types the text once. A password field takes the text through the accessibility API and shows no value, so before, the driver also typed the text as Raw input and the field held it twice.
- In send keys, the driver waits 50 ms after each Raw key. Before, LibreOffice Calc read three Tab keys sent together as one.
- When the Session app has quit, `xa11y: listWindows` gives an empty list. Before, on Linux, the command failed with an AT-SPI error, so a client could not see that the app had quit.
- A menu item in a drop-down menu is not clipped to the menu item that opens the menu. Before, a click on an item of a submenu (Edit, Line Operations, Sort Lines in Notepad++) failed with `element not interactable`.

## [0.1.5]

### Changed

- On macOS, the driver starts an app with `-ApplePersistenceIgnoreState YES`, so the app does not open the windows of its last run again. A Chromium or Gecko app (Electron, CEF, Chrome, Edge, Brave, Firefox) does not get it, because it keeps its own session. When `appium:appArguments` sets it, the driver does not add it.
- On Linux, the driver starts a Chromium app (Electron or CEF) with `--force-renderer-accessibility` and `ACCESSIBILITY_ENABLED=1`, so its web content is in the Page source. The driver finds a Chromium app by the resource packs next to its executable, so it does not find a snap or flatpak app. Start such an app with the flag in `appium:appArguments`.

### Fixed

- On Linux, keyboard input reaches a Chromium app (Electron or CEF). Chromium does not mark its window active over AT-SPI, so the driver also takes the window that the window manager has active (`_NET_ACTIVE_WINDOW`). Before, send keys failed with "did not come to the front".
- Send keys that goes out as Raw input fails with `invalid element state` when the field loses keyboard focus before or while the driver types. Before, the command passed and the text could go to a different control. A field that does not report its focus is not checked, and after a Raw Tab or Return in the text the field is not checked again.

## [0.1.4]

### Added

- `GET /xa11y/status` gives the `platformName` of the Host without a session. On macOS it also gives the permissions of Appium and the app or Node.js that gets them. When a permission is missing, it gives the next step. `hosts/mac/setup.sh` shows that next step and opens the panes of the missing permissions.

### Changed

- On macOS, a permission error names the app or Node.js that gets the permissions. For the LaunchAgent, it also gives the `launchctl kickstart` command that restarts Appium. Other Host errors give the permission step only when a permission is missing.

### Fixed

- A session whose `platformName` is not the OS of the Host fails with `session not created`, and the error names the OS of the Host. Before, the driver started the session on the Host OS.
- The setup scripts stop when a different process holds the Appium port, before they install Appium or change the service. They name that process and the `--port` option (`-Port` on Windows). `host.sh run` and `host.ps1` do the same check. Before, setup reported success when a different Appium answered on the port.
- On Windows, `setup.ps1` waits until the Appium of its logon task answers. Before, it reported success when it started the task.
- On a Linux Host with no user session bus, the D-Bus session that `host.sh run` starts is the X11 autolaunch bus of the display. Before, an app that started on the display outside Appium (for example from an SSH shell) started a second session bus and a second AT-SPI bus. Then sessions failed with `runs, but it has no accessible app`, or the AT-SPI registry timed out.
- An element handle stays on its element when siblings of a different kind come or go. Before, the handle kept the raw index of each ancestor. On macOS, a table lists its rows before its columns and its header. When a row came or went, the driver reported a header button (`% CPU` in Activity Monitor) as stale.

## [0.1.3]

### Added

- On macOS, `appium:app` takes the name of an installed app, for example `Notes`, in place of a path or a bundle id. The driver looks for `<name>.app` in the app folders, and the case of the name is not important.

### Changed

- On macOS, when the app of `appium:app` runs before the start, the session attaches to it and brings it to the front. Before, the driver started a second instance. The session does not stop that app when it ends.
- On macOS, when the app is a Chromium app (Electron or CEF, for example Spotify), the driver starts it with `--force-renderer-accessibility`, so its web content is in the Page source. When it runs before the start without that flag, the driver asks it for its web tree through `AXManualAccessibility`. If the app does not accept that, the driver quits the app and starts it again with the flag. Work that is not saved in that app is lost.
- Before a click or send keys, the driver brings the Session app to the front when a different app is in front. Raw input goes only to the Session app (ADR 0002): if the Session app does not come to the front, the command fails with `invalid element state` and sends nothing.
- `appium:appName` matches without case and without invisible format characters, so `whatsapp` attaches to the app named `\u200eWhatsApp`. When no running app has the name, the error tells you to use `appium:app`.
- In send keys to a field that has one line, Return and Tab are keys. Before, they went into the value, and the field removed them.
- **Breaking:** In the Page source, the `show_menu` action does not make an element `clickable`, and the `scroll_to_visible` action does not make an element `scrollable`. Chromium gives these actions to all elements.
- **Breaking:** In the Page source, a button that opens a menu (`AXPopUpButton` on macOS) has `editable="false"`. It has the `combo_box` role, as a combo box does.

### Fixed

- Send keys to a field that accepts the accessibility call and keeps its value (Mac Catalyst apps such as WhatsApp) types the text as Raw input.
- A click on an element that has the press action and refuses it (a text field in Calendar) is a Raw click.
- The first click after the Session app comes to the front opens menus. Before, the app could drop that click.
- In send keys, a Return or Tab that follows text set through the field's value waits 300 ms, so the app reads the text first. Before, Calendar's quick event dropped the Return in 2 of 6 tries.
- In send keys, a line break that ends the text is the Return key, also in a text area or web area, so a chat message is sent. A line break inside the text stays part of the value. Before, Teams kept the message in the compose box.
- The host setup scripts read the whole Appium status before they match it, so a `set -o pipefail` shell does not report a running Appium as not ready.

## [0.1.2]

### Fixed

- On macOS, a pointer action reads the rect of each display and does not take a screenshot, so it does not need Screen Recording and does not stop when a screenshot does not return (xa11y gap 13). A point is in bounds only when one display contains it, so a point between two displays is out of bounds. Before, a point was in bounds only on the display of the screenshot. `GET /window/rect` and screenshots continue to cover one display.
- A screen capture that does not return in 10 s is an `unknown error` that names the likely cause, a capture that a different process holds, and tells how to recover. Screenshots, element screenshots, `GET /window/rect`, the screenshot of `appium:failureArtifacts`, and pointer actions on Linux and Windows take a capture. While that capture does not return, the next of these commands fail at the end of its 10 s, or at once after that. Before, the command did not return.

## [0.1.1]

### Added

- `hosts/windows/setup.ps1` prepares a Windows Host.
- `appium:failureArtifacts`: a folder on the Host. When a command fails, the driver saves the Page source and a screenshot there. The folder keeps the 50 newest failures.

### Changed

- Windows is supported: the conformance suite passes on Windows Server 2022 and on the GitHub `windows-latest` runner.
- **Breaking:** In the Page source, an element with the role `web_area` and the `set_value` action has `editable="true"`. Before, it had `editable="false"`. Windows Notepad shows its text area with this role.
- The text of an editable element is its value only. An empty field gives an empty text, not its name.
- A session that uses `appium:appName` brings the app to the front.
- On Windows, send keys is Raw input. The driver focuses the element first, and this brings its window to the front.
- Send keys with the W3C NULL key (U+E000) is an `invalid argument` error.
- A W3C pointer button above 2 is an `unsupported operation` error. Before, it was a left click.
- On macOS, a key that stays held 1 s after its release makes the command fail. Before, the command passed.
- A run of `setup.sh` again keeps the `--driver`, `--address`, `--port` and Linux display options of the last run, unless a flag changes them. A driver spec with a version or a tag, for example `appium-xa11y-driver@0.1.0`, is a pin, and `setup.sh` does not update it.
- `setup.sh` refuses Node.js 23, because Appium 3 does not accept it.

### Fixed

- A W3C `pointerMove` moves the pointer along its line over its `duration`: each event goes to the point for the time since the move started. A move with a button down has 5 events or more, so on a slow platform it can take longer than its `duration`. A move ignores `duration` and jumps when the driver does not know where the OS pointer is: the first move of a session, and a move after a wheel action or after an element click that the driver sends as Raw input. Before, the pointer jumped to the end point, and some apps did not see a drag.
- Two W3C click pairs at one place, with nothing between them, are one double-click. Before, they were two single clicks, which macOS does not take as a double-click.
- An unknown W3C action type is an `invalid argument` error, and `pointerCancel` is an `unsupported operation` error. Before, the driver ignored them.
- On macOS, a W3C `pointerDown` with no `pointerUp` right after it presses at the pointer, and a move while it is down is a drag. Before, it pressed at `(0, 0)`, on the Apple menu.
- On Linux, a session starts when `appium:app` is a wrapper that starts the app as a child, an app that detaches itself, or a single-instance app that already runs. For a single-instance app, the driver stops the running instance and starts the app again, so work that is not saved in that instance is lost. Before, the session failed after `appium:launchTimeout`.
- On Windows, when `appium:app` is a launcher that exits, for example `calc.exe`, the session attaches to the app that the launcher started.
- On Linux, a session with no `appium:app` and no `appium:appName` attaches to the app with the active window. Before, it attached to the window manager.
- On macOS, the driver finds the running copies of an app by its bundle id, so a different process that has the executable name in its arguments does not match. A bundle id starts the installed copy of the app before a copy in a build folder.
- `terminateApp` and the session end stop only a process that the session started and that still runs. An app that stopped gives `false`, and the driver does not send a signal to a new process with the same pid.
- When `performActions` fails, the driver releases the keys and buttons that it holds. When a release fails, the driver tries it again at the next release.
- A key or button release does not need the Session app in front, so a `performActions` call that only releases runs when a different app is in front.
- In W3C actions with more than one input source, each source stays on its own ticks. Before, a press and release pair moved its source one tick ahead of the other sources.
- A W3C action `duration` that is not a finite number of 0 or more is an `invalid argument` error.
- The W3C keys `;`, `=` and the numpad keys type their characters. A different W3C key code with no desktop key is an `invalid argument` error.
- A wheel action outside the Desktop is a `move target out of bounds` error. On macOS, a wheel action at a negative coordinate, for example on a display at the left of the main display, works.
- On macOS, Ctrl, Fn and NumericPad do not stay on after a key press. Before, later keys typed as chords.
- A find from an element searches only below that element and does not return the element itself.
- The `accessibility id` strategy matches `@id` first, and `@name` only when no element has that id, as the README says.
- An XPath that selects attributes or values is an `invalid selector` error at once. Before, it was a `no such element` error after the implicit wait.
- The Page source does not fail when an element goes out of the tree during the walk.
- An element screenshot that is partly off the Desktop has the size of its visible part. Before, the image was stretched.
- On Linux, `POST /window/rect` sets the window rect that `GET /window/rect` gives for a GTK 4 window.
- On Linux, the driver uses the X11 cookie that libXau uses. A failed X11 or D-Bus connection gives an error and does not leave a socket open.
- On Linux, `setup.sh` records a live desktop display, so a start after a reboot waits for that display and does not start Xvfb. It turns on linger before it checks the systemd user manager, and it tells you when it installs no service.
- On macOS, `setup.sh` fails when Appium does not answer. The Linux and macOS scripts wait for an Appium status, not for any server on the port.
- `setup.sh --driver <path>` saves a relative path as an absolute path in `host.env`.

## [0.1.0]

- First release: macOS and Linux (X11); Windows experimental.
