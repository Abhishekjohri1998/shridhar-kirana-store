import { createContext, useContext } from 'react';

/**
 * Whether the screen a window belongs to is the one on show (build 121).
 *
 * Every tab stays mounted, hidden with `display: 'none'`, and an Android Modal is a window of its
 * own: hiding the tab under it does not close it. It stays over the whole app with nothing drawn in
 * it and takes every touch, so the app looks frozen until it is restarted. That is what the shop
 * hit: a customer's profile, a bill of theirs, Edit bill, and the profile's window was still up
 * behind the Bill screen. A window now shows only while its own screen does.
 */
export const ScreenShowing = createContext(true);
export const useScreenShowing = (): boolean => useContext(ScreenShowing);
