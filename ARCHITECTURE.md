# Architecture

Terms are defined in [GLOSSARY.md](GLOSSARY.md). Decisions are in [docs/adr/](docs/adr/).

## Shape

```
Client (optics, WebDriver tests, MCP)
   │  WebDriver over HTTP (direct, or through an SSH tunnel)
   ▼
Appium 3 ─▶ Xa11yDriver            translates WebDriver commands, nothing else
               │
   ┌───────────┼─────────────┬──────────────┐
   ▼           ▼             ▼              ▼
 Target       Tree          Input          Screen
 Session app  Page source,  Frontmost      Screenshots in
 launch,      find, element guard, W3C     Desktop coordinates
 attach,      handles,      actions,
 switch       bounds        chords, typing
   └───────────┴──── Platform seam ─────────┘
                mac │ linux │ windows
                    ▼
                  xa11y  (UI Automation, AXUIElement, AT-SPI)
```

The external seam is the WebDriver protocol. Appium owns it. Every module below the driver is internal. Tests go through WebDriver, never past it.

## Modules

| Module | Interface | Hides |
|---|---|---|
| `Xa11yDriver` (`driver.ts`) | Appium `BaseDriver` commands, `xa11y:` execute methods and `GET /xa11y/status` (`updateServer`) | Only translation: WebDriver arguments to module calls, module errors to WebDriver errors |
| `Target` | `launch(app, args)`, `attach({ name, pid })`, `activate()`, `activateOrLaunch(appId)`, `terminate(appId)`, `window(name?)`, `focusWindow(name?)`, `closeWindow(name?)`, `moveWindow(rect)`, `windows()`, `list()`, `app`, `terminateLaunched()` | Process start and stop per OS, attach by pid or name, a running instance before a new launch, the wait for the first window, the list of launched pids |
| `Tree` | `source()`, `find(strategy, selector, context?, wait)`, `focused()`, `element(id)`, `rect(id)`, `visibleRect(id)`, `visibleCenter(id)`, `attribute(id, name)`, `state(id)`, `windowRect()` | The Page source contract, XPath over the snapshot, element handles and their identity (a handle of another app, or of another element at the same place, is stale; a handle path counts only the siblings of the same role and type, so rows that come or go do not move a table header), bounds in Desktop coordinates (toolkit corrections, hidden-element sentinels) |
| `Input` | `click(element)`, `type(text, element?)`, `clear(element)`, `chord(keys)`, `perform(actions)`, `release()` | Accessibility action first, Raw input second; the Frontmost guard on every Raw input path, or in Background mode the rules for an app that is behind; modifier release; wheel; key names |
| `Screen` | `capture()`, `capture(rect)`, `desktop()` | Scaling to Desktop coordinates; element and region images cut from one full capture |
| `Platform` | `platformName`, `primaryModifier`, `permissionHint`, `permissions`, `readiness`, `unplacedHint`, `launch`, `isFrontmost`, `frontmostName`, `activate`, `rawInput`, `background`, `systemChord`, `screens`, `windowShadow`, `elementRect`, `stableId`, `identity`, `platformRole`, `scrollTypes`, `menuButtonTypes`, `settleAfterReleaseMs`, `typeTextMovesCaret`, `terminate`, `startedAt`, `runningPid` | Everything that differs per OS and xa11y does not cover |

