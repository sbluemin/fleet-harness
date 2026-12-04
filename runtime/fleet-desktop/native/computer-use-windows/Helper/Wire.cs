using System.Collections.Concurrent;
using System.Text.Json.Nodes;

namespace FleetComputerUse.Helper;

/// <summary>
/// Persistent NDJSON helper (`args:[]`): same framing, queue, watchdog, EOF and shutdown semantics as the macOS helper
/// (HelperMain.swift). One request is handled at a time on a dedicated MTA worker thread.
/// </summary>
internal sealed class PersistentHost
{
    private sealed record Request(long Id, string Method, JsonObject Params);

    private const int LineLimit = 1_048_576;
    private const int QueueLimit = 128;
    private const int WatchdogMs = 15_000;
    private const int EofGraceMs = 900;

    private readonly Stream output = Console.OpenStandardOutput();
    private readonly object outputLock = new();
    private readonly BlockingCollection<Request> queue = new(new ConcurrentQueue<Request>(), QueueLimit);
    private readonly CancellationTokenSource lifetime = new();
    private readonly CancellationTokenSource humanStop = new();
    private int humanInputTriggered;
    private volatile HumanInputMonitor? monitor;
    private volatile HelperService? service;

    public static int Run()
    {
        var host = new PersistentHost();
        return host.Main();
    }

    private int Main()
    {
        var worker = new Thread(Work) { Name = "Fleet helper worker", IsBackground = false };
        worker.SetApartmentState(ApartmentState.MTA);
        worker.Start();
        var reader = new Thread(ReadInput) { Name = "Fleet helper stdin", IsBackground = true };
        reader.Start();
        worker.Join();
        return 0;
    }

    // ---- output ----------------------------------------------------------------------------------------------------

    public void Emit(Obj row)
    {
        var data = Json.Serialize(row);
        lock (outputLock)
        {
            try
            {
                output.Write(data, 0, data.Length);
                output.WriteByte(10);
                output.Flush();
            }
            catch (IOException) { }
            catch (ObjectDisposedException) { }
        }
    }

    private void Fail(long? id, HelperError error, bool isAction = false, bool uncertainDispatch = false)
    {
        var detail = new Obj(("code", error.Code), ("message", error.Message));
        if (isAction) detail["dispatch"] = uncertainDispatch || error.Code == "timeout" ? "unknown" : "not_sent";
        if (error.Details != null) detail["details"] = error.Details;
        Emit(new Obj(("id", id), ("ok", false), ("error", detail)));
    }

    // ---- input -----------------------------------------------------------------------------------------------------

    private void ReadInput()
    {
        using var input = Console.OpenStandardInput();
        var line = new MemoryStream();
        var oversize = false;
        var buffer = new byte[16_384];
        try
        {
            while (true)
            {
                var size = input.Read(buffer, 0, buffer.Length);
                if (size <= 0) break;
                for (var i = 0; i < size; i++)
                {
                    var b = buffer[i];
                    if (b == 10)
                    {
                        if (oversize) Fail(null, new HelperError("invalid_params", "JSON line too long"));
                        else if (line.Length > 0) Accept(line.ToArray());
                        line.SetLength(0);
                        oversize = false;
                    }
                    else if (line.Length < LineLimit) line.WriteByte(b);
                    else oversize = true;
                }
            }
            if (!oversize && line.Length > 0) Accept(line.ToArray());
        }
        catch (IOException) { }
        queue.CompleteAdding();
        OnEof();
    }

    private void Accept(byte[] line)
    {
        var row = Json.ParseObject(line);
        if (row == null) { Fail(null, new HelperError("invalid_params", "expected JSON request object")); return; }
        long? id = null;
        try { id = Params.BoundedLong(row["id"], "id", -1, 0, 9_007_199_254_740_991); } catch (HelperError) { }
        if (id is not { } valid || valid < 0 || Json.Text(row["method"]) is not { } method || row["params"] is not JsonObject parameters)
        {
            Fail(id == -1 ? null : id, new HelperError("invalid_params", "id, method and params required"));
            return;
        }
        if (!queue.TryAdd(new Request(valid, method, parameters))) Fail(valid, new HelperError("internal", "request_queue_full"));
    }

    private void OnHumanInput()
    {
        if (Interlocked.Exchange(ref humanInputTriggered, 1) != 0) return;
        // Cancel in-flight local work before emitting the single content-free humanInput signal.
        try { humanStop.Cancel(); } catch (ObjectDisposedException) { }
        try { service?.HideCursor(false); } catch { }
        Emit(new Obj(("event", "humanInput")));
    }

    private void OnEof()
    {
        try { monitor?.Dispose(); } catch { }
        lifetime.Cancel();
        // Allow in-flight foreground/menu/key-state cleanup to complete, while ensuring a blocked native call cannot linger forever.
        new Thread(() => { Thread.Sleep(EofGraceMs); ProcessExit.Now(0); }) { IsBackground = true }.Start();
        try { service?.HideCursor(false); } catch { }
    }

    // ---- worker ----------------------------------------------------------------------------------------------------

