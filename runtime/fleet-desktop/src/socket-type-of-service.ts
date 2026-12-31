import net from "node:net";

type TypeOfServiceSocket = net.Socket & { setTypeOfService?: (value: number) => net.Socket };

/**
 * Keeps a connection that breaks right after connecting a rejected `fetch` instead of an uncaught exception.
 *
 * The undici bundled with Electron 43.1.0 marks every HTTP/1.1 socket with `setTypeOfService(0)` just before its first
 * write, outside the request's own error handling. macOS refuses that mark with EINVAL once the peer has reset the
 * connection, as a Console that stops while it is being asked for its health does, and Electron then puts its
 * JavaScript error window in front of the startup failure's own explanation. The mark is only a priority hint: when the
 * system refuses it, the write that follows still meets the broken connection and rejects the request.
 *
 * undici made the same change in 7.30.2 (nodejs/undici#6076). Remove this once Desktop's Electron bundles it (43.8.13 or later).
 */
export function tolerateRefusedTypeOfService(): void {
  const prototype = net.Socket.prototype as TypeOfServiceSocket;
  const setTypeOfService = prototype.setTypeOfService;
  if (typeof setTypeOfService !== "function") return;
  prototype.setTypeOfService = function (this: net.Socket, value: number): net.Socket {
    try {
      return setTypeOfService.call(this, value);
    } catch (error) {
      // Only the system's refusal of the mark; a wrong argument still throws.
      if ((error as NodeJS.ErrnoException | null)?.syscall !== "setTypeOfService") throw error;
      return this;
    }
  };
}
