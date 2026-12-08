#!/usr/bin/env python3
"""Web server for the NTUCPC OJ difficulty site and its profile page (top-N solved problems, classes).

The OJ sends no CORS headers, so the browser cannot read a user page directly. This server serves the
pages and proxies one endpoint:

    GET /api/user/<id>  ->  {"id", "nickname", "solved": [pid...], "tried": [pid...]}

    python3 server.py [PORT]        # in the public repo: http://localhost:8765/ (profile at /profile/)

In the public repo this file sits next to index.html and serves the whole site (the profile page calls
/profile/api/user/<id>). In the private repo it is profile/server.py and serves only the profile page.

Only the standard library is used. It is safe to expose to the internet:
  - only the files the page needs are served (everything else is 404, so class_picks.json,
    build_classes.py and this file stay private);
  - OJ lookups are cached, rate limited in total and per client, and run at most a few at a time,
    so the OJ never sees more than --oj-per-minute requests from this machine;
  - concurrent connections (overall and per address) and idle time per connection are capped;
  - user IDs are checked (no "..", no leading "."), escaped in the OJ URL, and anything under /api/ answers
    in JSON; pages get a Content-Security-Policy and may not be framed; control characters are escaped in the log.

    python3 profile/server.py [--port 8765]          # private repo: http://localhost:8765/

To serve it publicly, either listen on all addresses (--host 0.0.0.0, plain HTTP), or better keep it on
127.0.0.1 behind a reverse proxy that adds HTTPS (nginx, Caddy; it also works under a sub-path such as
/profile/ because the page uses relative URLs). Behind a proxy pass --trust-proxy so the per-client limit
uses the client address the proxy forwards (X-Real-IP, or the last X-Forwarded-For entry).
When the page is hosted elsewhere (the public site's /profile/ on GitHub Pages), pass that site with
--allow-origin so its pages may call /api here; the page finds this server through its profile-api meta tag.
Data files are read on every request, so new ratings show up without a restart.
"""
import argparse
import html
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BASE_URL = "https://oj.ntucpc.org"
USER_AGENT = "ntucpc-oj-rating-profile/0.2 (+https://oj.ntucpc.org)"
# OJ user IDs: letters, digits, _ . - ; not starting with "." and no ".." (path tricks such as ".." or ".hidden")
USER_ID = re.compile(r"^(?!\.)(?!.*\.\.)[A-Za-z0-9_.\-]{1,64}$")
API_ROOTS = ("/api/", "/profile/api/")   # anything under these answers in JSON, never as a page
# Each problem cell on a TIOJ user page: <a class="text-success" href="/problems/12/submissions?...">
CELL = re.compile(r'<a class="(text-[a-z]+)" href="/problems/(\d+)/submissions')
NICK = re.compile(r"<h5>(.*?)</h5>\s*<h6>(.*?)</h6>", re.S)

TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json"}


def routes():
    """The only files served (URL path -> file) and the paths the lookup API answers under."""
    if (HERE / "profile.js").exists():          # private repo: profile/server.py, profile page at /
        files = {"/": HERE / "index.html", "/index.html": HERE / "index.html",
                 "/profile.js": HERE / "profile.js", "/profile.css": HERE / "profile.css",
                 "/classes.json": HERE / "classes.json",
                 "/data.js": ROOT / "site" / "data.js", "/base.css": ROOT / "site" / "style.css"}
        return files, ("/api/user/",)
    files = {"/": HERE / "index.html"}           # public repo: whole site, profile page at /profile/
    for name in ("index.html", "tags.html", "app.js", "tags.js", "style.css", "data.js"):
        files["/" + name] = HERE / name
    files["/profile/"] = HERE / "profile" / "index.html"
    for name in ("index.html", "profile.js", "profile.css", "classes.json"):
        files["/profile/" + name] = HERE / "profile" / name
    return files, ("/api/user/", "/profile/api/user/")


FILES, API_PATHS = routes()

