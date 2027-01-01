#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <node_api.h>
#include <string.h>
#include <wchar.h>
#include <initializer_list>

namespace {
// Electron eats the initiating press on a non-focusable window. Keep the
// activation veto, but let Windows dispatch the original button message.
LRESULT CALLBACK OverlayProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
                             UINT_PTR id, DWORD_PTR) {
  if (message == WM_MOUSEACTIVATE && LOWORD(lparam) == HTCLIENT &&
      (HIWORD(lparam) == WM_LBUTTONDOWN || HIWORD(lparam) == WM_LBUTTONDBLCLK)) {
    return MA_NOACTIVATE;
  }
  if (message == WM_NCDESTROY) {
    RemoveWindowSubclass(window, OverlayProc, id);
  }
  return DefSubclassProc(window, message, wparam, lparam);
}

HWND ReadWindow(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value handle;
  bool isBuffer = false;
  void* data = nullptr;
  size_t size = 0;
  HWND window = nullptr;
  if (napi_get_cb_info(env, info, &argc, &handle, nullptr, nullptr) != napi_ok || argc != 1 ||
      napi_is_buffer(env, handle, &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, handle, &data, &size) != napi_ok || size != sizeof(window)) {
    napi_throw_type_error(env, nullptr, "Expected a native window handle");
    return nullptr;
  }
  memcpy(&window, data, sizeof(window));
  return window;
}

napi_value Install(napi_env env, napi_callback_info info) {
  HWND window = ReadWindow(env, info);
  if (window == nullptr) return nullptr;
  if (GetWindowThreadProcessId(window, nullptr) != GetCurrentThreadId() ||
      !SetWindowSubclass(window, OverlayProc, 1, 0)) {
    napi_throw_error(env, nullptr, "Cannot install companion overlay window subclass");
  }
  return nullptr;
}

// A topmost panel stays above the next app. A normal chat window can be
// covered immediately, so finish its return animation before handing off.
napi_value PassFocusBelow(napi_env env, napi_callback_info info) {
  HWND window = ReadWindow(env, info);
  if (window == nullptr) return nullptr;
  bool passed = false;
  if (GetForegroundWindow() == window) {
    for (HWND next = GetWindow(window, GW_HWNDNEXT); next != nullptr; next = GetWindow(next, GW_HWNDNEXT)) {
      if (!IsWindowVisible(next) || !IsWindowEnabled(next) || IsIconic(next)) continue;
      if ((GetWindowLongPtrW(next, GWL_EXSTYLE) & (WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) != 0) continue;
      int cloaked = 0;
      DwmGetWindowAttribute(next, DWMWA_CLOAKED, &cloaked, sizeof(cloaked));
      if (cloaked != 0) continue;
      passed = SetForegroundWindow(next) != 0;
      break;
    }
  }
  napi_value result = nullptr;
  napi_get_boolean(env, passed, &result);
  return result;
}

// Hovering must not open anything while another app holds a button, and
// forwarded mouse moves do not say so.
napi_value IsPointerPressed(napi_env env, napi_callback_info) {
  bool pressed = false;
  const int keys[] = {VK_LBUTTON, VK_RBUTTON, VK_MBUTTON};
  for (int key : keys) {
    pressed = pressed || (GetAsyncKeyState(key) & 0x8000) != 0;
  }
  napi_value result = nullptr;
  napi_get_boolean(env, pressed, &result);
  return result;
}
// Another app covers the monitor: video, game, browser F11 or presentation.
bool IsOtherAppFullScreen() {
  HWND window = GetForegroundWindow();
  if (window == nullptr) return false;
  DWORD pid = 0;
  GetWindowThreadProcessId(window, &pid);
  if (pid == 0 || pid == GetCurrentProcessId()) return false;
  if (!IsWindowVisible(window) || IsIconic(window)) return false;
  wchar_t name[64] = {};
  GetClassNameW(window, name, ARRAYSIZE(name));
  for (const wchar_t* shell : {L"Progman", L"WorkerW", L"Shell_TrayWnd", L"Shell_SecondaryTrayWnd"}) {
    if (wcscmp(name, shell) == 0) return false;
  }
  const LONG_PTR style = GetWindowLongPtrW(window, GWL_STYLE);
  // A maximized standard window covers nearly the whole monitor when the taskbar
  // auto-hides, whereas genuine fullscreen (F11, video, game) strips caption/frame.
  const bool maximizedNormalWindow =
      IsZoomed(window) != 0 &&
      ((style & WS_CAPTION) == WS_CAPTION || (style & WS_THICKFRAME) != 0);
  QUERY_USER_NOTIFICATION_STATE state;
  if (SUCCEEDED(SHQueryUserNotificationState(&state))) {
    if (state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE) {
      return true;
    }
    if (state == QUNS_BUSY && !maximizedNormalWindow) {
      return true;
    }
  }
  if (maximizedNormalWindow) return false;
  RECT rect;
  MONITORINFO monitor = {sizeof(monitor)};
  if ((FAILED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &rect, sizeof(rect))) &&
       !GetWindowRect(window, &rect)) ||
      !GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor)) {
    return false;
  }
  const RECT& full = monitor.rcMonitor;
  return rect.left <= full.left + 2 && rect.top <= full.top + 2 &&
         rect.right >= full.right - 2 && rect.bottom >= full.bottom - 2;
}

struct FullScreenCheck {
  napi_async_work work;
  napi_deferred deferred;
  bool found;
};

// The shell can take its time to answer, so ask from a worker thread.
napi_value CheckFullScreen(napi_env env, napi_callback_info) {
  napi_value promise = nullptr;
  napi_value name = nullptr;
  auto* check = new FullScreenCheck{};
  napi_create_string_utf8(env, "FleetFullScreen", NAPI_AUTO_LENGTH, &name);
  if (napi_create_promise(env, &check->deferred, &promise) != napi_ok) {
    delete check;
    return nullptr;
  }
  napi_create_async_work(
      env, nullptr, name,
      [](napi_env, void* data) { static_cast<FullScreenCheck*>(data)->found = IsOtherAppFullScreen(); },
      [](napi_env env, napi_status, void* data) {
        auto* check = static_cast<FullScreenCheck*>(data);
        napi_value found;
        napi_get_boolean(env, check->found, &found);
        napi_resolve_deferred(env, check->deferred, found);
        napi_delete_async_work(env, check->work);
        delete check;
      },
      check, &check->work);
  napi_queue_async_work(env, check->work);
  return promise;
}
}  // namespace

NAPI_MODULE_INIT() {
  napi_value install;
  napi_value pressed;
  napi_value passFocus;
  napi_value fullScreen;
  if (napi_create_function(env, "install", NAPI_AUTO_LENGTH, Install, nullptr, &install) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot initialize companion overlay input");
    return nullptr;
  }
  if (napi_create_function(env, "isPointerPressed", NAPI_AUTO_LENGTH, IsPointerPressed, nullptr, &pressed) != napi_ok ||
      napi_set_named_property(env, install, "isPointerPressed", pressed) != napi_ok ||
      napi_create_function(env, "passFocusBelow", NAPI_AUTO_LENGTH, PassFocusBelow, nullptr, &passFocus) != napi_ok ||
      napi_set_named_property(env, install, "passFocusBelow", passFocus) != napi_ok ||
      napi_create_function(env, "isOtherAppFullScreen", NAPI_AUTO_LENGTH, CheckFullScreen, nullptr, &fullScreen) != napi_ok ||
      napi_set_named_property(env, install, "isOtherAppFullScreen", fullScreen) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot initialize companion window helpers");
    return nullptr;
  }
  return install;
}
