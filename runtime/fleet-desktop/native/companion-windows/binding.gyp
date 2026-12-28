{
  'targets': [{
    'target_name': 'companion_overlay',
    'sources': ['overlay.cc'],
    'libraries': ['comctl32.lib', 'dwmapi.lib', 'shell32.lib', 'user32.lib'],
    'defines': ['NAPI_VERSION=8'],
  }],
}
