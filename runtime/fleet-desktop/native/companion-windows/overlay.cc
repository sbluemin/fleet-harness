#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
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

napi_value Install(napi_env env, napi_callback_info info) {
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
  if (GetWindowThreadProcessId(window, nullptr) != GetCurrentThreadId() ||
      !SetWindowSubclass(window, OverlayProc, 1, 0)) {
    napi_throw_error(env, nullptr, "Cannot install companion overlay window subclass");
  }
  return nullptr;
}
}  // namespace

NAPI_MODULE_INIT() {
  napi_value install;
  if (napi_create_function(env, "install", NAPI_AUTO_LENGTH, Install, nullptr, &install) != napi_ok) {
    napi_throw_error(env, nullptr, "Cannot initialize companion overlay input");
    return nullptr;
  }
  return install;
}
