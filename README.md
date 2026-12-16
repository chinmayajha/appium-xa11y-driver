# appium-xa11y-driver

An [Appium 3](https://appium.io) driver for native desktop apps on macOS, Linux and Windows. On Windows it is proven only on Windows Server 2022 (see Known gaps). It reads the accessibility tree of the operating system (AXUIElement, AT-SPI2, UI Automation) through [xa11y](https://github.com/xa11y/xa11y) and serves it over WebDriver.

Appium and this driver run on the Host: the machine that shows the app. A Client (optics, a WebDriver test, an MCP server) connects over WebDriver. The terms are in [GLOSSARY.md](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/GLOSSARY.md). The design is in [ARCHITECTURE.md](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/ARCHITECTURE.md).

## Install

Run the setup script for the OS of the Host. The script installs Appium 3 and the driver, and runs Appium as a service inside the Desktop session. You can run it again: it changes only what is missing.

```bash
hosts/linux/setup.sh
```

```bash
hosts/mac/setup.sh
```

On Windows, in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File hosts\windows\setup.ps1
```

| Option | Meaning |
|---|---|
| `--driver <path>` | Install the driver from a checkout. The default is the npm package. |
| `--address`, `--port` | Where Appium listens. The default is `127.0.0.1:4723`. Appium has no authentication, so do not open it to a network. |
| `--no-service` | Install only. Then start Appium in the Desktop session with `host.sh run`. |
| `--fixtures` (Linux) | Also install the apps that the conformance suite uses. |
| `--display`, `--size`, `--before`, `--replace` (Linux) | Use a given display; set the Xvfb size; run a command before each start; replace an older systemd user unit. |

The Windows script has the same options as PowerShell parameters: `-Driver`, `-Address`, `-Port` and `-NoService`. On Windows, the script installs the Visual C++ runtime when it is missing, and that needs an administrator one time.

On Linux the service is a systemd user unit, `appium-xa11y.service`, with linger on. It uses the X11 display that is there. If there is no display, it starts Xvfb with a cookie, the Openbox window manager, a D-Bus session and the AT-SPI bus. When the Host has no user bus (`$XDG_RUNTIME_DIR/bus`), other apps on that display use the same D-Bus session through X11 autolaunch. An example is an app that you start from an SSH shell with `DISPLAY` and `XAUTHORITY=~/.local/share/appium-xa11y/Xauthority`. Docker and CI use the same script.

On macOS the service is a LaunchAgent, `appium-xa11y`. The service runs on its own Node.js, and that Node.js must have Accessibility and Screen & System Audio Recording. When you start Appium with `host.sh run` in a terminal, the terminal app must have these permissions.

After the start of the LaunchAgent, the script reads `GET /xa11y/status`. When a permission is missing, the script shows the app or Node.js to grant and the restart command. It also opens the panes of the missing permissions in System Settings > Privacy & Security. With `--no-service`, the script shows the permissions of the terminal app. Screenshots need Screen & System Audio Recording. Pointer actions do not need it.

`GET /xa11y/status` needs no session. It gives the `platformName` of the Host. On macOS it also gives `accessibility`, `screenRecording`, `grantTo` and `next`:

- `accessibility` and `screenRecording` are `true` when macOS gives the permission to `grantTo` now.
- `grantTo` is the app or Node.js that gets the permissions.
- `next` tells what to do when a permission is missing.
- `background` tells what [background mode](#background-mode) gives on this Host: `input`, `screenshots`, and a `reason` when one of them is not available.

On Linux it also gives `session`, `checks` and `next`:

- `session` is `x11` or `wayland`.
- `checks` has one entry for each thing that the Desktop session must give Appium. An entry has a `name`, `ok`, and a `next` step when `ok` is `false`.
- `next` is the step of the first check that is not ok.

On each OS, a boolean of the answer and the `ok` of a check tell one thing that Appium needs: `false` means that it is missing, and `next` then tells the step. A client can show the answer with no rule for an OS.

| Check | Session | It is ok when |
|---|---|---|
| `sessionBus` | all | Appium has the D-Bus session bus of the Desktop session |
| `accessibilityBus` | all | the AT-SPI bus answers |
| `display` | X11 | the X server of `DISPLAY` answers |
| `waylandDisplay` | Wayland | the socket of `WAYLAND_DISPLAY` is there |
| `uinput` | Wayland | Appium can write to `/dev/uinput`, which carries the keys and the pointer |
| `swaySocket` | Sway | Sway answers on `SWAYSOCK`, which gives the window positions |
| `pipewire` | Sway | PipeWire runs, which the screenshot portal needs |
| `screenshotPermission` | GNOME | the answer to "Allow Applications to Take Screenshots?" is stored as yes |
| `overviewClosed` | GNOME | the Activities overview is closed; while it is open, keys go to its search field |

When you give a permission while Appium runs, restart Appium.

On Windows the service is a logon task, `appium-xa11y`, of the user that runs the script. That user must be logged on to the desktop.

To install by hand:

```bash
appium driver install --source=npm appium-xa11y-driver
```

## Capabilities

| Capability | Meaning |
|---|---|
| `platformName` | The OS of the Host: `Mac`, `Linux` or `Windows`. A different value fails the session. |
| `appium:automationName` | `Xa11y` |
| `appium:app` | The app to start: an `.app` path, a bundle id or the name of an installed app on macOS, an executable on Linux and Windows. The session attaches to the new process. On macOS, when the app runs before the start, the session attaches to that instance and does not stop it at the end. On macOS, an app starts with `-ApplePersistenceIgnoreState YES`, so it does not open the windows of its last run. A Chromium app on macOS starts with `--force-renderer-accessibility` instead; when it runs without that flag and does not accept `AXManualAccessibility`, the driver quits it and starts it again (work that is not saved is lost). On Linux, a Chromium app (found by the resource packs next to its executable, so not a snap or flatpak) starts with `--force-renderer-accessibility` and `ACCESSIBILITY_ENABLED=1`. On Windows, when the executable is a launcher that exits, for example `calc.exe`, the session attaches to the app that the launcher started. On Linux, when the executable starts the app as a child (for example a wrapper script), the session attaches to that child. On Linux, when an instance of the app runs before the start, and the new process exits with code 0 and shows no window, the driver takes it as a handoff to that instance. The driver stops that instance and starts the app again. Work that is not saved in that instance is lost. The driver cannot tell a handoff from an argument that makes the app write text and exit with code 0, such as `--version`: then the driver also stops the running instance. When no instance ran before the start, the driver attaches to the instance that the app starts (an app that detaches itself). When the new process exits with a different code or on a signal, the session fails and the running instance stays. To keep a running app, attach with `appium:appName`. |
| `appium:appArguments` | Arguments for `appium:app` |
| `appium:appName` | Attach to a running app by its name. The case and invisible format characters of the name are not important. If you do not give `app` or `appName`, the session attaches to the frontmost app. |
| `appium:launchTimeout` | Milliseconds to wait for the app. The default is 20000. |
| `appium:terminateOnDelete` | Stop the apps that the session started when the session ends. The default is `true`. |
| `appium:failureArtifacts` | A folder on the Host. When a command fails, the driver saves the Page source and a screenshot there and writes their paths to the log. The folder keeps the 50 newest failures. |
| `appium:background` | `true` keeps the Session app behind other windows: see [Background mode](#background-mode). It needs `appium:app` or `appium:appName`. Only macOS has it. The default is `false`. |

## Commands

Sessions; find one or more elements; click, send keys, clear, text, attribute, property, name (the role), rect, displayed, enabled, selected, active element; page source; screenshots of the Desktop and of an element; window rect; W3C actions with `pointer`, `key` and `wheel` sources; release actions; `activateApp`; `terminateApp`. The log shows the duration of each command.

| Locator strategy | Finds |
|---|---|
| `xpath` | XPath on the Page source |
| `accessibility id` | `@id`, then `@name` |
| `id`, `name` | `@id`, `@name` |
| `class name` | the role (the tag), for example `button` |
| `-xa11y selector` | an [xa11y selector](https://xa11y.dev/reference/selectors/), for example `button[name='OK']` |

### `xa11y:` execute methods

| Method | Arguments |
|---|---|
| `xa11y: chord` | `keys`, for example `primary+a`, `cmd+shift+s`, `Enter`. `primary` is Cmd on macOS and Ctrl on Linux and Windows. On macOS, the chords that lock the screen (`ctrl+cmd+q`), log the user out (`cmd+shift+q`) and open Force Quit (`cmd+option+esc`) fail with `invalid argument`, also as W3C key actions. |
| `xa11y: typeText` | `text`. It types into the frontmost app, or in background mode into the Session app. |
| `xa11y: focusWindow`, `xa11y: closeWindow` | `name` (optional). Background mode refuses `focusWindow`. |
| `xa11y: launch` | `app`, `arguments` (optional). The session switches to the new app. |
| `xa11y: switchApp` | `name` or `pid`. The session switches to the app, but does not bring it to the front. |
| `xa11y: listApps`, `xa11y: listWindows`, `xa11y: activeAppInfo` | none |

### Page source

Each element is one XML tag. The tag is the xa11y role (`button`, `text_field`, `menu_item`). Each element has these attributes:

| Attribute | Meaning |
|---|---|
| `type` | the role of the OS (`AXButton`, `push button`, `Button`) |
| `name`, `value`, `label` | the accessible name, value and description |
| `id` | the Stable id (AXIdentifier, AutomationId) if the app sets one. It is empty on Linux, because AT-SPI has no stable id. |
| `enabled`, `visible`, `focused`, `selected`, `checked` | the state |
| `clickable`, `checkable`, `editable`, `scrollable` | from the role and the actions of the element |
| `x`, `y`, `width`, `height` | the bounds in Desktop coordinates |

An element with no reliable bounds has no `x`, `y`, `width` and `height`, and has `visible="false"`. The tree contains the Session app and its windows. On macOS the menu bar is not in the tree.

### Coordinates

Bounds, screenshots and pointer actions use one space: the Desktop coordinates of the main display. On macOS the unit is the point, so the driver scales a Retina screenshot to points. A click at a pixel of the screenshot goes to that point. A pointer move outside the Desktop fails with `move target out of bounds`. Element clicks and element screenshots use the part of the element that its scroll areas and its window show.

### Input

The driver uses an Accessibility action first. Send keys to an editable element sets the text through the accessibility API, and a click on a button uses its press action. Then the app can stay behind other windows. On Windows, send keys is Raw input (see Known gaps), and a click on a button, link or menu item is a Raw click, because a WinForms press that opens a message box blocks the app's accessibility until the box closes.

Chords, `xa11y: typeText`, W3C actions and clicks on elements with no press action are Raw input. A special key in send keys, for example Backspace, is Raw input too, and the text after it is also Raw input, so that all of it arrives in order. The OS sends Raw input to the frontmost app. So the driver sends Raw input only when the Session app is frontmost. Before a click or send keys, the driver brings the Session app to the front. If a different app stays in front, for example a system alert, the command fails with `invalid element state` and sends nothing. In send keys to a field that has one line, Return and Tab are keys. Send keys does not hold a modifier key: for a key combination, use `xa11y: chord`. Send keys with the W3C NULL key (U+E000) fails with `invalid argument`.

On macOS the driver sends wheel actions as continuous pixel scroll events, the same events that a trackpad sends. Tools that invert the mouse wheel change only line events, so a positive `deltaY` scrolls down on all Macs. On Linux the driver changes wheel deltas to scroll lines of 20 px.

On Linux, after a pointer button is released, the driver waits until 50 ms have passed before the next pointer move or press. GTK 4 loses a click that comes in the same turn of its main loop as the previous release. The wait does not change a double click.

### Background mode

With `appium:background`, the driver never brings an app to the front, and a person can use the same Mac while a suite runs. The pointer does not move. [ADR 0010](docs/adr/0010-background-mode.md) has the reasons.

The session-create response has `xa11y:background`:

```json
{ "input": "full", "screenshots": false, "reason": "Kiro does not draw its windows while other windows cover them, so its image would be old. Start it through the session (appium:app), which adds --disable-backgrounding-occluded-windows" }
```

| | In background mode |
|---|---|
| Accessibility actions | The same as without it. |
| Raw input | Goes to the process of the Session app. `xa11y: typeText` and key actions type into the Session app, not into the frontmost app. |
| Screenshots | Show only the windows of the Session app, at their positions, on black. The size is the size of the Desktop. A screenshot never comes from a capture of the Desktop. Screenshots are off, with a `reason`, for a Chromium app that runs without `--disable-backgrounding-occluded-windows` (the session adds it when it starts the app) and for a Gecko app. |
| App start | The app starts behind. When an app takes the front at its start (an Electron app each time, other apps at some starts), the driver gives the front back to the app that had it. |
| `activateApp`, `xa11y: launch` | Attach or start, and the app stays behind. |

These fail with `invalid element state` and send nothing:

- a chord with Command, for example `primary+a`, also when a W3C key action holds Command;
- a drag (a pointer move with a button held). A press goes out with its release, so the app gets no part of a drag;
- a wheel scroll in a Chromium or Gecko app;
- a right-click, a click with Control held, and the click command on a pop-up button, a menu button or a menu bar item, because a menu brings the window to the front;
- Raw input when the app has no window on the current Space, or no window at the point.

`xa11y: focusWindow` fails with `unsupported operation`. `xa11y: switchApp` needs a `name` or a `pid`.

The window of the Session app stays under the window in front when that window got a real click. When the window in front got no real click since it came to the front (a script brought it there, or nobody uses the Mac), the window of the Session app can come above it at the start of the session or at a click. The frontmost app and the keyboard focus do not change.

Send keys with Raw text reads the value of the element again. If the value did not change, the command fails and the driver does not type again. In a Chromium or Gecko app, send keys clicks the element first, because the page takes keys only after a click. The click puts the caret at the center of the element. Send keys to a password field empties the field through accessibility and then types, so the text is there only once.

The driver cannot see these, and they have no error:

- A click at a point (W3C actions) on a text view or a table of an AppKit app is lost. Use a click on the element.
- A press on a control that opens a menu, and is not one of the three roles above, brings the window to the front.
- Keys with no element do not arrive in a Chromium or Gecko app that got no click in the session.
- A window on a second display is not in the screenshot. A screenshot of an element on a second display gives an error.

## Command notes

Some commands are different from other Appium drivers.

| Command | Behaviour |
|---|---|
| `GET /window/rect` | The rect of the Desktop, not of a window. Its size is the size of a screenshot. In background mode it is the rect of the main display. |
| `POST /window/rect` | Moves and resizes the main window of the Session app, and gives its new rect. |
| `GET /element/:id/rect` | `{x: 0, y: 0, width: 0, height: 0}` for an element with no reliable bounds. |
| `GET /element/:id/property/:name` | The same as `GET /element/:id/attribute/:name`. |
| `GET /element/:id/text` | The value of the element. If it is empty, the name. If that is empty, the description. |
| `activateApp` | Attaches the session to a running instance of the app and brings it to the front. The app id is the same as for `appium:app`. If no instance runs, it starts the app, as `xa11y: launch` does. In background mode the app stays behind. |
| `terminateApp` | Stops this app: the instances that the session started, and the instance that runs now. It gives `true` if there was one. |
| `execute` | Only the `xa11y:` methods. Other scripts fail with `unknown method`. |

## Surfaces

| Surface | Prepare the Host | The Client connects to |
|---|---|---|
| This machine | `hosts/<os>/setup.sh` | `http://127.0.0.1:4723` |
| A local VM or a cloud machine | the same script in the VM | an SSH tunnel to `127.0.0.1:4723` from a free local port, one port for each VM |
| instabox | `instabox create --setup-file hosts/linux/setup.sh`, or a box from a saved snapshot | `instabox port-forward <box> 4723` |
| Docker | `docker build -f docker/linux/Dockerfile -t appium-xa11y-linux .`, then `docker run -p 127.0.0.1:4723:4723 appium-xa11y-linux` | `http://127.0.0.1:4723` |
| CI | the script on the runner ([.github/workflows/ci.yml](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/.github/workflows/ci.yml)) | `127.0.0.1:4723` on the runner |

### Where the Client runs

Each WebDriver command is one round trip. Through a tunnel, the time of a suite increases with the latency.

- To write and try a suite (optics live mode, natural-language mode, MCP), run the Client on your machine through the tunnel.
- For jobs and CI, run the Client on the Host. [examples/optics-ci.yml](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/examples/optics-ci.yml) runs optics on the Host. [examples/optics/](https://github.com/chinmayajha/appium-xa11y-driver/tree/main/examples/optics) has a macOS TextEdit suite and a Linux Calculator suite.

On an instabox box, the conformance suite took 18.0 s with the Client on the Host and 77.0 s with the Client on a laptop through the tunnel.

## Tests

The conformance suite is the test of the driver. It talks WebDriver to a running Appium and drives the fixture apps of the OS of the Host: TextEdit, Calculator, Activity Monitor and Dictionary on macOS; mousepad, gnome-calculator and gtk3-widget-factory on Linux; Notepad and Calculator on Windows.

```bash
npm run conformance -- --url http://127.0.0.1:4723
```

Add `--os linux`, `--os mac` or `--os windows` when the Client and the Host have different operating systems, for example through a tunnel. The suite uses no mocks. [CONTRIBUTING.md](CONTRIBUTING.md) has the first run for each Host.

## Adding an OS

Read [ARCHITECTURE.md](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/ARCHITECTURE.md#adding-an-operating-system). In short: write a `Platform` in `src/platforms/`, add fixture apps to the conformance suite, write `hosts/<os>/setup.sh`, and add a CI job. For a call that the OS cannot do yet, throw `notSupportedYet('<os>', '<call>')`: the Client gets `Not supported yet on <os>: <call>`. Do not use the behavior of a different OS. The OS is supported when the conformance suite passes on a real Host.

## Known gaps

- Windows: proven only on Windows Server 2022, with Notepad and the classic Calculator. Not run on Windows 10 or 11, where `calc.exe` starts a different Calculator app.
- Windows: send keys is Raw input. The driver focuses the element first, and on Windows a focus also brings its window to the front. xa11y types through UI Automation at the caret, but it does not move the caret ([docs/xa11y-gaps.md](docs/xa11y-gaps.md), Windows item 16).
- Windows: the xa11y binary needs the Microsoft Visual C++ 2015–2022 runtime. A clean Windows Server does not have it.
- Linux: proven only on X11, and `hosts/linux/setup.sh` prepares only an X11 session. On a Wayland session the driver knows where a window is only on Sway (`SWAYSOCK`). On other Wayland sessions (GNOME, for example) no element has bounds: `displayed` is false, and pointer actions on an element, element screenshots and window commands fail. An Accessibility click and send keys work there.
- Linux, Sway: an element of a GTK 3 menu or popup has no bounds, and the bounds of an item in a GTK 4 popover are 6 to 7 px off. A window command moves only a floating window, and it fails for a floating window, because xa11y 0.16.3 does not find that window in the Sway tree ([xa11y #752](https://github.com/xa11y/xa11y/pull/752)).
- Linux: GTK 4 apps are proven on GTK 4.18 (Debian 13). With xa11y 0.15.4, a GTK 4 app on GTK 4.14 (Ubuntu 24.04) had no window and its elements had no bounds. xa11y 0.16.3 lists the window ([docs/xa11y-gaps.md](docs/xa11y-gaps.md), Linux item 7), but the driver was not run on Ubuntu 24.04 with it. GTK 3 apps work on Ubuntu 24.04. Docker and CI use Debian 13.
- Linux: elements have no Stable id.
- Linux, GTK 4: AT-SPI runs an action later in the main loop of the app. If you mix an Accessibility click and Raw input, the Raw input can arrive first.
- macOS: a second process cannot take a screenshot while a different process holds a capture. The screenshot command fails after 10 s, and the next screenshots fail at once while that capture does not return. Stop the process that holds the capture. If screenshots still fail, restart Appium. Pointer actions do not take a screenshot, so they continue to work.
- macOS: on a Mac with more than one display, `GET /window/rect` and screenshots cover one display, and pointer actions can reach all displays.
- macOS, background mode: proven on macOS 26.6 with TextEdit, Calculator, Chrome 159 and one Electron app. It uses one private call of macOS and one call that the macOS 15 SDK removed. When macOS does not have them, the session reports `screenshots: false` or is refused.
- macOS: inline predictive text adds a predicted word to the value of a text field, and setting the value fails while the prediction shows. Turn it off on a test Host: System Settings > Keyboard > Text Input > Edit > Show inline predictive text.

[docs/xa11y-gaps.md](https://github.com/chinmayajha/appium-xa11y-driver/blob/main/docs/xa11y-gaps.md) has each xa11y limit with a short repro, and the problems that come from other parts.

## License

MIT
