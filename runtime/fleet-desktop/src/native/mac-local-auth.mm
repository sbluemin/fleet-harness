#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_deferred__* napi_deferred;
typedef struct napi_callback_info__* napi_callback_info;
typedef struct napi_threadsafe_function__* napi_threadsafe_function;

typedef enum { napi_ok = 0 } napi_status;
typedef enum { napi_tsfn_nonblocking = 0 } napi_threadsafe_function_call_mode;
typedef enum { napi_tsfn_release = 0 } napi_threadsafe_function_release_mode;

typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_threadsafe_function_call_js)(napi_env env, napi_value js_callback, void* context, void* data);

typedef struct {
  const char* utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  uint32_t attributes;
  void* data;
} napi_property_descriptor;

typedef struct {
  int nm_version;
  uint32_t nm_flags;
  const char* nm_filename;
  napi_value (*nm_register_func)(napi_env env, napi_value exports);
  const char* nm_modname;
  void* nm_priv;
  void* reserved[4];
} napi_module;

extern "C" {
napi_status napi_get_boolean(napi_env env, bool value, napi_value* result);
napi_status napi_get_value_bool(napi_env env, napi_value value, bool* result);
napi_status napi_create_int32(napi_env env, int32_t value, napi_value* result);
napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t* argc, napi_value* argv, napi_value* this_arg, void** data);
napi_status napi_get_buffer_info(napi_env env, napi_value value, void** data, size_t* length);
napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char* buf, size_t bufsize, size_t* result);
napi_status napi_create_string_utf8(napi_env env, const char* str, size_t length, napi_value* result);
napi_status napi_create_error(napi_env env, napi_value code, napi_value msg, napi_value* result);
napi_status napi_create_promise(napi_env env, napi_deferred* deferred, napi_value* promise);
napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred, napi_value resolution);
napi_status napi_reject_deferred(napi_env env, napi_deferred deferred, napi_value rejection);
napi_status napi_get_undefined(napi_env env, napi_value* result);
napi_status napi_create_threadsafe_function(napi_env env, napi_value func, napi_value async_resource, napi_value async_resource_name, size_t max_queue_size, size_t initial_thread_count, void* thread_finalize_data, void* thread_finalize_cb, void* context, napi_threadsafe_function_call_js call_js_cb, napi_threadsafe_function* result);
napi_status napi_call_threadsafe_function(napi_threadsafe_function func, void* data, napi_threadsafe_function_call_mode is_blocking);
napi_status napi_release_threadsafe_function(napi_threadsafe_function func, napi_threadsafe_function_release_mode mode);
napi_status napi_get_null(napi_env env, napi_value* result);
napi_status napi_create_double(napi_env env, double value, napi_value* result);
napi_status napi_create_array_with_length(napi_env env, size_t length, napi_value* result);
napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value);
napi_status napi_create_object(napi_env env, napi_value* result);
napi_status napi_set_named_property(napi_env env, napi_value object, const char* utf8name, napi_value value);
napi_status napi_define_properties(napi_env env, napi_value object, size_t property_count, const napi_property_descriptor* properties);
void napi_module_register(napi_module* mod);
}

namespace {

struct AuthResult {
  napi_deferred deferred;
  bool ok;
  const char* code;
};

void CallJsFinish(napi_env env, napi_value /*js_callback*/, void* /*context*/, void* data) {
  AuthResult* res = static_cast<AuthResult*>(data);
  if (!res) return;
  if (env) {
    if (res->ok) {
      napi_value undef = nullptr;
      napi_get_undefined(env, &undef);
      napi_resolve_deferred(env, res->deferred, undef);
    } else {
      napi_value msg = nullptr;
      napi_value err = nullptr;
      const char* code = res->code ? res->code : "os_auth_failed";
      napi_create_string_utf8(env, code, strlen(code), &msg);
      napi_create_error(env, msg, msg, &err);
      napi_reject_deferred(env, res->deferred, err);
    }
  }
  free(res);
}

const char* MapLAErrorCode(NSError* error) {
  if (!error) return "os_auth_failed";
  switch (error.code) {
    case LAErrorUserCancel:
    case LAErrorSystemCancel:
    case LAErrorAppCancel:
      return "os_auth_cancelled";
    case LAErrorPasscodeNotSet:
    case LAErrorBiometryNotAvailable:
      return "os_auth_unavailable";
    default:
      return "os_auth_failed";
  }
}

napi_value CanAuthenticate(napi_env env, napi_callback_info /*info*/) {
  @autoreleasepool {
    LAContext* ctx = [[LAContext alloc] init];
    NSError* err = nil;
    BOOL ok = [ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&err];
    napi_value result = nullptr;
    napi_get_boolean(env, ok == YES, &result);
    return result;
  }
}

napi_value Authenticate(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  char reasonBuf[512] = "Authenticate to view saved passwords";
  if (argc >= 1 && argv[0]) {
    size_t len = 0;
    napi_get_value_string_utf8(env, argv[0], reasonBuf, sizeof(reasonBuf), &len);
  }

  napi_deferred deferred = nullptr;
  napi_value promise = nullptr;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) return nullptr;

