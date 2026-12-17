/** The fixture apps of each Host OS: built-in apps whose trees the suite knows. */
export interface Fixtures {
  platformName: string;
  primary: string;
  editor: { app: string; field: string; roles: string[]; lineStart: string; siblingBefore?: string };
  calculator: {
    app: string;
    buttons: Record<'C' | '7' | '5' | '+' | '=', string>;
    stableId?: { id: string; name: string };
  };
  /** Arguments that make the app show `shows` when it starts. */
  arguments?: { app: string; args: string[]; shows: string };
  checkBox?: { app: string; xpath: string };
  /** A button that opens a menu and has the combo_box role. */
  menuButton?: { app: string; xpath: string };
  /** An app with a table whose rows come and go: `newRow` is an app that adds a row while it runs, and each tab shows other columns. */
  table?: { app: string; rows: string; headers: [string, string]; tabs: [string, string]; newRow: string };
  /** The name of the calculator app, where `appium:app` takes a name in place of the app id. */
  calculatorName?: string;
  /** Where the Host has background mode: an app with a window that can hold the editor window, and a script that prints the pid of the Frontmost app, the pointer, and the windows from front to back as JSON. */
  background?: { cover: string; hostState: [string, ...string[]] };
}

const fixtures: Record<string, Fixtures> = {
  mac: {
    platformName: 'Mac',
    primary: '',
    editor: { app: 'com.apple.TextEdit', field: '//text_area', roles: ['text_area'], lineStart: 'primary+left', siblingBefore: 'primary+r' },
    calculator: {
      app: 'com.apple.calculator',
      buttons: { C: "//button[@id='AllClear' or @id='Clear']", 7: "//button[@id='Seven']", 5: "//button[@id='Five']", '+': "//button[@id='Add']", '=': "//button[@id='Equals']" },
      stableId: { id: 'Seven', name: '7' },
    },
    checkBox: { app: 'com.apple.TextEdit', xpath: "//check_box[@name='bold']" },
    menuButton: { app: 'com.apple.TextEdit', xpath: "//combo_box[@type='AXPopUpButton']" },
    calculatorName: 'calculator',
    background: {
      cover: 'com.apple.Dictionary',
      hostState: ['osascript', '-l', 'JavaScript', '-e', `ObjC.import('AppKit'); ObjC.import('CoreGraphics');
        const p = $.CGEventGetLocation($.CGEventCreate(null));
        const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)))
          .filter((w) => w.kCGWindowLayer === 0).map((w) => ({ pid: w.kCGWindowOwnerPID, ...w.kCGWindowBounds }));
        JSON.stringify({ front: $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, pointer: [p.x, p.y], windows });`],
    },
    table: {
      app: 'com.apple.ActivityMonitor',
      rows: '//list/tree_item',
      headers: ["//button[@name='% CPU']", "//button[@name='Process Name']"],
      tabs: ["//radio_button[@name='Memory']", "//radio_button[@name='CPU']"],
      newRow: 'com.apple.calculator',
    },
  },
  linux: {
    platformName: 'Linux',
    primary: '',
    editor: { app: 'mousepad', field: '//text_area', roles: ['text_area'], lineStart: 'Home' },
    calculator: {
      app: 'gnome-calculator',
      buttons: { C: "//button[@name='C']", 7: "//button[@name='7']", 5: "//button[@name='5']", '+': "//button[@name='+']", '=': "//button[@name='=']" },
    },
    arguments: { app: 'gnome-calculator', args: ['--equation=40+2'], shows: '40+2' },
    checkBox: { app: 'gtk3-widget-factory', xpath: "(//check_box[@checked='false' and @enabled='true' and @visible='true'])[last()]" },
  },
  windows: {
    platformName: 'Windows',
    primary: '',
    editor: { app: 'notepad.exe', field: '//text_area', roles: ['text_area'], lineStart: 'Home' },
    calculator: {
      app: 'calc.exe',
      buttons: { C: "//button[@id='81']", 7: "//button[@id='137']", 5: "//button[@id='135']", '+': "//button[@id='93']", '=': "//button[@id='121']" },
      stableId: { id: '137', name: '7' },
    },
    arguments: { app: 'notepad.exe', args: ['C:\\Windows\\System32\\drivers\\etc\\hosts'], shows: 'hosts - Notepad' },
  },
};

export function fixturesFor(os: string): Fixtures {
  const f = fixtures[os];
  if (!f) {
    throw new Error(`No fixture apps for '${os}'. Use one of: ${Object.keys(fixtures).join(', ')}`);
  }
  return f;
}