Rules:
- **Raw input exists only inside `Input`.** `Input` gets one `RawInput` for the session from the `Platform`: the Desktop session one (`rawInput`), or in Background mode the one that sends to the process of the Session app (`background.rawInput`). No other module sends input. The Frontmost guard is private to `Input`, so no path can skip it. Before a click or send keys, `Input` brings the Session app to the front; the guard then checks. `Target` activates the Session app when the session starts, on `xa11y: launch`, `xa11y: focusWindow` and `activateApp`. The guard checks again between the events of one action sequence; checks closer together than 100 ms share one result.
- **In Background mode nothing brings an app to the front.** `Target` starts the app behind and does not activate it, `Input` does not call the guard, and `driver.ts` takes each screenshot from `background.capture`, never from `Screen`. What cannot reach an app that is behind fails in `background.rawInput` or `background.raises` (ADR 0010).
- **A pointer move to a point on no screen fails** with `move target out of bounds`. The driver does not clamp it to a screen edge.
- **Coordinates exist only as Desktop coordinates.** `Tree.rect`, pointer input and `Screen` use the same space. Conversion happens once, in `Tree` (bounds) and `Screen` (images).
- **The Page source is a contract.** Tags are xa11y roles. Attributes: `type`, `name`, `value`, `label`, `id`, `enabled`, `visible`, `focused`, `selected`, `checked`, `clickable`, `checkable`, `editable`, `scrollable`, `x`, `y`, `width`, `height`. An element with no reliable bounds has no `x`/`y`/`width`/`height` and `visible="false"`. Changes are breaking changes for clients.
- **`Platform` is the only place that branches on the OS.** In `src/`, no `process.platform` outside `platforms/`.

## Platform seam

The seam has adapters for macOS, Linux and Windows. An adapter reports "Not supported yet on <os>: <call>" for a call that is not proven on its OS, and never falls back to the behaviour of another OS.

| Call | macOS | Linux (X11) | Windows |
|---|---|---|---|
| `launch` | an `.app` path, a bundle id or an app name; a running instance is the app (a Chromium app without its web tree is quit first); else `open -n -a` (a Chromium app with `--force-renderer-accessibility`), then the newest pid of the bundle executable; of several copies of a bundle id, the one in an app folder | spawn, detached, then the app in the process group of that process; when the group ends with no window and the spawned process exited with code 0: if an instance ran before the spawn (a single-instance app gave it the request), stop that instance and spawn again, else take the instance that appears within 2 s (an app that detaches itself); any other exit fails; an app that is accessible but shows no window for 5 s is the app | spawn, detached; when the process exits with no window (a launcher such as `calc.exe`), the new app whose parent is that process |
| `isFrontmost` | the pid of the xa11y foreground app | one window of the app is `active` (xa11y reads the EWMH active window) | the pid of the xa11y foreground app |
| `activate` | xa11y window activate; an error is ignored when the app is then frontmost | xa11y window activate (EWMH `_NET_ACTIVE_WINDOW` message) | xa11y window activate |
| `rawInput`: `wheel` | continuous pixel scroll events | xa11y wheel lines, 20 px to a line | xa11y wheel lines, 20 px to a line |
| `rawInput`: `movePointer` | xa11y move; with a button held, post the dragged event of that button with CoreGraphics (xa11y gap 22) | xa11y move | xa11y move |
| `rawInput`: `pressButton`, `releaseButton` | post the button event with CoreGraphics at the pointer (xa11y gap 22) | xa11y button down and up | xa11y button down and up |
| `screens` | the rect of each `NSScreen` frame, read again after 2 s; a failed read is not kept; only pointer actions use it, because the full screenshot covers one display | none: the one rect of `Screen.desktop()`, which takes a screenshot | none: the one rect of `Screen.desktop()`, which takes a screenshot |
| `rawInput`: `pressKey` | xa11y key tap; after an arrow, Home, End, page or F key, post a flags change without Fn and keypad | xa11y key tap | xa11y key tap |
| `rawInput`: `releaseKeys` | xa11y key up, then post a flags change without the released modifiers (and Fn and keypad, as `pressKey` does) and wait until the event source reports them up | xa11y key up | xa11y key up |
| `background` | `mac-background.ts`: events to the pid with the window number and the point in the window; one image for each window of the app; `open -g` (ADR 0010) | not supported yet | not supported yet |
| `systemChord` | Ctrl+Cmd+Q, Cmd+Shift+Q and Cmd+Option+Esc | none | none |
| `elementRect` | xa11y bounds | xa11y bounds; `INT_MIN` sentinels → none; GTK 4 and a Wayland session: see below | xa11y bounds |
| `stableId` | AX identifier | none (xa11y gives the AT-SPI object path, which changes each time the app starts) | AutomationId (xa11y gives the window handle of a Win32 control, which changes each time the app starts) |
| `identity` | AX identifier; when it is empty, the handle checks the name | D-Bus name and AT-SPI object path. They are the same while the app runs. | xa11y `stableId`: the window handle, else the AutomationId |
| `platformRole` | `ax_role` | `atspi_role` | the UIA control type name of `control_type_id` |
| `scrollTypes` | `AXScrollArea` | `scroll pane` | none: the scroll actions of the element tell |
| `settleAfterReleaseMs` | 0 | 50: GTK 4 loses a click that comes in the same main-loop turn as the previous release | 0 |
| `typeTextMovesCaret` | yes | yes | no, so send keys is Raw input (xa11y gap 16) |
| `terminate` | `SIGTERM` to the process | `SIGTERM` to the process group (the app starts detached), else to the process | `TerminateProcess` (Node `process.kill`) |
| `startedAt` | `ps -o lstart` | `/proc/<pid>/stat` start ticks | `Win32_Process` creation time (CIM, through PowerShell) |

