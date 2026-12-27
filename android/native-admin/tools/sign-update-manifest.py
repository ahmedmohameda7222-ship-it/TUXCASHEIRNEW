#!/usr/bin/env python3
"""Offline release helper. Does not publish files or generate a key."""
import argparse, base64, hashlib, subprocess, time, urllib.parse
from pathlib import Path

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--version-code", type=int, required=True)
    parser.add_argument("--private-key", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--valid-days", type=int, default=14)
    args = parser.parse_args()
    url = urllib.parse.urlsplit(args.url)
    # GitHub release assets are immutable by release-tag policy. Redirect targets are separately pinned by the app.
    assert url.scheme == "https" and url.netloc == "github.com" and not url.query and not url.fragment
    assert url.path.startswith("/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/releases/download/android-")
    assert url.path.endswith(".apk") and args.version_code > 0 and 1 <= args.valid_days <= 30
    size = args.apk.stat().st_size
    assert 0 < size <= 150*1024*1024
    digest = hashlib.sha256(args.apk.read_bytes()).hexdigest()
    expiry = int(time.time()) + args.valid_days*86400
    payload = f"TUX-UPDATE-1\ncom.tux.admin\n{args.version_code}\n{args.url}\n{size}\n{digest}\n{expiry}\n".encode("ascii")
    signature = subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(args.private_key)], input=payload, stdout=subprocess.PIPE, check=True).stdout
    out = base64.b64encode(payload) + b"\n" + base64.b64encode(signature) + b"\n"
    args.out.write_bytes(out)
    print(f"Signed update metadata: versionCode={args.version_code}, bytes={size}, sha256={digest}")
if __name__ == "__main__":
    main()
