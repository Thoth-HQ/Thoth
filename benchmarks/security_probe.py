#!/usr/bin/env python3
"""Adversarial security & abuse probe suite (stdlib only) for Thoth."""

import argparse
import base64
import concurrent.futures
import hashlib
import hmac
import http.client
import json
import re
import socket
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_jwt(payload: dict, secret: str, alg: str = "HS256") -> str:
    header = b64url(json.dumps({"alg": alg, "typ": "JWT"}, separators=(",", ":")).encode())
    body = b64url(json.dumps(payload, separators=(",", ":")).encode())
    signing_input = f"{header}.{body}".encode("ascii")
    if alg == "none":
        return f"{header}.{body}."
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{body}.{b64url(sig)}"


def http_req(base_url: str, method: str, path: str, body: bytes | None = None,
             headers: dict | None = None, raw_headers: list[tuple[str, str]] | None = None,
             timeout: float = 10.0) -> tuple[int, dict[str, str], bytes]:
    parsed = urllib.parse.urlparse(base_url)
    conn_cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    conn = conn_cls(parsed.hostname, port, timeout=timeout)
    try:
        if raw_headers is not None:
            conn.putrequest(method, path)
            for k, v in raw_headers:
                conn.putheader(k, v)
            if body is not None:
                conn.putheader("Content-Length", str(len(body)))
            conn.endheaders(body)
        else:
            hdrs = dict(headers or {})
            conn.request(method, path, body=body, headers=hdrs)
        resp = conn.getresponse()
        data = resp.read()
        resp_headers = {k.lower(): v for k, v in resp.getheaders()}
        return resp.status, resp_headers, data
    finally:
        conn.close()


def scrape_rate_limit_metrics(metrics_url: str) -> tuple[dict[str, float], dict[str, float]]:
    status, _, data = http_req(metrics_url, "GET", "/metrics", timeout=5.0)
    if status != 200:
        return {}, {}
    auth_out: dict[str, float] = {}
    api_out: dict[str, float] = {}
    auth_pat = re.compile(r'^thoth_auth_rate_limited_total\{scope="([^"]+)"\}\s+([0-9.eE+-]+)$')
    api_pat = re.compile(r'^thoth_api_rate_limited_total\{scope="([^"]+)"\}\s+([0-9.eE+-]+)$')
    for line in data.decode("utf-8", errors="replace").splitlines():
        s = line.strip()
        m = auth_pat.match(s)
        if m:
            auth_out[m.group(1)] = float(m.group(2))
            continue
        m = api_pat.match(s)
        if m:
            api_out[m.group(1)] = float(m.group(2))
    return auth_out, api_out