    private void Work()
    {
        var svc = new HelperService();
        service = svc;
        Obj check;
        try { check = svc.Initialize(lifetime.Token); }
        catch (OperationCanceledException) { ProcessExit.Now(0); return; }
        Emit(new Obj(("event", "ready"), ("protocol", 1)));
        Emit(new Obj(("event", "selfCheck"), ("selfCheck", check)));
        if (!lifetime.IsCancellationRequested)
        {
            var watcher = new HumanInputMonitor(Native.LastInputTick, OnHumanInput);
            monitor = watcher;
            watcher.Start();
        }
        foreach (var request in queue.GetConsumingEnumerable())
        {
            var isAction = request.Method == "act";
            if (Volatile.Read(ref humanInputTriggered) != 0 && request.Method is not ("shutdown" or "cursor"))
            {
                Fail(request.Id, new HelperError("human_input"), isAction);
                continue;
            }
            var deadline = new DeadlineToken();
            var record = new DispatchRecord();
            using var cancel = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token, humanStop.Token);
            using var watchdog = new Timer(_ =>
            {
                if (!deadline.Take()) return;
                try { monitor?.Dispose(); } catch { }
                cancel.Cancel();
                // After a timeout this process takes no further input; the caller observes first.
                new Thread(() => { Thread.Sleep(400); ProcessExit.Now(1); }) { IsBackground = true }.Start();
                if (record.TimeoutResult is { } sent) Emit(new Obj(("id", request.Id), ("ok", true), ("result", sent)));
                else Fail(request.Id, record.TimeoutError, isAction);
                svc.HideCursor(false);
                ProcessExit.Now(1);
            }, null, WatchdogMs, Timeout.Infinite);
            Obj? result = null;
            HelperError? failure = null;
            var uncertainDispatch = false;
            try { result = svc.Handle(request.Method, request.Params, record, cancel.Token); }
            catch (HelperError error) { failure = error; }
            catch (OperationCanceledException)
            {
                if (record.TimeoutResult is { } sent) result = sent;
                else
                {
                    failure = new HelperError(Volatile.Read(ref humanInputTriggered) != 0 ? "human_input" : "cancelled");
                    uncertainDispatch = record.Uncertain;
                }
            }
            catch (Exception)
            {
                failure = new HelperError("internal");
                uncertainDispatch = record.Uncertain;
            }
            watchdog.Change(Timeout.Infinite, Timeout.Infinite);
            // The watchdog answered and owns the exit(1); never race it with a clean exit.
            if (!deadline.Take()) { Thread.Sleep(Timeout.Infinite); return; }
            if (failure != null) Fail(request.Id, failure, isAction, uncertainDispatch);
            else
            {
                Emit(new Obj(("id", request.Id), ("ok", true), ("result", result)));
                if (request.Method == "shutdown")
                {
                    try { monitor?.Dispose(); } catch { }
                    ProcessExit.Now(0);
                }
            }
        }
        try { monitor?.Dispose(); } catch { }
        svc.HideCursor(false);
        ProcessExit.Now(0);
    }

    private sealed class DeadlineToken
    {
        private int pending = 1;
        public bool Take() => Interlocked.Exchange(ref pending, 0) == 1;
    }
}

/// <summary>
/// Watches unprivileged GetLastInputInfo ticks after start; on the first change, fires the callback once with no input data.
/// Never installs input hooks, never records keys/coordinates, and never acquires new permissions.
/// </summary>
internal sealed class HumanInputMonitor : IDisposable
{
    private readonly Func<uint?> readLastInputTick;
    private readonly Action onHumanInput;
    private readonly int pollMs;
    private readonly CancellationTokenSource stop = new();
    private Thread? thread;
    private uint? baseline;
    private int triggered;
    private int started;
    private int disposed;

    public HumanInputMonitor(Func<uint?> readLastInputTick, Action onHumanInput, int pollMs = 25)
    {
        this.readLastInputTick = readLastInputTick;
        this.onHumanInput = onHumanInput;
        this.pollMs = Math.Max(5, pollMs);
    }

    public bool Triggered => Volatile.Read(ref triggered) != 0;

    public void Start()
    {
        if (Volatile.Read(ref disposed) != 0 || Interlocked.Exchange(ref started, 1) != 0) return;
        baseline = readLastInputTick();
        thread = new Thread(PollLoop) { Name = "Fleet human input monitor", IsBackground = true };
        thread.Start();
    }

    internal bool PollOnce()
    {
        if (Volatile.Read(ref disposed) != 0 || Volatile.Read(ref triggered) != 0) return false;
        var current = readLastInputTick();
        if (current is not { } tick) return false;
        if (baseline is not { } initial)
        {
            baseline = tick;
            return false;
        }
        if (tick == initial) return false;
        if (Interlocked.Exchange(ref triggered, 1) != 0) return false;
        try { onHumanInput(); } catch { }
        return true;
    }

    private void PollLoop()
    {
        while (Volatile.Read(ref disposed) == 0 && !Triggered)
        {
            if (PollOnce()) return;
            try { if (stop.Token.WaitHandle.WaitOne(pollMs)) return; }
            catch (ObjectDisposedException) { return; }
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        try { stop.Cancel(); } catch (ObjectDisposedException) { }
        if (thread != null && Thread.CurrentThread != thread) thread.Join(200);
        if (thread == null || !thread.IsAlive)
        {
            try { stop.Dispose(); } catch (ObjectDisposedException) { }
        }
    }
}

internal static class ProcessExit
{
    /// <summary>`_exit`: no finalizers, no waiting on blocked threads. The cursor overlay's windows die with the process.</summary>
    public static void Now(int code)
    {
        Native.TerminateProcess(Native.GetCurrentProcess(), (uint)code);
        Environment.Exit(code);
    }
}
