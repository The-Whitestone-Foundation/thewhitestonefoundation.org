"""Install a nonpermanent, method-preserving xmit redirect for the OAI path."""
import json
from pathlib import Path
import re
import sys
import tomllib
from urllib.parse import urlsplit


def route(site, backend):
    parsed = urlsplit(backend)
    if parsed.scheme != "https" or not parsed.hostname or parsed.netloc != parsed.hostname or parsed.path or parsed.query or parsed.fragment:
        raise ValueError("Expected an HTTPS origin")
    config = site / "xmit.toml"
    parts = config.read_text().split("[[redirects]]")
    keep = [entry for entry in parts[1:] if tomllib.loads(entry)["from"] != "^/oai/?$"]
    destination = backend + "/" + site.name + "/oai"
    new = '\nfrom = "^/oai/?$"\nto = ' + json.dumps(destination) + '\npermanent = false\n'
    content = "[[redirects]]".join([parts[0], new, *keep])
    parsed = tomllib.loads(content)
    assert parsed["redirects"][0]["to"] == destination
    config.write_text(content)


if __name__ == "__main__":
    for arg in sys.argv[2:]:
        route(Path(arg), sys.argv[1])
