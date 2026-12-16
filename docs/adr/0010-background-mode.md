# Background mode keeps the Session app behind

A session on a machine that a person also uses takes the keyboard and the pointer from that person, because ADR 0002 brings the Session app to the front before Raw input. With `appium:background`, the driver never brings an app to the front. ADR 0002 then applies only to a session without the capability. ADR 0004 stays: a screenshot in background mode has the size of the Desktop, with the windows of the Session app at their positions and black in all other places, so a point of the screenshot is still the point of a click.

Background mode is not the default. Some input cannot reach an app that is behind, and a suite must choose that limit. A session needs `appium:app` or `appium:appName`, because the Frontmost app is not an app that can stay behind.

The parts, proven on macOS 26.6:

- Raw input goes to the process of the Session app, not to the Desktop session. The driver posts each event with `CGEventPostToPid`, with the number of the window under the point in the event and the point relative to that window. Without the window number and the point, mouse and scroll events do not arrive. The pointer of the user does not move. Text goes as Unicode strings with 12 ms between characters, because some characters are lost with less. With Shift held, a letter goes as its capital letter. A different character that has a key code goes as its key code, because a Unicode string does not change with Shift.
- A click on an element with no press action first gives the element the accessibility focus. A window that is not the key window drops the first click on a text view.
- A screenshot is made from the windows of the Session app (`CGWindowListCreateImage`, one window at a time). It never comes from a capture of the Desktop, which would show the apps in front. When the capture is not possible, the command fails.
- The app starts with `open -g`. An app can take the front at its start in spite of that: an Electron app each time, and TextEdit when a different app came to the front a moment before. So the driver looks at the front for two seconds after each start and gives it back to the app that had it.

The driver refuses what it knows cannot work, with a clear error, and sends nothing:

- A chord with Command, because AppKit does not run a key equivalent for an app that is not active. A W3C key action that holds Command is a chord with Command.
- A drag, and a wheel scroll in a Chromium or Gecko app. The press of a button goes out with its release, so an app gets no part of a drag.
- A right-click, a click with Control held, and the click command on a pop-up button, a menu button or a menu bar item. A menu that opens brings the window to the front and it stays there. A popover does not.
- Raw input when the app has no window on the current Space, or no window at the point.
- `xa11y: focusWindow`, and `xa11y: switchApp` with no name and no pid.

Chromium stops drawing a window that other windows cover. The image of that window is then old, and the driver cannot see that. So screenshots are off for a Chromium app, unless the app runs with `--disable-backgrounding-occluded-windows`, which the driver adds when it starts the app in background mode. Screenshots are off for a Gecko app, because the capture is not proven there. A Chromium or Gecko app also takes keys only after a click in its window, so send keys clicks the element first.

Without background mode, send keys to a password field selects all and deletes before it types, because the field hides whether it took the text through accessibility. In background mode the driver cannot send Command+A. It writes an empty value through accessibility, gives the field the focus again and types. macOS shows its password window while an empty password field has the focus. That window is the first window of the app, so the driver does not read the field between the focus and the text.

The driver cannot see each failure. These have no error:

- A click at a point (W3C actions) on a text view or a table of an AppKit app. The window drops it.
- A press on a control that opens a menu and has a different role from the three above. The window comes to the front.
- Keys with no element for a Chromium or Gecko app that got no click in the session.
- A window on a second display is not in the screenshot. A screenshot of an element on a second display gives an error.
- The order of the windows when the window in front got no real click. Measured on macOS 26.6: after one real click (an event of the Desktop session) in the window in front, the window of the Session app stays under it through each click that goes to the Session app. With no such click since that window came to the front, the first click that goes to the Session app brings its window above the window in front, and the window can also come above at the start of the session. A real key in the window in front does not change this. The Frontmost app and the keyboard focus stay in each case. A person who works at the machine clicks in the window in front, so there the window of the Session app stays behind. A machine with nobody at it is in the other state. The reason inside macOS is not known. Two cases were not tested: a switch of apps with Command+Tab, and the app that gets the front back from the driver after a start.

After Raw text for an editable element, the driver reads the value again. When the value did not change, the command fails. The driver does not type the text a second time, because text that arrives late would then be there twice.

The session-create response has `xa11y:background`, and `GET /xa11y/status` has `background`: `input` (`full` or `none`), `screenshots` (`true` or `false`) and a `reason` when one of them is not available. A Client reads this once and tells the user, instead of a failure at the first screenshot. The status makes no capture: it tells that the capture call is there and that Screen Recording is granted. A session makes one capture of its app at the start, one point in size.

`CGWindowListCreateImage` is not in the macOS 15 SDK, but macOS 26 still has it at run time. The window location call is private. The driver looks for the two calls at the start of a session, and a Host without them gives `screenshots: false` or refuses the session. ScreenCaptureKit is the replacement for the capture. It was not chosen now, because it needs a compiled helper and the driver ships only scripts.

The three chords that lock the screen, log the user out or open Force Quit are refused in each mode. In background mode they would act on the Desktop session of the person at the machine. The driver looks at all the keys that are down, in each order, before it sends the first event of a command.