**GTK 4 on X11.** GTK 4 gives `(0, 0)` as the screen position of every element. Its window-relative extents are correct, but relative to the visible frame of the window, not to the X11 window. GTK 4 draws its shadow inside the X11 window and announces its size in `_GTK_FRAME_EXTENTS`, and the size changes when the window gains or loses focus. So the Linux adapter calculates: element = X11 window position + `_GTK_FRAME_EXTENTS` (left, top) + AT-SPI `GetExtents(WINDOW)`. It reads the extents through its own small AT-SPI and X11 clients (`platforms/linux/`), with no `xprop` or `xdotool`. It finds the X11 window by pid and title. When no window or more than one window matches, the element has no bounds. GTK 4.14 (Ubuntu 24.04) gives its windows the role `generic`, with no position and no activate action, so xa11y 0.15.4 found no window. xa11y 0.16.3 lists the window ([docs/xa11y-gaps.md](docs/xa11y-gaps.md), Linux item 7), and the driver was not run on GTK 4.14 with it. The conformance suite, Docker and CI use Debian 13 (GTK 4.18). The GTK 4 calculation (`isGtk4`, `gtk4Rect`, `frameExtents`) exists only to correct GTK 4 bounds on X11. Delete it when an xa11y release gives screen positions for GTK 4 elements that include `_GTK_FRAME_EXTENTS` (see [docs/xa11y-gaps.md](docs/xa11y-gaps.md), Linux item 1). The clients in `src/platforms/linux/{atspi,dbus,x11,replies}.ts` stay, because the Wayland bounds, the active window and the status checks also use them.

**A Wayland session.** A Wayland client does not know where its window is, so GTK gives the position of an element in its window as the screen position (GTK 3) or gives `(0, 0)` (GTK 4). The adapter takes a session for Wayland by the rule of xa11y (`WAYLAND_SESSION`): a `WAYLAND_DISPLAY` wins, unless `XDG_SESSION_TYPE` is `x11` and `DISPLAY` is set. xa11y sends Raw input through `/dev/uinput` in screen positions, so the adapter must add the position of the window. Only the compositor knows it, and the adapter can read it only from Sway: `sway.ts` reads the window tree from the i3 IPC socket (`SWAYSOCK`) and finds the window by pid and title. The calculation is: element = position of the window frame in Sway (`rect` + `window_rect`) − position of the frame in the window surface + AT-SPI `GetExtents(WINDOW)`, which starts at the surface. A GTK 3 window with its own title bar keeps a margin for its shadow around the frame, so the adapter takes the frame from the extents of the window, or from the area of its children, and uses it only when its size is the size that Sway gives. If not, and for a window that Sway hides (a tab behind another, a window on another workspace), the elements have no bounds: ADR 0004 does not let the adapter guess. An element of a GTK 3 menu or popup also has no bounds, because GTK gives it a screen position that is not its place in the popup, and Sway does not tell where the popup is. An app that runs through XWayland has an X11 window (`ownsWindow`), and its bounds are screen positions, so it uses the X11 calculation. `windowShadow` gives the borders and the title bar that Sway draws, because a move and a resize in Sway include them. `readiness.ts` reads what the session gives Appium for `GET /xa11y/status`; it changes no state.

