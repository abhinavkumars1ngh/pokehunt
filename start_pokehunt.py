"""Start the Mac services for the PokéHunt production site."""

import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
from urllib.error import URLError
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent
SITE = "https://pokehunt-anime-realm.vercel.app"


def port_in_use(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            return True
    except ConnectionRefusedError:
        return False


def main():
    os.chdir(ROOT)
    subprocess.run(["brew", "services", "start", "postgresql@16"], check=True)
    ports = [port_in_use(port) for port in (3300, 3301)]
    if any(ports):
        if all(ports):
            endpoints = ("http://127.0.0.1:3300/api/health", "http://127.0.0.1:3301/health")
            for endpoint in endpoints:
                with urlopen(endpoint, timeout=5) as response:
                    if json.load(response).get("ok") is not True:
                        raise SystemExit(f"Service is unhealthy at {endpoint}")
            try:
                with urlopen(SITE + "/api/public", timeout=10) as response:
                    if not json.load(response).get("event"):
                        raise ValueError("missing event data")
            except URLError as error:
                if isinstance(error.reason, ssl.SSLCertVerificationError):
                    raise SystemExit(
                        "The game and battle services are healthy on this Mac. "
                        "This network presented an HTTPS certificate the launcher cannot verify. "
                        "Try a personal hotspot or contact network IT about its trusted certificate. "
                        "Public game status is unknown. " + SITE
                    ) from error
                raise SystemExit(f"Local services are healthy. Public event check failed: {error}") from error
            except (OSError, ValueError) as error:
                raise SystemExit(f"Your Mac services are running, but the public event connection could not be verified ({error}). Check the hosting terminal and reconnect the tunnels.") from error
            print(f"Your Mac services are running and the public event API is responding. {SITE}")
            return
        raise SystemExit("Only one PokéHunt port is in use. Check the existing host terminal before restarting.")

    for tool in ("npm", "cloudflared", "vercel"):
        if not shutil.which(tool):
            raise SystemExit(f"Missing command: {tool}")
    if not (ROOT / ".next" / "BUILD_ID").is_file():
        subprocess.run(["npm", "run", "build"], check=True)
    os.execvp("npm", ["npm", "run", "host:mac", "--", SITE, "--sync-vercel"])


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"PokéHunt startup failed: {error}")
