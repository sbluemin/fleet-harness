using System.Diagnostics;
using System.Text.Json.Nodes;
using static FleetComputerUse.Helper.Native;

namespace FleetComputerUse.Helper;

internal sealed partial class HelperService
{
    // Timers, EOF and the watchdog may release a lease while the worker is inside UI Automation.
    // Only the worker acquires leases. Never access its mutable window catalog from a cleanup thread.
    private readonly object frontGate = new();
    private FrontLease? front;

    private sealed record FrontWindow(nint Handle, int Pid, uint Thread, double Started, string Class)
    {
        public static FrontWindow? Capture(nint hwnd)
        {
            if (hwnd == 0 || GetAncestor(hwnd, GA_ROOT) != hwnd || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return null;
            var (pid, thread) = Owner(hwnd);
            return thread != 0 && WindowCatalog.ProcessStarted(pid) is { } started
                ? new(hwnd, pid, thread, started, ClassName(hwnd)) : null;
        }
    }

    private sealed record FrontLease(Guid Token, FrontWindow Target, FrontWindow? Original, int InnerPid, long Since)
    {
        public Timer? Expiry { get; set; }
        public string? RestorationNote { get; set; }
        // Even if focus came back to the target, an intervening user switch ends our ownership.
        public bool OwnsFront() => FrontWindow.Capture(Target.Handle) == Target &&
            ForegroundEvents.FirstSince(Since, h => h != Target.Handle) == null && GetForegroundWindow() == Target.Handle;
    }

    private static HelperError FrontUnavailable() => new("foreground_unavailable");
    private static Guid FocusToken(JsonObject p) => Guid.TryParseExact(Json.Text(p["focusToken"]), "D", out var token) && token != Guid.Empty
        ? token : throw new HelperError("invalid_params", "focusToken");

    // Cross-queue activation is asynchronous. Observe the one OS request, never retry it, and stop on a third window.
    private static bool SwitchFront(nint from, nint to)
    {
        if (GetForegroundWindow() != from) return false;
        if (from == to) return true;
        var accepted = SetForegroundWindow(to);
        var start = Clock.Now;
        while (Clock.MillisSince(start) < 300)
        {
            var active = GetForegroundWindow();
            if (active == to) return accepted;
            if (active != 0 && active != from) break;
            Thread.Sleep(5);
        }
        return false;
    }

    private Obj BringToFront(JsonObject p, CancellationToken ct)
    {
        Params.ValidateKeys(p, Params.Keys("pid", "windowId", "processStartedAt", "focusToken"));
        var token = FocusToken(p);
        if (check.GetValueOrDefault("ok") is not true) throw new HelperError("self_check_failed");
        var (pid, id, started) = WindowAddress(p);
        if (started == null) throw new HelperError("invalid_params", "processStartedAt");
        var win = Window(pid, id, started);
        if (!win.Visible) throw FrontUnavailable();
        ForegroundEvents.EnsureStarted();
        lock (frontGate)
        {
            if (front != null || FrontWindow.Capture(win.Hwnd) is not { } target || target.Pid != pid ||
                target.Started != win.Key.Started || target.Class != win.Class) throw FrontUnavailable();
            var previous = GetForegroundWindow();
            var original = FrontWindow.Capture(previous);
            ct.ThrowIfCancellationRequested();
            if (previous == 0 || GetForegroundWindow() != previous) throw FrontUnavailable();
            var lease = front = new FrontLease(token, target, original, win.InnerPid, Stopwatch.GetTimestamp());
            try
            {
                // Respect the OS foreground lock: no injected input, thread attachment or forced activation.
                if (!SwitchFront(previous, win.Hwnd)) throw FrontUnavailable();
                ct.ThrowIfCancellationRequested();
                if (!lease.OwnsFront()) throw FrontUnavailable();
                lease.Expiry = new Timer(_ => ReleaseFront(lease), null, 60_000, Timeout.Infinite);
                return new Obj(("active", true));
            }
            catch { ReleaseFront(lease); throw; }
        }
    }

    private Obj RestoreFront(JsonObject p)
    {
        Params.ValidateKeys(p, Params.Keys("focusToken"));
        var token = FocusToken(p);
        lock (frontGate) return new Obj(("restored", front?.Token == token && ReleaseFront(front)));
    }

    internal bool ReleaseFront() => ReleaseFront(null);

    private bool ReleaseFront(FrontLease? expected)
    {
        lock (frontGate)
        {
            if (front is not { } lease || (expected != null && !ReferenceEquals(lease, expected))) return false;
            front = null;
            lease.Expiry?.Dispose();
            if (lease.Original == lease.Target) return false; // The target was already in front.
            var restored = lease.Original is { } original && FrontWindow.Capture(original.Handle) == original &&
                lease.OwnsFront() && SwitchFront(lease.Target.Handle, original.Handle);
            // Keep the first outcome even when expiry released the lease during observation.
            var ms = Math.Max(1, (int)Math.Ceiling(Stopwatch.GetElapsedTime(lease.Since).TotalMilliseconds));
            lease.RestorationNote = $"foreground_borrowed:{ms}ms {(restored ? "restored" : "not_restored")}";
            return restored;
        }
    }

    private void RequireFront(FrontLease lease, WindowInfo win)
    {
        lock (frontGate)
        {
            if (!ReferenceEquals(front, lease) || Stopwatch.GetElapsedTime(lease.Since).TotalSeconds >= 60 ||
                win.Hwnd != lease.Target.Handle || win.Key.Pid != lease.Target.Pid || win.Key.Started != lease.Target.Started ||
                win.InnerPid != lease.InnerPid || !win.Visible || !lease.OwnsFront()) throw FrontUnavailable();
        }
    }

    private Obj ActWithFront(JsonObject p, DispatchRecord record, CancellationToken ct)
    {
        FrontLease? lease;
        lock (frontGate) lease = front;
        if (lease == null && !p.ContainsKey("focusToken")) return Act(p, record, ct);
        if (lease == null || !p.ContainsKey("focusToken") || FocusToken(p) != lease.Token) throw FrontUnavailable();
        Obj? reply = null;
        try
        {
            if (Json.Text(p["action"]) != "click" || p.ContainsKey("menu") || p["processStartedAt"] == null)
                throw new HelperError("invalid_params", "focusToken requires a single addressed click");
            p.Remove("focusToken");
            reply = Act(p, record, ct, lease);
            return reply;
        }
        finally
        {
            ReleaseFront(lease);
            if (lease.RestorationNote is { } note && reply?.GetValueOrDefault("notes") is List<string> notes)
                notes.Add(note);
        }
    }
}
