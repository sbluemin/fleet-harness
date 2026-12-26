// Prevent react-lang from loading CDN devtools inside the embedded mobile WebView origin.
export function OpenUIDevtools(): null {
  return null;
}