## Tests

- **Conformance suite** (`test/conformance/`): one WebDriver test set, run against the fixture apps of the OS it runs on. It is the definition of "this OS is supported" and of the Page source contract. It talks to a running Appium by URL, so the same suite runs on this Mac, on an instabox box through a tunnel, and in CI.
- **Fixture apps:** macOS: TextEdit, Calculator, Activity Monitor (a table whose rows change). Linux: `gtk3-widget-factory`, `gnome-calculator`, `mousepad`. Windows: Notepad, Calculator (`calc.exe` starts `win32calc.exe` on Windows Server).
- **Setup script checks** (`.github/workflows/ci.yml`): steps that run the scripts in `hosts/` on each runner. They examine the exit code and the output, for example when a different Appium holds the port.
- No mocks of xa11y or of the OS. A behaviour that cannot be tested on a real Desktop session is not tested.

## Hosts and Surfaces

One setup script per OS prepares a Host: [`hosts/`](hosts/). It installs Appium and the driver and runs Appium as a service **inside the Desktop session**, so it has the display, the session bus and the accessibility bus. On Linux it uses the Desktop session that exists; when there is none (CI, Docker, a bare server) it starts Xvfb, a D-Bus session and the AT-SPI bus.

| Surface | Host setup | Client connects |
|---|---|---|
| This machine | `hosts/<os>/setup.sh` | `http://127.0.0.1:4723` |
| Local VM, cloud machine | the same script in the VM | SSH tunnel to `127.0.0.1:4723` from a free local port, one port for each VM |
| instabox | `instabox create --setup-file hosts/linux/setup.sh`, or a box from a saved snapshot | `instabox port-forward <box> 4723` |
| Docker | `docker build -f docker/linux/Dockerfile -t appium-xa11y-linux .`: the image runs the Linux script | `docker run -p 127.0.0.1:4723:4723 appium-xa11y-linux`, then `http://127.0.0.1:4723` |
| CI | Linux: the script in a `debian:13` container. macOS: `xa11y/setup-a11y`, then the script. Windows: the script. | `127.0.0.1:4723` on the runner |
| Managed VM | the VM's own agent starts the same Appium and driver | its WebDriver hub |

**Where the Client runs.** Authoring (optics live, NL mode, MCP) runs on the user's machine through the tunnel. Jobs and CI run optics on the Host. On instabox the conformance suite took 77.0 s through the tunnel and 18.0 s on the Host.

## Adding an operating system

1. Write `src/platforms/<os>.ts` (or a `src/platforms/<os>/` folder) and register it in `src/platforms/index.ts`.
2. Add the OS's fixture apps to the conformance suite.
3. Write `hosts/<os>/setup.sh` (`setup.ps1` on Windows).
4. In optics, add a `PlatformProfile` for it (data only).
5. Add a CI matrix row.

The OS is supported when the conformance suite passes on a real Host.

## optics

optics uses its existing Appium driver. Desktop support there is data and one rule: `PlatformProfile`s for `mac`, `windows` and `linux` (keys as Chords, wheel scroll, no phone-only calls), and an `@id` rung in the self-heal ladder for the Stable id. The optics MCP needs no new tools.