CACHE_SECONDS = 300      # a user page is fetched from the OJ at most once per this many seconds
CACHE_MAX = 2000         # cached users kept (least recently used dropped first)
OJ_TIMEOUT = 20          # seconds for one OJ request
OJ_PARALLEL = 3          # OJ requests in flight at once
MAX_CONNECTIONS = 64     # connections handled at once; more are closed right away
MAX_PER_IP = 16          # connections at once from one address (the proxy's, behind a proxy)
# Pages may only load this site's own files and talk to this site (plus allowed API origins), and may not be framed.
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
IDLE_TIMEOUT = 15        # seconds a connection may sit idle


class RateLimiter:
    """At most `limit` events per sliding `window` seconds, per key."""

    def __init__(self, limit, window=60.0):
        self.limit, self.window = limit, window
        self.events = {}
        self.lock = threading.Lock()

    def allow(self, key=""):
        now = time.monotonic()
        with self.lock:
            q = self.events.setdefault(key, deque())
            while q and now - q[0] > self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            if len(self.events) > 10000:            # forget idle clients
                for k in [k for k, v in self.events.items() if not v or now - v[-1] > self.window]:
                    del self.events[k]
            return True


class TooBusy(Exception):
    pass


_cache = OrderedDict()
_cache_lock = threading.Lock()
_oj_slots = threading.BoundedSemaphore(OJ_PARALLEL)
_oj_limit = None          # RateLimiter for all OJ requests, set in main()
_client_limit = None      # RateLimiter for /api requests per client, set in main()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def cached(uid):
    with _cache_lock:
        hit = _cache.get(uid)
        if hit and time.monotonic() - hit[0] < CACHE_SECONDS:
            _cache.move_to_end(uid)
            return hit
    return None


def fetch_user(uid):
    """The user's data, or None for an unknown user. Raises TooBusy when over the OJ request limit."""
    hit = cached(uid)
    if hit:
        return hit[1]
    if not _oj_limit.allow():
        raise TooBusy
    with _oj_slots:
        url = f"{BASE_URL}/users/{urllib.parse.quote(uid, safe='')}"
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with _opener.open(req, timeout=OJ_TIMEOUT) as resp:
                page = resp.read(4 << 20).decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            if error.code in (301, 302, 303, 404):   # unknown users redirect to /users
                result = None
            else:
                raise
        else:
            solved, tried = [], []
            for cls, pid in CELL.findall(page):
                if cls == "text-success":
                    solved.append(int(pid))
                elif cls == "text-warning":
                    tried.append(int(pid))
            nick = NICK.search(page)
            result = {
                "id": html.unescape(nick.group(2).strip()) if nick else uid,
                "nickname": html.unescape(nick.group(1).strip()) if nick else "",
                "solved": sorted(set(solved)),
                "tried": sorted(set(tried)),
                "fetched_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
    with _cache_lock:                                # unknown users are cached too, so they cost nothing
        _cache[uid] = (time.monotonic(), result)
        _cache.move_to_end(uid)
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)
    return result


