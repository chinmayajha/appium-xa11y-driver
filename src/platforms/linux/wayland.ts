/** The same test as xa11y, which then sends Raw input through uinput and gives bounds that are not screen positions. */
export const WAYLAND_SESSION = process.env.XDG_SESSION_TYPE === 'wayland' && Boolean(process.env.WAYLAND_DISPLAY);
