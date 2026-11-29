/** Native stores at most this many UTF-16 units, the same cap an access link's name gets. */
export const NAME_LIMIT = 48;

/**
 * The name native would store for a rename: inner whitespace collapsed, ends trimmed; null when blank or too long.
 * Native strips hidden characters too and stays the authority — this only decides whether Save is offered.
 */
export function cleanName(value: string): string | null {
  const name = value.replace(/\s+/g, " ").trim();
  return name.length === 0 || name.length > NAME_LIMIT ? null : name;
}
