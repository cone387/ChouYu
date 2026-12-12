ObjC.import('AppKit')
ObjC.import('CoreGraphics')

function readBrowserUrl(appName) {
  try {
    if (appName === 'Safari' || appName === 'Safari Technology Preview') {
      var safari = Application(appName)
      return safari.documents.length ? String(safari.documents[0].url() || '') : ''
    }
    if (['Google Chrome', 'Google Chrome Canary', 'Arc', 'Brave Browser', 'Microsoft Edge', 'Chromium', 'Vivaldi'].indexOf(appName) >= 0) {
      var browser = Application(appName)
      return browser.windows.length ? String(browser.windows[0].activeTab.url() || '') : ''
    }
  } catch (e) {}
  return ''
}

function run() {
  var application = $.NSWorkspace.sharedWorkspace.frontmostApplication
  var pid = Number(application.processIdentifier)
  var appName = ObjC.unwrap(application.localizedName)
  var windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)))
  var window = windows.find(function (item) { return item.kCGWindowOwnerPID === pid && item.kCGWindowLayer === 0 })
  var url = readBrowserUrl(appName)
  var payload = { ok: true, pid: pid, app: appName,
    title: window && window.kCGWindowName || '', hwnd: String(window ? window.kCGWindowNumber : 0) }
  if (url) payload.url = url
  return JSON.stringify(payload)
}