class Handler(BaseHTTPRequestHandler):
    server_version = "profile"
    sys_version = ""
    timeout = IDLE_TIMEOUT
    trust_proxy = False
    allow_origins = ()     # sites whose pages may call /api from the browser (CORS)

    def client(self):
        if self.trust_proxy and getattr(self, "headers", None):
            # X-Real-IP is set by the proxy; in X-Forwarded-For only the last entry (added by our proxy) is trustworthy
            fwd = self.headers.get("X-Real-IP") or (self.headers.get("X-Forwarded-For") or "").split(",")[-1]
            if fwd.strip():
                return fwd.strip()
        return self.client_address[0]

    def _send(self, code, body, ctype, cache="no-cache", head=False, cors=False):
        self.send_response(code)
        origin = self.headers.get("Origin", "") if getattr(self, "headers", None) else ""
        if cors and origin in self.allow_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", f"{ctype}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if ctype == "text/html":
            self.send_header("Content-Security-Policy", CSP)
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _json(self, code, obj, head=False):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode(), "application/json", "no-store", head, cors=True)

    def _serve(self, head):
        path = urllib.parse.urlsplit(self.path).path
        api = next((p for p in API_PATHS if path.startswith(p)), None)
        if not api and path.startswith(API_ROOTS):
            return self._json(404, {"error": "找不到這個查詢"}, head)
        if api:
            uid = urllib.parse.unquote(path[len(api):])
            if not USER_ID.match(uid):
                return self._json(400, {"error": "使用者 ID 格式不正確"}, head)
            if not cached(uid) and not _client_limit.allow(self.client()):
                return self._json(429, {"error": "查詢太頻繁，請稍後再試"}, head)
            try:
                data = fetch_user(uid)
            except TooBusy:
                return self._json(503, {"error": "目前查詢的人太多，請稍後再試"}, head)
            except Exception as error:  # network trouble on the OJ side
                self.log_error("OJ lookup for %r failed: %r", uid, error)
                return self._json(502, {"error": "暫時無法連線到 OJ，請稍後再試"}, head)
            if data is None:
                return self._json(404, {"error": f"OJ 上找不到使用者 {uid}"}, head)
            return self._json(200, data, head)
        if path + "/" in FILES:                   # /profile -> /profile/
            self.send_response(301)
            self.send_header("Location", path + "/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in FILES:
            file = FILES[path]
            try:
                body = file.read_bytes()
            except OSError:
                return self._send(404, b"not found", "text/plain", head=head)
            return self._send(200, body, TYPES.get(file.suffix, "application/octet-stream"), head=head)
        return self._send(404, b"not found", "text/plain", head=head)

    def do_GET(self):
        self._serve(head=False)

    def do_HEAD(self):
        self._serve(head=True)

    def log_message(self, fmt, *args):
        # show the real client behind a proxy; escape control characters so a request cannot forge log lines
        line = CONTROL.sub(lambda m: f"\\x{ord(m.group()):02x}", fmt % args)
        print(f"{self.log_date_time_string()} {self.client()} {line}", flush=True)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
    per_ip = {}
    per_ip_lock = threading.Lock()

    def process_request(self, request, client_address):
        ip = client_address[0]
        with self.per_ip_lock:
            busy = self.per_ip.get(ip, 0) >= MAX_PER_IP
            if not busy:
                self.per_ip[ip] = self.per_ip.get(ip, 0) + 1
        if busy:                                       # one address holding too many connections
            self.shutdown_request(request)
            return
        if not self.slots.acquire(blocking=False):   # too many connections overall: drop this one
            self._release_ip(ip)
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def _release_ip(self, ip):
        with self.per_ip_lock:
            n = self.per_ip.get(ip, 1) - 1
            if n > 0:
                self.per_ip[ip] = n
            else:
                self.per_ip.pop(ip, None)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()
            self._release_ip(client_address[0])


def main():
    global _oj_limit, _client_limit
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("port_arg", nargs="?", type=int, metavar="PORT", help="port (same as --port)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1", help="address to listen on (default 127.0.0.1: this machine only)")
    ap.add_argument("--oj-per-minute", type=int, default=30, help="OJ requests per minute in total (default 30)")
    ap.add_argument("--client-per-minute", type=int, default=10,
                    help="uncached lookups per minute per client (default 10)")
    ap.add_argument("--allow-origin", action="append", default=[], metavar="ORIGIN",
                    help="let pages on this site call /api (CORS), e.g. https://abc864197532.github.io; repeatable")
    ap.add_argument("--trust-proxy", action="store_true",
                    help="take the client address from X-Real-IP / X-Forwarded-For (only behind a reverse proxy)")
    args = ap.parse_args()
    if args.port_arg:
        args.port = args.port_arg
    _oj_limit = RateLimiter(args.oj_per_minute)
    _client_limit = RateLimiter(args.client_per_minute)
    Handler.trust_proxy = args.trust_proxy
    Handler.allow_origins = tuple(o.rstrip("/") for o in args.allow_origin)
    server = Server((args.host, args.port), Handler)
    print(f"http://{args.host}:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
