"""Install only the Linux amd64 files needed from pinned Supabase OCI layers."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

root = Path(sys.argv[1]).resolve()
lock = Path(__file__).with_name("layers.json")
versions = ["@embedded-postgres/linux-x64@17.6.0-beta.15", "pg@8.23.1"]
fingerprint = hashlib.sha256(lock.read_bytes() + Path(__file__).read_bytes()).hexdigest()
target = root / "runtime"
marker = target / ".installed"


def download(image, digest, output):
    for attempt in range(3):
        try:
            url = f"https://ghcr.io/token?service=ghcr.io&scope=repository:supabase/{image}:pull"
            with urllib.request.urlopen(url, timeout=60) as response:
                token = json.load(response)["token"]
            request = urllib.request.Request(
                f"https://ghcr.io/v2/supabase/{image}/blobs/{digest}",
                headers={"Authorization": "Bearer " + token},
            )
            with urllib.request.urlopen(request, timeout=120) as response:
                output.seek(0)
                output.truncate()
                shutil.copyfileobj(response, output)
            output.seek(0)
            if "sha256:" + hashlib.file_digest(output, "sha256").hexdigest() != digest:
                raise ValueError(f"Checksum mismatch for {image} {digest}")
            output.seek(0)
            return
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def extract(image, archive, dest):
    for entry in archive:
        name = entry.name
        if image == "postgres":
            if entry.isfile() and name.endswith("/lib/wal2json-2.6.so"):
                (dest / "pg/lib/postgresql/wal2json.so").write_bytes(archive.extractfile(entry).read())
                return
            continue
        if image == "storage-api" and not name.startswith("app/"):
            if name != "usr/local/bin/node" and not (
                name.startswith(("lib/", "usr/lib/")) and ".so" in name
            ):
                continue
            if entry.issym() and entry.linkname.startswith("/"):
                continue
        elif entry.issym():
            continue
        archive.extract(entry, dest / image, filter="data")
    if image == "postgres":
        raise RuntimeError("Missing PostgreSQL wal2json plugin")


def install(dest):
    subprocess.run(["npm", "install", "--prefix", dest, "--ignore-scripts",
                    "--no-audit", "--no-fund", *versions], check=True)
    pg = dest / "node_modules/@embedded-postgres/linux-x64"
    subprocess.run(["node", "scripts/hydrate-symlinks.js"], cwd=pg, check=True)
    (dest / "pg").symlink_to("node_modules/@embedded-postgres/linux-x64/native")
    for image, config in json.loads(lock.read_text()).items():
        print(f"Installing {image} {config['version']}", flush=True)
        for digest in config["layers"]:
            with tempfile.TemporaryFile(dir=dest) as blob:
                download(image, digest, blob)
                with tarfile.open(fileobj=blob, mode="r|*", bufsize=262144) as archive:
                    extract(image, archive, dest)
    # The release otherwise binds its HTTP listener to all interfaces.
    config = next((dest / "realtime/app/releases").glob("*/runtime.exs"))
    original = config.read_text()
    binding = "socket_opts: [realtime_ip_version]"
    if binding not in original:
        raise RuntimeError("Check the Realtime listener configuration")
    config.write_text(original.replace(binding, "socket_opts: [realtime_ip_version, ip: {127,0,0,1}]"))
    (dest / ".installed").write_text(fingerprint)


if not marker.exists() or marker.read_text() != fingerprint:
    with tempfile.TemporaryDirectory(dir=root) as staging:
        dest = Path(staging) / "runtime"
        dest.mkdir()
        install(dest)
        if target.exists():
            target.rename(Path(staging) / "previous")
        dest.rename(target)