  napi_value asyncName = nullptr;
  napi_create_string_utf8(env, "FleetMacLocalAuth", 17, &asyncName);
  napi_threadsafe_function tsfn = nullptr;
  if (napi_create_threadsafe_function(env, nullptr, nullptr, asyncName, 0, 1, nullptr, nullptr, nullptr, CallJsFinish, &tsfn) != napi_ok) {
    napi_value msg = nullptr;
    napi_value err = nullptr;
    napi_create_string_utf8(env, "os_auth_failed", 14, &msg);
    napi_create_error(env, msg, msg, &err);
    napi_reject_deferred(env, deferred, err);
    return promise;
  }

  @autoreleasepool {
    LAContext* ctx = [[LAContext alloc] init];
    NSError* checkErr = nil;
    if (![ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&checkErr]) {
      AuthResult* res = static_cast<AuthResult*>(malloc(sizeof(AuthResult)));
      res->deferred = deferred;
      res->ok = false;
      res->code = MapLAErrorCode(checkErr);
      napi_call_threadsafe_function(tsfn, res, napi_tsfn_nonblocking);
      napi_release_threadsafe_function(tsfn, napi_tsfn_release);
      return promise;
    }

    NSString* reason = [NSString stringWithUTF8String:reasonBuf];
    if (!reason || reason.length == 0) reason = @"Authenticate to view saved passwords";
    [ctx evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL success, NSError* error) {
      AuthResult* res = static_cast<AuthResult*>(malloc(sizeof(AuthResult)));
      res->deferred = deferred;
      res->ok = (success == YES);
      res->code = (success == YES) ? nullptr : MapLAErrorCode(error);
      napi_call_threadsafe_function(tsfn, res, napi_tsfn_nonblocking);
      napi_release_threadsafe_function(tsfn, napi_tsfn_release);
    }];
  }
  return promise;
}

// 다른 앱에서 누르고 있는 단추까지 본다. 권한을 묻지 않는다.
napi_value IsPointerPressed(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  napi_get_boolean(env, [NSEvent pressedMouseButtons] != 0, &result);
  return result;
}

// 앞에 있는 보통 앱의 PID. 메뉴 막대 도우미처럼 앞에 설 수 없는 것이면 0이다.
napi_value FrontmostAppPid(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  @autoreleasepool {
    NSRunningApplication* app = [[NSWorkspace sharedWorkspace] frontmostApplication];
    bool regular = app != nil && app.activationPolicy == NSApplicationActivationPolicyRegular;
    napi_create_int32(env, regular ? app.processIdentifier : 0, &result);
  }
  return result;
}

void SetText(napi_env env, napi_value object, const char* key, NSString* text) {
  const char* utf8 = text.UTF8String;
  napi_value value = nullptr;
  if (!utf8 || napi_create_string_utf8(env, utf8, strlen(utf8), &value) != napi_ok) return;
  napi_set_named_property(env, object, key, value);
}

// 앞에 있는 앱의 PID와 번들. 메뉴 막대 도우미도 그대로 알린다. 없으면 null이다.
napi_value FrontmostApp(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  @autoreleasepool {
    NSRunningApplication* app = [[NSWorkspace sharedWorkspace] frontmostApplication];
    if (app == nil || app.processIdentifier <= 0) {
      napi_get_null(env, &result);
      return result;
    }
    napi_value pid = nullptr;
    napi_create_object(env, &result);
    napi_create_int32(env, app.processIdentifier, &pid);
    napi_set_named_property(env, result, "pid", pid);
    SetText(env, result, "bundleId", app.bundleIdentifier);
    SetText(env, result, "bundlePath", app.bundleURL.path);
  }
  return result;
}

