#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <node_api.h>
#include <string.h>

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

// Hands the keyboard to the app right below while this window stays in front.
// Electron's blur() lowers it for a moment, and the card on it would flicker.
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
}  // namespace

NAPI_MODULE_INIT() {
  napi_value install;
  napi_value pressed;
  napi_value passFocus;
  if (napi_create_function(env, "install", NAPI_AUTO_LENGTH, Install, nullptr, &install) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot initialize companion overlay input");
    return nullptr;
  }
  if (napi_create_function(env, "isPointerPressed", NAPI_AUTO_LENGTH, IsPointerPressed, nullptr, &pressed) != napi_ok ||
      napi_set_named_property(env, install, "isPointerPressed", pressed) != napi_ok ||
      napi_create_function(env, "passFocusBelow", NAPI_AUTO_LENGTH, PassFocusBelow, nullptr, &passFocus) != napi_ok ||
      napi_set_named_property(env, install, "passFocusBelow", passFocus) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot initialize companion window helpers");
    return nullptr;
  }
  return install;
}
