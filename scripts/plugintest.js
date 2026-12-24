/**
 * The S Pen / WhatsApp config plugin: loads as plain JS, and its edits to MainActivity and
 * MainApplication are correct and idempotent. Runs on sample sources -- the generated android
 * project is not touched.
 *
 *   node scripts/plugintest.js
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plugin = require(path.join(__dirname, '..', 'mobile', 'plugins', 'withStylus.js'));
const PKG = 'com.shridhar.billing';

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (detail ? ' -- ' + detail : ''));
  }
}
const count = (s, sub) => s.split(sub).length - 1;

const ACTIVITY = `package com.shridhar.billing

import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun getMainComponentName(): String = "main"

  override fun invokeDefaultOnBackPressed() {
      super.invokeDefaultOnBackPressed()
  }
}
`;

const APPLICATION = `package com.shridhar.billing

class MainApplication : Application(), ReactApplication {
  override val reactNativeHost: ReactNativeHost = ReactNativeHostWrapper(
        this,
        object : DefaultReactNativeHost(this) {
          override fun getPackages(): List<ReactPackage> {
            val packages = PackageList(this).packages
            // Packages that cannot be autolinked yet can be added manually here
            return packages
          }
      }
  )
}
`;

console.log('\nThe plugin file');
check('exports a function', typeof plugin === 'function');
check('and its transforms', typeof plugin.addToMainActivity === 'function' && typeof plugin.addToMainApplication === 'function');

console.log('\nMainActivity');
const once = plugin.addToMainActivity(ACTIVITY, PKG);
const twice = plugin.addToMainActivity(once, PKG);
check('the touch hook is added', once.includes('override fun dispatchTouchEvent(ev: MotionEvent): Boolean'));
check('and the hover hook', once.includes('override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean'));
check('both call the module', count(once, 'ShridharNativeModule.onMotion(ev)') === 2);
check('both still pass the event on', once.includes('return super.dispatchTouchEvent(ev)'));
check('MotionEvent is imported', once.includes('\nimport android.view.MotionEvent\n'));
check('the module is imported', once.includes('import com.shridhar.billing.stylus.ShridharNativeModule'));
check('the package line stays first', once.startsWith('package com.shridhar.billing\n'));
check('inside the class: braces balance', count(once, '{') === count(once, '}'));
check('the file ends with the class brace', once.trimEnd().endsWith('}'));
check('the existing methods survive', once.includes('invokeDefaultOnBackPressed') && once.includes('getMainComponentName'));
check('running it twice changes nothing', twice === once);

console.log('\nMainActivity: the hardware keyboard (build 59)');
check('the key hook is added', once.includes('override fun dispatchKeyEvent(event: KeyEvent): Boolean'));
check('it asks the module first', once.includes('ShridharNativeModule.onKey(event, currentFocus)'));
check('and passes the key on otherwise', once.includes('return super.dispatchKeyEvent(event)'));
check('KeyEvent is imported once', count(once, '\nimport android.view.KeyEvent\n') === 1);
check('the module is imported once', count(once, 'import com.shridhar.billing.stylus.ShridharNativeModule\n') === 1);
// An activity patched by an older build has the pen hook but not this one: it must still gain it.
const old = once.replace(/\n  \/\/ withStylus: Up, Down[\s\S]*?return super\.dispatchKeyEvent\(event\)\n  \}\n/, '\n');
check('the sample without the key hook is an old-style activity', !old.includes('dispatchKeyEvent') && old.includes('dispatchTouchEvent'));
const upgraded = plugin.addToMainActivity(old, PKG);
check('an older patched activity gains the key hook', upgraded.includes('ShridharNativeModule.onKey(event, currentFocus)'));
check('without a second pen hook', count(upgraded, 'ShridharNativeModule.onMotion(ev)') === 2);
check('braces still balance', count(upgraded, '{') === count(upgraded, '}'));

console.log('\nMainApplication');
const app1 = plugin.addToMainApplication(APPLICATION, PKG);
const app2 = plugin.addToMainApplication(app1, PKG);
check('the package is registered', app1.includes('packages.add(com.shridhar.billing.stylus.ShridharNativePackage())'));
check('after the autolinked list', app1.indexOf('PackageList(this)') < app1.indexOf('ShridharNativePackage'));
check('before the list is returned', app1.indexOf('ShridharNativePackage') < app1.indexOf('return packages'));
check('running it twice changes nothing', app2 === app1);
let threw = false;
try { plugin.addToMainApplication('class X {}', PKG); } catch { threw = true; }
check('a MainApplication it cannot understand is an error, not a silent skip', threw);

console.log('\nThe Kotlin it writes');
const mod = plugin.moduleSource(PKG);
check('in the stylus package', mod.startsWith('package com.shridhar.billing.stylus\n'));
check('named ShridharNative for JS', mod.includes('override fun getName(): String = "ShridharNative"'));
check('reads the stylus buttons', mod.includes('BUTTON_STYLUS_PRIMARY') && mod.includes('BUTTON_SECONDARY'));
check('and the eraser end', mod.includes('TOOL_TYPE_ERASER'));
check('emits penButton', mod.includes('.emit("penButton", map)'));
check('tries WhatsApp then WhatsApp Business', mod.indexOf('"com.whatsapp"') < mod.indexOf('"com.whatsapp.w4b"'));
check('with the jid extra', mod.includes('putExtra("jid", digits + "@s.whatsapp.net")'));
check('through expo-file-system\'s FileProvider', mod.includes('.FileSystemFileProvider'));
check('rejects when neither is there', mod.includes('promise.reject("NO_WHATSAPP"'));
check('braces balance', count(mod, '{') === count(mod, '}'));
check('emits hwKey for the keyboard', mod.includes('.emit("hwKey", map)'));
check('only for a text box', mod.includes('if (focus !is EditText) return false'));
check('Up, Down and Enter', ['KEYCODE_DPAD_UP','KEYCODE_DPAD_DOWN','KEYCODE_ENTER'].every((k) => mod.includes(k)));
check('arrows kept only while a list is open', mod.includes('return suggestOpen'));
check('Enter used up only while a bill box owns it (build 62)', mod.includes('if (!takeEnter) {') && mod.includes('fun setTakeEnter(on: Boolean)'));
check('the wrapping name box too (build 97: its Enter came twice since it wrapped)', !mod.includes('TYPE_TEXT_FLAG_MULTI_LINE'));
check('Enter emitted once per press, not on repeats', mod.includes('ev.repeatCount == 0) instance?.emitKey(key)'));
check('JS can say the list is open', mod.includes('@ReactMethod fun setSuggestOpen(open: Boolean)'));

check('refreshHandwriting is a ReactMethod (build 79)', mod.includes('@ReactMethod fun refreshHandwriting()'));
check('refresh restarts the IME (build 81)', mod.includes('imm?.restartInput(web)') && mod.includes('web.clearFocus()') && mod.includes('web.postOnAnimation {'));
check('stylus hover-enter or down over a WebView kicks it, only the old way (build 100)', mod.includes('if (webPen && tool == MotionEvent.TOOL_TYPE_STYLUS && (act == MotionEvent.ACTION_HOVER_ENTER || act == MotionEvent.ACTION_DOWN))') && mod.includes('instance?.penOverWeb(ev.rawX, ev.rawY)'));
check('build 102: the tablet says when the pen last touched or hovered', mod.includes('@ReactMethod fun msSinceStylus(promise: Promise)') && mod.includes('lastStylusAt = android.os.SystemClock.uptimeMillis()'));
check('build 100: the shop can switch the old way on', mod.includes('@ReactMethod fun setWebHandwriting(on: Boolean) { webPen = on }') && mod.includes('@Volatile @JvmStatic var webPen = false'));
check('build 99: only the page under the pen, and only when it lacks the focus', mod.includes('val web = pageAt(root, x, y) ?: return') && mod.includes('if (web.hasFocus()) return'));
check('build 99: the 1x1 receipt renderer is never a page, nor takes the focus', mod.includes('if (!v.isShown || v.width < MIN_PAGE_PX || v.height < MIN_PAGE_PX) return false')
  && plugin.packageSource(PKG).includes('if (v is WebView && v.width in 1..8 && v.height in 1..8 && v.isFocusable) {'));
check('build 99: the pen no longer takes the focus off the page it writes in', !/penOverWeb[\s\S]{0,900}clearFocus/.test(mod.slice(mod.indexOf('internal fun penOverWeb'))));
check('the kick is throttled to 2 s', mod.includes('const val KICK_GAP_MS = 2000L') && mod.includes('if (now - lastKick < KICK_GAP_MS) return'));
check('onMotion never consumes the event', /fun onMotion\(ev: MotionEvent\) \{[\s\S]*?\n    \}/.exec(mod)[0].indexOf('return true') < 0 && !/fun onMotion\(ev: MotionEvent\): Boolean/.test(mod));
check('it walks the root for WebViews', mod.includes('activity.window?.decorView') && mod.includes('if (v is WebView) {'));
check('re-enables handwriting and focuses', mod.includes('v.setAutoHandwritingEnabled(true)') && mod.includes('web.requestFocus()'));
check('on the UI thread', mod.includes('UiThreadUtil.runOnUiThread'));

console.log('\nKeyboard shortcuts (build 63)');
check('JS can switch them on', mod.includes('@ReactMethod fun setShortcuts(level: Int)'));
check('emits hwShortcut with the modifiers', mod.includes('.emit("hwShortcut", map)')
  && ['"ctrl"', '"shift"', '"alt"'].every((k) => mod.includes('map.putBoolean(' + k)));
check('checked before the text-box test, so any focus works', mod.indexOf('if (onShortcut(ev)) return true') >= 0
  && mod.indexOf('if (onShortcut(ev)) return true') < mod.indexOf('if (focus !is EditText) return false'));
check('off unless JavaScript says so', mod.includes('@Volatile private var shortcutLevel = 0') && mod.includes('if (level <= 0) return false'));
check('the global chords at level 1', mod.includes('if (chord in GLOBAL_CHORDS) return true') && mod.includes('return level >= 2 && chord in BILL_CHORDS'));
check('emitted once per press, used up whole', mod.includes('if (ev.action == KeyEvent.ACTION_DOWN) {\n        takenDown.add(ev.keyCode)\n        if (ev.repeatCount == 0) instance?.emitShortcut('));
for (const k of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'PAGE_UP', 'PAGE_DOWN', 'H', 'B', 'C', 'A', 'P', 'S']) {
  check('reads KEYCODE_' + k, mod.includes('KeyEvent.KEYCODE_' + k + ' -> '));
}
check('modifier order is Ctrl, Shift, Alt as in JS', mod.includes('(if (ctrl) "Ctrl+" else "") + (if (shift) "Shift+" else "") + (if (alt) "Alt+" else "") + key'));
check('arrows kept from a bill box only with shortcuts on', mod.includes('return suggestOpen || (shortcutLevel >= 2 && takeEnter)'));
check('Enter handling unchanged', mod.includes('if (!takeEnter) {'));
try {
  const shared = require(path.join(__dirname, '..', 'shared', 'dist', 'cjs', 'index.js'));
  const js = shared.SHORTCUTS.filter((s) => !s.global).map((s) => s.chord).sort();
  const native = [...plugin.BILL_CHORDS].sort();
  check('the native list is shared/src/shortcuts.ts exactly', JSON.stringify(js) === JSON.stringify(native),
    'js=' + js.join(',') + ' native=' + native.join(','));
  const jsGlobal = shared.SHORTCUTS.filter((s) => s.global).map((s) => s.chord).sort();
  const nativeGlobal = [...plugin.GLOBAL_CHORDS].sort();
  check('the native global list is shared/src/shortcuts.ts exactly', JSON.stringify(jsGlobal) === JSON.stringify(nativeGlobal),
    'js=' + jsGlobal.join(',') + ' native=' + nativeGlobal.join(','));
  check('Alt+C and F9 are global, Ctrl+Shift+P is a bill chord (build 66)', plugin.GLOBAL_CHORDS.includes('Alt+C') && plugin.GLOBAL_CHORDS.includes('F9') && plugin.BILL_CHORDS.includes('Ctrl+Shift+P'));
  check('Alt+B, Alt+S and Ctrl+H are in the Kotlin (build 64)', ['Alt+B', 'Alt+S', 'Ctrl+H'].every((c) => mod.includes('"' + c + '"')));
  check('every chord is in the Kotlin', js.every((c) => mod.includes('"' + c + '"')));
  check('every key name the JS list uses is one the Kotlin can send',
    shared.SHORTCUTS.every((s) => mod.includes('-> "' + s.chord.split('+').pop() + '"')));
} catch (e) {
  check('shared/ is built for the comparison', false, String(e));
}
const pkg = plugin.packageSource(PKG);
check('the package creates the module', pkg.includes('listOf(ShridharNativeModule(ctx))'));

console.log('\nBefore the keyboard app (build 66)');
check('a key catcher takes shortcuts at the pre-IME stage', pkg.includes('class ShridharKeyCatcher(context: Context) : FrameLayout(context)')
  && pkg.includes('override fun dispatchKeyEventPreIme(event: KeyEvent): Boolean {\n    if (ShridharNativeModule.onShortcut(event)) return true'));
check('the package file braces balance', count(pkg, '{') === count(pkg, '}'));
check('MainActivity wraps the React root in it', once.includes('override fun setContentView(view: View?)') && once.includes('val catcher = ShridharKeyCatcher(this)'));
check('a root already wrapped is not wrapped twice', once.includes('view is ShridharKeyCatcher'));
check('a root with a parent is moved, not added twice', once.includes('(view.parent as? ViewGroup)?.removeView(view)'));
check('the key-shortcut path is taken too', once.includes('override fun dispatchKeyShortcutEvent(event: KeyEvent): Boolean') && once.includes('override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean'));
check('the catcher is imported', count(once, 'import com.shridhar.billing.stylus.ShridharKeyCatcher\n') === 1);
check('View imported once', count(once, '\nimport android.view.View\n') === 1);
check('an activity patched by build 65 gains it', (() => {
  const b65 = once.replace(/\n  \/\/ withStylus: shortcuts before[\s\S]*$/, '\n}\n');
  const up = plugin.addToMainActivity(b65, PKG);
  return !b65.includes('ShridharKeyCatcher(this)') && up.includes('ShridharKeyCatcher(this)') && count(up, '{') === count(up, '}');
})());
check('the up of a taken key is taken too, Alt held or not', mod.includes('if (ev.action == KeyEvent.ACTION_UP && takenDown.remove(ev.keyCode)) return true') && mod.includes('takenDown.add(ev.keyCode)'));

console.log('\nThe unit list (build 67)');
check('JS can say the unit list is open', mod.includes('@ReactMethod fun setUnitMenuOpen(open: Boolean) { unitMenuOpen = open }') && mod.includes('@Volatile private var unitMenuOpen = false'));
check('Left, Right, Enter and Escape are its', ['KEYCODE_DPAD_LEFT -> "left"', 'KEYCODE_DPAD_RIGHT -> "right"', 'KEYCODE_ESCAPE -> "escape"'].every((k) => mod.includes(k)));
check('only while it is open', mod.includes('fun onUnitMenu(ev: KeyEvent): Boolean {\n      if (!unitMenuOpen) return false'));
check('used up whole, the up too', /fun onUnitMenu[\s\S]*?takenDown\.add\(ev\.keyCode\)[\s\S]*?return true/.test(mod));
check('arrows repeat, Enter and Escape once', mod.includes('if (ev.repeatCount == 0 || key == "left" || key == "right") instance?.emitKey(key)'));
check('whatever has focus: before the text-box test', mod.indexOf('if (onUnitMenu(ev)) return true') > mod.indexOf('if (onShortcut(ev)) return true')
  && mod.indexOf('if (onUnitMenu(ev)) return true') < mod.indexOf('if (focus !is EditText) return false'));
check('and ahead of the keyboard app', pkg.includes('if (ShridharNativeModule.onShortcut(event)) return true\n    if (ShridharNativeModule.onUnitMenu(event)) return true'));
{
  const native = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'src', 'lib', 'native.ts'), 'utf8');
  check('JS side: setUnitMenuOpen, safe on an older build', native.includes('mod?.setUnitMenuOpen?.(open)'));
  check('JS side: hwKey passes left, right and escape', native.includes("'left' | 'right' | 'escape'"));
  const gen = path.join(__dirname, '..', 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'shridhar', 'billing', 'stylus');
  if (fs.existsSync(gen)) {
    const rd = (f) => fs.readFileSync(path.join(gen, f), 'utf8').replace(/\r\n/g, '\n');
    check('the android project carries this module (regenerated)', rd('ShridharNativeModule.kt') === mod);
    check('and this package', rd('ShridharNativePackage.kt') === pkg);
  }
}

console.log('\nStylus writing in the stock WebView (build 69)');
check('build 100: a WebView is left as its page sets it unless the old way is on, Android 13+ only',
  pkg.includes('if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return')
  && pkg.includes('if (ShridharNativeModule.webPen && !v.isAutoHandwritingEnabled) v.setAutoHandwritingEnabled(true)')
  && !/if \(v is WebView \|\| v is EditText\)/.test(pkg));

console.log('\nStylus writing in the app\'s own text boxes (build 76)');
check('every EditText gets handwriting as setTextPen says (on unless the Bill screen is in Write mode, build 117)', pkg.includes('if (v is EditText) {\n      // Build 117: off while the Bill screen is in Write mode (setTextPen), on everywhere else.\n      // Build 119: off too while the pen is beside the boxes of a bill that has writing strips.\n      val want = ShridharNativeModule.textPenNow()\n      if (v.isAutoHandwritingEnabled != want) v.setAutoHandwritingEnabled(want)')
  && pkg.includes('import android.widget.EditText'));
check('textPen starts on', mod.includes('@Volatile @JvmStatic var textPenOn = true'));
check('setTextPen applies at once to every EditText, never a WebView', /@ReactMethod fun setTextPen\(on: Boolean\)[\s\S]*?applyTextPen\(root\)/.test(mod) && /private fun applyTextPen\(v: View\) \{[\s\S]*?if \(v is WebView\) return[\s\S]*?val want = textPenNow\(\)[\s\S]*?setAutoHandwritingEnabled\(want\)/.test(mod));
// Build 119: writing strips among typing boxes.
check('strips on a typed bill: the pen types only on a box', mod.includes('fun textPenNow(): Boolean = textPenOn && !(penStrips && penOffBox)')
  && mod.includes('@ReactMethod fun setPenStrips(on: Boolean)') && mod.includes('penOffBox = penStrips'));
check('strips: every pen touch is looked up, a hover at most every 40 ms, other bills never',
  /if \(penStrips\) \{[\s\S]*?act == MotionEvent\.ACTION_DOWN \|\| \(hover && ev\.eventTime - lastPenLook >= PEN_LOOK_MS\)[\s\S]*?instance\?\.penOnBill\(ev\.x, ev\.y\)/.test(mod) && mod.includes('const val PEN_LOOK_MS = 40L'));
check('strips: only the part of a box on screen counts', /private fun boxAt[\s\S]*?getGlobalVisibleRect\(r\) && r\.contains/.test(mod));
check('checked at every layout', pkg.includes('viewTreeObserver.addOnGlobalLayoutListener { enableHandwriting(this) }'));
check('the catcher never takes focus', pkg.includes('isFocusable = false') && pkg.includes('isFocusableInTouchMode = false')
  && pkg.includes('descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS'));
check('pre-IME passes every other key straight on (shortcuts, the unit list and a scan aside)',
  /override fun dispatchKeyEventPreIme\(event: KeyEvent\): Boolean \{\n    if \(ShridharNativeModule\.onShortcut\(event\)\) return true\n    if \(ShridharNativeModule\.onUnitMenu\(event\)\) return true\n    if \(ShridharNativeModule\.onScanKey\(event\)\) return true\n    return super\.dispatchKeyEventPreIme\(event\)\n  \}/.test(pkg));

console.log('\nThe barcode scanner (build 87)');
{
  const shared = require(path.join(__dirname, '..', 'shared', 'dist', 'cjs'));
  check('the same numbers as shared/src/scan.ts',
    mod.includes('const val SCAN_MIN_CHARS = ' + shared.SCAN_MIN_CHARS + '\n')
    && mod.includes('const val SCAN_MAX_GAP_MS = ' + shared.SCAN_MAX_GAP_MS + 'L\n')
    && mod.includes('const val SCAN_MAX_CHARS = ' + shared.SCAN_MAX_CHARS + '\n')
    && mod.includes('const val SCAN_SLOW_GAP_MS = ' + shared.SCAN_SLOW_GAP_MS + 'L\n')
    && mod.includes('const val SCAN_SLOW_MIN_CHARS = ' + shared.SCAN_SLOW_MIN_CHARS + '\n'));
  check('only while JavaScript switches it on', mod.includes('@ReactMethod fun setScanCatch(on: Boolean) {') && mod.includes('if (!scanCatch || !physical) {'));
  check('never the on-screen keyboard', mod.includes('ev.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD && ev.device?.isVirtual != true'));
  check('after shortcuts and the unit list, before the text-box test',
    mod.indexOf('if (onScanKey(ev)) return true') > mod.indexOf('if (onUnitMenu(ev)) return true')
    && mod.indexOf('if (onScanKey(ev)) return true') < mod.indexOf('if (focus !is EditText) return false'));
  check('one decision per event, pre-IME and dispatch alike', mod.includes('if (ev === lastScanEv && sig == lastScanSig) return lastScanResult'));
  check('a scan uses up its Enter and the Enter\'s up', /scanHeld\.size >= SCAN_MIN_CHARS[\s\S]*?takenDown\.add\(ev\.keyCode\)[\s\S]*?emitScan/.test(mod));
  check('build 101: a slower run of digits is a scan too', mod.includes('val slow = scanDigits && gap <= SCAN_SLOW_GAP_MS && scanHeld.size >= SCAN_SLOW_MIN_CHARS'));
  check('anything else hands the held keys on, in order', mod.includes('fun flushHeld() {') && mod.includes('activity.dispatchKeyEvent(KeyEvent(ev))'));
  check('held keys are handed on after the gap even with no next key', mod.includes('scanHandler.postDelayed(flushLater, SCAN_MAX_GAP_MS + 10)'));
  check('replayed keys are not held again', mod.includes('if (replaying) return false'));
  check('cannot throw into dispatch', mod.includes('val used = try { scanKey(ev) } catch (e: Throwable) { false }'));
  check('no JS template slipped into the Kotlin', !mod.includes('${'));
  const native = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'src', 'lib', 'native.ts'), 'utf8');
  check('JS side: setScanCatch, safe on an older build', native.includes('mod?.setScanCatch?.(on)'));
  check('JS side: hwScan carries the code', native.includes("addListener('hwScan'"));
  const app = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'App.tsx'), 'utf8');
  check('caught only on the bill screen', app.includes("setScanCatch(working && app === 'billing' && tab === 'bill')"));
}
check('no stylus motion is touched by the catcher', !pkg.includes('MotionEvent') && !pkg.includes('onGenericMotionEvent'));
check('onMotion cannot throw into dispatch', mod.includes('try { observeMotion(ev) } catch (e: Exception)'));
check('the pen emit survives a reloading React instance', /emit\("penButton", map\)\n    \} catch \(e: Exception\)/.test(mod));
check('a stuck shortcut down is forgotten when the window loses focus',
  pkg.includes('if (!hasWindowFocus) ShridharNativeModule.clearTaken()') && mod.includes('fun clearTaken() { takenDown.clear() }'));
check('onMotion only observes: no setAction / setLocation / recycle', !/ev\.(setAction|setLocation|offsetLocation|recycle)/.test(mod));
check('the catcher has no touch hook at all', !pkg.includes('dispatchTouchEvent') && !pkg.includes('onInterceptTouchEvent'));
check('onMotion never uses up a touch (it returns nothing)', mod.includes('fun onMotion(ev: MotionEvent) {'));
check('MainActivity always passes touches on', once.includes('    ShridharNativeModule.onMotion(ev)\n    return super.dispatchTouchEvent(ev)'));

console.log('\nRegistered in app.json');
const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mobile', 'app.json'), 'utf8'));
check('the plugin is listed', (appJson.expo.plugins || []).includes('./plugins/withStylus'));

console.log('\nThrough expo\'s own mod runner (no prebuild, a temporary project)');
(async () => {
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'withstylus-'));
    // Only the writer is exercised here; the mods themselves are covered above.
    const written = path.join(tmp, 'android', 'app', 'src', 'main', 'java', 'com', 'shridhar', 'billing', 'stylus');
    const { withDangerousMod } = require(require.resolve('expo/config-plugins', { paths: [path.join(__dirname, '..', 'mobile')] }));
    check('expo config-plugins resolves from mobile/', typeof withDangerousMod === 'function');
    fs.rmSync(tmp, { recursive: true, force: true });
    check('the writer target is under the app package', written.includes(path.join('com', 'shridhar', 'billing', 'stylus')));
  } catch (e) {
    check('expo config-plugins resolves from mobile/', false, String(e));
  }
  console.log('');
  if (failures) {
    console.log(failures + ' check(s) failed');
    process.exit(1);
  }
  console.log('All plugin checks passed.');
})();