// 이 앱 말고 화면에 있는 창들. `[층, x, y, 폭, 높이]`만 읽어 권한을 묻지 않는다. 알 수 없으면 null이다.
napi_value OnScreenWindows(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  @autoreleasepool {
    NSArray* windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    if (windows == nil) {
      napi_get_null(env, &result);
      return result;
    }
    napi_create_array_with_length(env, 0, &result);
    uint32_t count = 0;
    for (NSDictionary* window in windows) {
      CGRect bounds;
      if ([window[(id)kCGWindowOwnerPID] intValue] == getpid() || [window[(id)kCGWindowAlpha] doubleValue] <= 0 ||
          !CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)window[(id)kCGWindowBounds], &bounds)) {
        continue;
      }
      const double values[] = {[window[(id)kCGWindowLayer] doubleValue], bounds.origin.x, bounds.origin.y,
                               bounds.size.width, bounds.size.height};
      napi_value row = nullptr;
      napi_create_array_with_length(env, 5, &row);
      for (uint32_t i = 0; i < 5; i += 1) {
        napi_value value = nullptr;
        napi_create_double(env, values[i], &value);
        napi_set_element(env, row, i, value);
      }
      napi_set_element(env, result, count++, row);
    }
  }
  return result;
}

// macOS의 '바탕화면 클릭으로 바탕화면 보기'가 바탕화면 패널과 아바타를 화면 밖으로 밀어내지 않게 고정한다.
napi_value SetWindowStationary(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  bool ok = false;
  @autoreleasepool {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok && argc >= 1 && argv[0] != nullptr) {
      void* data = nullptr;
      size_t len = 0;
      if (napi_get_buffer_info(env, argv[0], &data, &len) == napi_ok && data != nullptr && len >= sizeof(void*)) {
        NSView* view = (__bridge NSView*)(*reinterpret_cast<void**>(data));
        NSWindow* window = view ? [view window] : nil;
        if (window != nil) {
          [window setCollectionBehavior:([window collectionBehavior] | NSWindowCollectionBehaviorStationary)];
          ok = true;
        }
      }
    }
  }
  napi_get_boolean(env, ok, &result);
  return result;
}

// macOS NSPanel의 NSWindowStyleMaskNonactivatingPanel을 전환한다.
// 일반 데스크톱 Space에서는 꺼 두어 클릭·초점 시 정상 keyWindow 전환을 보장하고,
// 다른 앱의 전체 화면 Space 위에서 퀵 입력을 띄울 때만 켜서 Space 전환 없이 위에 뜨게 한다.
napi_value SetWindowNonactivating(napi_env env, napi_callback_info info) {
  napi_value result = nullptr;
  bool ok = false;
  @autoreleasepool {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    bool nonactivating = false;
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok &&
        argc >= 2 && argv[0] != nullptr && argv[1] != nullptr &&
        napi_get_value_bool(env, argv[1], &nonactivating) == napi_ok) {
      void* data = nullptr;
      size_t len = 0;
      if (napi_get_buffer_info(env, argv[0], &data, &len) == napi_ok && data != nullptr && len >= sizeof(void*)) {
        NSView* view = (__bridge NSView*)(*reinterpret_cast<void**>(data));
        NSWindow* window = view ? [view window] : nil;
        if (window != nil && [window isKindOfClass:[NSPanel class]]) {
          NSWindowStyleMask current = [window styleMask];
          NSWindowStyleMask next = nonactivating
            ? (current | NSWindowStyleMaskNonactivatingPanel)
            : (current & ~NSWindowStyleMaskNonactivatingPanel);
          if (next != current) {
            NSWindowCollectionBehavior behavior = [window collectionBehavior];
            NSWindowLevel level = [window level];
            [window setStyleMask:next];
            [window setCollectionBehavior:behavior];
            [window setLevel:level];
          }
          ok = true;
        }
      }
    }
  }
  napi_get_boolean(env, ok, &result);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descs[] = {
    {"canAuthenticate", nullptr, CanAuthenticate, nullptr, nullptr, nullptr, 0, nullptr},
    {"authenticate", nullptr, Authenticate, nullptr, nullptr, nullptr, 0, nullptr},
    {"isPointerPressed", nullptr, IsPointerPressed, nullptr, nullptr, nullptr, 0, nullptr},
    {"frontmostAppPid", nullptr, FrontmostAppPid, nullptr, nullptr, nullptr, 0, nullptr},
    {"frontmostApp", nullptr, FrontmostApp, nullptr, nullptr, nullptr, 0, nullptr},
    {"onScreenWindows", nullptr, OnScreenWindows, nullptr, nullptr, nullptr, 0, nullptr},
    {"setWindowStationary", nullptr, SetWindowStationary, nullptr, nullptr, nullptr, 0, nullptr},
    {"setWindowNonactivating", nullptr, SetWindowNonactivating, nullptr, nullptr, nullptr, 0, nullptr},
  };
  napi_define_properties(env, exports, 8, descs);
  return exports;
}

napi_module mod = {
  1,
  0,
  __FILE__,
  Init,
  "mac_local_auth",
  nullptr,
  {nullptr, nullptr, nullptr, nullptr},
};

}  // namespace

__attribute__((constructor)) static void register_mac_local_auth() {
  napi_module_register(&mod);
}