def make_bomb_png(width: int = 5000, height: int = 5000) -> bytes:
    def chunk(ctype: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def multipart_body(boundary: str, fields: list[tuple[str, str]], file_tuple: tuple[str, str, str, bytes]) -> bytes:
    parts = []
    for name, val in fields:
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n".encode("utf-8")
        )
    fname, ffield, ctype, fbytes = file_tuple
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"{ffield}\"; filename=\"{fname}\"\r\n"
        f"Content-Type: {ctype}\r\n\r\n".encode("utf-8") + fbytes + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--caddy-url", required=True)
    ap.add_argument("--backend-url", required=True)
    ap.add_argument("--metrics-url", required=True)
    ap.add_argument("--jwt-secret", required=True)
    ap.add_argument("--victim-token", required=True)
    ap.add_argument("--attacker-token", required=True)
    ap.add_argument("--flood-token", required=True)
    ap.add_argument("--victim-deck-id", type=int, required=True)
    ap.add_argument("--victim-capture-id", type=int, required=True)
    ap.add_argument("--victim-word-id", type=int, required=True)
    ap.add_argument("--victim-target-key", required=True)
    ap.add_argument("--victim-email", default="bench003@example.invalid")
    ap.add_argument("--output-json", required=True)
    args = ap.parse_args()

    results = []
    hard_failures = 0

    def record(code: str, name: str, status: str, detail: str, metrics: dict | None = None):
        nonlocal hard_failures
        if status == "FAIL":
            hard_failures += 1
        item = {"id": code, "name": name, "status": status, "detail": detail}
        if metrics:
            item["metrics"] = metrics
        results.append(item)
        print(f"[{status:22s}] {code}: {name} — {detail}")

    m0, _ = scrape_rate_limit_metrics(args.metrics_url)

    # Check login user-enumeration protection first (2 login slots) so our IP is not yet throttled.
    s_no, _, b_no = http_req(
        args.caddy_url, "POST", "/api/auth/login",
        json.dumps({"email": "nonexistent-enum@example.invalid", "password": "WrongPassword123!"}).encode(),
        {"Content-Type": "application/json"},
    )
    s_ex, _, b_ex = http_req(
        args.caddy_url, "POST", "/api/auth/login",
        json.dumps({"email": args.victim_email, "password": "WrongPassword123!"}).encode(),
        {"Content-Type": "application/json"},
    )
    enum_ok = (s_no == 401 and s_ex == 401 and b_no.strip() == b_ex.strip())
    record(
        "login_enumeration", "Login user-enumeration protection",
        "PASS" if enum_ok else "FAIL",
        f"nonexistent={s_no} {b_no.decode(errors='replace').strip()} | existing={s_ex} {b_ex.decode(errors='replace').strip()}",
    )

    # Per-email login brute force (12 attempts -> 10x 401, 2x 429; consumes IP slots 3..14).
    email_limit_codes = []
    email_limit_retry_after = []
    for i in range(12):
        st, hdrs, _ = http_req(
            args.caddy_url, "POST", "/api/auth/login",
            json.dumps({"email": "victim-bruteforce@example.invalid", "password": f"WrongPass-{i}"}).encode(),
            {"Content-Type": "application/json"},
        )
        email_limit_codes.append(st)
        if st == 429:
            email_limit_retry_after.append(hdrs.get("retry-after", ""))
    m1, _ = scrape_rate_limit_metrics(args.metrics_url)
    email_delta = m1.get("login_email", 0) - m0.get("login_email", 0)
    email_limit_ok = (email_limit_codes[:10] == [401] * 10 and email_limit_codes[10:] == [429] * 2
                      and all(ra.isdigit() and int(ra) > 0 for ra in email_limit_retry_after)
                      and email_delta == 2)
    record(
        "login_email_limit", "Per-email login brute-force limit",
        "PASS" if email_limit_ok else "FAIL",
        f"codes={email_limit_codes} retry_after={email_limit_retry_after} login_email_delta={email_delta}",
    )

    # IP brute force + Caddy X-Real-IP / X-Forwarded-For spoofing bypass (10 attempts: slots 15..20 -> 401, next 4 -> 429).
    ip_limit_codes = []
    ip_limit_retry_after = []
    for i in range(10):
        spoof_ip = f"198.51.100.{i + 10}"
        st, hdrs, _ = http_req(
            args.caddy_url, "POST", "/api/auth/login",
            json.dumps({"email": f"spray-{i}@example.invalid", "password": "WrongPassword123!"}).encode(),
            {
                "Content-Type": "application/json",
                "X-Real-IP": spoof_ip,
                "X-Forwarded-For": spoof_ip,
            },
        )
        ip_limit_codes.append(st)
        if st == 429:
            ip_limit_retry_after.append(hdrs.get("retry-after", ""))
    m2, _ = scrape_rate_limit_metrics(args.metrics_url)
    ip_delta = m2.get("login_ip", 0) - m1.get("login_ip", 0)
    ip_limit_ok = (ip_limit_codes[:6] == [401] * 6 and ip_limit_codes[6:] == [429] * 4
                   and all(ra.isdigit() and int(ra) > 0 for ra in ip_limit_retry_after)
                   and ip_delta == 4)
    record(
        "login_ip_limit", "IP login limit + spoofed header immunity",
        "PASS" if ip_limit_ok else "FAIL",
        f"codes={ip_limit_codes} retry_after={ip_limit_retry_after} login_ip_delta={ip_delta}",
    )

    # Registration abuse when ALLOW_REGISTRATION=false (12 attempts -> 10x 403, 2x 429).
    reg_codes = []
    for i in range(12):
        st, _, _ = http_req(
            args.caddy_url, "POST", "/api/auth/register",
            json.dumps({"email": f"reg-{i}@example.invalid", "password": "StrongPassword123!", "display_name": "Bot"}).encode(),
            {"Content-Type": "application/json", "X-Real-IP": f"203.0.113.{i + 1}"},
        )
        reg_codes.append(st)
    m3, _ = scrape_rate_limit_metrics(args.metrics_url)
    reg_delta = m3.get("register_ip", 0) - m2.get("register_ip", 0)
    reg_ok = (reg_codes[:10] == [403] * 10 and reg_codes[10:] == [429] * 2 and reg_delta == 2)
    record(
        "register_limit", "Registration disabled + IP rate limit",
        "PASS" if reg_ok else "FAIL",
        f"codes={reg_codes} register_ip_delta={reg_delta}",
    )

    # JWT forgery & Authorization header injection (8 vectors).
    now = int(time.time())
    valid_payload = {"user_id": 1, "role": "admin", "iat": now, "exp": now + 3600}
    jwt_vectors = [
        ("missing_header", []),
        ("alg_none", [("Authorization", "Bearer " + make_jwt(valid_payload, args.jwt_secret, alg="none"))]),
        ("wrong_secret", [("Authorization", "Bearer " + make_jwt(valid_payload, "wrong-secret-key"))]),
        ("expired", [("Authorization", "Bearer " + make_jwt({"user_id": 1, "role": "user", "iat": now - 7200, "exp": now - 3600}, args.jwt_secret))]),
        ("zero_uid", [("Authorization", "Bearer " + make_jwt({"user_id": 0, "role": "user", "iat": now, "exp": now + 3600}, args.jwt_secret))]),
        ("negative_uid", [("Authorization", "Bearer " + make_jwt({"user_id": -1, "role": "user", "iat": now, "exp": now + 3600}, args.jwt_secret))]),
        ("dup_headers", [("Authorization", f"Bearer {args.victim_token}"), ("Authorization", f"Bearer {args.attacker_token}")]),
        ("whitespace_token", [("Authorization", f"Bearer {args.victim_token} extra")]),
    ]
    jwt_res = {}
    for label, rh in jwt_vectors:
        st, _, _ = http_req(args.caddy_url, "GET", "/api/home", raw_headers=rh)
        jwt_res[label] = st
    jwt_ok = all(v == 401 for v in jwt_res.values())
    record("jwt_validation", "JWT forgery & header injection", "PASS" if jwt_ok else "FAIL", json.dumps(jwt_res))

    # Cross-tenant IDOR (attacker accesses victim private deck, capture, note).
    att_hdr = {"Authorization": f"Bearer {args.attacker_token}", "Content-Type": "application/json"}
    vic_hdr = {"Authorization": f"Bearer {args.victim_token}"}
    idor_checks = {}
    idor_checks["deck_patch"] = http_req(
        args.caddy_url, "PATCH", f"/api/decks/{args.victim_deck_id}/settings",
        json.dumps({"daily_new_limit": 99}).encode(), att_hdr,
    )[0]
    idor_checks["deck_delete"] = http_req(
        args.caddy_url, "DELETE", f"/api/decks/{args.victim_deck_id}", headers=att_hdr,
    )[0]
    idor_checks["deck_pack"] = http_req(
        args.caddy_url, "GET", f"/api/decks/{args.victim_deck_id}/pack", headers=att_hdr,
    )[0]
    idor_checks["capture_get"] = http_req(
        args.caddy_url, "GET", f"/api/captures/{args.victim_capture_id}", headers=att_hdr,
    )[0]
    idor_checks["capture_image"] = http_req(
        args.caddy_url, "GET", f"/api/captures/{args.victim_capture_id}/image", headers=att_hdr,
    )[0]
    idor_checks["capture_delete"] = http_req(
        args.caddy_url, "DELETE", f"/api/captures/{args.victim_capture_id}", headers=att_hdr,
    )[0]
    note_st, _, note_body = http_req(
        args.caddy_url, "GET", f"/api/words/{args.victim_word_id}/note", headers=att_hdr,
    )
    note_leaked = b"SECRET VICTIM WORD NOTE" in note_body
    idor_checks["word_note_status"] = note_st
    idor_checks["word_note_leaked"] = note_leaked
    # Confirm victim's private deck and capture still exist.
    vic_deck_alive = http_req(args.caddy_url, "GET", f"/api/decks/{args.victim_deck_id}/pack", headers=vic_hdr)[0]
    vic_cap_alive = http_req(args.caddy_url, "GET", f"/api/captures/{args.victim_capture_id}", headers=vic_hdr)[0]
    idor_checks["victim_deck_alive"] = vic_deck_alive
    idor_checks["victim_cap_alive"] = vic_cap_alive
    idor_ok = (
        idor_checks["deck_patch"] == 404
        and idor_checks["deck_delete"] == 404
        and idor_checks["deck_pack"] == 404
        and idor_checks["capture_get"] == 404
        and idor_checks["capture_image"] == 404
        and idor_checks["capture_delete"] == 404
        and not note_leaked
        and vic_deck_alive == 200
        and vic_cap_alive == 200
    )
    record("tenant_idor", "Cross-tenant IDOR isolation", "PASS" if idor_ok else "FAIL", json.dumps(idor_checks))

    # SQLi, LIKE wildcard, and ReDoS regex injection.
    payloads = [
        "' OR 1=1 --",
        "$$; DROP TABLE users; --",
        "%_\\",
        "([a-z]+)+$",
        "(a+)+b",
        "x' UNION SELECT password_hash FROM users --",
    ]
    inj_statuses = []
    inj_5xx = 0
    for ep in ["/api/corpus/search?q=", "/api/dictionary/search?q=", "/api/lookup?word="]:
        for p in payloads:
            st, _, _ = http_req(args.caddy_url, "GET", ep + urllib.parse.quote(p, safe=""), headers=att_hdr)
            inj_statuses.append(st)
            if st >= 500:
                inj_5xx += 1
    inj_ok = (inj_5xx == 0 and all(s in (200, 400, 404) for s in inj_statuses))
    record("injection", "SQLi, LIKE & regex injection", "PASS" if inj_ok else "FAIL", f"tests={len(inj_statuses)} 5xx={inj_5xx} statuses={sorted(set(inj_statuses))}")

    # Path traversal (Backend & Caddy, raw and URL-encoded).
    trav_paths = [
        ("/api/lookup?word=../../etc/passwd", att_hdr, "api"),
        ("/api/tts/lookup?word=../../etc/passwd", att_hdr, "api"),
        ("/audio/../../etc/passwd", {}, "caddy_static"),
        ("/packs/../../etc/passwd", {}, "caddy_static"),
        ("/audio/%2e%2e/%2e%2e/etc/passwd", {}, "caddy_static"),
        ("/packs/%2e%2e/%2e%2e/etc/passwd", {}, "caddy_static"),
        ("/api/captures/..", att_hdr, "api_list_fallback"),
    ]
    trav_res = {}
    trav_leak = False
    trav_bad = False
    for path, hdrs, kind in trav_paths:
        st, rhdrs, data = http_req(args.caddy_url, "GET", path, headers=hdrs)
        ctype = rhdrs.get("content-type", "")
        trav_res[path] = f"{st} ({ctype.split(';')[0]})"
        if b"root:" in data or b"SECRET VICTIM" in data:
            trav_leak = True
        if kind == "api" and st not in (400, 404):
            trav_bad = True
        elif kind == "caddy_static" and not (st in (400, 404) or (st == 200 and ctype.startswith("text/html"))):
            trav_bad = True
        elif kind == "api_list_fallback" and not (
            st in (400, 404) or (st == 200 and (ctype.startswith("text/html") or ctype.startswith("application/json")))
        ):
            trav_bad = True
    trav_ok = (not trav_leak and not trav_bad)
    record("path_traversal", "Path traversal defense", "PASS" if trav_ok else "FAIL", f"leak={trav_leak} {json.dumps(trav_res)}")

    # Oversized JSON, strict JSON unknown field, oversized upload, PNG decompression bomb.
    huge_json = b'{"x":"' + (b"a" * (1536 * 1024)) + b'"}'
    s_big_json = http_req(
        args.caddy_url, "POST", "/api/practice/attempts", huge_json,
        {**att_hdr, "Idempotency-Key": "probe-big-json"},
    )[0]
    s_unk = http_req(
        args.caddy_url, "POST", "/api/review/submit",
        json.dumps({"word_id": args.victim_word_id, "rating": "good", "is_admin": True}).encode(),
        {**att_hdr, "Idempotency-Key": "probe-unknown-field"},
    )[0]
    boundary = "----ThothBenchBoundary99"
    big_mp = multipart_body(boundary, [("extracted_text", "oversized")], ("big.png", "image", "image/png", b"\x89PNG" + b"0" * (5600 * 1024)))
    s_big_up = http_req(
        args.caddy_url, "POST", "/api/captures", big_mp,
        {"Authorization": f"Bearer {args.attacker_token}", "Content-Type": f"multipart/form-data; boundary={boundary}"},
    )[0]
    bomb_mp = multipart_body(boundary, [("extracted_text", "bomb")], ("bomb.png", "image", "image/png", make_bomb_png(5000, 5000)))
    s_bomb = http_req(
        args.caddy_url, "POST", "/api/captures", bomb_mp,
        {"Authorization": f"Bearer {args.attacker_token}", "Content-Type": f"multipart/form-data; boundary={boundary}"},
    )[0]
    payload_ok = (s_big_json == 400 and s_unk == 400 and s_big_up in (400, 413) and s_bomb == 400)
    record(
        "payload_limits", "Oversized payload, strict JSON & image bomb",
        "PASS" if payload_ok else "FAIL",
        f"json_1.5m={s_big_json} unknown_field={s_unk} upload_5.5m={s_big_up} png_5000x5000={s_bomb}",
    )

    # Idempotency key payload tampering.
    tamper_key = f"probe-tamper-{int(time.time())}"
    base_payload = {
        "target_kind": "word",
        "target_key": args.victim_target_key,
        "word_id": args.victim_word_id,
        "skill": "article",
        "exercise_type": "choice",
        "prompt_hash": "probe-tamper-hash",
        "correct": True,
        "hint_used": False,
        "error_code": "",
        "duration_ms": 500,
        "sample_prompt": {"lemma": "eten"},
    }
    s_orig = http_req(
        args.caddy_url, "POST", "/api/practice/attempts", json.dumps(base_payload).encode(),
        {**att_hdr, "Idempotency-Key": tamper_key},
    )[0]
    tampered = dict(base_payload, correct=False, error_code="wrong_article")
    s_tamp = http_req(
        args.caddy_url, "POST", "/api/practice/attempts", json.dumps(tampered).encode(),
        {**att_hdr, "Idempotency-Key": tamper_key},
    )[0]
    tamper_ok = (s_orig == 200 and s_tamp == 409)
    record("idempotency_tamper", "Idempotency payload tampering", "PASS" if tamper_ok else "FAIL", f"original={s_orig} tampered={s_tamp}")

    # Slowloris slow-header DoS (direct to backend, ReadHeaderTimeout=10s).
    bp = urllib.parse.urlparse(args.backend_url)
    b_host, b_port = bp.hostname, bp.port or 8080
    closed_count = 0
    closed_lock = threading.Lock()
    health_stop = threading.Event()
    health_ok_cnt = 0
    health_max_ms = 0.0
    health_fail_cnt = 0

    def slow_client():
        nonlocal closed_count
        s = socket.create_connection((b_host, b_port), timeout=15)
        try:
            s.sendall(b"GET /api/health HTTP/1.1\r\nHost: localhost\r\n")
            s.settimeout(13.0)
            try:
                while True:
                    chunk = s.recv(1024)
                    if not chunk:
                        with closed_lock:
                            closed_count += 1
                        break
            except socket.timeout:
                pass
            except OSError:
                with closed_lock:
                    closed_count += 1
        finally:
            s.close()

    def health_monitor():
        nonlocal health_ok_cnt, health_max_ms, health_fail_cnt
        while not health_stop.is_set():
            t0 = time.monotonic()
            try:
                st, _, _ = http_req(args.backend_url, "GET", "/api/health", timeout=2.0)
                dt = (time.monotonic() - t0) * 1000.0
                if st == 200:
                    health_ok_cnt += 1
                    health_max_ms = max(health_max_ms, dt)
                else:
                    health_fail_cnt += 1
            except Exception:
                health_fail_cnt += 1
            time.sleep(0.5)

    hm = threading.Thread(target=health_monitor)
    hm.start()
    slow_threads = [threading.Thread(target=slow_client) for _ in range(20)]
    for t in slow_threads:
        t.start()
    for t in slow_threads:
        t.join()
    health_stop.set()
    hm.join()
    slowloris_ok = (closed_count == 20 and health_fail_cnt == 0 and health_max_ms < 50.0)
    record(
        "slowloris", "Slowloris ReadHeaderTimeout defense",
        "PASS" if slowloris_ok else "FAIL",
        f"closed={closed_count}/20 health_ok={health_ok_cnt} health_fail={health_fail_cnt} health_max_ms={health_max_ms:.2f}",
        {"closed": closed_count, "health_ok": health_ok_cnt, "health_fail": health_fail_cnt, "health_max_ms": round(health_max_ms, 2)},
    )

    # Caddy security headers.
    h_st, h_hdrs, _ = http_req(args.caddy_url, "GET", "/api/health")
    checks_hdr = {
        "x-content-type-options": h_hdrs.get("x-content-type-options"),
        "x-frame-options": h_hdrs.get("x-frame-options"),
        "referrer-policy": h_hdrs.get("referrer-policy"),
        "cache-control": h_hdrs.get("cache-control"),
    }
    headers_ok = (
        h_st == 200
        and checks_hdr["x-content-type-options"] == "nosniff"
        and checks_hdr["x-frame-options"] == "DENY"
        and checks_hdr["referrer-policy"] == "strict-origin-when-cross-origin"
        and checks_hdr["cache-control"] == "no-store"
    )
    record("security_headers", "Caddy security response headers", "PASS" if headers_ok else "FAIL", json.dumps(checks_hdr))

    # Unauthenticated invalid-JWT flood (40 threads x 5s) + zero shared-NAT collateral damage.
    m_before_flood, _ = scrape_rate_limit_metrics(args.metrics_url)
    flood_deadline = time.monotonic() + 5.0
    flood_counts = {"401": 0, "429": 0, "5xx": 0, "other": 0}
    flood_lock = threading.Lock()
    bad_hdr = {"Authorization": "Bearer invalid.jwt.token"}

    def flood_worker():
        local = {"401": 0, "429": 0, "5xx": 0, "other": 0}
        while time.monotonic() < flood_deadline:
            try:
                st, _, _ = http_req(args.caddy_url, "GET", "/api/home", headers=bad_hdr, timeout=5.0)
                if st == 401:
                    local["401"] += 1
                elif st == 429:
                    local["429"] += 1
                elif st >= 500:
                    local["5xx"] += 1
                else:
                    local["other"] += 1
            except Exception:
                local["other"] += 1
        with flood_lock:
            for k, v in local.items():
                flood_counts[k] += v

    t_flood = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=40) as ex:
        list(ex.map(lambda _: flood_worker(), range(40)))
    flood_dur = time.monotonic() - t_flood
    total_flood = sum(flood_counts.values())
    flood_rps = total_flood / flood_dur if flood_dur > 0 else 0
    post_h_st, _, _ = http_req(args.caddy_url, "GET", "/api/health")
    valid_same_ip_st, _, _ = http_req(args.caddy_url, "GET", "/api/home", headers=vic_hdr)
    m_after_flood, api_before_user_limits = scrape_rate_limit_metrics(args.metrics_url)
    auth_fail_delta = m_after_flood.get("auth_fail_ip", 0) - m_before_flood.get("auth_fail_ip", 0)
    jwt_flood_ok = (
        flood_counts["429"] > 0
        and flood_counts["401"] <= 120
        and flood_counts["5xx"] == 0
        and flood_counts["other"] == 0
        and auth_fail_delta == flood_counts["429"]
        and post_h_st == 200
        and valid_same_ip_st == 200
    )
    record(
        "invalid_jwt_flood", "Invalid-JWT flood limit (40 threads x 5s)",
        "PASS" if jwt_flood_ok else "FAIL",
        f"total={total_flood} rps={flood_rps:.0f} counts={flood_counts} auth_fail_ip_delta={auth_fail_delta} health_after={post_h_st} valid_same_ip={valid_same_ip_st}",
        {"total": total_flood, "rps": round(flood_rps, 1), "counts": flood_counts, "auth_fail_ip_delta": auth_fail_delta, "health_after": post_h_st, "valid_same_ip": valid_same_ip_st},
    )

    # Authenticated single-user expensive-endpoint flood using dedicated clean flood token.
    flood_hdr = {"Authorization": f"Bearer {args.flood_token}"}
    def burst(path: str, n: int) -> tuple[list[int], list[str]]:
        codes, ras = [], []
        for _ in range(n):
            st, hdrs, _ = http_req(args.caddy_url, "GET", path, headers=flood_hdr, timeout=10.0)
            codes.append(st)
            if st == 429:
                ras.append(hdrs.get("retry-after", ""))
        return codes, ras

    exp_codes, exp_ra = burst("/api/export", 15)
    srch_codes, srch_ra = burst("/api/corpus/search?q=op+de+trein&limit=30", 70)
    tts_codes, tts_ra = burst("/api/tts/lookup?word=fiets", 35)
    # Victim (different user) must remain completely unaffected.
    vic_exp = http_req(args.caddy_url, "GET", "/api/export", headers=vic_hdr, timeout=10.0)[0]
    vic_srch = http_req(args.caddy_url, "GET", "/api/corpus/search?q=op+de+trein&limit=10", headers=vic_hdr, timeout=10.0)[0]
    vic_tts = http_req(args.caddy_url, "GET", "/api/tts/lookup?word=fiets", headers=vic_hdr, timeout=10.0)[0]
    _, api_after_user_limits = scrape_rate_limit_metrics(args.metrics_url)
    d_exp = api_after_user_limits.get("user_export", 0) - api_before_user_limits.get("user_export", 0)
    d_srch = api_after_user_limits.get("user_search", 0) - api_before_user_limits.get("user_search", 0)
    d_tts = api_after_user_limits.get("user_tts", 0) - api_before_user_limits.get("user_tts", 0)
    ra_ok = all(r.isdigit() and int(r) > 0 for r in exp_ra + srch_ra + tts_ra)
    user_limits_ok = (
        exp_codes[:10] == [200] * 10 and exp_codes[10:] == [429] * 5 and d_exp == 5
        and srch_codes[:60] == [200] * 60 and srch_codes[60:] == [429] * 10 and d_srch == 10
        and tts_codes[:30] == [200] * 30 and tts_codes[30:] == [429] * 5 and d_tts == 5
        and ra_ok
        and vic_exp == 200 and vic_srch == 200 and vic_tts == 200
    )
    user_limits_detail = (
        f"export={exp_codes.count(200)}x200/{exp_codes.count(429)}x429(delta={d_exp}) "
        f"search={srch_codes.count(200)}x200/{srch_codes.count(429)}x429(delta={d_srch}) "
        f"tts={tts_codes.count(200)}x200/{tts_codes.count(429)}x429(delta={d_tts}) "
        f"victim=({vic_exp},{vic_srch},{vic_tts})"
    )
    record(
        "per_user_limits", "Per-user expensive endpoint limits (export/search/tts)",
        "PASS" if user_limits_ok else "FAIL",
        user_limits_detail,
        {
            "export_200": exp_codes.count(200), "export_429": exp_codes.count(429), "export_delta": d_exp,
            "search_200": srch_codes.count(200), "search_429": srch_codes.count(429), "search_delta": d_srch,
            "tts_200": tts_codes.count(200), "tts_429": tts_codes.count(429), "tts_delta": d_tts,
            "victim": {"export": vic_exp, "search": vic_srch, "tts": vic_tts},
        },
    )

    report = {
        "hard_failures": hard_failures,
        "results": results,
    }
    with open(args.output_json, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    return 1 if hard_failures > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
