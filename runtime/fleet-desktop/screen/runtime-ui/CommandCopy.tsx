import { useEffect, useState } from "react";

export const BUILD_TOOLS_INSTALL_COMMAND = "sudo apt-get install -y python3 make g++";

export interface CommandCopyProps {
  readonly command: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly testId?: string;
}

/**
 * Single-line horizontally scrollable command row with a clipboard copy button.
 * Shared across `ManagedDetailsDialog` and the WSL add dialog.
 */
export function CommandCopy({
  command,
  copyLabel,
  copiedLabel,
  testId = "rtui-cmd",
}: CommandCopyProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [command]);

  const handleCopy = async (): Promise<void> => {
    try {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard?.writeText) return;
      await clipboard.writeText(command);
      setCopied(true);
    } catch {
      // Clipboard write may fail in restricted environments; keep the copy label unchanged.
    }
  };

  return (
    <div className="rtui-cmd" data-testid={testId}>
      <code>{command}</code>
      <button
        type="button"
        className="rtui-btn rtui-btn--sm"
        onClick={() => { void handleCopy(); }}
        data-testid={`${testId}-copy`}
      >
        {copied ? copiedLabel : copyLabel}
      </button>
    </div>
  );
}
