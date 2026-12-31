// Xiaoke 2.7 Local Web Studio Server (.NET Framework 4.8, zero external dependencies)
// Serves offline 57-layer WebGL2 engine + MediaPipe WASM + OBS transparent mirror relay.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public static class NxObs27
{
    const int DefaultPort = 18127;
    const int MaxClients = 4;
    const int MaxMsgBytes = 262144;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static readonly Dictionary<string, string> Mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        {".html", "text/html; charset=utf-8"},
        {".js", "application/javascript; charset=utf-8"},
        {".mjs", "application/javascript; charset=utf-8"},
        {".css", "text/css; charset=utf-8"},
        {".json", "application/json; charset=utf-8"},
        {".wasm", "application/wasm"},
        {".task", "application/octet-stream"},
        {".png", "image/png"},
        {".jpg", "image/jpeg"},
        {".jpeg", "image/jpeg"},
        {".webp", "image/webp"},
        {".svg", "image/svg+xml"},
        {".ico", "image/x-icon"},
        {".mp3", "audio/mpeg"},
        {".ogg", "audio/ogg"},
        {".wav", "audio/wav"},
        {".webmanifest", "application/manifest+json"}
    };

    static readonly object Gate = new object();
    static readonly List<Peer> Studios = new List<Peer>();
    static readonly List<Peer> Viewers = new List<Peer>();
    static byte[] lastState;
    static string engineRoot;
    static int phoneActive;
    const int PhoneTimeoutMs = 8000;
    static readonly Dictionary<string, string> BlendKeyMap = BuildBlendKeyMap();

    static Dictionary<string, string> BuildBlendKeyMap()
    {
        var keys = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string name in (
            "jawOpen eyeBlinkLeft eyeBlinkRight eyeWideLeft eyeWideRight eyeSquintLeft eyeSquintRight " +
            "mouthSmileLeft mouthSmileRight eyeLookOutLeft eyeLookInLeft eyeLookOutRight eyeLookInRight " +
            "eyeLookUpLeft eyeLookUpRight eyeLookDownLeft eyeLookDownRight browInnerUp browOuterUpLeft " +
            "browOuterUpRight browDownLeft browDownRight mouthClose mouthFrownLeft mouthFrownRight " +
            "mouthPucker mouthFunnel mouthRight mouthLeft cheekPuff").Split(' '))
        {
            keys[name] = name;
        }
        return keys;
    }

    static object DictGet(Dictionary<string, object> d, string key)
    {
        object v;
        return d != null && d.TryGetValue(key, out v) ? v : null;
    }

    static bool IsFiniteNumber(object v)
    {
        if (v is int || v is long || v is float || v is double || v is decimal) {
            double n = Convert.ToDouble(v);
            return !double.IsNaN(n) && !double.IsInfinity(n);
        }
        return false;
    }

    static bool ValidPhoneAddress(string source, out IPAddress ip)
    {
        ip = null;
        if (string.IsNullOrEmpty(source) || !IPAddress.TryParse(source, out ip) ||
            ip.AddressFamily != AddressFamily.InterNetwork || ip.ToString() != source)
            return false;
        if (ip.Equals(IPAddress.Loopback)) return true;
        byte[] a = ip.GetAddressBytes();
        return a[3] > 0 && a[3] < 255 &&
            (a[0] == 10 || (a[0] == 192 && a[1] == 168) || (a[0] == 172 && a[1] >= 16 && a[1] <= 31));
    }

    static object PhoneField(Dictionary<string, object> d, string key)
    {
        return DictGet(d, key) ?? DictGet(d, char.ToLowerInvariant(key[0]) + key.Substring(1));
    }

    static object ParseVec3(object x)
    {
        var d = x as Dictionary<string, object>;
        object a = PhoneField(d, "X"), b = PhoneField(d, "Y"), c = PhoneField(d, "Z");
        if (!IsFiniteNumber(a) || !IsFiniteNumber(b) || !IsFiniteNumber(c)) return null;
        if (Math.Abs(Convert.ToDouble(a)) > 10000 || Math.Abs(Convert.ToDouble(b)) > 10000 || Math.Abs(Convert.ToDouble(c)) > 10000)
            return null;
        return new { x = a, y = b, z = c };
    }

    static string ParsePhoneTracking(byte[] data, JavaScriptSerializer json)
    {
        if (data.Length < 8 || data.Length > 16384) return null;
        try {
            var obj = json.DeserializeObject(Utf8.GetString(data)) as Dictionary<string, object>;
            object found = PhoneField(obj, "FaceFound");
            if (!(found is bool)) return null;
            if (!(bool)found) return "{\"faceFound\":false}";
            var r = ParseVec3(PhoneField(obj, "Rotation"));
            var p = ParseVec3(PhoneField(obj, "Position"));
            var blend = PhoneField(obj, "BlendShapes") as object[];
            if (r == null || p == null || blend == null || blend.Length > 96) return null;
            var values = new Dictionary<string, double>();
            foreach (object entry in blend) {
                var d = entry as Dictionary<string, object>;
                string k = PhoneField(d, "K") as string;
                object v = PhoneField(d, "V");
                string name;
                if (k != null && BlendKeyMap.TryGetValue(k, out name) && IsFiniteNumber(v))
                    values[name] = Math.Max(0, Math.Min(1, Convert.ToDouble(v)));
            }
            if (values.Count == 0) return null;
            return json.Serialize(new { faceFound = true, position = p, rotation = r, blendShapes = values });
        } catch {
            return null;
        }
    }

    static async Task SendPhoneMsg(WebSocket ws, string msg)
    {
        using (var cts = new CancellationTokenSource(1800))
            await ws.SendAsync(new ArraySegment<byte>(Utf8.GetBytes(msg)), WebSocketMessageType.Text, true, cts.Token).ConfigureAwait(false);
    }

    static async Task HandlePhoneWs(HttpListenerContext ctx)
    {
        var session = await ctx.AcceptWebSocketAsync(null).ConfigureAwait(false);
        using (var ws = session.WebSocket) {
            bool owner = false;
            try {
                var start = new ArraySegment<byte>(new byte[256]);
                WebSocketReceiveResult res;
                using (var cts = new CancellationTokenSource(3000))
                    res = await ws.ReceiveAsync(start, cts.Token).ConfigureAwait(false);
                if (!res.EndOfMessage || res.MessageType != WebSocketMessageType.Text) return;
                var json = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 8 };
                var opt = json.DeserializeObject(Utf8.GetString(start.Array, 0, res.Count)) as Dictionary<string, object>;
                IPAddress ip;
                object rawPort = DictGet(opt, "port");
                int port = rawPort is int ? (int)rawPort : 0;
                if (!ValidPhoneAddress(DictGet(opt, "ip") as string, out ip) || port < 1024 || port > 65535) {
                    await SendPhoneMsg(ws, "{\"error\":\"address\"}").ConfigureAwait(false);
                    return;
                }
                lock (Gate) {
                    if (Studios.Count <= 1 && phoneActive == 0) { phoneActive = 1; owner = true; }
                }
                if (!owner) {
                    await SendPhoneMsg(ws, "{\"error\":\"busy\"}").ConfigureAwait(false);
                    return;
                }
                var dest = new IPEndPoint(ip, port);
                IPAddress local;
                using (var route = new UdpClient(AddressFamily.InterNetwork)) {
                    route.Connect(dest);
                    local = ((IPEndPoint)route.Client.LocalEndPoint).Address;
                }
                using (var udp = new UdpClient(new IPEndPoint(local, 0))) {
                    int listen = ((IPEndPoint)udp.Client.LocalEndPoint).Port;
                    byte[] req = Utf8.GetBytes(json.Serialize(new {
                        messageType = "iOSTrackingDataRequest",
                        time = 3,
                        sentBy = "Xiaoke 2.7 Studio",
                        ports = new int[] { listen }
                    }));
                    var closeTask = ws.ReceiveAsync(start, CancellationToken.None);
                    var watch = Stopwatch.StartNew();
                    long renew = 0, valid = 0, forward = -100;
                    while (!closeTask.IsCompleted && ws.State == WebSocketState.Open) {
                        long now = watch.ElapsedMilliseconds;
                        if (now - valid >= PhoneTimeoutMs) {
                            await SendPhoneMsg(ws, "{\"error\":\"timeout\"}").ConfigureAwait(false);
                            break;
                        }
                        if (now >= renew) {
                            udp.Send(req, req.Length, dest);
                            renew = now + 1200;
                        }
                        if (!udp.Client.Poll(20000, SelectMode.SelectRead)) {
                            await Task.Yield();
                            continue;
                        }
                        IPEndPoint peer = null;
                        byte[] raw = udp.Receive(ref peer);
                        if (!ip.Equals(peer.Address) || now - forward < 10) continue;
                        string packet = ParsePhoneTracking(raw, json);
                        if (packet == null) continue;
                        valid = now;
                        forward = now;
                        await SendPhoneMsg(ws, packet).ConfigureAwait(false);
                    }
                    if (closeTask.IsCompleted) await closeTask.ConfigureAwait(false);
                }
            } catch {}
            finally {
                if (owner) lock (Gate) { phoneActive = 0; }
            }
            try {
                if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
                    using (var cts = new CancellationTokenSource(500))
                        await ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "Done", cts.Token).ConfigureAwait(false);
            } catch {}
        }
    }

    sealed class Peer
    {
        internal WebSocket WS;
        readonly object q = new object();
        readonly byte[][] slots = new byte[3][];
        bool sending;
        public Peer(WebSocket ws) { WS = ws; }
        public void Put(int slot, byte[] data)
        {
            lock (q) {
                slots[slot] = data;
                if (sending) return;
                sending = true;
            }
            Task.Run((Func<Task>)Flush);
        }
        async Task Flush()
        {
            try {
                while (WS.State == WebSocketState.Open) {
                    byte[] payload = null;
                    lock (q) {
                        for (int i = 0; i < slots.Length; i++) {
                            if (slots[i] == null) continue;
                            payload = slots[i];
                            slots[i] = null;
                            break;
                        }
                        if (payload == null) { sending = false; return; }
                    }
                    using (var cts = new CancellationTokenSource(2500)) {
                        await WS.SendAsync(new ArraySegment<byte>(payload), WebSocketMessageType.Text, true, cts.Token).ConfigureAwait(false);
                    }
                }
            } catch {
                try { WS.Abort(); } catch {}
            }
        }
    }

    static string StatusJson(bool? isPrimary)
    {
        string prim = isPrimary.HasValue ? (",\"isPrimary\":" + (isPrimary.Value ? "true" : "false")) : "";
        return "{\"available\":true,\"studioCount\":" + Studios.Count + ",\"obsCount\":" + Viewers.Count + prim + "}";
    }

    static void Announce()
    {
        for (int i = 0; i < Studios.Count; i++) {
            byte[] st = Utf8.GetBytes("{\"type\":\"obs:status\",\"status\":" + StatusJson(i == 0) + "}");
            Studios[i].Put(0, st);
        }
        byte[] con = Utf8.GetBytes("{\"type\":\"studio:connection\",\"connected\":" + (Studios.Count > 0 ? "true" : "false") + "}");
        foreach (Peer v in Viewers) {
            v.Put(0, con);
            if (lastState != null) v.Put(1, lastState);
        }
        Console.WriteLine("[OBS Mirror] Studio: {0} | OBS Viewers: {1}", Studios.Count, Viewers.Count);
    }

    static async Task HandleObsWs(HttpListenerContext ctx, bool isStudio)
    {
        var wsCtx = await ctx.AcceptWebSocketAsync(null).ConfigureAwait(false);
        using (var ws = wsCtx.WebSocket) {
            var self = new Peer(ws);
            var group = isStudio ? Studios : Viewers;
            lock (Gate) {
                if (group.Count >= MaxClients) { ws.Abort(); return; }
                group.Add(self);
                Announce();
            }
            try {
                byte[] buf = new byte[MaxMsgBytes];
                while (ws.State == WebSocketState.Open) {
                    int used = 0;
                    WebSocketReceiveResult res;
                    do {
                        if (used >= buf.Length) return;
                        res = await ws.ReceiveAsync(new ArraySegment<byte>(buf, used, buf.Length - used), CancellationToken.None).ConfigureAwait(false);
                        if (res.MessageType == WebSocketMessageType.Close) {
                            try { await ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None).ConfigureAwait(false); } catch {}
                            return;
                        }
                        if (res.MessageType != WebSocketMessageType.Text || !isStudio) return;
                        used += res.Count;
                    } while (!res.EndOfMessage);

                    string text = Utf8.GetString(buf, 0, used);
                    int slot = text.Contains("\"state:sync\"") ? 1 : 2;
                    byte[] forward = Utf8.GetBytes(text);
                    lock (Gate) {
                        if (Studios.Count == 0 || Studios[0] != self) continue;
                        if (slot == 1) lastState = forward;
                        foreach (Peer v in Viewers) v.Put(slot, forward);
                    }
                }
            } catch {}
            finally {
                lock (Gate) {
                    if (isStudio && Studios.Count > 0 && Studios[0] == self) lastState = null;
                    group.Remove(self);
                    Announce();
                }
            }
        }
    }

    static void ServeStatic(HttpListenerContext ctx, string relPath)
    {
        if (string.IsNullOrEmpty(relPath) || relPath == "/") relPath = "/index.html";
        string clean = Uri.UnescapeDataString(relPath.TrimStart('/')).Replace('/', '\\');
        string full = Path.GetFullPath(Path.Combine(engineRoot, clean));
        if (!full.StartsWith(engineRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) {
            ctx.Response.StatusCode = 404;
            ctx.Response.Close();
            return;
        }
        string ext = Path.GetExtension(full);
        string mime;
        ctx.Response.ContentType = Mime.TryGetValue(ext, out mime) ? mime : "application/octet-stream";
        ctx.Response.Headers["Cache-Control"] = "no-cache";
        byte[] bytes = File.ReadAllBytes(full);
        ctx.Response.ContentLength64 = bytes.Length;
        ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
        ctx.Response.Close();
    }

    public static void Run(string rootDir, bool openBrowser)
    {
        RunOnPort(rootDir, openBrowser, DefaultPort);
    }

    public static void RunOnPort(string rootDir, bool openBrowser, int port)
    {
        engineRoot = Path.GetFullPath(rootDir);
        if (!engineRoot.EndsWith("\\")) engineRoot += "\\";
        if (!File.Exists(Path.Combine(engineRoot, "index.html")))
            throw new IOException("Missing engine/index.html in " + engineRoot);

        string origin = "http://127.0.0.1:" + port;
        using (var server = new HttpListener()) {
            server.Prefixes.Add(origin + "/");
            server.Start();
            Console.WriteLine("============================================================");
            Console.WriteLine("  SUSTech Xiaoke 2.7  Local Web Studio (Offline + OBS)");
            Console.WriteLine("  Studio URL : " + origin + "/?char=scholar");
            Console.WriteLine("  OBS Source : " + origin + "/?obs=1&char=scholar");
            Console.WriteLine("  Close this window to stop the local server.");
            Console.WriteLine("============================================================");

            if (openBrowser) {
                try { Process.Start(new ProcessStartInfo(origin + "/?char=scholar") { UseShellExecute = true }); }
                catch {}
            }

            while (server.IsListening) {
                HttpListenerContext ctx;
                try { ctx = server.GetContext(); }
                catch { break; }

                Task.Run(async () => {
                    try {
                        string path = ctx.Request.Url.AbsolutePath;
                        if (path == "/api/obs/status") {
                            byte[] json;
                            lock (Gate) { json = Utf8.GetBytes(StatusJson(null)); }
                            ctx.Response.ContentType = "application/json; charset=utf-8";
                            ctx.Response.Headers["Cache-Control"] = "no-store";
                            ctx.Response.ContentLength64 = json.Length;
                            ctx.Response.OutputStream.Write(json, 0, json.Length);
                            ctx.Response.Close();
                            return;
                        }
                        if (path == "/ws/obs-mirror" && ctx.Request.IsWebSocketRequest) {
                            string role = ctx.Request.QueryString["role"];
                            await HandleObsWs(ctx, role == "studio").ConfigureAwait(false);
                            return;
                        }
                        if (path == "/ws/iphone" && ctx.Request.IsWebSocketRequest) {
                            await HandlePhoneWs(ctx).ConfigureAwait(false);
                            return;
                        }
                        ServeStatic(ctx, path);
                    } catch {
                        try { ctx.Response.StatusCode = 500; ctx.Response.Close(); } catch {}
                    }
                });
            }
        }
    }
}
